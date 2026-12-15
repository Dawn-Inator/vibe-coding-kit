import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run as delivery } from '../../src/delivery/index.mjs';
import { run } from '../../src/dispatch/index.mjs';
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
