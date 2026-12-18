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
      ) STRICT;
      CREATE TABLE IF NOT EXISTS delivery_supersessions (
        seq INTEGER PRIMARY KEY, successor INTEGER NOT NULL CHECK(successor > seq)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS protect_superseded_delivery
      BEFORE UPDATE ON deliveries WHEN EXISTS (SELECT 1 FROM delivery_supersessions WHERE seq=OLD.seq)
      BEGIN SELECT RAISE(ABORT, 'Superseded delivery is terminal'); END;`);
    const result = operation(db);
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}

// Keep the original CHECK constraint and store a separate terminal edge.
// Legacy readers see uncertain. The trigger fences legacy workers from replay.
const columns = `seq,id,remote,baseBranch,head,status,attempts,
  (SELECT d.head FROM delivery_supersessions s JOIN deliveries d ON d.seq=s.successor
   WHERE s.seq=deliveries.seq AND d.remote=deliveries.remote AND d.baseBranch=deliveries.baseBranch) AS supersededBy`;
function checked(row) {
  if (!row || row.id !== key(row)) throw new Error('Invalid delivery record');
  const { supersededBy, ...job } = row;
  if (supersededBy == null) return Object.freeze(job);
  if (!['uncertain', 'superseded'].includes(job.status) || !validSha(supersededBy)) throw new Error('Invalid delivery supersession');
  return Object.freeze({ ...job, status: 'superseded', supersededBy });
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

function release(stateDir, job, lease, status, successor) {
  return transaction(stateDir, (db) => {
    const result = db.prepare("UPDATE deliveries SET status=?,owner=NULL,lease=NULL WHERE seq=? AND lease=? AND status='running'")
      .run(status, job.seq, lease);
    if (result.changes !== 1) throw new Error('Lost delivery lease');
    // Fence the generation and admission state after asynchronous Git checks.
    // On a race, commit uncertain and release ownership without a terminal edge.
    if (!successor) return false;
    return db.prepare(`INSERT INTO delivery_supersessions(seq,successor)
      SELECT ?,seq FROM deliveries WHERE seq=? AND id=? AND head=? AND remote=? AND baseBranch=? AND status='ready'`)
      .run(job.seq, successor.seq, successor.id, successor.head, job.remote, job.baseBranch).changes === 1;
  });
}

// Drain a bounded snapshot. A failed or interrupted side effect is never
// repeated unless project reconciliation explicitly proves retry is safe.
export async function drainDelivery(stateDir, {
  remote, baseBranch, observe, reconcile, execute, throughId, allowSuperseded, isAncestor,
}) {
  validateTarget(remote, baseBranch);
  const report = { completed: [], blocked: null };
  const blocked = (id, reason) => ({ ...report, blocked: { id, reason } });
  const jobs = transaction(stateDir, db => db.prepare(
    `SELECT ${columns},owner FROM deliveries WHERE remote=? AND baseBranch=? ORDER BY seq`
  ).all(remote, baseBranch).map(({ owner, ...row }) => ({ owner, job: checked(row) })));
  const bound = throughId === undefined ? jobs.length : jobs.findIndex(({ job }) => job.id === throughId) + 1;
  if (throughId !== undefined && !bound) throw new Error('Unknown delivery bound for target');
  for (const { job, owner } of jobs.slice(0, bound)) {
    if (['done', 'rejected', 'superseded'].includes(job.status)) continue;
    // Avoid network polling while another worker owns this target. The
    // transactional claim still rechecks ownership after observation.
    if (job.status === 'running' && alive(owner)) return blocked(job.id, 'busy-or-changed');
    const observation = await observe(job);
    if (observation !== 'landed') return blocked(job.id, observation === 'absent' ? 'absent' : 'unknown');
    const lease = randomUUID();
    if (!claim(stateDir, job, lease)) return blocked(job.id, 'busy-or-changed');
    let outcome = 'uncertain', successor, recorded;
    try {
      const interrupted = job.status === 'running' || job.status === 'uncertain';
      let action = interrupted ? await reconcile(job) : 'retry';
      // If a retry itself becomes stale, it cannot vouch for the previous
      // attempt's external effects. Require a new explicit reconciliation.
      const recovering = interrupted && action === 'retry';
      if (action === 'retry') action = await execute(job);
      if (action === 'done') outcome = 'done';
      else if (!recovering && allowSuperseded === true && typeof isAncestor === 'function' &&
               action && typeof action === 'object' && Object.keys(action).length === 1 &&
               Object.hasOwn(action, 'supersededBy') && validSha(action.supersededBy)) {
        // A successor may have landed during a long build, beyond this drain's bound.
        const candidate = listDeliveries(stateDir).find(j => j.seq > job.seq && j.status === 'ready' &&
          j.remote === remote && j.baseBranch === baseBranch && j.head === action.supersededBy);
        if (candidate && await observe(candidate) === 'landed' && await isAncestor(job, candidate) === true)
          successor = candidate;
      }
    } finally {
      recorded = release(stateDir, job, lease, outcome, successor);
    }
    if (recorded) (report.superseded ??= []).push({ id: job.id, supersededBy: successor.head });
    else if (outcome === 'done') report.completed.push(job.id);
    else return blocked(job.id, 'uncertain');
  }
  return report;
}
