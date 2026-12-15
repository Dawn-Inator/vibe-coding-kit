import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../src/delivery/index.mjs';
import { requireAdmission } from '../../src/policy/index.mjs';
import { sanitizedGitEnv } from '../../src/git-environment.mjs';

const components = 'quality,architecture,policy,release';
const policy = (root, action, opts = {}) => run(root, 'policy', { positional: ['policy', action], ...opts });
const plan = (root, branch, opts = {}) => policy(root, 'plan', { branch, ...opts });
const invoke = (root, opts = {}) => policy(root, 'run', { execute: 'yes', ...opts });
const read = (root, name) => JSON.parse(readFileSync(join(root, name), 'utf8'));
const git = (root, ...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', env: sanitizedGitEnv() }).trim();
function edit(root, name, change) {
  const file = '.vibe-coding/delivery/' + name + '.json';
  const value = read(root, file);
  change(value);
  writeFileSync(join(root, file), JSON.stringify(value));
}
function commit(root) {
  git(root, 'add', '.');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  return git(root, 'rev-parse', 'HEAD');
}
async function fixture(t, opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kit-policy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = await run(root, 'init', {
    components,
    example: 'yes',
    branchMode: 'standard',
    testMode: 'standard',
    trigger: 'manual',
    ...opts,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return root;
}
function repo(root, branch) {
  git(root, 'init');
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/' + branch);
  return commit(root);
}

test('policy requires explicit opt-in and does not install live hooks or workflows', async (t) => {
  const root = await fixture(t, {
    components: 'quality',
    branchMode: undefined,
    testMode: undefined,
    trigger: undefined,
  });
  assert.equal(existsSync(join(root, '.vibe-coding/delivery/gates.json')), false);
  await assert.rejects(plan(root, 'main'), /not enabled/);
  await run(root, 'upgrade', { components, trigger: 'mixed', testMode: 'standard', branchMode: 'standard' });
  assert.equal(existsSync(join(root, '.vibe-coding/delivery/triggers/github.mjs')), true);
  assert.equal(existsSync(join(root, '.vibe-coding/delivery/triggers/pre-commit.mjs')), true);
  assert.equal(existsSync(join(root, '.github/workflows')), false);
  assert.equal((await run(root, 'doctor')).policy.ok, true);
  await assert.rejects(run(root, 'disable', { components: 'quality' }), /Disable policy/);
  await run(root, 'disable', { components: 'policy' });
  await assert.rejects(plan(root, 'develop'), /not enabled/);
  assert.equal((await run(root, 'doctor')).policy, undefined);
});
test('standard plan selects stages without running commands or creating acceptance evidence', async (t) => {
  const root = await fixture(t);
  for (const [branch, gate, environment] of [
    ['feature/account', 'feedback', 'dev'],
    ['alex/develop', 'landing', 'dev'],
    ['develop', 'develop', 'dev'],
    ['gate/staging', 'candidate', 'stg'],
    ['staging', 'staging', 'stg'],
    ['main', 'production', 'prod'],
  ]) {
    const p = await plan(root, branch);
    assert.equal(p.ok, true, JSON.stringify(p));
    assert.equal(p.admitted, false);
    assert.equal(p.plan.gate, gate);
    assert.equal(p.plan.environment, environment);
    assert.deepEqual(p.plan.integrations, ['main', 'staging'].includes(branch) ? ['contract', 'checkout'] : []);
  }
  for (const branch of ['other', 'feature/develop', 'feature/foo/bar', '../main'])
    assert.equal((await plan(root, branch)).ok, false);
  assert.equal((await plan(root, 'main', { environment: 'dev' })).ok, false);
  assert.equal((await plan(root, 'develop', { event: 'push' })).ok, false);
  assert.equal((await policy(root, 'run')).ok, false);
  assert.equal(existsSync(join(root, '.kit-delivery')), false);
});
test('single, dual, strict and custom choices persist, lightweight selection never truncates modules', async (t) => {
  const root = await fixture(t, { branchMode: 'single' });
  assert.equal((await plan(root, 'develop')).ok, false);
  assert.equal((await plan(root, 'main')).plan.release, true);
  await run(root, 'upgrade', { branchMode: 'dual', testMode: 'strict' });
  assert.equal((await plan(root, 'develop')).plan.scope, 'all');
  assert.equal((await plan(root, 'staging')).ok, false);
  await run(root, 'upgrade', { branchMode: 'standard', testMode: 'light' });
  assert.equal((await plan(root, 'feature/fix')).plan.modules.length, 0);
  edit(root, 'test-policy', (p) => (p.lightTaskIds = ['unit']));
  const p = await plan(root, 'develop');
  assert.deepEqual(p.plan.deferred, ['stock']);
  assert.deepEqual(
    p.plan.modules.map((m) => m.id),
    ['orders', 'client'],
  );
  const custom = await fixture(t, { branchMode: 'custom', testMode: 'custom' });
  assert.equal((await policy(custom, 'check')).ok, false);
  edit(custom, 'branch-policy', (p) => {
    p.configured = true;
    p.branches.at(-1).pattern = 'trunk';
  });
  edit(custom, 'gates', (p) => (p.configured = true));
  assert.equal((await plan(custom, 'trunk')).plan.environment, 'prod');
  assert.deepEqual((await run(custom, 'upgrade', { check: true })).writes, []);
});
test('weakened production, unsafe precommit, unknown commands and duplicate mappings fail closed', async (t) => {
  for (const [file, mutate] of [
    ['gates', (p) => (p.gates.production.release = false)],
    ['gates', (p) => (p.gates.staging.scope = 'affected')],
    ['gates', (p) => (p.gates.precommit.scope = 'all')],
    ['gates', (p) => p.gates.feedback.checks.push('unknown')],
    ['branch-policy', (p) => p.branches.push(p.branches[0])],
    ['test-policy', (p) => (p.events = ['typo'])],
  ]) {
    const root = await fixture(t);
    edit(root, file, mutate);
    assert.equal((await policy(root, 'check')).ok, false);
  }
});
test('affected plans expand for shared and unowned paths, ignore no unknown changes', async (t) => {
  const root = await fixture(t);
  const base = repo(root, 'develop');
  appendFileSync(join(root, 'orders/service.mjs'), '\n// changed');
  let revision = commit(root);
  assert.deepEqual(
    (await plan(root, 'develop', { base, revision })).plan.modules.map((m) => m.id),
    ['orders'],
  );
  appendFileSync(join(root, 'shared/api.mjs'), '\n// shared');
  revision = commit(root);
  assert.equal((await plan(root, 'develop', { base, revision })).plan.modules.length, 3);
  writeFileSync(join(root, 'other.txt'), 'extra');
  revision = commit(root);
  assert.equal((await plan(root, 'develop', { base, revision })).plan.reason, 'unknown-impact');
  assert.equal((await plan(root, 'main', { base, revision })).ok, false);
});
test('dynamic zero counts and failing static checks block before module execution', async (t) => {
  for (const type of ['static', 'dynamic']) {
    const root = await fixture(t);
    edit(root, 'test-policy', (p) =>
      p.checks.push({
        id: 'extra',
        type,
        weight: 'light',
        timeoutMs: 5000,
        command: [
          'node',
          '-e',
          type === 'static' ? 'process.exit(1)' : 'console.log(JSON.stringify({passed:0,failed:0,skipped:0}))',
        ],
      }),
    );
    edit(root, 'gates', (p) => p.gates.develop.checks.push('extra'));
    repo(root, 'develop');
    const result = await invoke(root);
    assert.equal(result.blockedAt, type, JSON.stringify(result));
    assert.equal(result.admitted, false);
    assert.equal(existsSync(join(root, '.kit-delivery/runs')), false);
  }
});
test('precommit cannot issue release evidence, dirty checkout and branch spoofing fail', async (t) => {
  const root = await fixture(t, { trigger: 'mixed' });
  repo(root, 'main');
  const result = await invoke(root, { event: 'pre-commit' });
  assert.equal(result.admittedFor, 'precommit', JSON.stringify(result));
  assert.equal(result.admissionPath, undefined);
  assert.equal((await invoke(root, { branch: 'develop' })).ok, false);
  appendFileSync(join(root, 'stock/check.mjs'), '\n// unstaged');
  assert.equal((await invoke(root, { event: 'pre-commit' })).ok, false);
  assert.equal((await invoke(root)).ok, false);
});
test('actual release gate binds its decision to the candidate and policy, rejected after tampering', async (t) => {
  const root = await fixture(t);
  edit(root, 'release', (r) => (r.environments.stg.requireArtifact = false));
  const revision = repo(root, 'staging');
  const output = await invoke(root);
  assert.equal(output.admitted, true, JSON.stringify(output));
  const candidate = output.candidate.evidencePath;
  const opts = { revision, environment: 'stg', candidate };
  await requireAdmission(root, components.split(','), opts);
  // An identical external checkout can verify the same record, but changing its checker invalidates it.
  const external = mkdtempSync(join(tmpdir(), 'kit-external-'));
  t.after(() => rmSync(external, { recursive: true, force: true }));
  for (const file of [
    'cli.mjs',
    'src/git-environment.mjs',
    ...['architecture', 'delivery', 'policy', 'env-config', 'quality', 'pool', 'release'].map((x) => 'src/' + x),
  ]) {
    cpSync(new URL('../../' + file, import.meta.url), join(external, file), { recursive: true });
  }
  const other = await import(pathToFileURL(join(external, 'src/policy/index.mjs')).href);
  await other.requireAdmission(root, components.split(','), opts);
  appendFileSync(join(external, 'src/architecture/index.mjs'), '\n// implementation drift');
  await assert.rejects(other.requireAdmission(root, components.split(','), opts), /stale/);
  const original = readFileSync(join(root, candidate));
  writeFileSync(join(root, candidate), '{}');
  await assert.rejects(requireAdmission(root, components.split(','), opts), /stale/);
  writeFileSync(join(root, candidate), original);
  const retried = await invoke(root, { runId: output.quality.runId });
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(retried.quality, undefined);
  const gate = read(root, output.admissionPath);
  gate.policyDigest = 'stale';
  writeFileSync(join(root, output.admissionPath), JSON.stringify(gate));
  await assert.rejects(
    run(root, 'release', { ...opts, positional: ['release', 'deploy'], approve: 'yes' }),
    /stale/,
  );
});
test('a failing release leaves passed module receipts intact and grants no admission', async (t) => {
  const root = await fixture(t);
  edit(root, 'release', (r) => (r.environments.stg.requireArtifact = false));
  writeFileSync(join(root, 'integration/e2e-fail.flag'), 'fail');
  repo(root, 'staging');
  const outcome = await invoke(root);
  assert.equal(outcome.blockedAt, 'release', JSON.stringify(outcome));
  assert.equal(
    outcome.quality.receipts.every((r) => r.status === 'passed'),
    true,
  );
  assert.equal(outcome.admissionPath, undefined);
  assert.equal(existsSync(join(root, '.kit-delivery/gates')), false);
});

test('GitHub events use the trusted target and PR evidence cannot admit deployment', async (t) => {
  const root = await fixture(t, { trigger: 'mixed' });
  edit(root, 'release', (r) => (r.environments.stg.requireArtifact = false));
  const revision = repo(root, 'feature/review');
  const eventPath = join(root, '.git', 'payload.json');
  const repoInfo = { full_name: 'org/project' };
  const payload = {
    repository: repoInfo,
    pull_request: {
      base: { ref: 'staging', repo: repoInfo },
      head: { repo: repoInfo },
      merge_commit_sha: revision,
    },
  };
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_SHA: revision,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REF: 'refs/pull/11/merge',
    GITHUB_BASE_REF: 'staging',
    GITHUB_REPOSITORY: repoInfo.full_name,
  };
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
    process.env[key] = value;
  }
  writeFileSync(eventPath, JSON.stringify(payload));
  const pr = await invoke(root, { event: 'pr' });
  assert.equal(pr.ok, true, JSON.stringify(pr));
  assert.equal(pr.plan.branch, 'staging');
  assert.equal(pr.admissionPath, undefined);
  assert.equal((await invoke(root)).ok, false);
  payload.pull_request.head.repo = { full_name: 'another/user' };
  writeFileSync(eventPath, JSON.stringify(payload));
  assert.equal((await invoke(root, { event: 'pr' })).ok, false);
  process.env.GITHUB_REF = 'refs/heads/develop';
  process.env.GITHUB_EVENT_NAME = 'push';
  writeFileSync(
    eventPath,
    JSON.stringify({ repository: repoInfo, ref: process.env.GITHUB_REF, after: '0'.repeat(40) }),
  );
  assert.equal((await invoke(root, { event: 'push' })).ok, false);
});
