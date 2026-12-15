import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run } from '../../src/delivery/index.mjs';

const registry = 'engineering/testing/registry/suites.json';
const quality = '.vibe-coding/delivery/quality.json';
const release = '.vibe-coding/delivery/release.json';
const check = (root) => run(root, 'architecture', { positional: ['architecture', 'check'] });
function write(root, path, content) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}
function change(root, path, edit) {
  const obj = JSON.parse(readFileSync(join(root, path), 'utf8'));
  edit(obj);
  write(root, path, JSON.stringify(obj));
}
async function fixture(t, components = 'quality,architecture,release') {
  const root = mkdtempSync(join(tmpdir(), 'kit-architecture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r = await run(root, 'init', { components, example: 'yes' });
  assert.equal(r.ok, true, JSON.stringify(r));
  return root;
}
async function expectFinding(root, code) {
  const r = await check(root);
  assert.equal(r.ok, false);
  assert.ok(
    r.findings.some((f) => f.code === code),
    JSON.stringify(r),
  );
}
test('CLI and doctor report six bound suites without executing project commands', async (t) => {
  const root = await fixture(t);
  const doctor = await run(root, 'doctor');
  assert.equal(doctor.ok, true, JSON.stringify(doctor));
  assert.equal(doctor.architecture.suites.length, 6);
  const cli = fileURLToPath(new URL('../../cli.mjs', import.meta.url));
  write(root, 'orders/check.mjs', "throw new Error('must not run')");
  const invoke = () =>
    spawnSync(process.execPath, [cli, 'delivery', 'architecture', 'check', '--project-root', root], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    });
  const good = invoke();
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.equal(JSON.parse(good.stdout).suites.filter((s) => s.active).length, 6);
  write(root, 'orders/tests/unit/unowned.spec.ts', 'throw new Error()');
  const bad = invoke();
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).findings[0].code, 'unregistered-file');
  assert.equal((await run(root, 'doctor')).architecture.ok, false);
  assert.equal(existsSync(join(root, '.kit-delivery')), false);
});
test('opt-in, upgrade and disable do not change the acceptance route', async (t) => {
  const root = await fixture(t, 'quality');
  assert.equal(existsSync(join(root, registry)), false);
  assert.equal('architecture' in (await run(root, 'doctor')), false);
  await assert.rejects(check(root), /not enabled/);
  assert.equal((await run(root, 'upgrade', { components: 'quality,architecture' })).ok, true);
  const result = await check(root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.suites.filter((s) => !s.active).length, 2);
  await run(root, 'disable', { components: 'architecture' });
  await assert.rejects(check(root), /not enabled/);
  assert.equal(existsSync(join(root, registry)), true);
});
test('missing registrations, duplicates, invalid ownership and unreachable tasks', async (t) => {
  const cases = [
    [registry, (r) => r.modules[0].suites[0].files.push('stock/check.mjs'), 'duplicate-file'],
    [registry, (r) => (r.modules[0].suites[0].files = ['stock/check.mjs']), 'wrong-owner'],
    [registry, (r) => r.modules.pop(), 'unregistered-module'],
    [registry, (r) => (r.modules[0].suites[0].files = ['orders/missing.mjs']), 'missing-file'],
    [registry, (r) => r.integrations.pop(), 'unregistered-command'],
    [registry, (r) => (r.modules[0].suites[0].kind = 'e2e'), 'invalid-configuration'],
    [registry, (r) => (r.modules[0].root = '../outside'), 'invalid-configuration'],
    [registry, (r) => r.scanRoots.push('node_modules'), 'invalid-configuration'],
    [registry, (r) => (r.modules[0].owner = ''), 'invalid-configuration'],
    [registry, (r) => (r.modules[0].suites[0].task = 'typo'), 'missing-command'],
    [release, (r) => (r.project = 'other'), 'project-mismatch'],
    [quality, (r) => r.modules[0].inputs.push('stock'), 'cross-module-input'],
    [quality, (r) => (r.modules[0].inputs = ['orders']), 'missing-input'],
    [quality, (r) => (r.modules[0].tasks[0].command = ['node', 'orders/service.mjs']), 'unwired-file'],
    [quality, (r) => (r.modules[1].tasks[0].command = r.modules[1].tasks[1].command), 'duplicate-command'],
  ];
  for (const [path, edit, code] of cases) {
    const root = await fixture(t);
    change(root, path, edit);
    await expectFinding(root, code);
  }
});
test('unregistered test conventions, copied bodies and empty tests', async (t) => {
  const root = await fixture(t);
  const extra = [
    'stock/test_new.py',
    'orders/new_test.go',
    'client/__tests__/basket.tsx',
    'shared/TotalTest.java',
  ];
  for (const file of extra) write(root, file, '// placeholder');
  write(root, 'client/check.mjs', readFileSync(join(root, 'orders/check.mjs')));
  write(root, 'stock/check.mjs', ' ');
  const result = await check(root);
  assert.deepEqual(
    result.findings
      .filter((f) => f.code === 'unregistered-file')
      .map((f) => f.path)
      .sort(),
    extra.sort(),
  );
  assert.ok(result.findings.some((f) => f.code === 'empty-file'));
  assert.ok(result.warnings.some((f) => f.code === 'identical-content'));
});
test('reject transitive relative JS imports into another service and deny symlinks', async (t) => {
  const root = await fixture(t);
  write(root, 'shared/api.mjs', "export { reserve } from '../stock/service.mjs'");
  await expectFinding(root, 'cross-module-import');
  symlinkSync(join(root, 'stock'), join(root, 'client/link'), process.platform === 'win32' ? 'junction' : 'dir');
  await expectFinding(root, 'symlink');
});
test('canonical Python layout with directory discovery and foreign import', async (t) => {
  const root = await fixture(t, 'quality,architecture');
  const file = 'apps/orders/tests/unit/test_total.py';
  write(root, file, 'def test_total(): assert 1 + 1 == 2');
  write(root, 'apps/stock/internal.py', 'qty = 3');
  change(root, registry, (r) => {
    r.scanRoots = ['apps'];
    r.integrations = [];
    r.modules = [
      {
        id: 'orders',
        root: 'apps/orders',
        owner: 'orders',
        suites: [{ task: 'unit', kind: 'unit', files: [file] }],
      },
      {
        id: 'stock',
        root: 'apps/stock',
        owner: 'stock',
        suites: [{ task: 'unit', kind: 'unit', files: ['apps/stock/tests/unit/test_stock.py'] }],
      },
    ];
  });
  write(root, 'apps/stock/tests/unit/test_stock.py', 'def test_stock(): assert 3 > 0');
  change(root, quality, (q) => {
    q.modules = ['orders', 'stock'].map((id) => ({
      id,
      inputs: ['apps/' + id],
      tasks: [
        {
          id: 'unit',
          command: ['pytest', 'apps/' + id + '/tests/unit'],
          requires: ['python'],
          report: 'counts',
          timeoutMs: 5000,
        },
      ],
    }));
  });
  const before = await check(root);
  assert.equal(before.ok, true, JSON.stringify(before));
  write(root, file, 'from apps.stock.internal import qty\ndef test_total(): assert qty == 3');
  await expectFinding(root, 'cross-module-import');
  change(root, registry, (r) => (r.modules[0].suites[0].kind = 'contract'));
  await expectFinding(root, 'wrong-kind');
});

