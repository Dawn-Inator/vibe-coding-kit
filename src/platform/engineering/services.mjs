// Service routing and lifecycle policy. No network activity is performed here.
export function defaults() {
  return { services: [], routes: [] };
}
export function validate(c) {
  const e = [];
  if (!Array.isArray(c?.services) || !Array.isArray(c?.routes)) return ['services and routes must be arrays'];
  const ids = new Set();
  for (const s of c.services) {
    if (!s.id || ids.has(s.id) || !Array.isArray(s.callers)) e.push('invalid or duplicate service');
    ids.add(s.id);
  }
  for (const r of c.routes) if (!r.prefix?.startsWith('/') || !ids.has(r.service)) e.push('invalid route');
  if (new Set(c.routes.map((r) => r.prefix)).size !== c.routes.length) e.push('duplicate route');
  return e;
}
// Low-level router: caller must already be authenticated. Use authenticatedRoute at trust boundaries.
export function route(config, path, caller) {
  const r = [...config.routes]
    .sort((a, b) => b.prefix.length - a.prefix.length)
    .find((x) => path === x.prefix || path.startsWith(x.prefix.endsWith('/') ? x.prefix : x.prefix + '/'));
  const s = r && config.services.find((x) => x.id === r.service);
  return s && s.callers.includes(caller) ? { service: s.id } : null;
}
// Verification adapter must validate signature and return trusted claims; raw claims are never accepted.
export async function authenticatedRoute(
  config,
  path,
  credential,
  { verifyIdentity, issuer, audience, stage, now = Date.now() } = {},
) {
  if (typeof verifyIdentity !== 'function' || !issuer || !audience || !stage) return null;
  let claims;
  try {
    claims = await verifyIdentity(credential);
  } catch {
    return null;
  }
  const audiences = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
  if (
    !claims ||
    claims.iss !== issuer ||
    !audiences.includes(audience) ||
    claims.stage !== stage ||
    typeof claims.sub !== 'string' ||
    !claims.sub ||
    !Number.isFinite(claims.exp) ||
    claims.exp * 1000 <= now ||
    (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf * 1000 > now))
  )
    return null;
  return route(config, path, claims.sub);
}
export function lifecycle(state, event) {
  const transitions = {
    starting: { ready: 'ready', stop: 'draining' },
    ready: { unready: 'starting', stop: 'draining' },
    draining: { drained: 'stopped' },
  };
  return transitions[state]?.[event] ?? state;
}
export function plan(c) {
  return { services: c.services.map((s) => s.id), routes: c.routes };
}
export function evaluate(c, input) {
  const findings = [];
  if (validate(c).length || !c.services.length || !c.routes.length)
    findings.push({ code: 'configuration-unbound' });
  for (const s of c.services) {
    const o = input?.services?.[s.id];
    if (!o || o.live !== true || o.ready !== true || o.state !== 'ready')
      findings.push({ code: 'service-not-ready', service: s.id });
  }
  for (const r of c.routes) {
    const o = input?.routes?.find((x) => x.prefix === r.prefix);
    if (!o || o.service !== r.service || o.identityEnforced !== true)
      findings.push({ code: 'route-unverified', prefix: r.prefix });
  }
  return { ok: findings.length === 0, findings };
}
export function example() {
  const config = { services: [{ id: 'api', callers: ['gateway'] }], routes: [{ prefix: '/api', service: 'api' }] };
  return {
    config,
    input: {
      services: { api: { live: true, ready: true, state: 'ready' } },
      routes: [{ prefix: '/api', service: 'api', identityEnforced: true }],
    },
  };
}
