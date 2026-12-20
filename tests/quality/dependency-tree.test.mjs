import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, {
  chmodSync, mkdirSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { dependencyTreeDigest } from '../../src/quality/dependency-tree.mjs';
import { cleanupTempDirs, mkdtempTracked } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);
function fixture() {
  const dir = realpathSync(mkdtempTracked('installed-tree-'));
  const root = join(dir, 'node_modules');
  mkdirSync(join(root, 'pkg'), { recursive: true });
  const file = join(root, 'pkg', 'main.js');
  writeFileSync(file, 'one', { mode: 0o644 });
  return { root, file, dir, digest: exclude => dependencyTreeDigest(root, { exclude }) };
}

test('installed bytes, executable mode, names and empty directories are inputs', () => {
  const { root, file, digest } = fixture();
  const initial = digest();
  assert.match(initial, /^[a-f0-9]{64}$/);
  writeFileSync(file, 'two');
  assert.notEqual(initial, digest());
  writeFileSync(file, 'one');
  assert.equal(initial, digest());
  if (process.platform !== 'win32') {
    chmodSync(file, 0o755);
    assert.notEqual(initial, digest());
    chmodSync(file, 0o644);
  }
  renameSync(file, file + '2');
  assert.notEqual(initial, digest());
  renameSync(file + '2', file);
  mkdirSync(join(root, 'empty'));
  assert.notEqual(initial, digest());
});

test('only exact top-level cache directories are excluded and policy is bound', () => {
  const { root, file, digest } = fixture();
  const policy = ['.vite', '.vite-temp'];
  const before = digest(policy);
  assert.notEqual(before, digest());
  mkdirSync(join(root, '.vite'));
  writeFileSync(join(root, '.vite', 'cache'), 'changed');
  assert.equal(before, digest([...policy].reverse()));
  mkdirSync(join(root, 'pkg', '.vite'));
  assert.notEqual(before, digest(policy));
  writeFileSync(join(root, '.vite-temp'), 'not a cache');
  assert.throws(() => digest(policy));
  for (const invalid of ['.vite', null, [''], ['.'], ['..'], ['x/x'], ['x\\x'], ['*'], ['x', 'x'], [1]])
    assert.throws(() => digest(invalid));
  for (const invalid of ['.', root + '/.', file]) assert.throws(() => dependencyTreeDigest(invalid));
});

test('internal links bind spelling and targets, rejecting broken, external or excluded hops',
  { skip: process.platform === 'win32' }, () => {
    const { dir, root, file, digest } = fixture();
    mkdirSync(join(root, '.bin'));
    const bin = join(root, '.bin', 'pkg');
    symlinkSync('../pkg/main.js', bin);
    const initial = digest();
    writeFileSync(file, 'two');
    assert.notEqual(initial, digest());
    writeFileSync(file, 'one');
    unlinkSync(bin);
    symlinkSync(file, bin);
    assert.notEqual(initial, digest());
    unlinkSync(bin);
    symlinkSync('missing', bin);
    assert.throws(() => digest());
    unlinkSync(bin);
    symlinkSync(dir, bin);
    assert.throws(() => digest());
    assert.throws(() => dependencyTreeDigest(bin));
    unlinkSync(bin);
    const cache = join(root, '.vite');
    symlinkSync('pkg', cache);
    assert.throws(() => digest(['.vite']));
    unlinkSync(cache);
    mkdirSync(cache);
    symlinkSync(file, join(cache, 'alias'));
    symlinkSync('../.vite/alias', bin);
    assert.throws(() => digest(['.vite']));
    assert.doesNotThrow(() => digest());
  });

test('special files are rejected without opening them', { skip: process.platform === 'win32' }, () => {
  const { root, digest } = fixture();
  execFileSync('mkfifo', [join(root, 'pipe')]);
  assert.throws(() => digest(), /Unsupported/);
});

test('a file changing during the read is rejected', () => {
  const { file, digest } = fixture();
  const original = fs.readSync;
  try {
    fs.readSync = (...args) => {
      const count = original(...args);
      writeFileSync(file, 'different length');
      return count;
    };
    syncBuiltinESMExports();
    assert.throws(() => digest(), /changed/);
  } finally {
    fs.readSync = original;
    syncBuiltinESMExports();
  }
});
