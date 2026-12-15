import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run, runQuality, summarizeShardTiming } from '../../src/quality/index.mjs';

async function fixture(t, tasks, reuse) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quality-parallel-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.vibe-coding/delivery'), { recursive: true });
  await mkdir(path.join(root, 'cases'));
  const config = {
    version: 1,
    project: 'demo',
    modules: [{ id: 'orders', inputs: ['cases'], tasks, ...(reuse ? { reuse } : {}) }],
  };
  await writeFile(path.join(root, '.vibe-coding/delivery/quality.json'), JSON.stringify(config));
  await writeFile(
    path.join(root, '.vibe-coding/delivery/pool.json'),
    JSON.stringify({
      version: 1,
      mode: 'shared',
      hosts: [
        {
          id: 'local',
          environment: 'local',
          capabilities: ['node'],
          slots: 2,
          resources: { cpu: 2, memoryMb: 4096, db: 0, diskMb: 1024 },
          projects: ['*'],
          modules: ['*'],
        },
      ],
    }),
  );
  return root;
}
const task = (id, extra = {}) => ({
  id,
  command: ['node', `cases/${id}.mjs`],
  requires: ['node'],
  timeoutMs: 5000,
  report: 'counts',
  ...extra,
});
const program = (ms, failed = false) =>
  `await new Promise(r => setTimeout(r, ${ms})); console.log(JSON.stringify({passed:${failed ? 0 : 1},failed:${failed ? 1 : 0},skipped:0}));`;
const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
const supportsRestrictedReuse = nodeMajor > 20 || (nodeMajor === 20 && nodeMinor >= 19);
async function file(root, name, text) {
  await writeFile(path.join(root, 'cases', `${name}.mjs`), text);
}

