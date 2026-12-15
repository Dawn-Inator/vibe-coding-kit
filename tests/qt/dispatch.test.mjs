import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run as delivery } from '../../src/delivery/index.mjs';
import { run, cloudResult, coordinatorResult, aggregateResults, localResults } from '../../src/dispatch/index.mjs';
import { sanitizedGitEnv } from '../../src/git-environment.mjs';
const components = ['quality', 'architecture', 'policy', 'release'];
const invoke = (root, options = {}) =>
  run(root, { positional: ['test'], branch: 'develop', ...options }, components);
function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: sanitizedGitEnv() }).trim();
}
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-dispatch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const setup = await delivery(root, 'init', {
    components: components.join(','),
    example: 'yes',
    branchMode: 'standard',
    testMode: 'standard',
    trigger: 'manual',
    github: 'yes',
  });
  assert.equal(setup.ok, true);
  git(root, 'init');
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/develop');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  return { root, revision: git(root, 'rev-parse', 'HEAD') };
}
test('planning is nonexecuting and selection respects policy', async (t) => {
  const { root, revision } = await fixture(t);
  const result = await invoke(root, { revision });
  assert.equal(result.status, 'planned');
  assert.equal(result.admitted, false);
  assert.ok(result.modules.length);
  assert.equal((await invoke(root, { revision, module: 'unknown' })).ok, false);
  assert.equal((await invoke(root, { revision, event: 'push' })).ok, false);
});
test('execution rejects wrong revision or dirty checkout before handoff', async (t) => {
  const { root, revision } = await fixture(t);
  assert.equal(
    (await invoke(root, { execute: 'yes', executor: 'github', revision: 'a'.repeat(40) })).ok,
    false,
  );
  writeFileSync(join(root, 'untracked'), 'dirty');
  assert.equal((await invoke(root, { execute: 'yes', executor: 'github', revision })).ok, false);
});
test('github is a manual handoff and never reports tests passed', async (t) => {
  const { root, revision } = await fixture(t);
  const result = await invoke(root, { execute: 'yes', executor: 'github', revision, runner: 'trusted' });
  assert.equal(result.status, 'manual-handoff');
  assert.equal(result.admitted, false);
  assert.ok(result.dispatchInputs.length);
  assert.equal(result.dispatchInputs[0].revision, revision);
  assert.equal(result.receipts, undefined);
});

