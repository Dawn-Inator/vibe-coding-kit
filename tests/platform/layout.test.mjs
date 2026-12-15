import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { groups, expandSelection } from '../../src/platform/catalog.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const expected = {
  infrastructure: ['drift', 'fleet', 'lifecycle', 'certificates'],
  security: ['secrets', 'restore', 'approvals', 'supply-chain'],
  publishing: ['web', 'mobile', 'backend', 'versioning', 'artifacts', 'preflight'],
  engineering: ['services', 'contracts', 'migrations', 'providers', 'cache', 'local', 'load', 'debt'],
};

test('all platform modules have matching implementation, tests, guide and template', () => {
  assert.deepEqual(groups, expected);
  const manifest = JSON.parse(readFileSync(resolve(root, 'tests/manifest.json'), 'utf8'));
  for (const [group, ids] of Object.entries(expected))
    for (const id of ids) {
      for (const path of [
        `src/platform/${group}/${id}.mjs`,
        `tests/platform/${group}/${id}.test.mjs`,
        `tutorial/delivery/platform/${group}/${id}.md`,
      ]) {
        assert.ok(existsSync(resolve(root, path)), `missing ${path}`);
      }
      const template = `templates/delivery/platform/${group}/${id}`;
      assert.ok(
        existsSync(resolve(root, `${template}.json`)) || existsSync(resolve(root, template)),
        `missing ${template}`,
      );
      assert.equal(manifest.filter((item) => item === `platform/${group}/${id}.test.mjs`).length, 1);
    }
});

test('selection expands groups and individual modules without duplicates', () => {
  assert.deepEqual(expandSelection('none'), []);
  assert.deepEqual(new Set(expandSelection('all')), new Set(Object.values(expected).flat()));
  assert.deepEqual(new Set(expandSelection('security,drift,secrets')), new Set([...expected.security, 'drift']));
  assert.throws(() => expandSelection('unknown-module'));
});

test('schema module names match the catalog for base and every stage', () => {
  const schema = JSON.parse(readFileSync(resolve(root, 'schemas/delivery-platform.schema.json'), 'utf8'));
  const names = new Set(Object.values(expected).flat());
  assert.deepEqual(new Set(Object.keys(schema.properties.modules.properties)), names);
  assert.deepEqual(
    new Set(Object.keys(schema.properties.stageModules.properties)),
    new Set(schema.properties.stages.items.enum),
  );
  for (const stage of schema.properties.stages.items.enum) {
    assert.deepEqual(new Set(Object.keys(schema.properties.stageModules.properties[stage].properties)), names);
  }
});

test('each JSON module template is a valid configuration and can produce a plan', async () => {
  const ctx = {
    project: 'project',
    profile: 'standard',
    stage: 'dev',
    stages: ['dev', 'stg', 'prod'],
    now: Date.now(),
    root,
  };
  for (const [group, ids] of Object.entries(expected))
    for (const id of ids) {
      const config = JSON.parse(
        readFileSync(resolve(root, `templates/delivery/platform/${group}/${id}.json`), 'utf8'),
      );
      const mod = await import(`../../src/platform/${group}/${id}.mjs`);
      assert.deepEqual(mod.validate(config), [], `${group}/${id} template invalid`);
      const plan = mod.plan(config, ctx);
      assert.ok(plan && typeof plan === 'object' && !Array.isArray(plan), `${group}/${id} plan invalid`);
      assert.doesNotThrow(() => JSON.stringify(plan));
    }
});
