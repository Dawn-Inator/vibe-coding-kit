import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validate, example, evaluate } from '../../../src/platform/engineering/contracts.mjs';
test('contracts example and absent evidence', () => {
  const { config, input } = example({});
  assert.deepEqual(validate(config), []);
  assert.equal(evaluate(config, input, {}).ok, true);
  assert.equal(evaluate(defaults({}), {}, {}).ok, false);
});
test('removing an operation fails', () => {
  const e = example();
  e.input.after.paths = {};
  assert.equal(evaluate(e.config, e.input).ok, false);
});
test('property and required parameter type changes fail', () => {
  const e = example();
  const make = (t) => ({
    openapi: '3.0.0',
    paths: {
      '/a': {
        get: {
          parameters: [{ name: 'id', in: 'query', required: true, schema: { type: t } }],
          responses: { 200: {} },
        },
      },
    },
    components: { schemas: { Item: { type: 'object', properties: { id: { type: t } } } } },
  });
  e.input.before = make('string');
  e.input.after = make('number');
  const codes = evaluate(e.config, e.input).findings.map((x) => x.code);
  assert.ok(codes.includes('parameter-type-changed'));
  assert.ok(codes.includes('property-type-changed'));
});
test('stale generated types fail', () => {
  const e = example();
  e.config.generatedTypes = true;
  e.input.after.components = { schemas: { Item: { type: 'object', properties: { id: { type: 'string' } } } } };
  e.input.generatedTypes = 'stale';
  assert.equal(evaluate(e.config, e.input).ok, false);
});
