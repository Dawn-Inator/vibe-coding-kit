import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
  appendFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../src/delivery/index.mjs';
import { requireAdmission } from '../../src/policy/index.mjs';
import { selectPolicy } from '../../src/policy/selection.mjs';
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
  assert.equal((await plan(root, 'feature/fix')).plan.modules.length, 3);
  edit(root, 'test-policy', (p) => (p.lightTaskIds = ['unit']));
  const p = await plan(root, 'develop');
  assert.deepEqual(p.plan.deferred, ['stock']);
  assert.deepEqual(
    p.plan.modules.map((m) => m.id),
    ['orders', 'client'],
  );
  assert.equal(
    p.plan.modules.some((m) => m.id === 'stock'),
    false,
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
test('custom failures block admission but independent modules still collect evidence', async (t) => {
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
    assert.equal(result.gatePassed, false);
    assert.equal(result.stages.admission, 'not-granted');
    assert.equal(result.admitted, false);
    assert.ok(result.quality, JSON.stringify(result));
    assert.equal(result.quality.receipts.length, 3);
  }
});
test('precommit cannot issue release evidence, dirty checkout and branch spoofing fail', async (t) => {
  const root = await fixture(t, { trigger: 'mixed' });
  repo(root, 'main');
  const result = await invoke(root, { event: 'pre-commit' });
  assert.equal(result.gatePassed, true, JSON.stringify(result));
  assert.equal(result.gate, 'precommit');
  assert.equal(result.admitted, false);
  assert.equal(result.admittedFor, undefined);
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
  assert.equal(output.gatePassed, true);
  assert.equal(output.stages.admission, 'granted');
  const candidate = output.candidate.evidencePath;
  const opts = { revision, environment: 'stg', candidate };
  await requireAdmission(root, components.split(','), opts);
  // An identical external checkout can verify the same record, but changing its checker invalidates it.
  const external = mkdtempSync(join(tmpdir(), 'kit-external-'));
  t.after(() => rmSync(external, { recursive: true, force: true }));
  for (const file of ['cli.mjs', 'src']) {
    cpSync(new URL('../../' + file, import.meta.url), join(external, file), { recursive: true });
  }
  mkdirSync(join(external, 'templates/delivery'), { recursive: true });
  cpSync(new URL('../../templates/delivery/policy', import.meta.url), join(external, 'templates/delivery/policy'), { recursive: true });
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
  assert.equal(pr.gatePassed, true);
  assert.equal(pr.admitted, false);
  assert.equal(pr.stages.admission, 'not-granted');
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

test('dynamic-only defaults need quality but not architecture or registry', async (t) => {
  const root = await fixture(t, { components: 'quality,policy', testMode: 'light' });
  assert.equal(existsSync(join(root, 'engineering/testing/registry/suites.json')), false);
  const preview = await plan(root, 'develop');
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.plan.scope, 'affected-light');
  assert.deepEqual(preview.plan.static, []);
  assert.equal(preview.plan.modules.length, 3);
  assert.equal((await plan(root, 'develop', { event: 'pre-commit' })).ok, false);
  assert.equal((await plan(root, 'main')).ok, false);
});

test('formal release cannot disable architecture and missing component blocks release execution', async (t) => {
  const root = await fixture(t, { components: 'quality,policy,release' });
  edit(root, 'gates', (p) => (p.gates.production.architecture = false));
  assert.equal((await policy(root, 'check')).ok, false);
  edit(root, 'gates', (p) => delete p.gates.production.architecture);
  edit(root, 'release', (r) => (r.environments.stg.requireArtifact = false));
  repo(root, 'staging');
  const result = await invoke(root);
  assert.match(result.error, /Architecture component is required/);
});

test('manual run with no verified baseline includes earlier untested commits', async (t) => {
  const root = await fixture(t, { components: 'quality,policy' });
  const base = repo(root, 'develop');
  appendFileSync(join(root, 'orders/service.mjs'), '\n// first untested commit');
  commit(root);
  appendFileSync(join(root, 'stock/service.mjs'), '\n// second untested commit');
  const revision = commit(root);
  const result = await invoke(root);
  assert.equal(result.plan.revision, revision);
  assert.equal(result.plan.reason, 'no-base');
  assert.deepEqual(
    result.plan.modules.map((m) => m.id),
    ['orders', 'stock', 'client'],
  );
  const scoped = await invoke(root, { base });
  assert.deepEqual(
    scoped.plan.modules.map((m) => m.id),
    ['orders', 'stock'],
  );
});

test('custom checks reject cross-group dependencies and collect independent results', async (t) => {
  const root = await fixture(t, { components: 'quality,policy' });
  edit(root, 'test-policy', (p) => {
    p.maxParallel = 2;
    p.checks.push(
      {
        id: 'fails',
        type: 'dynamic',
        weight: 'light',
        command: ['node', '-e', 'process.exit(1)'],
        timeoutMs: 5000,
      },
      {
        id: 'dependent',
        type: 'dynamic',
        weight: 'light',
        command: ['node', '-e', 'process.exit(0)'],
        timeoutMs: 5000,
        dependsOn: ['fails'],
        reason: 'requires first result',
      },
      {
        id: 'independent',
        type: 'dynamic',
        weight: 'light',
        command: ['node', '-e', 'console.log(JSON.stringify({passed:1,failed:0,skipped:0}))'],
        timeoutMs: 5000,
      },
    );
  });
  edit(root, 'gates', (p) => (p.gates.develop.checks = ['fails', 'dependent', 'independent']));
  repo(root, 'develop');
  const result = await invoke(root);
  assert.deepEqual(
    result.dynamic.map((x) => x.status),
    ['failed', 'blocked', 'passed'],
  );
  assert.equal(result.quality.receipts.length, 3);
  edit(root, 'gates', (p) => (p.gates.develop.checks = ['dependent']));
  assert.equal((await policy(root, 'check')).ok, false);
});

test('push before and PR base select affected modules, absent baselines expand safely', async (t) => {
  const root = await fixture(t, { components: 'quality,policy', trigger: 'mixed' });
  const base = repo(root, 'develop');
  appendFileSync(join(root, 'orders/service.mjs'), '\n// changed');
  const revision = commit(root);
  const eventPath = join(root, '.git', 'policy-event.json');
  const repoInfo = { full_name: 'org/project' };
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_SHA: revision,
    GITHUB_EVENT_NAME: 'push',
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REF: 'refs/heads/develop',
    GITHUB_REPOSITORY: repoInfo.full_name,
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => (previous === undefined ? delete process.env[key] : (process.env[key] = previous)));
    process.env[key] = value;
  }
  writeFileSync(
    eventPath,
    JSON.stringify({ repository: repoInfo, ref: env.GITHUB_REF, before: base, after: revision }),
  );
  let result = await invoke(root, { event: 'push' });
  assert.deepEqual(
    result.plan.modules.map((m) => m.id),
    ['orders'],
  );
  assert.match((await invoke(root, { event: 'push', base })).error, /Cannot override event baseline/);
  assert.equal((await plan(root, 'develop', { event: 'push', base, revision })).ok, true);
  writeFileSync(
    eventPath,
    JSON.stringify({ repository: repoInfo, ref: env.GITHUB_REF, before: '0'.repeat(40), after: revision }),
  );
  result = await invoke(root, { event: 'push' });
  assert.equal(result.plan.modules.length, 3);
  assert.match((await invoke(root, { event: 'push', base })).error, /Cannot override event baseline/);
  process.env.GITHUB_EVENT_NAME = 'pull_request';
  process.env.GITHUB_REF = 'refs/pull/1/merge';
  const previousBaseRef = process.env.GITHUB_BASE_REF;
  t.after(() =>
    previousBaseRef === undefined
      ? delete process.env.GITHUB_BASE_REF
      : (process.env.GITHUB_BASE_REF = previousBaseRef),
  );
  process.env.GITHUB_BASE_REF = 'develop';
  writeFileSync(
    eventPath,
    JSON.stringify({
      repository: repoInfo,
      pull_request: {
        base: { ref: 'develop', sha: base, repo: repoInfo },
        head: { repo: repoInfo },
        merge_commit_sha: revision,
      },
    }),
  );
  result = await invoke(root, { event: 'pr' });
  assert.deepEqual(
    result.plan.modules.map((m) => m.id),
    ['orders'],
  );
  assert.match((await invoke(root, { event: 'pr', base })).error, /Cannot override event baseline/);
});

