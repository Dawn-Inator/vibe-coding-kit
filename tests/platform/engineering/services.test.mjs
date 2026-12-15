import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaults,
  validate,
  evaluate,
  example,
  route,
  lifecycle,
  authenticatedRoute,
} from '../../../src/platform/engineering/services.mjs';
test('service evidence and routing isolation', () => {
  const { config, input } = example();
  assert.deepEqual(validate(config), []);
  assert.equal(evaluate(config, input).ok, true);
  assert.equal(evaluate(defaults(), {}).ok, false);
  assert.equal(evaluate(config, {}).ok, false);
  assert.deepEqual(route(config, '/api/item', 'gateway'), { service: 'api' });
  assert.equal(route(config, '/apix', 'gateway'), null);
  assert.equal(route(config, '/api', 'stranger'), null);
  assert.equal(lifecycle('ready', 'stop'), 'draining');
  assert.equal(lifecycle('draining', 'drained'), 'stopped');
});

test('authenticated route rejects invalid identity claims', async () => {
  const { config } = example();
  const claims = { iss: 'issuer', aud: 'gateway', stage: 'dev', sub: 'gateway', exp: 20 };
  const options = {
    verifyIdentity: async () => claims,
    issuer: 'issuer',
    audience: 'gateway',
    stage: 'dev',
    now: 10000,
  };
  assert.deepEqual(await authenticatedRoute(config, '/api', 'token', options), { service: 'api' });
  for (const patch of [
    { iss: 'other' },
    { aud: 'other' },
    { stage: 'prod' },
    { exp: 10 },
    { sub: 'stranger' },
    { nbf: 11 },
  ])
    assert.equal(
      await authenticatedRoute(config, '/api', 'token', {
        ...options,
        verifyIdentity: async () => ({ ...claims, ...patch }),
      }),
      null,
    );
  assert.equal(
    await authenticatedRoute(config, '/api', 'token', {
      ...options,
      verifyIdentity: async () => {
        throw new Error('bad signature');
      },
    }),
    null,
  );
  assert.equal(await authenticatedRoute(config, '/api', claims, {}), null);
});
