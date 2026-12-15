import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validate, plan, evaluate } from '../../src/ops/monitoring.mjs';
import { collect } from '../../src/ops/aliyun.mjs';

const now = 1800000000000;
const config = {
  enabled: true,
  region: 'example-region-1',
  maxAgeMs: 300000,
  rules: [
    {
      id: 'cpu',
      stage: 'dev',
      kind: 'ecs',
      namespace: 'acs_ecs_dashboard',
      metric: 'CPUUtilization',
      statistic: 'Average',
      operator: 'gte',
      threshold: 80,
      dimensions: { instanceId: 'example-host' },
      period: 60,
    },
    {
      id: 'cache',
      stage: 'dev',
      kind: 'redis',
      namespace: 'acs_kvstore',
      metric: 'CPUUsage',
      statistic: 'Average',
      operator: 'gt',
      threshold: 90,
      dimensions: { instanceId: 'example-cache' },
    },
  ],
};
const ctx = { project: 'example', stage: 'dev', now };

test('missing, stale, duplicate and threshold evidence fail closed', () => {
  assert.equal(validate(config).length, 0);
  assert.equal(evaluate(config, null, ctx).ok, false);
  const a = { ruleId: 'cpu', timestamp: now - 1000, value: 80 };
  const b = { ruleId: 'cache', timestamp: now - 500000, value: 1 };
  const result = evaluate(config, { samples: [a, b] }, ctx);
  assert.deepEqual(
    result.findings.map((x) => x.code),
    ['threshold', 'stale-sample'],
  );
  assert.equal(evaluate(config, { samples: [a, a, b] }, ctx).findings[0].code, 'duplicate-sample');
  assert.equal(
    evaluate(config, { samples: [{ ...a, timestamp: now + 1 }, b] }, ctx).findings[0].code,
    'stale-sample',
  );
  assert.equal(
    evaluate(
      config,
      {
        samples: [
          { ...a, value: 5 },
          { ...b, timestamp: now - 1 },
        ],
      },
      ctx,
    ).ok,
    true,
  );
});

test('validate and plan never construct a deployment action', () => {
  const initial = defaults({ profile: 'custom', machines: [], stages: ['dev'] });
  assert.ok(initial.templates.some((x) => x.kind === 'alb'));
  assert.ok(initial.templates.some((x) => x.kind === 'build-host'));
  assert.deepEqual(validate(initial), []);
  assert.equal(plan(initial, ctx).unbound, true);
  assert.equal(evaluate(initial, { samples: [] }, ctx).ok, false);
  assert.ok(validate({ ...config, rules: [{ ...config.rules[0], threshold: NaN }] }).length);
  assert.ok(validate({ ...config, rules: [{ ...config.rules[0], dimensions: {} }] }).length);
  const output = plan(config, ctx);
  assert.equal(output.ok, true);
  assert.equal(output.deployment, 'preview-only');
  assert.equal(output.rules[0].operator, 'GreaterThanOrEqualToThreshold');
});

test('collector uses fixed read-only calls and fails closed on missing values', async () => {
  const calls = [];
  const evidence = await collect(
    { modules: { monitoring: config } },
    {
      ...ctx,
      call: async (args) => {
        calls.push(args);
        if (args.includes('CPUUsage')) return { Code: '200', Datapoints: '[]' };
        return {
          Code: '200',
          Datapoints: JSON.stringify([{ timestamp: now - 1000, Average: 42, instanceId: 'example-host' }]),
        };
      },
    },
  );
  assert.equal(evidence.project, 'example');
  assert.equal(evidence.observedAt, now);
  assert.deepEqual(Object.keys(evidence.modules), ['monitoring']);
  assert.ok(calls.every((args) => args[2] === 'cms' && args[3] === 'DescribeMetricList'));
  assert.equal(evidence.modules.monitoring.samples[0].value, 42);
  assert.equal(evaluate(config, evidence.modules.monitoring, ctx).ok, false);
  assert.equal(evidence.modules.monitoring.samples[1].error, 'No usable datapoint');
});

test('collector records malformed and failed responses without inventing evidence', async () => {
  const evidence = await collect(
    { modules: { monitoring: config } },
    {
      ...ctx,
      call: async () => {
        throw new Error('secret detail');
      },
    },
  );
  assert.equal(evidence.modules.monitoring.samples.length, 2);
  assert.ok(
    evidence.modules.monitoring.samples.every(
      (x) => x.error === 'CloudMonitor read failed or returned invalid data',
    ),
  );
  assert.equal(evaluate(config, evidence.modules.monitoring, ctx).findings[0].code, 'collection-error');
});

test('stage isolation, resource identity and sensitive errors fail closed', async () => {
  const scoped = {
    ...config,
    rules: [
      ...config.rules,
      { ...config.rules[0], id: 'production', stage: 'prod', dimensions: { instanceId: 'prod-host' } },
    ],
  };
  const calls = [];
  const evidence = await collect(
    { modules: { monitoring: scoped } },
    {
      ...ctx,
      call: async (args) => {
        calls.push(args);
        return {
          Code: '200',
          Datapoints: JSON.stringify([{ timestamp: now, Average: 2, instanceId: 'wrong-host' }]),
        };
      },
    },
  );
  assert.equal(calls.length, 2);
  assert.equal(plan(scoped, ctx).rules.length, 2);
  assert.equal(evaluate(scoped, evidence.modules.monitoring, ctx).ok, false);
  await assert.rejects(
    collect({ modules: { monitoring: scoped } }, { ...ctx, stage: 'stg', call: async () => ({}) }),
    /No monitoring rules/,
  );
  assert.equal(evaluate(scoped, { samples: [] }, { ...ctx, stage: 'stg' }).findings[0].code, 'unbound-stage');
  assert.ok(
    !JSON.stringify(evaluate(config, { samples: [{ ruleId: 'cpu', error: 'secret-token' }] }, ctx)).includes(
      'secret-token',
    ),
  );
  assert.ok(
    validate({ ...config, rules: [{ ...config.rules[0], stage: undefined }] }).some((x) => x.includes('stage')),
  );
});

