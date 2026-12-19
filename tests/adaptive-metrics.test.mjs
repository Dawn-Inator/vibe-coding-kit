import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFinishMetrics, recentVerificationPressure, reportFinishMetrics } from '../src/worktrees/finish-metrics.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'adaptive-metrics-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folder = join(dir, 'finish-metrics');
  mkdirSync(folder);
  const now = Date.now();
  function save(overrides) {
    const row = { version: 1, outcome: 'landed', phaseMs: {}, startedAt: now - 10000, durationMs: 500,
      resourceWaitMs: 25, resourceRunMs: 100, ...overrides };
    writeFileSync(join(folder, `${row.startedAt}-${randomUUID()}.json`), JSON.stringify(row));
  }
  return { dir, save, now };
}

test('pressure records boolean admissions only and preserves legacy runs', t => {
  const { dir, save } = fixture(t);
  save({});
  const metrics = createFinishMetrics(dir);
  metrics.pressure(false);
  metrics.pressure(true);
  metrics.pressure('true');
  metrics.end('failed');
  metrics.pressure(true);
  const report = reportFinishMetrics(dir);
  assert.equal(report.throughput, undefined);
  assert.deepEqual(report.counters.adaptiveAttempts, { count: 1, total: 2, p50: 2, p95: 2 });
  assert.equal(report.counters.pressureLimitedAttempts.total, 1);
  const file = join(dir, 'blocked');
  writeFileSync(file, '');
  createFinishMetrics(file).pressure(true);
  assert.equal(recentVerificationPressure(file), false);
});

test('throughput counts retained completions once per run and separates downstream outcomes', t => {
  const { dir, save, now } = fixture(t);
  for (const outcome of ['landed', 'landed_pending', 'landed_failed', 'landed_superseded',
    'running', 'failed', 'unknown', 'no_push', 'other']) save({ outcome, attempts: 5 });
  save({ startedAt: now - 3600000, durationMs: 3500000 });
  save({ startedAt: now - 3600000 });
  save({ startedAt: now + 3600000 });
  save({ outcome: 'landed_unrecognized' });
  const report = reportFinishMetrics(dir, { since: '30m' });
  assert.equal(report.errors, 1);
  assert.equal(report.incomplete, 1);
  assert.deepEqual(report.throughput, { hours: 0.5, landed: 2, landedPerHour: 4,
    sourceLanded: 5, sourceLandedPerHour: 10 });
});

test('pressure requires at least three usable samples and two thirds at 25% command wait', t => {
  const { dir, save, now } = fixture(t);
  save({});
  save({});
  for (const bad of [{ outcome: 'running' }, { phaseMs: { queue: -1 } }, { resourceWaitMs: undefined },
    { resourceRunMs: 0 }, { resourceWaitMs: '30' }, { resourceRunMs: -100 },
    { startedAt: now - 90000000 }, { startedAt: now + 100000 }]) save(bad);
  assert.equal(recentVerificationPressure(dir), false);
  save({ resourceWaitMs: 24, candidateWaitMs: 500000 });
  assert.equal(recentVerificationPressure(dir), true);
  save({ resourceWaitMs: 24, candidateWaitMs: 500000 });
  assert.equal(recentVerificationPressure(dir), false);
});

test('pressure selects the ten most recently completed samples, even for long runs', t => {
  const { dir, save, now } = fixture(t);
  for (let i = 0; i < 20; i++) save({ startedAt: now - 100000, resourceWaitMs: 0 });
  for (let i = 0; i < 10; i++) save({ startedAt: now - 90000000, durationMs: 89990000 });
  assert.equal(recentVerificationPressure(dir), true);
  for (let i = 0; i < 4; i++) save({ startedAt: now - 2000, resourceWaitMs: 0 });
  assert.equal(recentVerificationPressure(dir), false);
});
