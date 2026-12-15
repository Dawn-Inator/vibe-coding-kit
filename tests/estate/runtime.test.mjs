import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtimePlan, generateEnv, validateEnv, validatePrivateBindIp } from '../../src/estate/runtime.mjs';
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
      services: [{ id: 'api', port: 8080, hosts: ['api-a'], cpu: 1, memoryMb: 512, public: true }],
      domain: 'dev.example.invalid',
      egress: 'nat',
      data: { db: 'shared', cache: 'shared', queue: 'dedicated' },
      rpoMinutes: 60,
      rtoMinutes: 120,
    },
  ],
};
test('generates deterministic host templates and isolated resource references', () => {
  const p = runtimePlan(model);
  assert.deepEqual(p, runtimePlan(model));
  const s = p.stages[0];
  assert.equal(s.hosts[0].dns, 'api-a.internal.dev.example.invalid');
  assert.equal(s.discovery[0].targets[0].dns, s.hosts[0].dns);
  assert.equal(
    s.hosts[0].compose.services.api.ports[0],
    '${PRIVATE_BIND_IP:?Set and validate private host IPv4}:8080:8080',
  );
  assert.equal(s.workloads[0].cache.aclKeyPattern, 'project:dev:api:*');
  assert.equal(s.workloads[0].queue.deadLetter, 'project.dev.api.dead');
  assert.deepEqual(validateEnv(generateEnv('project', 'dev', 'api')), []);
});
test('rejects unknown host and missing environment fields', () => {
  const bad = structuredClone(model);
  bad.stages[0].services[0].hosts = ['missing'];
  assert.throws(() => runtimePlan(bad));
  assert.ok(validateEnv({ APP_STAGE: 'bad' }).length > 0);
});

test('private bind validation and reserved identifiers', () => {
  assert.equal(validatePrivateBindIp('10.10.1.4'), true);
  for (const ip of ['0.0.0.0', '8.8.8.8', '127.0.0.1', '172.32.0.1', '::1'])
    assert.equal(validatePrivateBindIp(ip), false);
  const bad = structuredClone(model);
  bad.stages[0].services[0].id = 'constructor';
  assert.throws(() => runtimePlan(bad));
});
