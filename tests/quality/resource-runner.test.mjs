import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createResourceRunner, combineResourceStats } from '../../src/quality/resource-runner.mjs';
import { isolatedFixtureGitEnv } from '../support/isolated-git-env.mjs';
import { cleanupTempDirs, mkdtempTracked } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);
test('resource runner shares Git capacity, releases on error and rejects provisional success', async () => {
  const root = realpathSync(mkdtempTracked('kit-runners-'));
  execFileSync('git', ['init', '-q'], { cwd: root, env: isolatedFixtureGitEnv() });
  mkdirSync(join(root, 'nested'));
  assert.throws(() => createResourceRunner(join(root, 'nested'), { go: 1 }), /checkout root/);
  const create = () => createResourceRunner(root, { go: 1, web: 1 }, { timeoutMs: 0 });
  const a = create(), b = create();
  const go = () => b.runSync({ go: 1 }, () => 42);
  assert.throws(() => a.runSync({ go: 1 }, () => {
    assert.throws(go, { code: 'ETIMEDOUT' });
    assert.equal(b.runSync({ web: 1 }, () => 7), 7);
    throw new Error('gate rejected');
  }), /gate rejected/);
  assert.equal(go(), 42);
  let done;
  assert.throws(() => a.runSync({ go: 1 }, () => new Promise(resolve => { done = resolve; })), /synchronous/);
  assert.throws(go, { code: 'ETIMEDOUT' });
  done();
  await Promise.resolve();
  assert.equal(go(), 42);
  const stats = combineResourceStats([a.stats(), b.stats()]);
  assert.equal(stats.resourceRequests, 5);
  assert.equal(stats.resourceMaxWaitMs, Math.max(a.stats().resourceMaxWaitMs, b.stats().resourceMaxWaitMs));
  for (const bad of [{}, { resourceRunMs: -1 }, { resourceWaitMs: 1, resourceMaxWaitMs: 2 }])
    assert.throws(() => combineResourceStats([Object.keys(bad).length ? { ...stats, ...bad } : bad]), /Invalid/);
});
