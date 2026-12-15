import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { run } from '../../src/estate/index.mjs';
const model = {
  version: 1,
  project: 'project',
  tier: 'standard',
  stages: [
    {
      id: 'dev',
      cidr: '10.10.0.0/16',
      zones: [{ id: 'zone-a', cidr: '10.10.1.0/24' }],
      hosts: [{ id: 'api-a', zone: 'zone-a', cpu: 4, memoryMb: 8192 }],
      services: [{ id: 'api', port: 8080, hosts: ['api-a'], cpu: 1, memoryMb: 512, public: true }],
      domain: 'dev.example.invalid',
      egress: 'nat',
      data: { db: 'shared', cache: 'shared', queue: 'shared' },
      rpoMinutes: 60,
      rtoMinutes: 120,
    },
  ],
  monitoring: true,
};
test('plan digest ignores object key order and render includes placement', () => {
  const dir = mkdtempSync(join(tmpdir(), 'estate-'));
  try {
    writeFileSync(join(dir, 'a.json'), JSON.stringify(model));
    writeFileSync(join(dir, 'b.json'), JSON.stringify(Object.fromEntries(Object.entries(model).reverse())));
    const a = run(dir, 'plan', { config: 'a.json' }),
      b = run(dir, 'plan', { config: 'b.json' });
    assert.equal(a.ok, true);
    assert.equal(a.digest, b.digest);
    assert.match(run(dir, 'render', { config: 'a.json' }).diagram, /api-a/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('reject traversal and symlink, and require verification evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'estate-'));
  try {
    mkdirSync(join(dir, 'folder'));
    writeFileSync(join(dir, 'folder', 'model.json'), JSON.stringify(model));
    symlinkSync('folder', join(dir, 'link'));
    assert.equal(run(dir, 'plan', { config: '../model.json' }).ok, false);
    assert.equal(run(dir, 'plan', { config: 'link/model.json' }).ok, false);
    assert.equal(run(dir, 'verify', { config: 'folder/model.json' }).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('unknown flags and invalid JSON fail without exposing input', () => {
  const dir = mkdtempSync(join(tmpdir(), 'estate-'));
  try {
    writeFileSync(join(dir, 'bad.json'), '{"secret":"private-value",');
    const bad = run(dir, 'plan', { config: 'bad.json' });
    assert.equal(bad.ok, false);
    assert.doesNotMatch(JSON.stringify(bad), /private-value/);
    assert.equal(run(dir, 'plan', { confg: 'bad.json' }).ok, false);
    assert.equal(run(dir, 'plan', { apply: true }).ok, false);
    assert.equal(run(dir, 'plan', { input: 'bad.json' }).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('check and verify reject a model the runtime cannot plan', () => {
  const dir = mkdtempSync(join(tmpdir(), 'estate-'));
  try {
    const bad = structuredClone(model);
    bad.stages[0].services[0].id = 'constructor';
    writeFileSync(join(dir, 'model.json'), JSON.stringify(bad));
    for (const action of ['check', 'verify'])
      assert.equal(run(dir, action, { config: 'model.json' }).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