test('cross-type dependencies and cross-domain exclusive resources share scheduling', async (t) => {
  const root = await fixture(t, { components: 'quality,policy' });
  edit(root, 'test-policy', (p) => {
    p.maxParallel = 1;
    p.checks.push(
      {
        id: 'compile',
        type: 'static',
        weight: 'light',
        command: ['node', '-e', 'process.exit(0)'],
        timeoutMs: 5000,
      },
      {
        id: 'probe',
        type: 'dynamic',
        weight: 'light',
        command: ['node', '-e', 'console.log(JSON.stringify({passed:1,failed:0,skipped:0}))'],
        timeoutMs: 5000,
        dependsOn: ['compile'],
        reason: 'probe requires compilation',
      },
    );
  });
  edit(root, 'gates', (p) => (p.gates.develop.checks = ['compile', 'probe']));
  repo(root, 'develop');
  const result = await invoke(root);
  assert.equal(result.static[0].status, 'passed');
  assert.equal(result.dynamic[0].status, 'passed');
  edit(root, 'test-policy', (p) =>
    Object.assign(p.checks[0], { execution: 'exclusive', exclusiveResource: 'fixture-db', reason: 'uses db' }),
  );
  edit(root, 'quality', (p) =>
    Object.assign(p.modules[0].tasks[0], {
      execution: 'exclusive',
      exclusiveResource: 'fixture-db',
      reason: 'uses db',
    }),
  );
  commit(root);
  const shared = await invoke(root);
  assert.equal(shared.ok, true, JSON.stringify(shared));
});

