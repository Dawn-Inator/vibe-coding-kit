import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { listDeliveries } from '../../src/delivery/queue.mjs';
import { reportFinishMetrics } from '../../src/worktrees/finish-metrics.mjs';
import { commit, fixtureEnv, git, makeProject } from '../support/submodule-fixture.mjs';
import { cleanupTempDirs } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);
const cli = fileURLToPath(new URL('../../src/worktrees/cli.mjs', import.meta.url));
const exec = promisify(execFile);

function fixture(pooled = false) {
  const { root, project } = makeProject();
  const stateDir = join(root, 'state');
  const config = join(project, '.vibe-coding/project.config.json');
  const settings = JSON.parse(readFileSync(config, 'utf8'));
  settings.identity = { name: 'Lifecycle CI Agent', email: 'lifecycle-agent@example.com' };
  settings.contracts = { hookTimeoutMs: 360000 };
  settings.adapter = 'adapter.mjs';
  settings.worktrees = { stateDir, verifyOutsideLock: true, queuedDelivery: true, awaitDelivery: true };
  if (pooled) settings.worktrees.verificationSlots = 2;
  writeFileSync(config, JSON.stringify(settings));
  writeFileSync(join(project, 'adapter.mjs'), `
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
export const adapterContract = { schemaVersion: 2, hooks: {
  ${pooled ? "verifyCandidate: 'verify'," : ''}
  planDelivery: 'plan', executeDelivery: 'deliver', reconcileDelivery: 'unexpected', afterLand: 'unexpected'
} };
export async function verify({ baseSha, candidateSha }) {
  const { BARRIER, ROLE } = process.env;
  const marker = join(BARRIER, ROLE + '-checked');
  const first = !existsSync(marker);
  writeFileSync(marker, JSON.stringify({ baseSha, candidateSha }) + '\\n', { flag: 'a' });
  if (ROLE === 'follower' && first) {
    const deadline = Date.now() + 180000;
    while (!existsSync(join(BARRIER, 'resume'))) {
      if (Date.now() >= deadline) throw new Error('verification barrier expired');
      await sleep(50);
    }
  }
  return { verification: { executed: 1, reused: 0, invalidated: 0,
    resourceWaitMs: 2, resourceMaxWaitMs: 2, resourceRequests: 1, resourceRunMs: 10 } };
}
export function plan() { return 'queue'; }
export function unexpected() { throw new Error('unexpected hook'); }
export async function deliver({ head }) {
  const { BARRIER, ROLE } = process.env;
  if (ROLE === 'fail') throw new Error('fixture publication failure');
  writeFileSync(join(BARRIER, ROLE), head, { flag: 'wx' });
  if (ROLE === 'first') {
    const deadline = Date.now() + 300000;
    while (!existsSync(join(BARRIER, 'release'))) {
      if (Date.now() >= deadline) throw new Error('delivery barrier expired');
      await sleep(50);
    }
  }
  return 'done';
}
`);
  commit(project, 'configure automatic delivery');
  const remote = join(root, 'origin.git');
  git(root, ['init', '--bare', '--initial-branch=main', remote]);
  git(project, ['remote', 'add', 'origin', remote]);
  git(project, ['push', '-u', 'origin', 'main']);
  const run = (cwd, role, ...args) => exec(process.execPath, [cli, ...args], {
    cwd, timeout: 600000, env: {
      ...fixtureEnv, WTG_WORKTREE_TOOL: 'claude', WTG_CONFIG_PATH: '',
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always',
      ROLE: role, BARRIER: root,
    },
  });
  async function create(role) {
    await run(project, role, 'create', '--name', role, '--worktree-root', join(root, 'tasks'));
    const records = git(project, ['worktree', 'list', '--porcelain']).stdout.split('\n\n');
    const record = records.find(entry => entry.includes('branch refs/heads/claude/' + role));
    assert.ok(record, records.join('\n'));
    const tree = record.split('\n')[0].slice('worktree '.length);
    writeFileSync(join(tree, role + '.txt'), 'work\n');
    return { tree, finish: () => run(tree, role, 'finish', '--no-wait') };
  }
  return {
    root, stateDir, create,
    jobs: () => listDeliveries(stateDir),
    tip: () => git(remote, ['rev-parse', 'refs/heads/main']).stdout.trim(),
  };
}

