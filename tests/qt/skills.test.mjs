import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { BUNDLES, selectBundles } from '../../src/skills/bundles.mjs';
const kitRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
test('default is full except fresh rapid and core dependencies are included', () => {
  const full = selectBundles(undefined, { kitRoot });
  const rapid = selectBundles(undefined, { kitRoot, onboarding: 'rapid' });
  assert.ok(rapid.size < full.size);
  assert.ok(rapid.has('bugfix-regression-tests'));
  for (const name of BUNDLES.core) assert.ok(rapid.has(name));
  assert.deepEqual(selectBundles('all', { kitRoot }), full);
  assert.deepEqual(selectBundles(undefined, { kitRoot, onboarding: 'rapid', fresh: false }), full);
});
test('selection adds core and rejects invalid syntax', () => {
  const picked = selectBundles('mobile,testing', { kitRoot });
  assert.ok(picked.has('mobile-app-build'));
  assert.ok(picked.has('coding-gate-preflight'));
  assert.throws(() => selectBundles('all,mobile', { kitRoot }));
  assert.throws(() => selectBundles('unknown', { kitRoot }));
});
