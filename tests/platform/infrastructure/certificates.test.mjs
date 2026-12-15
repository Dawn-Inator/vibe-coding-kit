import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { example, evaluate, execute } from '../../../src/platform/infrastructure/certificates.mjs';
const ctx = { now: 1000, project: 'demo', stage: 'dev' };
test('evaluates evidence and restores binding after failed switch', async () => {
  const { config, input } = example(ctx);
  assert.equal(evaluate(config, input, ctx).ok, true);
  assert.equal(evaluate(config, {}, ctx).ok, false);
  const bound = [];
  const adapter = {
    clock: () => ctx.now,
    authorize: async () => true,
    readBinding: async () => ({ certificateId: 'old' }),
    issue: async () => ({ certificateId: 'new' }),
    inspectCertificate: async (id) => ({
      status: 'issued',
      domains: ['example.test'],
      expiresAt: ctx.now + (id === 'old' ? 1000 : 5184000000),
    }),
    bind: async (_, id) => bound.push(id),
    waitForBinding: async (_, id) => ({ certificateId: id === 'new' ? 'wrong' : id }),
  };
  await assert.rejects(
    execute(
      config,
      { kind: 'alb', id: 'listener-example', execute: true, project: 'demo', stage: 'dev' },
      adapter,
      ctx,
    ),
    /restored/,
  );
  assert.deepEqual(bound, ['new', 'old']);
});

test('valid certificate does not trigger issuance', async () => {
  const { config } = example(ctx);
  let issued = false;
  const adapter = {
    clock: () => ctx.now,
    authorize: async () => true,
    readBinding: async () => ({ certificateId: 'old' }),
    inspectCertificate: async () => ({
      status: 'issued',
      domains: ['example.test'],
      expiresAt: ctx.now + 5184000000,
    }),
    issue: async () => {
      issued = true;
    },
  };
  const result = await execute(
    config,
    { kind: 'alb', id: 'listener-example', execute: true, project: 'demo', stage: 'dev' },
    adapter,
    ctx,
  );
  assert.equal(result.changed, false);
  assert.equal(issued, false);
});

test('renewal uses current execution clock', async () => {
  const { config } = example(ctx);
  let issued = false;
  const adapter = {
    clock: () => ctx.now + 10000,
    authorize: async () => true,
    readBinding: async () => ({ certificateId: 'old' }),
    inspectCertificate: async (id) => ({
      status: 'issued',
      domains: ['example.test'],
      expiresAt: ctx.now + (id === 'old' ? config.renewBeforeMs + 5000 : 5184000000),
    }),
    issue: async () => {
      issued = true;
      return { certificateId: 'new' };
    },
    bind: async () => {},
    waitForBinding: async (_, id) => ({ certificateId: id }),
  };
  await execute(
    config,
    { kind: 'alb', id: 'listener-example', execute: true, project: 'demo', stage: 'dev' },
    adapter,
    ctx,
  );
  assert.equal(issued, true);
});
