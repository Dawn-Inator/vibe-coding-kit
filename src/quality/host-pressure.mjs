import { execFileSync } from 'node:child_process';
import { readFileSync, statfsSync } from 'node:fs';
import os from 'node:os';

const defaults = { maxLoadPerCpu: 1.5, minFreeMemoryRatio: 0.05, minFreeDiskGiB: 5 };

export function validatePressureOptions(options = {}) {
  if (!options || typeof options !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(options)))
    throw new TypeError('Expected pressure options object');
  const result = { ...defaults };
  for (const key of Reflect.ownKeys(options)) {
    const field = Object.getOwnPropertyDescriptor(options, key);
    if (!Object.hasOwn(defaults, key) || !field.enumerable || !Number.isFinite(field.value) ||
        field.value < 0 || (key === 'maxLoadPerCpu' && !field.value) ||
        (key === 'minFreeMemoryRatio' && field.value > 1))
      throw new TypeError('Invalid host pressure option: ' + String(key));
    result[key] = field.value;
  }
  return Object.freeze(result);
}

// Free pages alone omit reclaimable memory on Unix. Keep the macOS query
// out of SQLite transactions and rate-limit sampling at the admission site.
function memoryRatio(host) {
  if (host.platform === 'darwin') {
    const output = host.exec('/usr/bin/memory_pressure', ['-Q'], {
      encoding: 'utf8', env: { LC_ALL: 'C', LANG: 'C' }, stdio: 'pipe',
      timeout: 1000, killSignal: 'SIGKILL', maxBuffer: 16384,
    });
    return Number(/^System-wide memory free percentage:[ \t]*(\d+)%\r?$/m.exec(output)?.[1]) / 100;
  }
  if (host.platform === 'linux') {
    const info = host.read('/proc/meminfo', 'utf8');
    const available = Number(/^MemAvailable:\s*(\d+) kB$/m.exec(info)?.[1]);
    const total = Number(/^MemTotal:\s*(\d+) kB$/m.exec(info)?.[1]);
    return available / total;
  }
  return host.os.freemem() / host.os.totalmem();
}

// Windows returns all zeros for loadavg(). Use busy time between polls
// instead. It saturates at one, so cap the high threshold at 95% there.
const previous = new WeakMap();
function cpuPressure(host, threshold) {
  if (host.platform !== 'win32') {
    const cores = host.os.availableParallelism();
    const [load] = host.os.loadavg();
    if (!Number.isSafeInteger(cores) || cores < 1 || !Number.isFinite(load) || load < 0) return 'unknown';
    return load / cores >= threshold ? 'high' : 'normal';
  }
  const cpus = host.os.cpus();
  if (!cpus.length) return 'unknown';
  let total = 0, idle = 0;
  for (const { times } of cpus) {
    const ticks = [times.user, times.nice, times.sys, times.idle, times.irq];
    if (!ticks.every(t => Number.isSafeInteger(t) && t >= 0)) return 'unknown';
    total += ticks.reduce((sum, t) => sum + t, 0);
    idle += times.idle;
  }
  const last = previous.get(host);
  previous.set(host, { total, idle, count: cpus.length });
  if (!last || last.count !== cpus.length || total <= last.total || idle < last.idle) return 'unknown';
  const busy = 1 - (idle - last.idle) / (total - last.total);
  if (busy < 0) return 'unknown';
  return busy >= Math.min(threshold, 0.95) ? 'high' : 'normal';
}

const local = { platform: process.platform, os, statfs: statfsSync, exec: execFileSync, read: readFileSync };

export function sampleHostPressure(dir, options = {}, host = local) {
  const limits = validatePressureOptions(options);
  try {
    const cpu = cpuPressure(host, limits.maxLoadPerCpu);
    if (cpu === 'high') return 'high';
    const { bsize, bavail } = host.statfs(dir, { bigint: true });
    if (typeof bsize !== 'bigint' || typeof bavail !== 'bigint' || bsize <= 0n || bavail < 0n) return 'unknown';
    if (Number(bsize * bavail) / 2 ** 30 < limits.minFreeDiskGiB) return 'high';
    const ratio = memoryRatio(host);
    if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) return 'unknown';
    return ratio < limits.minFreeMemoryRatio ? 'high' : cpu;
  } catch {
    return 'unknown';
  }
}
