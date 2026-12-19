import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { candidateInputs, digestFiles } from '../../src/quality/candidate-inputs.mjs';
import { fixtureGitIdentityArgs, isolatedFixtureGitEnv } from '../support/isolated-git-env.mjs';
import { cleanupTempDirs } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);
function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-inputs-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'repo');
  const env = isolatedFixtureGitEnv();
  const git = (...args) => execFileSync('git', [...fixtureGitIdentityArgs(), ...args], {
    cwd: root, env, encoding: 'utf8', stdio: 'pipe',
  }).trim();
  const commit = () => { git('add', '-A'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
  mkdirSync(root);
  git('init', '-q', '-b', 'main');
  mkdirSync(join(root, 'doc'));
  writeFileSync(join(root, 'doc/file'), 'one');
  writeFileSync(join(root, 'doc2'), 'two');
  const sha = commit();
  const fingerprint = (candidateSha = sha, exclude = ['doc']) => candidateInputs({ projectRoot: root, candidateSha, exclude });
  return { dir, root, git, commit, sha, fingerprint };
}

test('tree identities survive excluded edits and worktrees, invalidate on boundary rename and mode changes', t => {
  const { dir, root, git, commit, fingerprint } = fixture(t);
  const one = fingerprint();
  assert.match(one.inputDigest, /^[a-f0-9]{64}$/);
  assert.notEqual(one.inputDigest, fingerprint(undefined, []).inputDigest);
  writeFileSync(join(root, 'doc/file'), 'new');
  const next = commit();
  assert.deepEqual(one, fingerprint(next));
  const tree = join(dir, 'linked');
  git('worktree', 'add', '--detach', tree, next);
  assert.deepEqual(one, candidateInputs({ projectRoot: tree, candidateSha: next, exclude: ['doc'] }));
  renameSync(join(root, 'doc/file'), join(root, 'active'));
  const changed = fingerprint(commit());
  assert.notEqual(changed.inputDigest, one.inputDigest);
  git('config', 'core.filemode', 'false');
  git('update-index', '--chmod=+x', 'active');
  git('commit', '-qm', 'mode');
  assert.notEqual(fingerprint(git('rev-parse', 'HEAD')).inputDigest, changed.inputDigest);
  writeFileSync(join(root, 'doc2'), 'three');
  const before = fingerprint(commit());
  renameSync(join(root, 'doc2'), join(root, 'renamed'));
  assert.notEqual(fingerprint(commit()).inputDigest, before.inputDigest);
});

test('rejects unsafe exclusions, abbreviated or stale revisions, hidden flags and dirty states', t => {
  const { root, git, sha, fingerprint } = fixture(t);
  for (const exclude of [[''], ['.'], ['../doc'], ['doc/'], ['*'], ['/doc'], ['a\\b'], new Array(1)])
    assert.throws(() => fingerprint(sha, exclude));
  assert.throws(() => fingerprint(sha.slice(0, 7)));
  assert.throws(() => fingerprint('f'.repeat(40)), /HEAD mismatch/);
  for (const flag of ['assume-unchanged', 'skip-worktree']) {
    git('update-index', '--' + flag, 'doc2');
    assert.throws(() => fingerprint(), /index flags/);
    git('update-index', '--no-' + flag, 'doc2');
  }
  const temp = join(root, 'doc/untracked');
  writeFileSync(temp, 'temp');
  assert.throws(() => fingerprint(), /Dirty/);
  rmSync(temp);
  writeFileSync(join(root, 'doc2'), 'change');
  assert.throws(() => fingerprint(), /Dirty/);
  git('add', 'doc2');
  assert.throws(() => fingerprint(), /Dirty/);
});

test('ignores inherited Git selectors and replacement objects', t => {
  const { root, git, commit, sha, fingerprint } = fixture(t);
  writeFileSync(join(root, 'doc2'), 'change');
  const current = commit();
  const expected = fingerprint(current);
  git('replace', current, sha);
  const previous = process.env.GIT_DIR;
  try {
    process.env.GIT_DIR = join(root, 'does-not-exist');
    assert.deepEqual(fingerprint(current), expected);
  } finally {
    if (previous === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = previous;
  }
});

test('gitlink identity includes exact initialized clean submodule revisions', t => {
  const { root, git, commit, fingerprint } = fixture(t);
  const source = fixture(t);
  git('-c', 'protocol.file.allow=always', 'submodule', 'add', source.root, 'dep');
  const rev = commit();
  const initial = fingerprint(rev);
  writeFileSync(join(root, 'dep/doc2'), 'edit');
  assert.throws(() => fingerprint(rev), /Dirty/);
  git('-C', 'dep', 'commit', '-qam', 'change');
  assert.throws(() => fingerprint(rev), /HEAD mismatch/);
  const next = commit();
  assert.notEqual(initial.inputDigest, fingerprint(next).inputDigest);
  git('submodule', 'deinit', '-f', '--', 'dep');
  assert.throws(() => fingerprint(next), /uninitialized/);
});

test('installed files are streamed, path-bound, sorted and invalidate on actual byte changes', t => {
  const { root } = fixture(t);
  const file = join(root, 'doc/file'), dir = join(root, 'doc'), other = join(root, 'doc2');
  const bytes = Buffer.alloc(300_000);
  writeFileSync(file, bytes);
  const hash = digestFiles([dir, other]);
  assert.equal(hash, digestFiles([other, dir]));
  bytes[bytes.length - 1]++;
  writeFileSync(file, bytes);
  assert.notEqual(hash, digestFiles([dir, other]));
  assert.throws(() => digestFiles([]));
  assert.throws(() => digestFiles(['relative']));
  assert.throws(() => digestFiles([join(root, 'absent')]));
});

test('dependency directory links bind contents and reject external targets', t => {
  const { root } = fixture(t);
  const dir = join(root, 'doc'), links = join(dir, 'links'), target = join(dir, 'target');
  mkdirSync(target);
  const file = join(target, 'bytes');
  writeFileSync(file, 'a');
  const plain = digestFiles([dir]);
  symlinkSync(target, links, 'junction');
  const linked = digestFiles([dir]);
  assert.notEqual(plain, linked);
  writeFileSync(file, 'b');
  assert.notEqual(linked, digestFiles([dir]));
  assert.throws(() => digestFiles([links]), /symlink/);
  symlinkSync(root, join(dir, 'escape'), 'junction');
  assert.throws(() => digestFiles([dir]), /symlink/);
});
