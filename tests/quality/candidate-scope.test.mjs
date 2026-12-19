import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { candidateInputs, candidateInventory } from '../../src/quality/candidate-inputs.mjs';
import { fixtureGitIdentityArgs, isolatedFixtureGitEnv } from '../support/isolated-git-env.mjs';
import { cleanupTempDirs } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);
function fixture(t) {
  const projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'kit-scope-')));
  t.after(() => rmSync(projectRoot, { recursive: true, force: true }));
  const env = isolatedFixtureGitEnv();
  const git = (...args) => execFileSync('git', [...fixtureGitIdentityArgs(), ...args], {
    cwd: projectRoot, env, encoding: 'utf8', stdio: 'pipe',
  }).trim();
  function write(path, contents) { writeFileSync(join(projectRoot, path), contents); }
  function commit() { git('add', '-A'); git('commit', '-qm', 'fixture'); }
  const options = () => ({ projectRoot, candidateSha: git('rev-parse', 'HEAD') });
  const snapshot = () => candidateInventory(options());
  git('init', '-q', '-b', 'main');
  mkdirSync(join(projectRoot, 'pkg', 'nested'), { recursive: true });
  write('pkg/nested/dep.go', 'a');
  write('pkg/src.go', 'b');
  write('pkg2', 'c');
  commit();
  return { projectRoot, git, write, commit, options, snapshot };
}

test('one immutable inventory hashes exact paths or recursive directories with distinct policy and mode', t => {
  const { projectRoot, git, write, commit, options, snapshot } = fixture(t);
  const first = snapshot();
  assert.deepEqual({ stateDir: first.stateDir, inputDigest: first.inputDigest }, candidateInputs(options()));
  const pkg = { directories: ['pkg'] };
  const file = { files: ['pkg/src.go'] };
  const files = { files: ['pkg/src.go', 'pkg/nested/dep.go'] };
  const scoped = first.digestScope(pkg);
  assert.match(scoped, /^[0-9a-f]{64}$/);
  assert.notEqual(scoped, first.digestScope(files));
  assert.equal(scoped, first.digestScope({ directories: ['pkg', 'pkg'] }));
  assert.equal(first.digestScope(files), first.digestScope({ files: ['pkg/nested/dep.go', ...files.files] }));
  write('pkg2', 'change neighbor');
  assert.throws(snapshot, /Dirty/);
  commit();
  const second = snapshot();
  assert.notEqual(first.inputDigest, second.inputDigest);
  assert.equal(scoped, second.digestScope(pkg));
  renameSync(join(projectRoot, 'pkg/nested/dep.go'), join(projectRoot, 'pkg/nested/other.go'));
  commit();
  const third = snapshot();
  assert.notEqual(scoped, third.digestScope(pkg));
  assert.throws(() => third.digestScope(files));
  assert.equal(first.digestScope(file), third.digestScope(file));
  write('pkg/src.go', 'changed');
  commit();
  const changed = snapshot().digestScope(file);
  assert.notEqual(changed, third.digestScope(file));
  git('config', 'core.filemode', 'false');
  git('update-index', '--chmod=+x', 'pkg/src.go');
  git('commit', '-qm', 'mode');
  assert.notEqual(changed, snapshot().digestScope(file));
  assert.equal(scoped, first.digestScope(pkg));
});

test('unsafe, empty and unresolved selections fail closed, including symlinks under directories', t => {
  const { write, git, snapshot } = fixture(t);
  git('config', 'core.symlinks', 'false');
  write('pkg/link', '../pkg2');
  const blob = git('hash-object', '-w', 'pkg/link');
  git('update-index', '--add', '--cacheinfo', '120000,' + blob + ',pkg/link');
  git('commit', '-qm', 'link');
  const { digestScope } = snapshot();
  for (const bad of [null, {}, [], { files: [], directories: [] }, { files: ['pkg2'], dirs: ['pkg'] },
    { directories: ['pkg'] }, { files: ['pkg/link'] }, { files: ['pkg'] }, { directories: ['pkg2'] },
    { files: ['pkg2', 'unknown'] }, { files: new Array(1) }, { directories: 'pkg' }, { files: null }])
    assert.throws(() => digestScope(bad));
  for (const path of ['.', '..', '../pkg2', './pkg2', '/pkg', 'D:/pkg', 'pkg/', 'pkg//a', ':!pkg',
    'pkg/*', 'pkg/[abc]', ':(glob)pkg', '.git/config', 'pkg\\a', '', null, 4])
    assert.throws(() => digestScope({ files: ['pkg2', path] }), /literal/);
});

test('all initialized Git pins bind every scoped digest', t => {
  const { git, commit, snapshot, write } = fixture(t);
  const source = fixture(t);
  git('-c', 'protocol.file.allow=always', 'submodule', 'add', source.projectRoot, 'dep');
  commit();
  const file = { files: ['pkg2'] };
  const initial = snapshot();
  assert.throws(() => initial.digestScope({ files: ['dep'] }));
  write('dep/pkg2', 'updated');
  assert.throws(snapshot, /Dirty/);
  git('-C', 'dep', 'commit', '-qam', 'change');
  commit();
  assert.notEqual(initial.digestScope(file), snapshot().digestScope(file));
});