test('independent tasks overlap, dependent failure blocks only its descendant', async (t) => {
  const tasks = [
    task('failure'),
    task('other'),
    task('dependent', { dependsOn: ['failure'], reason: 'needs prerequisite' }),
  ];
  const root = await fixture(t, tasks);
  await Promise.all([
    file(root, 'failure', program(150, true)),
    file(root, 'other', program(350)),
    file(root, 'dependent', program(0)),
  ]);
  const events = [];
  const run = await runQuality(root, {
    revision: 'demo',
    pool: 'shared',
    onProgress: (e) => {
      if (e.module === 'orders') events.push(e);
    },
  });
  const receipt = run.receipts[0];
  assert.equal(receipt.peakParallelism, 2);
  assert.deepEqual(
    receipt.tasks.map((x) => x.status),
    ['failed', 'passed', 'blocked'],
  );
  assert.equal(receipt.completed, 3);
  assert.ok(events.every((e, i) => !i || e.sequence > events[i - 1].sequence));
  assert.ok(
    events.findIndex((e) => e.type === 'task-started' && e.task === 'other') <
      events.findIndex((e) => e.type === 'task-finished' && e.task === 'failure'),
  );
});
test('same named resource serializes exclusive tasks', async (t) => {
  const opts = { execution: 'exclusive', exclusiveResource: 'db', reason: 'shared test database' };
  const root = await fixture(t, [task('first', opts), task('second', opts)]);
  await Promise.all([file(root, 'first', program(100)), file(root, 'second', program(100))]);
  const run = await runQuality(root, { revision: 'demo', pool: 'shared' });
  assert.equal(run.ok, true);
  assert.equal(run.receipts[0].peakParallelism, 1);
  assert.ok(run.receipts[0].tasks.every((x) => x.queueMs >= 0 && x.durationMs >= 0));
});
test('cancellation stops running work and resolves every task once', async (t) => {
  const root = await fixture(t, [
    task('first'),
    task('second'),
    task('later', { dependsOn: ['first'], reason: 'prerequisite' }),
  ]);
  await Promise.all(['first', 'second', 'later'].map((name) => file(root, name, program(1000))));
  const controller = new AbortController();
  const run = await runQuality(root, {
    revision: 'demo',
    pool: 'shared',
    signal: controller.signal,
    onProgress: (e) => {
      if (e.type === 'task-started') controller.abort();
    },
  });
  assert.equal(run.ok, false);
  assert.equal(run.receipts[0].completed, 3);
  assert.ok(run.receipts[0].tasks.every((x) => x.status === 'cancelled'));
  assert.equal(new Set(run.receipts[0].tasks.map((x) => x.id)).size, 3);
});
test('retry reuses passed restricted task while rerunning failed sibling', async (t) => {
  const root = await fixture(t, [task('good'), task('bad')], {
    safe: true,
    trustDomain: 'test',
    environment: 'node',
  });
  await Promise.all([file(root, 'good', program(30)), file(root, 'bad', program(30, true))]);
  const first = await runQuality(root, { revision: 'demo', module: 'orders', pool: 'shared' });
  assert.equal(first.ok, false);
  const second = await runQuality(root, {
    revision: 'demo',
    module: 'orders',
    pool: 'shared',
    retry: first.runId,
  });
  assert.equal(second.receipts[0].reused, supportsRestrictedReuse ? 1 : 0);
  if (supportsRestrictedReuse) assert.equal(second.receipts[0].tasks[0].reusedFrom.runId, first.runId);
  assert.equal(second.receipts[0].tasks[1].status, 'failed');
});
test('retry reuses an unrelated passed sibling when a failed prerequisite blocked its child', async (t) => {
  const tasks = [task('good'), task('bad'), task('child', { dependsOn: ['bad'], reason: 'needs bad task' })];
  const root = await fixture(t, tasks, { safe: true, trustDomain: 'test', environment: 'node' });
  await Promise.all([
    file(root, 'good', program(30)),
    file(root, 'bad', program(30, true)),
    file(root, 'child', program(0)),
  ]);
  const first = await runQuality(root, { revision: 'demo', module: 'orders', pool: 'shared' });
  assert.equal(first.receipts[0].status, 'failed');
  assert.deepEqual(
    first.receipts[0].tasks.map((item) => item.status),
    ['passed', 'failed', 'blocked'],
  );
  const second = await runQuality(root, {
    revision: 'demo',
    module: 'orders',
    pool: 'shared',
    retry: first.runId,
  });
  assert.equal(second.receipts[0].reused, supportsRestrictedReuse ? 1 : 0);
  if (supportsRestrictedReuse) assert.equal(second.receipts[0].tasks[0].reusedFrom.runId, first.runId);
  assert.deepEqual(
    second.receipts[0].tasks.map((item) => item.status),
    ['passed', 'failed', 'blocked'],
  );
});
test('file shards aggregate only if every shard contains passing evidence', async (t) => {
  const root = await fixture(t, [
    task('split', {
      command: ['node', 'cases/split.mjs', '{files}'],
      shardFiles: ['cases/a.txt', 'cases/b.txt'],
      shardCount: 2,
    }),
  ]);
  await file(
    root,
    'split',
    `import { readFileSync } from 'node:fs'; let passed = 0; for (const f of process.argv.slice(2)) passed += Number(readFileSync(f, 'utf8')); console.log(JSON.stringify({passed,failed:0,skipped:0}));`,
  );
  await writeFile(path.join(root, 'cases/a.txt'), '1');
  await writeFile(path.join(root, 'cases/b.txt'), '1');
  const pass = await runQuality(root, { revision: 'demo', pool: 'shared' });
  assert.equal(pass.ok, true);
  assert.equal(pass.receipts[0].tasks[0].counts.passed, 2);
  const shards = pass.receipts[0].tasks[0].shards;
  assert.deepEqual(
    shards.map((shard, index) => shard.shard),
    shards.map((_, index) => `shard-${index + 1}`),
  );
  assert.deepEqual(shards.flatMap((shard) => shard.files).sort(), ['cases/a.txt', 'cases/b.txt']);
  const receiptPath = path.join(root, '.kit-delivery/receipts', pass.runId, 'orders.json');
  const forged = JSON.parse(await readFile(receiptPath, 'utf8'));
  forged.dependencyClosureVerified = true;
  await writeFile(receiptPath, JSON.stringify(forged));
  assert.equal((await run(root, 'changed', { runId: pass.runId })).modules[0].changed, true);
  forged.tasks[0].dependencyClosureVerified = true;
  await writeFile(receiptPath, JSON.stringify(forged));
  assert.equal((await run(root, 'changed', { runId: pass.runId })).modules[0].changed, true);
  await writeFile(path.join(root, 'cases/b.txt'), '0');
  const zero = await runQuality(root, { revision: 'demo', pool: 'shared' });
  assert.deepEqual(zero.receipts[0].tasks[0].shards.flatMap((shard) => shard.files).sort(), [
    'cases/a.txt',
    'cases/b.txt',
  ]);
  assert.ok(zero.receipts[0].tasks[0].shards.every((shard, index) => shard.shard === `shard-${index + 1}`));
  if (zero.receipts[0].tasks[0].shards.length > 1) {
    assert.equal(zero.ok, false);
    assert.equal(zero.receipts[0].tasks[0].status, 'incomplete');
  }
});

