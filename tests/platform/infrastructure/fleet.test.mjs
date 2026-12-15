import { test } from 'node:test';
import assert from 'node:assert/strict';
import { example, evaluate, defaults } from '../../../src/platform/infrastructure/fleet.mjs';
import { createAliyunFleetInventory } from '../../../src/platform/infrastructure/aliyun-readonly.mjs';
test('generation and status are independently checked', () => {
  const x = example();
  assert.equal(evaluate(x.config, x.input).ok, true);
  x.input.machines[0].generation = 'v2';
  x.input.machines[0].status = 'Stopped';
  assert.deepEqual(
    evaluate(x.config, x.input).findings.map((x) => x.code),
    ['generation-mismatch', 'status-mismatch'],
  );
  assert.equal(evaluate(defaults(), { complete: true, machines: [] }).ok, false);
});
test('collector reads tags without a wake operation', () => {
  const calls = [];
  const adapter = createAliyunFleetInventory({
    region: 'cn-test',
    run: (args) => {
      calls.push(args);
      return JSON.stringify({
        TotalCount: 1,
        Instances: {
          Instance: [
            { InstanceId: 'x', Status: 'Stopped', Tags: { Tag: [{ TagKey: 'generation', TagValue: 'v1' }] } },
          ],
        },
      });
    },
  });
  assert.equal(adapter({ machines: [{ id: 'x' }] }).machines[0].generation, 'v1');
  assert.equal(calls[0][1], 'DescribeInstances');
});
