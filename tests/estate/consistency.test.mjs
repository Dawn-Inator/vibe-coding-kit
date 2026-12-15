import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
  realpathSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { setupPlan } from '../../src/onboarding/plan.mjs';
import { checkConsistency } from '../../src/estate/consistency.mjs';
const dir = () => mkdtempSync(join(realpathSync(tmpdir()), 'estate-consistency-'));
function fixture(root) {
  const p = setupPlan({ profile: 'standard', testing: 'local', topology: true, ops: ['monitoring'] });
  for (const [path, value] of Object.entries(p.files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, JSON.stringify(value));
  }
  const model = structuredClone(p.files['.vibe-coding/delivery/estate.json']);
  model.monitoring = true;
  return model;
}
test('offline model without installation', () => {
  const root = dir();
  try {
    assert.deepEqual(checkConsistency(root, {}), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('installed choices and network drift', () => {
  const root = dir();
  try {
    const model = fixture(root);
    assert.deepEqual(checkConsistency(root, model), []);
    model.tier = 'rapid';
    assert.ok(checkConsistency(root, model).some((x) => x.includes('tier')));
    model.tier = 'standard';
    const path = join(root, '.vibe-coding/delivery/network/fleet.json');
    const data = JSON.parse(readFileSync(path));
    data.nodes = data.nodes.filter((x) => x.id !== 'dev-service');
    writeFileSync(path, JSON.stringify(data));
    assert.ok(checkConsistency(root, model).some((x) => x.includes('fleet')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('missing fixtures and symlinks fail closed', () => {
  const root = dir();
  try {
    const model = fixture(root);
    const path = join(root, '.vibe-coding/delivery/network/fleet.json');
    rmSync(path);
    symlinkSync('/tmp/nonexistent', path);
    assert.ok(checkConsistency(root, model).some((x) => x.includes('symlink')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('real delivery setup: hybrid builders and monitoring', async (t) => {
  const { run } = await import('../../src/delivery/index.mjs');
  const root = mkdtempSync(join(tmpdir(), 'estate-real-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = await run(root, 'setup', {
    profile: 'standard',
    testing: 'hybrid',
    machines: 2,
    builds: 'android,ios',
    topology: true,
    ops: 'monitoring',
    confirm: 'yes',
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const base = join(root, '.vibe-coding/delivery');
  const model = JSON.parse(readFileSync(join(base, 'estate.json'), 'utf8'));
  assert.deepEqual(checkConsistency(root, model), []);
  for (const name of ['topology', 'aliyun', 'fleet']) {
    const path = join(base, 'network', `${name}.json`),
      net = JSON.parse(readFileSync(path, 'utf8'));
    net.edges = net.edges.filter((e) => !(e.to === 'fixture-db' && e.from.startsWith('configured-runner-')));
    writeFileSync(path, JSON.stringify(net));
  }
  assert.ok(checkConsistency(root, model).some((e) => e.includes('fixture edge')));
});
test('installed setup requires onboarding file', () => {
  const root = dir();
  try {
    const model = fixture(root),
      base = join(root, '.vibe-coding/delivery');
    writeFileSync(join(base, 'install.json'), JSON.stringify({ onboarding: { profile: 'standard' } }));
    rmSync(join(base, 'onboarding.json'));
    assert.ok(checkConsistency(root, model).some((e) => e.includes('missing:')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('network placeholder inherits customized project; explicit project must match', () => {
  const root = dir();
  try {
    const model = fixture(root);
    model.project = 'my-project';
    assert.deepEqual(checkConsistency(root, model), []);
    const p = join(root, '.vibe-coding/delivery/network/fleet.json');
    const n = JSON.parse(readFileSync(p));
    n.project = 'other-project';
    writeFileSync(p, JSON.stringify(n));
    assert.ok(checkConsistency(root, model).some((x) => x.includes('project differs')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('checks security fields and actual monitoring module', () => {
  const root = dir();
  try {
    const model = fixture(root),
      base = join(root, '.vibe-coding/delivery');
    const p = join(base, 'network/fleet.json');
    const n = JSON.parse(readFileSync(p));
    n.nodes[0].owner = 'different-owner';
    writeFileSync(p, JSON.stringify(n));
    assert.ok(checkConsistency(root, model).some((x) => x.includes('inventory differs')));
    const op = join(base, 'ops.json'),
      data = JSON.parse(readFileSync(op));
    delete data.modules.monitoring;
    writeFileSync(op, JSON.stringify(data));
    assert.ok(checkConsistency(root, model).some((x) => x.includes('ops modules')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('install onboarding mismatch and non-regular files are rejected', () => {
  const root = dir();
  try {
    const model = fixture(root),
      base = join(root, '.vibe-coding/delivery');
    const config = JSON.parse(readFileSync(join(base, 'onboarding.json')));
    config.machines = 99;
    writeFileSync(join(base, 'install.json'), JSON.stringify({ onboarding: config }));
    assert.ok(checkConsistency(root, model).some((x) => x.includes('onboarding differs')));
    const p = join(base, 'network/fleet.json');
    rmSync(p);
    mkdirSync(p);
    assert.ok(checkConsistency(root, model).some((x) => x.includes('not a regular file')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
