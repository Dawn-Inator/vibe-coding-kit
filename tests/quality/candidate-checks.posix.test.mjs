// platform-gate: posix-only
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createCandidateChecks } from '../../src/quality/candidate-checks.mjs';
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
  return { dir, root, git, commit, sha };
}

test('reuse requires a completed suite, stable inputs and matching execution policy', t => {
  const { root, commit, sha } = fixture(t);
  const identity = { policyDigest: 'a'.repeat(64), dependencyDigest: 'b'.repeat(64), environmentDigest: 'c'.repeat(64) };
  const options = { projectRoot: root, candidateSha: sha, project: 'test', trustDomain: 'local',
    ttlMs: 60000, fingerprint: () => identity, exclude: ['doc'] };
  const task = { command: 'check', args: ['a'], cwd: root, timeout: 500, deterministic: true };
  const run = (session, change) => session.run({ ...task, ...change },
    () => ({ status: 0, stdout: 'ok', stderr: '' }));
  assert.equal(run(createCandidateChecks(options)).reused, false);
  const seed = createCandidateChecks(options);
  assert.equal(run(seed).reused, false);
  seed.finish();
  assert.throws(() => run(seed), /finished/);
  for (const change of [{ enabled: false }, { fingerprint: () => ({}) }, { fingerprint: () => { throw Error(); } },
    ...Object.keys(identity).map(key => ({ fingerprint: () => ({ ...identity, [key]: 'd'.repeat(64) }) }))])
    assert.equal(run(createCandidateChecks({ ...options, ...change })).reused, false);
  const next = createCandidateChecks(options);
  for (const change of [{ args: ['b'] }, { deterministic: false }, { context: 'other' }, { timeout: 1 }])
    assert.equal(run(next, change).reused, false);
  assert.equal(run(next).reused, true);
  identity.environmentDigest = 'e'.repeat(64);
  assert.throws(() => next.finish(), /inputs changed/);
  identity.environmentDigest = 'c'.repeat(64);
  writeFileSync(join(root, 'doc/file'), 'updated');
  const rebased = createCandidateChecks({ ...options, candidateSha: commit() });
  const result = run(rebased);
  assert.equal(result.reused, true);
  assert.equal(result.originSha, sha);
  rebased.finish();
  writeFileSync(join(root, 'doc2'), 'updated');
  assert.equal(run(createCandidateChecks({ ...options, candidateSha: commit() })).reused, false);
});
