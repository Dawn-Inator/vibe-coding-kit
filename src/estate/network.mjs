// The caller validates the estate model before invoking this pure planner.
// No cloud SDK, local credentials, resource mutation, or network access is used.
export function networkPlan(model) {
  return {
    version: 1,
    project: model.project,
    tier: model.tier,
    terraformVariables: {
      environments: Object.fromEntries(
        model.stages.map((stage) => [
          stage.id,
          {
            vpc_cidr: stage.cidr,
            subnet_cidr: stage.zones[0].cidr,
            zone_id: `<aliyun-zone-id:${stage.zones[0].id}>`,
            extra_subnets: Object.fromEntries(
              stage.zones
                .slice(1)
                .map((zone) => [zone.id, { subnet_cidr: zone.cidr, zone_id: `<aliyun-zone-id:${zone.id}>` }]),
            ),
          },
        ]),
      ),
    },
    stages: model.stages.map((stage) => {
      const privateHost = (id) => `${id}.internal.${stage.domain}`;
      const publicServices = stage.services.filter((service) => service.public);
      const targets = (service) => service.hosts.map((id) => ({ host: privateHost(id), port: service.port }));
      const routes = publicServices.map((service) => ({
        host: `${service.id}.${stage.domain}`,
        listener: 'https-443',
        pool: service.id,
        health: { protocol: 'http', path: '/health', port: service.port, expectedStatus: 200 },
        switch: {
          strategy: 'weighted',
          primaryPool: service.id,
          candidatePool: `${service.id}-candidate`,
          weights: { primary: 100, candidate: 0 },
          activation: 'configure and verify candidate targets before shifting traffic',
        },
      }));
      const pools = publicServices.flatMap((service) => [
        { id: service.id, targets: targets(service) },
        { id: `${service.id}-candidate`, targets: [] },
      ]);
      const caddyfile =
        publicServices
          .map(
            (service) =>
              `${service.id}.${stage.domain} {\n  reverse_proxy ${targets(service)
                .map((t) => `${t.host}:${t.port}`)
                .join(' ')}\n}`,
          )
          .join('\n\n') + (publicServices.length ? '\n' : '');
      const access = [
        ...(publicServices.length
          ? [{ source: 'internet', destination: 'alb', protocol: 'tcp', port: 443, purpose: 'public TLS' }]
          : []),
        ...publicServices.map((service) => ({
          source: 'alb',
          destination: `service:${service.id}`,
          protocol: 'tcp',
          port: service.port,
          purpose: 'route and health check',
        })),
        ...stage.services.flatMap((service) =>
          ['db', 'cache', 'queue'].map((dependency) => ({
            source: `service:${service.id}`,
            destination: `${dependency}:${stage.data[dependency]}`,
            protocol: 'confirm-provider',
            port: null,
            purpose: 'candidate private dependency flow; confirm necessity, protocol and port',
          })),
        ),
        ...stage.services.map((service) => ({
          source: `service:${service.id}`,
          destination: `egress:${stage.egress}`,
          protocol: 'confirm-provider',
          port: null,
          purpose: 'candidate outbound flow; confirm destination, protocol and port',
        })),
      ];
      return {
        stage: stage.id,
        vpc: {
          cidr: stage.cidr,
          subnets: stage.zones.map((zone) => ({ id: zone.id, zone: zone.id, cidr: zone.cidr })),
        },
        hosts: stage.hosts.map((host) => ({
          id: host.id,
          zone: host.zone,
          privateDns: privateHost(host.id),
        })),
        security: {
          defaultIngress: 'deny',
          defaultEgress: 'deny',
          access,
          notes: [
            'Add only explicitly approved service-to-service and dependency rules before deployment.',
            'Administrative access requires a separately approved private access path.',
          ],
        },
        alb: {
          listeners: publicServices.length
            ? [{ id: 'https-443', protocol: 'https', port: 443, certificate: 'adapter-managed' }]
            : [],
          routes,
          pools,
        },
        dns: {
          public: routes.map((route) => ({ name: route.host, type: 'CNAME', target: '<alb-domain>' })),
          private: stage.hosts.map((host) => ({
            name: privateHost(host.id),
            type: 'A',
            target: `<private-ip:${host.id}>`,
          })),
        },
        egress: {
          mode: stage.egress,
          implementation:
            stage.egress === 'proxy'
              ? 'private forward proxy with explicit destination policy'
              : stage.egress === 'nat'
                ? 'managed NAT gateway and SNAT'
                : 'SNAT gateway and explicit route',
          notes: 'Configure destination policy and routes explicitly; do not expose private hosts directly.',
        },
        staticDelivery: {
          storage: 'private object storage',
          cdn: 'public CDN with authenticated private origin',
          originAccess: 'adapter must configure and verify provider-specific private origin authentication',
          publicRead: false,
        },
        caddyfile,
        providerMapping: {
          aliyun: {
            vpc: 'VPC',
            subnet: 'vSwitch',
            security: 'Security Group',
            loadBalancer: 'ALB',
            dns: 'PrivateZone / Alibaba Cloud DNS',
            egress: 'NAT Gateway SNAT or private proxy',
            storage: 'OSS private bucket',
            cdn: 'CDN private OSS origin',
          },
        },
      };
    }),
  };
}
