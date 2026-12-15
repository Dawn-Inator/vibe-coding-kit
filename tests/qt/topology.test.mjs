import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupPlan } from '../../src/onboarding/plan.mjs';
import { run } from '../../src/topology/index.mjs';
import { stagesFor, branchLines } from '../../src/profiles.mjs';

test('profiles return detached stage and branch lists', () => {
  assert.deepEqual(stagesFor('scale'), stagesFor('standard'));
  assert.deepEqual(branchLines('scale'), branchLines('standard'));
  const stages = stagesFor('dual');
  stages.push('stg');
  assert.deepEqual(stagesFor('dual'), ['dev', 'prod']);
});

test('new setup uses one topology, missing legacy views resolve virtually', async () => {
  const plan = setupPlan({ profile: 'standard', testing: 'off', topology: true });
  const files = plan.files,
    prefix = '.vibe-coding/delivery/network/';
  assert.ok(files[prefix + 'topology.json']);
  assert.equal(files[prefix + 'fleet.json'], undefined);
  assert.equal(files[prefix + 'aliyun.json'], undefined);
  const root = mkdtempSync(join(tmpdir(), 'qt-topology-'));
  try {
    mkdirSync(join(root, prefix), { recursive: true });
    writeFileSync(join(root, prefix, 'topology.json'), JSON.stringify(files[prefix + 'topology.json']));
    assert.equal((await run(root, 'check', { config: prefix + 'fleet.json' })).ok, true);
    writeFileSync(join(root, prefix, 'fleet.json'), '{}');
    assert.equal((await run(root, 'check', { config: prefix + 'fleet.json' })).ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('exclusive pool generated for onboarding and runner is accepted by schema enums', () => {
  const plan = setupPlan({ profile: 'standard', testing: 'local', topology: true, pool: 'exclusive', slots: 1 });
  const topology = plan.files['.vibe-coding/delivery/network/topology.json'];
  const schema = JSON.parse(readFileSync(new URL('../../schemas/delivery-network.schema.json', import.meta.url), 'utf8'));
  assert.equal(topology.onboarding.pool, 'exclusive');
  assert.ok(schema.properties.onboarding.properties.pool.enum.includes(topology.onboarding.pool));
  const runner = topology.nodes.find((node) => node.role === 'runner');
  assert.equal(runner.pool, 'exclusive');
  assert.ok(schema.$defs.node.properties.pool.enum.includes(runner.pool));
});

test('project application targets identifiers and leaves business strings alone', async () => {
  const {applyProject,checkProject}=await import('../../src/onboarding/project.mjs');
  const machines={hosts:[{projects:['project']}],pool:{hosts:[{projects:['project']}]}};
  const files={'.vibe-coding/delivery/quality.json':{project:'demo',modules:[{id:'project'}]},'.vibe-coding/delivery/network/topology.json':{project:'project'},'.vibe-coding/delivery/pool.json':{hosts:[{projects:['project']}]},'custom.json':{project:'business'}};
  applyProject(files,machines,{projectId:'acme'});
  assert.equal(files['.vibe-coding/delivery/quality.json'].project,'acme');assert.equal(files['.vibe-coding/delivery/quality.json'].modules[0].id,'project');assert.equal(files['custom.json'].project,'business');assert.deepEqual(machines.hosts[0].projects,['acme']);
  const root=mkdtempSync(join(tmpdir(),'project-check-'));try {mkdirSync(join(root,'.vibe-coding/delivery'),{recursive:true});writeFileSync(join(root,'.vibe-coding/delivery/quality.json'),JSON.stringify({project:'demo'}));const state={onboarding:{projectId:'acme'},components:['quality'],files:{'.vibe-coding/delivery/quality.json':'hash'}};assert.match((await checkProject(root,state))[0],/differs/);assert.deepEqual(await checkProject(root,{components:['quality'],files:state.files}),[]);}finally{rmSync(root,{recursive:true,force:true});}
});

test('new remote inventory leaves health to the dynamic state store', () => {
  const plan = setupPlan({profile:'standard', testing:'remote', machines:1, topology:true});
  const inventory = plan.files['.vibe-coding/delivery/machine-plan.json'];
  const pool = plan.files['.vibe-coding/delivery/pool.json'];
  for (const host of [...inventory.hosts, ...pool.hosts]) {
    if (host.environment === 'remote') assert.equal(Object.hasOwn(host, 'health'), false);
  }
  assert.match(inventory.notes.join('\n'), /KIT_POOL_STATE_DIRECTORY/);
  assert.match(plan.files['.vibe-coding/delivery/ONBOARDING.md'], /delivery pool refresh --host ID/);
  assert.match(plan.files['.vibe-coding/delivery/ONBOARDING.md'], /不调度/);
});
