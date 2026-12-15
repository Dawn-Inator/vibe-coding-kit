import fs from 'node:fs';
import path from 'node:path';

const ID = /^[a-z][a-z0-9-]{0,62}$/;
const ENVIRONMENTS = new Set(['local', 'dev', 'stg', 'prod', 'shared', 'external']);
const ROLES = new Set([
  'client',
  'dns',
  'cdn',
  'load-balancer',
  'proxy',
  'gateway',
  'service',
  'worker',
  'database',
  'cache',
  'queue',
  'object-store',
  'runner',
  'builder',
  'controller',
  'identity',
  'source',
  'artifact-store',
  'release',
  'external-api',
  'observability',
  'budget',
]);
const TRUST = new Set(['public', 'edge', 'application', 'data', 'execution', 'management', 'external']);
const PRIVATE_DATA = new Set(['database', 'cache', 'queue']);
const text = (s) => typeof s === 'string' && s.trim().length > 0 && !/[\r\n\t]/.test(s);
const safeId = (s) => typeof s === 'string' && ID.test(s);

// Refuse symbolic link traversal as well as absolute and escaping paths.
function readProjectJson(root, relative) {
  if (
    typeof relative !== 'string' ||
    !relative ||
    path.isAbsolute(relative) ||
    relative.split(/[\\/]/).some((p) => p === '..' || p === '')
  )
    throw new Error('Expected a non-escaping project-relative path');
  const base = path.resolve(root);
  let current = base;
  for (const part of relative.split(/[\\/]/)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`Symlink not allowed: ${relative}`);
  }
  return JSON.parse(fs.readFileSync(current, 'utf8'));
}

export function validate(model) {
  const errors = [];
  const err = (where, message) => errors.push(`${where}: ${message}`);
  if (!model || typeof model !== 'object' || Array.isArray(model)) return ['model: expected object'];
  if (model.version !== 1) err('version', 'expected 1');
  if (!safeId(model.project)) err('project', 'invalid identifier');
  if (!Array.isArray(model.nodes) || !Array.isArray(model.edges))
    return [...errors, 'nodes and edges must be arrays'];
  const nodes = new Map();
  for (const [i, node] of model.nodes.entries()) {
    const at = `nodes[${i}]`;
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      err(at, 'expected object');
      continue;
    }
    if (!safeId(node.id)) err(at, 'invalid id');
    else if (nodes.has(node.id)) err(at, `duplicate id ${node.id}`);
    else nodes.set(node.id, node);
    if (!ENVIRONMENTS.has(node.environment)) err(at, 'invalid environment');
    if (!ROLES.has(node.role)) err(at, 'invalid role');
    if (!TRUST.has(node.trust)) err(at, 'invalid trust domain');
    if (typeof node.public !== 'boolean') err(at, 'public must be boolean');
    if (!text(node.owner)) err(at, 'owner is required');
    if (PRIVATE_DATA.has(node.role) && node.public) err(at, 'data services cannot be public');
  }
  const ids = new Set();
  const connections = new Set();
  for (const [i, edge] of model.edges.entries()) {
    const at = `edges[${i}]`;
    if (!edge || typeof edge !== 'object' || Array.isArray(edge)) {
      err(at, 'expected object');
      continue;
    }
    if (!safeId(edge.id)) err(at, 'invalid id');
    else if (ids.has(edge.id)) err(at, `duplicate id ${edge.id}`);
    else ids.add(edge.id);
    const from = nodes.get(edge.from),
      to = nodes.get(edge.to);
    if (!from || !to) err(at, 'from and to must reference nodes');
    if (edge.from === edge.to) err(at, 'self connections are not allowed');
    if (!['tcp', 'udp', 'https', 'dns'].includes(edge.protocol)) err(at, 'invalid protocol');
    if (!Number.isInteger(edge.port) || edge.port < 1 || edge.port > 65535) err(at, 'port must be 1..65535');
    if (edge.direction !== 'outbound') err(at, 'direction must be outbound from initiator');
    if (typeof edge.public !== 'boolean') err(at, 'public must be boolean');
    for (const field of ['identity', 'probe', 'owner']) if (!text(edge[field])) err(at, `${field} is required`);
    if (!ENVIRONMENTS.has(edge.environment)) err(at, 'invalid environment');
    if (from && to) {
      const isolated = (v) => ['local', 'dev', 'stg', 'prod'].includes(v);
      if (isolated(from.environment) && isolated(to.environment) && from.environment !== to.environment)
        err(at, 'cross-environment connection forbidden');
      const env = isolated(from.environment) ? from.environment : isolated(to.environment) ? to.environment : null;
      if (env && edge.environment !== env) err(at, `environment must be ${env}`);
      if (edge.public && PRIVATE_DATA.has(to.role)) err(at, 'public access to data services forbidden');
      if (['runner', 'builder'].includes(from.role) && PRIVATE_DATA.has(to.role) && to.environment !== 'local')
        err(at, 'execution hosts may not access environment data services');
      // General execution hosts cannot reach production or control/signing services.
      // Dedicated local fixture databases are the sole data-service exception above.
      if (['runner', 'builder'].includes(from.role) && to.environment === 'prod')
        err(at, 'execution hosts may not access production');
      if (
        ['runner', 'builder'].includes(from.role) &&
        (['controller', 'identity'].includes(to.role) ||
          (to.trust === 'management' && ['database', 'cache', 'queue', 'object-store'].includes(to.role)))
      )
        err(at, 'execution hosts may not access control or signing services or data');
      if (to.public === false && edge.public) err(at, 'public connection to private destination');
      const key = [edge.from, edge.to, edge.protocol, edge.port].join(':');
      if (connections.has(key)) err(at, 'duplicate connection');
      connections.add(key);
    }
  }
  // These named fixture nodes represent local test data, never environment services.
  const fixtures = ['fixture-db', 'fixture-cache'].filter((id) => nodes.has(id));
  const runners = [...nodes.values()].filter((node) => node.role === 'runner');
  for (const id of fixtures) {
    const fixture = nodes.get(id);
    if (fixture.environment !== 'local' || fixture.trust !== 'data' || fixture.public || fixture.role !== (id === 'fixture-db' ? 'database' : 'cache'))
      err(id, 'fixture must be private local data of the expected role');
    for (const runner of runners) {
      const connected = model.edges.some((edge) => edge && edge.from === runner.id && edge.to === id && edge.environment === 'local' && edge.direction === 'outbound' && edge.public === false);
      if (!connected) err(id, `missing runner fixture edge from ${runner.id}`);
    }
    if (!runners.length) err(id, 'orphan fixture has no runner');
  }
  return errors;
}

