// Pure reconciliation: collection is an explicit, separately invoked operation.
export function defaults() {
  return { resources: [], allowances: {}, fieldMode: 'strict' };
}
export function validate(c) {
  const e = [];
  if (!Array.isArray(c?.resources)) return ['resources must be an array'];
  if (c.fieldMode !== undefined && !['strict', 'managed'].includes(c.fieldMode))
    e.push('fieldMode must be strict or managed');
  const keys = new Set();
  for (const r of c.resources) {
    if (
      !r ||
      typeof r.type !== 'string' ||
      !r.type ||
      typeof r.id !== 'string' ||
      !r.id ||
      !r.attributes ||
      typeof r.attributes !== 'object' ||
      Array.isArray(r.attributes)
    )
      e.push('resource requires type, id and attributes');
    else {
      if (!Object.keys(r.attributes).length) e.push('resource attributes cannot be empty');
      const k = JSON.stringify([r.type, r.id]);
      if (keys.has(k)) e.push('duplicate resource');
      keys.add(k);
    }
  }
  if (
    !c.allowances ||
    typeof c.allowances !== 'object' ||
    Array.isArray(c.allowances) ||
    Object.values(c.allowances).some((v) => !Array.isArray(v) || v.some((x) => typeof x !== 'string'))
  )
    e.push('allowances must map stages to attribute paths');
  return e;
}
export function plan(c, ctx) {
  return {
    stage: ctx.stage,
    resources: c.resources || [],
    readOnly: true,
    coverage: c.fieldMode === 'managed' ? 'managed-fields' : 'all-fields',
    collection: 'inject an inventory adapter; provide complete normalized observations',
  };
}
function flatten(value, prefix = '', out = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of Object.keys(value).sort()) flatten(value[key], prefix ? `${prefix}.${key}` : key, out);
  } else out[prefix] = JSON.stringify(value);
  return out;
}
export function evaluate(c, input, ctx) {
  const findings = [];
  if (validate(c).length) return { ok: false, findings: [{ code: 'invalid-config' }] };
  if (!Array.isArray(c?.resources) || !c.resources.length) findings.push({ code: 'unconfigured' });
  if (!input || input.complete !== true || !Array.isArray(input.resources))
    return { ok: false, findings: [...findings, { code: 'missing-inventory' }] };
  const seen = new Map();
  for (const r of input.resources) {
    if (
      !r ||
      typeof r.type !== 'string' ||
      typeof r.id !== 'string' ||
      !r.attributes ||
      typeof r.attributes !== 'object' ||
      Array.isArray(r.attributes)
    ) {
      findings.push({ code: 'invalid-resource' });
      continue;
    }
    const key = JSON.stringify([r.type, r.id]);
    if (seen.has(key)) findings.push({ code: 'duplicate-observation', type: r.type, id: r.id });
    else seen.set(key, r);
  }
  for (const expected of Array.isArray(c?.resources) ? c.resources : []) {
    const actual = seen.get(JSON.stringify([expected.type, expected.id]));
    if (!actual) {
      findings.push({ code: 'resource-missing', type: expected.type, id: expected.id });
      continue;
    }
    const want = flatten(expected.attributes),
      got = flatten(actual.attributes),
      allowed = c.allowances?.[ctx.stage] || [];
    const paths =
      c.fieldMode === 'managed' ? Object.keys(want) : [...new Set([...Object.keys(want), ...Object.keys(got)])];
    for (const path of paths)
      if (!allowed.includes(path) && want[path] !== got[path])
        findings.push({ code: 'attribute-drift', type: expected.type, id: expected.id, path });
  }
  const expectedKeys = new Set(c.resources.map((r) => JSON.stringify([r.type, r.id])));
  for (const [key, resource] of seen)
    if (!expectedKeys.has(key))
      findings.push({ code: 'unexpected-resource', type: resource.type, id: resource.id });
  return {
    ok: findings.length === 0,
    findings,
    coverage: c.fieldMode === 'managed' ? 'managed-fields' : 'all-fields',
  };
}
// The caller supplies an adapter that returns a complete normalized inventory.
export function collect(config, ctx, adapter) {
  if (typeof adapter !== 'function') throw new Error('inventory adapter required');
  const result = adapter({ resources: config.resources, stage: ctx.stage });
  if (!result || result.complete !== true || !Array.isArray(result.resources))
    throw new Error('incomplete inventory');
  return result;
}
export function example(ctx) {
  return {
    config: { resources: [{ type: 'ecs', id: 'example', attributes: { status: 'Running' } }], allowances: {} },
    input: { complete: true, resources: [{ type: 'ecs', id: 'example', attributes: { status: 'Running' } }] },
  };
}
