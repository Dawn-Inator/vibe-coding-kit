const sha = /^[a-f0-9]{64}$/;
const revision = /^[a-f0-9]{40,64}$/;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
export function defaults() {
  return { requiredArtifacts: [], protectedIds: [], maxAgeMs: 86400000 };
}
export function validate(c) {
  const errors = [];
  for (const key of ['requiredArtifacts', 'protectedIds'])
    if (
      !Array.isArray(c?.[key]) ||
      c[key].some((x) => typeof x !== 'string' || !identifier.test(x)) ||
      new Set(c[key]).size !== c[key].length
    )
      errors.push(`${key} must contain unique IDs`);
  if (!Number.isSafeInteger(c?.maxAgeMs) || c.maxAgeMs <= 0) errors.push('maxAgeMs must be positive');
  return errors;
}
export function plan(c, ctx) {
  return {
    module: 'artifacts',
    stage: ctx.stage,
    revision: ctx.revision ?? null,
    requiredArtifacts: c.requiredArtifacts,
    protectedIds: c.protectedIds,
    action: 'inspect-only',
  };
}
export function evaluate(c, input, ctx) {
  const findings = [];
  const add = (code) => findings.push({ code });
  if (validate(c).length) return { ok: false, findings: [{ code: 'invalid-config' }] };
  if (!c.requiredArtifacts.length) add('artifacts-unbound');
  if (!revision.test(ctx.revision || '')) add('revision-required');
  const artifacts = Array.isArray(input?.artifacts) ? input.artifacts : [];
  if (!Array.isArray(input?.artifacts)) add('evidence-missing');
  for (const id of c.requiredArtifacts) {
    const matches = artifacts.filter((a) => a?.id === id);
    if (matches.length !== 1) {
      add('artifact-count-invalid');
      continue;
    }
    const a = matches[0];
    if (a.revision !== ctx.revision || a.project !== ctx.project || a.environment !== ctx.stage)
      add('artifact-scope-mismatch');
    if (!sha.test(a.sha256 || '') || a.contentSha256 !== a.sha256) add('artifact-digest-mismatch');
    if (
      !identifier.test(a.buildId || '') ||
      !sha.test(a.receiptDigest || '') ||
      a.receiptRevision !== ctx.revision
    )
      add('provenance-missing');
    if (!Number.isFinite(a.observedAt) || a.observedAt > ctx.now || ctx.now - a.observedAt > c.maxAgeMs)
      add('artifact-evidence-stale');
    if (a.deleted === true || a.retained !== true) add('artifact-not-retained');
  }
  for (const id of c.protectedIds) {
    const matches = artifacts.filter((a) => a?.id === id);
    if (matches.length !== 1 || matches[0].protected !== true || matches[0].deleted !== false)
      add('protected-artifact-unsafe');
  }
  return { ok: findings.length === 0, findings };
}
export function example(ctx) {
  const rev = ctx.revision || 'a'.repeat(40),
    digest = 'b'.repeat(64);
  return {
    config: { requiredArtifacts: ['app'], protectedIds: ['app'], maxAgeMs: 86400000 },
    input: {
      artifacts: [
        {
          id: 'app',
          project: ctx.project,
          environment: ctx.stage,
          revision: rev,
          sha256: digest,
          contentSha256: digest,
          buildId: 'build-1',
          receiptDigest: digest,
          receiptRevision: rev,
          observedAt: ctx.now,
          retained: true,
          protected: true,
          deleted: false,
        },
      ],
    },
  };
}

// Read only: reject symlinks at every component, including the final file.
export async function inspectKitArtifact(root, artifactId, receiptPath, ctx) {
  const { promises: fs } = await import('node:fs');
  const path = await import('node:path');
  const { createHash } = await import('node:crypto');
  if (!identifier.test(artifactId || '') || !path.isAbsolute(root)) throw new Error('Invalid root or artifact ID');
  const rootReal = await fs.realpath(root);
  async function read(relative) {
    if (
      typeof relative !== 'string' ||
      !relative ||
      path.isAbsolute(relative) ||
      relative.split(/[\\/]/).some((p) => !p || p === '.' || p === '..')
    )
      throw new Error('Unsafe path');
    let current = rootReal;
    for (const part of relative.split(/[\\/]/)) {
      current = path.join(current, part);
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw new Error('Symlinks forbidden');
    }
    const real = await fs.realpath(current);
    if (!real.startsWith(rootReal + path.sep) || !(await fs.stat(real)).isFile()) throw new Error('Unsafe file');
    return fs.readFile(real);
  }
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const manifestBytes = await read(`.kit-delivery/artifacts/${artifactId}.json`);
  const manifest = JSON.parse(manifestBytes);
  if (
    manifest.id !== artifactId ||
    manifest.project !== ctx.project ||
    manifest.environment !== ctx.stage ||
    manifest.revision !== ctx.revision ||
    !sha.test(manifest.sha256 || '')
  )
    throw new Error('Manifest scope mismatch');
  const content = await read(manifest.file);
  const contentSha256 = hash(content);
  if (contentSha256 !== manifest.sha256) throw new Error('Artifact digest mismatch');
  if (
    !/^\.kit-delivery\/receipts\/[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/.test(
      receiptPath || '',
    )
  )
    throw new Error('Invalid receipt path');
  const receiptBytes = await read(receiptPath);
  const receipt = JSON.parse(receiptBytes);
  if (
    receipt.project !== ctx.project ||
    receipt.revision !== ctx.revision ||
    receipt.status !== 'passed' ||
    !identifier.test(receipt.runId || '')
  )
    throw new Error('Receipt scope mismatch');
  return {
    id: artifactId,
    project: ctx.project,
    environment: ctx.stage,
    revision: ctx.revision,
    sha256: manifest.sha256,
    contentSha256,
    manifestDigest: hash(manifestBytes),
    receiptDigest: hash(receiptBytes),
    receiptRevision: receipt.revision,
    buildId: receipt.runId,
    observedAt: Date.now(),
  };
}
export function planReclamation(config, inventory, now) {
  if (validate(config).length || !Array.isArray(inventory) || !Number.isFinite(now))
    throw new Error('Invalid inventory');
  const protectedIds = new Set([...config.protectedIds, ...config.requiredArtifacts]);
  return inventory.map((item) => ({
    id: item?.id,
    action:
      identifier.test(item?.id || '') &&
      !protectedIds.has(item.id) &&
      Number.isFinite(item.retainUntil) &&
      item.retainUntil <= now &&
      item.inUse === false
        ? 'eligible-for-review'
        : 'retain',
  }));
}
