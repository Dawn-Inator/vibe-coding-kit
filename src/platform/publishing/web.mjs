// Explicit adapters are supplied by the consumer; this module performs no I/O by default.
const checks = ['origin', 'cdn', 'caddy', 'tls', 'route'];
export function defaults(ctx) {
  return { target: '', maxAgeMs: 300000 };
}
export function validate(c) {
  const errors = [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['config must be an object'];
  if (typeof c.target !== 'string') errors.push('target must be a string');
  if (!Number.isSafeInteger(c.maxAgeMs) || c.maxAgeMs < 1) errors.push('invalid maxAgeMs');

  return errors;
}
export function plan(c, ctx) {
  return {
    module: 'web',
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
  if (!/^[a-f0-9]{64}$/.test(options.artifactSha256 || '')) throw new Error('Artifact digest required');
  const clock = options.clock ?? Date.now;
  if (typeof clock !== 'function') throw new Error('Invalid clock');
  const lease = await adapters.acquire(request);
  if (!lease) throw new Error('Lock unavailable');
  let result;
  try {
    for (const phase of ['origin', 'cdn', 'caddy']) {
      const step = Object.freeze({ ...request, phase, artifactSha256: options.artifactSha256 });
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
      if (
        !observed ||
        observed.project !== request.project ||
        observed.stage !== request.stage ||
        observed.target !== request.target ||
        observed.revision !== request.revision ||
        observed.phase !== phase ||
        observed.artifactSha256 !== step.artifactSha256 ||
        observed.status !== 'ok' ||
        !Number.isFinite(observed.observedAt) ||
        observed.observedAt > now ||
        now - observed.observedAt > c.maxAgeMs
      )
        throw new Error('Phase readback failed');
      if (phase === 'caddy') {
        result = evaluate(c, observed, { ...ctx, now });
        if (!result.ok) throw new Error('Final readback failed');
      }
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
