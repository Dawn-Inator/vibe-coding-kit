import test from 'node:test';
import assert from 'node:assert/strict';
import { createEstate, validateEstate } from '../../src/estate/model.mjs';

test('all profile defaults validate and map environments', () => {
  for (const profile of ['rapid', 'single', 'dual', 'standard', 'custom'])
    assert.deepEqual(validateEstate(createEstate({ profile })), []);
  assert.deepEqual(
    createEstate({ profile: 'single' }).stages.map((s) => s.id),
    ['prod'],
  );
  assert.deepEqual(
    createEstate({ profile: 'dual' }).stages.map((s) => s.id),
    ['dev', 'prod'],
  );
  assert.deepEqual(validateEstate(createEstate({ profile: 'standard', scale: true })), []);
});

test('reject overlap, overcommit, missing placement and unknown fields', () => {
  const model = createEstate({ profile: 'standard', scale: true });
  const prod = model.stages.find((s) => s.id === 'prod');
  prod.zones[1].cidr = prod.zones[0].cidr;
  prod.services[0].hosts = ['api-a'];
  prod.services[0].cpu = 999;
  prod.extra = true;
  assert.ok(validateEstate(model).some((e) => e.includes('properties')));
  delete prod.extra;
  const errors = validateEstate(model);
  assert.ok(errors.some((e) => e.includes('overlapping')));
  assert.ok(errors.some((e) => e.includes('capacity')));
  assert.ok(errors.some((e) => e.includes('two zones')));
});

test('reject dangling hosts and colliding ports', () => {
  const model = createEstate({ profile: 'single' });
  const stage = model.stages[0];
  stage.services.push({ ...stage.services[0], id: 'other', hosts: ['api-a', 'absent'] });
  const errors = validateEstate(model);
  assert.ok(errors.some((e) => e.includes('unknown host')));
  assert.ok(errors.some((e) => e.includes('port conflict')));
});

test('monitoring follows selected ops', () => {
  assert.equal(createEstate({ profile: 'standard', ops: [] }).monitoring, false);
  assert.equal(createEstate({ profile: 'rapid', ops: ['monitoring'] }).monitoring, true);
});

test('reject unsafe networks, identifiers, domain and candidate pool collisions', () => {
  const model = createEstate({ profile: 'standard' });
  model.stages[1].domain = model.stages[0].domain;
  model.stages[0].cidr = '8.0.0.0/16';
  model.stages[0].services.push({ ...model.stages[0].services[0], id: 'api-candidate', port: 8081 });
  model.stages[0].hosts[0].id = 'host-';
  const errors = validateEstate(model);
  assert.ok(errors.some((e) => e.includes('duplicate domain')));
  assert.ok(errors.some((e) => e.includes('CIDR')));
  assert.ok(errors.some((e) => e.includes('generated pool')));
  assert.ok(errors.some((e) => e.includes('invalid host')));
});

test('malformed model structures return errors', () => {
  for (const value of [null, {}, { ...createEstate({ profile: 'single' }), stages: [null] }])
    assert.ok(validateEstate(value).length);
});
