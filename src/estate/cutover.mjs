import { canonical, digest } from './digest.mjs';
import { validateEstate } from './model.mjs';

function snapshot(s, source, target) {
  if (
    !s ||
    typeof s.version !== 'string' ||
    !s.version ||
    !s.weights ||
    Array.isArray(s.weights) ||
    typeof s.weights !== 'object'
  )
    throw new Error('invalid traffic snapshot');
  const entries = Object.entries(s.weights);
  if (
    !entries.length ||
    entries.some(([k, v]) => !k || !Number.isInteger(v) || v < 0 || v > 100) ||
    entries.reduce((n, [, v]) => n + v, 0) !== 100 ||
    !Object.hasOwn(s.weights, source) ||
    !Object.hasOwn(s.weights, target)
  )
    throw new Error('invalid traffic weights');
  return { version: s.version, weights: Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b))) };
}
const sameWeights = (a, b) => canonical(a.weights) === canonical(b.weights);
export function planCutover(model, request, initial) {
  const errors = validateEstate(model);
  if (errors.length) throw new Error(`invalid estate: ${errors.join('; ')}`);
  const stage = model.stages.find((s) => s.id === request.stage);
  const service = stage?.services.find((s) => s.id === request.service);
  if (
    !service ||
    typeof request.source !== 'string' ||
    typeof request.target !== 'string' ||
    !service.hosts.includes(request.source) ||
    !service.hosts.includes(request.target) ||
    request.source === request.target
  )
    throw new Error('invalid stage, service or hosts');
  if (typeof request.revision !== 'string' || !/^[0-9a-f]{40}$/.test(request.revision))
    throw new Error('invalid revision');
  if (!['canary', 'blue-green'].includes(request.strategy)) throw new Error('invalid strategy');
  const initialSnapshot = snapshot(initial, request.source, request.target);
  if (Object.keys(initialSnapshot.weights).some((id) => !service.hosts.includes(id)))
    throw new Error('traffic host outside service');
  if (initialSnapshot.weights[request.source] <= 0 || initialSnapshot.weights[request.target] !== 0)
    throw new Error('initial source or target traffic invalid');
  const steps = request.strategy === 'canary' ? request.steps : [100];
  if (
    !Array.isArray(steps) ||
    !steps.length ||
    steps.at(-1) !== 100 ||
    steps.some((n, i) => !Number.isInteger(n) || n <= 0 || n > 100 || (i && n <= steps[i - 1]))
  )
    throw new Error('invalid steps');
  if (request.strategy === 'canary' && (steps.length < 2 || steps[0] === 100))
    throw new Error('canary requires an intermediate step');
  const sourceWeight = initialSnapshot.weights[request.source];
  const moved = steps.map((percent) => Math.round((sourceWeight * percent) / 100));
  if (
    moved.some(
      (n, i) => n <= 0 || (i < moved.length - 1 && n >= sourceWeight) || (i > 0 && n <= moved[i - 1]),
    )
  )
    throw new Error('steps produce no-op or premature full cutover');
  if (model.tier === 'scale' && stage.id === 'prod') {
    const zones = new Set(
      Object.entries(initialSnapshot.weights)
        .filter(([id, weight]) => id !== request.source && weight > 0)
        .map(([id]) => stage.hosts.find((h) => h.id === id)?.zone),
    );
    zones.add(stage.hosts.find((h) => h.id === request.target).zone);
    if (zones.has(undefined) || zones.size < 2) throw new Error('remaining traffic must span two zones');
  }
  const intent = {
    modelHash: digest(model),
    project: model.project,
    stage: request.stage,
    service: request.service,
    source: request.source,
    target: request.target,
    revision: request.revision,
    strategy: request.strategy,
    steps: [...steps],
    initial: initialSnapshot,
  };
  const freeze = (value) => {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  };
  return { mode: 'preview', intent: freeze(intent), digest: digest(intent) };
}
// Adapter supplies a fenced lease, atomic compare-and-swap traffic writes, health and drain.
export async function executeCutover(model, request, initial, adapter) {
  const plan = planCutover(model, request, initial);
  if (request.execute !== true) return plan;
  if (
    request.approvedDigest !== plan.digest ||
    typeof adapter?.authorize !== 'function' ||
    (await adapter.authorize(plan.digest, plan.intent)) !== true
  )
    throw new Error('approval required');
  for (const name of ['withLease', 'readTraffic', 'writeTraffic', 'health', 'drain', 'readDrain']) {
    if (typeof adapter[name] !== 'function') throw new Error(`adapter ${name} required`);
  }
  return adapter.withLease(plan.intent, async (lease) => {
    if (!lease || typeof lease.token !== 'string' || !lease.token) throw new Error('fenced lease required');
    const intent = plan.intent;
    let uncertain = false,
      drainStarted = false;
    const evidence = [];
    let current = snapshot(await adapter.readTraffic(intent, lease), intent.source, intent.target);
    if (canonical(current) !== canonical(intent.initial)) throw new Error('initial traffic changed');
    const check = async () => {
      const h = await adapter.health(intent, lease);
      if (h?.healthy !== true || h.revision !== intent.revision || h.target !== intent.target)
        throw new Error('target health unverified');
      evidence.push({ type: 'healthy', target: h.target, revision: h.revision });
    };
    const write = async (desired) => {
      const expected = current;
      try {
        await adapter.writeTraffic(intent, expected, desired, lease);
      } catch (cause) {
        uncertain = true;
        let observed;
        try {
          observed = snapshot(await adapter.readTraffic(intent, lease), intent.source, intent.target);
        } catch {
          throw new Error('traffic write uncertain; readback unavailable', { cause });
        }
        if (sameWeights(observed, desired)) {
          current = observed;
          evidence.push({ type: 'write-uncertain-observed', version: observed.version });
        } else if (canonical(observed) === canonical(expected))
          throw new Error('traffic write failed; unchanged', { cause });
        else throw new Error('traffic write uncertain; external change', { cause });
        throw new Error('traffic write uncertain; observed desired state', { cause });
      }
      uncertain = true;
      const observed = snapshot(await adapter.readTraffic(intent, lease), intent.source, intent.target);
      if (!sameWeights(observed, desired) || observed.version === expected.version) {
        uncertain = true;
        throw new Error('traffic readback mismatch');
      }
      uncertain = false;
      current = observed;
      evidence.push({ type: 'traffic', version: observed.version, weights: observed.weights });
    };
    try {
      await check();
      const share = intent.initial.weights[intent.source];
      for (const percent of intent.steps) {
        const moved = Math.round((share * percent) / 100);
        const weights = { ...intent.initial.weights, [intent.source]: share - moved, [intent.target]: moved };
        await write({ weights });
        await check();
      }
      // Guard immediately before drain: traffic must still match the final verified snapshot.
      const confirmed = snapshot(await adapter.readTraffic(intent, lease), intent.source, intent.target);
      if (canonical(confirmed) !== canonical(current) || confirmed.weights[intent.source] !== 0)
        throw new Error('traffic changed before drain');
      await check();
      drainStarted = true;
      await adapter.drain(intent, current, lease);
      const drained = await adapter.readDrain(intent, lease);
      if (drained?.source !== intent.source || drained.drained !== true) throw new Error('drain unverified');
      evidence.push({ type: 'drained', source: intent.source });
      return { ok: true, digest: plan.digest, evidence };
    } catch (cause) {
      // Never overwrite a concurrent change. Drain failures are uncertain and require reconciliation.
      let rollback = 'not-attempted';
      try {
        if (uncertain || drainStarted)
          return {
            ok: false,
            digest: plan.digest,
            error: cause.message,
            rollback: 'reconciliation-required',
            evidence,
            reconciliationRequired: true,
          };
        const observed = snapshot(await adapter.readTraffic(intent, lease), intent.source, intent.target);
        if (canonical(observed) === canonical(current) && !sameWeights(observed, intent.initial)) {
          await adapter.writeTraffic(intent, observed, { weights: intent.initial.weights }, lease);
          const restored = snapshot(await adapter.readTraffic(intent, lease), intent.source, intent.target);
          rollback =
            sameWeights(restored, intent.initial) && restored.version !== observed.version
              ? 'verified'
              : 'unverified';
        } else if (canonical(observed) !== canonical(current)) rollback = 'external-change';
        else rollback = 'unchanged';
      } catch {
        rollback = 'unverified';
      }
      return {
        ok: false,
        digest: plan.digest,
        error: cause.message,
        rollback,
        evidence,
        reconciliationRequired: true,
      };
    }
  });
}
