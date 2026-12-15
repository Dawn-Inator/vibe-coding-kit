import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createEstate } from '../../src/estate/model.mjs';
import { planCutover, executeCutover } from '../../src/estate/cutover.mjs';
const model = createEstate({ profile: 'standard', scale: true });
const prod = model.stages.find((s) => s.id === 'prod');
prod.hosts.push({ ...prod.hosts[0], id: 'api-c' });
prod.services[0].hosts.push('api-c');
const sha = 'a'.repeat(40);
const request = {
  stage: 'prod',
  service: 'api',
  source: 'api-a',
  target: 'api-c',
  revision: sha,
  strategy: 'canary',
  steps: [10, 100],
};
const initial = { version: '1', weights: { 'api-a': 50, 'api-b': 50, 'api-c': 0 } };
function mock() {
  let state = structuredClone(initial),
    version = 1,
    drained = false;
  return {
    authorize: async () => true,
    withLease: async (_, fn) => fn({ token: 'lease' }),
    readTraffic: async () => structuredClone(state),
    health: async () => ({ healthy: true, target: 'api-c', revision: sha }),
    writeTraffic: async (_, expected, desired) => {
      assert.deepEqual(state, expected);
      state = { version: String(++version), weights: structuredClone(desired.weights) };
    },
    drain: async () => {
      drained = true;
    },
    readDrain: async () => ({ source: 'api-a', drained }),
    get state() {
      return state;
    },
  };
}
test('preview and approved staged cutover', async () => {
  const adapter = mock(),
    plan = planCutover(model, request, initial);
  assert.equal((await executeCutover(model, request, initial, adapter)).mode, 'preview');
  const result = await executeCutover(
    model,
    { ...request, execute: true, approvedDigest: plan.digest },
    initial,
    adapter,
  );
  assert.equal(result.ok, true);
  assert.equal(adapter.state.weights['api-c'], 50);
});
test('digest binds traffic and health failure rolls back', async () => {
  const adapter = mock(),
    plan = planCutover(model, request, initial);
  let checks = 0;
  adapter.health = async () => ({ healthy: ++checks < 2, target: 'api-c', revision: sha });
  const result = await executeCutover(
    model,
    { ...request, execute: true, approvedDigest: plan.digest },
    initial,
    adapter,
  );
  assert.equal(result.ok, false);
  assert.equal(result.rollback, 'verified');
  assert.deepEqual(adapter.state.weights, initial.weights);
  await assert.rejects(
    executeCutover(
      model,
      { ...request, revision: 'b'.repeat(40), execute: true, approvedDigest: plan.digest },
      initial,
      adapter,
    ),
  );
});
test('uncertain write is read back and never retried blindly', async () => {
  const adapter = mock(),
    original = adapter.writeTraffic;
  let writes = 0;
  adapter.writeTraffic = async (...args) => {
    writes++;
    await original(...args);
    if (writes === 1) throw new Error('timeout');
  };
  const plan = planCutover(model, request, initial);
  const result = await executeCutover(
    model,
    { ...request, execute: true, approvedDigest: plan.digest },
    initial,
    adapter,
  );
  assert.equal(result.ok, false);
  assert.equal(result.rollback, 'reconciliation-required');
  assert.equal(writes, 1);
  assert.equal(result.evidence[1].type, 'write-uncertain-observed');
});

test('drain failure never restores traffic to possibly drained host', async () => {
  const adapter = mock();
  let writes = 0;
  const original = adapter.writeTraffic;
  adapter.writeTraffic = async (...args) => {
    writes++;
    return original(...args);
  };
  adapter.drain = async () => {
    throw new Error('timeout');
  };
  const plan = planCutover(model, request, initial);
  const result = await executeCutover(
    model,
    { ...request, execute: true, approvedDigest: plan.digest },
    initial,
    adapter,
  );
  assert.equal(result.rollback, 'reconciliation-required');
  assert.equal(writes, 2);
  assert.equal(adapter.state.weights['api-a'], 0);
});
test('rejects unsafe placements and ineffective canary steps', () => {
  assert.throws(() => planCutover(model, { ...request, target: 'api-b' }, initial));
  assert.throws(() =>
    planCutover(
      model,
      { ...request, steps: [1, 100] },
      { version: '1', weights: { 'api-a': 1, 'api-b': 99, 'api-c': 0 } },
    ),
  );
  assert.throws(() => planCutover(model, { ...request, steps: [100] }, initial));
});
test('approval binds model and immutable intent', async () => {
  const plan = planCutover(model, request, initial);
  const adapter = mock();
  adapter.authorize = async (_, intent) => {
    assert.equal(Object.isFrozen(intent), true);
    return true;
  };
  const changed = structuredClone(model);
  changed.project = 'other';
  await assert.rejects(
    executeCutover(changed, { ...request, execute: true, approvedDigest: plan.digest }, initial, adapter),
  );
});

test('rejects unrelated traffic host and incomplete adapters before writing', async () => {
  const altered = structuredClone(model);
  const prod = altered.stages.find((s) => s.id === 'prod');
  prod.hosts.push({ ...prod.hosts.find((h) => h.id === 'api-b'), id: 'unrelated' });
  assert.throws(
    () =>
      planCutover(altered, request, { version: '1', weights: { 'api-a': 50, 'api-c': 0, unrelated: 50 } }),
    /outside service/,
  );
  assert.throws(() => planCutover(model, { ...request, source: new String('api-a') }, initial));
  const adapter = mock();
  let writes = 0;
  adapter.writeTraffic = async () => {
    writes++;
  };
  delete adapter.readDrain;
  const plan = planCutover(model, request, initial);
  await assert.rejects(
    executeCutover(model, { ...request, execute: true, approvedDigest: plan.digest }, initial, adapter),
    /readDrain/,
  );
  assert.equal(writes, 0);
});
