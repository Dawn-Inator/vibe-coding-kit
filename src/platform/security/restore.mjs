import { randomUUID } from 'node:crypto';
const nonempty = (x) => typeof x === 'string' && x.trim().length > 0;
export function defaults() {
  return { targets: [], maxAgeHours: 720 };
}
export function validate(c) {
  const e = [];
  if (!c || !Array.isArray(c.targets)) return ['targets 必须为数组'];
  if (!Number.isFinite(c.maxAgeHours) || c.maxAgeHours <= 0) e.push('maxAgeHours 必须为正数');
  for (const t of c.targets)
    if (!nonempty(t.id) || !nonempty(t.sourceId) || !['rds', 'tair'].includes(t.kind) || !nonempty(t.isolation))
      e.push('目标须提供 id、sourceId、rds/tair kind 和 isolation');
  if (new Set(c.targets.map((t) => t.id)).size !== c.targets.length) e.push('目标 id 重复');
  return e;
}
export function plan(c) {
  return {
    targets: (c.targets || []).map(({ id, kind, isolation }) => ({
      id,
      kind,
      isolation,
      steps: ['create-isolated', 'restore', 'verify', 'cleanup'],
    })),
    mutates: false,
  };
}
export function evaluate(c, input, ctx) {
  const findings = [];
  if (validate(c).length || !c.targets?.length) findings.push({ code: 'targets-unbound' });
  for (const t of c.targets || []) {
    const matches = Array.isArray(input?.receipts) ? input.receipts.filter((x) => x?.target === t.id) : [];
    const r = matches[0];
    if (
      matches.length !== 1 ||
      r.sourceId !== t.sourceId ||
      r.kind !== t.kind ||
      r.isolation !== t.isolation ||
      !nonempty(r.drillId) ||
      !nonempty(r.restoreId) ||
      !nonempty(r.cleanupId) ||
      !Number.isFinite(r.completedAt) ||
      r.completedAt > ctx.now ||
      ctx.now - r.completedAt > c.maxAgeHours * 3600000 ||
      !Array.isArray(r.checks) ||
      !r.checks.length ||
      r.checks.some((x) => !nonempty(x.name) || x.ok !== true)
    )
      findings.push({ code: 'restore-evidence-invalid', target: t.id });
  }
  return { ok: findings.length === 0, findings };
}
// Mutating operations require per-run explicit authorization and a unique ownership token.
export async function runDrill(target, adapter, authorization, now = Date.now) {
  const validId = (x) => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(x);
  if (
    !target ||
    !validId(target.id) ||
    !validId(target.sourceId) ||
    !['rds', 'tair'].includes(target.kind) ||
    !nonempty(target.isolation)
  )
    throw new Error('invalid target');
  if (
    authorization?.authorized !== true ||
    !validId(authorization.drillId) ||
    authorization.target !== target.id ||
    authorization.sourceId !== target.sourceId ||
    authorization.kind !== target.kind ||
    authorization.isolation !== target.isolation
  )
    throw new Error('explicit drill authorization required');
  for (const m of ['createIsolated', 'restore', 'verify', 'cleanup', 'confirmAbsent'])
    if (typeof adapter?.[m] !== 'function') throw new Error('adapter incomplete');
  const token = randomUUID();
  let resource, result, failure;
  let owned = false;
  try {
    resource = await adapter.createIsolated(target, token);
    owned = Boolean(
      resource &&
      validId(resource.id) &&
      resource.id !== target.sourceId &&
      resource.id !== target.id &&
      resource.ownerToken === token &&
      resource.isolation === target.isolation &&
      resource.isProduction === false &&
      resource.createdForDrill === true,
    );
    if (!owned) throw new Error('isolation or ownership not proven');
    const restored = await adapter.restore(resource, target, token);
    if (!nonempty(restored?.id)) throw new Error('restore receipt missing');
    const checks = await adapter.verify(resource, target, token);
    if (!Array.isArray(checks) || !checks.length || checks.some((x) => !nonempty(x.name) || x.ok !== true))
      throw new Error('verification failed');
    result = {
      target: target.id,
      sourceId: target.sourceId,
      kind: target.kind,
      isolation: target.isolation,
      drillId: authorization.drillId,
      restoreId: restored.id,
      checks,
    };
  } catch {
    failure = 'drill failed';
  } finally {
    if (owned) {
      try {
        const cleaned = await adapter.cleanup(resource, target, token);
        if (!nonempty(cleaned?.id) || cleaned.deleted !== true) throw new Error();
        const observed = await adapter.confirmAbsent(resource, target, token);
        if (observed?.absent !== true || observed.id !== resource.id) throw new Error();
        if (result) result.cleanupId = cleaned.id;
      } catch {
        failure = 'cleanup unconfirmed; manual reconciliation required';
      }
    } else if (resource) failure = 'ownership unconfirmed; manual reconciliation required';
  }
  if (failure) throw new Error(failure);
  result.completedAt = now();
  return result;
}
export function example(ctx) {
  const config = {
    targets: [{ id: 'database', sourceId: 'source', kind: 'rds', isolation: 'sandbox' }],
    maxAgeHours: 24,
  };
  return {
    config,
    input: {
      receipts: [
        {
          target: 'database',
          sourceId: 'source',
          kind: 'rds',
          isolation: 'sandbox',
          drillId: 'demo',
          restoreId: 'demo-restore',
          cleanupId: 'demo-cleanup',
          checks: [{ name: 'read', ok: true }],
          completedAt: ctx.now,
        },
      ],
    },
  };
}
