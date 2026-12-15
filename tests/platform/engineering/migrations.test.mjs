import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validate, example, evaluate } from '../../../src/platform/engineering/migrations.mjs';
test('migrations example and absent evidence', () => {
  const { config, input } = example({});
  assert.deepEqual(validate(config), []);
  assert.equal(evaluate(config, input, {}).ok, true);
  assert.equal(evaluate(defaults({}), {}, {}).ok, false);
});
test('missing rollback fails', () => {
  const e = example();
  e.input.migrations[0].rollback = '';
  assert.equal(evaluate(e.config, e.input).ok, false);
});
test('file checks reject traversal and checksum drift', async () => {
  const { inspectMigrationFile } = await import('../../../src/platform/engineering/migrations.mjs');
  assert.throws(() => inspectMigrationFile('/tmp', '../outside'));
  const e = example();
  e.input.applied = ['001'];
  e.config.applied = ['001'];
  e.input.appliedChecksums = { '001': 'b'.repeat(64) };
  assert.ok(evaluate(e.config, e.input).findings.some((x) => x.code === 'applied-checksum-drift'));
});
test('hashes SQL and rejects empty and linked files', async () => {
  const { mkdtempSync, writeFileSync, symlinkSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { inspectMigrationFile } = await import('../../../src/platform/engineering/migrations.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'migration-check-'));
  try {
    writeFileSync(join(dir, 'up.sql'), 'SELECT 1;');
    writeFileSync(join(dir, 'empty.sql'), '  ');
    symlinkSync('up.sql', join(dir, 'link.sql'));
    assert.match(inspectMigrationFile(dir, 'up.sql'), /^[a-f0-9]{64}$/);
    assert.throws(() => inspectMigrationFile(dir, 'empty.sql'));
    assert.throws(() => inspectMigrationFile(dir, 'link.sql'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
