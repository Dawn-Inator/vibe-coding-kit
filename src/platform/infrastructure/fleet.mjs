export function defaults() {
  return { machines: [] };
}
export function validate(c) {
  if (!Array.isArray(c?.machines)) return ['machines must be an array'];
  const seen = new Set(),
    errors = [];
  for (const m of c.machines) {
    if (
      !m ||
      typeof m.id !== 'string' ||
      !m.id ||
      typeof m.generation !== 'string' ||
      !m.generation ||
      !Array.isArray(m.statuses) ||
      !m.statuses.length ||
      m.statuses.some((s) => typeof s !== 'string' || !s)
    )
      errors.push('machine requires id, generation and statuses');
    else if (seen.has(m.id)) errors.push('duplicate machine');
    else seen.add(m.id);
  }
  return errors;
}
export function plan(c, ctx) {
  return {
    stage: ctx.stage,
    machines: c.machines || [],
    readOnly: true,
    action: 'inspect only; never start or wake machines',
  };
}
export function evaluate(c, input) {
  const findings = [];
  if (validate(c).length) return { ok: false, findings: [{ code: 'invalid-config' }] };
  if (!Array.isArray(c?.machines) || !c.machines.length) findings.push({ code: 'unconfigured' });
  if (!input || input.complete !== true || !Array.isArray(input.machines))
    return { ok: false, findings: [...findings, { code: 'missing-inventory' }] };
  const seen = new Map();
  for (const m of input.machines) {
    if (!m || typeof m.id !== 'string' || typeof m.generation !== 'string' || typeof m.status !== 'string') {
      findings.push({ code: 'invalid-machine' });
      continue;
    }
    if (seen.has(m.id)) findings.push({ code: 'duplicate-observation', id: m.id });
    else seen.set(m.id, m);
  }
  for (const m of Array.isArray(c?.machines) ? c.machines : []) {
    const actual = seen.get(m.id);
    if (!actual) findings.push({ code: 'machine-missing', id: m.id });
    else {
      if (actual.generation !== m.generation) findings.push({ code: 'generation-mismatch', id: m.id });
      if (!m.statuses.includes(actual.status)) findings.push({ code: 'status-mismatch', id: m.id });
    }
  }
  return { ok: findings.length === 0, findings };
}
export function collect(config, ctx, adapter) {
  if (typeof adapter !== 'function') throw new Error('inventory adapter required');
  const result = adapter({ machines: config.machines, stage: ctx.stage });
  if (!result || result.complete !== true || !Array.isArray(result.machines))
    throw new Error('incomplete inventory');
  return result;
}
export function example() {
  return {
    config: { machines: [{ id: 'example', generation: 'v1', statuses: ['Running'] }] },
    input: { complete: true, machines: [{ id: 'example', generation: 'v1', status: 'Running' }] },
  };
}
