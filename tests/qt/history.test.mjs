import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { recordChange, rollback } from '../../src/delivery/history.mjs';
import { assertDependencies, validateVersion } from '../../src/delivery/catalog.mjs';
const hash = (b) => createHash('sha256').update(b).digest('hex');
const statePath = '.vibe-coding/delivery/install.json';
const configPath = '.vibe-coding/delivery/quality.json';
const enc = (x) => Buffer.from(JSON.stringify(x));
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'kit-history-'));
  const read = (_, p) => {
    try {
      return readFileSync(join(root, p));
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  };
  const applyTransaction = (_, writes) => {
    for (const [p, after, before] of writes) {
      assert.deepEqual(read(root, p), before);
      mkdirSync(dirname(join(root, p)), { recursive: true });
      if (after === null) rmSync(join(root, p));
      else writeFileSync(join(root, p), after);
    }
  };
  return { root, read, applyTransaction, loadState: () => JSON.parse(read(root, statePath)) };
}
test('records and restores managed content; detects manual changes', () => {
  const f = fixture();
  try {
    const old = enc({ value: 1 }),
      next = enc({ value: 2 });
    const previous = { version: 1, components: ['quality'], files: { [configPath]: hash(old) } };
    const state = { ...previous, configVersion: 2, files: { [configPath]: hash(next) } };
    f.applyTransaction(f.root, [
      [configPath, old, null],
      [statePath, enc(previous), null],
    ]);
    const writes = [
      [configPath, next, old],
      [statePath, enc(state), enc(previous)],
    ];
    const history = recordChange(f.root, writes, previous, state, f.read);
    f.applyTransaction(f.root, [...writes, ...history]);
    assert.equal(rollback(f.root, { check: true }, f).ok, true);
    writeFileSync(join(f.root, configPath), 'manual');
    assert.throws(() => rollback(f.root, { confirm: 'yes' }, f), /changed/);
    writeFileSync(join(f.root, configPath), next);
    assert.equal(rollback(f.root, { confirm: 'yes' }, f).ok, true);
    assert.deepEqual(f.read(f.root, configPath), old);
    assert.deepEqual(f.loadState(), previous);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
test('rejects unsupported versions, secrets and symlinks', () => {
  assert.equal(validateVersion({ version: 1 }), 1);
  assert.throws(() => validateVersion({ version: 1, configVersion: 3 }));
  assert.throws(() => assertDependencies(['policy']));
  const f = fixture();
  try {
    const secret = enc({ password: 'actual-secret' });
    const state = { version: 1, configVersion: 2, files: { [configPath]: hash(secret) } };
    assert.deepEqual(recordChange(f.root, [[configPath, secret, null]], null, state, f.read), []);
    mkdirSync(join(f.root, '.vibe-coding'), { recursive: true });
    symlinkSync(tmpdir(), join(f.root, '.vibe-coding/delivery'));
    assert.throws(() => recordChange(f.root, [[configPath, secret, null]], null, state, f.read), /Symlink/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('supports generated test files, opted-in legacy examples and workflow deletion', () => {
  const f = fixture();
  try {
    const paths = [
      'engineering/testing/modules/orders/unit/check.mjs',
      'engineering/testing/integration/e2e.mjs',
      'orders/check.mjs',
      '.github/workflows/kit-build.yml',
    ];
    const old = Buffer.from('old');
    const next = Buffer.from('new');
    const previous = {
      version: 1,
      example: true,
      files: Object.fromEntries(paths.map((p) => [p, hash(old)])),
    };
    const state = {
      ...previous,
      configVersion: 2,
      files: Object.fromEntries(paths.slice(0, 3).map((p) => [p, hash(next)])),
    };
    f.applyTransaction(f.root, [...paths.map((p) => [p, old, null]), [statePath, enc(previous), null]]);
    const writes = [
      ...paths.map((p, i) => [p, i === 3 ? null : next, old]),
      [statePath, enc(state), enc(previous)],
    ];
    f.applyTransaction(f.root, [...writes, ...recordChange(f.root, writes, previous, state, f.read)]);
    rollback(f.root, { confirm: 'yes' }, f);
    for (const p of paths) assert.deepEqual(f.read(f.root, p), old);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('rejects rollback extra options and does not snapshot customized files', () => {
  const f = fixture();
  try {
    assert.throws(() => rollback(f.root, { check: true, surprise: true }, f), /options/);
    assert.throws(() => rollback(f.root, { check: true, positional: ['rollback', 'extra'] }, f), /options/);
    const customized = Buffer.from('custom');
    const changed = Buffer.from('updated');
    const previous = { version: 1, files: { [configPath]: hash(Buffer.from('original')) } };
    const state = { version: 1, configVersion: 2, files: { [configPath]: hash(changed) } };
    f.applyTransaction(f.root, [[configPath, customized, null]]);
    assert.deepEqual(recordChange(f.root, [[configPath, changed, customized]], previous, state, f.read), []);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('managed repair can be rolled back to a missing file', () => {
  const f = fixture();
  try {
    const original = enc({ value: 1 });
    const previous = { version: 1, components: ['quality'], files: { [configPath]: hash(original) } };
    const state = { ...previous };
    f.applyTransaction(f.root, [[statePath, enc(previous), null]]);
    const writes = [[configPath, original, null], [statePath, enc(state), enc(previous)]];
    f.applyTransaction(f.root, [...writes, ...recordChange(f.root, writes, previous, state, f.read)]);
    assert.equal(rollback(f.root, { confirm: 'yes' }, f).ok, true);
    assert.equal(f.read(f.root, configPath), null);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('rolls back module replacement, coordinator removal, pool and executor changes together', () => {
  const f = fixture();
  try {
    const coordinator = '.vibe-coding/delivery/coordinator.json';
    const pool = '.vibe-coding/delivery/pool.json';
    const oldModule = 'engineering/testing/modules/old/unit/check.mjs';
    const newModule = 'engineering/testing/modules/new/unit/check.mjs';
    const before = { [coordinator]: enc({ enabled: true }), [pool]: enc({ workers: ['one'] }), [oldModule]: Buffer.from('old module') };
    const after = { [pool]: enc({ workers: ['two'] }), [newModule]: Buffer.from('new module') };
    const previous = { version: 1, configVersion: 2, components: ['quality', 'pool', 'coordinator'], onboarding: { executor: 'coordinator', modules: ['old'] }, files: Object.fromEntries(Object.entries(before).map(([k,v]) => [k,hash(v)])) };
    const state = { version: 1, configVersion: 2, components: ['quality', 'pool'], onboarding: { executor: 'local', modules: ['new'] }, files: Object.fromEntries(Object.entries(after).map(([k,v]) => [k,hash(v)])) };
    f.applyTransaction(f.root, [...Object.entries(before).map(([p,v]) => [p,v,null]), [statePath,enc(previous),null]]);
    const writes = [...new Set([...Object.keys(before),...Object.keys(after)])].map(p => [p,after[p] ?? null,before[p] ?? null]);
    writes.push([statePath,enc(state),enc(previous)]);
    f.applyTransaction(f.root,[...writes,...recordChange(f.root,writes,previous,state,f.read)]);
    rollback(f.root,{confirm:'yes'},f);
    for (const [p,v] of Object.entries(before)) assert.deepEqual(f.read(f.root,p),v);
    assert.equal(f.read(f.root,newModule),null);
    assert.deepEqual(f.loadState(),previous);
  } finally { rmSync(f.root,{recursive:true,force:true}); }
});

test('history rejects out of scope and never snapshots bearer credentials', () => {
  const f=fixture();
  try {
    const payload=Buffer.from('Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345');
    const state={version:1,files:{[configPath]:hash(payload)}};
    assert.deepEqual(recordChange(f.root,[[configPath,payload,null]],null,state,f.read),[]);
    assert.throws(() => recordChange(f.root,[['../outside',Buffer.from('x'),null]],null,state,f.read),/Unsafe/);
  } finally { rmSync(f.root,{recursive:true,force:true}); }
});
