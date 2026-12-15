import test from 'node:test';
import assert from 'node:assert/strict';
import * as logging from '../../src/ops/logging.mjs';
import * as tracing from '../../src/ops/tracing.mjs';

const ctx = { project: 'sample', stage: 'dev', now: 2000000, results: {} };
const logConfig = () => ({ ...logging.defaults({ stages: ['dev'] }), streams: [{ id: 'api' }] });
const logSample = () => ({
  streams: [
    {
      id: 'api',
      observedAt: ctx.now,
      windowMs: 900000,
      collectorPresent: true,
      lastHeartbeatAt: ctx.now,
      eventCount: 7,
      retentionDays: 30,
      redactionEnabled: true,
    },
  ],
});
const traceConfig = () => ({ ...tracing.defaults({ stages: ['dev'] }), services: [{ id: 'api' }] });
const traceSample = () => ({
  services: [
    {
      id: 'api',
      observedAt: ctx.now,
      windowMs: 900000,
      connected: true,
      requestCount: 100,
      tracedRequests: 99,
      errorCount: 1,
      p95LatencyMs: 300,
    },
  ],
});
const codes = (result) => result.findings.map((x) => x.code);

test('SLS plans are local and do not expose sensitive input or raw logs', () => {
  const c = logConfig();
  assert.deepEqual(logging.validate(c), []);
  const plan = logging.plan(c, ctx);
  assert.equal(plan.ok, true);
  assert.equal(plan.action, 'plan-only');
  assert.equal(plan.provider, 'aliyun-sls');
  assert.equal(plan.retention.days, 30);
  assert.equal(plan.redaction, 'allowlist-only');
  const secret = 'SECRET-SENTINEL-123';
  assert.deepEqual(
    logging.redact({
      timestamp: 123,
      level: 'warn',
      message: secret,
      authorization: secret,
      nested: { token: secret },
    }),
    { timestamp: 123, level: 'warn' },
  );
  const sample = logSample();
  sample.streams[0].message = secret;
  sample.token = secret;
  const result = logging.evaluate(c, sample, ctx);
  assert.equal(result.ok, true);
  assert.doesNotMatch(JSON.stringify(result), /SECRET-SENTINEL/);
  assert.doesNotMatch(JSON.stringify(logging.plan({ ...c, token: secret }, ctx)), /SECRET-SENTINEL/);
});
test('SLS liveness distinguishes missing, stale collector, no data and configuration drift', () => {
  const c = logConfig();
  assert.ok(codes(logging.evaluate(c, {}, ctx)).includes('stream-missing'));
  const sample = logSample();
  Object.assign(sample.streams[0], {
    observedAt: 0,
    lastHeartbeatAt: 0,
    eventCount: 0,
    retentionDays: 90,
    redactionEnabled: false,
  });
  const result = logging.evaluate(c, sample, ctx);
  assert.equal(result.ok, false);
  for (const expected of [
    'evidence-stale-or-invalid',
    'collector-heartbeat-stale-or-missing',
    'log-stream-empty',
    'retention-unverified-or-drift',
    'redaction-unverified',
  ])
    assert.ok(codes(result).includes(expected));
  const silent = { ...c, streams: [{ id: 'api', expectEvents: false }] };
  Object.assign(sample.streams[0], {
    observedAt: ctx.now,
    lastHeartbeatAt: ctx.now,
    retentionDays: 30,
    redactionEnabled: true,
  });
  assert.equal(logging.evaluate(silent, sample, ctx).ok, true);
  assert.equal(logging.evaluate(logging.defaults(), {}, ctx).ok, false);
  assert.ok(logging.validate({ ...c, retentionDays: 0 }).length);
});
test('ARMS validates latency, error ratio, tracing coverage and input freshness', () => {
  const c = traceConfig();
  assert.deepEqual(tracing.validate(c), []);
  assert.equal(tracing.plan(c, ctx).provider, 'aliyun-arms');
  assert.equal(tracing.evaluate(c, traceSample(), ctx).ok, true);
  const sample = traceSample();
  Object.assign(sample.services[0], {
    observedAt: 0,
    tracedRequests: 80,
    errorCount: 10,
    p95LatencyMs: 2000,
    attributes: { token: 'SECRET-SENTINEL' },
  });
  const result = tracing.evaluate(c, sample, ctx);
  assert.equal(result.ok, false);
  for (const expected of [
    'evidence-stale-or-invalid',
    'trace-coverage-low',
    'trace-error-rate-high',
    'trace-latency-high',
  ])
    assert.ok(codes(result).includes(expected));
  assert.doesNotMatch(JSON.stringify(result), /SECRET-SENTINEL/);
  assert.ok(codes(tracing.evaluate(c, {}, ctx)).includes('service-missing'));
  assert.ok(
    codes(
      tracing.evaluate(
        c,
        { services: [{ ...traceSample().services[0], requestCount: 0, tracedRequests: 0, errorCount: 0 }] },
        ctx,
      ),
    ).includes('insufficient-requests'),
  );
  assert.ok(
    codes(
      tracing.evaluate(c, { services: [{ ...traceSample().services[0], tracedRequests: 101 }] }, ctx),
    ).includes('invalid-request-counts'),
  );
  assert.equal(tracing.evaluate(tracing.defaults(), {}, ctx).ok, false);
});
test('both modules reject duplicate inputs, unknown stages, and invalid thresholds', () => {
  const log = logSample();
  log.streams.push({ ...log.streams[0] });
  const trace = traceSample();
  trace.services.push({ ...trace.services[0] });
  assert.ok(codes(logging.evaluate(logConfig(), log, ctx)).includes('duplicate-stream'));
  assert.ok(codes(tracing.evaluate(traceConfig(), trace, ctx)).includes('duplicate-service'));
  assert.equal(logging.evaluate(logConfig(), logSample(), { ...ctx, stage: 'prod' }).ok, false);
  assert.equal(tracing.evaluate(traceConfig(), traceSample(), { ...ctx, stage: 'prod' }).ok, false);
  assert.ok(tracing.validate({ ...traceConfig(), maxErrorRate: 1.1 }).length);
});
