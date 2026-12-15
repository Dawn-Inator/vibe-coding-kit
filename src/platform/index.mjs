import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { groups, expandSelection, revisionModules } from './catalog.mjs';

const require = createRequire(import.meta.url);
const kitRoot = fileURLToPath(new URL('../../', import.meta.url));
const names = Object.values(groups).flat();
const profiles = {
  rapid: ['dev', 'prod'],
  single: ['prod'],
  dual: ['dev', 'prod'],
  standard: ['dev', 'stg', 'prod'],
  custom: ['dev', 'stg', 'prod'],
};
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const identifier = (v) => typeof v === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(v);
const secret =
  /secret|password|passwd|token|credential|authorization|access.?key|private.?key|cookie|^message$|^body$|^raw$|^detail$|^url$|^endpoint$/i;
function safe(v, depth = 0) {
  if (depth > 16) return '[omitted]';
  if (typeof v === 'string')
    return v
      .replace(/\b(bearer\s+)[^\s,;]+/gi, '$1[redacted]')
      .replace(/\b((?:password|token|secret|access[_-]?key)\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]')
      .slice(0, 4096);
  if (Array.isArray(v)) return v.slice(0, 1000).map((x) => safe(x, depth + 1));
  if (object(v))
    return Object.fromEntries(
      Object.entries(v)
        .filter(([k]) => !secret.test(k))
        .slice(0, 1000)
        .map(([k, x]) => [k, k.toLowerCase() === 'error' && x ? '[redacted]' : safe(x, depth + 1)]),
    );
  return v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) ? v : null;
}
function implementation(name) {
  const group = Object.keys(groups).find((key) => groups[key].includes(name));
  if (!group) throw new Error('Unknown module');
  return require(`./${group}/${name}.mjs`);
}
function read(root, relative) {
  if (
    typeof relative !== 'string' ||
    !relative ||
    path.isAbsolute(relative) ||
    relative.includes('\\') ||
    relative.split('/').some((p) => !p || p === '.' || p === '..')
  )
    throw new Error('Invalid path');
  let current = path.resolve(root);
  if (lstatSync(current).isSymbolicLink()) throw new Error('Invalid root');
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    if (lstatSync(current).isSymbolicLink()) throw new Error('Invalid path');
  }
  const info = lstatSync(current);
  if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error('Invalid file');
  return JSON.parse(readFileSync(current, 'utf8'));
}
export function makeConfig(modules, profile, machines) {
  if (!Object.hasOwn(profiles, profile)) throw new Error('Unknown profile');
  const selected = expandSelection(modules);
  if (!selected.length) throw new Error('Select at least one module');
  const stages = [...profiles[profile]];
  const ctx = {
    project: 'project',
    profile,
    stage: stages[0],
    stages,
    now: Date.now(),
    machines,
    root: process.cwd(),
  };
  return {
    version: 1,
    project: 'project',
    profile,
    stages,
    modules: Object.fromEntries(selected.map((name) => [name, implementation(name).defaults(ctx)])),
  };
}
export function validate(config) {
  const errors = [];
  if (!object(config)) return ['config must be an object'];
  if (
    Object.keys(config).some(
      (k) => !['version', 'project', 'profile', 'stages', 'modules', 'maxAgeMs', 'stageModules'].includes(k),
    )
  )
    errors.push('unknown config property');
  if (config.version !== 1) errors.push('version must be 1');
  if (!identifier(config.project)) errors.push('project must be a safe identifier');
  if (!Object.hasOwn(profiles, config.profile)) errors.push('unknown profile');
  if (
    !Array.isArray(config.stages) ||
    !config.stages.length ||
    new Set(config.stages).size !== config.stages.length ||
    config.stages.some((s) => !['dev', 'stg', 'prod'].includes(s))
  )
    errors.push('invalid stages');
  if (
    Object.hasOwn(profiles, config.profile) &&
    Array.isArray(config.stages) &&
    config.stages.some((stage) => !profiles[config.profile].includes(stage))
  )
    errors.push('stages must be allowed by profile');
  if (
    config.maxAgeMs !== undefined &&
    (!Number.isSafeInteger(config.maxAgeMs) || config.maxAgeMs < 1 || config.maxAgeMs > 86400000)
  )
    errors.push('invalid maxAgeMs');
  if (!object(config.modules) || !Object.keys(config.modules).length) errors.push('modules must not be empty');
  else
    for (const [name, settings] of Object.entries(config.modules)) {
      if (!names.includes(name) || !object(settings)) {
        errors.push(`invalid module: ${name}`);
        continue;
      }
      try {
        const result = implementation(name).validate(settings);
        if (!Array.isArray(result) || result.some((e) => typeof e !== 'string'))
          errors.push(`${name}: invalid validation result`);
        else errors.push(...result.map((e) => `${name}: ${safe(e)}`));
      } catch {
        errors.push(`${name}: configuration validation failed`);
      }
    }
  if (config.stageModules !== undefined) {
    if (!object(config.stageModules)) errors.push('stageModules must be an object');
    else
      for (const [stage, overrides] of Object.entries(config.stageModules)) {
        if (!Array.isArray(config.stages) || !config.stages.includes(stage) || !object(overrides)) {
          errors.push(`invalid stage override: ${stage}`);
          continue;
        }
        for (const [name, settings] of Object.entries(overrides)) {
          if (
            !object(config.modules) ||
            !Object.hasOwn(config.modules, name) ||
            !names.includes(name) ||
            !object(settings)
          ) {
            errors.push(`invalid stage module: ${stage}/${name}`);
            continue;
          }
          try {
            const result = implementation(name).validate(settings);
            if (!Array.isArray(result) || result.some((e) => typeof e !== 'string'))
              errors.push(`${stage}/${name}: invalid validation result`);
            else errors.push(...result.map((e) => `${stage}/${name}: ${safe(e)}`));
          } catch {
            errors.push(`${stage}/${name}: configuration validation failed`);
          }
        }
      }
  }
  return errors;
}
function normalized(name, result) {
  if (!object(result) || typeof result.ok !== 'boolean' || !Array.isArray(result.findings))
    return { ok: false, findings: [{ code: 'invalid-result', module: name }] };
  const findings = result.findings.map((f) =>
    object(f) && typeof f.code === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(f.code)
      ? { ...safe(f), module: name }
      : { code: 'invalid-finding', module: name },
  );
  return { ...safe(result), ok: result.ok && !findings.some((f) => f.code === 'invalid-finding'), findings };
}
export async function run(root, action, options = {}) {
  if (!['validate', 'plan', 'check', 'demo'].includes(action))
    return { ok: false, error: 'Unknown platform action' };
  const allowed = [
    'command',
    'positional',
    'skill',
    'optional',
    'projectRoot',
    ...(action === 'validate' ? [] : ['stage']),
    ...(action === 'check' ? ['input', 'revision'] : []),
  ];
  if (
    Object.keys(options).some((k) => !allowed.includes(k)) ||
    (options.positional && (!Array.isArray(options.positional) || options.positional.length !== 2)) ||
    options.skill?.length ||
    options.optional?.length
  )
    return { ok: false, error: 'Unsupported platform options' };
  let config;
  try {
    config = read(root, '.vibe-coding/delivery/platform.json');
  } catch {
    return { ok: false, error: 'Cannot read valid platform configuration' };
  }
  const errors = validate(config);
  if (errors.length) return { ok: false, errors };
  const selected = names.filter((name) => Object.hasOwn(config.modules, name));
  if (action === 'validate')
    return { ok: true, project: config.project, stages: config.stages, modules: selected };
  const stage = options.stage ?? config.stages[0];
  if (!config.stages.includes(stage)) return { ok: false, error: 'Select a configured stage with --stage' };
  const ctx = {
    project: config.project,
    profile: config.profile,
    stages: [...config.stages],
    stage,
    now: Date.now(),
    root: path.resolve(root),
  };
  let evidence,
    findings = [];
  if (action === 'check') {
    const validRevision = (value) => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
    if (
      (options.revision !== undefined && !validRevision(options.revision)) ||
      (selected.some((name) => revisionModules.includes(name)) && !validRevision(options.revision))
    )
      return { ok: false, error: 'A valid target revision is required' };
    try {
      evidence = read(root, options.input);
    } catch {
      return { ok: false, error: 'Cannot read valid project-relative evidence JSON' };
    }
    if (!object(evidence)) findings.push({ code: 'invalid-evidence' });
    else {
      if (evidence.synthetic === true) findings.push({ code: 'synthetic-evidence' });
      if (evidence.project !== config.project) findings.push({ code: 'project-mismatch' });
      if (evidence.stage !== stage) findings.push({ code: 'stage-mismatch' });
      if (
        !Number.isSafeInteger(evidence.observedAt) ||
        evidence.observedAt > ctx.now ||
        ctx.now - evidence.observedAt > (config.maxAgeMs ?? 300000)
      )
        findings.push({ code: 'stale-or-invalid-evidence' });
      if (
        evidence.revision !== undefined &&
        (typeof evidence.revision !== 'string' || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(evidence.revision))
      )
        findings.push({ code: 'invalid-revision' });
      else if (
        (options.revision !== undefined || evidence.revision !== undefined) &&
        evidence.revision !== options.revision
      )
        findings.push({ code: 'revision-mismatch' });
      else if (options.revision !== undefined) ctx.revision = options.revision;
      if (!object(evidence.modules)) findings.push({ code: 'invalid-evidence-modules' });
      else if (Object.keys(evidence.modules).some((name) => !selected.includes(name)))
        findings.push({ code: 'unknown-evidence-module' });
    }
  }
  const usable = !findings.length,
    results = {};
  for (const name of selected) {
    try {
      const mod = implementation(name);
      const effective = config.stageModules?.[stage]?.[name] ?? config.modules[name];
      if (action === 'plan') {
        const result = mod.plan(effective, { ...ctx });
        if (!object(result)) throw new Error();
        results[name] = safe(result);
        continue;
      }
      let settings = effective,
        input;
      if (action === 'demo') {
        const demoCtx = { ...ctx, root: kitRoot, revision: 'a'.repeat(40) };
        const sample = mod.example(demoCtx);
        settings = sample.config;
        input = sample.input;
        if (!object(settings) || !Array.isArray(mod.validate(settings)) || mod.validate(settings).length)
          throw new Error();
      } else if (!usable) {
        results[name] = { ok: false, findings: [{ code: 'evidence-unusable', module: name }] };
        continue;
      } else if (!Object.hasOwn(evidence.modules, name)) {
        results[name] = { ok: false, findings: [{ code: 'missing-evidence', module: name }] };
        continue;
      } else if (!object(evidence.modules[name]) || evidence.modules[name].synthetic === true) {
        results[name] = { ok: false, findings: [{ code: 'invalid-module-evidence', module: name }] };
        continue;
      } else input = evidence.modules[name];
      results[name] = normalized(
        name,
        mod.evaluate(settings, input, {
          ...ctx,
          root: action === 'demo' ? kitRoot : ctx.root,
          ...(action === 'demo' ? { revision: 'a'.repeat(40) } : {}),
        }),
      );
    } catch {
      results[name] = { ok: false, findings: [{ code: `module-${action}-error`, module: name }] };
    }
  }
  for (const result of Object.values(results))
    if (Array.isArray(result.findings)) findings.push(...result.findings);
  return {
    ok: findings.length === 0 && Object.values(results).every((r) => r.ok !== false),
    ...(action === 'demo' ? { synthetic: true } : {}),
    project: config.project,
    stage,
    ...(action === 'check'
      ? { scope: ctx.revision ? 'revision' : 'runtime', ...(ctx.revision ? { revision: ctx.revision } : {}) }
      : {}),
    modules: results,
    findings,
  };
}
