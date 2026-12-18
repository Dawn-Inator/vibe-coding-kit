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
    assert.deepEqual((await drainDelivery(root, hooks)).blocked, { id: a.id, reason: 'busy-or-changed' });
    return 'done';
  } });
  assert.deepEqual(result.completed, [a.id]);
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