test('standard includes mixed-weight modules while light defers them without partial receipts', async (t) => {
  const root = await fixture(t, { components: 'quality,policy', testMode: 'standard' });
  edit(root, 'test-policy', (p) => (p.lightTaskIds = ['unit']));
  let preview = await plan(root, 'develop');
  assert.equal(preview.plan.scope, 'affected');
  assert.deepEqual(preview.plan.modules.find((m) => m.id === 'stock').tasks, ['unit', 'contract']);
  await run(root, 'upgrade', { testMode: 'light' });
  preview = await plan(root, 'develop');
  assert.deepEqual(preview.plan.deferred, ['stock']);
  assert.ok(!preview.plan.modules.some((m) => m.id === 'stock'));
  repo(root, 'develop');
  const outcome = await invoke(root);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.ok(!outcome.quality.receipts.some((receipt) => receipt.module === 'stock'));
});

test('custom checks and quality tasks share a one-slot pool', async (t) => {
  const root = await fixture(t, { components: 'quality,policy,pool' });
  const code = [
    "const fs = require('node:fs')",
    "try { fs.mkdirSync('.kit-delivery/shared-probe-lock') } catch { process.exit(2) }",
    "setTimeout(() => { fs.rmdirSync('.kit-delivery/shared-probe-lock'); console.log(JSON.stringify({passed:1,failed:0,skipped:0})) }, 200)",
  ].join(';');
  edit(root, 'pool', (p) => {
    const host = p.hosts[0];
    host.slots = 1;
    host.physicalSlots = 1;
    host.resources.cpu = 1;
    host.physicalResources.cpu = 1;
    host.modules.push('policy');
  });
  edit(root, 'quality', (p) => {
    p.modules[0].tasks[0].command = ['node', '-e', code];
  });
  edit(root, 'test-policy', (p) => {
    p.checks.push({
      id: 'probe',
      type: 'dynamic',
      weight: 'light',
      command: ['node', '-e', code],
      timeoutMs: 5000,
    });
  });
  edit(root, 'gates', (p) => p.gates.develop.checks.push('probe'));
  mkdirSync(join(root, '.kit-delivery'), { recursive: true });
  repo(root, 'develop');
  const result = await invoke(root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.dynamic[0].status, 'passed');
  assert.equal(result.quality.receipts.length, 3);
});

test('a later successful affected push remains feedback after an earlier module failure', async (t) => {
  const root = await fixture(t, { components: 'quality,policy', trigger: 'push' });
  const initial = repo(root, 'develop');
  writeFileSync(join(root, 'orders/check.mjs'), 'console.log(JSON.stringify({passed:0,failed:1,skipped:0}));\n');
  const ordersRevision = commit(root);
  const eventPath = join(root, '.git', 'policy-event.json');
  const repoInfo = { full_name: 'org/project' };
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_EVENT_NAME: 'push',
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REF: 'refs/heads/develop',
    GITHUB_REPOSITORY: repoInfo.full_name,
    GITHUB_SHA: ordersRevision,
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => (previous === undefined ? delete process.env[key] : (process.env[key] = previous)));
    process.env[key] = value;
  }
  writeFileSync(
    eventPath,
    JSON.stringify({ repository: repoInfo, ref: env.GITHUB_REF, before: initial, after: ordersRevision }),
  );
  const failed = await invoke(root, { event: 'push' });
  assert.equal(failed.ok, false, JSON.stringify(failed));
  assert.deepEqual(
    failed.plan.modules.map((m) => m.id),
    ['orders'],
  );
  assert.equal(failed.quality.receipts[0].status, 'failed');
  appendFileSync(join(root, 'stock/service.mjs'), '\n// independent change');
  const stockRevision = commit(root);
  process.env.GITHUB_SHA = stockRevision;
  writeFileSync(
    eventPath,
    JSON.stringify({ repository: repoInfo, ref: env.GITHUB_REF, before: ordersRevision, after: stockRevision }),
  );
  const stock = await invoke(root, { event: 'push' });
  assert.equal(stock.ok, true, JSON.stringify(stock));
  assert.equal(stock.admitted, false);
  assert.equal(stock.feedbackOnly, true);
  assert.equal(stock.gatePassed, true);
  assert.equal(stock.stages.admission, 'not-granted');
  assert.deepEqual(stock.checkedModules, ['stock']);
  assert.deepEqual(stock.unverifiedModules, ['orders', 'client']);
  assert.equal(stock.admittedFor, undefined);
  assert.equal(stock.admissionPath, undefined);
  assert.deepEqual(
    stock.quality.receipts.map((receipt) => receipt.module),
    ['stock'],
  );
  assert.equal(stock.quality.receipts[0].status, 'passed');
});

