import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkPlan } from '../../src/estate/network.mjs';
const model = {
  version: 1,
  project: 'project',
  tier: 'standard',
  monitoring: true,
  stages: [
    {
      id: 'dev',
      cidr: '10.10.0.0/16',
      zones: [{ id: 'zone-a', cidr: '10.10.1.0/24' }],
      hosts: [{ id: 'api-a', zone: 'zone-a', cpu: 4, memoryMb: 8192 }],
      services: [
        { id: 'api', port: 8080, hosts: ['api-a'], cpu: 1, memoryMb: 512, public: true },
        { id: 'worker', port: 8081, hosts: ['api-a'], cpu: 1, memoryMb: 512, public: false },
      ],
      domain: 'dev.example.invalid',
      egress: 'nat',
      data: { db: 'shared', cache: 'shared', queue: 'shared' },
      rpoMinutes: 60,
      rtoMinutes: 120,
    },
  ],
};
test('network derives only public routing and consistent private names', () => {
  const stage = networkPlan(model).stages[0];
  assert.equal(stage.dns.private[0].name, 'api-a.internal.dev.example.invalid');
  assert.equal(stage.alb.routes.length, 1);
  assert.equal(stage.alb.pools[0].targets[0].host, stage.dns.private[0].name);
  assert.match(stage.caddyfile, /api-a\.internal\.dev\.example\.invalid:8080/);
  assert.doesNotMatch(stage.caddyfile, /8081/);
  assert.equal(stage.security.defaultIngress, 'deny');
  assert.equal(stage.staticDelivery.publicRead, false);
});
test('plans are deterministic and reflect egress mode', () => {
  assert.deepEqual(networkPlan(model), networkPlan(model));
  const copy = structuredClone(model);
  copy.stages[0].egress = 'proxy';
  assert.equal(networkPlan(copy).stages[0].egress.mode, 'proxy');
  assert.equal(model.stages[0].egress, 'nat');
});
test('terraform variables preserve first subnet and add independent zones', () => {
  const copy = structuredClone(model);
  copy.stages[0].zones.push({ id: 'zone-b', cidr: '10.10.2.0/24' });
  const vars = networkPlan(copy).terraformVariables.environments.dev;
  assert.equal(vars.subnet_cidr, '10.10.1.0/24');
  assert.deepEqual(vars.extra_subnets['zone-b'], {
    subnet_cidr: '10.10.2.0/24',
    zone_id: '<aliyun-zone-id:zone-b>',
  });
});
test('private-only stage has no public listener or internet ingress', () => {
  const copy = structuredClone(model);
  copy.stages[0].services.forEach((s) => (s.public = false));
  const stage = networkPlan(copy).stages[0];
  assert.deepEqual(stage.alb.listeners, []);
  assert.equal(
    stage.security.access.some((x) => x.source === 'internet'),
    false,
  );
  for (const dest of ['db:shared', 'cache:shared', 'queue:shared', 'egress:nat'])
    assert.ok(stage.security.access.some((x) => x.destination === dest && x.port === null));
});
