// Advisory evaluation only: inputs are supplied observations, not live probes or approvals.
const ID = /^[a-z][a-z0-9-]{0,62}$/;
const validId = (value) => typeof value === 'string' && ID.test(value);
const timestamp = (value, now) => Number.isFinite(value) && value >= 0 && value <= now;

export function defaults({ profile, machines, stages } = {}) {
  return {
    version: 1,
    profile: typeof profile === 'string' ? profile : 'standard',
    stages: Array.isArray(stages) ? stages.filter(validId) : [],
    heartbeatMaxAgeMs: 300000,
    deliveryMaxAgeMs: 3600000,
    probeMaxAgeMs: 300000,
  };
}
export function validate(config) {
  const errors = [];
  if (!config || config.version !== 1) return ['operations.version must be 1'];
  if (
    !Array.isArray(config.stages) ||
    config.stages.some((s) => !validId(s)) ||
    new Set(config.stages).size !== config.stages.length
  )
    errors.push('operations.stages must contain unique valid IDs');
  for (const key of ['heartbeatMaxAgeMs', 'deliveryMaxAgeMs', 'probeMaxAgeMs'])
    if (!Number.isSafeInteger(config[key]) || config[key] <= 0)
      errors.push(`operations.${key} must be a positive duration`);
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
    checks: ['heartbeat', 'notification-delivery', 'probe', 'authorization-audit'],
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
  const add = (code, detail, advice) => findings.push({ code, detail, advice });
  for (const [key, age, label] of [
    ['heartbeat', config.heartbeatMaxAgeMs, 'heartbeat'],
    ['delivery', config.deliveryMaxAgeMs, 'notification delivery'],
    ['probe', config.probeMaxAgeMs, 'probe'],
  ]) {
    const observation = input?.[key];
    if (!observation || !timestamp(observation.at, ctx.now) || !['ok', 'failed'].includes(observation.status)) {
      add(
        `${key}-unknown`,
        `${label} evidence is missing, invalid or from the future`,
        'Inspect the evidence source and obtain a fresh observation.',
      );
    } else if (ctx.now - observation.at > age) {
      add(`${key}-stale`, `${label} evidence is stale`, 'Inspect the monitor and obtain a fresh observation.');
    } else if (observation.status === 'failed') {
      add(
        `${key}-failed`,
        `${label} reported failure`,
        key === 'delivery'
          ? 'Inspect the delivery pipeline and its receipt; separately authorize any live delivery probe.'
          : 'Inspect the reported service and its logs; verify the failure before changing anything.',
      );
    }
  }
  if (!Array.isArray(input?.actions))
    add(
      'authorization-unknown',
      'Authorization audit evidence is missing',
      'Collect action-bound authorization and audit receipts.',
    );
  else
    for (const action of input.actions) {
      if (
        !action ||
        !validId(action.id) ||
        !['read', 'write', 'dangerous'].includes(action.risk) ||
        typeof action.authorized !== 'boolean' ||
        typeof action.bindingMatches !== 'boolean' ||
        !timestamp(action.at, ctx.now) ||
        typeof action.auditId !== 'string' ||
        !action.auditId.trim()
      ) {
        add(
          'authorization-incomplete',
          'Action audit evidence is incomplete',
          'Review the action, risk, identity, exact binding, time and audit record.',
        );
        continue;
      }
      if (
        !action.authorized ||
        !action.bindingMatches ||
        (action.expiresAt !== undefined && (!Number.isFinite(action.expiresAt) || action.expiresAt < action.at))
      )
        add(
          'authorization-invalid',
          `Action ${action.id} (${action.risk}) lacks valid bound authorization`,
          'Investigate the audit trail under the project authorization policy.',
        );
    }
  return { ok: findings.length === 0, findings, advisory: true, stage: ctx.stage };
}
