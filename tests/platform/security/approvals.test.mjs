import { test } from 'node:test';
import assert from 'node:assert/strict';
import { example, evaluate, authorize, defaults } from '../../../src/platform/security/approvals.mjs';
const ctx = { project: 'demo', stage: 'dev', now: 100000 };
test('approval binds target, time and consumption', () => {
  const { config, input } = example(ctx);
  assert.equal(evaluate(config, input, ctx).ok, true);
  input.receipt.target = 'other';
  assert.equal(evaluate(config, input, ctx).ok, false);
  assert.equal(evaluate(defaults(), {}, ctx).ok, false);
  assert.equal(evaluate(config, input, { ...ctx, now: NaN }).ok, false);
});
test('authorization awaits atomic consumption and audit', async () => {
  const { config, input } = example(ctx);
  await assert.rejects(authorize(config, input, ctx, {}));
  await assert.rejects(
    authorize(config, input, ctx, { consume: async () => ({ consumed: false, auditId: 'a' }) }),
  );
  assert.deepEqual(
    await authorize(config, input, ctx, { consume: async () => ({ consumed: true, auditId: 'a' }) }),
    { auditId: 'a' },
  );
});
