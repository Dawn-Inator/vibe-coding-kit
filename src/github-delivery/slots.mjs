import { mkdirSync, rmdirSync, lstatSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateHostDirectory, acquireHostLease } from './host-lease.mjs';
const keys = ['cpu', 'memoryMb', 'db', 'diskMb'];
function codedError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}
function abortIfNeeded(signal) {
  if (signal?.aborted) throw codedError('host queue wait cancelled', 'HOST_QUEUE_CANCELLED');
}
function queueTimeout() {
  return codedError('host queue timeout while waiting for capacity', 'HOST_QUEUE_TIMEOUT');
}
function delay(ms, signal) {
  abortIfNeeded(signal);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(codedError('host queue wait cancelled', 'HOST_QUEUE_CANCELLED'));
    }
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}
function queueWaitMs(value) {
  if (value !== undefined) return value;
  const raw = process.env.KIT_HOST_QUEUE_TIMEOUT_MS;
  if (raw === undefined) return 600000;
  if (!/^[0-9]+$/.test(raw) || Number(raw) < 1 || Number(raw) > 3600000)
    throw new Error('invalid KIT_HOST_QUEUE_TIMEOUT_MS');
  return Number(raw);
}
function amounts(value, label) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw new Error(`invalid ${label}`);
  return Object.fromEntries(
    keys.map((k) => {
      const n = value[k] ?? 0;
      if (!Number.isFinite(n) || n < 0) throw new Error(`invalid ${label}.${k}`);
      return [k, n];
    }),
  );
}
function capacity(directory) {
  const file = join(directory, 'kit-delivery-capacity.json');
  let stat;
  try {
    stat = lstatSync(file);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & 0o022)
    throw new Error('untrusted host capacity file');
  const c = JSON.parse(readFileSync(file, 'utf8'));
  if (c.version !== 1 || !Number.isSafeInteger(c.slots) || c.slots < 1)
    throw new Error('invalid host capacity');
  return { slots: c.slots, resources: amounts(c.resources, 'capacity') };
}
function readState(file, initial) {
  const st = lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.uid !== process.getuid() || st.mode & 0o077)
    throw new Error('untrusted host budget state');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  if (
    !state ||
    state.version !== 1 ||
    JSON.stringify(state.capacity) !== JSON.stringify(initial) ||
    !Array.isArray(state.leases) ||
    !state.leases.length
  )
    throw new Error('invalid host budget state');
  const tokens = new Set(),
    names = new Set();
  for (const lease of state.leases) {
    if (
      !lease ||
      typeof lease.token !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(lease.token) ||
      tokens.has(lease.token) ||
      !Number.isSafeInteger(lease.pid) ||
      lease.pid < 1 ||
      !Number.isSafeInteger(lease.slots) ||
      lease.slots < 1 ||
      typeof lease.exclusive !== 'boolean' ||
      (lease.exclusiveResource !== undefined &&
        (typeof lease.exclusiveResource !== 'string' ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(lease.exclusiveResource)))
    )
      throw new Error('invalid host budget lease');
    tokens.add(lease.token);
    amounts(lease.resources, 'lease');
    if (lease.exclusiveResource) {
      if (names.has(lease.exclusiveResource)) throw new Error('duplicate exclusive resource');
      names.add(lease.exclusiveResource);
    }
  }
  if (
    (state.leases.some((l) => l.exclusive) && state.leases.length !== 1) ||
    state.leases.reduce((n, l) => n + l.slots, 0) > initial.slots ||
    keys.some((k) => state.leases.reduce((n, l) => n + (l.resources[k] ?? 0), 0) > initial.resources[k])
  )
    throw new Error('invalid host budget totals');
  return state;
}
async function guard(directory, deadline, signal) {
  const path = join(directory, 'kit-delivery-slots.guard');
  for (;;) {
    abortIfNeeded(signal);
    try {
      mkdirSync(path, { mode: 0o700 });
      return () => rmdirSync(path);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (Date.now() >= deadline)
        throw codedError('host budget guard busy or requires administrator recovery', 'HOST_GUARD_BUSY');
      await delay(Math.min(100, Math.max(1, deadline - Date.now())), signal);
    }
  }
}
export async function withHostBudget(
  {
    directory,
    slots = 1,
    exclusive = false,
    exclusiveResource,
    resources = {},
    waitMs: requestedWaitMs,
    signal,
    onWait,
  },
  callback,
) {
  validateHostDirectory(directory);
  const waitMs = queueWaitMs(requestedWaitMs);
  if (
    (signal !== undefined &&
      (typeof signal?.addEventListener !== 'function' ||
        typeof signal?.removeEventListener !== 'function')) ||
    (onWait !== undefined && typeof onWait !== 'function') ||
    !Number.isSafeInteger(slots) ||
    slots < 1 ||
    typeof exclusive !== 'boolean' ||
    !Number.isSafeInteger(waitMs) ||
    waitMs < 0 ||
    waitMs > 3600000 ||
    typeof callback !== 'function'
  )
    throw new Error('invalid host budget request');
  if (
    exclusiveResource !== undefined &&
    (typeof exclusiveResource !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(exclusiveResource))
  )
    throw new Error('invalid exclusive resource');
  const demand = amounts(resources, 'request');
  const initial = capacity(directory);
  if (!initial) {
    const deadline = Date.now() + waitMs;
    let release;
    for (;;) {
      abortIfNeeded(signal);
      try {
        release = acquireHostLease(directory);
        break;
      } catch (e) {
        if (!e.message.startsWith('Host is busy')) throw e;
        if (Date.now() >= deadline) throw queueTimeout();
        if (onWait) await onWait({ elapsedMs: waitMs - Math.max(0, deadline - Date.now()), waitMs });
        await delay(Math.min(100, Math.max(1, deadline - Date.now())), signal);
      }
    }
    try {
      return await callback();
    } finally {
      release();
    }
  }
  if (slots > initial.slots || keys.some((k) => demand[k] > initial.resources[k]))
    throw new Error('host budget request exceeds capacity');
  const lock = join(directory, 'kit-delivery-host.lock'),
    statePath = join(lock, 'slots.json'),
    token = randomUUID(),
    deadline = Date.now() + waitMs;
  let acquired = false;
  while (!acquired) {
    abortIfNeeded(signal);
    const unlock = await guard(directory, deadline, signal);
    try {
      if (JSON.stringify(capacity(directory)) !== JSON.stringify(initial))
        throw new Error('host capacity changed; administrator recovery required');
      let state;
      try {
        mkdirSync(lock, { mode: 0o700 });
        state = { version: 1, capacity: initial, leases: [] };
        writeFileSync(statePath, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        const st = lstatSync(lock);
        if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid() || st.mode & 0o077)
          throw new Error('untrusted host lock');
        try {
          state = readState(statePath, initial);
        } catch (err) {
          if (err.code === 'ENOENT') state = null;
          else throw err;
        }
      }
      if (state) {
        const used = state.leases.reduce((sum, l) => sum + l.slots, 0);
        const fits =
          !state.leases.some(
            (l) =>
              l.exclusive || (exclusiveResource !== undefined && l.exclusiveResource === exclusiveResource),
          ) &&
          (!exclusive || state.leases.length === 0) &&
          used + slots <= initial.slots &&
          keys.every(
            (k) =>
              state.leases.reduce((sum, l) => sum + (l.resources[k] ?? 0), 0) + demand[k] <=
              initial.resources[k],
          );
        if (fits) {
          state.leases.push({
            token,
            pid: process.pid,
            slots,
            exclusive,
            resources: demand,
            ...(exclusiveResource === undefined ? {} : { exclusiveResource }),
          });
          writeFileSync(statePath, JSON.stringify(state));
          acquired = true;
        }
      }
    } finally {
      unlock();
    }
    if (!acquired) {
      if (Date.now() >= deadline) throw queueTimeout();
      if (onWait) await onWait({ elapsedMs: waitMs - Math.max(0, deadline - Date.now()), waitMs });
      await delay(Math.min(100, Math.max(1, deadline - Date.now())), signal);
    }
  }
  try {
    return await callback();
  } finally {
    const unlock = await guard(directory, Date.now() + Math.max(waitMs, 30000));
    try {
      const state = readState(statePath, initial);
      if (
        state.version !== 1 ||
        JSON.stringify(state.capacity) !== JSON.stringify(initial) ||
        !Array.isArray(state.leases) ||
        state.leases.filter((l) => l.token === token && l.pid === process.pid).length !== 1
      )
        throw new Error('host budget ownership changed; administrator recovery required');
      state.leases = state.leases.filter((l) => l.token !== token);
      if (!state.leases.length) {
        unlinkSync(statePath);
        rmdirSync(lock);
      } else writeFileSync(statePath, JSON.stringify(state));
    } finally {
      unlock();
    }
  }
}
