import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runQuality, run } from '../../src/quality/index.mjs';

async function fixture(t, modules) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quality-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.vibe-coding/delivery'), { recursive: true });
  for (const m of modules) {
    await mkdir(path.join(root, m.id));
    await writeFile(path.join(root, m.id, 'test.mjs'), m.script);
  }
  const config = {
    version: 1,
    project: 'demo',
    modules: modules.map((m) => ({
      id: m.id,
      inputs: [m.id],
      tasks: [
        {
          id: 'unit',
          command: ['node', `${m.id}/test.mjs`],
          requires: ['node'],
          timeoutMs: 5000,
          report: 'counts',
        },
      ],
    })),
  };
  await writeFile(path.join(root, '.vibe-coding/delivery/quality.json'), JSON.stringify(config));
  return root;
}
const script = (ms, counts) =>
  `await new Promise(r => setTimeout(r, ${ms})); console.log(JSON.stringify(${JSON.stringify(counts)}));`;
test('receipt appears before slower modules and remains unchanged after failure', async (t) => {
  const root = await fixture(t, [
    { id: 'orders', script: script(10, { passed: 1, failed: 0, skipped: 0 }) },
    { id: 'stock', script: script(50, { passed: 0, failed: 1, skipped: 0 }) },
    { id: 'client', script: script(700, { passed: 1, failed: 0, skipped: 0 }) },
  ]);
  let done;
  const first = new Promise((resolve) => {
    done = resolve;
  });
  const pending = runQuality(root, {
    revision: 'v1',
    pool: 'local',
    onProgress: (e) => {
      if (e.type === 'module-finished' && e.module === 'orders') done(e);
    },
  });
  const event = await first;
  const filename = path.join(root, '.kit-delivery/receipts', event.runId, 'orders.json');
  const before = await readFile(filename, 'utf8');
  assert.equal(JSON.parse(before).status, 'passed');
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.receipts.find((x) => x.module === 'stock').status, 'failed');
  assert.equal(result.receipts.find((x) => x.module === 'client').status, 'passed');
  assert.equal(await readFile(filename, 'utf8'), before);
});
test('zero tests and skipped tests cannot pass', async (t) => {
  const root = await fixture(t, [
    { id: 'zero', script: script(0, { passed: 0, failed: 0, skipped: 0 }) },
    { id: 'skip', script: script(0, { passed: 1, failed: 0, skipped: 1 }) },
  ]);
  const result = await runQuality(root, { revision: 'v1', pool: 'local' });
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.receipts.map((r) => r.status),
    ['incomplete', 'incomplete'],
  );
  const listed = await run(root, 'status');
  assert.equal(listed.runs[0].runId, result.runId);
});
test('cancel is scoped to one running module', async (t) => {
  const root = await fixture(t, [
    { id: 'slow', script: script(1500, { passed: 1, failed: 0, skipped: 0 }) },
    { id: 'other', script: script(250, { passed: 1, failed: 0, skipped: 0 }) },
  ]);
  let started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const pending = runQuality(root, {
    revision: 'v1',
    pool: 'local',
    onProgress: (e) => {
      if (e.type === 'task-started' && e.module === 'slow') started(e);
    },
  });
  const event = await ready;
  assert.equal((await run(root, 'cancel', { runId: event.runId, module: 'slow' })).ok, true);
  const result = await pending;
  assert.equal(result.receipts.find((x) => x.module === 'slow').status, 'cancelled');
  assert.equal(result.receipts.find((x) => x.module === 'other').status, 'passed');
});
