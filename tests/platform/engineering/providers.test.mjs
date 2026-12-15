import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaults,
  validate,
  evaluate,
  example,
  callProvider,
} from '../../../src/platform/engineering/providers.mjs';
test('provider evidence and retry', async () => {
  const { config, input } = example();
  assert.deepEqual(validate(config), []);
  assert.equal(evaluate(config, input).ok, true);
  assert.equal(evaluate(defaults(), {}).ok, false);
  assert.equal(evaluate(config, {}).ok, false);
  let count = 0;
  const result = await callProvider(
    config.providers[0],
    () => {
      if (!count++) throw Object.assign(new Error('transient'), { retryable: true });
      return 'ok';
    },
    {},
    { wait: async () => {} },
  );
  assert.equal(result, 'ok');
  assert.equal(count, 2);
  assert.equal(
    await callProvider(
      config.providers[0],
      () => {
        throw new Error('fail');
      },
      {},
      { fallback: () => 'fallback' },
    ),
    'fallback',
  );
});
