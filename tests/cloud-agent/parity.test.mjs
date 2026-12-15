import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parity } from '../../src/cloud-agent/parity.mjs';
import { routes } from '../../src/cloud-agent/contract.mjs';
const project = { version: 1, project: 'demo', operations: ['module-test'] };
function fixture(t, config) {
  const root = mkdtempSync(join(tmpdir(), 'cloud-parity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (config) {
    mkdirSync(join(root, '.vibe-coding/delivery'), { recursive: true });
    writeFileSync(join(root, '.vibe-coding/delivery/cloud-parity.json'), JSON.stringify(config));
  }
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      scripts: {
        'test:module': 'node test.mjs',
        'device:check': 'node device.mjs',
        'future:build': 'node build.mjs',
      },
    }),
  );
  return root;
}
const example = () =>
  JSON.parse(
    readFileSync(
      new URL('../../templates/delivery/cloud-agent/parity.example.json', import.meta.url),
      'utf8',
    ),
  );

test('built-in inventory distinguishes availability, enabled state and explicit local exceptions', (t) => {
  const result = parity(fixture(t), project);
  assert.equal(result.ok, true);
  assert.equal(result.entries.filter((x) => x.kind === 'operation').length, Object.keys(routes).length);
  assert.equal(result.entries.find((x) => x.id === 'module-test').enabled, true);
  assert.equal(result.entries.find((x) => x.id === 'deploy-dev').enabled, false);
  assert.equal(result.entries.find((x) => x.id === 'deploy-dev').available, true);
  for (const id of ['physical-device', 'initial-credentials', 'production-approval'])
    assert.equal(result.entries.find((x) => x.id === id).kind, 'local-only');
  assert.match(result.notice, /permissions/);
});

test('opt-in scripts cover cloud, local-only and pending without granting permission', (t) => {
  const root = fixture(t, example());
  const result = parity(root, project);
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  assert.equal(result.entries.find((x) => x.id === 'test:module').route, 'github');
  assert.equal(result.entries.find((x) => x.id === 'device:check').kind, 'local-only');
  assert.match(result.coverage, /explicitly listed/);
});

test('detects missing, duplicate, stale, invalid and disabled entries even with a query', (t) => {
  const config = {
    version: 1,
    scope: { scripts: ['test:module', 'device:check', 'future:build', 'absent', 'absent'] },
    entries: [
      { script: 'test:module', kind: 'cloud', operation: 'deploy-dev' },
      { script: 'test:module', kind: 'cloud', operation: 'unknown' },
      { script: 'device:check', kind: 'local-only', reason: '' },
      { script: 'future:build', kind: 'pending', reason: 'waiting', due: '2000-01-01' },
    ],
  };
  const result = parity(fixture(t, config), project, 'host-status');
  assert.equal(result.ok, false);
  const codes = new Set(result.findings.map((x) => x.code));
  for (const code of [
    'operation-not-enabled',
    'invalid-operation',
    'invalid-local-reason',
    'pending-expired',
    'script-missing',
    'duplicate-scope',
    'duplicate-entry',
    'missing-entry',
  ])
    assert.ok(codes.has(code), code);
  assert.ok(result.entries.every((x) => x.id === 'host-status'));
});

test('invalid project and symlinked configuration fail closed', (t) => {
  const root = fixture(t);
  assert.equal(parity(root, { ...project, operations: ['unknown'] }).ok, false);
  mkdirSync(join(root, '.vibe-coding/delivery'), { recursive: true });
  symlinkSync(join(root, 'package.json'), join(root, '.vibe-coding/delivery/cloud-parity.json'));
  assert.ok(parity(root, project).findings.some((x) => x.code === 'parity-config-unreadable'));
});
