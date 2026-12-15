import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validate, generate, example, evaluate } from '../../../src/platform/publishing/versioning.mjs';
test('版本一致及异常', () => {
  const { config, input } = example();
  assert.deepEqual(validate(defaults()), []);
  assert.equal(evaluate(config, input).ok, true);
  input.targets.backend.build++;
  assert.equal(evaluate(config, input).ok, false);
  assert.equal(evaluate(defaults(), {}).ok, false);
  assert.throws(() => generate('1.2', 1, ['ios']));
  assert.throws(() => generate('1.2.3', 0, ['ios']));
});
