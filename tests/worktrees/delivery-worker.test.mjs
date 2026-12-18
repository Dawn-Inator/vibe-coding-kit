import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git as fixtureGit, makeProject } from '../support/submodule-fixture.mjs';
import { withFixtureCommitIdentity } from '../support/isolated-git-env.mjs';
import { listDeliveries, prepareDelivery, confirmDelivery, drainDelivery } from '../../src/delivery/queue.mjs';
import { awaitOwnDelivery } from '../../src/worktrees/delivery-worker.mjs';

const target = { remote: 'origin', baseBranch: 'main' };

function fixture(t, action = "return 'done'") {
  const { root, project: cwd } = makeProject();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = join(root, 'state');
  const git = (...args) => fixtureGit(cwd, withFixtureCommitIdentity(args)).stdout.trim();
  git('init', '--bare', '--initial-branch=main', join(root, 'remote'));
  git('remote', 'add', 'origin', join(root, 'remote'));
  const adapter = join(cwd, 'engineering/automation/vibe-coding');
  mkdirSync(adapter, { recursive: true });
  writeFileSync(join(adapter, 'project-adapter.mjs'), `
    import { writeFileSync, readFileSync } from 'node:fs';
    export const adapterContract = { schemaVersion: 2, hooks: {
      planDelivery: 'plan', afterLand: 'execute', executeDelivery: 'execute', reconcileDelivery: 'reconcile',
    } };
    export function plan() { return 'queue'; }
    export function execute({ head }) { ${action} }
    export function reconcile() { return 'unknown'; }
  `);
  git('add', '-A');
  function land() {
    git('commit', '--allow-empty', '-m', 'test');
    const head = git('rev-parse', 'HEAD');
    const job = prepareDelivery(state, { ...target, head });
    git('push', 'origin', 'main');
    return confirmDelivery(job);
  }
  return { cwd, state, git, land, run: (job, opts) => awaitOwnDelivery(cwd, state, job, opts) };
}

test('automatic drain never handles a newer generation and reports supersession separately', async t => {
  const { land, git, run, state, cwd } = fixture(t, "return { supersededBy: readFileSync('../next', 'utf8') }");
  const a = land(), b = land();
  writeFileSync(join(cwd, '..', 'next'), b.head);
  git('checkout', '--detach', a.head);
  assert.equal(await run(a, { allowSuperseded: true }), 'superseded');
  assert.deepEqual(listDeliveries(state).map(row => row.status), ['superseded', 'ready']);
  await assert.rejects(run(a), /blocked/);
});

test('invalid identity, changed HEAD and dirty checkout prevent execution', async t => {
  const { land, run, cwd, state } = fixture(t);
  const a = land(), b = land();
  await assert.rejects(run(a), /checkout changed/);
  await assert.rejects(run({ ...b, seq: a.seq }), /invalid confirmed/);
  await assert.rejects(run({ ...b, head: a.head }), /invalid confirmed/);
  writeFileSync(join(cwd, 'dirty'), 'x');
  await assert.rejects(run(b), /checkout changed/);
  assert.deepEqual(listDeliveries(state).map(row => row.attempts), [0, 0]);
});

test('adapter mutation leaves delivery uncertain and never triggers blind retry', async t => {
  const { land, run, cwd, state } = fixture(t, "writeFileSync('dirty', 'x'); return 'done'");
  const job = land();
  await assert.rejects(run(job), /checkout changed/);
  rmSync(join(cwd, 'dirty'));
  await assert.rejects(run(job), /blocked.*uncertain/);
  assert.equal(listDeliveries(state)[0].status, 'uncertain');
});

test('busy wait times out or observes peer success without duplicate execution', async t => {
  const { land, run, state } = fixture(t, "throw new Error('duplicate effect')");
  const job = land();
  let waiter;
  await drainDelivery(state, { ...target, observe: () => 'landed', execute: async () => {
    await assert.rejects(run(job, { timeoutMs: 1 }), /Timed out/);
    waiter = run(job);
    return 'done';
  } });
  assert.equal(await waiter, 'done');
  assert.equal(listDeliveries(state)[0].attempts, 1);
});

test('automatic worker confirms own head only after adapter completion', async t => {
  const { land, run, state } = fixture(t);
  const job = land();
  assert.equal(await run(job), 'done');
  assert.equal(listDeliveries(state)[0].status, 'done');
});