test('a registered package can publish a narrow input to two consumers without exposing private files', async (t) => {
  const root = await fixture(t, 'quality,architecture');
  write(root, 'packages/pricing/public/price.mjs', 'export const price=12;');
  write(root, 'packages/pricing/private.mjs', 'export const secret=42;');
  write(root, 'packages/pricing/tests/unit/pricing.test.mjs', "import {price} from '../../public/price.mjs';");
  change(root, registry, (r) => {
    r.scanRoots.push('packages');
    r.modules.push({
      id: 'pricing',
      root: 'packages/pricing',
      owner: 'prices',
      publicInputs: ['packages/pricing/public'],
      suites: [{ task: 'unit', kind: 'unit', files: ['packages/pricing/tests/unit/pricing.test.mjs'] }],
    });
  });
  change(root, quality, (q) => {
    q.modules.push({
      id: 'pricing',
      inputs: ['packages/pricing'],
      tasks: [
        {
          id: 'unit',
          command: ['node', 'packages/pricing/tests/unit/pricing.test.mjs'],
          requires: ['node'],
          timeoutMs: 10000,
          report: 'counts',
        },
      ],
    });
    for (const consumer of q.modules.slice(0, 2)) {
      consumer.inputs.push('packages/pricing/public');
      write(
        root,
        consumer.id + '/check.mjs',
        "import {price} from '../packages/pricing/public/price.mjs';\n// " + consumer.id,
      );
    }
  });
  const allowed = await check(root);
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
  write(root, 'packages/pricing/public/price.mjs', "export {secret} from '../private.mjs'");
  await expectFinding(root, 'cross-module-import');
  change(root, quality, (q) => q.modules[0].inputs.push('packages/pricing'));
  await expectFinding(root, 'cross-module-input');
  change(root, registry, (r) => (r.modules.at(-1).publicInputs = ['packages/pricing']));
  await expectFinding(root, 'invalid-configuration');
});

