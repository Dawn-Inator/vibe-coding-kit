import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { networkFiles } from '../../src/onboarding/network.mjs';
import { machinePlan } from '../../src/onboarding/machines.mjs';
import { validate } from '../../src/topology/index.mjs';

const base = {
  profile: 'standard',
  scale: true,
  source: 'new',
  pool: 'shared',
  buildPool: 'dedicated',
  slots: 2,
  autoStop: false,
  topology: true,
  builds: [],
};
function generated(testing) {
  const config = { ...base, testing, machines: ['remote', 'hybrid'].includes(testing) ? 2 : 0 };
  return networkFiles(config, machinePlan(config));
}

test('scale topology preserves runner fixture edges in every testing mode', () => {
  for (const mode of ['off', 'local', 'remote', 'hybrid']) {
    const files = generated(mode);
    const model = files['network/topology.json'];
    assert.deepEqual(validate(model), [], mode);
    assert.equal(files['network/fleet.json'], undefined);
    assert.equal(files['network/aliyun.json'], undefined);
    const runners = model.nodes.filter((n) => n.role === 'runner');
    const fixtures = model.nodes.filter((n) => ['fixture-db', 'fixture-cache'].includes(n.id));
    if (mode === 'off') {
      assert.equal(runners.length, 0);
      assert.equal(fixtures.length, 0);
      continue;
    }
    assert.equal(fixtures.length, 2);
    for (const runner of runners)
      for (const fixture of fixtures) {
        const edges = model.edges.filter((e) => e.from === runner.id && e.to === fixture.id);
        assert.equal(edges.length, 1, `${mode} ${runner.id} ${fixture.id}`);
        assert.equal(edges[0].environment, 'local');
        assert.equal(edges[0].public, false);
        assert.equal(edges[0].port, fixture.id === 'fixture-db' ? 5432 : 6379);
      }
  }
});

test('orphan and missing fixture connections are rejected without relaxing production isolation', () => {
  const model = generated('hybrid')['network/topology.json'];
  const missing = structuredClone(model);
  const edge = missing.edges.find((e) => e.from.startsWith('configured-runner-') && e.to === 'fixture-db');
  missing.edges = missing.edges.filter((e) => e.id !== edge.id);
  assert.ok(validate(missing).some((e) => e.includes('missing runner fixture edge')));
  const orphan = structuredClone(model);
  const runners = new Set(orphan.nodes.filter((n) => n.role === 'runner').map((n) => n.id));
  orphan.nodes = orphan.nodes.filter((n) => !runners.has(n.id));
  orphan.edges = orphan.edges.filter((e) => !runners.has(e.from) && !runners.has(e.to));
  assert.ok(validate(orphan).some((e) => e.includes('orphan fixture')));
  const unsafe = structuredClone(model);
  const prod = unsafe.nodes.find((n) => n.environment === 'prod' && n.role === 'database');
  unsafe.edges.push({ ...edge, id: 'unsafe-production-access', to: prod.id, environment: 'prod' });
  assert.ok(validate(unsafe).some((e) => e.includes('execution hosts may not access')));
});

test('existing network templates remain valid', () => {
  for (const name of ['fleet', 'aliyun']) {
    const model = JSON.parse(
      readFileSync(new URL(`../../templates/delivery/network/${name}.json`, import.meta.url), 'utf8'),
    );
    assert.deepEqual(validate(model), [], name);
  }
});
