import test from 'node:test';
import assert from 'node:assert/strict';
import * as operations from '../../src/ops/operations.mjs';
import * as cost from '../../src/ops/cost-governance.mjs';

const now = 10_000_000;
const ctx = { project: 'project', stage: 'dev', now, results: {} };
const opsConfig = () => operations.defaults({ profile: 'standard', machines: {}, stages: ['dev', 'stg'] });
const costConfig = () => ({
  ...cost.defaults({ profile: 'standard', machines: {}, stages: ['dev'] }),
  budget: { limit: 100, currency: 'USD' },
});
const clean = () => ({
  heartbeat: { status: 'ok', at: now - 10 },
  delivery: { status: 'ok', at: now - 10 },
  probe: { status: 'ok', at: now - 10 },
  actions: [],
});
const host = (overrides = {}) => ({
  id: 'build-one',
  role: 'build',
  state: 'running',
  observedAt: now - 1,
  idleSince: now - 4_000_000,
  activeLeases: 0,
  ...overrides,
});
const spend = { amount: 20, currency: 'USD', observedAt: now - 1 };

test('operations evaluates fresh independent evidence and offers no side effects', () => {
  const config = opsConfig();
  assert.deepEqual(operations.validate(config), []);
  assert.equal(operations.plan(config, ctx).effects, 'none');
  assert.equal(operations.evaluate(config, clean(), ctx).ok, true);
  const broken = {
    ...clean(),
    heartbeat: { status: 'ok', at: now - config.heartbeatMaxAgeMs - 1 },
    delivery: { status: 'failed', at: now - 1 },
    probe: { status: 'ok', at: now + 1 },
  };
  const result = operations.evaluate(config, broken, ctx);
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.findings.map((finding) => finding.code),
    ['heartbeat-stale', 'delivery-failed', 'probe-unknown'],
  );
  assert.ok(result.findings.every((finding) => finding.advice));
});

test('authorization audit checks each read, write and dangerous action independently', () => {
  const action = (id, risk, extra = {}) => ({
    id,
    risk,
    authorized: true,
    bindingMatches: true,
    auditId: 'receipt',
    at: now - 10,
    ...extra,
  });
  const input = {
    ...clean(),
    actions: [
      action('read-one', 'read'),
      action('write-one', 'write', { bindingMatches: false }),
      action('danger-one', 'dangerous', { authorized: false }),
      action('write-two', 'write', { auditId: '' }),
    ],
  };
  const result = operations.evaluate(opsConfig(), input, ctx);
  assert.equal(result.ok, false);
  assert.equal(result.findings.filter((finding) => finding.code === 'authorization-invalid').length, 2);
  assert.equal(result.findings.filter((finding) => finding.code === 'authorization-incomplete').length, 1);
  assert.equal(
    operations.evaluate(opsConfig(), { ...clean(), actions: undefined }, ctx).findings[0].code,
    'authorization-unknown',
  );
});

test('cost evaluation requires fresh budget and only recommends review for confidently idle hosts', () => {
  const config = costConfig();
  assert.deepEqual(cost.validate(config), []);
  assert.equal(cost.plan(config, ctx).effects, 'none');
  const result = cost.evaluate(
    config,
    {
      spend: { ...spend, amount: 101 },
      hosts: [
        host(),
        host({ id: 'test-one', role: 'test', activeLeases: 1 }),
        host({ id: 'test-two', activeLeases: undefined }),
        host({ id: 'test-three', observedAt: now - config.observationMaxAgeMs - 1 }),
        host({ id: 'prod-one', role: 'prod' }),
      ],
    },
    ctx,
  );
  assert.deepEqual(
    result.findings.map((finding) => finding.code),
    ['budget-exceeded', 'host-idle-review', 'host-state-unknown', 'host-state-unknown', 'host-unclassified'],
  );
  assert.match(result.findings[2].advice, /do not recommend stopping/);
  assert.match(result.findings[3].advice, /do not recommend stopping/);
  assert.equal(
    result.findings.some((finding) => finding.host === 'test-one'),
    false,
  );
  assert.equal(result.findings.filter((finding) => finding.code === 'host-idle-review').length, 1);
});

test('unknown currency, future and stale evidence fail closed', () => {
  const config = costConfig();
  assert.equal(
    cost.evaluate(config, { spend: { ...spend, currency: 'EUR' }, hosts: [] }, ctx).findings[0].code,
    'budget-unknown',
  );
  assert.equal(
    cost.evaluate(config, { spend, hosts: [host({ observedAt: now + 1 })] }, ctx).findings[0].code,
    'host-state-unknown',
  );
  assert.equal(
    operations.evaluate(opsConfig(), clean(), { ...ctx, stage: 'prod' }).findings[0].code,
    'invalid-context',
  );
  assert.ok(cost.validate({ ...config, idleMinMs: 0 }).length);
});

test('busy and stopped hosts are normal; duplicate IDs never yield idle advice', () => {
  const config = costConfig();
  const normal = cost.evaluate(
    config,
    {
      spend,
      hosts: [
        host({ id: 'busy-one', activeLeases: 2, idleSince: undefined }),
        host({ id: 'stopped-one', state: 'stopped', activeLeases: undefined, idleSince: undefined }),
      ],
    },
    ctx,
  );
  assert.equal(normal.ok, true);
  assert.deepEqual(normal.findings, []);
  assert.equal(cost.evaluate(config, { spend, hosts: [] }, ctx).ok, true);
  const duplicates = cost.evaluate(
    config,
    { spend, hosts: [host({ id: 'same-host' }), host({ id: 'same-host', activeLeases: 1 })] },
    ctx,
  );
  assert.deepEqual(
    duplicates.findings.map((finding) => finding.code),
    ['host-duplicate'],
  );
  assert.match(duplicates.findings[0].advice, /do not recommend stopping/);
  const unknown = cost.evaluate(
    config,
    { spend, hosts: [host({ id: 'unknown-one', activeLeases: undefined })] },
    ctx,
  );
  assert.equal(unknown.findings[0].code, 'host-state-unknown');
  assert.match(unknown.findings[0].advice, /do not recommend stopping/);
  const conflict = cost.evaluate(
    config,
    { spend, hosts: [host({ id: 'stopped-busy', state: 'stopped', activeLeases: 1 })] },
    ctx,
  );
  assert.equal(conflict.findings[0].code, 'host-state-conflict');
});
