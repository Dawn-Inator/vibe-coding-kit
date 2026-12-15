import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupPlan } from '../../src/onboarding/plan.mjs';
import { run } from '../../src/delivery/index.mjs';

test('acceptance controls installed components and topology has one view', () => {
  for (const [acceptance, expected] of [
    ['feedback', []],
    ['integration', ['release']],
    ['release', ['release', 'architecture']],
  ]) {
    const p = setupPlan({ profile: 'standard', testing: 'local', acceptance });
    for (const component of ['quality', 'pool', 'policy']) assert.ok(p.components.includes(component));
    for (const component of ['release', 'architecture'])
      assert.equal(p.components.includes(component), expected.includes(component));
    assert.ok(p.files['.vibe-coding/delivery/network/topology.json']);
    assert.equal(p.files['.vibe-coding/delivery/network/fleet.json'], undefined);
    assert.equal(p.files['.vibe-coding/delivery/network/aliyun.json'], undefined);
  }
});

test('exclusive pool and disable github work through setup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-qt-'));
  try {
    const a = await run(root, 'setup', {
      profile: 'standard',
      testing: 'local',
      github: 'yes',
      confirm: 'yes',
    });
    assert.equal(a.ok, true);
    const b = await run(root, 'setup', { pool: 'exclusive', github: 'no', confirm: 'yes' });
    assert.equal(b.ok, true);
    assert.equal(b.onboarding.slots, 1);
    assert.equal(b.onboarding.pool, 'exclusive');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor rejects modified workflows and reports valid changed config', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-qt-doctor-'));
  try {
    await run(root, 'setup', { profile: 'standard', testing: 'local', github: 'yes', confirm: 'yes' });
    const path = join(root, '.vibe-coding/delivery/estate.json');
    const model = JSON.parse(readFileSync(path));
    model.project = 'custom-project';
    writeFileSync(path, JSON.stringify(model));
    const doctor = await run(root, 'doctor');
    assert.ok(doctor.customized.includes('.vibe-coding/delivery/estate.json'));
    writeFileSync(join(root, '.github/workflows/kit-module.yml'), 'changed');
    assert.equal((await run(root, 'doctor')).ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('direct exclusive init and github removal preserve unrelated workflows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-direct-'));
  try {
    const init = await run(root, 'init', { components: 'quality,pool', pool: 'exclusive', github: 'yes' });
    assert.equal(init.ok, true);
    const pool = JSON.parse(readFileSync(join(root, '.vibe-coding/delivery/pool.json')));
    assert.equal(pool.mode, 'exclusive');
    assert.equal(pool.hosts[0].slots, 1);
    const custom = join(root, '.github/workflows/unrelated.yml');
    writeFileSync(custom, 'untouched');
    const upgraded = await run(root, 'upgrade', { github: 'no' });
    assert.equal(upgraded.ok, true);
    assert.equal(readFileSync(custom, 'utf8'), 'untouched');
    assert.throws(() => readFileSync(join(root, '.github/workflows/kit-module.yml')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor accepts edited starter and rejects invalid pool', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-doctor-test-'));
  try {
    await run(root, 'setup', { profile: 'standard', testing: 'local', confirm: 'yes' });
    const starter = 'engineering/testing/modules/app/unit/check.mjs';
    writeFileSync(join(root, starter), 'process.exitCode = 0;\n');
    const checked = await run(root, 'doctor');
    assert.ok(checked.customized.includes(starter));
    assert.ok(!checked.problems.some((p) => p.includes(starter)));
    writeFileSync(
      join(root, '.vibe-coding/delivery/pool.json'),
      JSON.stringify({ version: 1, mode: 'exclusive', hosts: [] }),
    );
    assert.ok((await run(root, 'doctor')).problems.some((p) => p.includes('pool.json')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('executor selection is explicit and chooses only the coordinator when requested', async () => {
  const { normalizeSetup, summary } = await import('../../src/onboarding/choices.mjs');
  assert.equal(normalizeSetup({ profile: 'rapid' }).executor, undefined);
  const remote = setupPlan({ profile: 'standard', testing: 'remote' });
  assert.equal(remote.config.executor, 'github');
  assert.equal(remote.config.provider, 'aliyun');
  assert.equal(remote.components.includes('coordinator'), false);
  const independent = setupPlan({ profile: 'scale', testing: 'hybrid', github: 'no' });
  assert.equal(independent.config.executor, 'coordinator');
  assert.ok(independent.components.includes('coordinator'));
  assert.ok(!Object.hasOwn(independent.files['.vibe-coding/delivery/machine-plan.json'], 'pool'));
  assert.ok(independent.machines.pool);
  assert.throws(() => normalizeSetup({ profile: 'standard', testing: 'off', executor: 'local' }));
  assert.throws(() => normalizeSetup({ profile: 'standard', testing: 'remote', executor: 'local' }));
  assert.throws(() => normalizeSetup({ profile: 'standard', testing: 'local', executor: 'github', github: 'no' }));
  assert.throws(() => normalizeSetup({ profile: 'standard', testing: 'remote', executor: 'cloud-agent', cloudAgent: 'no' }));
  const multi = normalizeSetup({ profile: 'standard', testing: 'remote', executor: 'cloud-agent', cloudAgent: 'yes', modules: 'one,two' });
  assert.deepEqual(multi.modules, ['one', 'two']);
  assert.equal(multi.executor, 'cloud-agent');
  assert.equal(normalizeSetup({ profile: 'standard', testing: 'local', github: 'no' }).executor, 'local');
  assert.equal(normalizeSetup({ profile: 'standard', testing: 'hybrid', github: 'no' }).executor, 'coordinator');
  const cloud = normalizeSetup({ profile: 'standard', testing: 'remote', executor: 'cloud-agent', cloudAgent: 'yes', modules: 'one' });
  assert.equal(cloud.github, true);
  assert.match(summary(cloud), /cloud-agent/);
});

test('project identity is validated and propagated to generated declarations', () => {
  const plan = setupPlan({ profile: 'standard', testing: 'local', projectId: 'orders-team' });
  assert.equal(plan.config.projectId, 'orders-team');
  assert.equal(plan.files['.vibe-coding/delivery/quality.json'].project, 'orders-team');
  assert.equal(plan.files['.vibe-coding/delivery/estate.json'].project, 'orders-team');
  assert.throws(() => setupPlan({ profile: 'rapid', projectId: '../escape' }));
  assert.equal(Object.hasOwn(setupPlan({ profile: 'rapid' }).config, 'projectId'), false);
});

test('cloud-agent executor enables module-test and doctor detects missing permission', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-cloud-executor-'));
  try {
    const result = await run(root, 'setup', { profile: 'standard', testing: 'remote', executor: 'cloud-agent', cloudAgent: 'yes', modules: 'app', confirm: 'yes' });
    assert.equal(result.ok, true);
    const path = join(root, '.vibe-coding/delivery/cloud-agent.json');
    const config = JSON.parse(readFileSync(path));
    assert.ok(config.operations.includes('host-status'));
    assert.ok(config.operations.includes('module-test'));
    config.operations = ['host-status'];
    writeFileSync(path, JSON.stringify(config));
    assert.ok((await run(root, 'doctor')).problems.some(x => x.includes('requires module-test')));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('switching a two-module remote setup off can be rolled back', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-off-rollback-'));
  try {
    const before = await run(root, 'setup', { profile: 'standard', testing: 'remote', modules: 'alpha,beta', moduleInputs: 'alpha=apps/alpha,beta=apps/beta', trigger: 'push', acceptance: 'integration', confirm: 'yes' });
    assert.equal(before.ok, true);
    await assert.rejects(run(root, 'setup', { testing: 'off', modules: 'alpha', confirm: 'yes' }));
    const stopped = await run(root, 'setup', { testing: 'off', confirm: 'yes' });
    assert.equal(stopped.ok, true);
    assert.equal(stopped.onboarding.testing, 'off');
    assert.deepEqual(stopped.onboarding.modules, []);
    assert.ok(!stopped.components.includes('quality'));
    assert.equal((await run(root, 'rollback', { confirm: 'yes' })).ok, true);
    const state = JSON.parse(readFileSync(join(root, '.vibe-coding/delivery/install.json')));
    assert.equal(state.onboarding.testing, 'remote');
    assert.deepEqual(state.onboarding.modules, ['alpha', 'beta']);
    assert.ok(state.components.includes('quality'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('testing mode constrains execution and shared default project is flagged', async () => {
  const { normalizeSetup, summary } = await import('../../src/onboarding/choices.mjs');
  for (const executor of ['github', 'coordinator', 'cloud-agent'])
    assert.throws(() => normalizeSetup({ profile: 'standard', testing: 'local', executor, github: 'yes', cloudAgent: 'yes' }), /local testing/);
  assert.equal(normalizeSetup({ profile: 'standard', testing: 'local', github: 'yes' }).executor, 'local');
  for (const executor of ['github', 'coordinator', 'cloud-agent']) {
    const config = normalizeSetup({ profile: 'standard', testing: 'remote', executor, github: 'yes', cloudAgent: executor === 'cloud-agent' });
    assert.equal(config.executor, executor);
  }
  for (const executor of ['local', 'github', 'coordinator', 'cloud-agent']) {
    const config = normalizeSetup({ profile: 'standard', testing: 'hybrid', executor, github: 'yes', cloudAgent: executor === 'cloud-agent' });
    assert.equal(config.executor, executor);
  }
  const shared = normalizeSetup({ profile: 'standard', testing: 'remote', github: 'no' });
  assert.match(summary(shared), /唯一项目 ID/);
  assert.doesNotMatch(summary({ ...shared, projectId: 'team-one' }), /唯一项目 ID/);
});
