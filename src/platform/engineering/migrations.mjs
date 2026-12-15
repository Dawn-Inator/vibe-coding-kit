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
    if (m.path !== undefined) {
      try {
        if (inspectMigrationFile(ctx.root, m.path) !== m.checksum)
          findings.push({ code: 'migration-checksum-mismatch', migration: m.id });
      } catch {
        findings.push({ code: 'migration-file-invalid', migration: m.id });
      }
    }
    if (m.rollbackPath !== undefined) {
      try {
        inspectMigrationFile(ctx.root, m.rollbackPath);
      } catch {
        findings.push({ code: 'rollback-file-invalid', migration: m.id });
      }
    }
    if (input.appliedChecksums && input.applied.includes(m.id) && input.appliedChecksums[m.id] !== m.checksum)
      findings.push({ code: 'applied-checksum-drift', migration: m.id });
  }
  for (const m of migrations.slice(input.applied.length)) {
    if (m.compatibility !== 'compatible') findings.push({ code: 'compatibility-unverified', migration: m.id });
    if (c.requireRollback && (typeof m.rollback !== 'string' || !m.rollback.trim()))
      findings.push({ code: 'rollback-missing', migration: m.id });
    if (typeof m.checksum !== 'string' || !/^[a-f0-9]{64}$/.test(m.checksum))
      findings.push({ code: 'checksum-missing', migration: m.id });
  }
  return { ok: findings.length === 0, findings };
}
export const example = () => ({
  config: defaults(),
  input: {
    applied: [],
    migrations: [{ id: '001', compatibility: 'compatible', rollback: 'down.sql', checksum: 'a'.repeat(64) }],
  },
});
