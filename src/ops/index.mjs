import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import * as monitoring from './monitoring.mjs';
import * as logging from './logging.mjs';
import * as tracing from './tracing.mjs';
import * as alerting from './alerting.mjs';
import * as operations from './operations.mjs';
import * as costGovernance from './cost-governance.mjs';

const implementations = { monitoring, logging, tracing, operations, 'cost-governance': costGovernance, alerting };
const names = Object.keys(implementations);
const stageNames = ['dev', 'stg', 'prod'];
const profiles = {
  rapid: ['dev', 'prod'],
  single: ['prod'],
  dual: ['dev', 'prod'],
  standard: stageNames,
  custom: stageNames,
};
const identifier = (value) => typeof value === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(value);
const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const secretKey =
  /(?:secret|password|passwd|token|credential|authorization|access.?key|private.?key|cookie|^message$|^body$|^raw$|^detail$|^url$|^endpoint$)/i;
const maxInputBytes = 2 * 1024 * 1024;
const defaultMaxAgeMs = 5 * 60 * 1000;

// Evidence should contain measurements and status, never credentials or raw provider responses.
function safeValue(value, depth = 0) {
  if (depth > 16) return '[omitted]';
  if (typeof value === 'string')
    return value
      .replace(/\b(bearer\s+)[^\s,;]+/gi, '$1[redacted]')
      .replace(/\b((?:password|token|secret|access[_-]?key)\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]')
      .slice(0, 4096);
  if (Array.isArray(value)) return value.slice(0, 1000).map((v) => safeValue(v, depth + 1));
  if (object(value))
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !secretKey.test(key))
        .slice(0, 1000)
        .map(([key, v]) => [key, key.toLowerCase() === 'error' && v ? '[redacted]' : safeValue(v, depth + 1)]),
    );
  if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))
    return value;
  return null;
}
function findingsFor(module, result) {
  if (!object(result) || typeof result.ok !== 'boolean' || !Array.isArray(result.findings))
    return { ok: false, findings: [{ code: 'invalid-result', module }] };
  const findings = result.findings.map((f) =>
    object(f) && typeof f.code === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,127}$/.test(f.code)
      ? { ...safeValue(f), module }
      : { code: 'invalid-finding', module },
  );
  const invalid = findings.some((f) => f.code === 'invalid-finding');
  return { ...safeValue(result), ok: result.ok && !invalid, findings };
}
function safeRead(root, relative) {
  if (
    typeof relative !== 'string' ||
    !relative ||
    path.isAbsolute(relative) ||
    relative.includes('\\') ||
    relative.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new Error('Expected a project-relative path');
  let current = path.resolve(root);
  if (lstatSync(current).isSymbolicLink()) throw new Error('Project root must not be a symlink');
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    if (lstatSync(current).isSymbolicLink()) throw new Error('Symlink path is not allowed');
  }
  const info = lstatSync(current);
  if (!info.isFile() || info.size > maxInputBytes) throw new Error('Expected a JSON file under the size limit');
  return JSON.parse(readFileSync(current, 'utf8'));
}
export function makeConfig(modules, profile, machines) {
  if (!Object.hasOwn(profiles, profile)) throw new Error('Unknown profile');
  const selected = modules === 'all' ? names : modules;
  if (
    !Array.isArray(selected) ||
    !selected.length ||
    new Set(selected).size !== selected.length ||
    selected.some((name) => !Object.hasOwn(implementations, name))
  )
    throw new Error('Unknown or duplicate ops module');
  const stages = [...profiles[profile]];
  return {
    version: 1,
    project: 'project',
    stages,
    modules: Object.fromEntries(
      selected.map((name) => [name, implementations[name].defaults({ profile, machines, stages: [...stages] })]),
    ),
  };
}
export function validate(config) {
  const errors = [];
  if (!object(config)) return ['config must be an object'];
  if (Object.keys(config).some((key) => !['version', 'project', 'stages', 'modules', 'maxAgeMs'].includes(key)))
    errors.push('unknown config property');
  if (config.version !== 1) errors.push('version must be 1');
  if (!identifier(config.project)) errors.push('project must be a safe identifier');
  if (
    !Array.isArray(config.stages) ||
    !config.stages.length ||
    new Set(config.stages).size !== config.stages.length ||
    config.stages.some((stage) => !stageNames.includes(stage))
  )
    errors.push('stages must be unique dev, stg or prod');
  if (
    config.maxAgeMs !== undefined &&
    (!Number.isSafeInteger(config.maxAgeMs) || config.maxAgeMs < 1 || config.maxAgeMs > 86400000)
  )
    errors.push('maxAgeMs must be between 1 and 86400000');
  if (!object(config.modules) || !Object.keys(config.modules).length)
    errors.push('modules must contain at least one module');
  else
    for (const [name, settings] of Object.entries(config.modules)) {
      if (!Object.hasOwn(implementations, name)) {
        errors.push(`unknown module: ${name}`);
        continue;
      }
      if (!object(settings)) {
        errors.push(`${name}: expected object`);
        continue;
      }
      try {
        const moduleErrors = implementations[name].validate(settings);
        if (!Array.isArray(moduleErrors) || moduleErrors.some((e) => typeof e !== 'string'))
          errors.push(`${name}: invalid validation result`);
        else for (const problem of moduleErrors) errors.push(`${name}: ${safeValue(problem)}`);
      } catch {
        errors.push(`${name}: configuration validation failed`);
      }
    }
  return errors;
}
function ordered(config) {
  return names.filter((name) => Object.hasOwn(config.modules, name));
}
function validateEnvelope(config, evidence, stage, now) {
  const findings = [];
  if (!object(evidence)) return [{ code: 'invalid-evidence' }];
  if (evidence.project !== config.project) findings.push({ code: 'project-mismatch' });
  if (evidence.stage !== stage) findings.push({ code: 'stage-mismatch' });
  if (
    !Number.isSafeInteger(evidence.observedAt) ||
    evidence.observedAt > now ||
    now - evidence.observedAt > (config.maxAgeMs ?? defaultMaxAgeMs)
  )
    findings.push({ code: 'stale-or-invalid-evidence' });
  if (!object(evidence.modules)) findings.push({ code: 'invalid-evidence-modules' });
  else
    for (const name of Object.keys(evidence.modules))
      if (!Object.hasOwn(config.modules, name)) findings.push({ code: 'unknown-evidence-module' });
  return findings;
}
async function plan(config, context) {
  const results = {},
    findings = [];
  for (const name of ordered(config)) {
    try {
      const result = await implementations[name].plan(config.modules[name], { ...context, results });
      results[name] = safeValue(result);
      if (!object(result) || result.ok !== true) findings.push({ code: 'module-plan-error', module: name });
    } catch {
      findings.push({ code: 'module-plan-error', module: name });
    }
  }
  return { ok: findings.length === 0, project: config.project, stage: context.stage, modules: results, findings };
}
async function check(config, evidence, context) {
  const findings = validateEnvelope(config, evidence, context.stage, context.now),
    results = {};
  const usable = findings.length === 0;
  for (const name of ordered(config)) {
    let result;
    if (!usable) result = { ok: false, findings: [{ code: 'evidence-unusable', module: name }] };
    else if (!Object.hasOwn(evidence.modules, name))
      result = { ok: false, findings: [{ code: 'missing-evidence', module: name }] };
    else {
      try {
        result = findingsFor(
          name,
          await implementations[name].evaluate(config.modules[name], evidence.modules[name], {
            ...context,
            results,
          }),
        );
      } catch {
        result = { ok: false, findings: [{ code: 'module-evaluation-error', module: name }] };
      }
    }
    results[name] = result;
    findings.push(...result.findings);
  }
  return {
    ok: findings.length === 0 && Object.values(results).every((result) => result.ok),
    project: config.project,
    stage: context.stage,
    observedAt: Number.isSafeInteger(evidence?.observedAt) ? evidence.observedAt : null,
    modules: results,
    findings,
  };
}
export async function run(root, action, options = {}) {
  if (!['validate', 'plan', 'check', 'collect'].includes(action))
    return { ok: false, error: 'Unknown ops action' };
  const base = ['command', 'positional', 'skill', 'optional', 'projectRoot'];
  const actionKeys = {
    validate: [],
    plan: ['stage'],
    check: ['stage', 'input'],
    collect: ['stage', 'execute', 'check'],
  };
  if (
    Object.keys(options).some((key) => !base.includes(key) && !actionKeys[action].includes(key)) ||
    (options.positional && (!Array.isArray(options.positional) || options.positional.length !== 2)) ||
    (options.skill && options.skill.length) ||
    (options.optional && options.optional.length)
  )
    return { ok: false, error: 'Unsupported ops options' };
  let config;
  try {
    config = safeRead(root, '.vibe-coding/delivery/ops.json');
  } catch {
    return { ok: false, error: 'Cannot read valid ops configuration' };
  }
  const errors = validate(config);
  if (errors.length) return { ok: false, errors };
  if (action === 'validate')
    return { ok: true, project: config.project, stages: config.stages, modules: ordered(config) };
  const stage = options.stage ?? (action === 'plan' ? config.stages[0] : undefined);
  if (!config.stages.includes(stage)) return { ok: false, error: 'Select a configured stage with --stage' };
  const context = { project: config.project, stage, now: Date.now(), results: {} };
  if (action === 'plan') return plan(config, context);
  if (action === 'check') {
    let evidence;
    try {
      evidence = safeRead(root, options.input);
    } catch {
      return { ok: false, error: 'Cannot read valid project-relative evidence JSON' };
    }
    return check(config, evidence, context);
  }
  if (options.check === true)
    return { ok: true, preview: true, project: config.project, stage, action: 'collect', executed: false };
  if (options.execute !== 'yes') return { ok: false, error: 'collect requires --execute yes' };
  try {
    const { collect } = await import('./aliyun.mjs');
    const evidence = await collect(config, context);
    const findings = validateEnvelope(config, evidence, stage, context.now);
    if (findings.length) return { ok: false, findings };
    const missing = ordered(config)
      .filter((name) => !Object.hasOwn(evidence.modules, name))
      .map((module) => ({ code: 'missing-evidence', module }));
    if (evidence.modules.monitoring?.samples?.some((sample) => sample?.error))
      missing.push({ code: 'collection-error', module: 'monitoring' });
    return { ...safeValue(evidence), ok: missing.length === 0, findings: missing };
  } catch {
    return { ok: false, error: 'Evidence collection failed' };
  }
}
