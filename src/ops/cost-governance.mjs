// Evaluates supplied cost and host observations; never calls a provider or mutates resources.
const ID = /^[a-z][a-z0-9-]{0,62}$/;
const validId = (value) => typeof value === 'string' && ID.test(value);
const time = (value, now) => Number.isFinite(value) && value >= 0 && value <= now;
export function defaults({ profile, machines, stages } = {}) {
  return {
    version: 1,
    profile: typeof profile === 'string' ? profile : 'standard',
    stages: Array.isArray(stages) ? stages.filter(validId) : [],
    budget: null,
    idleMinMs: 3600000,
    observationMaxAgeMs: 300000,
  };
}
export function validate(config) {
  const errors = [];
  if (!config || config.version !== 1) return ['cost-governance.version must be 1'];
  if (
    !Array.isArray(config.stages) ||
    config.stages.some((s) => !validId(s)) ||
    new Set(config.stages).size !== config.stages.length
  )
    errors.push('cost-governance.stages must contain unique valid IDs');
  for (const key of ['idleMinMs', 'observationMaxAgeMs'])
    if (!Number.isSafeInteger(config[key]) || config[key] <= 0)
      errors.push(`cost-governance.${key} must be positive`);
  if (
    config.budget !== null &&
    (!config.budget ||
      !Number.isFinite(config.budget.limit) ||
      config.budget.limit <= 0 ||
      !/^[A-Z]{3}$/.test(config.budget.currency || ''))
  )
    errors.push('cost-governance.budget must specify a positive limit and ISO currency or null');
  return errors;
}
export function plan(config, ctx = {}) {
  const errors = validate(config);
  return {
    ok: errors.length === 0,
    errors,
    project: ctx.project ?? null,
    stage: ctx.stage ?? null,
    advisory: true,
    checks: ['budget', 'test-and-build-host-idleness'],
    effects: 'none',
  };
}
export function evaluate(config, input, ctx = {}) {
  const errors = validate(config);
  if (
    errors.length ||
    !Number.isFinite(ctx.now) ||
    ctx.now < 0 ||
    !validId(ctx.stage) ||
    !config.stages.includes(ctx.stage)
  )
    return {
      ok: false,
      findings: [
        {
          code: 'invalid-context',
          detail: errors.join('; ') || 'Valid current time and configured stage are required',
        },
      ],
      advisory: true,
    };
  const findings = [];
  const add = (code, detail, advice, extra = {}) => findings.push({ code, detail, advice, ...extra });
  if (config.budget) {
    const spend = input?.spend;
    if (
      !spend ||
      !Number.isFinite(spend.amount) ||
      spend.amount < 0 ||
      spend.currency !== config.budget.currency ||
      !time(spend.observedAt, ctx.now) ||
      ctx.now - spend.observedAt > config.observationMaxAgeMs
    )
      add(
        'budget-unknown',
        'Fresh cost observation in the budget currency is required',
        'Obtain current billing evidence before deciding on costs.',
      );
    else if (spend.amount >= config.budget.limit)
      add(
        'budget-exceeded',
        'Observed spending meets or exceeds the configured budget',
        'Review billing and obtain approval for any cost or resource change.',
      );
  } else
    add(
      'budget-unconfigured',
      'No budget is configured',
      'Set a budget and currency if cost monitoring is desired.',
    );
  if (!Array.isArray(input?.hosts))
    add('hosts-unknown', 'Host and lease observations are missing', 'Collect fresh inventory and lease evidence.');
  else {
    const counts = new Map();
    for (const host of input.hosts)
      if (host && validId(host.id)) counts.set(host.id, (counts.get(host.id) || 0) + 1);
    const reported = new Set();
    for (const host of input.hosts) {
      if (!host || !validId(host.id) || !['test', 'build'].includes(host.role)) {
        add(
          'host-unclassified',
          'Host is invalid or not exclusively classified as test or build',
          'Identify ownership and role before considering any action.',
        );
        continue;
      }
      const info = { host: host.id, role: host.role };
      if (counts.get(host.id) > 1) {
        if (!reported.has(host.id))
          add(
            'host-duplicate',
            'Host has duplicate observations that may conflict',
            'Reconcile the complete host and lease inventory; do not recommend stopping.',
            info,
          );
        reported.add(host.id);
        continue;
      }
      if (
        !time(host.observedAt, ctx.now) ||
        ctx.now - host.observedAt > config.observationMaxAgeMs ||
        !['running', 'stopped'].includes(host.state)
      ) {
        add(
          'host-state-unknown',
          'Host state evidence is absent, stale or invalid',
          'Refresh inventory and lease evidence; do not recommend stopping.',
          info,
        );
      } else if (host.state === 'stopped') {
        if (Number.isSafeInteger(host.activeLeases) && host.activeLeases > 0)
          add(
            'host-state-conflict',
            'A stopped host is reported with active leases',
            'Reconcile host state and leases before any action.',
            info,
          );
      } else if (!Number.isSafeInteger(host.activeLeases) || host.activeLeases < 0) {
        add(
          'host-state-unknown',
          'Running host lease evidence is absent or invalid',
          'Refresh lease evidence; do not recommend stopping.',
          info,
        );
      } else if (host.activeLeases > 0) {
        // Busy is normal, including when there is no meaningful idleSince value.
        continue;
      } else if (!time(host.idleSince, ctx.now)) {
        add(
          'host-state-unknown',
          'Running host idleness evidence is absent or invalid',
          'Refresh idleness evidence; do not recommend stopping.',
          info,
        );
      } else if (ctx.now - host.idleSince >= config.idleMinMs) {
        add(
          'host-idle-review',
          'Host appears idle with zero observed active leases',
          'Review current leases, pending jobs, dependencies, stop billing effects and authorization before a separate stop decision.',
          info,
        );
      }
    }
  }
  return { ok: findings.length === 0, findings, advisory: true, stage: ctx.stage };
}
