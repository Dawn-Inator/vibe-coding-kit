const profiles = {
  rapid: ['dev', 'prod'],
  single: ['prod'],
  dual: ['dev', 'prod'],
  standard: ['dev', 'stg', 'prod'],
  custom: ['dev', 'stg', 'prod'],
};
const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const id = (v) => typeof v === 'string' && /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v);
const integer = (v) => Number.isSafeInteger(v) && v > 0;
const keys = (v, expected) =>
  obj(v) && Object.keys(v).length === expected.length && expected.every((k) => Object.hasOwn(v, k));
function subnet(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/.exec(value);
  if (
    !m ||
    m.slice(1, 5).some((x) => !/^(0|[1-9]\d*)$/.test(x) || Number(x) > 255) ||
    !/^(0|[1-9]\d*)$/.test(m[5])
  )
    return null;
  const bits = Number(m[5]);
  if (bits < 0 || bits > 32) return null;
  const addr = m.slice(1, 5).reduce((a, x) => a * 256 + Number(x), 0);
  const size = 2 ** (32 - bits),
    start = Math.floor(addr / size) * size;
  const end = start + size - 1;
  const privateRanges = [
    [167772160, 184549375],
    [2886729728, 2887778303],
    [3232235520, 3232301055],
  ];
  return start === addr &&
    bits >= 16 &&
    bits <= 28 &&
    privateRanges.some(([lo, hi]) => start >= lo && end <= hi)
    ? { start, end }
    : null;
}
const overlap = (a, b) => a.start <= b.end && b.start <= a.end;
export function createEstate(config, machines) {
  if (!obj(config) || !Object.hasOwn(profiles, config.profile)) throw new Error('Unknown profile');
  if (
    config.ops !== undefined &&
    (!Array.isArray(config.ops) || config.ops.some((v) => typeof v !== 'string'))
  )
    throw new Error('Invalid ops');
  if (config.scale !== undefined && typeof config.scale !== 'boolean') throw new Error('Invalid scale');
  if (config.scale && config.profile !== 'standard') throw new Error('Scale requires standard profile');
  const tier = config.scale ? 'scale' : config.profile === 'rapid' ? 'rapid' : 'standard';
  const stages = profiles[config.profile].map((id, index) => {
    const octet = { dev: 10, stg: 20, prod: 30 }[id];
    const redundant = tier === 'scale' && id === 'prod';
    const zones = [
      { id: 'zone-a', cidr: `10.${octet}.1.0/24` },
      ...(redundant ? [{ id: 'zone-b', cidr: `10.${octet}.2.0/24` }] : []),
    ];
    const hosts = zones.map((z, n) => ({
      id: `api-${String.fromCharCode(97 + n)}`,
      zone: z.id,
      cpu: tier === 'rapid' ? 2 : 4,
      memoryMb: tier === 'rapid' ? 4096 : 8192,
    }));
    return {
      id,
      cidr: `10.${octet}.0.0/16`,
      zones,
      hosts,
      services: [
        { id: 'api', port: 8080, hosts: hosts.map((h) => h.id), cpu: 1, memoryMb: 512, public: true },
      ],
      domain: `${id}.example.invalid`,
      egress: tier === 'rapid' ? 'snat' : 'nat',
      data: {
        db: tier === 'scale' && id === 'prod' ? 'dedicated' : 'shared',
        cache: tier === 'scale' && id === 'prod' ? 'dedicated' : 'shared',
        queue: tier === 'scale' && id === 'prod' ? 'dedicated' : 'shared',
      },
      rpoMinutes: tier === 'scale' && id === 'prod' ? 15 : 60,
      rtoMinutes: tier === 'scale' && id === 'prod' ? 60 : 120,
    };
  });
  return {
    version: 1,
    project: 'project',
    tier,
    stages,
    monitoring: config.ops === undefined ? tier !== 'rapid' : config.ops.includes('monitoring'),
  };
}
export function validateEstate(model) {
  const errors = [];
  if (!keys(model, ['version', 'project', 'tier', 'stages', 'monitoring']))
    return ['model must have exactly the required properties'];
  if (
    model.version !== 1 ||
    !id(model.project) ||
    !['rapid', 'standard', 'scale'].includes(model.tier) ||
    typeof model.monitoring !== 'boolean'
  )
    errors.push('invalid model metadata');
  if (!Array.isArray(model.stages) || !model.stages.length) return [...errors, 'stages must be nonempty'];
  const seenStages = new Set(),
    ranges = [],
    domains = new Set();
  for (const stage of model.stages) {
    if (
      !keys(stage, [
        'id',
        'cidr',
        'zones',
        'hosts',
        'services',
        'domain',
        'egress',
        'data',
        'rpoMinutes',
        'rtoMinutes',
      ])
    ) {
      errors.push('invalid stage properties');
      continue;
    }
    const label = String(stage.id);
    if (!['dev', 'stg', 'prod'].includes(stage.id) || seenStages.has(stage.id))
      errors.push(`${label}: invalid or duplicate stage`);
    seenStages.add(stage.id);
    const range = subnet(stage.cidr);
    if (!range) errors.push(`${label}: invalid stage CIDR`);
    else {
      if (ranges.some((x) => overlap(x, range))) errors.push(`${label}: overlapping stage CIDR`);
      ranges.push(range);
    }
    if (
      typeof stage.domain !== 'string' ||
      stage.domain.length > 253 ||
      !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(stage.domain)
    )
      errors.push(`${label}: invalid domain`);
    if (domains.has(stage.domain)) errors.push(`${label}: duplicate domain`);
    domains.add(stage.domain);
    if (
      !['nat', 'proxy', 'snat'].includes(stage.egress) ||
      !integer(stage.rpoMinutes) ||
      !integer(stage.rtoMinutes)
    )
      errors.push(`${label}: invalid egress or recovery objective`);
    if (
      !keys(stage.data, ['db', 'cache', 'queue']) ||
      Object.values(stage.data).some((v) => !['shared', 'dedicated'].includes(v))
    )
      errors.push(`${label}: invalid data configuration`);
    const zones = new Map(),
      zoneRanges = [];
    if (!Array.isArray(stage.zones) || !stage.zones.length) errors.push(`${label}: zones required`);
    else
      for (const z of stage.zones) {
        if (!keys(z, ['id', 'cidr']) || !id(z.id) || zones.has(z.id)) {
          errors.push(`${label}: invalid zone`);
          continue;
        }
        const zr = subnet(z.cidr);
        if (
          !zr ||
          !range ||
          zr.start < range.start ||
          zr.end > range.end ||
          zoneRanges.some((r) => overlap(r, zr))
        )
          errors.push(`${label}: invalid or overlapping zone CIDR`);
        if (zr) zoneRanges.push(zr);
        zones.set(z.id, z);
      }
    const hosts = new Map(),
      usage = new Map();
    if (!Array.isArray(stage.hosts) || !stage.hosts.length) errors.push(`${label}: hosts required`);
    else
      for (const h of stage.hosts) {
        if (
          !keys(h, ['id', 'zone', 'cpu', 'memoryMb']) ||
          !id(h.id) ||
          hosts.has(h.id) ||
          !zones.has(h.zone) ||
          !integer(h.cpu) ||
          !integer(h.memoryMb)
        ) {
          errors.push(`${label}: invalid host`);
          continue;
        }
        if (`${h.id}.internal.${stage.domain}`.length > 253)
          errors.push(`${label}/${h.id}: generated host DNS too long`);
        hosts.set(h.id, h);
        usage.set(h.id, { cpu: 0, memoryMb: 0, ports: new Set() });
      }
    const services = new Set(),
      pools = new Set();
    if (!Array.isArray(stage.services) || !stage.services.length) errors.push(`${label}: services required`);
    else
      for (const service of stage.services) {
        if (
          !keys(service, ['id', 'port', 'hosts', 'cpu', 'memoryMb', 'public']) ||
          !id(service.id) ||
          services.has(service.id) ||
          !integer(service.port) ||
          service.port > 65535 ||
          !integer(service.cpu) ||
          !integer(service.memoryMb) ||
          typeof service.public !== 'boolean' ||
          !Array.isArray(service.hosts) ||
          !service.hosts.length ||
          new Set(service.hosts).size !== service.hosts.length
        ) {
          errors.push(`${label}: invalid service`);
          continue;
        }
        services.add(service.id);
        if (`${service.id}.svc.internal.${stage.domain}`.length > 253)
          errors.push(`${label}/${service.id}: generated service DNS too long`);
        if (service.public)
          for (const pool of [service.id, `${service.id}-candidate`]) {
            if (!id(pool) || pools.has(pool))
              errors.push(`${label}/${service.id}: invalid or duplicate generated pool`);
            pools.add(pool);
          }
        const placedZones = new Set();
        for (const hostId of service.hosts) {
          const h = hosts.get(hostId),
            u = usage.get(hostId);
          if (!h) {
            errors.push(`${label}/${service.id}: unknown host`);
            continue;
          }
          placedZones.add(h.zone);
          u.cpu += service.cpu;
          u.memoryMb += service.memoryMb;
          if (u.ports.has(service.port)) errors.push(`${label}/${service.id}: port conflict`);
          u.ports.add(service.port);
        }
        if (model.tier === 'scale' && stage.id === 'prod' && placedZones.size < 2)
          errors.push(`${label}/${service.id}: replicas must span two zones`);
      }
    for (const [hostId, u] of usage) {
      const h = hosts.get(hostId);
      if (u.cpu > h.cpu || u.memoryMb > h.memoryMb) errors.push(`${label}/${hostId}: capacity exceeded`);
    }
    if (model.tier === 'scale' && stage.id === 'prod' && zones.size < 2)
      errors.push(`${label}: scale requires two zones`);
  }
  if (model.tier === 'rapid' && (seenStages.size !== 2 || !seenStages.has('dev') || !seenStages.has('prod')))
    errors.push('rapid requires dev and prod');
  if (
    model.tier === 'scale' &&
    (seenStages.size !== 3 || !['dev', 'stg', 'prod'].every((s) => seenStages.has(s)))
  )
    errors.push('scale requires dev, stg and prod');
  return errors;
}
