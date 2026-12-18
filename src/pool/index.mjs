import fs from 'node:fs';
import { createAdaptiveLimit } from '../parallel/adaptive.mjs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { validateHostDirectory } from '../github-delivery/host-lease.mjs';

// Version 1 guarantees per-task participation in the shared host lease protocol.
export const HOST_BUDGET_VERSION = 1;

const ID = /^[a-z][a-z0-9-]{0,62}$/;
const KEYS = ['cpu', 'memoryMb', 'db', 'diskMb'];
const pools = new Map();
const localSlots = Math.max(
  1,
  Math.min(
    4,
    (typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length) || 1,
  ),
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
      h.health !== undefined &&
      (typeof h.health !== 'object' ||
        !h.health ||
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
        (h.lifecycle.maxCost !== undefined &&
          (!Number.isFinite(h.lifecycle.maxCost) || h.lifecycle.maxCost < 0))
      )
        throw new Error(`Invalid lifecycle budget for ${h.id}`);
      for (const key of ['start', 'stop', 'health', 'leases']) {
        const cmd = h.lifecycle[key];
        if (key !== 'health' && cmd === undefined) continue;
        if (
          !Array.isArray(cmd) ||
          !cmd.length ||
          cmd.some((x) => typeof x !== 'string' || !x || x.includes('\0'))
        )
          throw new Error(`Invalid ${key} adapter for ${h.id}`);
      }
    }
    return host;
  });
  return { version: 1, mode: raw.mode, hosts };
}
// Runtime evidence lives only in a trusted, operator-owned host directory.
function stateDirectory(required = false, root) {
  const directory = process.env.KIT_POOL_STATE_DIRECTORY;
  if (!directory) {
    if (required) throw new Error('KIT_POOL_STATE_DIRECTORY required');
    return null;
  }
  validateHostDirectory(directory);
  if (root) {
    const relative = path.relative(fs.realpathSync(root), directory);
    if (
      !relative ||
      (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
    )
      throw new Error('Pool state directory must be outside the project');
  }
  return directory;
}
function binding(host) {
  const { health, ...staticHost } = host;
  const stable = (v) =>
    Array.isArray(v)
      ? v.map(stable)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, stable(v[k])]),
          )
        : v;
  return createHash('sha256')
    .update(JSON.stringify(stable(staticHost)))
    .digest('hex');
}
function stateFile(directory, host) {
  return path.join(directory, `kit-pool-state-${host.id}.json`);
}
function observedHost(host, root) {
  if (!host || host.environment !== 'remote') return host;
  let directory;
  try {
    directory = stateDirectory(false, root);
  } catch {
    return { ...host, health: null };
  }
  if (!directory) return host;
  try {
    if (fs.existsSync(path.join(directory, `.${host.id}.refresh`))) throw Error('refresh in progress');
    const file = stateFile(directory, host),
      st = fs.lstatSync(file);
    if (
      !st.isFile() ||
      st.isSymbolicLink() ||
      st.uid !== process.getuid() ||
      st.mode & 0o077 ||
      st.size > 16384
    )
      throw Error('untrusted evidence');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (
      data.version !== 1 ||
      data.host !== host.id ||
      data.binding !== binding(host) ||
      !data.health ||
      !['ready', 'stopped'].includes(data.health.status) ||
      !Number.isFinite(data.health.checkedAt) ||
      !Number.isFinite(data.health.ttlMs) ||
      data.health.ttlMs <= 0 ||
      !Number.isFinite(data.health.leaseUntil)
    )
      throw Error('invalid evidence');
    const limits = data.limits === undefined ? {} : data.limits;
    if (
      !limits ||
      typeof limits !== 'object' ||
      Array.isArray(limits) ||
      Object.keys(limits).some((k) => !['slots', 'resources'].includes(k))
    )
      throw Error('invalid limits');
    const slots = limits.slots ?? host.slots;
    if (!Number.isSafeInteger(slots) || slots < 1 || slots > host.slots || slots > host.physicalSlots)
      throw Error('invalid slot limit');
    const limitsResources =
      limits.resources === undefined ? host.resources : resource(limits.resources, 'observed capacity');
    if (
      KEYS.some(
        (k) => limitsResources[k] > host.resources[k] || limitsResources[k] > host.physicalResources[k],
      )
    )
      throw Error('capacity exceeds declaration');
    return {
      ...host,
      health: data.health,
      slots,
      resources: limitsResources,
      physicalSlots: limits.slots === undefined ? host.physicalSlots : Math.min(host.physicalSlots, slots),
      physicalResources:
        limits.resources === undefined
          ? host.physicalResources
          : Object.fromEntries(KEYS.map((k) => [k, Math.min(host.physicalResources[k], limitsResources[k])])),
    };
  } catch {
    return { ...host, health: null };
  }
}
function writeEvidence(directory, host, health, limits) {
  const file = stateFile(directory, host),
    tmp = path.join(directory, `.${host.id}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(
      tmp,
      JSON.stringify({
        version: 1,
        host: host.id,
        binding: binding(host),
        health,
        ...(limits === undefined ? {} : { limits }),
      }),
      { flag: 'wx', mode: 0o600 },
    );
    fs.renameSync(tmp, file);
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
}
async function refreshEvidence(root, host, op) {
  const directory = stateDirectory(true, root),
    lock = path.join(directory, `.${host.id}.refresh`);
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch {
    throw new Error('Host refresh busy or requires administrator recovery');
  }
  let safeToUnlock = false;
  try {
    writeEvidence(directory, host, null);
    safeToUnlock = true;
    const health = await op();
    if (
      !health ||
      health.hostId !== host.id ||
      !['ready', 'stopped'].includes(health.status) ||
      !Number.isFinite(health.checkedAt) ||
      !Number.isFinite(health.ttlMs) ||
      health.ttlMs <= 0 ||
      !Number.isFinite(health.leaseUntil) ||
      health.checkedAt > Date.now() ||
      Date.now() - health.checkedAt > health.ttlMs ||
      (health.status === 'ready' && health.leaseUntil <= Date.now())
    )
      throw new Error('Invalid or stale host health evidence');
    const limits = health.limits;
    if (limits !== undefined && (!limits || typeof limits !== 'object' || Array.isArray(limits)))
      throw new Error('Invalid observed host capacity');
    const limitsSaved = limits === undefined ? {} : limits;
    const slots = limitsSaved.slots ?? host.slots;
    const resources =
      limitsSaved.resources === undefined
        ? host.resources
        : resource(limitsSaved.resources, 'observed capacity');
    const validLimits =
      limitsSaved &&
      typeof limitsSaved === 'object' &&
      !Array.isArray(limitsSaved) &&
      Object.keys(limitsSaved).every((k) => ['slots', 'resources'].includes(k)) &&
      Number.isSafeInteger(slots) &&
      slots > 0 &&
      slots <= host.slots &&
      slots <= host.physicalSlots &&
      KEYS.every((k) => resources[k] <= host.resources[k] && resources[k] <= host.physicalResources[k]);
    if (!validLimits) throw new Error('Invalid observed host capacity');
    const savedHealth = {
      status: health.status,
      checkedAt: health.checkedAt,
      ttlMs: health.ttlMs,
      leaseUntil: health.leaseUntil,
    };
    const safeLimits =
      limits === undefined
        ? undefined
        : {
            ...(limits.slots === undefined ? {} : { slots }),
            ...(limits.resources === undefined ? {} : { resources }),
          };
    writeEvidence(directory, host, savedHealth, safeLimits);
    return { health: savedHealth };
  } catch (error) {
    try {
      writeEvidence(directory, host, null);
      safeToUnlock = true;
    } catch {
      safeToUnlock = false;
    }
    throw error;
  } finally {
    if (safeToUnlock) fs.rmdirSync(lock);
  }
}
function requestData(request) {
  if (!request || typeof request !== 'object') throw new Error('Invalid request');
  for (const key of ['project', 'module', 'task', 'runId']) id(request[key], key);
  if (request.exclusiveResource !== undefined) {
    id(request.exclusiveResource, 'exclusive resource');
    if (request.exclusiveResource === 'global') throw new Error('Global exclusive resource is not permitted');
  }
  const requires =
    request.requires === undefined || request.requires.length === 0
      ? []
      : names(request.requires, 'requirements');
  return { ...request, requires, resources: resource(request.resources, 'request', { cpu: 1 }) };
}
function matches(host, req, now = Date.now()) {
  if (!host.projects.includes('*') && !host.projects.includes(req.project)) return false;
  if (!host.modules.includes('*') && !host.modules.includes(req.module)) return false;
  if (!req.requires.every((x) => host.capabilities.includes(x))) return false;
  if (
    !KEYS.every((k) => req.resources[k] <= host.resources[k] && req.resources[k] <= host.physicalResources[k])
  )
    return false;
  if (host.environment === 'remote') {
    const h = host.health;
    if (!h || h.status !== 'ready' || h.checkedAt > now || now - h.checkedAt > h.ttlMs || h.leaseUntil <= now)
      return false;
  }
  return true;
}
export function eligibleHosts(root, { pool, project, module, requires = [], resources = {} } = {}) {
  const req = requestData({ project, module, task: 'match', runId: 'match', requires, resources });
  return readConfig(root, pool)
    .hosts.map((h) => observedHost(h, root))
    .filter((h) => matches(h, req));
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
    resources: Object.fromEntries(
      KEYS.map((k) => [k, active.reduce((n, x) => n + x.request.resources[k], 0)]),
    ),
    occupants: active.map((x) => `${x.request.project}/${x.request.module}/${x.request.task}`),
  };
}
function available(state, host, req, adaptive) {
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
    (!adaptive || physical.length < adaptive(host, physical.length, state.queue.length)) &&
    KEYS.every(
      (k) =>
        u.resources[k] + req.resources[k] <= host.resources[k] &&
        physical.reduce((n, x) => n + x.request.resources[k], 0) + req.resources[k] <=
          host.physicalResources[k],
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
      // Bound backfill when a wide adaptive request keeps losing to one-slot
      // jobs. Drain one eligible local host, leaving other hosts independent.
      const reserved = new Map();
      for (const item of state.queue) {
        if (!item.adaptive || item.bypassed < 4) continue;
        const host = item.hosts.find((h) => h.environment === 'local' && matches(h, item.request));
        if (host && !reserved.has(host.physicalHost)) reserved.set(host.physicalHost, item);
      }
      let selected;
      for (const key of ordered) {
        for (const item of state.queue.filter((x) => x.key === key)) {
          const host = item.hosts.find(
            (h) =>
              (!reserved.has(h.physicalHost) || reserved.get(h.physicalHost) === item) &&
              matches(h, item.request) &&
              available(state, h, item.request, item.adaptive),
          );
          if (host) {
            selected = { item, host };
            break;
          }
        }
        if (selected) break;
      }
      if (!selected) break;
      const { item, host } = selected;
      for (const queued of state.queue) {
        if (queued === item) break;
        if (queued.adaptive && queued.hosts.some((h) => h.physicalHost === host.physicalHost))
          queued.bypassed++;
      }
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
export function createPool(root, { pool, assignedHost, adaptive = false } = {}) {
  const limiter = adaptive === false ? null : createAdaptiveLimit(adaptive === true ? {} : adaptive);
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
          const hosts = current.hosts
            .map((h) => observedHost(h, root))
            .filter((h) => (assignedId ? h.id === assignedId : h.environment === 'local') && matches(h, req));
          if (!hosts.length)
            throw new Error(
              assignedId
                ? 'Assigned host is missing, unhealthy, expired, or lacks required capability or capacity'
                : 'No eligible local host with sufficient capacity; remote hosts require a remote worker',
            );
          const item = {
            request: req,
            adaptive: limiter,
            bypassed: 0,
            execute: async (host) => {
              const directory = process.env.KIT_HOST_LOCK_DIRECTORY;
              if (!directory) {
                const latest = observedHost(
                  readConfig(
                    root,
                    assignedId && pool === 'local' ? undefined : pool,
                    !!assignedId,
                  ).hosts.find((h) => h.id === host.id),
                  root,
                );
                if (!latest || !matches(latest, req))
                  throw new Error('Host health or capacity expired while waiting');
                return execute(latest);
              }
              const { withHostBudget } = await import('../github-delivery/slots.mjs');
              return withHostBudget(
                {
                  directory,
                  slots: 1,
                  exclusive: host.exclusive === true,
                  exclusiveResource: req.exclusiveResource,
                  resources: req.resources,
                  signal: req.signal,
                  onWait: async () => {
                    try {
                      await onWait?.('Waiting for host budget');
                    } catch {
                      /* observer cannot affect scheduling */
                    }
                  },
                },
                async () => {
                  if (req.signal?.aborted) throw new Error('Cancelled');
                  const latest = observedHost(
                    readConfig(
                      root,
                      assignedId && pool === 'local' ? undefined : pool,
                      !!assignedId,
                    ).hosts.find((h) => h.id === host.id),
                    root,
                  );
                  if (!latest || !matches(latest, req))
                    throw new Error('Host health or capacity expired while waiting');
                  return execute(latest);
                },
              );
            },
            resolve,
            reject,
            hosts,
            key: `${req.project}/${req.module}`,
            loadHosts: assignedId
              ? () =>
                  readConfig(root, pool === 'local' ? undefined : pool, true)
                    .hosts.map((h) => observedHost(h, root))
                    .filter((h) => h.id === assignedId && matches(h, req))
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
          if (!hosts.some((h) => available(state, h, req, limiter))) {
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
        hosts: config.hosts.map((h) => {
          const summary = { id: h.id, environment: h.environment, ...usage(state, h) };
          if (h.environment !== 'remote') return summary;
          const current = observedHost(h, root),
            health = current.health,
            now = Date.now();
          const source = process.env.KIT_POOL_STATE_DIRECTORY ? 'runtime' : 'inline';
          if (
            !health ||
            !['ready', 'stopped'].includes(health.status) ||
            !Number.isFinite(health.checkedAt) ||
            !Number.isFinite(health.ttlMs) ||
            health.ttlMs <= 0 ||
            !Number.isFinite(health.leaseUntil)
          )
            return { ...summary, health: { state: 'unknown', source } };
          const stale =
            health.checkedAt > now ||
            now - health.checkedAt > health.ttlMs ||
            (health.status === 'ready' && health.leaseUntil <= now);
          return {
            ...summary,
            health: {
              state: stale ? 'stale' : health.status,
              source,
              checkedAt: health.checkedAt,
              ttlMs: health.ttlMs,
              leaseUntil: health.leaseUntil,
              ...(!stale ? { capacity: { slots: current.slots, resources: current.resources } } : {}),
            },
          };
        }),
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
    const child = spawn(argv[0], [...argv.slice(1), host], {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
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
      return {
        ok: true,
        ...createPool(root, { pool: options.pool }).status(),
        scope: 'current process only',
      };
    if (action === 'refresh') {
      const host = config.hosts.find((h) => h.id === id(options.host, 'host id'));
      if (!host || host.environment !== 'remote' || !host.lifecycle)
        throw new Error('Remote host and configured lifecycle adapter required');
      if (options.check) {
        stateDirectory(true, root);
        return { ok: true, action, host: host.id, adapterConfigured: true };
      }
      const fresh = await refreshEvidence(root, host, () => invoke(host.lifecycle.health, host.id));
      return { ok: true, action, host: host.id, health: fresh.health.status };
    }
    if (!['start', 'stop'].includes(action)) throw new Error(`Unknown pool action: ${action}`);
    const host = config.hosts.find((h) => h.id === id(options.host, 'host id'));
    if (!host || host.environment !== 'remote' || !host.lifecycle)
      throw new Error('Remote host and configured lifecycle adapter required');
    if (
      !Number.isFinite(host.lifecycle.maxCost) ||
      !['start', 'stop', 'leases'].every((k) => Array.isArray(host.lifecycle[k]) && host.lifecycle[k].length)
    )
      throw new Error('Complete lifecycle adapters and budget required');
    const cost = Number(options.cost);
    if (options.cost === undefined || !Number.isFinite(cost) || cost < 0 || cost > host.lifecycle.maxCost)
      throw new Error('Explicit cost must be within the configured budget');
    if (options.check)
      return {
        ok: true,
        action,
        host: host.id,
        cost,
        budget: host.lifecycle.maxCost,
        adapterConfigured: true,
      };
    if (options.approve !== action) throw new Error(`Explicit --approve ${action} required`);
    const operation = async () => {
      const leases = await invoke(host.lifecycle.leases, host.id);
      if (
        !leases ||
        !Number.isInteger(leases.active) ||
        leases.active !== 0 ||
        usage(stateFor(root), host).slots !== 0
      )
        throw new Error('Cannot verify zero active leases');
      const before = await invoke(host.lifecycle.health, host.id);
      if (!before || !['ready', 'stopped'].includes(before.status))
        throw new Error('Cannot verify host health');
      if (
        (action === 'start' && before.status !== 'stopped') ||
        (action === 'stop' && before.status !== 'ready')
      )
        throw new Error('Unexpected current host state');
      const result = await invoke(host.lifecycle[action], host.id);
      if (!result || result.ok !== true || (action === 'stop' && result.leaseSafe !== true))
        throw new Error('Lifecycle adapter did not confirm success and lease-safe stop');
      const after = await invoke(host.lifecycle.health, host.id);
      if (after?.status !== (action === 'start' ? 'ready' : 'stopped'))
        throw new Error('Host readback did not confirm requested state');
      return after;
    };
    const after = stateDirectory(false, root)
      ? (await refreshEvidence(root, host, operation)).health
      : await operation();
    return { ok: true, action, host: host.id, cost, health: after.status };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