test('rapid selection accepts only its manual standard profile', async () => {
  const chosen = await selectPolicy({ branchMode: 'rapid', testMode: 'standard', trigger: 'manual' });
  assert.equal(chosen.files['branch-policy.json'].profile, 'rapid');
  assert.deepEqual(
    chosen.files['branch-policy.json'].branches.map((row) => row.pattern),
    ['dev', 'main'],
  );
  await assert.rejects(
    selectPolicy({ branchMode: 'rapid', testMode: 'light', trigger: 'manual' }),
    /Rapid requires/,
  );
  await assert.rejects(
    selectPolicy({ branchMode: 'rapid', testMode: 'standard', trigger: 'push' }),
    /Rapid requires/,
  );
});

test('interactive rapid selection does not ask incompatible follow-up questions', async () => {
  const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  try {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    const chosen = await selectPolicy({ branchMode: 'rapid' });
    assert.deepEqual(chosen.selection, { branchMode: 'rapid', testMode: 'standard', trigger: 'manual' });
  } finally {
    if (stdinTTY) Object.defineProperty(process.stdin, 'isTTY', stdinTTY);
    else delete process.stdin.isTTY;
    if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY);
    else delete process.stdout.isTTY;
  }
});

test('rapid routes are manual feedback only even when every module passes', async (t) => {
  const root = await fixture(t, {
    components: 'quality,policy',
    branchMode: 'rapid',
    testMode: 'standard',
    trigger: 'manual',
  });
  const checked = await policy(root, 'check');
  assert.equal(checked.ok, true, JSON.stringify(checked));
  assert.equal(checked.profile, 'rapid');
  const devPlan = await plan(root, 'dev');
  const mainPlan = await plan(root, 'main');
  assert.equal(devPlan.plan.environment, 'dev');
  assert.equal(mainPlan.plan.environment, 'prod');
  for (const preview of [devPlan, mainPlan]) {
    assert.equal(preview.plan.feedbackOnly, true);
    assert.equal(preview.plan.release, false);
    assert.equal(preview.plan.architecture, false);
    assert.deepEqual(preview.plan.static, []);
  }
  assert.equal((await plan(root, 'develop')).ok, false);
  assert.equal((await plan(root, 'main', { event: 'push' })).ok, false);
  assert.equal((await plan(root, 'main', { environment: 'dev' })).ok, false);
  repo(root, 'main');
  const result = await invoke(root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.feedbackOnly, true);
  assert.equal(result.gatePassed, true);
  assert.equal(result.admitted, false);
  assert.equal(result.admissionPath, undefined);
  assert.deepEqual(result.unverifiedModules, []);
  assert.equal(result.checkedModules.length, 3);
  await assert.rejects(
    requireAdmission(root, ['quality', 'policy'], { environment: 'prod' }),
    /does not admit releases/,
  );
});

test('rapid refuses trigger, route, and gate edits instead of weakening formal profiles', async (t) => {
  const root = await fixture(t, { components: 'quality,policy', branchMode: 'rapid' });
  edit(root, 'test-policy', (p) => p.events.push('push'));
  assert.equal((await policy(root, 'check')).ok, false);
  edit(root, 'test-policy', (p) => (p.events = ['manual']));
  edit(root, 'branch-policy', (p) => (p.branches[1].environment = 'dev'));
  assert.equal((await policy(root, 'check')).ok, false);
  edit(root, 'branch-policy', (p) => (p.branches[1].environment = 'prod'));
  edit(root, 'gates', (p) => (p.gates['rapid-prod'].release = true));
  assert.equal((await policy(root, 'check')).ok, false);
  edit(root, 'gates', (p) => (p.gates['rapid-prod'].release = false));
  edit(root, 'branch-policy', (p) => delete p.profile);
  assert.equal((await policy(root, 'check')).ok, false);
  const invalidRoot = mkdtempSync(join(tmpdir(), 'kit-rapid-invalid-'));
  t.after(() => rmSync(invalidRoot, { recursive: true, force: true }));
  await assert.rejects(
    run(invalidRoot, 'init', {
      components: 'quality,policy',
      branchMode: 'rapid',
      testMode: 'standard',
      trigger: 'push',
    }),
    /Rapid requires test-mode standard and trigger manual/,
  );
  assert.deepEqual(readdirSync(invalidRoot), []);
});
