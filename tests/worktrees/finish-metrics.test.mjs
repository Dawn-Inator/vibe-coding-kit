import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFinishMetrics, reportFinishMetrics } from '../../src/worktrees/finish-metrics.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'finish-metrics-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('concurrent finishes have independent checkpoints, retries and terminal outcomes', t => {
  const dir = fixture(t);
  const first = createFinishMetrics(dir, { branch: 'private-task', baseBranch: 'private-base' });
  const second = createFinishMetrics(dir);
  first.phase('queue');
  second.phase('prepare');
  first.phase('fetch');
  first.phase('queue');
  first.phase('private-unknown');
  first.end('landed_pending', { attempts: 2, lockHeldMs: 4, message: 'private-error' });
  first.end('failed');
  first.phase('cleanup');
  const partial = reportFinishMetrics(dir, { since: '7d' });
  assert.equal(partial.completed, 1);
  assert.equal(partial.incomplete, 1);
  assert.equal(partial.phases.queue.count, 1);
  assert.equal(partial.counters.lockHeldMs.total, 4);
  assert.equal(partial.counters.attempts.total, 2);
  const folder = join(dir, 'finish-metrics');
  const logs = readdirSync(folder).map(file => readFileSync(join(folder, file), 'utf8'));
  assert.equal(logs.length, 2);
  assert.doesNotMatch(logs.join(''), /private-/);
  const done = logs.map(s => JSON.parse(s)).find(r => r.outcome === 'landed_pending');
  assert.equal(done.visits.queue, 2);
  assert.equal(done.visits.cleanup, undefined);
  const sum = Object.values(done.phaseMs).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - done.durationMs) < 0.001);
  second.end('failed');
  assert.deepEqual(reportFinishMetrics(dir).outcomes, { failed: 1, landed_pending: 1 });
});

test('summary uses nearest rank, excludes stale runs and counts corrupt records', t => {
  const dir = fixture(t);
  assert.equal(reportFinishMetrics(dir).durationMs.p50, null);
  const folder = join(dir, 'finish-metrics');
  mkdirSync(folder);
  function save(data) {
    writeFileSync(join(folder, `${Date.now()}-${randomUUID()}.json`), JSON.stringify(data));
  }
  const row = { version: 1, startedAt: Date.now(), durationMs: 10, outcome: 'landed', phaseMs: {} };
  for (let n = 1; n <= 20; n++) save({ ...row, durationMs: 2 * n, phaseMs: { prepare: n } });
  save({ ...row, startedAt: Date.now() - 86400000 });
  save({ ...row, phaseMs: { queue: -1 } });
  save({ ...row, outcome: '__proto__' });
  const report = reportFinishMetrics(dir, { since: '1h' });
  assert.deepEqual(report.durationMs, { count: 20, total: 420, p50: 20, p95: 38 });
  assert.deepEqual(report.phases.prepare, { count: 20, total: 210, p50: 10, p95: 19 });
  assert.equal(report.errors, 2);
  assert.equal(reportFinishMetrics(dir).completed, 21);
  assert.throws(() => reportFinishMetrics(dir, { since: 'bad' }), /--since/);
});

test('unwritable and redirected metrics never abort work or modify an external directory', t => {
  const dir = fixture(t);
  const external = fixture(t);
  const folder = join(dir, 'finish-metrics');
  const started = createFinishMetrics(dir);
  rmSync(folder, { recursive: true });
  symlinkSync(external, folder, 'junction');
  started.phase('queue');
  const other = createFinishMetrics(dir);
  other.candidateWait(2);
  other.verification({ executed: 4, reused: 1, invalidated: 0, resourceWaitMs: 10 });
  other.phase('fetch');
  other.end('failed');
  assert.equal(reportFinishMetrics(dir).errors, 1);
  assert.deepEqual(readdirSync(external), []);
  rmSync(folder);
  writeFileSync(folder, 'blocked');
  started.phase('fetch');
  started.end('landed');
  assert.equal(readFileSync(folder, 'utf8'), 'blocked');
});

test('retention removes only old run files', t => {
  const dir = fixture(t);
  const folder = join(dir, 'finish-metrics');
  mkdirSync(folder);
  for (let i = 0; i < 501; i++) {
    writeFileSync(join(folder, `${Date.now() - 10000}-${randomUUID()}.json`), '{}');
  }
  writeFileSync(join(folder, 'keep.json'), 'unrelated');
  createFinishMetrics(dir).end('landed');
  assert.equal(readdirSync(folder).length, 501);
  assert.equal(readFileSync(join(folder, 'keep.json'), 'utf8'), 'unrelated');
  assert.equal(reportFinishMetrics(dir).completed, 1);
});

