import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runQuality } from '../../src/quality/index.mjs';

async function fixture(t, script) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quality-revision-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.vibe-coding/delivery'), { recursive: true });
  await mkdir(path.join(root, 'orders'));
  await writeFile(path.join(root, 'orders/check.mjs'), script);
  await writeFile(
    path.join(root, '.vibe-coding/delivery/quality.json'),
    JSON.stringify({
      version: 1,
      project: 'demo',
      modules: [
        {
          id: 'orders',
          inputs: ['orders'],
          reuse: { safe: true, trustDomain: 'local', environment: 'node-v1' },
          tasks: [
            {
              id: 'unit',
              command: ['node', 'orders/check.mjs'],
              requires: ['node'],
              timeoutMs: 5000,
              report: 'counts',
            },
          ],
        },
      ],
    }),
  );
  return root;
}
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
test('full SHA requires a clean exact checkout; labels remain unverified', async (t) => {
  const root = await fixture(t, 'console.log(JSON.stringify({passed:1,failed:0,skipped:0}));');
  git(root, 'init');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'fixture');
  const sha = git(root, 'rev-parse', 'HEAD');
  const good = await runQuality(root, { revision: sha, module: 'orders', pool: 'local' });
  assert.equal(good.receipts[0].revisionVerified, true);
  assert.equal(good.ok, true);
  const mismatch = await runQuality(root, { revision: 'a'.repeat(40), module: 'orders', pool: 'local' });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.receipts[0].revisionVerified, false);
  await writeFile(path.join(root, 'orders/dirty.txt'), 'untracked');
  const dirty = await runQuality(root, { revision: sha, module: 'orders', pool: 'local' });
  assert.equal(dirty.ok, false);
  assert.equal(dirty.receipts[0].revisionVerified, false);
  const demo = await runQuality(root, { revision: 'demo-1', module: 'orders', pool: 'local' });
  assert.equal(demo.receipts[0].revisionVerified, false);
  assert.equal(demo.receipts[0].dependencyClosureVerified, true);
});
test('undeclared static and dynamic ESM imports cannot pass', async (t) => {
  const root = await fixture(
    t,
    `import '../helper.mjs'; console.log(JSON.stringify({passed:1,failed:0,skipped:0}));`,
  );
  await writeFile(path.join(root, 'helper.mjs'), 'export const value = 1;');
  const staticRun = await runQuality(root, { revision: 'demo', module: 'orders', pool: 'local' });
  assert.equal(staticRun.ok, false);
  await writeFile(path.join(root, 'helper.mjs'), 'export const value = 2;');
  await writeFile(
    path.join(root, 'orders/check.mjs'),
    `await import('../helper.mjs'); console.log(JSON.stringify({passed:1,failed:0,skipped:0}));`,
  );
  const dynamic = await runQuality(root, { revision: 'demo', module: 'orders', pool: 'local' });
  assert.equal(dynamic.ok, false);
});

test('non-reusable commands execute normally without permission restrictions', async (t) => {
  const root = await fixture(
    t,
    `import '../helper.mjs'; console.log(JSON.stringify({passed:1,failed:0,skipped:0}));`,
  );
  await writeFile(path.join(root, 'helper.mjs'), 'export const value = 1;');
  const configPath = path.join(root, '.vibe-coding/delivery/quality.json');
  const config = JSON.parse(await (await import('node:fs/promises')).readFile(configPath, 'utf8'));
  delete config.modules[0].reuse;
  await writeFile(configPath, JSON.stringify(config));
  const result = await runQuality(root, { revision: 'demo', module: 'orders', pool: 'local' });
  assert.equal(result.ok, true);
  assert.equal(result.receipts[0].dependencyClosureVerified, false);
});