test('onboarding controls default executor and disabled transports', async (t) => {
  const { root, revision } = await fixture(t);
  const file = join(root, '.vibe-coding/delivery/install.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.onboarding = { testing: 'remote', github: false };
  writeFileSync(file, JSON.stringify(state));
  assert.equal((await invoke(root, { revision })).ok, false); // coordinator not installed
  state.components.push('coordinator');
  writeFileSync(file, JSON.stringify(state));
  const remote = await run(root, { positional: ['test'], revision }, [...components, 'coordinator']);
  assert.equal(remote.executor, 'coordinator');
  assert.equal(remote.branch, 'develop');
  assert.equal(
    (await run(root, { positional: ['test'], revision, executor: 'github' }, [...components, 'coordinator']))
      .ok,
    false,
  );
  state.onboarding.testing = 'hybrid';
  writeFileSync(file, JSON.stringify(state));
  assert.equal(
    (await run(root, { positional: ['test'], revision }, [...components, 'coordinator'])).executor,
    'coordinator',
  );
});

test('configured executor takes precedence and explicit executor overrides', async t => {
  const { root, revision } = await fixture(t);
  const file = join(root, '.vibe-coding/delivery/install.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.onboarding = { testing: 'remote', executor: 'local', github: true };
  writeFileSync(file, JSON.stringify(state));
  const local = await invoke(root, { revision });
  assert.equal(local.executor, 'local');
  assert.equal(local.stages.execution, 'not-run');
  assert.equal(local.stages.acceptance, 'not-run');
  assert.equal((await invoke(root, { revision, executor: 'github' })).executor, 'github');
});
test('cloud-agent requires enabled component and explicit module, runner and revision', async t => {
  const { root, revision } = await fixture(t);
  assert.equal((await invoke(root, { revision, executor: 'cloud-agent', module: 'orders', runner: 'runner' })).ok, false);
  const file = join(root, '.vibe-coding/delivery/install.json');
  const state = JSON.parse(readFileSync(file, 'utf8')); state.components.push('cloud-agent');
  state.onboarding = { testing: 'remote', executor: 'cloud-agent', github: false };
  writeFileSync(file, JSON.stringify(state));
  writeFileSync(join(root, '.vibe-coding/delivery/cloud-agent.json'), JSON.stringify({ version: 1, project: 'demo', operations: ['module-test'] }));
  git(root, 'add', '.'); git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'cloud');
  const head = git(root, 'rev-parse', 'HEAD');
  const options = { positional: ['test'], branch: 'develop', revision: head, module: 'orders', runner: 'runner' };
  const plan = await run(root, options, [...components, 'cloud-agent']);
  assert.equal(plan.ok, true); assert.equal(plan.stages.execution, 'not-run');
  assert.equal(plan.cloudAgent.request.module, 'orders'); assert.ok(plan.cloudAgent.request.requestId);
  assert.equal((await run(root, { ...options, execute: 'yes' }, [...components, 'cloud-agent'])).ok, false);
});

test('cloud agent replay reflects actual state, not a new submission', () => {
  assert.deepEqual(cloudResult({ ok: true, replayed: true, result: { state: 'failed' } }), { execution: 'failed', replayed: true });
  assert.equal(cloudResult({ ok: true, result: { state: 'succeeded' } }).execution, 'passed');
  assert.equal(cloudResult({ ok: true, result: { state: 'submitted' } }).execution, 'queued');
  assert.equal(cloudResult({ ok: false }).execution, 'unknown');
});
test('coordinator replay and mixed states preserve module evidence', () => {
  const finished = coordinatorResult('one', { ok: true, replayed: true, job: { state: 'finished' }, receiptStatus: 'failed' });
  const queued = coordinatorResult('two', { ok: true, replayed: false, job: { state: 'queued' } });
  assert.equal(finished.execution, 'failed'); assert.equal(finished.ok, false); assert.equal(finished.replayed, true);
  assert.equal(queued.execution, 'queued');
  assert.equal(coordinatorResult('x', { ok: true, job: { state: 'finished' } }).execution, 'unknown');
  assert.equal(coordinatorResult('x', { ok: true, job: { state: 'cancelled' } }).execution, 'cancelled');
  assert.equal(aggregateResults([finished, queued]).status, 'mixed');
  assert.equal(aggregateResults([queued, coordinatorResult('bad', { ok: false })]).status, 'partial-submission');
  assert.equal(aggregateResults([finished]).ok, false);
});

test('local preserves queue, assertion, cancellation and infrastructure classifications', () => {
  const receipts = [
    { module: 'assertion', status: 'failed', tasks: [{ id: 'test', status: 'failed', counts: { failed: 1 } }] },
    { module: 'queue', status: 'blocked', tasks: [{ id: 'test', status: 'blocked', reasonCode: 'HOST_QUEUE_TIMEOUT' }] },
    { module: 'cancel', status: 'cancelled', tasks: [] },
    { module: 'infra', status: 'infra', tasks: [{ id: 'test', status: 'infra' }] },
  ];
  const result = localResults(receipts.map(r => r.module), { ok: false, receipts });
  assert.equal(result.execution, 'partial'); assert.equal(result.ok, false);
  assert.equal(result.modules[0].execution, 'failed');
  assert.equal(result.modules[1].execution, 'blocked');
  assert.equal(result.modules[1].tasks[0].reasonCode, 'HOST_QUEUE_TIMEOUT');
  assert.equal(result.modules[2].execution, 'cancelled');
  assert.equal(result.modules[3].execution, 'unknown'); assert.equal(result.modules[3].status, 'infra');
  assert.equal(localResults(['x'], { ok: false, receipts: [], errors: ['failure'] }).execution, 'unknown');
});
test('coordinator mixed successful live states remain accepted without acceptance', () => {
  const queued = coordinatorResult('a', { ok: true, job: { state: 'queued' }, replayed: false });
  const running = coordinatorResult('b', { ok: true, job: { state: 'running' }, replayed: true });
  const passed = coordinatorResult('c', { ok: true, job: { state: 'finished' }, replayed: true, receiptStatus: 'passed' });
  assert.deepEqual(aggregateResults([queued, running, passed]), { execution: 'partial', status: 'mixed', ok: true });
});
