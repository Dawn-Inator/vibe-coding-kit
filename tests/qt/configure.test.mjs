import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../src/delivery/index.mjs';

test('configure previews module changes, preserves edited tests, and rolls back', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-configure-'));
  try {
    assert.equal((await run(root, 'setup', { profile: 'standard', testing: 'local', modules: 'alpha,beta', confirm: 'yes' })).ok, true);
    const path = join(root, 'engineering/testing/modules/alpha/unit/check.mjs');
    writeFileSync(path, 'process.exitCode = 0;\n');
    await assert.rejects(run(root, 'configure', { addModules: 'gamma' }), /confirm/);
    const preview = await run(root, 'configure', { addModules: 'gamma', removeModules: 'beta', check: true });
    assert.equal(preview.ok, true);
    assert.deepEqual(preview.changes.addedModules, ['gamma']);
    assert.deepEqual(preview.changes.removedModules, ['beta']);
    const applied = await run(root, 'configure', { addModules: 'gamma', removeModules: 'beta', confirm: 'yes' });
    assert.equal(applied.ok, true);
    assert.equal(readFileSync(path, 'utf8'), 'process.exitCode = 0;\n');
    assert.equal((await run(root, 'rollback', { confirm: 'yes' })).ok, true);
    assert.deepEqual(JSON.parse(readFileSync(join(root, '.vibe-coding/delivery/install.json'))).onboarding.modules, ['alpha', 'beta']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('local GitHub setup can disable tests without inherited conflicts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-configure-off-'));
  try {
    await run(root, 'setup', { profile: 'standard', testing: 'local', github: 'yes', modules: 'alpha', confirm: 'yes' });
    const result = await run(root, 'configure', { testing: 'off', confirm: 'yes' });
    assert.equal(result.ok, true);
    assert.equal(result.onboarding.github, false);
    assert.deepEqual(result.onboarding.modules, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('implicit app is retained when adding a module, and last removal is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-configure-app-'));
  try {
    await run(root, 'setup', { profile: 'standard', testing: 'local', confirm: 'yes' });
    const result = await run(root, 'configure', { addModules: 'beta', check: true });
    assert.deepEqual(result.changes.after.modules, ['app', 'beta']);
    assert.deepEqual(result.changes.addedModules, ['beta']);
    assert.deepEqual(result.changes.removedModules, []);
    await assert.rejects(run(root, 'configure', { removeModules: 'app', check: true }), /testing off/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('incremental module inputs retain prior mappings and removal protects custom tests', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-configure-input-'));
  try {
    await run(root, 'setup', { profile: 'standard', testing: 'local', modules: 'alpha,beta', moduleInputs: 'alpha=apps/alpha,beta=apps/beta', confirm: 'yes' });
    const result = await run(root, 'configure', { addModules: 'gamma', moduleInputs: 'gamma=apps/gamma', confirm: 'yes' });
    assert.equal(result.ok, true);
    assert.deepEqual(result.onboarding.moduleInputs, { alpha: 'apps/alpha', beta: 'apps/beta', gamma: 'apps/gamma' });
    const path = join(root, 'engineering/testing/modules/beta/unit/check.mjs');
    writeFileSync(path, 'custom test');
    const blocked = await run(root, 'configure', { removeModules: 'beta', confirm: 'yes' });
    assert.equal(blocked.ok, false);
    assert.ok(blocked.conflicts.some(item => item.path.includes('modules/beta/')));
    assert.equal(readFileSync(path, 'utf8'), 'custom test');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rapid downgrade clears inherited trigger and mode', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-configure-rapid-'));
  try {
    await run(root, 'setup', { profile: 'standard', testing: 'local', trigger: 'push', testMode: 'light', confirm: 'yes' });
    const result = await run(root, 'configure', { profile: 'rapid', check: true });
    assert.equal(result.ok, true);
    assert.equal(result.onboarding.trigger, 'manual');
    assert.equal(result.onboarding.testMode, 'standard');
    await assert.rejects(run(root, 'configure', { profile: 'rapid', trigger: 'push', check: true }), /rapid/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('legacy local setup with github executor reports migration rather than changing it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-configure-legacy-'));
  try {
    await run(root, 'setup', { profile: 'standard', testing: 'local', confirm: 'yes' });
    const path = join(root, '.vibe-coding/delivery/install.json');
    const state = JSON.parse(readFileSync(path));
    state.onboarding.executor = 'github';
    state.onboarding.github = true;
    writeFileSync(path, JSON.stringify(state, null, 2) + '\n');
    await assert.rejects(run(root, 'upgrade', {}), /configure --executor local/);
    assert.equal(JSON.parse(readFileSync(path)).onboarding.executor, 'github');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