test('shards must exactly match the registered suite and preserve input coverage', async (t) => {
  const root = await fixture(t, 'quality,architecture');
  const file = 'orders/tests/unit/another.test.mjs';
  write(root, file, "import assert from 'node:assert/strict'; assert.ok(true);");
  change(root, registry, (r) => r.modules[0].suites[0].files.push(file));
  change(root, quality, (q) => {
    const task = q.modules[0].tasks[0];
    task.command = ['node', '.vibe-coding/kit/src/quality/counts-adapter.mjs', 'node-test', '{files}'];
    task.shardFiles = ['orders/check.mjs', file];
    task.shardCount = 2;
  });
  const good = await check(root);
  assert.equal(good.ok, true, JSON.stringify(good));
  change(root, quality, (q) => {
    q.modules[0].tasks[0].shardFiles = ['orders/check.mjs'];
  });
  await expectFinding(root, 'shard-mismatch');
});

test('serial commands and fixed listeners generate advisory warnings', async (t) => {
  const root = await fixture(t, 'quality,architecture');
  change(root, quality, (q) => q.modules[0].tasks[0].command.push('--test-concurrency=1'));
  write(root, 'orders/check.mjs', 'const server = {}; server.listen(3000);');
  let result = await check(root);
  assert.ok(result.warnings.some((w) => w.code === 'serial-execution'));
  assert.ok(result.warnings.some((w) => w.code === 'fixed-listener'));
  change(root, quality, (q) => {
    q.modules[0].tasks[0].reason = 'Fixed fixture requires exclusive execution';
  });
  result = await check(root);
  assert.ok(!result.warnings.some((w) => w.code === 'serial-execution'));
});

test('serial shards and release execution limits are advisory and justified flags are acknowledged', async (t) => {
  const root = await fixture(t);
  const file = 'orders/tests/unit/another.test.mjs';
  write(root, file, "import assert from 'node:assert/strict'; assert.ok(true);");
  change(root, registry, (r) => r.modules[0].suites[0].files.push(file));
  change(root, quality, (q) => {
    const task = q.modules[0].tasks[0];
    task.command = ['node', '.vibe-coding/kit/src/quality/counts-adapter.mjs', 'node-test', '{files}'];
    task.shardFiles = ['orders/check.mjs', file];
    task.shardCount = 1;
  });
  change(root, release, (r) => {
    r.maxParallel = 1;
    r.integrations[0].command.push('--workers=1');
  });
  let result = await check(root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(result.warnings.some((w) => w.code === 'serial-shards' && w.path === 'quality/orders/unit'));
  assert.ok(result.warnings.some((w) => w.code === 'serial-release'));
  assert.ok(result.warnings.some((w) => w.code === 'serial-execution' && w.path === 'release/contract'));
  change(root, quality, (q) => {
    q.modules[0].tasks[0].reason = 'Files use a shared fixture';
  });
  change(root, release, (r) => {
    r.integrations[0].reason = 'Scenario uses an exclusive fixture';
  });
  result = await check(root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(!result.warnings.some((w) => w.code === 'serial-shards'));
  assert.ok(!result.warnings.some((w) => w.code === 'serial-execution' && w.path === 'release/contract'));
  assert.ok(result.warnings.some((w) => w.code === 'serial-release'));
});
