const ID = /^[a-z][a-z0-9-]{0,62}$/;
const kinds = new Set(['ecs', 'rds', 'redis', 'alb', 'test-host', 'build-host']);
const operators = new Set(['gt', 'gte', 'lt', 'lte']);

export function defaults({ profile, machines, stages } = {}) {
  return {
    enabled: true,
    region: '',
    maxAgeMs: 300000,
    rules: [],
    templates: [
      {
        kind: 'ecs',
        namespace: 'acs_ecs_dashboard',
        metric: 'CPUUtilization',
        statistic: 'Average',
        operator: 'gte',
        threshold: 80,
      },
      {
        kind: 'rds',
        namespace: 'acs_rds_dashboard',
        metric: 'CpuUsage',
        statistic: 'Average',
        operator: 'gte',
        threshold: 80,
      },
      {
        kind: 'redis',
        namespace: 'acs_kvstore',
        metric: 'CPUUsage',
        statistic: 'Average',
        operator: 'gte',
        threshold: 80,
      },
      { kind: 'alb', namespace: 'acs_alb', metric: 'QPS', statistic: 'Average', operator: 'gte', threshold: 1000 },
      {
        kind: 'test-host',
        namespace: 'acs_ecs_dashboard',
        metric: 'CPUUtilization',
        statistic: 'Average',
        operator: 'gte',
        threshold: 80,
      },
      {
        kind: 'build-host',
        namespace: 'acs_ecs_dashboard',
        metric: 'CPUUtilization',
        statistic: 'Average',
        operator: 'gte',
        threshold: 80,
      },
    ],
    notes: [
      'Examples require operator verification of metric names, units, dimensions, thresholds and resource bindings; no host IDs or active rules are inferred.',
    ],
  };
}
export function validate(config) {
  const errors = [];
  if (!config || typeof config !== 'object' || Array.isArray(config))
    return ['monitoring config must be an object'];
  if (typeof config.enabled !== 'boolean') errors.push('enabled must be boolean');
  if (config.enabled === false) return errors;
  const unbound = Array.isArray(config.rules) && config.rules.length === 0;
  if (
    !(unbound && config.region === '') &&
    (typeof config.region !== 'string' || !/^[a-z0-9-]+$/.test(config.region))
  )
    errors.push('region is required');
  if (!Number.isInteger(config.maxAgeMs) || config.maxAgeMs < 1000 || config.maxAgeMs > 86400000)
    errors.push('maxAgeMs must be 1000..86400000');
  if (!Array.isArray(config.rules)) return [...errors, 'rules must be an array'];
  if (unbound) return errors;
  const seen = new Set();
  for (const rule of config.rules) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      errors.push('invalid rule');
      continue;
    }
    const label = rule.id || 'unknown';
    if (!ID.test(rule.id || '') || seen.has(rule.id)) errors.push(`invalid or duplicate rule id: ${label}`);
    else seen.add(rule.id);
    if (typeof rule.stage !== 'string' || !ID.test(rule.stage)) errors.push(`stage required: ${label}`);
    if (!kinds.has(rule.kind)) errors.push(`invalid kind: ${label}`);
    if (typeof rule.namespace !== 'string' || !/^[a-zA-Z0-9_]+$/.test(rule.namespace))
      errors.push(`invalid namespace: ${label}`);
    if (typeof rule.metric !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(rule.metric))
      errors.push(`invalid metric: ${label}`);
    if (!['Average', 'Maximum', 'Minimum', 'Sum'].includes(rule.statistic))
      errors.push(`invalid statistic: ${label}`);
    if (!operators.has(rule.operator) || !Number.isFinite(rule.threshold))
      errors.push(`invalid threshold: ${label}`);
    if (
      !rule.dimensions ||
      typeof rule.dimensions !== 'object' ||
      Array.isArray(rule.dimensions) ||
      !Object.keys(rule.dimensions).length ||
      Object.entries(rule.dimensions).some(
        ([k, v]) => !/^[A-Za-z][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string' || !v.trim() || v.length > 128,
      )
    )
      errors.push(`explicit dimensions required: ${label}`);
    if (rule.period !== undefined && (!Number.isInteger(rule.period) || rule.period < 60 || rule.period > 86400))
      errors.push(`invalid period: ${label}`);
  }
  return errors;
}
const cmsOperator = {
  gt: 'GreaterThanThreshold',
  gte: 'GreaterThanOrEqualToThreshold',
  lt: 'LessThanThreshold',
  lte: 'LessThanOrEqualToThreshold',
};
export function plan(config, ctx = {}) {
  const errors = validate(config);
  if (config?.enabled && Array.isArray(config.rules) && !config.rules.length)
    return {
      ok: true,
      unbound: true,
      errors,
      rules: [],
      note: 'Configure region, stage-scoped resources and metrics before collection or deployment.',
    };
  if (errors.length) return { ok: false, errors, rules: [] };
  if (!config.enabled) return { ok: true, disabled: true, rules: [] };
  if (typeof ctx.stage !== 'string' || !ID.test(ctx.stage))
    return { ok: false, errors: ['valid stage required'], rules: [] };
  const selected = config.rules.filter((r) => r.stage === ctx.stage);
  if (!selected.length) return { ok: true, unbound: true, errors: ['No rules configured for stage'], rules: [] };
  return {
    ok: true,
    deployment: 'preview-only',
    region: config.region,
    project: ctx.project,
    stage: ctx.stage,
    rules: selected.map((r) => ({
      id: r.id,
      kind: r.kind,
      namespace: r.namespace,
      metric: r.metric,
      dimensions: r.dimensions,
      period: r.period ?? 60,
      statistic: r.statistic,
      operator: cmsOperator[r.operator],
      threshold: r.threshold,
    })),
    note: 'Semantic CloudMonitor rule plan only; operator must verify metric semantics, notification destination and provider API, then separately authorize deployment.',
  };
}
export function evaluate(config, input, ctx = {}) {
  const errors = validate(config);
  if (errors.length)
    return { ok: false, findings: errors.map((message) => ({ code: 'invalid-config', message })) };
  if (!config.enabled) return { ok: true, disabled: true, findings: [] };
  if (typeof ctx.stage !== 'string' || !ID.test(ctx.stage))
    return { ok: false, findings: [{ code: 'invalid-stage' }] };
  const selected = config.rules.filter((r) => r.stage === ctx.stage);
  if (!selected.length) return { ok: false, findings: [{ code: 'unbound-stage', stage: ctx.stage }] };
  const now = ctx.now;
  if (!Number.isFinite(now))
    return { ok: false, findings: [{ code: 'invalid-clock', message: 'Evaluation time required' }] };
  const findings = [];
  if (!input || !Array.isArray(input.samples))
    return { ok: false, findings: [{ code: 'missing-samples', message: 'Monitoring evidence is missing' }] };
  for (const rule of selected) {
    const matches = input.samples.filter((x) => x && x.ruleId === rule.id);
    if (matches.length !== 1) {
      findings.push({ code: matches.length ? 'duplicate-sample' : 'missing-sample', ruleId: rule.id });
      continue;
    }
    const sample = matches[0];
    if (sample.error) {
      findings.push({ code: 'collection-error', ruleId: rule.id, message: 'Metric collection failed' });
      continue;
    }
    if (!Number.isFinite(sample.timestamp) || !Number.isFinite(sample.value)) {
      findings.push({ code: 'invalid-sample', ruleId: rule.id });
      continue;
    }
    if (sample.timestamp > now || now - sample.timestamp > config.maxAgeMs) {
      findings.push({ code: 'stale-sample', ruleId: rule.id, timestamp: sample.timestamp });
      continue;
    }
    const crossed =
      rule.operator === 'gt'
        ? sample.value > rule.threshold
        : rule.operator === 'gte'
          ? sample.value >= rule.threshold
          : rule.operator === 'lt'
            ? sample.value < rule.threshold
            : sample.value <= rule.threshold;
    if (crossed)
      findings.push({
        code: 'threshold',
        ruleId: rule.id,
        value: sample.value,
        threshold: rule.threshold,
        operator: rule.operator,
      });
  }
  return { ok: findings.length === 0, findings };
}
