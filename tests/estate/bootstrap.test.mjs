import test from 'node:test';
import assert from 'node:assert/strict';
import { createEstate } from '../../src/estate/model.mjs';
import { planBootstrap, applyBootstrap, bootstrapStateDigest } from '../../src/estate/bootstrap.mjs';
const revision = 'a'.repeat(40);
function fixture() {
  const model = createEstate({ profile: 'standard', ops: ['monitoring'] });
  for (const stage of model.stages) stage.domain = `${stage.id}.example.com`;
  const state = Object.fromEntries(
    ['network', 'data', 'hosts', 'runtime', 'monitoring'].map((x) => [x, { version: 0 }]),
  );
  const operations = Object.keys(state).map((phase) => ({
    id: phase,
    phase,
    target: `${phase}-target`,
    zoneId: 'cn-zone-1',
    action: 'create',
    expectedStateDigest: bootstrapStateDigest(state[phase]),
    desired: { version: 1 },
  }));
  let writes = 0,
    locks = 0;
  const adapter = {
    authorize: async () => true,
    resolve: async () => ({ estimatedCost: 10, operations }),
    lock: async () => {
      locks++;
      return 'lock';
    },
    unlock: async () => {
      locks--;
    },
    read: async (op) => state[op.id],
    apply: async (op) => {
      writes++;
      state[op.id] = op.desired;
      return { status: 'applied' };
    },
  };
  return {
    model,
    adapter,
    state,
    operations,
    get writes() {
      return writes;
    },
    get locks() {
      return locks;
    },
  };
}
const approve = (p) => ({ approved: true, digest: p.digest, revision, costCeiling: 20 });
test('preview, approve, ordered apply and readback', async () => {
  const f = fixture();
  const p = await planBootstrap(f.model, 'dev', { revision, costCeiling: 20 }, f.adapter);
  assert.equal(f.writes, 0);
  assert.equal((await applyBootstrap(p, approve(p), f.adapter)).ok, true);
  assert.equal(f.writes, 5);
  assert.equal(f.locks, 0);
});
test('approval, stale state and uncertain writes stop', async () => {
  const f = fixture();
  const p = await planBootstrap(f.model, 'dev', { revision, costCeiling: 20 }, f.adapter);
  await assert.rejects(applyBootstrap(p, { ...approve(p), digest: 'bad' }, f.adapter));
  f.state.data = { version: 2 };
  await assert.rejects(applyBootstrap(p, approve(p), f.adapter), /drift/);
  assert.equal(f.writes, 0);
  f.state.data = { version: 0 };
  f.adapter.apply = async () => {
    throw Error('unknown');
  };
  assert.equal((await applyBootstrap(p, approve(p), f.adapter)).status, 'uncertain');
  assert.equal(f.locks, 0);
});
test('reject demonstration domain, placeholders and overspend', async () => {
  const f = fixture();
  f.model.stages[0].domain = 'dev.example.invalid';
  await assert.rejects(planBootstrap(f.model, 'dev', { revision, costCeiling: 20 }, f.adapter));
  f.model.stages[0].domain = 'dev.example.com';
  f.operations[0].zoneId = '<zone>';
  await assert.rejects(planBootstrap(f.model, 'dev', { revision, costCeiling: 20 }, f.adapter));
  f.operations[0].zoneId = 'zone-1';
  await assert.rejects(planBootstrap(f.model, 'dev', { revision, costCeiling: 1 }, f.adapter));
});

test('valid provider vswitch fields, scope and authoritative approval', async () => {
  const f = fixture();
  f.operations[0].desired = { vswitch: 'vsw-1', switch_id: 'vsw-1' };
  let seen;
  const read = f.adapter.read;
  f.adapter.read = async (op, scope) => {
    seen = scope;
    return read(op);
  };
  const p = await planBootstrap(f.model, 'dev', { revision, costCeiling: 20 }, f.adapter);
  assert.equal(p.plan.modelDigest, bootstrapStateDigest(f.model));
  f.adapter.authorize = async () => false;
  await assert.rejects(applyBootstrap(p, approve(p), f.adapter), /authorization/);
  assert.equal(f.locks, 0);
  f.adapter.authorize = async ({ digest, plan, project, stage, revision: rev }) =>
    digest === p.digest &&
    plan.modelDigest === bootstrapStateDigest(f.model) &&
    project === 'project' &&
    stage === 'dev' &&
    rev === revision;
  assert.equal((await applyBootstrap(p, approve(p), f.adapter)).ok, true);
  assert.deepEqual(seen, { project: 'project', stage: 'dev', revision });
});
test('rejects invalid revision, empty desired and missing expected state', async () => {
  const f = fixture();
  await assert.rejects(
    planBootstrap(f.model, 'dev', { revision: 'a'.repeat(41), costCeiling: 20 }, f.adapter),
  );
  f.operations[0].desired = {};
  await assert.rejects(planBootstrap(f.model, 'dev', { revision, costCeiling: 20 }, f.adapter));
  f.operations[0].desired = { version: 1 };
  f.operations[0].expectedStateDigest = '';
  await assert.rejects(planBootstrap(f.model, 'dev', { revision, costCeiling: 20 }, f.adapter));
});
