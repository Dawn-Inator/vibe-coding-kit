export const defaults = () => ({ baseline: {} });
export function validate(c) {
  return !c?.baseline ||
    typeof c.baseline !== 'object' ||
    Array.isArray(c.baseline) ||
    Object.values(c.baseline).some((n) => !Number.isInteger(n) || n < 0)
    ? ['baseline 必须为非负整数映射']
    : [];
}
export const plan = (c) => ({ action: 'compare-debt-baseline', baseline: c.baseline });
export function evaluate(c, input) {
  if (
    !input?.counts ||
    typeof input.counts !== 'object' ||
    Array.isArray(input.counts) ||
    !Object.keys(c.baseline || {}).length
  )
    return { ok: false, findings: [{ code: 'missing-debt-evidence' }] };
  const findings = [];
  for (const key of new Set([...Object.keys(c.baseline), ...Object.keys(input.counts)])) {
    const n = input.counts[key],
      baseline = c.baseline[key];
    if (!Number.isInteger(n) || n < 0) findings.push({ code: 'invalid-debt-count', category: key });
    else if (baseline === undefined || n > baseline)
      findings.push({ code: 'debt-increased', category: key, baseline: baseline ?? 0, actual: n });
  }
  return { ok: findings.length === 0, findings };
}
export const example = () => ({ config: { baseline: { lint: 2 } }, input: { counts: { lint: 1 } } });
