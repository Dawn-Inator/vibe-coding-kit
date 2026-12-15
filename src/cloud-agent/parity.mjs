import { lstatSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { routes, validateProject } from './contract.mjs';

// Read only fixed project-relative files, rejecting symbolic links and oversized inputs.
function read(root, parts, optional = false) {
  let current = resolve(root);
  if (lstatSync(current).isSymbolicLink()) throw new Error('invalid root');
  for (const part of parts) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) throw new Error('symlink forbidden');
    } catch (error) {
      if (optional && error.code === 'ENOENT') return null;
      throw error;
    }
  }
  const stat = lstatSync(current);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('invalid file');
  return JSON.parse(readFileSync(current, 'utf8'));
}
const safeName = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$/.test(value);
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 500;
const exceptions = [
  ['physical-device', '真实设备需要现场连接和操作'],
  ['initial-credentials', '首次凭证需要受信任的人工建立'],
  ['production-approval', '生产审批必须由授权人员完成'],
];

/** Inventory capabilities, never authorize execution or imply deployment. */
export function parity(root, project, query) {
  const findings = [],
    entries = [];
  try {
    validateProject(project);
  } catch {
    return {
      ok: false,
      entries,
      findings: [{ code: 'invalid-project' }],
      coverage: 'built-in and explicitly listed npm scripts only',
    };
  }
  for (const [operation, route] of Object.entries(routes))
    entries.push({
      id: operation,
      kind: 'operation',
      route,
      available: true,
      enabled: project.operations.includes(operation),
    });
  for (const [id, reason] of exceptions)
    entries.push({ id, kind: 'local-only', reason, available: false, enabled: false });
  let config;
  try {
    config = read(root, ['.vibe-coding', 'delivery', 'cloud-parity.json'], true);
  } catch {
    findings.push({ code: 'parity-config-unreadable' });
  }
  if (config !== null && config !== undefined) {
    if (
      !config ||
      config.version !== 1 ||
      !config.scope ||
      !Array.isArray(config.scope.scripts) ||
      !Array.isArray(config.entries) ||
      Object.keys(config).some((k) => !['version', 'scope', 'entries'].includes(k)) ||
      Object.keys(config.scope).some((k) => k !== 'scripts')
    )
      findings.push({ code: 'invalid-parity-config' });
    else {
      const scope = config.scope.scripts,
        seenScope = new Set(),
        seen = new Set();
      let scripts = {};
      try {
        const pkg = read(root, ['package.json']);
        if (!pkg || typeof pkg.scripts !== 'object' || Array.isArray(pkg.scripts) || pkg.scripts === null)
          throw new Error();
        scripts = pkg.scripts;
      } catch {
        findings.push({ code: 'scripts-unreadable' });
      }
      for (const name of scope) {
        if (!safeName(name)) {
          findings.push({ code: 'invalid-script-name' });
          continue;
        }
        if (seenScope.has(name)) findings.push({ code: 'duplicate-scope', script: name });
        seenScope.add(name);
        if (!Object.hasOwn(scripts, name) || typeof scripts[name] !== 'string' || !scripts[name].trim())
          findings.push({ code: 'script-missing', script: name });
      }
      for (const item of config.entries) {
        if (!item || typeof item !== 'object' || Array.isArray(item) || !safeName(item.script)) {
          findings.push({ code: 'invalid-entry' });
          continue;
        }
        const { script, kind } = item;
        if (seen.has(script)) findings.push({ code: 'duplicate-entry', script });
        seen.add(script);
        if (!seenScope.has(script)) findings.push({ code: 'entry-out-of-scope', script });
        if (kind === 'cloud') {
          if (
            Object.keys(item).some((k) => !['script', 'kind', 'operation'].includes(k)) ||
            !Object.hasOwn(routes, item.operation)
          )
            findings.push({ code: 'invalid-operation', script });
          else {
            const enabled = project.operations.includes(item.operation);
            entries.push({
              id: script,
              kind,
              operation: item.operation,
              route: routes[item.operation],
              available: true,
              enabled,
            });
            if (!enabled) findings.push({ code: 'operation-not-enabled', script, operation: item.operation });
          }
        } else if (kind === 'local-only') {
          if (
            Object.keys(item).some((k) => !['script', 'kind', 'reason'].includes(k)) ||
            !nonempty(item.reason)
          )
            findings.push({ code: 'invalid-local-reason', script });
          else entries.push({ id: script, kind, reason: item.reason, available: false, enabled: false });
        } else if (kind === 'pending') {
          const time =
            typeof item.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.due)
              ? Date.parse(`${item.due}T00:00:00.000Z`)
              : NaN;
          if (
            Object.keys(item).some((k) => !['script', 'kind', 'reason', 'due'].includes(k)) ||
            !nonempty(item.reason) ||
            !Number.isFinite(time) ||
            new Date(time).toISOString().slice(0, 10) !== item.due
          )
            findings.push({ code: 'invalid-pending', script });
          else {
            entries.push({
              id: script,
              kind,
              reason: item.reason,
              due: item.due,
              available: false,
              enabled: false,
            });
            if (Date.now() >= time + 86400000) findings.push({ code: 'pending-expired', script });
          }
        } else findings.push({ code: 'invalid-entry-kind', script });
      }
      for (const script of seenScope) if (!seen.has(script)) findings.push({ code: 'missing-entry', script });
    }
  }
  const filtered =
    typeof query === 'string' && query
      ? entries.filter((entry) =>
          Object.values(entry).some((value) => typeof value === 'string' && value.includes(query)),
        )
      : entries;
  return {
    ok: findings.length === 0,
    entries: filtered,
    findings,
    coverage: 'built-in and explicitly listed npm scripts only',
    notice: 'Inventory only; routes do not grant permissions or establish deployment.',
  };
}
