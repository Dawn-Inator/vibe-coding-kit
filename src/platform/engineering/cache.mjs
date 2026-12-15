export function defaults() {
  return { namespaces: [] };
}
export function validate(c) {
  if (!Array.isArray(c?.namespaces)) return ['namespaces must be an array'];
  const ids = new Set(),
    errors = [];
  for (const n of c.namespaces) {
    if (!n.id || ids.has(n.id) || !n.owner || !Number.isInteger(n.ttlMs) || n.ttlMs <= 0 || !n.invalidation)
      errors.push('invalid cache namespace');
    ids.add(n.id);
  }
  return errors;
}
export function plan(c) {
  return { namespaces: c.namespaces };
}
// Adapter must implement get, set and delete. Expiry is checked independently of backend TTL.
export function createCache(adapter, namespace, clock = Date.now) {
  if (validate({ namespaces: [namespace] }).length) throw new Error('invalid cache namespace');
  const key = (k) => `${namespace.id}:${k}`;
  return {
    async get(k) {
      const entry = await adapter.get(key(k));
      if (!entry || !Number.isFinite(entry.expiresAt) || entry.expiresAt <= clock()) return undefined;
      return entry.value;
    },
    async set(k, value) {
      await adapter.set(key(k), { value, expiresAt: clock() + namespace.ttlMs }, namespace.ttlMs);
    },
    async invalidate(k, actor) {
      if (actor !== namespace.owner) throw new Error('cache owner required');
      await adapter.delete(key(k));
    },
  };
}
export function evaluate(c, input) {
  const findings = [];
  if (validate(c).length || !c.namespaces.length) findings.push({ code: 'configuration-unbound' });
  for (const n of c.namespaces) {
    const o = input?.namespaces?.[n.id];
    if (
      !o ||
      o.owner !== n.owner ||
      o.ttlMs !== n.ttlMs ||
      o.invalidation !== n.invalidation ||
      o.invalidationVerified !== true
    )
      findings.push({ code: 'cache-policy-unverified', namespace: n.id });
  }
  return { ok: !findings.length, findings };
}
export function example() {
  return {
    config: { namespaces: [{ id: 'catalog', owner: 'catalog-service', ttlMs: 60000, invalidation: 'on-change' }] },
    input: {
      namespaces: {
        catalog: { owner: 'catalog-service', ttlMs: 60000, invalidation: 'on-change', invalidationVerified: true },
      },
    },
  };
}
