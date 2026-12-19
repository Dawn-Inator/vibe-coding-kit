// platform-gate: posix-only
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createCandidateChecks } from '../../src/quality/candidate-checks.mjs';
import { goVetScope } from '../../src/quality/go-vet-scope.mjs';
import { fixtureGitIdentityArgs, isolatedFixtureGitEnv } from '../support/isolated-git-env.mjs';

test('real Go vet tracks local replacements, test edges, embeds, wildcard expansion and policy across commits', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-vet-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'app');
  const env = { ...isolatedFixtureGitEnv(), GOENV: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off',
    GOPROXY: 'off', GOFLAGS: '', GOMODCACHE: join(root, '.modules'), CGO_ENABLED: '0' };
  mkdirSync(env.GOMODCACHE);
  const git = (...args) => execFileSync('git', [...fixtureGitIdentityArgs(), ...args], {
    cwd: root, env, encoding: 'utf8', stdio: 'pipe',
  }).trim();
  const put = (file, data) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data + '\n');
  };
  git('init', '-q', '-b', 'main');
  put('policy', 'v1');
  put('app/go.mod', 'module example.org/app\n\ngo 1.22\n\nrequire example.org/lib v0.0.0\nreplace example.org/lib => ../lib');
  put('lib/go.mod', 'module example.org/lib\n\ngo 1.22');
  put('lib/data.go', 'package lib\nimport _ "embed"\n//go:embed data.txt\nvar Text string');
  put('lib/data.txt', 'first');
  put('app/internal/a/a.go', 'package a\nimport "example.org/lib"\nvar Text = lib.Text');
  put('app/internal/a/a_test.go', 'package a_test\nimport _ "example.org/app/helper"');
  put('app/helper/helper.go', 'package helper');
  const goRoot = execFileSync('go', ['env', 'GOROOT'], { cwd, env, encoding: 'utf8' }).trim();
  const args = ['vet', './internal/...'];
  const options = { projectRoot: root, cwd, args, env, goRoot, moduleCache: env.GOMODCACHE, policyFiles: ['policy'] };
  const task = { deterministic: true, command: 'go', args, cwd, timeout: 60000, scope: () => goVetScope(options) };
  let executed = 0;
  function run() {
    git('add', '-A');
    git('commit', '-qm', 'fixture');
    const candidateSha = git('rev-parse', 'HEAD');
    const session = createCandidateChecks({ projectRoot: root, candidateSha, project: 'fixture',
      trustDomain: 'local', ttlMs: 600000, fingerprint: () => ({
        policyDigest: 'a'.repeat(64), environmentDigest: 'b'.repeat(64), dependencyDigest: 'c'.repeat(64),
      }) });
    const result = session.run(task, () => {
      executed++;
      return spawnSync('go', args, { cwd, env, encoding: 'utf8', timeout: task.timeout });
    });
    if (result.status === 0) session.finish();
    return result;
  }
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.reused, false);
  const { files } = task.scope();
  for (const file of ['app/go.mod', 'lib/go.mod', 'lib/data.txt', 'lib/data.go', 'app/helper/helper.go', 'policy'])
    assert.ok(files.includes(file), file);
  put('app/other/b.go', 'package other');
  const hit = run();
  assert.equal(hit.reused, true);
  assert.equal(hit.originSha, first.originSha);
  assert.equal(executed, 1);
  for (const [file, text] of [['lib/data.txt', 'second'], ['app/helper/helper.go', 'package helper\nconst N=1'],
    ['app/internal/b/b.go', 'package b'], ['policy', 'v2'], ['lib/go.mod', 'module example.org/lib\n\ngo 1.22\n// updated']]) {
    put(file, text);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.reused, false, file);
    assert.ok(result.evidenceKey, file);
  }
  put('app/internal/b/b.s', '');
  assert.throws(() => goVetScope(options), /Unsupported native input/);
  rmSync(join(cwd, 'internal/b/b.s'));
  put('app/internal/b/b.go', 'package b\nvar N = missing');
  assert.notEqual(run().status, 0);
  assert.equal(executed, 7);
  for (const change of [{ args: ['vet', '-x'] }, { env: { ...env, GOWORK: 'auto' } }, { policyFiles: [] }])
    assert.throws(() => goVetScope({ ...options, ...change }), /Unsupported/);
});
