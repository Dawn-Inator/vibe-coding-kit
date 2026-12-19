// platform-gate: posix-only
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createCandidateChecks } from '../../src/quality/candidate-checks.mjs';
import { gitTrim } from '../support/git-fixture.mjs';
import { cleanupTempDirs } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-scoped-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => gitTrim(args, root);
  git('init', '-q', '-b', 'main');
  const write = (file, data) => writeFileSync(join(root, file), data);
  let candidateSha;
  function commit() {
    git('add', '-A');
    git('commit', '-qm', 'fixture');
    candidateSha = git('rev-parse', 'HEAD');
    return candidateSha;
  }
  write('a', 'first');
  write('b', 'second');
  const sha = commit();
  const identity = { policyDigest: 'a'.repeat(64), dependencyDigest: 'b'.repeat(64), environmentDigest: 'c'.repeat(64) };
  const session = options => createCandidateChecks({
    projectRoot: root, candidateSha, project: 'fixture', trustDomain: 'local', ttlMs: 60000,
    fingerprint: () => identity, ...options,
  });
  const task = { command: 'check', args: ['foo'], cwd: root, timeout: 500, deterministic: true };
  const run = (checks, changes, stdout = 'executed') => checks.run({ ...task, ...changes },
    () => ({ status: 0, stdout, stderr: '' }));
  return { sha, write, commit, session, run, identity };
}

const first = { scope: () => ({ files: ['a'] }) };
const second = { scope: () => ({ files: ['b'] }) };

test('different scopes in a single suite bind independent receipts across commits', t => {
  const { sha, write, commit, session, run } = fixture(t);
  const seed = session();
  assert.equal(run(seed, first, 'a').reused, false);
  assert.equal(run(seed, second, 'b').reused, false);
  assert.equal(run(seed, {}, 'full').reused, false);
  seed.finish();

  const again = session();
  assert.equal(run(again, second).stdout, 'b');
  assert.equal(run(again, first).stdout, 'a');
  assert.equal(run(again, {}).stdout, 'full');
  assert.equal(run(again, { ...first, context: 'changed' }).reused, false);
  assert.equal(run(again, { ...first, args: ['bar'] }).reused, false);
  assert.equal(run(again, { scope: () => ({ files: ['a', 'b'] }) }).reused, false);
  again.finish();

  write('b', 'changed');
  commit();
  const updated = session();
  assert.equal(run(updated, {}).reused, false);
  assert.equal(run(updated, second).reused, false);
  const hit = run(updated, first);
  assert.equal(hit.reused, true);
  assert.equal(hit.originSha, sha);
  updated.finish();
});

test('invalid scopes never fall back to whole-tree reuse or publish a pass', t => {
  const { session, run } = fixture(t);
  const seed = session();
  run(seed, {});
  seed.finish();
  const next = session();
  for (const scope of [null, undefined, {}, () => ({}), () => ({ files: ['missing'] }),
    () => { throw new Error('resolver failed'); }, async () => { throw new Error('async resolver'); }]) {
    const result = run(next, { scope });
    assert.equal(result.reused, false);
    assert.equal(result.evidenceKey, undefined);
  }
  next.finish();
  const excluded = session({ exclude: ['b'] });
  assert.equal(run(excluded, first).evidenceKey, undefined);
  excluded.finish();
  assert.equal(run(session(), first).reused, false);
});

test('whole checkout and environment must remain stable even on a scoped hit', t => {
  const { write, session, run, identity } = fixture(t);
  const seed = session();
  run(seed, first);
  seed.finish();
  const modified = session();
  assert.equal(run(modified, first).reused, true);
  write('b', 'dirty');
  assert.throws(() => modified.finish(), /inputs changed/);
  write('b', 'second');
  const drift = session();
  assert.equal(run(drift, first).reused, true);
  identity.policyDigest = 'f'.repeat(64);
  assert.throws(() => drift.finish(), /inputs changed/);
  assert.equal(run(session(), first).reused, false);
});
