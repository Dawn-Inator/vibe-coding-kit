import { readFileSync } from 'node:fs';
import { validate } from '../topology/index.mjs';

const template = new URL('../../templates/delivery/network/fleet.json', import.meta.url);
const profileEnvironments = {
  rapid: ['dev', 'prod'],
  dual: ['dev', 'prod'],
  single: ['prod'],
  standard: ['dev', 'stg', 'prod'],
  custom: ['dev', 'stg', 'prod'],
};
const samples = new Set(['light-runner', 'heavy-runner', 'load-runner', 'android-builder', 'macos-builder']);

/** Generate review-only declarations. The caller owns installation and conflict handling. */
export function networkFiles(config, machines) {
  if (!config?.topology) return {};
  const envs = profileEnvironments[config.profile];
  if (!envs) throw new Error('Unknown onboarding profile');
  if (!machines || !Array.isArray(machines.hosts) || !Array.isArray(machines.buildHosts))
    throw new Error('Machine inventory requires hosts and buildHosts arrays');
  const hasRemote = config.testing === 'remote' || config.testing === 'hybrid';
  const provider = hasRemote ? (config.provider ?? 'aliyun') : undefined;
  if (provider && !['aliyun', 'custom'].includes(provider)) throw new Error('Invalid provider');
  const github = config.github ?? hasRemote;
  if (typeof github !== 'boolean') throw new Error('Invalid github selection');
  const ops = config.ops ?? [];
  const supportedOps = ['monitoring', 'logging', 'tracing', 'alerting', 'operations', 'cost-governance'];
  if (!Array.isArray(ops) || ops.some((x) => !supportedOps.includes(x)) || new Set(ops).size !== ops.length)
    throw new Error('Invalid ops selection');
  const model = JSON.parse(readFileSync(template, 'utf8'));
  model.project = 'project';
  const fixtureEdges = model.edges.filter((edge) => edge.from === 'light-runner' && ['fixture-db', 'fixture-cache'].includes(edge.to));
  const excluded = new Set(samples);
  if (!github) excluded.add('github-relay');
  if (config.testing === 'off') {
    excluded.add('fixture-db');
    excluded.add('fixture-cache');
  }
  model.nodes = model.nodes
    .filter(
      (n) =>
        !excluded.has(n.id) && (!['dev', 'stg', 'prod'].includes(n.environment) || envs.includes(n.environment)),
    )
    .map((n) => ({ ...n, state: 'planned-placeholder' }));
  for (const environment of envs)
    for (const module of ops) {
      model.nodes.push({
        id: `ops-${environment}-${module}`,
        environment,
        role: module === 'cost-governance' ? 'budget' : 'observability',
        trust: 'management',
        public: false,
        owner: 'platform-team',
        state: 'planned-placeholder',
      });
    }
  const ids = new Set(model.nodes.map((node) => node.id));
  model.edges = model.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  for (const environment of envs)
    for (const module of ops) {
      const service = `${environment}-service`;
      const endpoint = `ops-${environment}-${module}`;
      if (!ids.has(service)) throw new Error(`Missing ${environment} service`);
      const collection = ['monitoring', 'operations', 'cost-governance'].includes(module);
      model.edges.push({
        id: `${endpoint}-service`,
        from: collection ? endpoint : service,
        to: collection ? service : endpoint,
        environment,
        protocol: 'https',
        port: 443,
        direction: 'outbound',
        public: false,
        identity: collection ? 'read-only-service-reference' : 'telemetry-write-only-reference',
        probe: 'operator-readback-and-reachability',
        owner: 'platform-team',
      });
    }

  model.onboarding = {
    profile: config.profile,
    testing: config.testing,
    remoteMachineCount: config.machines,
    pool: config.pool,
    buildPool: config.buildPool,
    github,
    ...(provider ? { provider } : {}),
    ...(github ? { runnerType: 'self-hosted', hostedFallback: false } : {}),
    source: config.source,
    autoStop: Boolean(config.autoStop),
    note: 'Declaration only. Hosts and services are planned, not evidence of provisioning.',
  };
  const addHost = (host, index, kind) => {
    if (!host || typeof host.id !== 'string' || !host.id) throw new Error(`Missing ${kind} host id`);
    const id = `configured-${kind}-${index + 1}`;
    const physicalHost = host.physicalHost || host.id;
    const sharedLocal =
      kind === 'builder' &&
      machines.hosts.some(
        (candidate) =>
          candidate.environment === 'local' && (candidate.physicalHost || candidate.id) === physicalHost,
      );
    const environment = (kind === 'runner' && host.environment === 'local') || sharedLocal ? 'local' : 'shared';
    const role = kind === 'runner' ? 'runner' : 'builder';
    model.nodes.push({
      id,
      environment,
      role,
      trust: 'execution',
      public: false,
      owner: 'platform-team',
      state: 'declared-host-not-provisioned',
      hostId: host.id,
      physicalHost,
      ...(kind === 'runner'
        ? {
            slots: host.slots,
            pool: config.pool,
            modules: host.modules ?? [],
            ...(host.environment === 'remote' && provider ? { provider } : {}),
            ...(host.environment === 'remote' && github ? { runnerLabels: ['self-hosted', host.id] } : {}),
          }
        : { platforms: host.platforms ?? [], shared: Boolean(host.shared), os: host.os ?? 'unspecified' }),
    });
    if (kind === 'runner') {
      for (const edge of fixtureEdges) {
        if (ids.has(edge.to)) model.edges.push({ ...edge, id: `${id}-${edge.to}`, from: id });
      }
    }
    for (const destination of ['repo-mirror', 'tool-mirror', 'artifacts', 'egress', 'observability']) {
      if (!ids.has(destination)) continue;
      model.edges.push({
        id: `${id}-${destination}`,
        from: id,
        to: destination,
        environment,
        protocol: 'https',
        port: 443,
        direction: 'outbound',
        public: false,
        identity:
          destination === 'repo-mirror' || destination === 'tool-mirror'
            ? 'mirror-read-only-reference'
            : 'workload-scope-reference',
        probe: 'operator-readback-and-reachability',
        owner: 'platform-team',
      });
    }
  };
  if (config.testing !== 'off') machines.hosts.forEach((host, index) => addHost(host, index, 'runner'));
  machines.buildHosts.forEach((host, index) => addHost(host, index, 'builder'));
  const errors = validate(model);
  if (errors.length) throw new Error(`Generated topology invalid: ${errors.join('; ')}`);
  // All installed views are intentionally tailored. Neither "aliyun" nor "fleet"
  // is evidence that a cloud provider or host is actually deployed.
  return {
    'network/topology.json': structuredClone(model),
    'network/fleet.json': structuredClone(model),
    'network/aliyun.json': structuredClone(model),
  };
}
