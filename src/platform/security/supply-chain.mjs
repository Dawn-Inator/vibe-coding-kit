import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, lstatSync, openSync, fstatSync, closeSync, constants } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
const sha = /^[a-f0-9]{64}$/;
function safeFile(root, path) {
  if (
    typeof path !== 'string' ||
    !path ||
    isAbsolute(path) ||
    path.includes('\\') ||
    path.includes(':') ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new Error('invalid path');
  const base = realpathSync(root);
  let current = base;
  for (const part of path.split('/')) {
    current = resolve(current, part);
    if (lstatSync(current).isSymbolicLink()) throw new Error('symlink forbidden');
  }
  const full = realpathSync(current),
    rel = relative(base, full);
  if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel))
    throw new Error('path outside project');
  const fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    if (!fstatSync(fd).isFile()) throw new Error('not a regular file');
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function digestFile(root, path) {
  return createHash('sha256').update(safeFile(root, path)).digest('hex');
}
export function defaults() {
  return { tools: [], artifacts: [], sbom: null };
}
export function validate(c) {
  if (!c || !Array.isArray(c.tools) || !Array.isArray(c.artifacts)) return ['tools 和 artifacts 必须为数组'];
  const errors = [];
  for (const t of c.tools)
    if (
      !t.name ||
      !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(t.version || '') ||
      !Array.isArray(t.platforms) ||
      !t.platforms.length
    )
      errors.push('工具须固定版本及平台');
  for (const a of c.artifacts)
    if (!a.path || !sha.test(a.sha256 || '')) errors.push('产物须提供路径和小写 SHA-256');
  if (c.sbom !== null && (!c.sbom?.path || !sha.test(c.sbom?.sha256 || ''))) errors.push('SBOM 须提供路径和摘要');
  return errors;
}
export function plan(c) {
  return { tools: c.tools || [], artifacts: c.artifacts || [], sbom: c.sbom, mutates: false };
}
export function generateSbom(components) {
  if (!Array.isArray(components) || components.some((x) => !x.name || !x.version))
    throw new Error('invalid components');
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    components: components.map(({ name, version }) => ({ type: 'library', name, version })),
  };
}
export function evaluate(c, input, ctx) {
  const findings = [];
  if (validate(c).length || !c.tools?.length || !c.artifacts?.length || !c.sbom)
    findings.push({ code: 'supply-chain-unbound' });
  for (const t of c.tools || []) {
    const observed = input?.tools?.find((x) => x.name === t.name);
    if (!observed || observed.version !== t.version || !t.platforms.includes(observed.platform))
      findings.push({ code: 'tool-mismatch', tool: t.name });
  }
  for (const a of [...(c.artifacts || []), ...(c.sbom ? [c.sbom] : [])]) {
    try {
      if (digestFile(ctx.root, a.path) !== a.sha256) findings.push({ code: 'digest-mismatch', path: a.path });
    } catch {
      findings.push({ code: 'artifact-unreadable', path: a.path });
    }
  }
  if (c.sbom)
    try {
      const b = JSON.parse(safeFile(ctx.root, c.sbom.path));
      if (
        b.bomFormat !== 'CycloneDX' ||
        !Array.isArray(b.components) ||
        !b.components.length ||
        b.components.some((x) => !x.name || !x.version)
      )
        throw new Error();
    } catch {
      findings.push({ code: 'sbom-invalid' });
    }
  return { ok: findings.length === 0, findings };
}
// Demo avoids reading arbitrary files by using the bundled example fixture.
export function example(ctx) {
  const path = 'templates/delivery/platform/security/supply-chain-demo.json';
  const hash = digestFile(ctx.root, path);
  return {
    config: {
      tools: [{ name: 'demo', version: '1.0.0', platforms: ['demo'] }],
      artifacts: [{ path, sha256: hash }],
      sbom: { path, sha256: hash },
    },
    input: { tools: [{ name: 'demo', version: '1.0.0', platform: 'demo' }] },
  };
}
