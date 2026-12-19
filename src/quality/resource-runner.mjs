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
export function createResourceRunner(projectRoot, capacities, { timeoutMs } = {}) {
  if (!isAbsolute(projectRoot)) throw new Error('Expected absolute checkout');
  const git = flag => realpathSync(execFileSync('git', ['rev-parse', '--path-format=absolute', flag], {
    cwd: projectRoot, encoding: 'utf8', stdio: 'pipe', env: sanitizedGitEnv(), timeout: 15000,
  }).replace(/\r?\n$/, ''));
  if (git('--show-toplevel') !== realpathSync(projectRoot)) throw new Error('Expected Git checkout root');
  const common = git('--git-common-dir');
  const limits = Object.freeze({ ...capacities });
  const stats = combineResourceStats([]);
  return Object.freeze({
    stats: () => ({ ...stats }),
    runSync(request, execute) {
      if (typeof execute !== 'function') throw new TypeError('Expected synchronous resource operation');
      const lease = acquireResourcesSync(common, limits, request, { timeoutMs });
      const start = performance.now();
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
