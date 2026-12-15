import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  example,
  evaluate,
  inject,
  defaults,
  syncVersion,
  validPath,
} from '../../../src/platform/security/secrets.mjs';
const ctx = { project: 'demo', stage: 'dev', now: 100000 };
test('requires bound fresh matching versions and read-only identity', () => {
  const { config, input } = example(ctx);
  assert.equal(evaluate(config, input, ctx).ok, true);
  input.records[0].syncedVersion = 'old';
  assert.equal(evaluate(config, input, ctx).ok, false);
  assert.equal(evaluate(defaults(), {}, ctx).ok, false);
});
test('paths isolate stage and reject traversal', () => {
  for (const p of ['prod/a', 'dev/../prod/a', 'dev//a', 'dev/./a', '/dev/a'])
    assert.equal(validPath('dev', p), false);
  assert.equal(validPath('dev', 'dev/a'), true);
  assert.throws(() => inject({ stage: 'dev', path: 'dev/../prod/a' }, ctx, { read: () => 1 }));
});
test('sync plans by default and requires explicit authorization and verified readback', async () => {
  const b = { stage: 'dev', path: 'dev/a', principal: 'svc' };
  let calls = 0;
  const adapter = {
    readSource: async () => ({ value: 'secret', version: '2', expiresAt: 200000 }),
    writeDestination: async (x) => {
      calls++;
      assert.equal(x.value, 'secret');
    },
    readDestinationMetadata: async () => ({ sourceVersion: '2', expiresAt: 200000 }),
  };
  assert.equal((await syncVersion(b, ctx, adapter)).mode, 'plan');
  assert.equal(calls, 0);
  await assert.rejects(syncVersion(b, ctx, adapter, { apply: true }));
  const result = await syncVersion(b, ctx, adapter, { apply: true, authorized: true });
  assert.equal(JSON.stringify(result).includes('secret'), false);
  await assert.rejects(
    syncVersion(
      b,
      ctx,
      { ...adapter, readDestinationMetadata: async () => ({ sourceVersion: '1', expiresAt: 200000 }) },
      { apply: true, authorized: true },
    ),
  );
});
