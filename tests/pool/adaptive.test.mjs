import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAdaptiveLimit } from '../../src/parallel/adaptive.mjs';
import { createPool } from '../../src/pool/index.mjs';
import { run } from '../../src/quality/index.mjs';

test('pressure reduces the cap; aliases share a sample; recovery needs spare capacity and a backlog', () => {
  let time = 0, load = 2, samples = 0;
  const limit = createAdaptiveLimit({
    now: () => time,
    sample() { samples++; return { load, freeRatio: 0.5 }; },
    onDecision() { throw new Error('observer failed'); },
  });
  const host = { physicalHost: 'one', environment: 'local', physicalSlots: 4 };
  assert.equal(limit({ ...host, environment: 'remote' }, 0, 9), 4);
  assert.equal(samples, 0);
  assert.equal(limit(host, 0, 9), 2);
  assert.equal(limit({ ...host, id: 'alias' }, 0, 9), 2);
  assert.equal(samples, 1);
  load = 0;
  time += 1000;
  assert.equal(limit(host, 0, 1), 2);
  time += 1000;
  assert.equal(limit(host, 1, 9), 2);
  time += 1000;
  assert.equal(limit(host, 1, 9), 3);
  load = NaN;
  time += 1000;
  assert.equal(limit(host, 1, 9), 1);
});

function setup(t, sample) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adaptive-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const dir = path.join(root, '.vibe-coding', 'delivery');
  fs.mkdirSync(dir, { recursive: true });
  const host = {
    id: 'one', environment: 'local', capabilities: ['node'], slots: 2, resources: { cpu: 2 },
    projects: ['*'], modules: ['*'],
  };
  fs.writeFileSync(path.join(dir, 'pool.json'), JSON.stringify({ version: 1, mode: 'shared', hosts: [host] }));
  return createPool(root, { adaptive: { sample } });
}
const task = (module, cpu = 1) => ({ project: 'demo', module, task: 'unit', runId: 'run-one', resources: { cpu } });

test('critical memory pressure serializes without stopping independent modules or swallowing cancellation', async (t) => {
  const pool = setup(t, () => ({ freeRatio: 0.03, load: 0 }));
  const gate = Promise.withResolvers();
  const first = pool.schedule(task('one'), () => gate.promise);
  const second = pool.schedule(task('two'), () => 2);
  const controller = new AbortController();
  const third = pool.schedule({ ...task('three'), signal: controller.signal }, () => 3);
  assert.equal(pool.status().waiting.length, 2);
  controller.abort();
  await assert.rejects(third, /Cancelled/);
  gate.resolve(1);
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  await assert.rejects(pool.schedule(task('four', 3), () => 4), /capacity/);
});

test('bounded backfill leaves room for an older wide request', async (t) => {
  const pool = setup(t, () => ({ freeRatio: 0.8, load: 0 }));
  const gate = Promise.withResolvers();
  const first = pool.schedule(task('first'), () => gate.promise);
  const order = [];
  const heavy = pool.schedule(task('wide', 2), () => order.push('wide'));
  const small = Array.from({ length: 8 }, () => pool.schedule(task('small'), () => order.push('small')));
  await Promise.all(small.slice(0, 4));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(order.length, 4);
  gate.resolve();
  await Promise.all([first, heavy, ...small]);
  assert.equal(order.indexOf('wide'), 4);
});

test('quality rejects invalid adaptive modes and unsupported actions', async () => {
  assert.match((await run('.', 'run', { adaptive: 'maybe' })).error, /adaptive/);
  assert.match((await run('.', 'status', { adaptive: true })).error, /adaptive/);
});
