import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { sanitizedGitEnv } from '../git-environment.mjs';
import { acquireResourcesSync } from './resource-pool.mjs';

const fields = ['resourceRequests', 'resourceWaitMs', 'resourceMaxWaitMs', 'resourceRunMs'];

// Each suite has its own counters, including the wait for all requested
// resources as a single interval. Concurrent intervals may overlap.
export function combineResourceStats(rows) {
  const result = Object.fromEntries(fields.map(key => [key, 0]));
  for (const row of rows) {
    for (const key of fields) {
      const value = row?.[key];
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid resource statistics');
      result[key] = key === 'resourceMaxWaitMs' ? Math.max(result[key], value) : result[key] + value;
      if (!Number.isSafeInteger(result[key])) throw new Error('Resource statistics overflow');
    }
    if (row.resourceMaxWaitMs > row.resourceWaitMs) throw new Error('Invalid resource wait');
  }
  return result;
}

// Resolve the common directory ourselves, never from a child report or a
// caller's GIT_DIR. The same local clone is the scheduling boundary.
export function createResourceRunner(projectRoot, capacities, { timeoutMs, pressureResource, pressure } = {}) {
  if (!isAbsolute(projectRoot)) throw new Error('Expected absolute checkout');
  const limits = Object.freeze({ ...capacities });
  const adaptive = pressureResource !== undefined || pressure !== undefined;
  if (adaptive && (typeof pressure !== 'function' || typeof pressureResource !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(pressureResource) ||
      !Object.hasOwn(limits, pressureResource) ||
      !Number.isSafeInteger(limits[pressureResource]) || limits[pressureResource] < 1))
    throw new TypeError('Expected a configured pressure resource and a synchronous pressure probe');
  const git = flag => realpathSync(execFileSync('git', ['rev-parse', '--path-format=absolute', flag], {
    cwd: projectRoot, encoding: 'utf8', stdio: 'pipe', env: sanitizedGitEnv(), timeout: 15000,
  }).replace(/\r?\n$/, ''));
  if (git('--show-toplevel') !== realpathSync(projectRoot)) throw new Error('Expected Git checkout root');
  const common = git('--git-common-dir');
  const stats = combineResourceStats([]);
  const pressureStats = { sampled: 0, limited: 0 };
  return Object.freeze({
    stats: () => ({ ...stats }),
    pressureStats: () => ({ ...pressureStats }),
    runSync(request, execute) {
      if (typeof execute !== 'function') throw new TypeError('Expected synchronous resource operation');
      const heavy = adaptive && Object.hasOwn(request, pressureResource);
      const lease = acquireResourcesSync(common, limits, request,
        heavy ? { timeoutMs, pressureResource, pressure } : { timeoutMs });
      const start = performance.now();
      // Count admissions, not polls. A fixed one-slot resource never samples.
      if (heavy && limits[pressureResource] > 1) {
        pressureStats.sampled++;
        if (lease.pressureLimited) pressureStats.limited++;
      }
      stats.resourceRequests++;
      stats.resourceWaitMs += lease.waitMs;
      stats.resourceMaxWaitMs = Math.max(stats.resourceMaxWaitMs, lease.waitMs);
      let pending = false;
      try {
        const result = execute();
        if (typeof result?.then === 'function') {
          // Never return a provisional success or free a live async job.
          pending = true;
          Promise.resolve(result).then(lease.release, lease.release);
          throw new TypeError('Expected synchronous resource result');
        }
        return result;
      } finally {
        stats.resourceRunMs += Math.round(performance.now() - start);
        if (!pending) lease.release();
      }
    },
  });
}
