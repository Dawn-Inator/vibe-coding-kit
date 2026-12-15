import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  defaults,
  validate,
  example,
  evaluate,
  inspectMigrationFile,
} from '../../../src/platform/engineering/migrations.mjs';
test('example requires files and validates', () => {
  const e = example();
  assert.deepEqual(validate(e.config), []);
  assert.equal(evaluate(e.config, e.input, { root: resolve('.') }).ok, true);
  assert.equal(evaluate(defaults(), {}, {}).ok, false);
  delete e.input.migrations[0].rollbackPath;
  assert.equal(evaluate(e.config, e.input, { root: resolve('.') }).ok, false);
});
test('file checks and applied drift', () => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-check-'));
  try {
    writeFileSync(join(dir, 'up.sql'), 'SELECT 1;');
    writeFileSync(join(dir, 'down.sql'), 'SELECT 2;');
    writeFileSync(join(dir, 'empty.sql'), ' ');
    symlinkSync('up.sql', join(dir, 'link.sql'));
    const checksum = inspectMigrationFile(dir, 'up.sql');
    for (const p of ['../outside', 'empty.sql', 'link.sql']) assert.throws(() => inspectMigrationFile(dir, p));
    const c = { applied: ['001'], requireRollback: true },
      input = {
        applied: ['001'],
        appliedChecksums: { '001': checksum },
        migrations: [{ id: '001', path: 'up.sql', checksum }],
      };
    assert.equal(evaluate(c, input, { root: dir }).ok, true);
    input.appliedChecksums['001'] = 'b'.repeat(64);
    assert.equal(evaluate(c, input, { root: dir }).ok, false);
    input.applied = [];
    c.applied = [];
    input.migrations[0].compatibility = 'compatible';
    input.migrations[0].rollbackPath = 'up.sql';
    assert.equal(evaluate(c, input, { root: dir }).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
