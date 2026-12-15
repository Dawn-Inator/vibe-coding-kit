// Pure load-test plan and measured evidence. Execution is delegated to project adapters.
export const defaults = () => ({ machines: [], phases: [], limits: {} });
export function validate(c) {
  const errors = [];
  if (
    !Array.isArray(c?.machines) ||
    c.machines.some((x) => typeof x !== 'string' || !x.trim()) ||
    new Set(c.machines).size !== c.machines.length
  )
    errors.push('machines must be unique nonempty IDs');
  if (
    !Array.isArray(c?.phases) ||
    c.phases.some(
      (p) =>
        !p ||
        typeof p.id !== 'string' ||
        !p.id.trim() ||
        !Number.isFinite(p.durationSeconds) ||
        p.durationSeconds <= 0 ||
        !Number.isInteger(p.concurrency) ||
        p.concurrency <= 0,
    ) ||
    new Set(c.phases.map((p) => p?.id)).size !== c.phases.length
  )
    errors.push('phases need unique IDs, positive duration and concurrency');
  if (!c?.limits || typeof c.limits !== 'object' || Array.isArray(c.limits))
    errors.push('limits must be an object');
  else
    for (const k of ['maxErrorRate', 'maxP95Ms'])
      if (
        c.limits[k] !== undefined &&
        (!Number.isFinite(c.limits[k]) || c.limits[k] < 0 || (k === 'maxErrorRate' && c.limits[k] > 1))
      )
        errors.push(`invalid ${k}`);
  return errors;
}
export function plan(c) {
  return {
    errors: validate(c),
    machines: c?.machines ?? [],
    phases: c?.phases ?? [],
    cleanupRequired: true,
    adapterRequired: true,
  };
}
export function evaluate(c, input) {
  const findings = validate(c).map((message) => ({ code: 'invalid-config', message }));
  if (
    !c?.machines?.length ||
    !c?.phases?.length ||
    !Number.isFinite(c?.limits?.maxErrorRate) ||
    !Number.isFinite(c?.limits?.maxP95Ms)
  )
    findings.push({ code: 'unbound-load-plan' });
  const machines = Array.isArray(input?.machines) ? input.machines : [];
  if (
    new Set(machines.map((m) => m.id)).size !== machines.length ||
    machines.some((m) => !c.machines.includes(m.id))
  )
    findings.push({ code: 'unexpected-machine-evidence' });
  for (const id of c?.machines ?? []) {
    const m = machines.find((x) => x.id === id);
    if (!m || m.isolated !== true || m.reclaimed !== true || typeof m.runId !== 'string' || !m.runId.trim())
      findings.push({ code: 'machine-evidence-missing', machine: id });
  }
  const phases = Array.isArray(input?.phases) ? input.phases : [];
  if (
    new Set(phases.map((p) => p.id)).size !== phases.length ||
    phases.some((p) => !c.phases.some((x) => x.id === p.id))
  )
    findings.push({ code: 'unexpected-phase-evidence' });
  for (const p of c?.phases ?? []) {
    const r = phases.find((x) => x.id === p.id);
    if (
      !r ||
      !Number.isInteger(r.requests) ||
      r.requests <= 0 ||
      !Number.isInteger(r.errors) ||
      r.errors < 0 ||
      r.errors > r.requests ||
      !Number.isFinite(r.p95Ms) ||
      r.p95Ms < 0 ||
      !Number.isFinite(r.durationSeconds) ||
      r.durationSeconds < p.durationSeconds ||
      r.concurrency !== p.concurrency
    )
      findings.push({ code: 'phase-evidence-missing', phase: p.id });
    else if (r.errors / r.requests > c.limits.maxErrorRate || r.p95Ms > c.limits.maxP95Ms)
      findings.push({ code: 'load-limit-exceeded', phase: p.id });
  }
  if (machines.length && new Set(machines.map((m) => m.runId)).size !== 1)
    findings.push({ code: 'run-id-mismatch' });
  return { ok: findings.length === 0, findings };
}
export function example() {
  return {
    config: {
      machines: ['load-1'],
      phases: [{ id: 'steady', durationSeconds: 60, concurrency: 10 }],
      limits: { maxErrorRate: 0.01, maxP95Ms: 500 },
    },
    input: {
      machines: [{ id: 'load-1', isolated: true, reclaimed: true, runId: 'demo' }],
      phases: [{ id: 'steady', requests: 1000, errors: 0, p95Ms: 100, durationSeconds: 60, concurrency: 10 }],
    },
  };
}
// No adapter is called without explicit dev-only apply authorization.
export async function runLoad(config, adapter, { apply = false, stage, runId } = {}) {
  const errors = validate(config);
  if (apply !== true || stage !== 'dev' || typeof runId !== 'string' || !runId.trim())
    throw new Error('explicit dev apply and runId required');
  if (
    errors.length ||
    !config.machines.length ||
    !config.phases.length ||
    !Number.isFinite(config.limits.maxErrorRate) ||
    !Number.isFinite(config.limits.maxP95Ms)
  )
    throw new Error('invalid or empty load plan');
  const handles = [];
  const machines = [];
  const phases = [];
  let failure;
  try {
    for (const id of config.machines) {
      const handle = await adapter.acquire(id, { stage, runId });
      handles.push({ id, handle });
    }
    for (const phase of config.phases) {
      const measurement = await adapter.runPhase(
        handles.map((x) => x.handle),
        phase,
        { stage, runId },
      );
      phases.push({ ...measurement, id: phase.id });
    }
  } catch (error) {
    failure = error;
  }
  const cleanupErrors = [];
  for (const item of handles.reverse()) {
    try {
      const evidence = await adapter.release(item.handle, { stage, runId });
      machines.push({
        id: item.id,
        runId,
        isolated: evidence?.isolated === true,
        reclaimed: evidence?.reclaimed === true,
      });
    } catch (error) {
      cleanupErrors.push(error);
      machines.push({ id: item.id, runId, isolated: false, reclaimed: false });
    }
  }
  if (failure || cleanupErrors.length)
    throw new AggregateError(
      [...(failure ? [failure] : []), ...cleanupErrors],
      'load execution or cleanup failed',
    );
  const input = { machines, phases };
  return { input, assessment: evaluate(config, input) };
}
