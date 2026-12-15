import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, validate } from '../../src/topology/index.mjs';

const kitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixture = (name) =>
  JSON.parse(fs.readFileSync(path.join(kitRoot, 'templates/delivery/network', name), 'utf8'));
const clone = (value) => structuredClone(value);
function project(t, model) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-topology-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.vibe-coding/delivery/network'), { recursive: true });
  fs.writeFileSync(path.join(root, '.vibe-coding/delivery/network/topology.json'), JSON.stringify(model));
  return root;
}

test('local and three environment layouts validate and render independent paths', async (t) => {
  for (const name of ['topology.json', 'aliyun.json']) {
    const model = fixture(name);
    assert.deepEqual(validate(model), []);
    const root = project(t, model);
    const plan = await run(root, 'plan');
    assert.equal(plan.ok, true);
    assert.equal(plan.mode, 'offline-preview');
    assert.equal(plan.matrix.length, model.edges.length);
    assert.match(plan.diagram, /--https:443-->/);
    const policy = await run(root, 'policy');
    assert.equal(policy.defaultPolicy, 'deny');
    assert.equal(policy.rules.length, model.edges.length);
  }
  const environments = new Set(fixture('aliyun.json').nodes.map((n) => n.environment));
  for (const name of ['dev', 'stg', 'prod']) assert.ok(environments.has(name));
});

test('readback comparison detects missing, unexpected and changed declarations', async (t) => {
  const desired = fixture('topology.json');
  const root = project(t, desired);
  const observed = clone(desired);
  observed.edges.shift();
  observed.nodes.find((n) => n.id === 'local-service').owner = 'other-team';
  observed.nodes.push({
    id: 'unknown',
    environment: 'local',
    role: 'worker',
    trust: 'application',
    public: false,
    owner: 'team',
  });
  fs.writeFileSync(path.join(root, 'observed.json'), JSON.stringify(observed));
  const result = await run(root, 'diff', { observed: 'observed.json' });
  assert.equal(result.ok, false);
  assert.ok(result.changes.some((c) => c.change === 'missing' && c.kind === 'edges'));
  assert.ok(result.changes.some((c) => c.change === 'changed' && c.id === 'local-service'));
  assert.ok(result.changes.some((c) => c.change === 'unexpected' && c.id === 'unknown'));
  fs.writeFileSync(path.join(root, 'observed.json'), JSON.stringify(desired));
  assert.deepEqual((await run(root, 'diff', { observed: 'observed.json' })).changes, []);
});

test('rejects cross environment, public data and execution host data access', () => {
  const model = fixture('aliyun.json');
  const edge = clone(model.edges.find((e) => e.id === 'dev-service-db'));
  edge.id = 'invalid-cross-env';
  edge.to = 'prod-db';
  model.edges.push(edge);
  model.nodes.find((n) => n.id === 'dev-db').public = true;
  const runnerEdge = clone(edge);
  runnerEdge.id = 'runner-data';
  runnerEdge.from = 'runner';
  runnerEdge.to = 'dev-db';
  model.edges.push(runnerEdge);
  const errors = validate(model).join('\n');
  assert.match(errors, /cross-environment/);
  assert.match(errors, /data services cannot be public/);
  assert.match(errors, /execution hosts may not access/);
});

test('rejects paths outside project and symlink redirection', async (t) => {
  const root = project(t, fixture('topology.json'));
  assert.equal((await run(root, 'check', { config: '../outside.json' })).ok, false);
  assert.equal((await run(root, 'check', { config: '/etc/passwd' })).ok, false);
  fs.symlinkSync(path.join(root, '.vibe-coding/delivery/network/topology.json'), path.join(root, 'link.json'));
  const result = await run(root, 'check', { config: 'link.json' });
  assert.equal(result.ok, false);
  assert.match(result.error, /Symlink/);
});

test('fleet declares distinct hosts, relay, fixtures, signing and per-environment origins', () => {
  const model = fixture('fleet.json');
  assert.deepEqual(validate(model), []);
  const ids = new Set(model.nodes.map((node) => node.id));
  for (const id of [
    'github-relay',
    'repo-mirror',
    'tool-mirror',
    'controller',
    'control-data',
    'light-runner',
    'heavy-runner',
    'load-runner',
    'android-builder',
    'macos-builder',
    'signing-boundary',
    'fixture-db',
    'fixture-cache',
    'egress',
    'observability',
    'dev-static',
    'stg-static',
    'prod-static',
    'dev-media',
    'stg-media',
    'prod-media',
  ]) {
    assert.ok(ids.has(id), `missing ${id}`);
  }
  for (const edge of model.edges) {
    assert.ok(edge.identity && edge.probe && edge.owner);
    assert.ok(ids.has(edge.from) && ids.has(edge.to));
  }
});