test('host queue timeout blocks without executing and remains retryable', async (t) => {
  const { realpath } = await import('node:fs/promises');
  const { acquireHostLease } = await import('../../src/github-delivery/host-lease.mjs');
  const root = await fixture(t, [task('waiting')]);
  await file(root, 'waiting', program(0));
  const lock = await realpath(await mkdtemp(path.join(os.tmpdir(), 'quality-lock-')));
  const priorLock = process.env.KIT_HOST_LOCK_DIRECTORY;
  const priorTimeout = process.env.KIT_HOST_QUEUE_TIMEOUT_MS;
  t.after(async () => {
    if (priorLock === undefined) delete process.env.KIT_HOST_LOCK_DIRECTORY;
    else process.env.KIT_HOST_LOCK_DIRECTORY = priorLock;
    if (priorTimeout === undefined) delete process.env.KIT_HOST_QUEUE_TIMEOUT_MS;
    else process.env.KIT_HOST_QUEUE_TIMEOUT_MS = priorTimeout;
    await rm(lock, { recursive: true, force: true });
  });
  process.env.KIT_HOST_LOCK_DIRECTORY = lock;
  process.env.KIT_HOST_QUEUE_TIMEOUT_MS = '20';
  if (typeof process.getuid !== 'function') {
    assert.throws(() => acquireHostLease(lock), /host directory/i);
    return;
  }
  const release = acquireHostLease(lock);
  let first;
  try { first = await runQuality(root, { revision: 'demo', module: 'orders', pool: 'shared' }); }
  finally { release(); }
  const receipt = first.receipts[0], waiting = receipt.tasks[0];
  assert.equal(first.ok, false);
  assert.equal(receipt.status, 'blocked');
  assert.equal(waiting.status, 'blocked');
  assert.equal(waiting.reasonCode, 'HOST_QUEUE_TIMEOUT');
  assert.equal(waiting.counts, null);
  assert.equal(waiting.durationMs, 0);
  assert.equal(waiting.startedAt, undefined);
  assert.ok(waiting.queueMs >= 0);
  const next = await runQuality(root, { revision:'demo', module:'orders', pool:'shared', retry:first.runId });
  assert.equal(next.ok, true);
  assert.equal(next.receipts[0].tasks[0].status, 'passed');
});

test('shard execution duration is union of intervals and work is sum', () => {
  const at = (ms) => new Date(ms).toISOString();
  const shards = [
    { startedAt: at(1000), finishedAt: at(4000) },
    { startedAt: at(2000), finishedAt: at(5000) },
    { startedAt: at(7000), finishedAt: at(8000) },
    { queuedAt: at(0), finishedAt: at(9000), reasonCode: 'HOST_QUEUE_TIMEOUT' },
  ];
  assert.deepEqual(summarizeShardTiming(shards), { durationMs: 5000, workMs: 7000 });
  assert.deepEqual(summarizeShardTiming([{ queuedAt: at(0), finishedAt: at(1000) }]), { durationMs: 0, workMs: 0 });
});
