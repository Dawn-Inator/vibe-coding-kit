// Offline SLS collection/query policy. No credentials, cloud calls or raw log output.
const ID = /^[a-z][a-z0-9-]{0,62}$/;
const stagesValid = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  new Set(value).size === value.length &&
  value.every((x) => ['dev', 'stg', 'prod'].includes(x));
const intBetween = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const object = (x) => x && typeof x === 'object' && !Array.isArray(x);
const stageList = (stages) => (stagesValid(stages) ? [...stages] : ['dev', 'stg', 'prod']);

export function defaults({ stages } = {}) {
  return {
    provider: 'aliyun-sls',
    stages: stageList(stages),
    streams: [],
    retentionDays: 30,
    windowMs: 900000,
    heartbeatMaxAgeMs: 600000,
    maxEvidenceAgeMs: 300000,
    queryLimit: 100,
    redaction: 'allowlist-only',
  };
}
export function validate(config) {
  const errors = [];
  if (!object(config)) return ['Invalid logging configuration'];
  if (config.provider !== 'aliyun-sls') errors.push('Invalid logging provider');
  if (!stagesValid(config.stages)) errors.push('Invalid logging stages');
  if (!intBetween(config.retentionDays, 1, 3650)) errors.push('Invalid logging retention');
  if (!intBetween(config.windowMs, 1000, 604800000)) errors.push('Invalid logging query window');
  if (!intBetween(config.heartbeatMaxAgeMs, 1000, 604800000)) errors.push('Invalid logging heartbeat age');
  if (!intBetween(config.maxEvidenceAgeMs, 1000, 604800000)) errors.push('Invalid logging evidence age');
  if (!intBetween(config.queryLimit, 1, 1000)) errors.push('Invalid logging query limit');
  if (config.redaction !== 'allowlist-only') errors.push('Invalid logging redaction');
  if (
    !Array.isArray(config.streams) ||
    config.streams.some(
      (x) =>
        !object(x) ||
        !ID.test(x.id ?? '') ||
        (x.expectEvents !== undefined && typeof x.expectEvents !== 'boolean'),
    ) ||
    new Set((config.streams ?? []).map((x) => x?.id)).size !== (config.streams ?? []).length
  )
    errors.push('Invalid logging streams');
  return errors;
}
function context(config, ctx) {
  return object(ctx) && Number.isSafeInteger(ctx.now) && ctx.now >= 0 && config.stages.includes(ctx.stage);
}
export function plan(config, ctx = {}) {
  const errors = validate(config);
  if (errors.length || !context(config, ctx))
    return { ok: false, errors: errors.length ? errors : ['Invalid logging context'] };
  return {
    ok: true,
    module: 'logging',
    provider: 'aliyun-sls',
    stage: ctx.stage,
    action: 'plan-only',
    unbound: config.streams.length === 0,
    collection: {
      streams: config.streams.map((x) => ({ id: x.id, expectEvents: x.expectEvents !== false })),
      heartbeatMaxAgeMs: config.heartbeatMaxAgeMs,
    },
    query: {
      windowMs: config.windowMs,
      fromMs: Math.max(0, ctx.now - config.windowMs),
      toMs: ctx.now,
      limit: config.queryLimit,
      output: 'aggregate-only',
    },
    retention: { days: config.retentionDays },
    redaction: 'allowlist-only',
    notices: [
      'Operator must configure and verify collection, retention and permissions independently; this plan makes no cloud changes.',
    ],
  };
}
// A narrow allowlist avoids leaking messages, URLs, identities, credentials and arbitrary nested fields.
export function redact(record) {
  if (!object(record)) return {};
  const result = {};
  if (Number.isSafeInteger(record.timestamp) && record.timestamp >= 0) result.timestamp = record.timestamp;
  if (['debug', 'info', 'warn', 'error', 'fatal'].includes(record.level)) result.level = record.level;
  return result;
}
export function evaluate(config, input, ctx = {}) {
  const errors = validate(config);
  if (errors.length || !context(config, ctx))
    return { ok: false, findings: [{ code: 'invalid-config-or-context' }] };
  const findings = [];
  if (!config.streams.length) findings.push({ code: 'streams-not-configured' });
  const observations = object(input) && Array.isArray(input.streams) ? input.streams : [];
  for (const source of config.streams) {
    const matches = observations.filter((x) => object(x) && x.id === source.id);
    if (matches.length !== 1) {
      findings.push({ code: matches.length ? 'duplicate-stream' : 'stream-missing', stream: source.id });
      continue;
    }
    const sample = matches[0];
    const issue = (code) => findings.push({ code, stream: source.id });
    if (!intBetween(sample.observedAt, 0, ctx.now) || ctx.now - sample.observedAt > config.maxEvidenceAgeMs)
      issue('evidence-stale-or-invalid');
    if (sample.windowMs !== config.windowMs) issue('query-window-unverified');
    if (sample.collectorPresent !== true) issue('collector-missing');
    if (
      !intBetween(sample.lastHeartbeatAt, 0, ctx.now) ||
      ctx.now - sample.lastHeartbeatAt > config.heartbeatMaxAgeMs
    )
      issue('collector-heartbeat-stale-or-missing');
    if (!intBetween(sample.eventCount, 0, Number.MAX_SAFE_INTEGER)) issue('event-count-missing');
    else if (source.expectEvents !== false && sample.eventCount === 0) issue('log-stream-empty');
    if (sample.retentionDays !== config.retentionDays) issue('retention-unverified-or-drift');
    if (sample.redactionEnabled !== true) issue('redaction-unverified');
  }
  return { ok: findings.length === 0, findings, module: 'logging', stage: ctx.stage };
}