test('fleet rejects test hosts reaching production, signing or control data', () => {
  const base = fixture('fleet.json');
  for (const destination of ['prod-service', 'signing-boundary', 'controller', 'control-data']) {
    const model = clone(base);
    model.edges.push({
      id: `bad-${destination}`,
      from: 'light-runner',
      to: destination,
      environment: destination === 'prod-service' ? 'prod' : 'shared',
      protocol: 'https',
      port: 443,
      direction: 'outbound',
      public: false,
      identity: 'test',
      probe: 'test',
      owner: 'test',
    });
    assert.ok(
      validate(model).some((error) => /execution hosts may not access/.test(error)),
      destination,
    );
  }
});

test('fleet drift reports missing relay path and altered identity references', async (t) => {
  const model = fixture('fleet.json');
  const root = project(t, model);
  const observed = clone(model);
  observed.edges = observed.edges.filter((edge) => edge.id !== 'relay-repo');
  observed.edges.find((edge) => edge.id === 'release-signing-request').identity = 'unexpected-reference';
  fs.writeFileSync(path.join(root, 'observed.json'), JSON.stringify(observed));
  const result = await run(root, 'diff', { observed: 'observed.json' });
  assert.equal(result.ok, false);
  assert.ok(result.changes.some((entry) => entry.id === 'relay-repo' && entry.change === 'missing'));
  assert.ok(result.changes.some((entry) => entry.id === 'release-signing-request' && entry.change === 'changed'));
});

test('onboarding generates only chosen environment profiles and valid tailored views', async () => {
  const { networkFiles } = await import('../../src/onboarding/network.mjs');
  const config = {
    topology: true,
    testing: 'remote',
    machines: 2,
    slots: 2,
    pool: 'shared',
    source: 'existing',
    github: false,
    autoStop: false,
    builds: ['android'],
    buildPool: 'shared',
  };
  const machines = {
    pool: 'shared',
    hosts: [
      { id: 'test-one', environment: 'remote', physicalHost: 'host-one', slots: 2, modules: ['orders'] },
      { id: 'test-two', environment: 'remote', physicalHost: 'host-two', slots: 2, modules: ['stock'] },
    ],
    buildHosts: [
      { id: 'android-job', physicalHost: 'host-one', platforms: ['android'], shared: true, os: 'linux' },
    ],
  };
  for (const [profile, expected] of [
    ['rapid', ['dev', 'prod']],
    ['dual', ['dev', 'prod']],
    ['single', ['prod']],
    ['standard', ['dev', 'stg', 'prod']],
    ['custom', ['dev', 'stg', 'prod']],
  ]) {
    const views = networkFiles({ ...config, profile }, machines);
    assert.equal(views['network/fleet.json'], undefined);
    assert.equal(views['network/aliyun.json'], undefined);
    for (const name of ['network/topology.json']) {
      const model = views[name];
      assert.deepEqual(validate(model), [], name);
      assert.equal(model.project, 'project');
      assert.deepEqual(
        [
          ...new Set(model.nodes.map((n) => n.environment).filter((e) => ['dev', 'stg', 'prod'].includes(e))),
        ].sort(),
        expected.toSorted(),
      );
      assert.equal(model.nodes.filter((n) => n.role === 'runner').length, 2);
      const builders = model.nodes.filter((n) => n.role === 'builder');
      assert.equal(builders.length, 1);
      assert.equal(builders[0].physicalHost, 'host-one');
      assert.equal(builders[0].shared, true);
      assert.ok(!model.nodes.some((n) => n.id === 'github-relay'));
    }
  }
});

test('onboarding handles no testing, local sharing, relay selection and omitted topology', async () => {
  const { networkFiles } = await import('../../src/onboarding/network.mjs');
  const config = {
    profile: 'single',
    topology: true,
    testing: 'off',
    machines: 0,
    slots: 1,
    pool: 'shared',
    source: 'new',
    github: true,
    autoStop: false,
    builds: [],
    buildPool: 'shared',
  };
  const machines = { pool: 'shared', hosts: [], buildHosts: [] };
  const model = networkFiles(config, machines)['network/topology.json'];
  assert.deepEqual(validate(model), []);
  assert.equal(model.nodes.filter((n) => ['runner', 'builder'].includes(n.role)).length, 0);
  assert.ok(model.nodes.some((n) => n.id === 'github-relay'));
  assert.ok(!model.nodes.some((n) => n.id === 'fixture-db'));
  assert.deepEqual(networkFiles({ ...config, topology: false }, machines), {});
  const local = networkFiles(
    { ...config, testing: 'local' },
    {
      pool: 'shared',
      hosts: [{ id: 'local-runner', physicalHost: 'local-machine', environment: 'local', slots: 2 }],
      buildHosts: [
        { id: 'local-builder', physicalHost: 'local-machine', platforms: ['image'], shared: true, os: 'linux' },
      ],
    },
  )['network/topology.json'];
  assert.deepEqual(validate(local), []);
  assert.equal(local.nodes.find((n) => n.role === 'builder').environment, 'local');
  assert.equal(
    local.nodes.find((n) => n.role === 'builder').physicalHost,
    local.nodes.find((n) => n.role === 'runner').physicalHost,
  );
});
