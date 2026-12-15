import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, eligibleHosts, run } from '../../src/pool/index.mjs';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../templates/delivery/pool');
function setup(t, config) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-pool-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.vibe-coding/delivery');
  fs.mkdirSync(dir, { recursive: true });
  if (config) fs.writeFileSync(path.join(dir, 'pool.json'), JSON.stringify(config));
  return root;
}
const task = (module, overrides = {}) => ({
  project: 'demo',
  module,
  task: 'unit',
  runId: 'run-one',
  requires: ['node'],
  ...overrides,
});
function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function host(id, module, extra = {}) {
  return {
    id,
    environment: 'local',
    capabilities: ['node'],
    slots: 1,
    resources: { cpu: 1, memoryMb: 100, db: 0, diskMb: 100 },
    projects: ['demo'],
    modules: [module],
    ...extra,
  };
}

test('all three layouts preserve module eligibility', (t) => {
  for (const mode of ['shared', 'dedicated', 'mixed']) {
    const config = JSON.parse(fs.readFileSync(path.join(source, `${mode}.json`)));
    const root = setup(t, config);
    for (const module of ['orders', 'stock', 'client'])
      assert.ok(eligibleHosts(root, { pool: mode, project: 'demo', module, requires: ['node'] }).length);
    assert.equal(
      eligibleHosts(root, { pool: mode, project: 'other', module: 'orders', requires: ['node'] }).length,
      0,
    );
    assert.throws(() => createPool(root, { pool: mode === 'shared' ? 'dedicated' : 'shared' }));
  }
});

test('bounded capacity, waiting, queued cancellation, and release', async (t) => {
  const root = setup(t, { version: 1, mode: 'shared', hosts: [host('one', 'orders')] });
  const pool = createPool(root);
  const gate = deferred();
  const entered = deferred();
  const first = pool.schedule(task('orders'), async () => {
    entered.resolve();
    await gate.promise;
    return 1;
  });
  await entered.promise;
  const controller = new AbortController();
  let reason;
  const second = pool.schedule(
    task('orders', { signal: controller.signal }),
    () => 2,
    (r) => {
      reason = r;
    },
  );
  assert.match(reason, /Waiting for capacity/);
  controller.abort();
  await assert.rejects(second, /Cancelled/);
  assert.equal(pool.status().waiting.length, 0);
  gate.resolve();
  assert.equal(await first, 1);
  assert.equal(await pool.schedule(task('orders'), () => 3), 3);
});

test('round robin does not starve a third continuously queued module', async (t) => {
  const shared = host('one', 'orders', { modules: ['orders', 'stock', 'client'] });
  const pool = createPool(setup(t, { version: 1, mode: 'shared', hosts: [shared] }));
  const gate = deferred(),
    entered = deferred(),
    order = [];
  const running = pool.schedule(task('orders'), async () => {
    entered.resolve();
    await gate.promise;
  });
  await entered.promise;
  const jobs = ['orders', 'stock', 'client', 'orders', 'stock', 'client'].map((m) =>
    pool.schedule(task(m), () => {
      order.push(m);
    }),
  );
  gate.resolve();
  await running;
  await Promise.all(jobs);
  assert.deepEqual(order.slice(0, 3), ['stock', 'client', 'orders']);
});

test('runner identities share a physical host budget', async (t) => {
  const budget = {
    physicalHost: 'box',
    physicalSlots: 1,
    physicalResources: { cpu: 1, memoryMb: 100, db: 0, diskMb: 100 },
  };
  const pool = createPool(
    setup(t, {
      version: 1,
      mode: 'dedicated',
      hosts: [host('one', 'orders', budget), host('two', 'stock', budget)],
    }),
  );
  const gate = deferred(),
    entered = deferred();
  let secondStarted = false;
  const first = pool.schedule(task('orders'), async () => {
    entered.resolve();
    await gate.promise;
  });
  await entered.promise;
  const second = pool.schedule(task('stock'), () => {
    secondStarted = true;
  });
  await Promise.resolve();
  assert.equal(secondStarted, false);
  gate.resolve();
  await first;
  await second;
  assert.equal(secondStarted, true);
  const conflict = {
    version: 1,
    mode: 'shared',
    hosts: [host('one', 'orders', budget), host('two', 'stock', { ...budget, physicalSlots: 2 })],
  };
  assert.throws(() => createPool(setup(t, conflict)), /Conflicting physical capacity/);
});

