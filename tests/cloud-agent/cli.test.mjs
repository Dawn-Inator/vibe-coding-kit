import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../src/cloud-agent/index.mjs';
import { sanitizedGitEnv } from '../../src/git-environment.mjs';
const id = '8e3352a9-38c4-4da5-a8f3-109816dcb994';
const git = (root, ...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', env: sanitizedGitEnv() }).trim();
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cloud-agent-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.vibe-coding/delivery'), { recursive: true });
  writeFileSync(
    join(root, '.vibe-coding/delivery/cloud-agent.json'),
    JSON.stringify({ version: 1, project: 'demo', operations: ['host-status', 'host-test'] }),
  );
  git(root, 'init');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  return { root, revision: git(root, 'rev-parse', 'HEAD') };
}
test('offline plan makes an identifiable request without admission', async (t) => {
  const { root } = fixture(t);
  const result = await run(root, 'plan', { operation: 'host-status' });
  assert.equal(result.ok, true);
  assert.equal(result.request.operation, 'host-status');
  assert.ok(result.request.requestId);
  assert.ok(result.digest);
  assert.equal(result.admitted, false);
});
test('write plans bind clean exact checkout and enabled operation', async (t) => {
  const { root, revision } = fixture(t);
  const options = { operation: 'host-test', requestId: id, revision, module: 'orders' };
  assert.equal((await run(root, 'plan', options)).ok, true);
  assert.equal((await run(root, 'plan', { ...options, revision: 'a'.repeat(40) })).ok, false);
  assert.equal((await run(root, 'plan', { operation: 'deploy-dev', revision })).ok, false);
  writeFileSync(join(root, 'dirty'), 'x');
  assert.equal((await run(root, 'plan', options)).ok, false);
});
test('rejects unsupported options and accidental network actions', async (t) => {
  const { root } = fixture(t);
  assert.equal((await run(root, 'run', { operation: 'host-status', execute: 'yes' })).ok, false);
  assert.equal((await run(root, 'run', { operation: 'host-status', requestId: id })).ok, false);
  assert.equal((await run(root, 'status', { requestId: 'invalid' })).ok, false);
  assert.equal((await run(root, 'plan', { operation: 'host-status', stage: 'prod' })).ok, false);
  assert.equal((await run(root, 'bootstrap', { token: 'secret' })).ok, false);
});

test('build projection distinguishes synthetic and unverified workflows', async () => {
  const {executionProjection}=await import('../../src/cloud-agent/index.mjs');
  for (const operation of ['host-build','app-build']) {
    assert.equal(executionProjection({operation,state:'succeeded',buildMode:'synthetic'}),'simulated');
    assert.equal(executionProjection({operation,state:'succeeded'}),'unknown');
    assert.equal(executionProjection({operation,state:'succeeded',buildMode:'command',artifactId:'artifact-1',artifactSha256:'a'.repeat(64)}),'succeeded');
  }
});
