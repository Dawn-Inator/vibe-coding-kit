import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validate, example, evaluate } from '../../../src/platform/engineering/debt.mjs';
test('debt example and absent evidence', () => {
  const { config, input } = example({});
  assert.deepEqual(validate(config), []);
  assert.equal(evaluate(config, input, {}).ok, true);
  assert.equal(evaluate(defaults({}), {}, {}).ok, false);
});
test('debt increase fails', () => {
  const e = example();
  e.input.counts.lint = 3;
  assert.equal(evaluate(e.config, e.input).ok, false);
});
