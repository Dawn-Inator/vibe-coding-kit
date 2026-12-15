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
