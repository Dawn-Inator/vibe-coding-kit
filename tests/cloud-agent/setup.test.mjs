import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../src/delivery/index.mjs';
import { normalizeSetup } from '../../src/onboarding/choices.mjs';

test('Cloud Agent is opt-in and can be enabled with testing off', async () => {
  assert.equal(normalizeSetup({ profile: 'rapid' }).cloudAgent, undefined);
  assert.equal(normalizeSetup({ profile: 'rapid', cloudAgent: 'yes' }).cloudAgent, true);
  assert.throws(() => normalizeSetup({ profile: 'rapid', cloudAgent: 'maybe' }));
  const root = mkdtempSync(join(tmpdir(), 'cloud-agent-setup-'));
  try {
    const result = await run(root, 'setup', {
      profile: 'rapid',
      testing: 'off',
      cloudAgent: 'yes',
      confirm: 'yes',
    });
    assert.equal(result.ok, true);
    assert.ok(result.components.includes('cloud-agent'));
    const path = '.vibe-coding/delivery/cloud-agent.json';
    const original = JSON.parse(readFileSync(join(root, path)));
    writeFileSync(join(root, path), JSON.stringify(original, null, 4));
    const off = await run(root, 'setup', { cloudAgent: 'no', confirm: 'yes' });
    assert.equal(off.ok, true);
    assert.ok(!off.components.includes('cloud-agent'));
    const on = await run(root, 'setup', { cloudAgent: 'yes', confirm: 'yes' });
    assert.equal(on.ok, true);
    assert.ok(on.customized.includes(path));
    assert.deepEqual(JSON.parse(readFileSync(join(root, path))), original);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('existing direct installs can enable and disable Cloud Agent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cloud-agent-legacy-'));
  try {
    await run(root, 'init', { components: 'quality' });
    await assert.rejects(
      run(root, 'setup', { cloudAgent: 'yes', confirm: 'maybe' }),
      /confirm must be yes or no/,
    );
    assert.ok(
      (await run(root, 'setup', { cloudAgent: 'yes', confirm: 'yes' })).components.includes('cloud-agent'),
    );
    assert.ok(
      !(await run(root, 'setup', { cloudAgent: 'no', confirm: 'yes' })).components.includes('cloud-agent'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor accepts valid customized project and rejects invalid project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cloud-agent-doctor-'));
  try {
    await run(root, 'setup', { profile: 'rapid', cloudAgent: 'yes', confirm: 'yes' });
    const path = join(root, '.vibe-coding/delivery/cloud-agent.json');
    const valid = JSON.parse(readFileSync(path));
    valid.project = 'custom-project';
    writeFileSync(path, JSON.stringify(valid));
    const report = await run(root, 'doctor');
    assert.ok(report.customized.includes('.vibe-coding/delivery/cloud-agent.json'));
    assert.ok(!report.problems.some((p) => p.includes('cloud-agent.json')));
    valid.operations = ['invalid-operation'];
    writeFileSync(path, JSON.stringify(valid));
    assert.ok((await run(root, 'doctor')).problems.some((p) => p.includes('cloud-agent.json: invalid')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('explicit project IDs bind all enabled components and ignore disabled components', async () => {
  const root=mkdtempSync(join(tmpdir(),'cloud-agent-id-'));
  try {
    await run(root,'setup',{profile:'rapid',cloudAgent:'yes',projectId:'my-project',confirm:'yes'});
    const path=join(root,'.vibe-coding/delivery/cloud-agent.json');
    const data=JSON.parse(readFileSync(path));
    assert.equal(data.project,'my-project');
    data.project='other-project'; writeFileSync(path,JSON.stringify(data));
    assert.ok((await run(root,'doctor')).problems.some(p=>p.includes('project differs')));
    const disabled=await run(root,'setup',{cloudAgent:'no',confirm:'yes'});assert.equal(disabled.ok,true);
    assert.ok(!(await run(root,'doctor')).problems.some(p=>p.includes('cloud-agent.json')));
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('legacy setup without project ID detects different enabled component IDs',async()=>{const root=mkdtempSync(join(tmpdir(),'cloud-agent-cross-'));try{await run(root,'setup',{profile:'rapid',testing:'local',cloudAgent:'yes',confirm:'yes'});const path=join(root,'.vibe-coding/delivery/cloud-agent.json');const data=JSON.parse(readFileSync(path));data.project='other-project';writeFileSync(path,JSON.stringify(data));assert.ok((await run(root,'doctor')).problems.some(p=>p.includes('project differs')));}finally{rmSync(root,{recursive:true,force:true});}});
