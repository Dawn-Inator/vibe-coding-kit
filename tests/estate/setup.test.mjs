import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeSetup } from '../../src/onboarding/choices.mjs';
import { setupPlan } from '../../src/onboarding/plan.mjs';
import { run } from '../../src/delivery/index.mjs';

test('scale normalizes idempotently without enabling tests', () => {
  const config = normalizeSetup({ profile: 'scale' });
  assert.equal(config.profile, 'standard');
  assert.equal(config.scale, true);
  assert.equal(config.testing, 'off');
  assert.equal(config.topology, true);
  assert.deepEqual(normalizeSetup(config), config);
  assert.throws(() => normalizeSetup({ profile: 'scale', topology: 'no' }), /topology/);
  const plan = setupPlan(config);
  assert.ok(plan.components.includes('estate'));
  assert.ok(plan.files['.vibe-coding/delivery/estate.json']);
  assert.ok(!plan.components.includes('quality'));
});

test('setup upgrades to scale and explicit standard removes scale flag', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-estate-setup-'));
  try {
    assert.equal((await run(root, 'setup', { profile: 'rapid', confirm: 'yes' })).ok, true);
    const scaled = await run(root, 'setup', { profile: 'scale', confirm: 'yes' });
    assert.equal(scaled.ok, true);
    assert.equal(scaled.onboarding.scale, true);
    assert.equal(scaled.onboarding.testing, 'off');
    const upgraded = await run(root, 'upgrade', {});
    assert.equal(upgraded.ok, true);
    assert.equal(upgraded.onboarding.scale, true);
    const standard = await run(root, 'setup', { profile: 'standard', confirm: 'yes' });
    assert.equal(standard.ok, true);
    assert.equal(standard.onboarding.scale, undefined);
    assert.equal(standard.onboarding.topology, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rapid to standard defaults topology on and respects an explicit opt out', async () => {
  for (const explicit of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), 'kit-estate-tier-'));
    try {
      await run(root, 'setup', { profile: 'rapid', confirm: 'yes' });
      const result = await run(root, 'setup', {
        profile: 'standard',
        confirm: 'yes',
        ...(explicit ? { topology: 'no' } : {}),
      });
      assert.equal(result.ok, true);
      assert.equal(result.onboarding.topology, !explicit);
      assert.equal(result.components.includes('estate'), !explicit);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('explicit estate init creates a standard model without monitoring', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-estate-init-'));
  try {
    const result = await run(root, 'init', { components: 'estate', check: true });
    assert.equal(result.ok, true);
    assert.ok(result.writes.includes('.vibe-coding/delivery/estate.json'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
