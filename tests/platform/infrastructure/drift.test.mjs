import { test } from 'node:test';
import assert from 'node:assert/strict';
import { example, evaluate, defaults, collect } from '../../../src/platform/infrastructure/drift.mjs';
import { createAliyunInventory } from '../../../src/platform/infrastructure/aliyun-readonly.mjs';
test('drift compares values and applies stage allowance', () => {
  const x = example({});
  assert.equal(evaluate(x.config, x.input, { stage: 'dev' }).ok, true);
  x.input.resources[0].attributes.status = 'Stopped';
  assert.equal(evaluate(x.config, x.input, { stage: 'dev' }).ok, false);
  x.config.allowances.dev = ['status'];
  assert.equal(evaluate(x.config, x.input, { stage: 'dev' }).ok, true);
  assert.equal(evaluate(defaults(), { complete: true, resources: [] }, { stage: 'dev' }).ok, false);
});
test('readonly collector uses injected CLI and rejects incomplete evidence', () => {
  const adapter = createAliyunInventory({
    region: 'cn-test',
    run: () =>
      JSON.stringify({ TotalCount: 1, Instances: { Instance: [{ InstanceId: 'x', Status: 'Running' }] } }),
  });
  assert.equal(collect({ resources: [{ type: 'ecs', id: 'x' }] }, { stage: 'dev' }, adapter).resources.length, 1);
  assert.throws(() => collect({ resources: [] }, {}, () => ({ complete: false })));
});
test('strict inventory detects additions and managed fields declare narrower coverage', () => {
  const x = example({});
  x.input.resources[0].attributes.extra = 'value';
  assert.equal(evaluate(x.config, x.input, { stage: 'dev' }).findings[0].code, 'attribute-drift');
  x.config.fieldMode = 'managed';
  assert.equal(evaluate(x.config, x.input, { stage: 'dev' }).coverage, 'managed-fields');
  assert.equal(evaluate(x.config, x.input, { stage: 'dev' }).ok, true);
  x.input.resources.push({ type: 'ecs', id: 'extra', attributes: {} });
  assert.equal(evaluate(x.config, x.input, { stage: 'dev' }).findings[0].code, 'unexpected-resource');
  x.config.resources[0].attributes = {};
  assert.equal(evaluate(x.config, x.input, { stage: 'dev' }).ok, false);
});
test('collector preserves unexpected resources', () => {
  const a = createAliyunInventory({
    region: 'cn-test',
    run: () =>
      JSON.stringify({ TotalCount: 2, Instances: { Instance: [{ InstanceId: 'x' }, { InstanceId: 'extra' }] } }),
  });
  assert.equal(a({ resources: [{ type: 'ecs', id: 'x' }] }).resources.length, 2);
});
test('inventory rejects partial pages, duplicate IDs, changing totals and API errors', () => {
  const collectPages = (responses) => {
    let i = 0;
    return createAliyunInventory({ region: 'cn-test', run: () => JSON.stringify(responses[i++]) })({
      resources: [{ type: 'ecs', id: 'x' }],
    });
  };
  const page = (total, ids) => ({
    TotalCount: total,
    Instances: { Instance: ids.map((InstanceId) => ({ InstanceId })) },
  });
  assert.throws(() => collectPages([page(2, ['x'])]));
  assert.throws(() => collectPages([page(2, ['x', 'x'])]));
  assert.throws(() => collectPages([page(1, [''])]));
  assert.throws(() => collectPages([{ Code: 'Forbidden', Message: 'denied' }]));
  assert.throws(() =>
    collectPages([
      page(
        101,
        Array.from({ length: 100 }, (_, i) => String(i)),
      ),
      page(102, ['100', '101']),
    ]),
  );
  assert.throws(() =>
    collectPages([
      page(
        101,
        Array.from({ length: 100 }, (_, i) => String(i)),
      ),
      page(101, ['0']),
    ]),
  );
  assert.throws(() =>
    collectPages([
      page(
        101,
        Array.from({ length: 100 }, (_, i) => String(i)),
      ),
      page(101, []),
    ]),
  );
  assert.equal(
    collectPages([
      page(
        101,
        Array.from({ length: 100 }, (_, i) => String(i)),
      ),
      page(101, ['100']),
    ]).resources.length,
    101,
  );
});
