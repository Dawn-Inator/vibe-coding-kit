// Pure planning only. Values such as image digests and identity references require binding.
const name = (value) => typeof value === 'string' && /^[a-z][a-z0-9-]*$/.test(value);
const reserved = new Set(['constructor', 'prototype', '__proto__']);
const sorted = (list) => [...list].sort((a, b) => a.id.localeCompare(b.id, 'en'));
const requiredEnv = [
  'APP_STAGE',
  'SERVICE_NAME',
  'SERVICE_IDENTITY_REF',
  'DATABASE_REF',
  'CACHE_REF',
  'QUEUE_REF',
];
export function validateEnv(env) {
  const errors = [];
  for (const key of requiredEnv)
    if (typeof env?.[key] !== 'string' || !env[key].trim()) errors.push(`missing ${key}`);
  if (env?.APP_STAGE && !['dev', 'stg', 'prod'].includes(env.APP_STAGE)) errors.push('invalid APP_STAGE');
  return errors;
}
export function validatePrivateBindIp(ip) {
  if (typeof ip !== 'string' || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(ip)) return false;
  const parts = ip.split('.').map(Number);
  if (parts.some((n) => n > 255)) return false;
  return (
    parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}
export function generateEnv(project, stage, service) {
  return {
    APP_STAGE: stage,
    SERVICE_NAME: service,
    SERVICE_IDENTITY_REF: `identity://${project}/${stage}/workload/${service}`,
    DATABASE_REF: `config://${project}/${stage}/database/${service}`,
    CACHE_REF: `config://${project}/${stage}/cache/${service}`,
    QUEUE_REF: `config://${project}/${stage}/queue/${service}`,
  };
}
export function runtimePlan(model) {
  if (
    model?.version !== 1 ||
    !name(model.project) ||
    !['rapid', 'standard', 'scale'].includes(model.tier) ||
    !Array.isArray(model.stages)
  )
    throw new Error('invalid estate model');
  const stages = sorted(model.stages).map((stage) => {
    if (
      !['dev', 'stg', 'prod'].includes(stage.id) ||
      typeof stage.domain !== 'string' ||
      !/^[a-z0-9.-]+$/.test(stage.domain) ||
      !Array.isArray(stage.hosts) ||
      !Array.isArray(stage.services) ||
      !stage.data ||
      !['db', 'cache', 'queue'].every((k) => ['shared', 'dedicated'].includes(stage.data[k]))
    )
      throw new Error('invalid stage');
    const hosts = sorted(stage.hosts);
    const services = sorted(stage.services);
    if (
      new Set(hosts.map((h) => h.id)).size !== hosts.length ||
      new Set(services.map((s) => s.id)).size !== services.length ||
      hosts.some((h) => !name(h.id)) ||
      services.some(
        (s) =>
          !name(s.id) ||
          reserved.has(s.id) ||
          !Number.isInteger(s.port) ||
          s.port < 1 ||
          s.port > 65535 ||
          !Array.isArray(s.hosts) ||
          !s.hosts.length ||
          s.hosts.some((h) => !hosts.some((x) => x.id === h)),
      )
    )
      throw new Error('invalid host or service');
    for (const h of hosts) {
      const ports = services.filter((s) => s.hosts.includes(h.id)).map((s) => s.port);
      if (new Set(ports).size !== ports.length) throw new Error('duplicate host port');
    }
    const discovery = services.map((s) => ({
      service: s.id,
      name: `${s.id}.svc.internal.${stage.domain}`,
      port: s.port,
      targets: [...s.hosts]
        .sort()
        .map((id) => ({ host: id, dns: `${id}.internal.${stage.domain}`, port: s.port })),
    }));
    const workloads = services.map((s) => {
      const env = generateEnv(model.project, stage.id, s.id);
      return {
        service: s.id,
        env,
        envErrors: validateEnv(env),
        identityRef: env.SERVICE_IDENTITY_REF,
        database: {
          mode: stage.data.db,
          instanceRef: `resource://${model.project}/${stage.id}/db/${stage.data.db === 'shared' ? 'shared' : s.id}`,
          database: `${model.project.replaceAll('-', '_')}_${stage.id}_${s.id.replaceAll('-', '_')}`,
          principalRef: `identity://${model.project}/${stage.id}/db/${s.id}`,
          isolation: 'separate-database-and-principal',
        },
        cache: {
          mode: stage.data.cache,
          instanceRef: `resource://${model.project}/${stage.id}/cache/${stage.data.cache === 'shared' ? 'shared' : s.id}`,
          namespace: `${model.project}:${stage.id}:${s.id}:`,
          aclPrincipalRef: `identity://${model.project}/${stage.id}/cache/${s.id}`,
          aclKeyPattern: `${model.project}:${stage.id}:${s.id}:*`,
        },
        queue: {
          mode: stage.data.queue,
          instanceRef: `resource://${model.project}/${stage.id}/queue/${stage.data.queue === 'shared' ? 'shared' : s.id}`,
          name: `${model.project}.${stage.id}.${s.id}`,
          deadLetter: `${model.project}.${stage.id}.${s.id}.dead`,
          retry: { maxAttempts: 3, backoff: 'exponential', baseDelayMs: 1000 },
          consumerIdentityRef: `identity://${model.project}/${stage.id}/queue/${s.id}`,
        },
      };
    });
    const hostPlans = hosts.map((h) => ({
      host: h.id,
      zone: h.zone,
      dns: `${h.id}.internal.${stage.domain}`,
      machineIdentityRef: `identity://${model.project}/${stage.id}/machine/${h.id}`,
      prerequisites: [
        'container-runtime',
        'compose-plugin',
        'private-dns',
        'workload-identity-agent',
        'egress-policy',
      ],
      bootstrap: [
        'verify-host-identity',
        'install-approved-runtime',
        'configure-private-dns-and-egress',
        'bind-workload-identities',
        'validate-image-pins-and-config',
        'validate-private-bind-ip',
        'start-compose',
        'verify-health',
      ],
      compose: {
        services: Object.fromEntries(
          services
            .filter((s) => s.hosts.includes(h.id))
            .map((s) => [
              s.id,
              {
                image: `REPLACE_WITH_PINNED_IMAGE_DIGEST_${s.id.toUpperCase().replaceAll('-', '_')}`,
                restart: 'unless-stopped',
                environment: generateEnv(model.project, stage.id, s.id),
                ports: [`\${PRIVATE_BIND_IP:?Set and validate private host IPv4}:${s.port}:${s.port}`],
                deploy: { resources: { limits: { cpus: String(s.cpu), memory: `${s.memoryMb}M` } } },
                labels: {
                  'estate.service': s.id,
                  'estate.stage': stage.id,
                  'estate.public': String(Boolean(s.public)),
                },
              },
            ]),
        ),
      },
    }));
    return {
      stage: stage.id,
      domain: stage.domain,
      egress: stage.egress,
      discovery,
      workloads,
      hosts: hostPlans,
      publicIngress: services
        .filter((s) => s.public)
        .map((s) => ({ service: s.id, port: s.port, requires: 'external-ingress-and-tls' })),
    };
  });
  if (new Set(stages.map((s) => s.stage)).size !== stages.length) throw new Error('duplicate stage');
  return {
    version: 1,
    project: model.project,
    tier: model.tier,
    stages,
    execution: 'plan-only',
    requirements: [
      'replace image placeholders with approved immutable digests',
      'bind identity and resource references',
      'validate PRIVATE_BIND_IP is an assigned RFC1918 host address before Compose interpolation',
      'provision DNS, ingress, databases, cache and queues separately',
      'validate secret delivery and service health',
    ],
  };
}
