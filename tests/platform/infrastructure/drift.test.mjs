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
