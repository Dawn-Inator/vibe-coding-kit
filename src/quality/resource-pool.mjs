// One trusted account and PID namespace per local Git common directory.
// Leases cover the caller's lifetime: drain children before releasing.
// No wall-clock expiry. A slow or suspended owner still holds its slots.
import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const requireBuiltin = createRequire(import.meta.url);
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

function amounts(value) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    throw new TypeError('Expected resource map');
  const map = Object.create(null);
  const keys = Reflect.ownKeys(value);
  if (!keys.length || keys.length > 128) throw new TypeError('Expected 1–128 resources');
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(key) ||
        !field.enumerable || !Number.isSafeInteger(field.value) || field.value < 1)
      throw new TypeError('Invalid resource name or amount');
    map[key] = field.value;
  }
  return map;
}

function validate(capacities, request) {
  const limits = amounts(capacities);
  const needs = amounts(request);
  for (const key of Object.keys(needs)) {
    if (!limits[key] || needs[key] > limits[key]) throw new RangeError('Unavailable resource: ' + key);
  }
  return { limits, needs };
}

function trusted(stat) {
  return !process.getuid || (stat.uid === process.getuid() && !(stat.mode & 0o022));
}

function transaction(dir, busyMs, operation) {
  if (!isAbsolute(dir) || realpathSync(dir) !== resolve(dir)) throw new Error('Unsafe resource pool path');
  const base = lstatSync(dir);
  if (!base.isDirectory() || !trusted(base)) throw new Error('Unsafe resource pool directory');
  const path = join(dir, 'verification-resources.sqlite');
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    let file = lstatSync(path + suffix, { throwIfNoEntry: false });
    // On macOS a concurrent SQLite commit can unlink the rollback journal
    // during lstat. Recheck the path once and validate the new snapshot.
    if (suffix === '-journal' && file?.nlink === 0 && file.isFile() && trusted(file))
      file = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1 || !trusted(file))) throw new Error('Unsafe resource pool database');
  }
  const { DatabaseSync } = requireBuiltin('node:sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout=${busyMs}; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS leases (
        seq INTEGER PRIMARY KEY, token TEXT UNIQUE NOT NULL, pid INTEGER NOT NULL,
        held INTEGER NOT NULL CHECK(held IN (0,1)), passes INTEGER NOT NULL DEFAULT 0,
        limits TEXT NOT NULL, needs TEXT NOT NULL
      ) STRICT;`);
    const result = operation(db);
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}

function dead(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 2147483647) throw new Error('Invalid resource owner');
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}

// Atomic admission. Respect FIFO for any shared bottleneck. If an older
// request is stuck on a different resource, permit bounded backfill of
// otherwise idle capacity (e.g. run web while another race slot is busy).
function admit(db, ticket) {
  const { token, needs, limits } = ticket;
  const active = new Map(), earlier = [], bypass = [];
  let found = false;
  for (const row of db.prepare('SELECT * FROM leases ORDER BY seq').all()) {
    if (dead(row.pid)) {
      db.prepare('DELETE FROM leases WHERE token=?').run(row.token);
      continue;
    }
    if (row.token === token) {
      // Publish changes to the waiting limit in place. Other clients need
      // to see which resource is blocked to backfill unrelated work.
      if (row.limits !== JSON.stringify(limits))
        db.prepare('UPDATE leases SET limits=? WHERE token=?').run(JSON.stringify(limits), token);
      found = true;
      continue;
    }
    const other = validate(JSON.parse(row.limits), JSON.parse(row.needs));
    if (!row.held) {
      if (!found) earlier.push({ ...other, token: row.token, passes: row.passes });
      continue;
    }
    for (const [key, count] of Object.entries(other.needs)) {
      // During a rollout obey the tighter limit of overlapping owners.
      const held = active.get(key) ?? { used: 0, limit: Infinity };
      active.set(key, { used: held.used + count, limit: Math.min(held.limit, other.limits[key]) });
    }
  }
  if (!found) {
    db.prepare('INSERT INTO leases(token,pid,held,limits,needs) VALUES(?,?,0,?,?)')
      .run(token, process.pid, JSON.stringify(limits), JSON.stringify(needs));
  }
  function short(job, key) {
    const held = active.get(key);
    return held && job.needs[key] > Math.min(held.limit, job.limits[key]) - held.used;
  }
  if (Object.keys(needs).some(key => short(ticket, key))) return false;
  for (const prior of earlier) {
    const keys = Object.keys(prior.needs);
    if (!keys.some(key => needs[key])) continue;
    if (prior.passes >= 8 || !keys.some(key => short(prior, key)) ||
        keys.some(key => needs[key] && short(prior, key))) return false;
    bypass.push(prior.token);
  }
  for (const id of bypass) db.prepare('UPDATE leases SET passes=passes+1 WHERE token=?').run(id);
  db.prepare('UPDATE leases SET held=1 WHERE token=?').run(token);
  return true;
}

function reservation(dir, capacities, request, { timeoutMs = 3600000, signal, pressure, pressureResource } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0) throw new RangeError('Invalid resource timeout');
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError('Invalid resource signal');
  const ticket = { ...validate(capacities, request), token: randomUUID() };
  if (pressureResource !== undefined) {
    if (typeof pressureResource !== 'string' || typeof pressure !== 'function' ||
        ticket.needs[pressureResource] !== 1)
      throw new TypeError('Expected a pressure function and one requested unit of pressureResource');
  } else if (pressure !== undefined && (typeof pressure !== 'function' ||
      ticket.needs.candidate !== 1 || Object.keys(ticket.needs).length !== 1))
    throw new TypeError('Pressure sampling requires a function and a single candidate request');
  const target = pressureResource ?? 'candidate';
  const ceiling = ticket.limits[target];
  const start = performance.now();
  const elapsed = () => performance.now() - start;
  let registered = false;
  let pressureLimited = false, nextSample = 0;
  function release() {
    if (!registered) return;
    transaction(dir, 5000, db => db.prepare('DELETE FROM leases WHERE token=? AND pid=?').run(ticket.token, process.pid));
    registered = false;
  }
  function check() {
    signal?.throwIfAborted();
    if (elapsed() >= timeoutMs) throw Object.assign(new Error('Resource queue timeout'), { code: 'ETIMEDOUT' });
  }
  function poll() {
    signal?.throwIfAborted();
    // Sample outside the write transaction. A failed or unavailable probe
    // still permits one owner of the selected resource to make progress.
    if (pressure && ceiling > 1 && elapsed() >= nextSample) {
      let constrained;
      try {
        const sample = pressure();
        if (sample instanceof Promise) sample.catch(() => {});
        constrained = sample !== 'normal';
      } catch { constrained = true; }
      ticket.limits[target] = constrained ? 1 : ceiling;
      pressureLimited ||= constrained;
      nextSample = elapsed() + 500;
      signal?.throwIfAborted();
    }
    let acquired;
    try {
      acquired = transaction(dir, Math.min(50, timeoutMs), db => {
        if (timeoutMs) check();
        return admit(db, ticket);
      });
      registered = true;
    } catch (error) {
      if (error.errcode !== 5) throw error; // SQLITE_BUSY
    }
    if (acquired) return Object.freeze({ waitMs: Math.round(elapsed()), pressureLimited, release });
    check();
    return null;
  }
  return { poll, release, signal, interval: () => Math.max(1, Math.min(50, timeoutMs - elapsed())) };
}

export function acquireResourcesSync(stateDir, capacities, request, options) {
  const queue = reservation(stateDir, capacities, request, options);
  try {
    for (;;) {
      const lease = queue.poll();
      if (lease) return lease;
      Atomics.wait(sleepCell, 0, 0, queue.interval());
    }
  } catch (error) {
    queue.release();
    throw error;
  }
}

export async function acquireResources(stateDir, capacities, request, options) {
  const queue = reservation(stateDir, capacities, request, options);
  try {
    for (;;) {
      const lease = queue.poll();
      if (lease) return lease;
      await delay(queue.interval(), undefined, { signal: queue.signal });
    }
  } catch (error) {
    queue.release();
    throw error;
  }
}