test('unbound monitoring defaults reject live collection', async () => {
  await assert.rejects(
    collect(
      { modules: { monitoring: defaults({}) } },
      {
        ...ctx,
        call: async () => {
          throw new Error('must not call');
        },
      },
    ),
    /No monitoring rules/,
  );
});

test('collection caps concurrency, preserves declaration order and isolates failures', async () => {
  const rules = Array.from({ length: 7 }, (_, i) => ({
    ...config.rules[0],
    id: `metric-${i}`,
    dimensions: { instanceId: `host-${i}` },
  }));
  const scoped = { ...config, maxAgeMs: 86400000, rules };
  let active = 0,
    peak = 0;
  const releases = [];
  const seen = [];
  const pending = collect(
    { modules: { monitoring: scoped } },
    {
      ...ctx,
      call: (args) =>
        new Promise((resolve) => {
          active++;
          peak = Math.max(peak, active);
          const dim = JSON.parse(args[args.indexOf('--Dimensions') + 1])[0].instanceId;
          seen.push({ args, dim });
          releases.push(() => {
            active--;
            resolve(
              dim === 'host-2'
                ? { Code: '200', Success: false, Datapoints: '[]' }
                : { Code: '200', Datapoints: JSON.stringify([{ timestamp: now, Average: 5, instanceId: dim }]) },
            );
          });
        }),
    },
  );
  await Promise.resolve();
  assert.equal(peak, 4);
  while (releases.length) {
    const release = releases.shift();
    release();
    await Promise.resolve();
    await Promise.resolve();
  }
  const result = await pending;
  const samples = result.modules.monitoring.samples;
  assert.deepEqual(
    samples.map((x) => x.ruleId),
    rules.map((x) => x.id),
  );
  assert.equal(samples[2].error, 'CloudMonitor read failed or returned invalid data');
  assert.ok(peak <= 4);
  for (const { args } of seen) assert.equal(Number(args[args.indexOf('--StartTime') + 1]), now - 99 * 60000);
});

test('ambiguous device series and conflicting latest values cannot hide a breached series', async () => {
  const one = { ...config, rules: [config.rules[0]] };
  const response = (points) => ({ Code: '200', Datapoints: JSON.stringify(points) });
  const collectPoints = (points) =>
    collect({ modules: { monitoring: one } }, { ...ctx, call: async () => response(points) });
  const diskPoints = [
    { timestamp: now - 100, Average: 99, instanceId: 'example-host', device: 'disk-a' },
    { timestamp: now, Average: 2, instanceId: 'example-host', device: 'disk-b' },
  ];
  const mixed = await collectPoints(diskPoints);
  assert.ok(mixed.modules.monitoring.samples[0].error);
  assert.equal(evaluate(one, mixed.modules.monitoring, ctx).ok, false);
  const objects = await collectPoints([
    { timestamp: now, Average: 3, Dimensions: { instanceId: 'example-host', device: 'disk-a' } },
    { timestamp: now, Average: 4, Dimensions: { instanceId: 'example-host', device: 'disk-b' } },
  ]);
  assert.ok(objects.modules.monitoring.samples[0].error);
  const conflict = await collectPoints([
    { timestamp: now, Average: 3, instanceId: 'example-host', device: 'disk-a' },
    { timestamp: now, Average: 99, instanceId: 'example-host', device: 'disk-a' },
  ]);
  assert.ok(conflict.modules.monitoring.samples[0].error);
  const consistent = await collectPoints([
    { timestamp: now - 1, Average: 4, instanceId: 'example-host', device: 'disk-a' },
    { timestamp: now, Average: 3, instanceId: 'example-host', device: 'disk-a' },
  ]);
  assert.equal(consistent.modules.monitoring.samples[0].value, 3);
});

test('malformed datapoints cannot be discarded to report a healthy series', async () => {
  const one = { ...config, rules: [config.rules[0]] };
  const good = { timestamp: now, Average: 3, instanceId: 'example-host', device: 'disk-a' };
  const invalid = [
    { timestamp: now - 1, instanceId: 'example-host', device: 'disk-b' },
    { timestamp: now + 1, Average: null, instanceId: 'example-host', device: 'disk-a' },
    { timestamp: '', Average: 99, instanceId: 'example-host', device: 'disk-a' },
    { timestamp: 0, Average: 99, instanceId: 'example-host', device: 'disk-a' },
    { timestamp: 1.5, Average: 99, instanceId: 'example-host', device: 'disk-a' },
    { timestamp: now + 1, Average: true, instanceId: 'example-host', device: 'disk-a' },
  ];
  for (const point of invalid) {
    const evidence = await collect(
      { modules: { monitoring: one } },
      { ...ctx, call: async () => ({ Code: '200', Datapoints: JSON.stringify([good, point]) }) },
    );
    assert.ok(evidence.modules.monitoring.samples[0].error);
    assert.equal(evaluate(one, evidence.modules.monitoring, ctx).ok, false);
  }
});