test('verification counts successful retries and ignores incomplete or invalid diagnostics', t => {
  const dir = fixture(t);
  const metrics = createFinishMetrics(dir);
  metrics.verification({ executed: 4, reused: 0, invalidated: 1 });
  metrics.verification({ executed: 2, reused: 2, invalidated: 0 });
  metrics.verification({ executed: 100 });
  metrics.verification({ executed: 5, reused: -1, invalidated: 0 });
  metrics.end('failed');
  const { counters } = reportFinishMetrics(dir);
  assert.deepEqual([counters.executed.total, counters.reused.total, counters.invalidated.total], [6, 2, 1]);
});

test('resource sums and peak waits are per finish before percentile aggregation', t => {
  const dir = fixture(t);
  const counts = { executed: 3, reused: 1, invalidated: 0 };
  const first = createFinishMetrics(dir);
  first.candidateWait(1.5);
  first.verification({ ...counts, resourceWaitMs: 8, resourceMaxWaitMs: 7,
    resourceRequests: 3, resourceRunMs: 50, resourceName: 'private-name' });
  first.candidateWait(3.5);
  first.verification({ ...counts, resourceWaitMs: 5, resourceMaxWaitMs: 3,
    resourceRequests: 2, resourceRunMs: 75 });
  first.end('landed');
  first.candidateWait(99);
  const second = createFinishMetrics(dir);
  second.candidateWait(0);
  second.verification({ ...counts, resourceWaitMs: 1, resourceMaxWaitMs: 1,
    resourceRequests: 1, resourceRunMs: 10 });
  second.end('no_push');
  const legacy = createFinishMetrics(dir);
  legacy.verification(counts);
  legacy.end('landed');
  const { counters } = reportFinishMetrics(dir);
  assert.equal(counters.executed.total, 12);
  assert.deepEqual(counters.resourceWaitMs, { count: 2, total: 14, p50: 1, p95: 13 });
  assert.deepEqual(counters.resourceMaxWaitMs, { count: 2, total: 8, p50: 1, p95: 7 });
  assert.deepEqual(counters.resourceRequests, { count: 2, total: 6, p50: 1, p95: 5 });
  assert.deepEqual(counters.resourceRunMs, { count: 2, total: 135, p50: 10, p95: 125 });
  assert.deepEqual(counters.candidateWaitMs, { count: 2, total: 5, p50: 0, p95: 5 });
  const folder = join(dir, 'finish-metrics');
  for (const name of readdirSync(folder)) assert.doesNotMatch(readFileSync(join(folder, name), 'utf8'), /private-name/);
});

test('invalid optional telemetry preserves legacy counters and never leaks arbitrary data', t => {
  const dir = fixture(t);
  const run = createFinishMetrics(dir);
  const counts = { executed: 4, reused: 2, invalidated: 1 };
  run.candidateWait(NaN);
  run.candidateWait(-1);
  run.candidateWait(Infinity);
  run.verification({ ...counts, resourceWaitMs: 'private-value', resourceMaxWaitMs: -1,
    resourceRequests: 1.2, resourceRunMs: NaN });
  run.verification({ ...counts, resourceWaitMs: 1, resourceRequests: 2 });
  run.verification({ ...counts, resourceWaitMs: Number.MAX_SAFE_INTEGER, resourceRequests: Infinity });
  run.end('failed');
  const folder = join(dir, 'finish-metrics');
  const path = join(folder, readdirSync(folder)[0]);
  const raw = readFileSync(path, 'utf8');
  assert.doesNotMatch(raw, /private-value/);
  writeFileSync(path, JSON.stringify({ ...JSON.parse(raw), resourceMaxWaitMs: {}, resourceRunMs: -1 }));
  const { counters, completed, errors } = reportFinishMetrics(dir);
  assert.equal(completed, 1);
  assert.equal(errors, 0);
  assert.equal(counters.executed.total, 12);
  assert.equal(counters.reused.total, 6);
  assert.equal(counters.invalidated.total, 3);
  assert.equal(counters.resourceMaxWaitMs, undefined);
  assert.equal(counters.resourceRunMs, undefined);
  assert.equal(counters.resourceWaitMs.total, 1);
  assert.equal(counters.resourceRequests.total, 2);
  assert.equal(counters.candidateWaitMs, undefined);
});
