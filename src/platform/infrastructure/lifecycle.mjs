// Pure planning and evaluation; adapters are supplied by the caller, never loaded from configuration.
export function defaults() {
  return { instances: [], idleMs: 3600000 };
}
export function validate(c) {
  const e = [];
  if (!Array.isArray(c?.instances)) return ['instances must be an array'];
  if (!Number.isFinite(c.idleMs) || c.idleMs <= 0) e.push('idleMs must be positive');
  const ids = new Set();
  for (const x of c.instances) {
    if (!x.id || !x.region || !x.pool || ids.has(x.id)) e.push('each instance needs a unique id, region and pool');
    ids.add(x.id);
  }
  return e;
}
export function plan(c, ctx) {
  return {
    module: 'lifecycle',
    stage: ctx.stage,
    mode: 'preview',
    instances: c.instances ?? [],
    idleMs: c.idleMs,
  };
}
export function evaluate(c, input, ctx) {
  const findings = [];
  if (validate(c).length || !c.instances?.length) findings.push({ code: 'unconfigured' });
  for (const x of c.instances ?? []) {
    const o = input?.instances?.find((y) => y.id === x.id && y.region === x.region && y.pool === x.pool);
    if (!o || !['running', 'stopped'].includes(o.state)) findings.push({ code: 'missing-instance', id: x.id });
    else if (o.state === 'stopped' && (o.activeLeases > 0 || o.leaseKnown !== true))
      findings.push({ code: 'unsafe-stop', id: x.id });
  }
  return { ok: findings.length === 0, findings };
}
export function example() {
  return {
    config: { idleMs: 3600000, instances: [{ id: 'i-example', region: 'region-example', pool: 'workers' }] },
    input: {
      instances: [
        {
          id: 'i-example',
          region: 'region-example',
          pool: 'workers',
          state: 'running',
          activeLeases: 0,
          leaseKnown: true,
        },
      ],
    },
  };
}
// Adapter must implement getInstance, getLeaseSnapshot, start, stop and waitForState.
// Lease snapshot must be fresh, authoritative and guarded atomically by the pool adapter.
export async function execute(c, request, adapter, ctx) {
  if (validate(c).length) throw new Error('invalid configuration');
  const x = c.instances.find((i) => i.id === request.id && i.region === request.region && i.pool === request.pool);
  if (!x || !['start', 'stop'].includes(request.action)) throw new Error('unknown target or action');
  const preview = { action: request.action, id: x.id, region: x.region, pool: x.pool, mode: 'preview' };
  if (request.execute !== true) return preview;
  if (
    !Number.isFinite(ctx?.now) ||
    !ctx.project ||
    !ctx.stage ||
    request.project !== ctx.project ||
    request.stage !== ctx.stage
  )
    throw new Error('project, stage and time binding required');
  if (
    typeof adapter.authorize !== 'function' ||
    (await adapter.authorize({
      module: 'lifecycle',
      project: ctx.project,
      stage: ctx.stage,
      action: request.action,
      target: { ...x },
    })) !== true
  )
    throw new Error('explicit authorization required');
  const before = await adapter.getInstance(x);
  if (!before || !['running', 'stopped'].includes(before.state)) throw new Error('instance state unavailable');
  const wanted = request.action === 'start' ? 'running' : 'stopped';
  if (before.state === wanted) return { ...preview, mode: 'execute', state: wanted, changed: false };
  if (request.action === 'stop') {
    // The pool owns the exclusion lock and must prevent new leases until callback completes.
    if (typeof adapter.withPoolLock !== 'function') throw new Error('pool lock required');
    return adapter.withPoolLock(x, async () => {
      const current = await adapter.getInstance(x);
      if (current?.state !== 'running') throw new Error('instance state changed');
      const lease = await adapter.getLeaseSnapshot(x);
      const now = (adapter.clock ?? Date.now)();
      if (!Number.isFinite(now)) throw new Error('invalid execution clock');
      if (
        !lease ||
        lease.authoritative !== true ||
        lease.active !== 0 ||
        !Number.isFinite(lease.lastActiveAt) ||
        lease.lastActiveAt > now ||
        now - lease.lastActiveAt < c.idleMs ||
        !Number.isFinite(lease.observedAt) ||
        lease.observedAt > now ||
        now - lease.observedAt > 30000
      )
        throw new Error('idle lease evidence insufficient');
      await adapter.stop(x);
      const after = await adapter.waitForState(x, wanted);
      if (after?.state !== wanted) throw new Error('stop readback failed');
      return { ...preview, mode: 'execute', state: wanted, changed: true };
    });
  }
  await adapter.start(x);
  const after = await adapter.waitForState(x, wanted);
  if (after?.state !== wanted) throw new Error('start readback failed');
  return { ...preview, mode: 'execute', state: wanted, changed: true };
}

// The injected execFile must match Node's callback signature. No shell is used.
export function createAliyunEcsAdapter({
  execFile,
  authorize,
  withPoolLock,
  getLeaseSnapshot,
  waitAttempts = 10,
  wait = () => new Promise((resolve) => setTimeout(resolve, 1000)),
  clock = Date.now,
}) {
  if (typeof execFile !== 'function' || !Number.isInteger(waitAttempts) || waitAttempts < 1 || waitAttempts > 60)
    throw new Error('invalid CLI adapter');
  const safe = (value) => {
    if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value))
      throw new Error('invalid ECS identifier');
    return value;
  };
  const run = (action, args) =>
    new Promise((resolve, reject) => {
      execFile('aliyun', ['ecs', action, ...args], { timeout: 30000, maxBuffer: 1048576 }, (error, stdout) => {
        if (error) return reject(new Error(`ECS ${action} failed`, { cause: error }));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error('invalid ECS response'));
        }
      });
    });
  const args = (x) => ['--RegionId', safe(x.region), '--InstanceId', safe(x.id)];
  const getInstance = async (x) => {
    const result = await run('DescribeInstances', [
      '--RegionId',
      safe(x.region),
      '--InstanceIds',
      JSON.stringify([safe(x.id)]),
    ]);
    const found = result?.Instances?.Instance;
    if (
      !Array.isArray(found) ||
      found.length !== 1 ||
      found[0].InstanceId !== x.id ||
      found[0].RegionId !== x.region
    )
      throw new Error('instance readback mismatch');
    const states = { Running: 'running', Stopped: 'stopped' };
    return { state: states[found[0].Status] ?? 'transitioning' };
  };
  return {
    authorize,
    withPoolLock,
    getLeaseSnapshot,
    getInstance,
    clock,
    start: (x) => run('StartInstance', args(x)),
    stop: (x) => run('StopInstance', args(x)),
    async waitForState(x, state) {
      for (let i = 0; i < waitAttempts; i++) {
        const current = await getInstance(x);
        if (current.state === state) return current;
        if (i + 1 < waitAttempts) await wait(i);
      }
      throw new Error('instance state readback timed out');
    },
  };
}
