// Durable local outbox for one repository on one host. A project's trusted
// worker owns external effects and reconciliation. No command, credentials,
// adapter path or disposable checkout are read from a queued job.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { sanitizedGitEnv } from '../git-environment.mjs';

const requireBuiltin = createRequire(import.meta.url);
const validSha = (x) => typeof x === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(x) && !/^0+$/u.test(x);
function validateTarget(remote, branch) {
  if (typeof remote !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/u.test(remote) ||
      typeof branch !== 'string' || /[\x00-\x20\x7f~^:?*\[\\]|^[-@]|\.$|\.\.|@\{/u.test(branch) ||
      branch === 'HEAD' || branch.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.lock')))
    throw new Error('Invalid delivery target');
}
function key({ remote, baseBranch, head }) {
  validateTarget(remote, baseBranch);
  if (!validSha(head)) throw new Error('Invalid delivery revision');
  return createHash('sha256').update(JSON.stringify([remote, baseBranch, head])).digest('hex');
}

// Synchronous short transactions never span a Git call or worker callback.
// Lazy loading preserves existing projects which do not opt into this feature.
function transaction(stateDir, operation) {
  if (!isAbsolute(stateDir)) throw new Error('Absolute delivery state directory required');
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  if (!lstatSync(stateDir).isDirectory()) throw new Error('Unsafe delivery state directory');
  const path = join(stateDir, 'delivery-queue.sqlite');
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Unsafe delivery database');
  }
  const { DatabaseSync } = requireBuiltin('node:sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS deliveries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
        remote TEXT NOT NULL, baseBranch TEXT NOT NULL, head TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('intent','ready','running','uncertain','done','rejected')),
        attempts INTEGER NOT NULL DEFAULT 0, owner INTEGER, lease TEXT
      ) STRICT;`);
    const result = operation(db);
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}

const columns = 'seq,id,remote,baseBranch,head,status,attempts';
function checked(row) {
  if (!row || row.id !== key(row)) throw new Error('Invalid delivery record');
  return Object.freeze({ ...row });
}

export function listDeliveries(stateDir) {
  return transaction(stateDir, (db) => db.prepare(`SELECT ${columns} FROM deliveries ORDER BY seq`).all().map(checked));
}

// Called under the target's finish lock, before push. Rejected candidates
// re-enter at the tail. The old token cannot mutate their new generation.
export function prepareDelivery(stateDir, { remote, baseBranch, head }) {
  const id = key({ remote, baseBranch, head });
  return transaction(stateDir, (db) => {
    db.prepare("DELETE FROM deliveries WHERE id=? AND status='rejected'").run(id);
    db.prepare("INSERT INTO deliveries(id,remote,baseBranch,head,status) VALUES(?,?,?,?,'intent') ON CONFLICT(id) DO NOTHING")
      .run(id, remote, baseBranch, head);
    const row = checked(db.prepare(`SELECT ${columns} FROM deliveries WHERE id=?`).get(id));
    return Object.freeze({ ...row, stateDir });
  });
}

function settle(token, status) {
  const { stateDir, seq, id } = checked(token);
  return transaction(stateDir, (db) => {
    db.prepare("UPDATE deliveries SET status=? WHERE id=? AND seq=? AND status='intent'").run(status, id, seq);
    const current = checked(db.prepare(`SELECT ${columns} FROM deliveries WHERE id=? AND seq=?`).get(id, seq));
    if ((current.status === 'rejected') !== (status === 'rejected')) throw new Error('Conflicting delivery outcome');
    return current;
  });
}
export const confirmDelivery = (token) => settle(token, 'ready');
// Only for a definitive rejection, never for timeouts or ambiguous transport failures.
export const rejectDelivery = (token) => settle(token, 'rejected');

export function observeGitDelivery(projectRoot, job) {
  key(job);
  const { remote, baseBranch, head } = job;
  const git = (...args) => spawnSync('git', args, {
    cwd: projectRoot, encoding: 'utf8', timeout: 60_000, windowsHide: true,
    env: { ...sanitizedGitEnv(), GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' },
  });
  const ref = 'refs/heads/' + baseBranch;
  const configured = git('remote');
  if (configured.status !== 0 || !configured.stdout.split(/\r?\n/u).includes(remote)) return 'unknown';
  const result = git('ls-remote', '--refs', '--', remote, ref);
  if (result.status !== 0) return 'unknown';
  const [tip, actual, extra] = result.stdout.trim().split('\t');
  if (actual !== ref || extra !== undefined || !validSha(tip)) return 'unknown';
  if (tip === head) return 'landed';
  // The surviving checkout may not have fetched a later version yet.
  if (git('cat-file', '-e', tip + '^{commit}').status !== 0 &&
      git('fetch', '--no-tags', '--no-write-fetch-head', '--', remote, ref).status !== 0) return 'unknown';
  const status = git('merge-base', '--is-ancestor', head, tip).status;
  return status === 0 ? 'landed' : status === 1 ? 'absent' : 'unknown';
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('Invalid delivery worker');
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}

function claim(stateDir, job, lease) {
  return transaction(stateDir, (db) => {
    const row = db.prepare('SELECT status,owner,attempts FROM deliveries WHERE id=? AND seq=?').get(job.id, job.seq);
    if (!row || row.attempts !== job.attempts || row.status !== job.status || (row.status === 'running' && alive(row.owner))) return false;
    db.prepare("UPDATE deliveries SET status='running',owner=?,lease=?,attempts=attempts+1 WHERE seq=?")
      .run(process.pid, lease, job.seq);
    return true;
  });
}

function release(stateDir, job, lease, status) {
  transaction(stateDir, (db) => {
    const result = db.prepare("UPDATE deliveries SET status=?,owner=NULL,lease=NULL WHERE seq=? AND lease=? AND status='running'")
      .run(status, job.seq, lease);
    if (result.changes !== 1) throw new Error('Lost delivery lease');
  });
}

// Drain a bounded snapshot. A failed or interrupted side effect is never
// repeated unless project reconciliation explicitly proves retry is safe.
export async function drainDelivery(stateDir, { remote, baseBranch, observe, reconcile, execute }) {
  validateTarget(remote, baseBranch);
  const completed = [];
  const blocked = (id, reason) => ({ completed, blocked: { id, reason } });
  const jobs = listDeliveries(stateDir).filter((j) => j.remote === remote && j.baseBranch === baseBranch &&
    !['done', 'rejected'].includes(j.status));
  for (const job of jobs) {
    const observation = await observe(job);
    if (observation !== 'landed') return blocked(job.id, observation === 'absent' ? 'absent' : 'unknown');
    const lease = randomUUID();
    if (!claim(stateDir, job, lease)) return blocked(job.id, 'busy-or-changed');
    let outcome = 'uncertain';
    try {
      let action = job.status === 'running' || job.status === 'uncertain' ? await reconcile(job) : 'retry';
      if (action === 'retry') action = await execute(job);
      if (action !== 'done') return blocked(job.id, 'uncertain');
      outcome = 'done';
    } finally {
      release(stateDir, job, lease, outcome);
    }
    completed.push(job.id);
  }
  return { completed, blocked: null };
}