test('remote match does not cause local callback execution; stale evidence fails closed', async (t) => {
  const remote = host('remote', 'orders', {
    environment: 'remote',
    health: { status: 'ready', checkedAt: Date.now(), ttlMs: 60000, leaseUntil: Date.now() + 60000 },
  });
  const root = setup(t, { version: 1, mode: 'shared', hosts: [remote] });
  assert.equal(eligibleHosts(root, { project: 'demo', module: 'orders', requires: ['node'] }).length, 1);
  let called = false;
  await assert.rejects(
    createPool(root).schedule(task('orders'), () => {
      called = true;
    }),
    /remote worker/,
  );
  assert.equal(called, false);
  remote.health.checkedAt = Date.now() - 120000;
  fs.writeFileSync(
    path.join(root, '.vibe-coding/delivery/pool.json'),
    JSON.stringify({ version: 1, mode: 'shared', hosts: [remote] }),
  );
  assert.equal(eligibleHosts(root, { project: 'demo', module: 'orders', requires: ['node'] }).length, 0);
  remote.projects = ['*'];
  assert.throws(() => createPool(setup(t, { version: 1, mode: 'shared', hosts: [remote] })), /cross-project/);
});

test('lifecycle preview and denied operations do not invoke adapters', async (t) => {
  const marker = path.join(os.tmpdir(), `pool-unexpected-${process.pid}`);
  const cmd = [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'called')`];
  const remote = host('remote', 'orders', {
    environment: 'remote',
    health: { status: 'stopped', checkedAt: Date.now(), ttlMs: 60000, leaseUntil: Date.now() + 60000 },
    lifecycle: { maxCost: 5, start: cmd, stop: cmd, health: cmd, leases: cmd },
  });
  const root = setup(t, { version: 1, mode: 'shared', hosts: [remote] });
  t.after(() => fs.rmSync(marker, { force: true }));
  assert.equal((await run(root, 'start', { host: 'remote', cost: '1', check: true })).ok, true);
  assert.equal((await run(root, 'start', { host: 'remote', cost: '1' })).ok, false);
  assert.equal((await run(root, 'start', { host: 'remote', cost: '6', approve: 'start' })).ok, false);
  assert.equal(fs.existsSync(marker), false);
});

test('lifecycle requires confirmed leases, adapter result and health readback', async (t) => {
  const root = setup(t);
  const script = path.join(root, 'adapter.mjs'),
    state = path.join(root, 'state.json');
  fs.writeFileSync(state, JSON.stringify({ status: 'stopped', active: 0 }));
  fs.writeFileSync(
    script,
    `import fs from 'node:fs';
const [op, file] = process.argv.slice(2); const s=JSON.parse(fs.readFileSync(file));
if (op === 'health') console.log(JSON.stringify({status:s.status}));
else if (op === 'leases') console.log(JSON.stringify({active:s.active}));
else { s.status=op === 'start' ? 'ready' : 'stopped'; fs.writeFileSync(file,JSON.stringify(s)); console.log(JSON.stringify({ok:true,leaseSafe:true})); }
`,
  );
  const cmd = (op) => [process.execPath, script, op, state];
  const remote = host('remote', 'orders', {
    environment: 'remote',
    health: { status: 'stopped', checkedAt: Date.now(), ttlMs: 60000, leaseUntil: Date.now() + 60000 },
    lifecycle: {
      maxCost: 5,
      start: cmd('start'),
      stop: cmd('stop'),
      health: cmd('health'),
      leases: cmd('leases'),
    },
  });
  fs.writeFileSync(
    path.join(root, '.vibe-coding/delivery/pool.json'),
    JSON.stringify({ version: 1, mode: 'shared', hosts: [remote] }),
  );
  assert.equal((await run(root, 'start', { host: 'remote', cost: '2', approve: 'start' })).ok, true);
  fs.writeFileSync(state, JSON.stringify({ status: 'ready', active: 1 }));
  assert.equal((await run(root, 'stop', { host: 'remote', cost: '0', approve: 'stop' })).ok, false);
  assert.equal(JSON.parse(fs.readFileSync(state)).status, 'ready');
  fs.writeFileSync(state, JSON.stringify({ status: 'ready', active: 0 }));
  assert.equal((await run(root, 'stop', { host: 'remote', cost: '0', approve: 'stop' })).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(state)).status, 'stopped');
});

test('assigned host is re-resolved and cannot override capabilities or health', async (t) => {
  const now = Date.now();
  const remote = host('runner', 'orders', {
    environment: 'remote',
    health: { status: 'ready', checkedAt: now, ttlMs: 60000, leaseUntil: now + 60000 },
  });
  const root = setup(t, { version: 1, mode: 'shared', hosts: [remote] });
  const pool = createPool(root, {
    pool: 'local',
    assignedHost: { id: 'runner', capabilities: ['node', 'imaginary'], health: { status: 'ready' } },
  });
  assert.equal(await pool.schedule(task('orders'), (h) => h.id), 'runner');
  await assert.rejects(
    pool.schedule(task('orders', { requires: ['imaginary'] }), () => true),
    /Assigned host/,
  );
  remote.health.leaseUntil = now - 1;
  fs.writeFileSync(
    path.join(root, '.vibe-coding/delivery/pool.json'),
    JSON.stringify({ version: 1, mode: 'shared', hosts: [remote] }),
  );
  await assert.rejects(
    pool.schedule(task('orders'), () => true),
    /Assigned host/,
  );
  assert.throws(() => createPool(root, { assignedHost: { id: 'absent' } }), /absent/);
  assert.throws(() => createPool(setup(t), { assignedHost: { id: 'local' } }), /Cannot read pool config/);
});

test('DAG runs unrelated tasks and blocks only failed descendants', async () => {
  const { runTasks } = await import('../../src/parallel/index.mjs');
  const calls = [],
    callbacks = [];
  const tasks = [
    { id: 'fail' },
    { id: 'other' },
    { id: 'child', dependsOn: ['fail'], reason: 'Needs its input' },
    { id: 'other-child', dependsOn: ['other'], reason: 'Needs other input' },
  ];
  const results = await runTasks(
    tasks,
    async (item) => {
      calls.push(item.id);
      return { id: item.id, status: item.id === 'fail' ? 'failed' : 'passed', evidence: item.id };
    },
    {
      limit: 2,
      onResult: async (item) => {
        await Promise.resolve();
        callbacks.push(item.id);
      },
    },
  );
  assert.deepEqual(
    results.map((r) => r.status),
    ['failed', 'passed', 'blocked', 'passed'],
  );
  assert.equal(results[1].evidence, 'other');
  assert.ok(!calls.includes('child'));
  assert.deepEqual([...callbacks].sort(), tasks.map((x) => x.id).sort());
});

test('DAG rejects invalid dependencies, cycles and global locks', async () => {
  const { validateTasks } = await import('../../src/parallel/index.mjs');
  assert.throws(() => validateTasks([{ id: 'a' }, { id: 'a' }]), /Duplicate/);
  assert.throws(() => validateTasks([{ id: 'a', dependsOn: ['b'], reason: 'required' }]), /dependency/);
  assert.throws(
    () =>
      validateTasks([
        { id: 'a', dependsOn: ['b'], reason: 'x' },
        { id: 'b', dependsOn: ['a'], reason: 'x' },
      ]),
    /cycle/,
  );
  assert.throws(() => validateTasks([{ id: 'a', execution: 'exclusive', reason: 'x' }]), /resource/);
  assert.throws(
    () => validateTasks([{ id: 'a', execution: 'exclusive', exclusiveResource: 'global', reason: 'x' }]),
    /resource/,
  );
  assert.throws(() => validateTasks([{ id: 'a' }, { id: 'b', dependsOn: ['a'] }]), /Reason/);
});

test('DAG resource locks permit unrelated work and cancellation closes pending items', async () => {
  const { runTasks } = await import('../../src/parallel/index.mjs');
  const gate = deferred(),
    started = deferred(),
    other = deferred();
  const controller = new AbortController();
  const calls = [];
  const tasks = [
    { id: 'first', execution: 'exclusive', exclusiveResource: 'database', reason: 'shared schema' },
    { id: 'second', execution: 'exclusive', exclusiveResource: 'database', reason: 'shared schema' },
    { id: 'other' },
  ];
  const running = runTasks(
    tasks,
    async ({ id }) => {
      calls.push(id);
      if (id === 'first') {
        started.resolve();
        await gate.promise;
      }
      if (id === 'other') other.resolve();
      return { id, status: 'passed' };
    },
    { signal: controller.signal, limit: 3 },
  );
  await started.promise;
  await other.promise;
  controller.abort();
  gate.resolve();
  const result = await running;
  assert.deepEqual(
    result.map((x) => x.status),
    ['passed', 'cancelled', 'passed'],
  );
  assert.ok(!calls.includes('second'));
});

test('pool exclusive resources serialize across modules but leave other resources runnable', async (t) => {
  const pool = createPool(
    setup(t, {
      version: 1,
      mode: 'shared',
      hosts: [
        host('one', 'orders', {
          modules: ['orders', 'stock', 'client'],
          slots: 3,
          resources: { cpu: 3, memoryMb: 100, db: 0, diskMb: 100 },
        }),
      ],
    }),
  );
  const gate = deferred(),
    entered = deferred(),
    other = deferred();
  let second = false;
  const first = pool.schedule(task('orders', { exclusiveResource: 'database' }), async () => {
    entered.resolve();
    await gate.promise;
  });
  await entered.promise;
  const blocked = pool.schedule(task('stock', { exclusiveResource: 'database' }), () => {
    second = true;
  });
  const independent = pool.schedule(task('client', { exclusiveResource: 'cache' }), () => {
    other.resolve();
  });
  await other.promise;
  assert.equal(second, false);
  gate.resolve();
  await Promise.all([first, blocked, independent]);
  assert.equal(second, true);
  await assert.rejects(
    pool.schedule(task('orders', { exclusiveResource: 'global' }), () => true),
    /Global/,
  );
});

test('onboarding machine plans respect machine counts, pool layouts and fail-closed remote health', async (t) => {
  const { machinePlan } = await import('../../src/onboarding/machines.mjs');
  const base = {
    profile: 'custom',
    testing: 'hybrid',
    machines: 2,
    source: 'existing',
    pool: 'dedicated',
    slots: 2,
    github: false,
    autoStop: false,
    topology: false,
    builds: ['ios', 'web'],
    buildPool: 'dedicated',
    modules: ['orders', 'stock', 'client'],
  };
  const plan = machinePlan(base);
  assert.equal(plan.hosts.length, 3);
  assert.equal(plan.hosts.filter((h) => h.environment === 'remote').length, 2);
  assert.deepEqual(
    plan.hosts.map((h) => h.modules),
    [['orders'], ['stock'], ['client']],
  );
  assert.equal(plan.buildHosts.find((h) => h.platforms.includes('ios')).os, 'macos');
  const root = setup(t, plan.pool);
  assert.equal(eligibleHosts(root, { project: 'project', module: 'stock', requires: ['node'] }).length, 0);
  assert.throws(() => machinePlan({ ...base, machines: 1 }), /one test host per module/);
  const mixed = machinePlan({ ...base, pool: 'mixed' });
  assert.deepEqual(mixed.hosts[0].modules, ['orders']);
  assert.deepEqual(mixed.hosts[1].modules, ['stock', 'client']);
  const shared = machinePlan({ ...base, pool: 'shared', buildPool: 'shared' });
  assert.equal(shared.buildHosts[0].id, shared.hosts[0].id);
  assert.deepEqual(shared.hosts[0].modules, ['*']);
  assert.equal(machinePlan({ ...base, testing: 'off', machines: 0, builds: [] }).pool, null);
  assert.throws(() => machinePlan({ ...base, testing: 'local', machines: 2 }), /zero/);
  assert.throws(() => machinePlan({ ...base, testing: 'off', machines: 0, buildPool: 'shared' }), /require/);
});

test('onboarding starters use the planned modules and leave assertions explicitly unfinished', async () => {
  const { machinePlan, moduleNames } = await import('../../src/onboarding/machines.mjs');
  const { testingFiles } = await import('../../src/onboarding/starter.mjs');
  const base = {
    profile: 'dual',
    testing: 'hybrid',
    machines: 1,
    source: 'existing',
    pool: 'dedicated',
    slots: 2,
    github: false,
    autoStop: false,
    topology: false,
    builds: [],
    buildPool: 'dedicated',
  };
  assert.deepEqual(moduleNames(base), ['app']);
  assert.deepEqual(moduleNames({ ...base, modules: [] }), ['app']);
  assert.deepEqual(moduleNames({ ...base, testing: 'off', machines: 0, modules: [] }), ['app']);
  const machines = machinePlan(base),
    files = testingFiles(base, machines);
  const quality = files['.vibe-coding/delivery/quality.json'];
  assert.equal(quality.project, 'project');
  assert.deepEqual(
    quality.modules.map((m) => m.id),
    moduleNames(base),
  );
  for (const m of quality.modules) {
    const script = m.tasks[0].command[1];
    assert.match(files[script], /process\.exitCode = 1/);
    assert.ok(m.inputs.some((input) => script.startsWith(`${input}/`)));
  }
  assert.deepEqual(Object.keys(files['.vibe-coding/delivery/release.json'].environments), ['dev', 'prod']);
  const registry = files['engineering/testing/registry/suites.json'];
  assert.deepEqual(
    registry.modules.map((m) => m.id),
    moduleNames(base),
  );
  assert.equal(
    new Set(Object.values(files).filter((x) => typeof x === 'string')).size,
    Object.values(files).filter((x) => typeof x === 'string').length,
  );
  const rapid = testingFiles({ ...base, profile: 'rapid' }, machines);
  assert.equal(rapid['.vibe-coding/delivery/release.json'], undefined);
  assert.equal(rapid['engineering/testing/registry/suites.json'], undefined);
  const single = testingFiles({ ...base, profile: 'single' }, machines);
  assert.deepEqual(Object.keys(single['.vibe-coding/delivery/release.json'].environments), ['prod']);
});

test('external remote evidence is bound, refreshed and invalidated on failure', async (t) => {
  const state = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'pool-state-'));
  const previous = process.env.KIT_POOL_STATE_DIRECTORY;
  process.env.KIT_POOL_STATE_DIRECTORY = state;
  t.after(() => {
    if (previous === undefined) delete process.env.KIT_POOL_STATE_DIRECTORY;
    else process.env.KIT_POOL_STATE_DIRECTORY = previous;
    fs.rmSync(state, { recursive: true, force: true });
  });
  const adapter = path.join(state, 'health.cjs');
  const health = () =>
    fs.writeFileSync(
      adapter,
      `console.log(JSON.stringify({hostId:process.argv[2],status:'ready',checkedAt:Date.now(),ttlMs:30000,leaseUntil:Date.now()+30000,limits:{slots:1,resources:{cpu:1,memoryMb:100,db:0,diskMb:100}}}))`,
    );
  health();
  const remote = host('one', 'orders', {
    environment: 'remote',
    lifecycle: {
      maxCost: 1,
      start: [process.execPath, adapter],
      stop: [process.execPath, adapter],
      health: [process.execPath, adapter],
      leases: [process.execPath, adapter],
    },
  });
  const root = setup(t, { version: 1, mode: 'shared', hosts: [remote] });
  const query = { project: 'demo', module: 'orders', requires: ['node'] };
  assert.equal(eligibleHosts(root, query).length, 0);
  assert.equal((await run(root, 'refresh', { host: 'one', check: true })).ok, true);
  assert.equal(eligibleHosts(root, query).length, 0);
  assert.equal((await run(root, 'refresh', { host: 'one' })).ok, true);
  assert.equal(eligibleHosts(root, query).length, 1);
  fs.writeFileSync(adapter, 'process.exit(1)');
  assert.equal((await run(root, 'refresh', { host: 'one' })).ok, false);
  assert.equal(eligibleHosts(root, query).length, 0);
  health();
  assert.equal((await run(root, 'refresh', { host: 'one' })).ok, true);
  const configFile = path.join(root, '.vibe-coding/delivery/pool.json');
  const changed = JSON.parse(fs.readFileSync(configFile));
  changed.hosts[0].projects = ['other'];
  fs.writeFileSync(configFile, JSON.stringify(changed));
  assert.equal(eligibleHosts(root, { ...query, project: 'other' }).length, 0);
});

test('read-only refresh, status summary and reserved capacity filename are isolated', async (t) => {
  const state = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'pool-readonly-'));
  const previous = process.env.KIT_POOL_STATE_DIRECTORY;
  process.env.KIT_POOL_STATE_DIRECTORY = state;
  t.after(() => {
    if (previous === undefined) delete process.env.KIT_POOL_STATE_DIRECTORY;
    else process.env.KIT_POOL_STATE_DIRECTORY = previous;
    fs.rmSync(state, { recursive: true, force: true });
  });
  const adapter = path.join(state, 'health.cjs');
  const capacity = path.join(state, 'kit-delivery-capacity.json');
  fs.writeFileSync(capacity, '{"version":1}');
  fs.writeFileSync(
    adapter,
    `console.log(JSON.stringify({hostId:process.argv[2],status:'ready',checkedAt:Date.now(),ttlMs:30000,leaseUntil:Date.now()+30000,privateData:'secret'}))`,
  );
  const remote = host('kit-delivery-capacity', 'orders', {
    environment: 'remote',
    lifecycle: { health: [process.execPath, adapter] },
  });
  const root = setup(t, { version: 1, mode: 'shared', hosts: [remote] });
  assert.equal((await run(root, 'refresh', { host: remote.id })).ok, true);
  assert.equal(fs.readFileSync(capacity, 'utf8'), '{"version":1}');
  const status = (await run(root, 'status')).hosts[0];
  assert.equal(status.health.state, 'ready');
  assert.equal(status.health.source, 'runtime');
  assert.ok(!JSON.stringify(status).includes('secret'));
  assert.equal((await run(root, 'start', { host: remote.id, cost: 0, approve: 'start' })).ok, false);
  fs.writeFileSync(
    adapter,
    `console.log(JSON.stringify({hostId:process.argv[2],status:'ready',checkedAt:Date.now(),ttlMs:30000,leaseUntil:Date.now()+30000,limits:null}))`,
  );
  assert.equal((await run(root, 'refresh', { host: remote.id })).ok, false);
  assert.equal((await run(root, 'status')).hosts[0].health.state, 'unknown');
});