// A filesystem barrier makes overlap a requirement, independent of relative Git speed.
async function waitWhileFinishing(finish, condition) {
  let stopped = false;
  try {
    await Promise.race([
      finish.then(() => assert.fail('finish exited before the delivery barrier')),
      (async () => {
        while (!stopped && !condition()) await sleep(100);
      })(),
    ]);
  } finally {
    stopped = true;
  }
}

test('a second finish lands while the first waits for delivery outside the merge lock', async () => {
  const f = fixture();
  const first = await f.create('first');
  const second = await f.create('second');
  const a = first.finish();
  let b;
  try {
    const marker = join(f.root, 'first');
    await waitWhileFinishing(a, () => existsSync(marker) && readFileSync(marker, 'utf8').length > 0);
    assert.equal(existsSync(join(f.stateDir, 'finish.lock')), false);
    assert.equal(readFileSync(marker, 'utf8'), f.tip());
    b = second.finish();
    await waitWhileFinishing(b, () => f.jobs()[1]?.status === 'ready');
    assert.deepEqual(f.jobs().map(job => job.status), ['running', 'ready']);
    assert.equal(f.jobs()[1].head, f.tip());
    assert.equal(existsSync(join(f.root, 'second')), false);
  } finally {
    writeFileSync(join(f.root, 'release'), '');
    await Promise.allSettled([a, b]);
  }
  await Promise.all([a, b]);
  assert.deepEqual(f.jobs().map(job => job.status), ['done', 'done']);
  assert.equal(readFileSync(join(f.root, 'second'), 'utf8'), f.tip());
  const metrics = reportFinishMetrics(f.stateDir);
  assert.deepEqual(metrics.outcomes, { landed: 2 });
  assert.equal(metrics.phases.delivery.count, 2);
  assert.ok(metrics.counters.lockHeldMs.total + metrics.phases.delivery.total <= metrics.durationMs.total);
  for (const { tree } of [first, second]) assert.equal(existsSync(tree), false);
});

test('failed automatic delivery preserves the landed worktree and uncertain job', async () => {
  const f = fixture();
  const task = await f.create('fail');
  await assert.rejects(task.finish(), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /delivery|publication failure/i);
    return true;
  });
  assert.equal(existsSync(task.tree), true);
  assert.equal(existsSync(join(f.stateDir, 'finish.lock')), false);
  assert.deepEqual(f.jobs().map(job => job.status), ['uncertain']);
  assert.equal(f.jobs()[0].head, f.tip());
  assert.deepEqual(reportFinishMetrics(f.stateDir).outcomes, { landed_failed: 1 });
  assert.equal(git(task.tree, ['rev-parse', 'HEAD']).stdout.trim(), f.tip());
});

test('two pooled finishes overlap, then reverify the stale checkout before serialized landing', async () => {
  const f = fixture(true);
  const follower = await f.create('follower');
  const leader = await f.create('leader');
  const base = f.tip();
  const pending = follower.finish();
  const marker = join(f.root, 'follower-checked');
  let next;
  try {
    await waitWhileFinishing(pending, () => existsSync(marker));
    assert.equal(existsSync(join(f.stateDir, 'finish.lock')), false);
    await leader.finish();
    next = f.tip();
    assert.notEqual(next, base);
  } finally {
    writeFileSync(join(f.root, 'resume'), '');
    await Promise.allSettled([pending]);
  }
  await pending;
  const attempts = readFileSync(marker, 'utf8').trim().split('\n').map(row => JSON.parse(row));
  assert.deepEqual(attempts.map(row => row.baseSha), [base, next]);
  assert.notEqual(attempts[0].candidateSha, attempts[1].candidateSha);
  assert.equal(f.tip(), attempts[1].candidateSha);
  assert.deepEqual(f.jobs().map(job => job.status), ['done', 'done']);
  const metrics = reportFinishMetrics(f.stateDir);
  assert.equal(metrics.counters.candidateWaitMs.count, 2);
  assert.equal(metrics.counters.resourceRequests.total, 3);
  assert.equal(metrics.counters.resourceWaitMs.total, 6);
  assert.equal(metrics.counters.resourceMaxWaitMs.total, 4);
});
