import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { BUNDLES, selectBundles } from '../../src/skills/bundles.mjs';
const kitRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
test('default is full except fresh rapid and core dependencies are included', () => {
  const full = selectBundles(undefined, { kitRoot });
  const rapid = selectBundles(undefined, { kitRoot, onboarding: 'rapid' });
  assert.ok(rapid.size >= 8 && rapid.size <= 12);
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

test('rapid skill cross-links are present in selected skills', async () => {
  const {readdirSync, readFileSync, statSync, existsSync} = await import('node:fs');
  const {dirname, join, relative, isAbsolute} = await import('node:path');
  const selected = selectBundles(undefined, {kitRoot, onboarding:'rapid'});
  const root = join(kitRoot, 'skills');
  const walk = dir => readdirSync(dir).flatMap(name => {
    const path = join(dir,name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
  for (const skill of selected) for (const file of walk(join(root,skill)).filter(x => x.endsWith('.md'))) {
    const text = readFileSync(file,'utf8');
    for (const match of text.matchAll(/\]\(([^)\s]+)(?:\s+[^)]*)?\)/g)) {
      const target = resolve(dirname(file), match[1].split('#')[0]);
      const rel = relative(root,target);
      const parts = rel.split(/[\\/]/);
      if (!rel.startsWith('..') && !isAbsolute(rel) && existsSync(target) && parts[0] !== skill) assert.ok(selected.has(parts[0]), `${file}: ${match[1]}`);
    }
  }
});
