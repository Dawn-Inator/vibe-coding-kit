import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getInputs, runQuality, run } from '../../src/quality/index.mjs';

test('safe retry reuses restricted evidence and invalidates source and policy changes', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quality-reuse-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.vibe-coding/delivery'), { recursive: true });
  await mkdir(path.join(root, 'orders'));
  const filename = path.join(root, 'orders/check.mjs');
  await writeFile(filename, `console.log(JSON.stringify({passed:1,failed:0,skipped:0}));\n`);
  const configPath = path.join(root, '.vibe-coding/delivery/quality.json');
  const config = {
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
            timeoutMs: 3000,
            report: 'counts',
          },
        ],
      },
    ],
  };
  await writeFile(configPath, JSON.stringify(config));
  const first = await runQuality(root, { revision: 'a', module: 'orders', pool: 'local' });
  assert.equal(first.ok, true);
  const receiptPath = path.join(root, '.kit-delivery/receipts', first.runId, 'orders.json');
  const original = await readFile(receiptPath, 'utf8');
  const unchanged = await run(root, 'changed', { runId: first.runId });
  assert.equal(unchanged.modules[0].changed, false);
  const noOp = await run(root, 'run', {
    revision: 'b',
    pool: 'local',
    changedFrom: first.runId,
    onlyChanged: 'yes',
  });
  assert.equal(noOp.status, 'no-op');
  assert.equal(noOp.accepted, false);
  assert.equal(noOp.runId, null);
  const all = await run(root, 'run', {
    revision: 'b',
    pool: 'local',
    changedFrom: first.runId,
    onlyChanged: 'no',
  });
  assert.equal(all.receipts.length, 1);
  assert.equal((await run(root, 'run', { revision: 'b', modules: 'orders' })).ok, false);
  assert.equal((await run(root, 'run', { revision: 'b', retryOptional: 'yes' })).ok, false);
  for (const mutate of [
    (receipt) => {
      receipt.status = 'failed';
    },
    (receipt) => {
      receipt.tasks[0].counts.passed = 0;
    },
    (receipt) => {
      receipt.tasks[0].counts.skipped = 1;
    },
    (receipt) => {
      receipt.tasks[0].key = 'invalid';
    },
    (receipt) => {
      receipt.environmentDigest = 'different';
    },
  ]) {
    const corrupted = JSON.parse(original);
    mutate(corrupted);
    await writeFile(receiptPath, JSON.stringify(corrupted));
    assert.equal((await run(root, 'changed', { runId: first.runId })).modules[0].changed, true);
  }
  await writeFile(receiptPath, original);
  const second = await runQuality(root, { revision: 'b', module: 'orders', pool: 'local', retry: first.runId });
  assert.equal(second.receipts[0].reused, 1);
  assert.equal(second.receipts[0].tasks[0].reusedFrom.runId, first.runId);
  const before = await getInputs(root, 'orders');
  await writeFile(filename, `console.log(JSON.stringify({passed:2,failed:0,skipped:0}));\n`);
  assert.notEqual(await getInputs(root, 'orders'), before);
  const changed = await run(root, 'changed', { runId: first.runId });
  assert.equal(changed.modules[0].changed, true);
  assert.equal((await run(root, 'retry', { runId: first.runId, revision: 'c' })).ok, false);
  const third = await runQuality(root, { revision: 'c', module: 'orders', pool: 'local', retry: second.runId });
  assert.equal(third.receipts[0].reused, 0);
  assert.equal(third.receipts[0].tasks[0].counts.passed, 2);
  const selected = await run(root, 'run', {
    revision: 'd',
    pool: 'local',
    changedFrom: first.runId,
    onlyChanged: true,
  });
  assert.equal(selected.receipts.length, 1);
  const digest = await getInputs(root, 'orders');
  config.modules[0].tasks[0].timeoutMs = 4000;
  await writeFile(configPath, JSON.stringify(config));
  assert.notEqual(await getInputs(root, 'orders'), digest);
  assert.equal(await readFile(receiptPath, 'utf8'), original);
});
