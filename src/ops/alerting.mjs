// Pure alert planning: external transport is deliberately opt-in and separate.
const ID = /^[a-z][a-z0-9-]{0,62}$/;
const CODE = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/;
const LEVELS = { info: 0, warning: 1, critical: 2 };
const OBJECT_FIELDS = ['objectId', 'resourceId', 'machine', 'ruleId', 'service', 'stream', 'host'];
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
function level(value) {
  if (['critical', 'error', 'fatal', 'high'].includes(value)) return 'critical';
  if (['warning', 'warn', 'medium'].includes(value)) return 'warning';
  if (['info', 'low'].includes(value)) return 'info';
  throw new Error('Invalid finding severity');
}
function ensure(condition, message) {
  if (!condition) throw new Error(message);
}
function identity(value, kind) {
  ensure(typeof value === 'string' && ID.test(value), `Invalid ${kind}`);
  return value;
}
function code(value) {
  ensure(typeof value === 'string' && CODE.test(value), 'Invalid finding code');
  return value;
}
function objects(value) {
  const found = {};
  for (const field of OBJECT_FIELDS)
    if (value[field] !== undefined) found[field] = identity(value[field], 'object ID');
  return found;
}
function alertKey(module, findingCode, dimensions) {
  return `${module}:${findingCode}${OBJECT_FIELDS.filter((field) => dimensions[field] !== undefined)
    .map((field) => `:${field}=${dimensions[field]}`)
    .join('')}`;
}
function observations(input, ctx) {
  const merged = Object.assign(Object.create(null), ctx.results);
  if (input?.results !== undefined) {
    ensure(object(input.results), 'External results must be an object');
    for (const [module, result] of Object.entries(input.results)) {
      ensure(!Object.hasOwn(merged, module), 'Duplicate module evidence');
      merged[module] = result;
    }
  }
  if (input?.findings !== undefined) {
    ensure(Array.isArray(input.findings), 'External findings must be an array');
    const groups = Object.create(null);
    for (const finding of input.findings) {
      ensure(object(finding), 'Invalid external finding');
      const module = identity(finding.module, 'module');
      ensure(!Object.hasOwn(merged, module), 'Duplicate module evidence');
      (groups[module] ??= []).push(finding);
    }
    for (const [module, findings] of Object.entries(groups)) merged[module] = { ok: false, findings };
  }
  ensure(Object.keys(merged).length > 0, 'No alert evidence supplied');
  return merged;
}
function context(ctx) {
  ensure(object(ctx), 'Context is required');
  identity(ctx.project, 'project');
  identity(ctx.stage, 'stage');
  ensure(Number.isSafeInteger(ctx.now) && ctx.now >= 0, 'Invalid timestamp');
  ensure(object(ctx.results), 'Module results must be an object');
}
export function defaults({ profile = 'standard', machines = [], stages = ['dev', 'stg', 'prod'] } = {}) {
  void profile;
  void machines;
  return { version: 1, stages: [...stages], dedupMs: 900000, minSeverity: 'warning', feishu: { enabled: false } };
}
export function validate(config) {
  const errors = [];
  if (!object(config)) return ['Alerting configuration must be an object'];
  if (config.version !== 1) errors.push('Unsupported alerting configuration version');
  if (
    !Array.isArray(config.stages) ||
    !config.stages.length ||
    config.stages.some((s) => typeof s !== 'string' || !ID.test(s)) ||
    new Set(config.stages).size !== config.stages.length
  )
    errors.push('Invalid alert stages');
  if (!Number.isSafeInteger(config.dedupMs) || config.dedupMs < 0 || config.dedupMs > 2592000000)
    errors.push('Invalid dedup interval');
  if (!Object.hasOwn(LEVELS, config.minSeverity)) errors.push('Invalid minimum severity');
  if (
    !object(config.feishu) ||
    typeof config.feishu.enabled !== 'boolean' ||
    Object.keys(config.feishu).some((k) => k !== 'enabled')
  )
    errors.push('Invalid Feishu configuration; credentials are not stored in configuration');
  if (Object.keys(config).some((k) => !['version', 'stages', 'dedupMs', 'minSeverity', 'feishu'].includes(k)))
    errors.push('Unknown alerting configuration field');
  return errors;
}
function check(config, ctx) {
  const errors = validate(config);
  ensure(!errors.length, errors.join('; '));
  context(ctx);
  ensure(config.stages.includes(ctx.stage), 'Stage is not enabled');
}
export function plan(config, ctx) {
  try {
    check(config, ctx);
    return {
      ok: true,
      findings: [],
      project: ctx.project,
      stage: ctx.stage,
      dedupMs: config.dedupMs,
      minSeverity: config.minSeverity,
      transport: config.feishu.enabled ? 'feishu-opt-in' : 'disabled',
      effects: 'none',
    };
  } catch (error) {
    return { ok: false, findings: [{ code: 'invalid-alert-plan', message: error.message }] };
  }
}
function card(notice) {
  const color =
    notice.kind === 'recovered'
      ? 'green'
      : notice.severity === 'critical'
        ? 'red'
        : notice.severity === 'warning'
          ? 'orange'
          : 'blue';
  const title = notice.kind === 'recovered' ? 'Alert recovered' : 'Alert active';
  return {
    msg_type: 'interactive',
    card: {
      header: { template: color, title: { tag: 'plain_text', content: title } },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'plain_text',
            content: `project=${notice.project}\nstage=${notice.stage}\nmodule=${notice.module}\ncode=${notice.code}\nseverity=${notice.severity}${OBJECT_FIELDS.filter(
              (field) => notice.objects?.[field] !== undefined,
            )
              .map((field) => `\n${field}=${notice.objects[field]}`)
              .join('')}`,
          },
        },
      ],
    },
  };
}
function safeNotice(project, stage, module, findingCode, severity, kind, source = {}) {
  identity(project, 'project');
  identity(stage, 'stage');
  identity(module, 'module');
  code(findingCode);
  ensure(Object.hasOwn(LEVELS, severity) && ['active', 'recovered'].includes(kind), 'Invalid notification');
  ensure(object(source), 'Invalid alert object IDs');
  ensure(
    Object.keys(source).every((field) => OBJECT_FIELDS.includes(field)),
    'Unknown alert object ID',
  );
  const dimensions = objects(source);
  const notice = {
    project,
    stage,
    module,
    code: findingCode,
    severity,
    kind,
    ...(Object.keys(dimensions).length ? { objects: dimensions } : {}),
  };
  return { ...notice, card: card(notice) };
}
function readState(input, ctx) {
  ensure(input === undefined || object(input), 'Alert input must be an object');
  const previous = input?.state;
  if (previous === undefined) return {};
  ensure(
    object(previous) &&
      previous.version === 1 &&
      previous.project === ctx.project &&
      previous.stage === ctx.stage &&
      object(previous.alerts),
    'Alert state belongs to another project or stage',
  );
  const copy = {};
  for (const [key, alert] of Object.entries(previous.alerts)) {
    ensure(object(alert), 'Invalid alert state');
    identity(alert.module, 'module');
    code(alert.code);
    ensure(
      alert.objects === undefined ||
        (object(alert.objects) && Object.keys(alert.objects).every((field) => OBJECT_FIELDS.includes(field))),
      'Invalid alert object IDs',
    );
    const dimensions = objects(alert.objects ?? {});
    ensure(
      key === alertKey(alert.module, alert.code, dimensions) &&
        Object.hasOwn(LEVELS, alert.severity) &&
        Number.isSafeInteger(alert.lastSeenAt) &&
        alert.lastSeenAt >= 0 &&
        (alert.lastNotifiedAt === null ||
          (Number.isSafeInteger(alert.lastNotifiedAt) &&
            alert.lastNotifiedAt >= 0 &&
            alert.lastNotifiedAt <= alert.lastSeenAt)) &&
        alert.lastSeenAt <= ctx.now,
      'Invalid or future alert state',
    );
    copy[key] = {
      module: alert.module,
      code: alert.code,
      severity: alert.severity,
      ...(Object.keys(dimensions).length ? { objects: dimensions } : {}),
      lastSeenAt: alert.lastSeenAt,
      lastNotifiedAt: alert.lastNotifiedAt,
    };
  }
  return copy;
}
export function evaluate(config, input, ctx) {
  try {
    check(config, ctx);
    const previous = readState(input, ctx);
    const results = observations(input, ctx);
    const active = new Map();
    for (const [module, result] of Object.entries(results)) {
      identity(module, 'module');
      ensure(
        object(result) && typeof result.ok === 'boolean' && Array.isArray(result.findings),
        'Invalid module result',
      );
      if (result.disabled === true) continue;
      for (const finding of result.findings) {
        ensure(object(finding), 'Invalid finding');
        const findingCode = code(finding.code);
        const severity = level(finding.severity ?? (result.ok ? 'warning' : 'critical'));
        if (LEVELS[severity] < LEVELS[config.minSeverity]) continue;
        const dimensions = objects(finding);
        const key = alertKey(module, findingCode, dimensions);
        if (!active.has(key) || LEVELS[severity] > LEVELS[active.get(key).severity])
          active.set(key, {
            module,
            code: findingCode,
            severity,
            ...(Object.keys(dimensions).length ? { objects: dimensions } : {}),
          });
      }
      if (!result.ok && result.findings.length === 0)
        active.set(`${module}:module-failed`, { module, code: 'module-failed', severity: 'critical' });
    }
    const next = {};
    const notifications = [];
    for (const [key, current] of active) {
      const prior = previous[key];
      const due =
        !prior ||
        prior.lastNotifiedAt === null ||
        LEVELS[current.severity] > LEVELS[prior.severity] ||
        ctx.now - prior.lastNotifiedAt >= config.dedupMs;
      if (due && config.feishu.enabled)
        notifications.push(
          safeNotice(
            ctx.project,
            ctx.stage,
            current.module,
            current.code,
            current.severity,
            'active',
            current.objects,
          ),
        );
      next[key] = {
        ...current,
        lastSeenAt: ctx.now,
        lastNotifiedAt: due && config.feishu.enabled ? ctx.now : (prior?.lastNotifiedAt ?? null),
      };
    }
    for (const [key, prior] of Object.entries(previous)) {
      if (active.has(key)) continue;
      // An absent or unsuccessful module is not evidence of recovery.
      if (
        !Object.hasOwn(results, prior.module) ||
        !results[prior.module].ok ||
        results[prior.module].disabled === true
      ) {
        next[key] = prior;
        continue;
      }
      if (config.feishu.enabled && prior.lastNotifiedAt !== null)
        notifications.push(
          safeNotice(ctx.project, ctx.stage, prior.module, prior.code, prior.severity, 'recovered', prior.objects),
        );
    }
    return {
      ok: true,
      findings: [],
      notifications,
      nextState: { version: 1, project: ctx.project, stage: ctx.stage, alerts: next },
      effects: 'none',
      commitAfterDelivery: notifications.length > 0,
    };
  } catch (error) {
    return { ok: false, findings: [{ code: 'invalid-alert-input', message: error.message }] };
  }
}
// Only call this explicitly after a plan is reviewed. Do not persist nextState
// until every planned notification is acknowledged; otherwise retry the plan.
export async function sendFeishu(notice, { webhook, trustedWebhooks, fetchImpl = globalThis.fetch } = {}) {
  try {
    ensure(
      typeof webhook === 'string' && Array.isArray(trustedWebhooks) && trustedWebhooks.includes(webhook),
      'Webhook is not explicitly trusted',
    );
    const parsed = new URL(webhook);
    ensure(
      parsed.protocol === 'https:' &&
        parsed.hostname === 'open.feishu.cn' &&
        !parsed.port &&
        !parsed.username &&
        !parsed.password &&
        !parsed.search &&
        !parsed.hash &&
        /^\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9-]{1,128}$/.test(parsed.pathname) &&
        parsed.href === webhook,
      'Webhook is not an allowed Feishu endpoint',
    );
    ensure(typeof fetchImpl === 'function' && object(notice), 'Invalid transport or notification');
    const safe = safeNotice(
      notice.project,
      notice.stage,
      notice.module,
      notice.code,
      notice.severity,
      notice.kind,
      notice.objects,
    );
    const response = await fetchImpl(webhook, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(safe.card),
    });
    if (!response.ok) return { ok: false, error: 'Feishu notification failed' };
    const body = await response.json();
    if (body?.code !== 0 && body?.StatusCode !== 0)
      return { ok: false, error: 'Feishu notification was not acknowledged' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Feishu notification rejected or failed' };
  }
}
