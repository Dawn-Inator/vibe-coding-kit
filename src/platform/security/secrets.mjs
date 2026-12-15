const stages = new Set(['dev', 'stg', 'prod']);
export function validPath(stage, path) {
  if (!stages.has(stage) || typeof path !== 'string') return false;
  const parts = path.split('/');
  return (
    parts.length >= 2 &&
    parts[0] === stage &&
    parts.every((p) => p && p !== '.' && p !== '..' && /^[A-Za-z0-9_-]+$/.test(p))
  );
}
// Adapters are supplied by the host; neither configuration nor observations contain secret values.
export function defaults() {
  return { bindings: [], maxAgeMs: 86400000 };
}
export function validate(c) {
  const e = [];
  if (!Array.isArray(c?.bindings)) return ['bindings must be an array'];
  if (!Number.isFinite(c.maxAgeMs) || c.maxAgeMs <= 0) e.push('maxAgeMs must be positive');
  const seen = new Set();
  for (const b of c.bindings) {
    if (!b || !['name', 'stage', 'path', 'principal'].every((k) => typeof b[k] === 'string' && b[k])) {
      e.push('binding requires name, stage, path and principal');
      continue;
    }
    if (!validPath(b.stage, b.path)) e.push('invalid stage path');
    const key = `${b.stage}:${b.name}`;
    if (seen.has(key)) e.push(`duplicate binding: ${key}`);
    seen.add(key);
  }
  return e;
}
export function plan(c, ctx) {
  return {
    module: 'secrets',
    stage: ctx.stage,
    bindings: (c.bindings || [])
      .filter((b) => b.stage === ctx.stage)
      .map(({ name, stage, path, principal }) => ({ name, stage, path, principal })),
  };
}
export function evaluate(c, input, ctx) {
  const findings = [];
  const add = (code, name) => findings.push({ code, ...(name ? { name } : {}) });
  if (validate(c).length) add('invalid-config');
  const bindings = (Array.isArray(c?.bindings) ? c.bindings : []).filter((b) => b?.stage === ctx.stage);
  if (!bindings.length) add('unbound-stage');
  if (!Array.isArray(input?.records)) add('missing-evidence');
  for (const b of bindings) {
    const matches = (Array.isArray(input?.records) ? input.records : []).filter(
      (r) => r?.name === b.name && r.stage === b.stage,
    );
    if (matches.length !== 1) {
      add('missing-or-duplicate-record', b.name);
      continue;
    }
    const r = matches[0];
    if (r.path !== b.path || r.principal !== b.principal || r.status !== 'active') add('binding-mismatch', b.name);
    if (typeof r.sourceVersion !== 'string' || !r.sourceVersion || r.sourceVersion !== r.syncedVersion)
      add('version-mismatch', b.name);
    if (
      !Number.isFinite(ctx.now) ||
      !Number.isFinite(r.syncedAt) ||
      r.syncedAt > ctx.now ||
      ctx.now - r.syncedAt > c.maxAgeMs
    )
      add('sync-stale', b.name);
    if (!Array.isArray(r.permissions) || r.permissions.length !== 1 || r.permissions[0] !== 'read')
      add('permission-mismatch', b.name);
    if (r.expiresAt != null && (!Number.isFinite(r.expiresAt) || r.expiresAt <= ctx.now)) add('expired', b.name);
  }
  return { ok: findings.length === 0, findings };
}
// Host adapter must enforce identity and stage isolation. Values are returned only to the caller.
export function inject(binding, ctx, adapter) {
  if (
    !binding ||
    binding.stage !== ctx.stage ||
    !validPath(ctx.stage, binding.path) ||
    typeof adapter?.read !== 'function'
  )
    throw new Error('secret adapter or stage mismatch');
  return adapter.read({
    project: ctx.project,
    stage: ctx.stage,
    path: binding.path,
    principal: binding.principal,
  });
}
// Explicit callbacks are the trust boundary; no ambient Vault credentials are loaded.
// The source returns {value, version, expiresAt}; destination metadata returns
// {sourceVersion, expiresAt}. Callbacks must authenticate and enforce access controls.
export async function syncVersion(binding, ctx, adapter, options = {}) {
  if (
    !binding ||
    binding.stage !== ctx.stage ||
    !validPath(ctx.stage, binding.path) ||
    !binding.principal ||
    !Number.isFinite(ctx.now)
  )
    throw new Error('invalid sync binding');
  const request = { project: ctx.project, stage: ctx.stage, path: binding.path, principal: binding.principal };
  if (options.apply !== true) return { mode: 'plan', ...request };
  if (
    options.authorized !== true ||
    typeof adapter?.readSource !== 'function' ||
    typeof adapter?.writeDestination !== 'function' ||
    typeof adapter?.readDestinationMetadata !== 'function'
  )
    throw new Error('authorized sync adapter required');
  try {
    const source = await adapter.readSource(request);
    if (
      !source ||
      !Object.hasOwn(source, 'value') ||
      typeof source.version !== 'string' ||
      !source.version ||
      !Number.isFinite(source.expiresAt) ||
      source.expiresAt <= ctx.now
    )
      throw new Error('invalid source');
    await adapter.writeDestination({
      ...request,
      value: source.value,
      sourceVersion: source.version,
      expiresAt: source.expiresAt,
    });
    const observed = await adapter.readDestinationMetadata(request);
    if (
      !observed ||
      observed.sourceVersion !== source.version ||
      observed.expiresAt !== source.expiresAt ||
      observed.expiresAt <= ctx.now
    )
      throw new Error('readback mismatch');
    return { mode: 'applied', ...request, sourceVersion: source.version, expiresAt: source.expiresAt };
  } catch {
    throw new Error('secret sync failed');
  }
}
export function example(ctx) {
  const config = {
    bindings: [{ name: 'api-token', stage: ctx.stage, path: `${ctx.stage}/api-token`, principal: 'service' }],
    maxAgeMs: 86400000,
  };
  return {
    config,
    input: {
      records: [
        {
          ...config.bindings[0],
          status: 'active',
          sourceVersion: '1',
          syncedVersion: '1',
          syncedAt: ctx.now,
          permissions: ['read'],
          expiresAt: ctx.now + 86400000,
        },
      ],
    },
  };
}
