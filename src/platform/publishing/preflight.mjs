const categories = ['host', 'database', 'network', 'secrets', 'builder', 'observability'];
const revision = /^[a-f0-9]{40,64}$/;
export function defaults() {
  return { checks: [], maxAgeMs: 900000 };
}
export function validate(c) {
  const e = [];
  const checks = Array.isArray(c?.checks) ? c.checks : [];
  if (
    !Array.isArray(c?.checks) ||
    checks.some(
      (x) =>
        !x || typeof x.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(x.id) || !categories.includes(x.category),
    ) ||
    new Set(checks.map((x) => x?.id)).size !== checks.length
  )
    e.push('checks must have unique IDs and valid categories');
  if (!Number.isSafeInteger(c?.maxAgeMs) || c.maxAgeMs <= 0) e.push('maxAgeMs must be positive');
  return e;
}
export function plan(c, ctx) {
  return {
    module: 'preflight',
    stage: ctx.stage,
    revision: ctx.revision ?? null,
    checks: c.checks.map((x) => ({ ...x, mode: 'read-only' })),
    concurrency: 'parallel',
    action: 'inspect-only',
  };
}
export function evaluate(c, input, ctx) {
  const findings = [],
    add = (code) => findings.push({ code });
  if (validate(c).length) return { ok: false, findings: [{ code: 'invalid-config' }] };
  if (!revision.test(ctx.revision || '')) add('revision-required');
  for (const category of categories) if (!c.checks.some((x) => x.category === category)) add('category-unbound');
  const observations = Array.isArray(input?.checks) ? input.checks : [];
  if (!Array.isArray(input?.checks)) add('evidence-missing');
  for (const check of c.checks) {
    const matches = observations.filter((x) => x?.id === check.id);
    if (matches.length !== 1) {
      add('check-count-invalid');
      continue;
    }
    const x = matches[0];
    if (
      x.category !== check.category ||
      x.revision !== ctx.revision ||
      x.project !== ctx.project ||
      x.stage !== ctx.stage
    )
      add('check-scope-mismatch');
    if (!Number.isFinite(x.observedAt) || x.observedAt > ctx.now || ctx.now - x.observedAt > c.maxAgeMs)
      add('check-evidence-stale');
    if (x.status !== 'healthy' || typeof x.evidenceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(x.evidenceDigest))
      add('check-unhealthy');
  }
  return { ok: findings.length === 0, findings };
}
export function example(ctx) {
  const checks = categories.map((category) => ({ id: category, category }));
  return {
    config: { checks, maxAgeMs: 900000 },
    input: {
      checks: checks.map((x) => ({
        ...x,
        project: ctx.project,
        stage: ctx.stage,
        revision: ctx.revision || 'a'.repeat(40),
        observedAt: ctx.now,
        status: 'healthy',
        evidenceDigest: 'b'.repeat(64),
      })),
    },
  };
}

// Adapters are injected by the caller; they must perform read-only checks.
export async function collect(config, ctx, adapters, options = {}) {
  if (validate(config).length) throw new Error('Invalid preflight configuration');
  const concurrency = options.concurrency ?? 4,
    timeoutMs = options.timeoutMs ?? 10000;
  if (
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 32 ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 120000
  )
    throw new Error('Invalid collection limits');
  const results = new Array(config.checks.length);
  let next = 0;
  async function worker() {
    while (next < config.checks.length) {
      const i = next++,
        check = config.checks[i],
        adapter = adapters?.[check.id];
      const base = {
        ...check,
        project: ctx.project,
        stage: ctx.stage,
        revision: ctx.revision,
        observedAt: Date.now(),
      };
      if (typeof adapter !== 'function') {
        results[i] = { ...base, status: 'unavailable' };
        continue;
      }
      const controller = new AbortController();
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('timeout'));
          }, timeoutMs);
        });
        const result = await Promise.race([
          Promise.resolve().then(() => adapter({ ...ctx, check: { ...check }, signal: controller.signal })),
          timeout,
        ]);
        results[i] = {
          ...base,
          observedAt: Date.now(),
          status:
            result?.status === 'healthy' && /^[a-f0-9]{64}$/.test(result?.evidenceDigest || '')
              ? 'healthy'
              : 'failed',
          ...(result?.status === 'healthy' && /^[a-f0-9]{64}$/.test(result?.evidenceDigest || '')
            ? { evidenceDigest: result.evidenceDigest }
            : {}),
        };
      } catch (err) {
        results[i] = { ...base, observedAt: Date.now(), status: controller.signal.aborted ? 'timeout' : 'failed' };
      } finally {
        clearTimeout(timer);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, config.checks.length) }, worker));
  return { checks: results };
}
