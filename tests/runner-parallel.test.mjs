import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir, availableParallelism } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('./run.mjs', import.meta.url));
function fixture(t, fails = false) {
  const root = mkdtempSync(join(tmpdir(), 'kit-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'tests'));
  copyFileSync(runner, join(root, 'tests/run.mjs'));
  writeFileSync(join(root, 'tests/manifest.json'), JSON.stringify(['dummy.test.mjs']));
  writeFileSync(
    join(root, 'tests/dummy.test.mjs'),
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('dummy', () => { console.log('SYNTHETIC_DUMMY_EXECUTED'); assert.equal(${fails ? '1, 2' : '1, 1'}); });\n`,
  );
  return root;
}
function run(root, overrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('NODE_TEST_')) delete env[key];
  delete env.KIT_TEST_CONCURRENCY;
  delete env.KIT_TEST_SERIAL_REASON;
  Object.assign(env, overrides);
  return spawnSync(process.execPath, ['tests/run.mjs'], { cwd: root, env, encoding: 'utf8' });
}

test('runner chooses bounded CPU-aware default', (t) => {
  const result = run(fixture(t));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`file concurrency: ${Math.min(availableParallelism(), 4)} \\(`));
});

test('serial override requires a reason on multi-CPU hosts', (t) => {
  const root = fixture(t);
  const missing = run(root, { KIT_TEST_CONCURRENCY: '1' });
  if (availableParallelism() > 1) {
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /KIT_TEST_SERIAL_REASON/);
  } else assert.equal(missing.status, 0, missing.stderr);
  const allowed = run(root, { KIT_TEST_CONCURRENCY: '1', KIT_TEST_SERIAL_REASON: 'isolated diagnosis' });
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(allowed.stdout, /file concurrency: 1 /);
});

test('invalid concurrency is rejected and failures propagate', (t) => {
  const root = fixture(t, true);
  for (const value of ['0', '-1', '1.5', 'abc', '257', '']) {
    const invalid = run(root, { KIT_TEST_CONCURRENCY: value });
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /KIT_TEST_CONCURRENCY/);
  }
  const failure = run(root, { KIT_TEST_CONCURRENCY: '2' });
  assert.notEqual(failure.status, 0);
  assert.match(failure.stdout, /SYNTHETIC_DUMMY_EXECUTED/);
});
