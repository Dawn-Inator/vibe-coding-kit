import { lstatSync, readFileSync } from 'node:fs';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { createHash } from 'node:crypto';
export const defaults = () => ({ applied: [], requireRollback: true });
export function validate(c) {
  return !Array.isArray(c?.applied) || typeof c?.requireRollback !== 'boolean'
    ? ['applied 必须为数组且 requireRollback 必须为布尔值']
    : [];
}
export const plan = (c) => ({
  action: 'verify-migrations',
  applied: c.applied,
  requireRollback: c.requireRollback,
});
// Refuse symlinks in every path component and require a nonempty regular file.
export function inspectMigrationFile(root, path) {
  if (typeof root !== 'string' || !isAbsolute(root) || typeof path !== 'string' || !path || isAbsolute(path))
    throw new Error('invalid path');
  const base = resolve(root),
    target = resolve(base, path),
    rel = relative(base, target);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error('path outside root');
  let cursor = base;
  if (lstatSync(cursor).isSymbolicLink()) throw new Error('linked root');
  for (const part of rel.split(sep)) {
    cursor = resolve(cursor, part);
    if (lstatSync(cursor).isSymbolicLink()) throw new Error('linked path');
  }
  if (!lstatSync(target).isFile()) throw new Error('not a file');
  const data = readFileSync(target);
  if (!data.toString('utf8').trim()) throw new Error('empty file');
  return createHash('sha256').update(data).digest('hex');
}
export function evaluate(c, input, ctx = {}) {
  if (!Array.isArray(input?.migrations) || !Array.isArray(input?.applied))
    return { ok: false, findings: [{ code: 'missing-migration-evidence' }] };
  if (!input.migrations.length) return { ok: false, findings: [{ code: 'empty-migrations' }] };
  const findings = [],
    migrations = input.migrations,
    ids = migrations.map((m) => m.id);
  if (ids.some((id) => typeof id !== 'string' || !id)) findings.push({ code: 'invalid-migration-id' });
  if (new Set(ids).size !== ids.length) findings.push({ code: 'duplicate-migration' });
  if (ids.some((id, i) => i > 0 && ids[i - 1] >= id)) findings.push({ code: 'migration-order' });
  if (JSON.stringify(input.applied) !== JSON.stringify(c.applied) || input.applied.some((id, i) => ids[i] !== id))
    findings.push({ code: 'applied-history-mismatch' });
  for (const m of migrations) {
    if (typeof m.path !== 'string' || !m.path) findings.push({ code: 'migration-path-missing', migration: m.id });
    else {
      try {
        if (inspectMigrationFile(ctx.root, m.path) !== m.checksum)
          findings.push({ code: 'migration-checksum-mismatch', migration: m.id });
      } catch {
        findings.push({ code: 'migration-file-invalid', migration: m.id });
      }
    }
    const applied = input.applied.includes(m.id);
    if (
      applied &&
      (!input.appliedChecksums ||
        typeof input.appliedChecksums[m.id] !== 'string' ||
        input.appliedChecksums[m.id] !== m.checksum)
    )
      findings.push({ code: 'applied-checksum-drift', migration: m.id });
    if (!applied && m.compatibility !== 'compatible')
      findings.push({ code: 'compatibility-unverified', migration: m.id });
    if (!applied && c.requireRollback && (typeof m.rollbackPath !== 'string' || !m.rollbackPath))
      findings.push({ code: 'rollback-missing', migration: m.id });
    if (m.rollbackPath) {
      if (
        typeof m.path === 'string' &&
        resolve(ctx.root || '/', m.path) === resolve(ctx.root || '/', m.rollbackPath)
      )
        findings.push({ code: 'rollback-same-file', migration: m.id });
      try {
        inspectMigrationFile(ctx.root, m.rollbackPath);
        const up = lstatSync(resolve(ctx.root, m.path));
        const down = lstatSync(resolve(ctx.root, m.rollbackPath));
        if (
          up.dev === down.dev &&
          up.ino === down.ino &&
          resolve(ctx.root, m.path) !== resolve(ctx.root, m.rollbackPath)
        )
          findings.push({ code: 'rollback-same-file', migration: m.id });
      } catch {
        findings.push({ code: 'rollback-file-invalid', migration: m.id });
      }
    }
    if (typeof m.checksum !== 'string' || !/^[a-f0-9]{64}$/.test(m.checksum))
      findings.push({ code: 'checksum-missing', migration: m.id });
  }
  return { ok: findings.length === 0, findings };
}
export const example = () => ({
  config: defaults(),
  input: {
    applied: [],
    migrations: [
      {
        id: '001',
        path: 'templates/delivery/platform/engineering/migrations/up.sql',
        rollbackPath: 'templates/delivery/platform/engineering/migrations/down.sql',
        compatibility: 'compatible',
        checksum: createHash('sha256').update('-- example migration\nSELECT 1;\n').digest('hex'),
      },
    ],
  },
});
