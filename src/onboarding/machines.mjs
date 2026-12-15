const ID = /^[a-z][a-z0-9-]{0,62}$/;

export function moduleNames(config) {
  const count = (config.testing === 'local' || config.testing === 'hybrid' ? 1 : 0) + (config.machines || 0);
  const defaults =
    config.testing !== 'off' && config.pool !== 'shared' && count > 1
      ? Array.from({ length: count }, (_, i) => `module-${i + 1}`)
      : ['app'];
  const names =
    config.modules === undefined || (Array.isArray(config.modules) && config.modules.length === 0)
      ? defaults
      : config.modules;
  if (
    !Array.isArray(names) ||
    !names.length ||
    names.some((x) => typeof x !== 'string' || !ID.test(x)) ||
    new Set(names).size !== names.length
  )
    throw new Error('Invalid module names');
  return [...names];
}
const PLATFORMS = ['android', 'ios', 'web'];

/** Produce a draft placement plan. It creates and probes nothing. */
export function machinePlan(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw new Error('Invalid machine configuration');
  for (const [key, values] of Object.entries({
    profile: ['rapid', 'standard', 'dual', 'single', 'custom'],
    testing: ['off', 'local', 'remote', 'hybrid'],
    source: ['existing', 'new'],
    pool: ['shared', 'dedicated', 'mixed'],
    buildPool: ['dedicated', 'shared'],
  })) {
    if (!values.includes(config[key])) throw new Error(`Invalid ${key}`);
  }
  if (!Number.isInteger(config.machines) || config.machines < 0 || config.machines > 64)
    throw new Error('machines must be an integer from 0 to 64');
  if (!Number.isInteger(config.slots) || config.slots < 1 || config.slots > 32)
    throw new Error('slots must be an integer from 1 to 32');
  for (const key of ['autoStop', 'topology'])
    if (typeof config[key] !== 'boolean') throw new Error(`${key} must be boolean`);
  if (config.github !== undefined && typeof config.github !== 'boolean') throw new Error('github must be boolean');
  if (
    !Array.isArray(config.builds) ||
    config.builds.some((p) => !PLATFORMS.includes(p)) ||
    new Set(config.builds).size !== config.builds.length
  )
    throw new Error('Invalid builds');
  const hasLocal = config.testing === 'local' || config.testing === 'hybrid';
  const hasRemote = config.testing === 'remote' || config.testing === 'hybrid';
  const provider = hasRemote ? (config.provider ?? 'aliyun') : null;
  if (config.provider !== undefined && !['aliyun', 'custom'].includes(config.provider))
    throw new Error('Invalid provider');
  const github = config.github ?? hasRemote;
  if (hasRemote && config.machines === 0)
    throw new Error('Remote and hybrid testing require at least one remote machine');
  if (!hasRemote && config.machines !== 0)
    throw new Error('Remote machine count must be zero for local or off testing');
  const count = (hasLocal ? 1 : 0) + config.machines;
  const modules = moduleNames(config);
  if (config.pool === 'dedicated' && count > 0 && count < modules.length)
    throw new Error('Dedicated layout needs at least one test host per module');
  if (config.pool === 'mixed' && count > 0 && (count < 2 || modules.length < 2))
    throw new Error('Mixed layout requires at least two test hosts and two modules');
  if (config.builds.length && config.buildPool === 'shared' && !count)
    throw new Error('Shared builds require at least one test host');

  const notes = [
    'Host IDs are plan placeholders, not discovered machine identities. Bind real hosts and validate capacity, OS, runtime, isolation, cost and ownership before use.',
    'CPU and memory are draft scheduling budgets, not observed host specifications. Local host capacity must be set to actual available resources.',
    'Remote health is unknown. The schema-required stopped status and zero timestamps are an ineligible placeholder, not an observation that a host is stopped or a lease exists. An operator must provide fresh evidence before placement.',
    'This plan does not create, start, stop, schedule, or probe machines and does not configure credentials or lifecycle adapters.',
  ];
  const hosts = [];
  for (let index = 0; index < count; index++) {
    const isLocal = hasLocal && index === 0;
    const ordinal = index - (hasLocal ? 1 : 0) + 1;
    const hostId = isLocal ? 'planned-local' : `planned-remote-${ordinal}`;
    const bindings =
      config.pool === 'shared'
        ? ['*']
        : config.pool === 'dedicated'
          ? [modules[index % modules.length]]
          : index === 0
            ? [modules[0]]
            : modules.slice(1);
    const resources = { cpu: config.slots, memoryMb: 8192, db: 0, diskMb: 10240 };
    hosts.push({
      id: hostId,
      environment: isLocal ? 'local' : 'remote',
      capabilities: ['node'],
      slots: config.slots,
      resources,
      projects: ['project'],
      modules: bindings,
      ...(!isLocal ? { health: { status: 'stopped', checkedAt: 0, ttlMs: 1, leaseUntil: 0 } } : {}),
    });
  }
  const buildHosts = [];
  if (config.buildPool === 'dedicated') {
    for (const platform of config.builds)
      buildHosts.push({
        id: `planned-build-${platform}`,
        physicalHost: `planned-build-${platform}`,
        platforms: [platform],
        shared: false,
        os: platform === 'ios' ? 'macos' : 'unspecified',
      });
  } else if (config.builds.length) {
    // These are proposed requirements, not OS detection or proof of a working build toolchain.
    const assigned = hosts[0];
    buildHosts.push({
      id: assigned.id,
      physicalHost: assigned.id,
      platforms: [...config.builds],
      shared: true,
      os: config.builds.includes('ios') ? 'macos' : 'unspecified',
    });
    notes.push(
      'Shared build placement proposes the first test host. Confirm its OS and build/signing isolation; an iOS build requires macOS. Rebind before use if it does not fit.',
    );
  }
  if (config.autoStop)
    notes.push(
      'Auto-stop is requested only; it needs independently configured lifecycle adapters, lease safety, budgets and explicit approval.',
    );
  const githubRunners = github
    ? Object.fromEntries(
        hosts
          .filter((h) => h.environment === 'remote')
          .map((h) => [h.id, { host: h.id, class: 'module', labels: ['self-hosted', h.id] }]),
      )
    : {};
  if (hasRemote)
    notes.push(
      provider === 'aliyun'
        ? 'Remote test hosts are planned as Alibaba Cloud ECS self-hosted execution hosts; no resources are provisioned or verified.'
        : 'Remote test hosts use an operator-defined provider and self-hosted execution hosts.',
    );
  if (github)
    notes.push(
      'GitHub execution uses explicitly trusted self-hosted runner labels only. Hosted fallback is prohibited. Registration, trust allowlisting, credentials and workflows require separate configuration. Build runners remain a separate choice.',
    );
  return {
    pool: hosts.length ? { version: 1, mode: config.pool, hosts } : null,
    hosts,
    buildHosts,
    ...(provider ? { provider } : {}),
    github,
    githubRunners,
    notes,
  };
}
