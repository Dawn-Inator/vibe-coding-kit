// Pure planning and evidence evaluation; process management is supplied by the project.
export const defaults = () => ({ services: [] });
export function validate(c) {
  const errors = [];
  if (!Array.isArray(c?.services)) return ['services must be an array'];
  const names = new Set();
  for (const s of c.services) {
    if (!s || typeof s.id !== 'string' || !s.id.trim() || names.has(s.id))
      errors.push('service IDs must be unique nonempty strings');
    else names.add(s.id);
    if (!Array.isArray(s?.dependsOn) || s.dependsOn.some((x) => typeof x !== 'string'))
      errors.push('dependsOn must be an array of IDs');
    if (!Number.isInteger(s?.port) || s.port < 1 || s.port > 65535) errors.push('port must be 1..65535');
  }
  if (new Set(c.services.map((s) => s?.port)).size !== c.services.length) errors.push('ports must be unique');
  for (const s of c.services)
    for (const d of s?.dependsOn ?? []) if (!names.has(d)) errors.push(`unknown dependency: ${d}`);
  if (!errors.length && order(c.services) === null) errors.push('dependency cycle');
  return errors;
}
function order(services) {
  const remaining = new Map(services.map((s) => [s.id, s]));
  const result = [];
  while (remaining.size) {
    const ready = [...remaining.values()]
      .filter((s) => s.dependsOn.every((d) => !remaining.has(d)))
      .map((s) => s.id)
      .sort();
    if (!ready.length) return null;
    result.push(ready);
    for (const id of ready) remaining.delete(id);
  }
  return result;
}
export function plan(c) {
  const errors = validate(c);
  const waves = errors.length ? [] : order(c.services);
  return {
    errors,
    startWaves: waves,
    stopWaves: [...waves].reverse(),
    ports: c.services?.map((s) => ({ id: s.id, port: s.port })) ?? [],
  };
}
export function evaluate(c, input) {
  const findings = validate(c).map((message) => ({ code: 'invalid-config', message }));
  if (!c?.services?.length) findings.push({ code: 'unbound-services' });
  const records = Array.isArray(input?.services) ? input.services : [];
  if (new Set(records.map((r) => r.id)).size !== records.length) findings.push({ code: 'duplicate-evidence' });
  for (const s of c?.services ?? []) {
    const r = records.find((x) => x.id === s.id);
    if (
      !r ||
      r.port !== s.port ||
      r.ready !== true ||
      r.owned !== true ||
      typeof r.instanceId !== 'string' ||
      !r.instanceId.trim()
    )
      findings.push({ code: 'service-evidence-missing', service: s.id });
    if (r && (r.portAvailableBeforeStart !== true || r.cleanupVerified !== true))
      findings.push({ code: 'isolation-or-cleanup-unverified', service: s.id });
  }
  if (records.some((r) => !c.services.some((s) => s.id === r.id))) findings.push({ code: 'unexpected-service' });
  return { ok: findings.length === 0, findings };
}
export function example() {
  return {
    config: { services: [{ id: 'api', dependsOn: [], port: 4100 }] },
    input: {
      services: [
        {
          id: 'api',
          port: 4100,
          ready: true,
          owned: true,
          instanceId: 'demo',
          portAvailableBeforeStart: true,
          cleanupVerified: true,
        },
      ],
    },
  };
}
// Adapters only stop handles returned by their own start calls.
export async function runLocal(config, adapter, { concurrency = 4 } = {}) {
  const p = plan(config);
  if (p.errors.length || !config.services.length || !Number.isInteger(concurrency) || concurrency < 1)
    throw new Error('invalid local plan or concurrency');
  const handles = [];
  let failure;
  try {
    for (const wave of p.startWaves) {
      for (let offset = 0; offset < wave.length; offset += concurrency) {
        const results = await Promise.allSettled(
          wave.slice(offset, offset + concurrency).map(async (id) => {
            const service = config.services.find((s) => s.id === id);
            if (!(await adapter.isPortFree(service.port))) throw new Error(`port unavailable: ${service.port}`);
            const handle = await adapter.start(service);
            handles.push({ id, handle });
            if (!(await adapter.waitReady(handle, service))) throw new Error(`service not ready: ${id}`);
          }),
        );
        const rejected = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
        if (rejected.length) throw new AggregateError(rejected, 'local startup failed');
      }
    }
    return await adapter.use(handles);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const cleanupErrors = [];
    for (const item of handles.reverse())
      try {
        await adapter.stop(item.handle);
      } catch (error) {
        cleanupErrors.push(error);
      }
    if (cleanupErrors.length)
      throw new AggregateError(failure ? [failure, ...cleanupErrors] : cleanupErrors, 'local cleanup failed');
  }
}
