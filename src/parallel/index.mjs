import os from 'node:os';

const ID = /^[a-z][a-z0-9-]{0,62}$/;
const statuses = new Set(['passed', 'failed', 'blocked', 'incomplete', 'infra', 'cancelled']);
const validId = (v) => typeof v === 'string' && ID.test(v) && v !== 'global';

export function validateTasks(items) {
  if (!Array.isArray(items)) throw new Error('Tasks must be an array');
  const byId = new Map();
  for (const item of items) {
    if (!item || typeof item !== 'object' || !validId(item.id)) throw new Error('Invalid task id');
    if (byId.has(item.id)) throw new Error(`Duplicate task: ${item.id}`);
    if (item.execution !== undefined && !['parallel', 'exclusive'].includes(item.execution))
      throw new Error(`Invalid execution for ${item.id}`);
    if (
      item.dependsOn !== undefined &&
      (!Array.isArray(item.dependsOn) ||
        item.dependsOn.some((d) => !validId(d)) ||
        new Set(item.dependsOn).size !== item.dependsOn.length)
    )
      throw new Error(`Invalid dependencies for ${item.id}`);
    if (
      ((item.dependsOn?.length ?? 0) > 0 || item.execution === 'exclusive') &&
      (typeof item.reason !== 'string' || !item.reason.trim())
    )
      throw new Error(`Reason required for ${item.id}`);
    if (item.execution === 'exclusive' && !validId(item.exclusiveResource))
      throw new Error(`Exclusive resource required for ${item.id}`);
    if (
      item.exclusiveResource !== undefined &&
      (!validId(item.exclusiveResource) || item.execution !== 'exclusive')
    )
      throw new Error(`Invalid exclusive resource for ${item.id}`);
    byId.set(item.id, item);
  }
  for (const item of items)
    for (const dep of item.dependsOn ?? []) {
      if (dep === item.id || !byId.has(dep)) throw new Error(`Invalid dependency ${dep} for ${item.id}`);
    }
  const visiting = new Set(),
    done = new Set();
  function visit(name) {
    if (visiting.has(name)) throw new Error(`Dependency cycle at ${name}`);
    if (done.has(name)) return;
    visiting.add(name);
    for (const dep of byId.get(name).dependsOn ?? []) visit(dep);
    visiting.delete(name);
    done.add(name);
  }
  for (const item of items) visit(item.id);
}

export async function runTasks(items, execute, { signal, limit, onResult } = {}) {
  validateTasks(items);
  if (typeof execute !== 'function') throw new Error('execute must be a function');
  if (onResult !== undefined && typeof onResult !== 'function') throw new Error('onResult must be a function');
  const cpu = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  limit ??= Math.max(1, Math.min(4, cpu || 1));
  if (!Number.isInteger(limit) || limit < 1) throw new Error('Invalid concurrency limit');
  const results = new Map(),
    pending = new Set(items.map((x) => x.id)),
    active = new Map(),
    locks = new Set(),
    errors = [];
  let wake;
  const aborted = () => {
    if (wake) wake();
  };
  signal?.addEventListener('abort', aborted);
  async function complete(item, result) {
    try {
      if (onResult) await onResult(item, result);
    } catch (e) {
      errors.push(e);
    }
    results.set(item.id, result);
  }
  function start(item, result) {
    pending.delete(item.id);
    const locked = !result && item.exclusiveResource;
    if (locked) locks.add(locked);
    const promise = (async () => {
      let outcome = result;
      if (!outcome) {
        try {
          outcome = await execute(item);
          if (!outcome || outcome.id !== item.id || !statuses.has(outcome.status))
            throw new Error('Invalid task result');
        } catch (e) {
          outcome = { id: item.id, status: 'infra', reason: e instanceof Error ? e.message : String(e) };
        }
      }
      await complete(item, outcome);
    })().finally(() => {
      active.delete(item.id);
      if (locked) locks.delete(locked);
    });
    active.set(item.id, promise);
  }
  try {
    while (pending.size || active.size) {
      for (const item of items) {
        if (!pending.has(item.id)) continue;
        if (signal?.aborted) {
          start(item, { id: item.id, status: 'cancelled', reason: 'Cancelled before execution' });
          continue;
        }
        const deps = item.dependsOn ?? [];
        if (deps.some((d) => !results.has(d))) continue;
        const failed = deps.find((d) => results.get(d).status !== 'passed');
        if (failed) {
          start(item, { id: item.id, status: 'blocked', reason: `Dependency ${failed} did not pass` });
          continue;
        }
        if (active.size >= limit || (item.exclusiveResource && locks.has(item.exclusiveResource))) continue;
        start(item);
      }
      if (active.size) {
        await Promise.race([
          ...active.values(),
          new Promise((resolve) => {
            wake = resolve;
          }),
        ]);
        wake = undefined;
      } else if (pending.size) throw new Error('Task scheduler cannot make progress');
    }
  } finally {
    signal?.removeEventListener('abort', aborted);
  }
  if (errors.length) throw new AggregateError(errors, 'onResult failed');
  return items.map((item) => results.get(item.id));
}
