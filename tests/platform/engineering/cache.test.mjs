import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validate, evaluate, example, createCache } from '../../../src/platform/engineering/cache.mjs';
test('cache expiry and owner invalidation', async () => {
  const { config, input } = example();
  assert.deepEqual(validate(config), []);
  assert.equal(evaluate(config, input).ok, true);
  assert.equal(evaluate(defaults(), {}).ok, false);
  assert.equal(evaluate(config, {}).ok, false);
  const map = new Map();
  let now = 0;
  const cache = createCache(
    { get: async (k) => map.get(k), set: async (k, v) => map.set(k, v), delete: async (k) => map.delete(k) },
    config.namespaces[0],
    () => now,
  );
  await cache.set('a', 1);
  assert.equal(await cache.get('a'), 1);
  await assert.rejects(cache.invalidate('a', 'other'));
  now = 60000;
  assert.equal(await cache.get('a'), undefined);
  await cache.invalidate('a', 'catalog-service');
});
