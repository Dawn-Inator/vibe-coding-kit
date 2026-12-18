import os from 'node:os';

function localPressure() {
  const free = Math.min(os.freemem(), process.availableMemory?.() ?? Infinity);
  return { freeRatio: free / os.totalmem(), load: os.loadavg()[0] / os.availableParallelism() };
}

// Admission only. A reduced budget never preempts a lease and never replaces host
// capability, resource, health or cross-process checks. Re-evaluate on queue events,
// not per host alias or per task in a placement batch.
export function createAdaptiveLimit(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new Error('Invalid adaptive options');
  const { sample = localPressure, now = () => performance.now(), onDecision } = options;
  if (typeof sample !== 'function' || typeof now !== 'function' ||
      (onDecision !== undefined && typeof onDecision !== 'function'))
    throw new Error('Invalid adaptive sampler');
  const budgets = new Map();
  return (host, occupied, waiting) => {
    const { physicalHost, physicalSlots } = host;
    if (host.environment !== 'local') return physicalSlots;
    let state = budgets.get(physicalHost);
    if (!state) {
      state = { limit: physicalSlots, last: -Infinity, spare: 0 };
      budgets.set(physicalHost, state);
    }
    state.limit = Math.min(state.limit, physicalSlots);
    let reason = 'unavailable';
    try {
      const time = now();
      if (!Number.isFinite(time)) throw new Error('Clock unavailable');
      if (time >= state.last && time - state.last < 1000) return state.limit;
      state.last = time;
      const { freeRatio, load } = sample();
      if (!Number.isFinite(freeRatio) || freeRatio < 0 || freeRatio > 1 ||
          !Number.isFinite(load) || load < 0) throw new Error('Invalid pressure');
      if (freeRatio < 0.12 || load > 1.2) {
        state.limit = freeRatio < 0.05 ? 1 : Math.max(1, Math.floor(state.limit / 2));
        state.spare = 0;
        reason = 'pressure';
      } else if (freeRatio >= 0.25 && load < 0.8 && occupied + waiting > state.limit) {
        if (++state.spare >= 2) {
          state.limit = Math.min(physicalSlots, state.limit + 1);
          state.spare = 0;
        }
        reason = 'spare';
      } else {
        state.spare = 0;
        reason = 'steady';
      }
    } catch {
      state.spare = 0;
      state.limit = 1;
    }
    try {
      onDecision?.({ physicalHost, limit: state.limit, reason });
    } catch {
      // Observability must not change admission.
    }
    return state.limit;
  };
}
