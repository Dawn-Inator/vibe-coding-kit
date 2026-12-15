import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validate, example, evaluate, execute } from '../../../src/platform/publishing/backend.mjs';
const ctx = { stage: 'dev', revision: 'abc', now: 1000000 };
test('example passes and unbound defaults fail', () => {
  const e = example(ctx);
  assert.deepEqual(validate(e.config), []);
  assert.equal(evaluate(e.config, e.input, ctx).ok, true);
  assert.equal(evaluate(defaults(ctx), e.input, ctx).ok, false);
});
test('stale and wrong revision fail', () => {
  const e = example(ctx);
  e.input.revision = 'other';
  e.input.observedAt = 0;
  assert.equal(evaluate(e.config, e.input, ctx).ok, false);
});

test('preview does not call adapters and apply requires authorization', async () => {
  const c = { ...defaults(ctx), target: 'site' };
  assert.equal((await execute(c, ctx, {})).preview, true);
  const releaseCtx = { ...ctx, project: 'p', revision: 'a'.repeat(40) };
  const calls = [];
  const adapters = Object.fromEntries(
    ['preflight', 'acquire', 'deploy', 'readback', 'rollback', 'release'].map((k) => [
      k,
      async () => {
        calls.push(k);
        return true;
      },
    ]),
  );
  adapters.authorize = async () => false;
  await assert.rejects(
    execute(c, releaseCtx, adapters, { apply: true, artifactSha256: 'b'.repeat(64) }),
    /Authorization/,
  );
  assert.deepEqual(calls, []);
});
test('verified deployment with unlock error never rolls back', async () => {
  const releaseCtx = { ...ctx, project: 'p', revision: 'a'.repeat(40) };
  const c = { ...defaults(ctx), target: 'site' };
  const calls = [];
  const adapters = {
    authorize: async () => true,
    preflight: async () => true,
    acquire: async () => 'lease',
    deploy: async (step) => {
      calls.push(step);
      return {};
    },
    readback: async (step) => ({
      ...example(releaseCtx).input,
      ...step,
      observedAt: releaseCtx.now,
      status: 'ok',
    }),
    rollback: async () => {
      calls.push('rollback');
      return true;
    },
    release: async () => {
      throw new Error('unlock');
    },
  };
  await assert.rejects(
    execute(c, releaseCtx, adapters, { apply: true, artifactSha256: 'b'.repeat(64) }),
    /lock release failed/,
  );
  assert.equal(calls.includes('rollback'), false);
});
test('bad phase readback invokes rollback', async () => {
  const releaseCtx = { ...ctx, project: 'p', revision: 'a'.repeat(40) };
  const c = { ...defaults(ctx), target: 'site' };
  let rolledBack = false;
  const adapters = {
    authorize: async () => true,
    preflight: async () => true,
    acquire: async () => 'lease',
    deploy: async () => ({}),
    readback: async () => ({}),
    rollback: async () => {
      rolledBack = true;
      return true;
    },
    release: async () => {},
  };
  await assert.rejects(
    execute(c, releaseCtx, adapters, { apply: true, artifactSha256: 'b'.repeat(64) }),
    /Release failed/,
  );
  assert.equal(rolledBack, true);
});
