import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createEstate } from '../../src/estate/model.mjs';
import { resiliencePlan, verifyResilience } from '../../src/estate/resilience.mjs';
const now = 200000000;
function sample() {
  const model = createEstate({ profile: 'standard', scale: true });
  model.stages.forEach((stage) => {
    stage.domain = `${stage.id}.fixture-real.net`;
  });
  const input = {
    source: 'observed',
    collector: 'test-collector',
    project: model.project,
    stages: model.stages.map((s) => ({
      stage: s.id,
      observedAt: now,
      dnsTls: s.services
        .filter((x) => x.public)
        .map((x) => ({
          hostname: `${x.id}.${s.domain}`,
          observedAt: now,
          addresses: ['8.8.8.8'],
          tlsHostname: `${x.id}.${s.domain}`,
          tlsValid: true,
          tlsExpiresAt: now + 1000,
        })),
      health: s.services.flatMap((x) =>
        x.hosts.map((host) => ({ service: x.id, host, port: x.port, healthy: true, observedAt: now })),
      ),
      recovery: {
        stage: s.id,
        observedAt: now,
        drillId: 'drill',
        isolated: true,
        cleanupConfirmed: true,
        rpoMinutes: s.rpoMinutes,
        rtoMinutes: s.rtoMinutes,
        data: { ...s.data },
      },
    })),
  };
  return { model, input };
}
test('目标证据通过，规划包含多区和监控', () => {
  const { model, input } = sample();
  assert.deepEqual(verifyResilience(model, input, now), []);
  const plan = resiliencePlan(model);
  assert.equal(plan.stages.at(-1).availability[0].zones.length, 2);
  assert.ok(plan.stages[0].alerts.length);
});
test('过期、串环境、换域名、超恢复目标和缺健康记录均拒绝', () => {
  const { model, input } = sample();
  input.stages[0].observedAt = now - 86400001;
  input.stages[0].dnsTls[0].hostname = 'wrong.example';
  input.stages[0].health = [];
  input.stages[0].recovery.stage = 'prod';
  input.stages[0].recovery.rtoMinutes = 9999;
  assert.ok(verifyResilience(model, input, now).length >= 4);
});
test('重复证据与未来记录拒绝，无监控不生成告警', () => {
  const { model, input } = sample();
  input.stages.push(input.stages[0]);
  input.stages[1].observedAt = now + 1;
  assert.ok(verifyResilience(model, input, now).length >= 2);
  model.monitoring = false;
  assert.deepEqual(resiliencePlan(model).stages[0].alerts, []);
});

test('每个公开服务都需域名证据，私有服务不需要', () => {
  const { model, input } = sample();
  const stage = model.stages[0];
  stage.services.push({
    id: 'worker',
    port: 8081,
    hosts: [stage.hosts[0].id],
    cpu: 1,
    memoryMb: 512,
    public: true,
  });
  input.stages[0].health.push({
    service: 'worker',
    host: stage.hosts[0].id,
    port: 8081,
    healthy: true,
    observedAt: now,
  });
  assert.ok(verifyResilience(model, input, now).some((x) => x.includes('worker.')));
  stage.services[1].public = false;
  assert.deepEqual(verifyResilience(model, input, now), []);
});

test('DNS address must be an IP and IPv6 is accepted', () => {
  const { model, input } = sample();
  input.stages[0].dnsTls[0].addresses = ['not-an-ip'];
  assert.ok(verifyResilience(model, input, now).some((x) => x.includes('DNS/TLS')));
  input.stages[0].dnsTls[0].addresses = ['2001:db8::1'];
  assert.ok(verifyResilience(model, input, now).some((x) => x.includes('DNS/TLS')));
  for (const address of [
    '::ffff:192.0.2.1',
    '0:0:0:0:0:ffff:c000:201',
    '::ffff:198.51.100.1',
    '::ffff:203.0.113.1',
    'fe80::1%en0',
  ]) {
    input.stages[0].dnsTls[0].addresses = [address];
    assert.ok(
      verifyResilience(model, input, now).some((x) => x.includes('DNS/TLS')),
      address,
    );
  }
  input.stages[0].dnsTls[0].addresses = ['2606:4700:4700::1111'];
  assert.deepEqual(verifyResilience(model, input, now), []);
});

test('拒绝保留域、文档地址及嵌套模拟证据', () => {
  const { model, input } = sample();
  input.stages[0].recovery.synthetic = true;
  assert.ok(verifyResilience(model, input, now).length);
  delete input.stages[0].recovery.synthetic;
  input.stages[0].dnsTls[0].addresses = ['192.0.2.1'];
  assert.ok(verifyResilience(model, input, now).length);
  model.stages[0].domain = 'example.com';
  assert.ok(verifyResilience(model, input, now).length);
});
