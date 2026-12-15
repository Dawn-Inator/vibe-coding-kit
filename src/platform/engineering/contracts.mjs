// OpenAPI operation and schema checks; all data comes from the caller.
export const defaults = () => ({ requiredOperations: [], generatedTypes: false });
export function validate(c) {
  return !Array.isArray(c?.requiredOperations) || typeof c?.generatedTypes !== 'boolean'
    ? ['requiredOperations 必须为数组且 generatedTypes 必须为布尔值']
    : [];
}
export const plan = (c) => ({
  action: 'compare-openapi',
  requiredOperations: c.requiredOperations,
  generatedTypes: c.generatedTypes,
});
const operations = (spec) =>
  Object.fromEntries(
    Object.entries(spec?.paths || {}).flatMap(([p, methods]) =>
      Object.entries(methods || {})
        .filter(([m]) => ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'].includes(m))
        .map(([m, op]) => [`${m.toUpperCase()} ${p}`, op]),
    ),
  );
export function compareOpenApi(before, after) {
  const a = operations(before),
    b = operations(after),
    findings = [];
  for (const key of Object.keys(a)) {
    if (!b[key]) {
      findings.push({ code: 'operation-removed', operation: key });
      continue;
    }
    const prior = a[key].parameters || [],
      next = b[key].parameters || [];
    for (const p of next.filter((p) => p.required))
      if (!prior.some((q) => q.name === p.name && q.in === p.in && q.required))
        findings.push({ code: 'required-parameter-added', operation: key, parameter: p.name });
    for (const p of prior.filter((p) => p.required)) {
      const q = next.find((q) => q.name === p.name && q.in === p.in);
      if (q && JSON.stringify(p.schema || null) !== JSON.stringify(q.schema || null))
        findings.push({ code: 'parameter-type-changed', operation: key, parameter: p.name });
    }
    for (const status of Object.keys(a[key].responses || {}))
      if (!b[key].responses?.[status]) findings.push({ code: 'response-removed', operation: key, status });
  }
  for (const name of Object.keys(before?.components?.schemas || {})) {
    const old = before.components.schemas[name],
      current = after?.components?.schemas?.[name];
    if (!current) {
      findings.push({ code: 'schema-removed', schema: name });
      continue;
    }
    for (const prop of Object.keys(old.properties || {}))
      if (!current.properties?.[prop]) findings.push({ code: 'property-removed', schema: name, property: prop });
    for (const prop of Object.keys(old.properties || {}))
      if (
        current.properties?.[prop] &&
        JSON.stringify(old.properties[prop]) !== JSON.stringify(current.properties[prop])
      )
        findings.push({ code: 'property-type-changed', schema: name, property: prop });
    for (const prop of current.required || [])
      if (!(old.required || []).includes(prop))
        findings.push({ code: 'required-property-added', schema: name, property: prop });
  }
  return findings;
}
// Explicitly limited to object properties and primitive types; rejects unsupported schema shapes.
export function generateTypes(spec) {
  const schemas = spec?.components?.schemas;
  if (!schemas || typeof schemas !== 'object') throw new Error('missing schemas');
  const lines = [];
  for (const [name, schema] of Object.entries(schemas)) {
    if (!/^[A-Za-z_$][\w$]*$/.test(name) || schema.type !== 'object' || !schema.properties)
      throw new Error(`unsupported schema: ${name}`);
    lines.push(`export interface ${name} {`);
    for (const [key, p] of Object.entries(schema.properties)) {
      const t = { string: 'string', integer: 'number', number: 'number', boolean: 'boolean' }[p.type];
      if (!t) throw new Error(`unsupported property: ${name}.${key}`);
      lines.push(`  ${JSON.stringify(key)}${(schema.required || []).includes(key) ? '' : '?'}: ${t};`);
    }
    lines.push('}');
  }
  return lines.join('\n') + '\n';
}
export function evaluate(c, input) {
  const findings = [];
  if (!input?.before?.openapi || !input?.after?.openapi || !input.before.paths || !input.after.paths)
    return { ok: false, findings: [{ code: 'missing-openapi' }] };
  if (!Object.keys(operations(input.after)).length && !Object.keys(input.after.components?.schemas || {}).length)
    return { ok: false, findings: [{ code: 'empty-contract' }] };
  findings.push(...compareOpenApi(input.before, input.after));
  const ops = operations(input.after);
  for (const op of c.requiredOperations || [])
    if (!ops[op]) findings.push({ code: 'required-operation-missing', operation: op });
  if (c.generatedTypes) {
    try {
      if (generateTypes(input.after) !== input.generatedTypes) findings.push({ code: 'generated-types-stale' });
    } catch {
      findings.push({ code: 'unsupported-type-generation' });
    }
  }
  return { ok: findings.length === 0, findings };
}
export const example = () => ({
  config: defaults(),
  input: {
    before: { openapi: '3.0.0', paths: { '/health': { get: { responses: { 200: {} } } } } },
    after: { openapi: '3.0.0', paths: { '/health': { get: { responses: { 200: {} } } } } },
  },
});
