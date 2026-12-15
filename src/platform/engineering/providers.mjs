export function defaults() {
  return { providers: [] };
}
export function validate(c) {
  if (!Array.isArray(c?.providers)) return ['providers must be an array'];
  const ids = new Set(),
    errors = [];
  for (const p of c.providers) {
    if (
      !p.id ||
      ids.has(p.id) ||
      !Number.isInteger(p.timeoutMs) ||
      p.timeoutMs < 1 ||
      !Number.isInteger(p.retries) ||
      p.retries < 0 ||
      p.retries > 5 ||
      !Number.isInteger(p.backoffMs) ||
      p.backoffMs < 0
    )
      errors.push('invalid provider policy');
    ids.add(p.id);
  }
  return errors;
}
export function plan(c) {
  return {
    providers: c.providers.map(({ id, timeoutMs, retries, backoffMs }) => ({ id, timeoutMs, retries, backoffMs })),
  };
}
// Inject transport and fallback; cancellation requires the transport to honor AbortSignal.
export async function callProvider(
  policy,
  transport,
  request,
  { fallback, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {},
) {
  let last;
  for (let i = 0; i <= policy.retries; i++) {
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => transport(request, { signal: controller.signal, attempt: i })),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            const error = new Error('provider timeout');
            error.code = 'TIMEOUT';
            reject(error);
          }, policy.timeoutMs);
        }),
      ]);
    } catch (error) {
      last = error;
      if (i === policy.retries || !(error?.retryable === true || error?.code === 'TIMEOUT')) break;
      await wait(policy.backoffMs * 2 ** i);
    } finally {
      clearTimeout(timer);
    }
  }
  if (fallback) return fallback(request, last);
  throw last;
}
export function evaluate(c, input) {
  const findings = [];
  if (validate(c).length || !c.providers.length) findings.push({ code: 'configuration-unbound' });
  for (const p of c.providers) {
    const o = input?.providers?.[p.id];
    if (
      !o ||
      o.timeoutMs !== p.timeoutMs ||
      o.retries !== p.retries ||
      o.backoffMs !== p.backoffMs ||
      o.fallbackVerified !== true
    )
      findings.push({ code: 'provider-policy-unverified', provider: p.id });
  }
  return { ok: !findings.length, findings };
}
export function example() {
  return {
    config: { providers: [{ id: 'primary', timeoutMs: 1000, retries: 1, backoffMs: 50 }] },
    input: { providers: { primary: { timeoutMs: 1000, retries: 1, backoffMs: 50, fallbackVerified: true } } },
  };
}
