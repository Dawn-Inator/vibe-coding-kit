const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export function defaults() {
  return { version: '', build: null, targets: [] };
}
export function validate(c) {
  const e = [];
  if (!c || typeof c !== 'object') return ['配置必须是对象'];
  if (c.version && !semver.test(c.version)) e.push('version 必须是三段数字版本');
  if (c.build != null && (!Number.isSafeInteger(c.build) || c.build < 1 || c.build > 2100000000))
    e.push('build 必须是 1 至 2100000000 的整数');
  if (
    !Array.isArray(c.targets) ||
    c.targets.some((x) => typeof x !== 'string' || !x) ||
    new Set(c.targets).size !== c.targets.length
  )
    e.push('targets 必须是唯一的非空字符串数组');
  return e;
}
export function generate(version, build, targets) {
  const config = { version, build, targets };
  const errors = validate(config);
  if (errors.length || !version || !build || !targets.length)
    throw new Error(errors.join('; ') || '版本、构建号及目标必填');
  return Object.fromEntries(targets.map((target) => [target, { version, build }]));
}
export function plan(c, ctx) {
  return {
    module: 'versioning',
    stage: ctx.stage,
    targets: c.targets,
    version: c.version,
    build: c.build,
    action: 'verify-version-parity',
  };
}
export function evaluate(c, input) {
  const findings = [];
  if (validate(c).length || !c.version || !c.build || !c.targets?.length)
    findings.push({ code: 'version-config-incomplete' });
  for (const target of c.targets || []) {
    const v = input?.targets?.[target];
    if (!v || v.version !== c.version || v.build !== c.build) findings.push({ code: 'version-mismatch', target });
  }
  return { ok: findings.length === 0, findings };
}
export function example() {
  const config = { version: '1.2.3', build: 42, targets: ['frontend', 'backend', 'android', 'ios'] };
  return { config, input: { targets: generate(config.version, config.build, config.targets) } };
}
