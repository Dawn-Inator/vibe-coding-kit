import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

// Version 1 guarantees per-task participation in the shared host lease protocol.
export const HOST_BUDGET_VERSION = 1;

const ID = /^[a-z][a-z0-9-]{0,62}$/;
const KEYS = ['cpu', 'memoryMb', 'db', 'diskMb'];
const pools = new Map();
const localSlots = Math.max(
  1,
  Math.min(4, (typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length) || 1),
);
const local = {
  version: 1,
  mode: 'shared',
  hosts: [
    {
      id: 'local',
      environment: 'local',
      capabilities: ['node'],
      slots: localSlots,
      resources: { cpu: localSlots, memoryMb: 8192, db: 0, diskMb: 10240 },
      projects: ['*'],
      modules: ['*'],
    },
  ],
};

function id(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error(`Invalid ${label}`);
  return value;
}
function resource(value, label, defaults = {}) {
  if (value === undefined) value = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${label}`);
  if (Object.keys(value).some((k) => !KEYS.includes(k))) throw new Error(`Unknown ${label} resource`);
  return Object.fromEntries(
    KEYS.map((k) => {
      const n = value[k] ?? defaults[k] ?? 0;
      if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid ${label}.${k}`);
      return [k, n];
    }),
  );
}
function names(value, label, allowStar = false) {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.some((x) => !(allowStar && x === '*') && (typeof x !== 'string' || !ID.test(x)))
  )
    throw new Error(`Invalid ${label}`);
  return [...new Set(value)];
}
function readConfig(root, requested, requireConfigured = false) {
  const filename = path.join(root, '.vibe-coding', 'delivery', 'pool.json');
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(filename, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT' && !requireConfigured) raw = local;
    else throw new Error(`Cannot read pool config: ${e.message}`);
  }
  if (
    !raw ||
    raw.version !== 1 ||
    !['shared', 'dedicated', 'mixed', 'exclusive'].includes(raw.mode) ||
    !Array.isArray(raw.hosts) ||
    !raw.hosts.length
  )
    throw new Error('Invalid pool configuration');
  if (requested && !['local', 'shared', 'dedicated', 'mixed', 'exclusive'].includes(requested))
    throw new Error('Invalid pool selection');
  if (requested === 'local') raw = local;
  else if (requested && raw.mode !== requested)
    throw new Error(`Pool selection ${requested} does not match installed ${raw.mode} configuration`);
  const seen = new Set();
  const physical = new Map();
  const hosts = raw.hosts.map((h) => {
    if (!h || typeof h !== 'object') throw new Error('Invalid host');
    id(h.id, 'host id');
    if (seen.has(h.id)) throw new Error(`Duplicate host: ${h.id}`);
    seen.add(h.id);
    if (!['local', 'remote'].includes(h.environment)) throw new Error(`Invalid environment for ${h.id}`);
    if (!Number.isInteger(h.slots) || h.slots < 1) throw new Error(`Invalid slots for ${h.id}`);
    const host = {
      ...h,
      slots: raw.mode === 'exclusive' ? 1 : h.slots,
      exclusive: raw.mode === 'exclusive',
      capabilities: names(h.capabilities, 'capabilities'),
      projects: names(h.projects, 'projects', true),
      modules: names(h.modules, 'modules', true),
      resources: resource(h.resources, 'capacity'),
    };
    host.physicalHost = h.physicalHost === undefined ? h.id : id(h.physicalHost, 'physical host id');
    host.physicalSlots = h.physicalSlots ?? h.slots;
    if (!Number.isInteger(host.physicalSlots) || host.physicalSlots < 1)
      throw new Error(`Invalid physical slot capacity for ${h.id}`);
    host.physicalResources = resource(h.physicalResources ?? h.resources, 'physical capacity');
    const budget = JSON.stringify([host.physicalSlots, host.physicalResources]);
    if (physical.has(host.physicalHost) && physical.get(host.physicalHost) !== budget)
      throw new Error(`Conflicting physical capacity for ${host.physicalHost}`);
    physical.set(host.physicalHost, budget);
    if (
      h.environment === 'remote' &&
      (host.projects.includes('*') || host.projects.length > 1) &&
      h.allowCrossProject !== true
    )
      throw new Error(`Remote host ${h.id} requires explicit cross-project sharing`);
    if (
      h.environment === 'remote' &&
      (!h.health ||
        typeof h.health !== 'object' ||
        !Number.isFinite(h.health.checkedAt) ||
        !Number.isFinite(h.health.ttlMs) ||
        h.health.ttlMs <= 0 ||
        !Number.isFinite(h.health.leaseUntil))
    )
      throw new Error(`Remote host ${h.id} requires health and lease evidence`);
    if (h.lifecycle !== undefined) {
      if (
        !h.lifecycle ||
        typeof h.lifecycle !== 'object' ||
        !Number.isFinite(h.lifecycle.maxCost) ||
        h.lifecycle.maxCost < 0
      )
        throw new Error(`Invalid lifecycle budget for ${h.id}`);
      for (const key of ['start', 'stop', 'health', 'leases']) {
        const cmd = h.lifecycle[key];
        if (!Array.isArray(cmd) || !cmd.length || cmd.some((x) => typeof x !== 'string' || !x || x.includes('\0')))
          throw new Error(`Invalid ${key} adapter for ${h.id}`);
      }
    }
    return host;
  });
  return { version: 1, mode: raw.mode, hosts };
}
function requestData(request) {
  if (!request || typeof request !== 'object') throw new Error('Invalid request');
  for (const key of ['project', 'module', 'task', 'runId']) id(request[key], key);
  if (request.exclusiveResource !== undefined) {
    id(request.exclusiveResource, 'exclusive resource');
    if (request.exclusiveResource === 'global') throw new Error('Global exclusive resource is not permitted');
  }
  const requires =
    request.requires === undefined || request.requires.length === 0 ? [] : names(request.requires, 'requirements');
  return { ...request, requires, resources: resource(request.resources, 'request', { cpu: 1 }) };
}
function matches(host, req, now = Date.now()) {
  if (!host.projects.includes('*') && !host.projects.includes(req.project)) return false;
  if (!host.modules.includes('*') && !host.modules.includes(req.module)) return false;
  if (!req.requires.every((x) => host.capabilities.includes(x))) return false;
  if (!KEYS.every((k) => req.resources[k] <= host.resources[k] && req.resources[k] <= host.physicalResources[k]))
    return false;
  if (host.environment === 'remote') {
    const h = host.health;
    if (h.status !== 'ready' || h.checkedAt > now || now - h.checkedAt > h.ttlMs || h.leaseUntil <= now)
      return false;
  }
  return true;
}
export function eligibleHosts(root, { pool, project, module, requires = [], resources = {} } = {}) {
  const req = requestData({ project, module, task: 'match', runId: 'match', requires, resources });
  return readConfig(root, pool).hosts.filter((h) => matches(h, req));
}
function makeState() {
  return { active: new Map(), queue: [], lastServed: new Map(), sequence: 0, draining: false };
}
function stateFor(root) {
  const key = path.resolve(root);
  if (!pools.has(key)) pools.set(key, makeState());
  return pools.get(key);
}
function usage(state, host) {
  const active = [...state.active.values()].filter((x) => x.host.id === host.id);
  return {
    slots: active.length,
    resources: Object.fromEntries(KEYS.map((k) => [k, active.reduce((n, x) => n + x.request.resources[k], 0)])),
    occupants: active.map((x) => `${x.request.project}/${x.request.module}/${x.request.task}`),
  };
}
function available(state, host, req) {
  const u = usage(state, host);
  if (
    req.exclusiveResource &&
    [...state.active.values()].some((x) => x.request.exclusiveResource === req.exclusiveResource)
  )
    return false;
  const physical = [...state.active.values()].filter((x) => x.host.physicalHost === host.physicalHost);
  return (
    u.slots < host.slots &&
    (!host.exclusive || physical.length === 0) &&
    !physical.some((x) => x.host.exclusive) &&
    physical.length < host.physicalSlots &&
    KEYS.every(
      (k) =>
        u.resources[k] + req.resources[k] <= host.resources[k] &&
        physical.reduce((n, x) => n + x.request.resources[k], 0) + req.resources[k] <= host.physicalResources[k],
    )
  );
}
function drain(state) {
  if (state.draining) return;
  state.draining = true;
  try {
    while (state.queue.length) {
      for (const item of [...state.queue]) {
        if (item.loadHosts) {
          try {
            item.hosts = item.loadHosts();
          } catch {
            item.hosts = [];
          }
        }
        if (!item.hosts.some((h) => matches(h, item.request))) {
          state.queue.splice(state.queue.indexOf(item), 1);
          item.request.signal?.removeEventListener('abort', item.abort);
          clearTimeout(item.expiryTimer);
          item.reject(new Error('Host health or lease evidence expired while waiting'));
        }
      }
      if (!state.queue.length) break;
      const keys = [...new Set(state.queue.map((x) => x.key))];
      const ordered = keys.sort((a, b) => (state.lastServed.get(a) ?? 0) - (state.lastServed.get(b) ?? 0));
      let selected;
      for (const key of ordered) {
        for (const item of state.queue.filter((x) => x.key === key)) {
          const host = item.hosts.find((h) => matches(h, item.request) && available(state, h, item.request));
          if (host) {
            selected = { item, host };
            break;
          }
        }
        if (selected) break;
      }
      if (!selected) break;
      const { item, host } = selected;
      state.queue.splice(state.queue.indexOf(item), 1);
      item.request.signal?.removeEventListener('abort', item.abort);
      clearTimeout(item.expiryTimer);
      state.lastServed.set(item.key, ++state.sequence);
      const token = Symbol('lease');
      state.active.set(token, { host, request: item.request });
      Promise.resolve()
        .then(() => {
          if (item.request.signal?.aborted) throw new Error('Cancelled');
          return item.execute(host);
        })
        .then(item.resolve, item.reject)
        .finally(() => {
          state.active.delete(token);
          drain(state);
        });
    }
  } finally {
    state.draining = false;
  }
}
export function createPool(root, { pool, assignedHost } = {}) {
  if (
    assignedHost !== undefined &&
    (!assignedHost || typeof assignedHost !== 'object' || Array.isArray(assignedHost))
  )
    throw new Error('Invalid assigned host');
  const assignedId = assignedHost === undefined ? undefined : id(assignedHost.id, 'assigned host id');
  const config = readConfig(root, assignedId && pool === 'local' ? undefined : pool, !!assignedId);
  if (assignedId && !config.hosts.some((h) => h.id === assignedId))
    throw new Error('Assigned host is absent from pool configuration');
  const state = stateFor(root);
  return {
    schedule(request, execute, onWait) {
      return new Promise((resolve, reject) => {
        let req;
        try {
          req = requestData(request);
          if (typeof execute !== 'function') throw new Error('execute must be a function');
          if (req.signal?.aborted) throw new Error('Cancelled');
          // Re-read the trusted deployment configuration at placement time. A caller-provided
          // host object supplies only its ID and cannot override capabilities or health.
          const current = assignedId ? readConfig(root, pool === 'local' ? undefined : pool, true) : config;
          const hosts = current.hosts.filter(
            (h) => (assignedId ? h.id === assignedId : h.environment === 'local') && matches(h, req),
          );
          if (!hosts.length)
            throw new Error(
              assignedId
                ? 'Assigned host is missing, unhealthy, expired, or lacks required capability or capacity'
                : 'No eligible local host with sufficient capacity; remote hosts require a remote worker',
            );
          const item = {
            request: req,
            execute: async (host) => {
              const directory = process.env.KIT_HOST_LOCK_DIRECTORY;
              if (!directory) return execute(host);
              const { withHostBudget } = await import('../github-delivery/slots.mjs');
              return withHostBudget({ directory, slots: 1, exclusive: host.exclusive === true, exclusiveResource: req.exclusiveResource, resources: req.resources }, async () => {
                if (req.signal?.aborted) throw new Error('Cancelled');
                return execute(host);
              });
            },
            resolve,
            reject,
            hosts,
            key: `${req.project}/${req.module}`,
            loadHosts: assignedId
              ? () =>
                  readConfig(root, pool === 'local' ? undefined : pool, true).hosts.filter(
                    (h) => h.id === assignedId && matches(h, req),
                  )
              : undefined,
          };
          item.abort = () => {
            const i = state.queue.indexOf(item);
            if (i >= 0) {
              state.queue.splice(i, 1);
              clearTimeout(item.expiryTimer);
              reject(new Error('Cancelled'));
              drain(state);
            }
          };
          req.signal?.addEventListener('abort', item.abort, { once: true });
          state.queue.push(item);
          const expiries = hosts
            .filter((h) => h.environment === 'remote')
            .map((h) => Math.min(h.health.checkedAt + h.health.ttlMs + 1, h.health.leaseUntil));
          if (expiries.length && expiries.length === hosts.length) {
            const delay = Math.max(1, Math.min(2147483647, Math.max(...expiries) - Date.now()));
            item.expiryTimer = setTimeout(() => drain(state), delay);
            item.expiryTimer.unref();
          }
          if (!hosts.some((h) => available(state, h, req))) {
            const busy = hosts
              .map((h) => `${h.id}: ${usage(state, h).occupants.join(', ') || 'resource capacity'}`)
              .join('; ');
            try {
              onWait?.(`Waiting for capacity (${busy})`);
            } catch {
              /* observer cannot affect scheduling */
            }
          }
          drain(state);
        } catch (e) {
          reject(e);
        }
      });
    },
    status() {
      return {
        mode: config.mode,
        hosts: config.hosts.map((h) => ({ id: h.id, environment: h.environment, ...usage(state, h) })),
        waiting: state.queue.map((x) => ({
          project: x.request.project,
          module: x.request.module,
          task: x.request.task,
        })),
      };
    },
  };
}
function invoke(argv, host) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], [...argv.slice(1), host], { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '',
      err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Adapter timed out'));
    }, 30000);
    child.stdout.on('data', (b) => {
      out += b;
      if (out.length > 65536) child.kill('SIGKILL');
    });
    child.stderr.on('data', (b) => {
      err += b;
      if (err.length > 65536) child.kill('SIGKILL');
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 || out.length > 65536 || err.length > 65536)
        return reject(new Error(`Adapter failed (${code})`));
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error('Adapter must return JSON'));
      }
    });
  });
}
export async function run(root, action, options = {}) {
  try {
    const config = readConfig(root, options.pool);
    if (action === 'plan')
      return {
        ok: true,
        mode: config.mode,
        hosts: config.hosts.map(({ lifecycle, ...h }) => ({ ...h, lifecycleConfigured: !!lifecycle })),
      };
    if (action === 'status')
      return { ok: true, ...createPool(root, { pool: options.pool }).status(), scope: 'current process only' };
    if (!['start', 'stop'].includes(action)) throw new Error(`Unknown pool action: ${action}`);
    const host = config.hosts.find((h) => h.id === id(options.host, 'host id'));
    if (!host || host.environment !== 'remote' || !host.lifecycle)
      throw new Error('Remote host and configured lifecycle adapter required');
    const cost = Number(options.cost);
    if (options.cost === undefined || !Number.isFinite(cost) || cost < 0 || cost > host.lifecycle.maxCost)
      throw new Error('Explicit cost must be within the configured budget');
    if (options.check)
      return { ok: true, action, host: host.id, cost, budget: host.lifecycle.maxCost, adapterConfigured: true };
    if (options.approve !== action) throw new Error(`Explicit --approve ${action} required`);
    const leases = await invoke(host.lifecycle.leases, host.id);
    if (
      !leases ||
      !Number.isInteger(leases.active) ||
      leases.active !== 0 ||
      usage(stateFor(root), host).slots !== 0
    )
      throw new Error('Cannot verify zero active leases');
    const before = await invoke(host.lifecycle.health, host.id);
    if (!before || !['ready', 'stopped'].includes(before.status)) throw new Error('Cannot verify host health');
    if ((action === 'start' && before.status !== 'stopped') || (action === 'stop' && before.status !== 'ready'))
      throw new Error('Unexpected current host state');
    const result = await invoke(host.lifecycle[action], host.id);
    if (!result || result.ok !== true || (action === 'stop' && result.leaseSafe !== true))
      throw new Error('Lifecycle adapter did not confirm success and lease-safe stop');
    const after = await invoke(host.lifecycle.health, host.id);
    if (after?.status !== (action === 'start' ? 'ready' : 'stopped'))
      throw new Error('Host readback did not confirm requested state');
    return { ok: true, action, host: host.id, cost, health: after.status };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
