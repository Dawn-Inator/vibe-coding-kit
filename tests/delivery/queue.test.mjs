import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { isolatedFixtureGitEnv } from '../support/isolated-git-env.mjs';
import {
  prepareDelivery, confirmDelivery, rejectDelivery, listDeliveries, drainDelivery, observeGitDelivery,
} from '../../src/delivery/queue.mjs';

const target = { remote: 'origin', baseBranch: 'main' };
const hooks = { ...target, observe: () => 'landed', execute: () => 'done', reconcile: () => 'unknown' };
const intent = (root, char, baseBranch = 'main') => prepareDelivery(root, { ...target, baseBranch, head: char.repeat(40) });
function dir(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-queue-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('bound identities, idempotent creation and stale tokens', (t) => {
  const root = dir(t);
  assert.throws(() => intent(root, 'a', '../x'));
  assert.throws(() => intent(root, 'x'));
  const a = intent(root, 'a');
  assert.deepEqual(a, intent(root, 'a'));
  assert.throws(() => confirmDelivery({ ...a, baseBranch: 'other' }));
  rejectDelivery(a);
  assert.throws(() => confirmDelivery(a));
  const b = intent(root, 'b');
  const retry = intent(root, 'a');
  assert.throws(() => rejectDelivery(a));
  confirmDelivery(retry);
  confirmDelivery(retry);
  assert.throws(() => rejectDelivery(retry));
  assert.deepEqual(listDeliveries(root).map((x) => x.id), [b.id, a.id]);
});

test('unconfirmed push blocks only its target until authoritative observation', async (t) => {
  const root = dir(t);
  const a = intent(root, 'a');
  const b = confirmDelivery(intent(root, 'b'));
  const c = confirmDelivery(intent(root, 'a', 'another'));
  for (const value of ['unknown', 'absent']) {
    const { blocked } = await drainDelivery(root, { ...hooks, observe: () => value });
    assert.deepEqual(blocked, { id: a.id, reason: value });
  }
  assert.deepEqual((await drainDelivery(root, { ...hooks, baseBranch: 'another' })).completed, [c.id]);
  assert.deepEqual((await drainDelivery(root, hooks)).completed, [a.id, b.id]);
  assert.equal(confirmDelivery(a).status, 'done');
  assert.deepEqual((await drainDelivery(root, hooks)).completed, []);
});

test('live simultaneous workers cannot perform duplicate external effects', async (t) => {
  const root = dir(t);
  const a = confirmDelivery(intent(root, 'a'));
  const result = await drainDelivery(root, { ...hooks, execute: async () => {
    const waiting = { ...hooks, observe: () => assert.fail('polled remote despite live owner') };
    assert.deepEqual((await drainDelivery(root, waiting)).blocked, { id: a.id, reason: 'busy-or-changed' });
    return 'done';
  } });
  assert.deepEqual(result.completed, [a.id]);
});

test('claim rechecks a snapshot if another worker completes during observation', async t => {
  const root = dir(t);
  const a = confirmDelivery(intent(root, 'a'));
  const result = await drainDelivery(root, { ...hooks, async observe() {
    assert.deepEqual((await drainDelivery(root, hooks)).completed, [a.id]);
    return 'landed';
  }, execute: () => assert.fail('duplicated delivery') });
  assert.deepEqual(result.blocked, { id: a.id, reason: 'busy-or-changed' });
  assert.equal(listDeliveries(root)[0].status, 'done');
});

test('partial failure requires reconciliation before retry or acknowledgement', async (t) => {
  const root = dir(t);
  const a = confirmDelivery(intent(root, 'a'));
  const b = confirmDelivery(intent(root, 'b'));
  await assert.rejects(drainDelivery(root, { ...hooks, execute: () => { throw new Error('connection lost'); } }));
  assert.deepEqual((await drainDelivery(root, hooks)).blocked, { id: a.id, reason: 'uncertain' });
  const executed = [];
  const result = await drainDelivery(root, { ...hooks, reconcile: () => 'done',
    execute(job) { executed.push(job.id); return 'done'; } });
  assert.deepEqual(executed, [b.id]);
  assert.deepEqual(result.completed, [a.id, b.id]);
});

test('crashed worker requires proof before recovery and retains its idempotency key', async (t) => {
  const root = dir(t);
  const a = confirmDelivery(intent(root, 'a'));
  const moduleUrl = new URL('../../src/delivery/queue.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { drainDelivery } from ${JSON.stringify(moduleUrl)};
    await drainDelivery(${JSON.stringify(root)}, {
      remote: 'origin', baseBranch: 'main', observe: () => 'landed', execute: () => process.exit(17)
    });
  `], { encoding: 'utf8' });
  assert.equal(child.status, 17, child.stderr);
  assert.equal(listDeliveries(root)[0].status, 'running');
  assert.equal((await drainDelivery(root, hooks)).blocked.reason, 'uncertain');
  const result = await drainDelivery(root, { ...hooks, reconcile: () => 'retry' });
  assert.deepEqual(result.completed, [a.id]);
});

test('Git observation checks the live branch and ancestry from a separate checkout', (t) => {
  const root = dir(t);
  const env = isolatedFixtureGitEnv();
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main', 'source');
  const commit = () => {
    git('-C', 'source', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'fixture');
    return git('-C', 'source', 'rev-parse', 'HEAD');
  };
  const head = commit();
  git('clone', '-q', 'source', 'worker');
  const worker = join(root, 'worker');
  const job = { ...target, head };
  assert.equal(observeGitDelivery(worker, job), 'landed');
  commit();
  assert.equal(observeGitDelivery(worker, job), 'landed');
  assert.equal(observeGitDelivery(worker, { ...job, remote: 'other' }), 'unknown');
});

test('bounded drain records a concurrent successor durably and never acknowledges the superseded tip', async t => {
  const root = dir(t);
  const a = intent(root, 'a');
  confirmDelivery(a);
  let b;
  const seen = [];
  const report = await drainDelivery(root, {
    ...hooks, throughId: a.id, allowSuperseded: true,
    observe(job) { seen.push(job.id); return 'landed'; },
    execute() {
      b = confirmDelivery(intent(root, 'b'));
      return { supersededBy: b.head };
    },
    async isAncestor(old, next) { return old.id === a.id && next.id === b.id; },
  });
  assert.deepEqual(seen, [a.id, b.id]);
  assert.deepEqual(report, { completed: [], blocked: null, superseded: [{ id: a.id, supersededBy: b.head }] });
  assert.equal(confirmDelivery(a).status, 'superseded');
  assert.equal(confirmDelivery(intent(root, 'a')).supersededBy, b.head);
  assert.deepEqual(listDeliveries(root).map(j => j.status), ['superseded', 'ready']);
  assert.deepEqual(await drainDelivery(root, { ...hooks, throughId: a.id }), { completed: [], blocked: null });
  await assert.rejects(drainDelivery(root, { ...hooks, throughId: 'missing' }), /bound/);
  await assert.rejects(drainDelivery(root, { ...hooks, throughId: b.id, baseBranch: 'other' }), /bound/);
  assert.deepEqual(await drainDelivery(root, hooks), { completed: [b.id], blocked: null });
  assert.equal(listDeliveries(root)[0].supersededBy, b.head);
});

test('supersession requires opt-in, exact proof, target, readiness, fresh observation and ancestry', async t => {
  const root = dir(t);
  const a = confirmDelivery(intent(root, 'a'));
  const b = intent(root, 'b');
  const c = confirmDelivery(intent(root, 'c', 'other'));
  const d = confirmDelivery(prepareDelivery(root, { ...target, remote: 'another', head: 'd'.repeat(40) }));
  const proof = () => ({ supersededBy: b.head });
  const options = { ...hooks, allowSuperseded: true, isAncestor: () => true, execute: proof, reconcile: proof };
  async function blocked(overrides) {
    assert.deepEqual(await drainDelivery(root, { ...options, ...overrides }), {
      completed: [], blocked: { id: a.id, reason: 'uncertain' },
    });
    assert.equal(listDeliveries(root)[0].status, 'uncertain');
  }
  await blocked({}); // successor is still an intent
  confirmDelivery(b);
  for (const supersededBy of [c.head, d.head, a.head, 'x', 'e'.repeat(40)])
    await blocked({ reconcile: () => ({ supersededBy }) });
  await blocked({ reconcile: () => ({ ...proof(), extra: true }) });
  await blocked({ allowSuperseded: false });
  await blocked({ isAncestor: undefined });
  await blocked({ isAncestor: () => 'yes' });
  await blocked({ observe: j => j.id === b.id ? 'absent' : 'landed' });
  await assert.rejects(drainDelivery(root, { ...options, isAncestor: () => { throw new Error('lost'); } }), /lost/);
  assert.equal(listDeliveries(root)[0].status, 'uncertain');
  const report = await drainDelivery(root, { ...options, execute: hooks.execute });
  assert.deepEqual(report, { completed: [b.id], blocked: null, superseded: [{ id: a.id, supersededBy: b.head }] });
});

test('legacy databases fence stale workers and recheck the successor in the release transaction', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const root = dir(t);
  const db = new DatabaseSync(join(root, 'delivery-queue.sqlite'));
  t.after(() => db.close());
  db.exec(`CREATE TABLE deliveries (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
    remote TEXT NOT NULL, baseBranch TEXT NOT NULL, head TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('intent','ready','running','uncertain','done','rejected')),
    attempts INTEGER NOT NULL DEFAULT 0, owner INTEGER, lease TEXT
  ) STRICT`);
  const a = confirmDelivery(intent(root, 'a'));
  const b = confirmDelivery(intent(root, 'b'));
  const proof = () => ({ supersededBy: b.head });
  const options = { ...hooks, allowSuperseded: true, execute: proof, reconcile: proof, throughId: a.id };
  const result = await drainDelivery(root, { ...options, isAncestor() {
    db.prepare("UPDATE deliveries SET status='uncertain' WHERE seq=?").run(b.seq);
    return true;
  } });
  assert.deepEqual(result.blocked, { id: a.id, reason: 'uncertain' });
  assert.equal(listDeliveries(root)[0].status, 'uncertain');
  db.prepare("UPDATE deliveries SET status='ready' WHERE seq=?").run(b.seq);
  await drainDelivery(root, { ...options, isAncestor: () => true });
  assert.equal(db.prepare('SELECT status FROM deliveries WHERE seq=?').get(a.seq).status, 'uncertain');
  assert.throws(() => db.prepare("UPDATE deliveries SET status='running' WHERE seq=?").run(a.seq), /terminal/);
  assert.equal(listDeliveries(root)[0].status, 'superseded');
});

test('supersession during a retry does not erase an earlier uncertain effect', async t => {
  const root = dir(t);
  const a = confirmDelivery(intent(root, 'a'));
  const b = confirmDelivery(intent(root, 'b'));
  const options = { ...hooks, throughId: a.id, allowSuperseded: true, isAncestor: () => true };
  const proof = () => ({ supersededBy: b.head });
  await drainDelivery(root, { ...options, execute: () => 'unknown' });
  const retry = await drainDelivery(root, { ...options, reconcile: () => 'retry', execute: proof });
  assert.equal(retry.blocked.reason, 'uncertain');
  assert.deepEqual(listDeliveries(root).map(j => j.status), ['uncertain', 'ready']);
  const resolved = await drainDelivery(root, { ...options, reconcile: proof });
  assert.equal(resolved.superseded[0].id, a.id);
});
