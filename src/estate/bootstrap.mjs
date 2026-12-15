import { canonical, digest } from './digest.mjs';
import { validateEstate } from './model.mjs';
import { networkPlan } from './network.mjs';
import { runtimePlan } from './runtime.mjs';
import { resiliencePlan } from './resilience.mjs';

const phases = ['network', 'data', 'hosts', 'runtime', 'monitoring'];
const clone = (value) => JSON.parse(JSON.stringify(value));
const id = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value);
function concrete(value) {
  if (typeof value === 'string')
    return !!value.trim() && !/(<[^>]+>|\$\{|REPLACE_|placeholder|\.invalid(?:\b|$))/i.test(value);
  if (Array.isArray(value)) return value.every(concrete);
  if (value && typeof value === 'object')
    return Object.entries(value).every(
      ([k, v]) => !/(password|secret|credential|token|private.?key)/i.test(k) && concrete(v),
    );
  return value !== undefined && (typeof value !== 'number' || Number.isFinite(value));
}
function checkPlan(plan) {
  if (
    !plan ||
    plan.version !== 1 ||
    !id(plan.project) ||
    !['dev', 'stg', 'prod'].includes(plan.stage) ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(plan.revision || '') ||
    !/^[a-f0-9]{64}$/.test(plan.modelDigest || '') ||
    typeof plan.domain !== 'string' ||
    /(?:^|\.)invalid$/i.test(plan.domain) ||
    !Number.isFinite(plan.estimatedCost) ||
    plan.estimatedCost < 0 ||
    !Number.isFinite(plan.costCeiling) ||
    plan.costCeiling < plan.estimatedCost ||
    !Array.isArray(plan.operations) ||
    !plan.operations.length ||
    !concrete(plan)
  )
    throw new Error('Plan is incomplete or contains placeholders');
  if (
    !['network', 'data', 'hosts', 'runtime'].every((phase) =>
      plan.operations.some((op) => op.phase === phase),
    )
  )
    throw new Error('Required phase missing');
  const ids = new Set();
  let previous = -1;
  for (const op of plan.operations) {
    const index = phases.indexOf(op.phase);
    if (
      index < previous ||
      index < 0 ||
      !id(op.id) ||
      ids.has(op.id) ||
      !id(op.target) ||
      !id(op.zoneId) ||
      !op.desired ||
      typeof op.desired !== 'object' ||
      Array.isArray(op.desired) ||
      !Object.keys(op.desired).length ||
      !/^[a-f0-9]{64}$/.test(op.expectedStateDigest || '') ||
      !['create', 'update'].includes(op.action) ||
      /(?:traffic|"switch"|delete|destroy|credential)/i.test(JSON.stringify(op.desired))
    )
      throw new Error('Invalid provider operation');
    ids.add(op.id);
    previous = index;
  }
}
/** Resolve a model to an immutable, reviewable preview; resolver must be read-only. */
export async function planBootstrap(model, stage, options, adapter) {
  const errors = validateEstate(model);
  if (errors.length) throw new Error(`Invalid estate: ${errors.join('; ')}`);
  const selected = model.stages.find((s) => s.id === stage);
  if (!selected || typeof adapter?.resolve !== 'function') throw new Error('Stage or resolver missing');
  // Never allow the example domain to become an approvable plan, even if the adapter rewrites it.
  if (/(?:^|\.)invalid$/i.test(selected.domain)) throw new Error('Demonstration domain cannot be applied');
  const input = {
    project: model.project,
    stage,
    revision: options?.revision,
    network: networkPlan(model).stages.find((s) => s.stage === stage),
    runtime: runtimePlan(model).stages.find((s) => s.stage === stage),
    resilience: resiliencePlan(model).stages.find((s) => s.stage === stage),
  };
  const resolved = await adapter.resolve(clone(input));
  const plan = clone({
    version: 1,
    project: model.project,
    stage,
    domain: selected.domain,
    modelDigest: digest(model),
    revision: options?.revision,
    costCeiling: options?.costCeiling,
    estimatedCost: resolved?.estimatedCost,
    operations: resolved?.operations,
  });
  checkPlan(plan);
  if (!model.monitoring && plan.operations.some((op) => op.phase === 'monitoring'))
    throw new Error('Monitoring is disabled');
  if (model.monitoring && !plan.operations.some((op) => op.phase === 'monitoring'))
    throw new Error('Monitoring operation missing');
  return { plan, digest: digest(plan), mode: 'preview' };
}
/** Explicit apply requires a digest approval and an exclusive adapter lock. */
export async function applyBootstrap(preview, approval, adapter) {
  const plan = clone(preview?.plan);
  checkPlan(plan);
  const hash = digest(plan);
  if (
    preview.digest !== hash ||
    approval?.digest !== hash ||
    approval?.revision !== plan.revision ||
    approval?.costCeiling !== plan.costCeiling ||
    approval?.approved !== true
  )
    throw new Error('Approval does not match plan');
  for (const name of ['authorize', 'lock', 'unlock', 'read', 'apply'])
    if (typeof adapter?.[name] !== 'function') throw new Error(`Missing adapter: ${name}`);
  const scope = { project: plan.project, stage: plan.stage, revision: plan.revision };
  if ((await adapter.authorize({ digest: hash, plan: clone(plan), ...scope })) !== true)
    throw new Error('Adapter authorization denied');
  const lock = await adapter.lock({ ...scope, digest: hash });
  if (!lock) throw new Error('Lock unavailable');
  const results = [];
  try {
    // Read every target under the lock before any mutation. State digest is part of approval.
    for (const op of plan.operations) {
      if (!/^[a-f0-9]{64}$/.test(op.expectedStateDigest || '')) throw new Error('Expected state missing');
      const state = await adapter.read(clone(op), { ...scope });
      if (digest(state) !== op.expectedStateDigest) throw new Error('Preflight state drift');
    }
    for (const op of plan.operations) {
      const current = await adapter.read(clone(op), { ...scope });
      if (digest(current) !== op.expectedStateDigest) return { ok: false, status: 'drift', results };
      if (digest(current) === digest(op.desired)) {
        results.push({ id: op.id, status: 'skipped' });
        continue;
      }
      try {
        const outcome = await adapter.apply(clone(op), { ...scope, digest: hash, lock });
        if (outcome?.status !== 'applied') return { ok: false, status: 'uncertain', results };
        const after = await adapter.read(clone(op), { ...scope });
        if (digest(after) !== digest(op.desired)) return { ok: false, status: 'readback-mismatch', results };
        results.push({ id: op.id, status: 'applied' });
      } catch {
        return { ok: false, status: 'uncertain', results };
      }
    }
    return { ok: true, status: 'complete', results };
  } finally {
    await adapter.unlock(lock);
  }
}
export { digest as bootstrapStateDigest };