const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
};
function difference(desired, observed) {
  const changes = [];
  if (desired.project !== observed.project)
    changes.push({ kind: 'project', desired: desired.project, observed: observed.project });
  for (const kind of ['nodes', 'edges']) {
    const want = new Map(desired[kind].map((item) => [item.id, item]));
    const have = new Map(observed[kind].map((item) => [item.id, item]));
    for (const id of [...new Set([...want.keys(), ...have.keys()])].sort()) {
      const a = want.get(id),
        b = have.get(id);
      if (!b) changes.push({ kind, id, change: 'missing', desired: a });
      else if (!a) changes.push({ kind, id, change: 'unexpected', observed: b });
      else if (JSON.stringify(canonical(a)) !== JSON.stringify(canonical(b)))
        changes.push({ kind, id, change: 'changed', desired: a, observed: b });
    }
  }
  return changes;
}
function render(model) {
  const nodes = new Map(model.nodes.map((n) => [n.id, n]));
  const edges = [...model.edges].sort((a, b) => a.id.localeCompare(b.id));
  return {
    diagram: edges
      .map(
        (e) =>
          `${e.from} [${nodes.get(e.from).environment}/${nodes.get(e.from).trust}] --${e.protocol}:${e.port}--> ${e.to} [${nodes.get(e.to).environment}/${nodes.get(e.to).trust}]`,
      )
      .join('\n'),
    matrix: edges.map((e) => ({ ...e, fromTrust: nodes.get(e.from).trust, toTrust: nodes.get(e.to).trust })),
  };
}

export async function run(root, action, options = {}) {
  try {
    if (!['check', 'plan', 'render', 'policy', 'diff'].includes(action))
      return { ok: false, error: `Unknown topology action: ${action}` };
    const configPath = options.config || '.vibe-coding/delivery/network/topology.json';
    let desired;
    try { desired = readProjectJson(root, configPath); }
    catch (error) {
      if (error.code !== 'ENOENT' || !['.vibe-coding/delivery/network/fleet.json', '.vibe-coding/delivery/network/aliyun.json'].includes(configPath)) throw error;
      desired = readProjectJson(root, '.vibe-coding/delivery/network/topology.json');
    }
    const errors = validate(desired);
    if (errors.length) return { ok: false, errors };
    if (action === 'check')
      return { ok: true, project: desired.project, nodes: desired.nodes.length, edges: desired.edges.length };
    if (action === 'policy') {
      // Inventory is a review aid, not a provider firewall configuration.
      return {
        ok: true,
        project: desired.project,
        defaultPolicy: 'deny',
        rules: desired.edges.map((edge) => ({
          id: edge.id,
          initiator: edge.from,
          destination: edge.to,
          protocol: edge.protocol,
          port: edge.port,
          environment: edge.environment,
          public: edge.public,
          identity: edge.identity,
          owner: edge.owner,
        })),
        notice: 'Inventory only; explicitly configure and verify provider ingress and egress controls.',
      };
    }
    if (action === 'diff') {
      if (!options.observed) return { ok: false, error: 'diff requires --observed PROJECT_RELATIVE_JSON' };
      const observed = readProjectJson(root, options.observed);
      const observedErrors = validate(observed);
      if (observedErrors.length) return { ok: false, errors: observedErrors.map((e) => `observed ${e}`) };
      const changes = difference(desired, observed);
      return { ok: changes.length === 0, changes };
    }
    return {
      ok: true,
      project: desired.project,
      mode: 'offline-preview',
      ...render(desired),
      ...(action === 'plan' ? { notice: 'Declaration only; no resources are queried or changed.' } : {}),
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}
