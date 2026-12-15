import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validate, evaluate, example } from '../../../src/platform/publishing/preflight.mjs';
const ctx = { project: 'example', stage: 'dev', revision: 'a'.repeat(40), now: 1000000 };
test('example passes and defaults require evidence', () => {
  const { config, input } = example(ctx);
  assert.deepEqual(validate(config), []);
  assert.equal(evaluate(config, input, ctx).ok, true);
  assert.equal(evaluate(defaults(ctx), {}, ctx).ok, false);
  assert.equal(evaluate(config, input, { ...ctx, revision: 'c'.repeat(40) }).ok, false);
  assert.equal(evaluate(config, input, { ...ctx, now: ctx.now + config.maxAgeMs + 1 }).ok, false);
});
test('rejects missing, duplicated, or unhealthy observations', () => {
  const { config, input } = example(ctx);
  input.checks[0].status = 'failed';
  input.checks.push({ ...input.checks[1] });
  input.checks.pop();
  input.checks.splice(2, 1);
  const codes = evaluate(config, input, ctx).findings.map((x) => x.code);
  assert.ok(codes.includes('check-unhealthy'));
  assert.ok(codes.includes('check-count-invalid'));
});
test('collector isolates failure, unavailable and timeout', async () => {
  const { collect } = await import('../../../src/platform/publishing/preflight.mjs');
  const config = {
    checks: [
      { id: 'a', category: 'host' },
      { id: 'b', category: 'host' },
      { id: 'c', category: 'host' },
    ],
    maxAgeMs: 1000,
  };
  const out = await collect(
    config,
    ctx,
    {
      a: async () => {
        throw Error('private');
      },
      b: () => new Promise(() => {}),
    },
    { concurrency: 2, timeoutMs: 5 },
  );
  assert.deepEqual(
    out.checks.map((x) => x.status),
    ['failed', 'timeout', 'unavailable'],
  );
  assert.equal(JSON.stringify(out).includes('private'), false);
});
