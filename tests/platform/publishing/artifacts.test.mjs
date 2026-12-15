import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validate, evaluate, example } from '../../../src/platform/publishing/artifacts.mjs';
const ctx = { project: 'example', stage: 'dev', revision: 'a'.repeat(40), now: 1000000 };
test('example passes and defaults require evidence', () => {
  const { config, input } = example(ctx);
  assert.deepEqual(validate(config), []);
  assert.equal(evaluate(config, input, ctx).ok, true);
  assert.equal(evaluate(defaults(ctx), {}, ctx).ok, false);
  assert.equal(evaluate(config, input, { ...ctx, revision: 'c'.repeat(40) }).ok, false);
  assert.equal(evaluate(config, input, { ...ctx, now: ctx.now + config.maxAgeMs + 1 }).ok, false);
});
test('detects digest mismatch and unsafe protected artifact', () => {
  const { config, input } = example(ctx);
  input.artifacts[0].contentSha256 = 'c'.repeat(64);
  input.artifacts[0].deleted = true;
  const codes = evaluate(config, input, ctx).findings.map((x) => x.code);
  assert.ok(codes.includes('artifact-digest-mismatch'));
  assert.ok(codes.includes('protected-artifact-unsafe'));
});
test('reclamation protects required and in-use artifacts', async () => {
  const { planReclamation } = await import('../../../src/platform/publishing/artifacts.mjs');
  const config = example(ctx).config;
  assert.deepEqual(
    planReclamation(
      config,
      [
        { id: 'app', retainUntil: 1, inUse: false },
        { id: 'old', retainUntil: 1, inUse: false },
        { id: 'busy', retainUntil: 1, inUse: true },
      ],
      2,
    ).map((x) => x.action),
    ['retain', 'eligible-for-review', 'retain'],
  );
});
test('inspection rejects traversal and symlink', async () => {
  const { mkdtemp, mkdir, writeFile, symlink, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { inspectKitArtifact } = await import('../../../src/platform/publishing/artifacts.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'kit-artifact-'));
  try {
    await mkdir(path.join(root, '.kit-delivery/artifacts'), { recursive: true });
    await writeFile(
      path.join(root, '.kit-delivery/artifacts/app.json'),
      JSON.stringify({
        id: 'app',
        project: ctx.project,
        environment: ctx.stage,
        revision: ctx.revision,
        sha256: 'b'.repeat(64),
        file: '../outside',
      }),
    );
    await assert.rejects(inspectKitArtifact(root, 'app', 'x', ctx));
    await symlink('/tmp', path.join(root, '.kit-delivery/artifacts/link.json'));
    await assert.rejects(inspectKitArtifact(root, 'link', 'x', ctx));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
