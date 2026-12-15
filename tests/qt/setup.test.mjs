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
