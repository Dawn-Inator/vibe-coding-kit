import { performance } from 'node:perf_hooks';
import { recentVerificationPressure } from '../worktrees/finish-metrics.mjs';
import { sampleHostPressure, validatePressureOptions } from './host-pressure.mjs';

// One sampler per runner. No I/O until a pressure-sensitive command requests
// admission. A monotonic clock keeps cache lifetimes independent of wall time.
export function createVerificationPressure(stateDir, options = {}, {
  now = () => performance.now(), history = recentVerificationPressure, sample = sampleHostPressure,
} = {}) {
  if (typeof stateDir !== 'string' || !stateDir) throw new TypeError('Expected verification state directory');
  const limits = validatePressureOptions(options);
  let nextHistory = -Infinity, nextHost = -Infinity;
  let congested = false, signal = 'unknown';
  return () => {
    if (now() >= nextHistory) {
      // Diagnostics are optional. Missing history leaves live sampling in control.
      try { congested = history(stateDir) === true; }
      catch { congested = false; }
      nextHistory = now() + 60000;
    }
    if (congested) return 'high';
    if (now() >= nextHost) {
      try {
        const value = sample(stateDir, limits);
        signal = value === 'normal' || value === 'high' ? value : 'unknown';
      } catch { signal = 'unknown'; }
      nextHost = now() + 1000;
    }
    return signal;
  };
}
