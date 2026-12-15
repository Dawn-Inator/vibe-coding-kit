// Offline ARMS trace policy. Aggregates only: no span attributes or payloads are returned.
const ID = /^[a-z][a-z0-9-]{0,62}$/;
const object = (x) => x && typeof x === 'object' && !Array.isArray(x);
const stagesValid = (x) =>
  Array.isArray(x) &&
  x.length > 0 &&
  new Set(x).size === x.length &&
  x.every((y) => ['dev', 'stg', 'prod'].includes(y));
const integer = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;
const ratio = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;
export function defaults({ stages } = {}) {
  return {
    provider: 'aliyun-arms',
    stages: stagesValid(stages) ? [...stages] : ['dev', 'stg', 'prod'],
    services: [],
    windowMs: 900000,
    maxEvidenceAgeMs: 300000,
    p95LatencyMs: 1000,
    maxErrorRate: 0.05,
    minCoverage: 0.95,
    minRequests: 1,
  };
}
export function validate(config) {
  const errors = [];
  if (!object(config)) return ['Invalid tracing configuration'];
  if (config.provider !== 'aliyun-arms') errors.push('Invalid tracing provider');
  if (!stagesValid(config.stages)) errors.push('Invalid tracing stages');
  if (!integer(config.windowMs, 1000, 604800000) || !integer(config.maxEvidenceAgeMs, 1000, 604800000))
    errors.push('Invalid tracing window or evidence age');
  if (
    typeof config.p95LatencyMs !== 'number' ||
    !Number.isFinite(config.p95LatencyMs) ||
    config.p95LatencyMs <= 0 ||
    config.p95LatencyMs > 3600000
  )
    errors.push('Invalid tracing latency threshold');
  if (!ratio(config.maxErrorRate) || !ratio(config.minCoverage)) errors.push('Invalid tracing rate threshold');
  if (!integer(config.minRequests, 1, 1000000000)) errors.push('Invalid tracing minimum requests');
  if (
    !Array.isArray(config.services) ||
    config.services.some((x) => !object(x) || !ID.test(x.id ?? '')) ||
    new Set((config.services ?? []).map((x) => x?.id)).size !== (config.services ?? []).length
  )
    errors.push('Invalid tracing services');
  return errors;
}
function context(config, ctx) {
  return object(ctx) && Number.isSafeInteger(ctx.now) && ctx.now >= 0 && config.stages.includes(ctx.stage);
}
export function plan(config, ctx = {}) {
  const errors = validate(config);
  if (errors.length || !context(config, ctx))
    return { ok: false, errors: errors.length ? errors : ['Invalid tracing context'] };
  return {
    ok: true,
    module: 'tracing',
    provider: 'aliyun-arms',
    stage: ctx.stage,
    action: 'plan-only',
    unbound: config.services.length === 0,
    services: config.services.map((x) => x.id),
    windowMs: config.windowMs,
    fromMs: Math.max(0, ctx.now - config.windowMs),
    toMs: ctx.now,
    thresholds: {
      p95LatencyMs: config.p95LatencyMs,
      maxErrorRate: config.maxErrorRate,
      minCoverage: config.minCoverage,
      minRequests: config.minRequests,
    },
    output: 'aggregate-only',
    notices: [
      'Operator must configure instrumentation and independently obtain read-only aggregate evidence; no resources are changed.',
    ],
  };
}
export function evaluate(config, input, ctx = {}) {
  const errors = validate(config);
  if (errors.length || !context(config, ctx))
    return { ok: false, findings: [{ code: 'invalid-config-or-context' }] };
  const findings = [];
  if (!config.services.length) findings.push({ code: 'services-not-configured' });
  const samples = object(input) && Array.isArray(input.services) ? input.services : [];
  for (const service of config.services) {
    const rows = samples.filter((x) => object(x) && x.id === service.id);
    if (rows.length !== 1) {
      findings.push({ code: rows.length ? 'duplicate-service' : 'service-missing', service: service.id });
      continue;
    }
    const sample = rows[0];
    const issue = (code) => findings.push({ code, service: service.id });
    if (!integer(sample.observedAt, 0, ctx.now) || ctx.now - sample.observedAt > config.maxEvidenceAgeMs)
      issue('evidence-stale-or-invalid');
    if (sample.windowMs !== config.windowMs) issue('query-window-unverified');
    if (sample.connected !== true) issue('trace-service-not-connected');
    if (
      !integer(sample.requestCount, 0, Number.MAX_SAFE_INTEGER) ||
      !integer(sample.tracedRequests, 0, Number.MAX_SAFE_INTEGER) ||
      !integer(sample.errorCount, 0, Number.MAX_SAFE_INTEGER) ||
      sample.tracedRequests > sample.requestCount ||
      sample.errorCount > sample.requestCount
    ) {
      issue('invalid-request-counts');
      continue;
    }
    if (sample.requestCount < config.minRequests) {
      issue('insufficient-requests');
      continue;
    }
    if (sample.tracedRequests / sample.requestCount < config.minCoverage) issue('trace-coverage-low');
    if (sample.errorCount / sample.requestCount > config.maxErrorRate) issue('trace-error-rate-high');
    if (
      typeof sample.p95LatencyMs !== 'number' ||
      !Number.isFinite(sample.p95LatencyMs) ||
      sample.p95LatencyMs < 0
    )
      issue('trace-latency-missing');
    else if (sample.p95LatencyMs > config.p95LatencyMs) issue('trace-latency-high');
  }
  return { ok: findings.length === 0, findings, module: 'tracing', stage: ctx.stage };
}
