export function defaults() {
  return { actions: [], maxAgeMs: 900000 };
}
export function validate(c) {
  if (!Array.isArray(c?.actions)) return ['actions must be an array'];
  const errors = [];
  if (!Number.isFinite(c.maxAgeMs) || c.maxAgeMs <= 0) errors.push('maxAgeMs must be positive');
  const seen = new Set();
  for (const a of c.actions) {
    if (!a || typeof a.action !== 'string' || !a.action || !['green', 'purple'].includes(a.level)) {
      errors.push('action requires name and level');
      continue;
    }
    if (seen.has(a.action)) errors.push(`duplicate action: ${a.action}`);
    seen.add(a.action);
  }
  return errors;
}
export function plan(c, ctx) {
  return { module: 'approvals', stage: ctx.stage, actions: c.actions || [], maxAgeMs: c.maxAgeMs };
}
export function evaluate(c, input, ctx) {
  const findings = [];
  const add = (code) => findings.push({ code });
  if (validate(c).length) add('invalid-config');
  if (!c.actions?.length) add('unbound-actions');
  const action = Array.isArray(c?.actions) ? c.actions.find((a) => a?.action === input?.action) : undefined;
  if (!action) add('unknown-action');
  const r = input?.receipt;
  if (!r || !action) add('missing-receipt');
  else {
    if (
      !r.id ||
      r.project !== ctx.project ||
      r.stage !== ctx.stage ||
      r.action !== input.action ||
      r.target !== input.target ||
      !input.target
    )
      add('binding-mismatch');
    if (r.level !== action.level || !r.approver || (action.level === 'purple' && r.verified !== true))
      add('authorization-mismatch');
    if (
      !Number.isFinite(ctx.now) ||
      !Number.isFinite(r.issuedAt) ||
      !Number.isFinite(r.expiresAt) ||
      r.issuedAt > ctx.now ||
      r.expiresAt <= ctx.now ||
      r.expiresAt <= r.issuedAt ||
      r.expiresAt - r.issuedAt > c.maxAgeMs
    )
      add('receipt-expired');
    if (r.revoked !== false || r.consumed !== false) add('receipt-unavailable');
  }
  return { ok: findings.length === 0, findings };
}
function actionLevel(c, action) {
  return c.actions.find((a) => a.action === action).level;
}
// consume must atomically verify binding, revocation, expiry and single use, then append audit.
// It must fail closed; evaluation alone is never authorization to execute.
export async function authorize(c, input, ctx, adapter) {
  const result = evaluate(c, input, ctx);
  if (!result.ok) throw new Error('approval evidence invalid');
  if (typeof adapter?.consume !== 'function') throw new Error('atomic approval adapter required');
  const receipt = await adapter.consume({
    id: input.receipt.id,
    project: ctx.project,
    stage: ctx.stage,
    action: input.action,
    target: input.target,
    level: actionLevel(c, input.action),
    maxAgeMs: c.maxAgeMs,
    now: ctx.now,
  });
  if (!receipt || receipt.consumed !== true || !receipt.auditId) throw new Error('atomic consumption failed');
  return { auditId: receipt.auditId };
}
export function example(ctx) {
  return {
    config: { actions: [{ action: 'restart', level: 'green' }], maxAgeMs: 900000 },
    input: {
      action: 'restart',
      target: 'service-a',
      receipt: {
        id: 'demo',
        project: ctx.project,
        stage: ctx.stage,
        action: 'restart',
        target: 'service-a',
        level: 'green',
        approver: 'operator',
        issuedAt: ctx.now - 1,
        expiresAt: ctx.now + 1000,
        revoked: false,
        consumed: false,
      },
    },
  };
}
