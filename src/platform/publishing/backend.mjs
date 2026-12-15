// Explicit adapters are supplied by the consumer; this module performs no I/O by default.
const checks = ['health', 'metrics', 'traffic', 'rollback'];
export function defaults(ctx) {
  return {
    target: '',
    maxAgeMs: 300000,
    maxErrorRate: 0.01,
    minSamples: 100,
    maxTrafficPercent: 10,
    trafficSteps: [5, 10],
  };
}
export function validate(c) {
  const errors = [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['config must be an object'];
  if (typeof c.target !== 'string') errors.push('target must be a string');
  if (!Number.isSafeInteger(c.maxAgeMs) || c.maxAgeMs < 1) errors.push('invalid maxAgeMs');
  if (
    !Number.isFinite(c.maxErrorRate) ||
    c.maxErrorRate < 0 ||
    c.maxErrorRate > 1 ||
    !Number.isInteger(c.minSamples) ||
    c.minSamples < 1 ||
    !Number.isFinite(c.maxTrafficPercent) ||
    c.maxTrafficPercent <= 0 ||
    c.maxTrafficPercent > 100
  )
    errors.push('invalid canary policy');
  if (
    !Array.isArray(c.trafficSteps) ||
    !c.trafficSteps.length ||
    c.trafficSteps.some(
      (n, i) => !Number.isFinite(n) || n <= 0 || n > c.maxTrafficPercent || (i > 0 && n <= c.trafficSteps[i - 1]),
    ) ||
    c.trafficSteps.at(-1) !== c.maxTrafficPercent
  )
    errors.push('invalid traffic steps');
  return errors;
}
export function plan(c, ctx) {
  return {
    module: 'backend',
    stage: ctx.stage,
    target: c.target,
    checks,
    steps: ['preflight', 'lock', 'deploy', 'readback', 'verify', 'rollback-on-failure', 'unlock'],
  };
}
export function evaluate(c, input, ctx) {
  const findings = [];
  if (validate(c).length || !c.target) findings.push({ code: 'unbound-config' });
  if (!input || typeof input !== 'object')
    return { ok: false, findings: [...findings, { code: 'missing-observation' }] };
  if (
    input.target !== c.target ||
    input.stage !== ctx.stage ||
    !/^[a-f0-9]{40}$/.test(ctx.revision || '') ||
    input.revision !== ctx.revision
  )
    findings.push({ code: 'identity-mismatch' });
  if (
    !Number.isFinite(input.observedAt) ||
    !Number.isFinite(ctx.now) ||
    input.observedAt > ctx.now ||
    ctx.now - input.observedAt > c.maxAgeMs
  )
    findings.push({ code: 'stale-observation' });
  for (const name of checks) if (input.checks?.[name] !== 'ok') findings.push({ code: `${name}-failed` });
  if (
    !Number.isInteger(input.samples) ||
    input.samples < c.minSamples ||
    !Number.isFinite(input.errorRate) ||
    input.errorRate < 0 ||
    input.errorRate > c.maxErrorRate ||
    !Number.isFinite(input.trafficPercent) ||
    input.trafficPercent <= 0 ||
    input.trafficPercent > c.maxTrafficPercent
  )
    findings.push({ code: 'canary-policy-failed' });
  return { ok: findings.length === 0, findings };
}
export function example(ctx) {
  const revision = ctx.revision || 'a'.repeat(40);
  return {
    config: { ...defaults(ctx), target: 'example' },
    input: {
      target: 'example',
      stage: ctx.stage,
      revision,
      observedAt: ctx.now,
      checks: Object.fromEntries(checks.map((x) => [x, 'ok'])),
      samples: 100,
      errorRate: 0,
      trafficPercent: 10,
    },
  };
}
// apply is opt-in; the caller supplies isolated provider and shared-lock adapters.
export async function execute(c, ctx, adapters = {}, options = {}) {
  if (!options.apply) return { preview: true, plan: plan(c, ctx) };
  if (
    options.apply !== true ||
    validate(c).length ||
    !c.target ||
    !ctx.project ||
    !ctx.stage ||
    !/^[a-f0-9]{40}$/.test(ctx.revision || '')
  )
    throw new Error('Invalid release binding');
  for (const k of ['authorize', 'preflight', 'acquire', 'deploy', 'readback', 'rollback', 'release'])
    if (typeof adapters[k] !== 'function') throw new Error(`Missing adapter: ${k}`);
  const request = Object.freeze({
    project: ctx.project,
    stage: ctx.stage,
    target: c.target,
    revision: ctx.revision,
  });
  if ((await adapters.authorize(request)) !== true) throw new Error('Authorization denied');
  if ((await adapters.preflight(request)) !== true) throw new Error('Preflight failed');
  const clock = options.clock ?? Date.now;
  if (typeof clock !== 'function') throw new Error('Invalid clock');
  const lease = await adapters.acquire(request);
  if (!lease) throw new Error('Lock unavailable');
  let result;
  try {
    for (const trafficPercent of c.trafficSteps) {
      const step = Object.freeze({ ...request, trafficPercent });
      const startedAt = clock();
      if (!Number.isFinite(startedAt)) throw new Error('Invalid clock');
      const deployment = await adapters.deploy(step, lease);
      const observed = await adapters.readback(step, deployment, lease);
      const now = clock();
      if (
        !Number.isFinite(now) ||
        now < startedAt ||
        !Number.isFinite(observed?.observedAt) ||
        observed.observedAt < startedAt
      )
        throw new Error('Invalid observation time');
      result = evaluate(c, observed, { ...ctx, now });
      if (!result.ok || observed.project !== request.project || observed.trafficPercent !== trafficPercent)
        throw new Error('Canary readback failed');
    }
  } catch {
    try {
      if ((await adapters.rollback(request, lease)) === true) await adapters.release(request, lease);
    } catch {
      /* Retain lock when state is uncertain. */
    }
    throw new Error('Release failed; reconcile target before retry');
  }
  // An unlock failure after verified deployment is not a reason to roll it back.
  try {
    await adapters.release(request, lease);
  } catch {
    throw new Error('Deployment verified; lock release failed, reconcile lock');
  }
  return result;
}
