import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { buildFiles } from '../../src/onboarding/build.mjs';
import { run } from '../../src/build/index.mjs';

const hosts = [
  { id: 'android-box', physicalHost: 'android-box', platforms: ['android'], shared: false, os: 'linux' },
  { id: 'ios-box', physicalHost: 'ios-box', platforms: ['ios'], shared: false, os: 'macos' },
  { id: 'web-box', physicalHost: 'web-box', platforms: ['web'], shared: false, os: 'linux' },
];
const config = (builds) => ({ profile: 'standard', builds, buildPool: 'dedicated', github: false });

test('selected platforms alone receive synthetic runnable recipes and planned assignments', async (t) => {
  for (const selected of [['android'], ['ios'], ['web'], ['android', 'ios', 'web']]) {
    const files = buildFiles(config(selected), { hosts: [], buildHosts: hosts });
    const recipes = files['build/recipes.json'];
    const assignments = files['build/assignments.json'];
    assert.equal(recipes.project, 'project');
    assert.deepEqual([...new Set(recipes.recipes.map((recipe) => recipe.platform))], selected);
    assert.deepEqual(
      assignments.assignments.map((entry) => entry.platform),
      selected,
    );
    assert.equal(assignments.synthetic, true);
    assert.equal(Object.hasOwn(recipes, 'allocator'), false);
    assert.ok(
      recipes.recipes.every((recipe) => recipe.mode === 'synthetic' && !recipe.commands && !recipe.identityRef),
    );
    const root = mkdtempSync(path.join(tmpdir(), 'kit-onboard-build-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, '.vibe-coding/delivery/build');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'recipes.json'), JSON.stringify(recipes));
    for (const recipe of recipes.recipes) {
      const built = await run(root, 'build', { recipe: recipe.id, revision: 'demo-1' });
      assert.equal(built.ok, true, built.error);
      assert.equal(built.artifact.synthetic, true);
      assert.equal(built.artifact.project, 'project');
      if (recipe.platform === 'web') assert.equal(built.artifact.format, 'bundle');
      assert.equal((await run(root, 'verify', { artifact: built.artifact.id })).ok, true);
      assert.equal(
        (await run(root, 'sign', { artifact: built.artifact.id, execute: 'yes', approve: 'yes' })).ok,
        false,
      );
      assert.equal(
        (await run(root, 'upload', { artifact: built.artifact.id, execute: 'yes', approve: 'yes' })).ok,
        false,
      );
    }
  }
});

test('shared assignments use compatible shared host and never pretend to schedule', () => {
  const shared = {
    id: 'shared-mac',
    physicalHost: 'shared-mac',
    platforms: ['web', 'ios'],
    shared: true,
    os: 'macos',
  };
  const files = buildFiles(
    { ...config(['web', 'ios']), buildPool: 'shared' },
    { hosts: [], buildHosts: [shared] },
  );
  assert.deepEqual(
    files['build/assignments.json'].assignments.map((entry) => entry.hostIds),
    [['shared-mac'], ['shared-mac']],
  );
  assert.match(files['build/assignments.json'].note, /no machine is provisioned or scheduled/);
});

test('rejects missing, wrong pool and non-macOS iOS host; empty selection emits nothing', () => {
  assert.deepEqual(buildFiles(config([]), { hosts: [], buildHosts: [] }), {});
  assert.throws(() => buildFiles(config(['web']), { hosts: [], buildHosts: [] }), /No compatible/);
  assert.throws(
    () => buildFiles({ ...config(['web']), buildPool: 'shared' }, { hosts: [], buildHosts: hosts }),
    /No compatible/,
  );
  assert.throws(
    () => buildFiles(config(['ios']), { hosts: [], buildHosts: [{ ...hosts[1], os: 'linux' }] }),
    /No compatible/,
  );
  assert.throws(() => buildFiles(config(['android', 'android']), { hosts: [], buildHosts: hosts }), /Duplicate/);
});
