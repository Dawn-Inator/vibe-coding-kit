import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  example,
  evaluate,
  execute,
  createAliyunEcsAdapter,
} from '../../../src/platform/infrastructure/lifecycle.mjs';
const ctx = { now: 5000000, project: 'demo', stage: 'dev' };
test('requires evidence and protects pool leases', async () => {
  const { config, input } = example(ctx);
  assert.equal(evaluate(config, input, ctx).ok, true);
  assert.equal(evaluate(config, {}, ctx).ok, false);
  const target = config.instances[0];
  const request = { ...target, action: 'stop', execute: true, project: 'demo', stage: 'dev' };
  let stopped = false;
  const adapter = {
    clock: () => ctx.now,
    authorize: async () => true,
    getInstance: async () => ({ state: 'running' }),
    withPoolLock: async (_, fn) => fn(),
    getLeaseSnapshot: async () => ({ authoritative: true, active: 1, observedAt: ctx.now, lastActiveAt: 0 }),
    stop: async () => {
      stopped = true;
    },
  };
  await assert.rejects(execute(config, request, adapter, ctx));
  assert.equal(stopped, false);
});

test('CLI uses fixed arguments and rejects unsafe identifiers', async () => {
  const calls = [];
  const adapter = createAliyunEcsAdapter({
    execFile: (file, args, options, cb) => {
      calls.push([file, args]);
      cb(
        null,
        JSON.stringify({
          Instances: { Instance: [{ InstanceId: 'i-1', RegionId: 'cn-test', Status: 'Running' }] },
        }),
      );
    },
  });
  assert.equal((await adapter.getInstance({ id: 'i-1', region: 'cn-test' })).state, 'running');
  assert.equal(calls[0][0], 'aliyun');
  await assert.rejects(adapter.getInstance({ id: '--bad', region: 'cn-test' }));
});

test('lease freshness uses clock after lock and snapshot', async () => {
  const { config } = example(ctx);
  const target = config.instances[0];
  let now = ctx.now;
  let stopped = false;
  const adapter = {
    clock: () => now,
    authorize: async () => true,
    getInstance: async () => ({ state: 'running' }),
    withPoolLock: async (_, fn) => {
      now += 60000;
      return fn();
    },
    getLeaseSnapshot: async () => ({ authoritative: true, active: 0, observedAt: now, lastActiveAt: 0 }),
    stop: async () => {
      stopped = true;
    },
    waitForState: async () => ({ state: 'stopped' }),
  };
  await execute(config, { ...target, action: 'stop', execute: true, project: 'demo', stage: 'dev' }, adapter, ctx);
  assert.equal(stopped, true);
  adapter.getLeaseSnapshot = async () => ({
    authoritative: true,
    active: 0,
    observedAt: ctx.now,
    lastActiveAt: 0,
  });
  await assert.rejects(
    execute(config, { ...target, action: 'stop', execute: true, project: 'demo', stage: 'dev' }, adapter, ctx),
  );
});
