import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyTransaction, run } from '../../src/delivery/index.mjs';

const kit = resolve(fileURLToPath(new URL('../..', import.meta.url)));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-install-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const read = (root, path) => readFileSync(join(root, path), 'utf8');
const state = (root) => JSON.parse(read(root, '.vibe-coding/delivery/install.json'));
const invoke = (root, ...args) =>
  spawnSync(process.execPath, [join(kit, 'cli.mjs'), 'delivery', ...args, '--project-root', root], {
    encoding: 'utf8',
  });

test('init preflights conflicts without changing other files', async (t) => {
  const root = fixture(t);
  mkdirSync(join(root, '.vibe-coding/delivery'), { recursive: true });
  writeFileSync(join(root, '.vibe-coding/delivery/quality.json'), 'custom\n');
  const result = await run(root, 'init', { components: 'quality,pool', example: 'yes' });
  assert.equal(result.ok, false);
  assert.equal(result.conflicts[0].path, '.vibe-coding/delivery/quality.json');
  assert.equal(read(root, '.vibe-coding/delivery/quality.json'), 'custom\n');
  assert.equal(existsSync(join(root, '.gitignore')), false);
  assert.equal(existsSync(join(root, 'orders')), false);
});

test('rejects redirected target paths and unsafe install-state paths', async (t) => {
  const root = fixture(t);
  const outside = fixture(t);
  symlinkSync(outside, join(root, '.vibe-coding'));
  await assert.rejects(run(root, 'init', { components: 'quality' }), /Symlink/);
  assert.deepEqual(readdirSync(outside), []);
  const root2 = fixture(t);
  mkdirSync(join(root2, '.vibe-coding/delivery'), { recursive: true });
  writeFileSync(
    join(root2, '.vibe-coding/delivery/install.json'),
    JSON.stringify({ version: 1, components: [], files: { '../escape': 'a'.repeat(64) } }),
  );
  await assert.rejects(run(root2, 'doctor'), /Invalid delivery install state/);
});

test('upgrade preserves customizations and changes only unmodified managed templates', async (t) => {
  const root = fixture(t);
  await run(root, 'init', { components: 'pool', pool: 'shared' });
  const before = read(root, '.vibe-coding/delivery/pool.json');
  const preview = await run(root, 'upgrade', { pool: 'mixed', check: true });
  assert.equal(preview.ok, true);
  assert.equal(read(root, '.vibe-coding/delivery/pool.json'), before);
  assert.equal((await run(root, 'upgrade', { pool: 'mixed' })).ok, true);
  assert.notEqual(read(root, '.vibe-coding/delivery/pool.json'), before);
  writeFileSync(join(root, '.vibe-coding/delivery/pool.json'), 'user change\n');
  const conflict = await run(root, 'upgrade', { pool: 'dedicated' });
  assert.equal(conflict.ok, false);
  assert.equal(read(root, '.vibe-coding/delivery/pool.json'), 'user change\n');
  assert.equal(state(root).pool, 'mixed');
});

test('disable removes only unchanged managed workflows and preserves data and history', async (t) => {
  const root = fixture(t);
  await run(root, 'init', { components: 'quality,pool', github: 'yes', example: 'yes' });
  const workflows = Object.keys(state(root).files).filter((p) => p.startsWith('.github/workflows/'));
  assert.ok(workflows.length);
  mkdirSync(join(root, '.kit-delivery/receipts'), { recursive: true });
  writeFileSync(join(root, '.kit-delivery/receipts/history.json'), 'history');
  const extra = join(root, '.github/workflows/user.yml');
  writeFileSync(extra, 'user');
  writeFileSync(join(root, workflows[0]), 'custom workflow');
  const conflict = await run(root, 'disable', { components: 'quality' });
  assert.equal(conflict.ok, false);
  assert.ok(state(root).components.includes('quality'));
  assert.equal(read(root, workflows[0]), 'custom workflow');
  const template = join(kit, 'templates/delivery/github', workflows[0].slice('.github/workflows/'.length));
  writeFileSync(join(root, workflows[0]), readFileSync(template));
  const result = await run(root, 'disable', { components: 'quality' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.removedWorkflows.sort(), workflows.sort());
  for (const file of workflows) assert.equal(existsSync(join(root, file)), false);
  assert.equal(read(root, '.kit-delivery/receipts/history.json'), 'history');
  assert.equal(readFileSync(extra, 'utf8'), 'user');
  assert.ok(existsSync(join(root, '.vibe-coding/delivery/quality.json')));
  assert.deepEqual(state(root).components, ['pool']);
});

test('transaction rolls back prior commits when later target changes', (t) => {
  const root = fixture(t);
  writeFileSync(join(root, 'one'), 'before');
  writeFileSync(join(root, 'two'), 'before');
  assert.throws(
    () =>
      applyTransaction(
        root,
        [
          ['one', Buffer.from('after'), Buffer.from('before')],
          ['two', Buffer.from('after'), Buffer.from('before')],
        ],
        {
          beforeCommit(path) {
            if (path === 'two') writeFileSync(join(root, 'two'), 'concurrent');
          },
        },
      ),
    /rolled back/,
  );
  assert.equal(read(root, 'one'), 'before');
  assert.equal(read(root, 'two'), 'concurrent');
  assert.deepEqual(readdirSync(root).sort(), ['one', 'two']);
});

test('CLI routes enabled components and refuses disabled ones', (t) => {
  const root = fixture(t);
  const init = invoke(root, 'init', '--components', 'pool', '--pool', 'shared');
  assert.equal(init.status, 0, init.stderr);
  const plan = invoke(root, 'pool', 'plan');
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(JSON.parse(plan.stdout).ok, true);
  assert.equal(invoke(root, 'disable', '--components', 'pool').status, 0);
  const disabled = invoke(root, 'pool', 'plan');
  assert.notEqual(disabled.status, 0);
  assert.match(disabled.stderr, /not enabled/);
});

test('installs template file execute permissions', async (t) => {
  const root = fixture(t);
  await run(root, 'init', { components: 'build' });
  const directory = join(kit, 'templates/delivery/build');
  for (const name of readdirSync(directory)) {
    const source = join(directory, name);
    if (!statSync(source).isFile()) continue;
    assert.equal(
      statSync(join(root, '.vibe-coding/delivery/build', name)).mode & 0o111,
      statSync(source).mode & 0o111,
    );
  }
});

test('unchanged upstream preserves customized configuration during unrelated upgrade', async (t) => {
  const root = fixture(t);
  await run(root, 'init', { components: 'quality' });
  const path = '.vibe-coding/delivery/quality.json';
  writeFileSync(join(root, path), 'local customization\n');
  const result = await run(root, 'upgrade', { components: 'quality,pool' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.customized, [path]);
  assert.equal(read(root, path), 'local customization\n');
  assert.ok(existsSync(join(root, '.vibe-coding/delivery/pool.json')));
});

test('workflows follow enabled components and unrelated disable leaves them intact', async (t) => {
  const root = fixture(t);
  await run(root, 'init', { components: 'quality,build,topology', github: 'yes' });
  const quality = '.github/workflows/kit-module.yml';
  const build = '.github/workflows/kit-build.yml';
  assert.ok(existsSync(join(root, quality)));
  assert.ok(existsSync(join(root, build)));
  const unrelated = await run(root, 'disable', { components: 'topology' });
  assert.deepEqual(unrelated.removedWorkflows, []);
  assert.ok(existsSync(join(root, quality)));
  assert.ok(existsSync(join(root, build)));
  const disabled = await run(root, 'disable', { components: 'quality' });
  assert.deepEqual(disabled.removedWorkflows, [quality]);
  assert.equal(existsSync(join(root, quality)), false);
  assert.ok(existsSync(join(root, build)));
  await run(root, 'upgrade', { components: 'build,release' });
  assert.equal(existsSync(join(root, quality)), false);
  assert.ok(existsSync(join(root, build)));
});

test('refuses an unrecognized workflow inserted into install state', async (t) => {
  const root = fixture(t);
  await run(root, 'init', { components: 'quality', github: 'yes' });
  const path = join(root, '.vibe-coding/delivery/install.json');
  const altered = JSON.parse(readFileSync(path, 'utf8'));
  altered.files['.github/workflows/user.yml'] = 'a'.repeat(64);
  writeFileSync(path, JSON.stringify(altered));
  await assert.rejects(run(root, 'disable', { components: 'quality' }), /Unrecognized managed workflow/);
});

test('GitHub opt-in installs no workflow for unrelated components', async (t) => {
  const root = fixture(t);
  await run(root, 'init', { components: 'topology', github: 'yes' });
  assert.equal(existsSync(join(root, '.github/workflows/kit-module.yml')), false);
  assert.equal(existsSync(join(root, '.github/workflows/kit-build.yml')), false);
});

test('policy requires quality but architecture stays optional and independently removable', async (t) => {
  const root = fixture(t);
  const installed = await run(root, 'init', {
    components: 'quality,policy',
    testMode: 'light',
    trigger: 'manual',
  });
  assert.equal(installed.ok, true);
  assert.equal(existsSync(join(root, 'engineering/testing/registry/suites.json')), false);
  assert.equal(existsSync(join(root, '.vibe-coding/delivery/triggers/pre-commit.mjs')), false);
  await run(root, 'upgrade', { components: 'quality,policy,architecture' });
  const result = await run(root, 'disable', { components: 'architecture' });
  assert.equal(result.ok, true);
  assert.ok(result.components.includes('policy'));
  await assert.rejects(run(root, 'disable', { components: 'quality' }), /Disable policy/);
});

test('setup keeps a web-only build plan free of unrelated platform templates', async (t) => {
  const root = fixture(t);
  const result = await run(root, 'setup', { profile: 'rapid', testing: 'off', builds: 'web', confirm: 'yes' });
  assert.equal(result.ok, true, JSON.stringify(result));
  const buildRoot = join(root, '.vibe-coding/delivery/build');
  assert.deepEqual(readdirSync(buildRoot).sort(), ['assignments.json', 'recipes.json']);
  assert.equal(existsSync(join(buildRoot, 'platform/android-sign.mjs')), false);
  assert.equal(existsSync(join(buildRoot, 'platform/testflight.mjs')), false);
});

test('setup refuses to adopt legacy installations and init cannot replace an onboarded plan', async (t) => {
  const legacy = fixture(t);
  await run(legacy, 'init', { components: 'quality' });
  const original = read(legacy, '.vibe-coding/delivery/quality.json');
  await assert.rejects(run(legacy, 'setup', { profile: 'rapid', confirm: 'yes' }), /predates setup/);
  assert.equal(read(legacy, '.vibe-coding/delivery/quality.json'), original);
  const root = fixture(t);
  await run(root, 'setup', { profile: 'rapid', confirm: 'yes' });
  await assert.rejects(run(root, 'init', { components: 'quality' }), /uses delivery setup/);
});

test('setup can be reconfigured after disable without silently restoring GitHub workflows', async (t) => {
  const root = fixture(t);
  await run(root, 'setup', { profile: 'rapid', testing: 'local', github: 'yes', confirm: 'yes' });
  const disabled = await run(root, 'disable', {});
  assert.equal(disabled.ok, true);
  assert.equal(state(root).github, false);
  await assert.rejects(run(root, 'setup', {}), /explicitly reconfigure/);
  const reconfigured = await run(root, 'setup', { testing: 'off', github: 'no', confirm: 'yes' });
  assert.equal(reconfigured.ok, true, JSON.stringify(reconfigured));
  assert.deepEqual(state(root).components, []);
  assert.equal(state(root).onboarding.testing, 'off');
  assert.equal(state(root).onboarding.github, false);
  assert.equal(state(root).onboardingNeedsReconfigure, undefined);
  assert.equal(existsSync(join(root, '.github/workflows/kit-module.yml')), false);
});

test('setup rejects module changes while quality or architecture remains active', async (t) => {
  const root = fixture(t);
  await run(root, 'setup', {
    profile: 'standard',
    testing: 'local',
    modules: 'orders',
    topology: 'no',
    confirm: 'yes',
  });
  const before = read(root, 'engineering/testing/registry/suites.json');
  await assert.rejects(
    run(root, 'setup', { modules: 'stock', confirm: 'yes' }),
    /Changing modules requires disabling/,
  );
  assert.equal(read(root, 'engineering/testing/registry/suites.json'), before);
});

test('push and PR setup install adapter only; off setup records branch map with minimal files', async (t) => {
  const root = fixture(t);
  const result = await run(root, 'setup', {
    profile: 'dual',
    testing: 'local',
    trigger: 'push',
    topology: 'no',
    confirm: 'yes',
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(existsSync(join(root, '.vibe-coding/delivery/triggers/github.mjs')));
  assert.equal(existsSync(join(root, '.github/workflows')), false);
  assert.match(read(root, '.vibe-coding/delivery/ONBOARDING.md'), /triggers\/github\.mjs/);
  const off = fixture(t);
  await run(off, 'setup', { profile: 'rapid', testing: 'off', confirm: 'yes' });
  assert.equal(existsSync(join(off, '.vibe-coding/delivery/machine-plan.json')), false);
  assert.ok(existsSync(join(off, '.vibe-coding/delivery/branch-policy.json')));
  assert.match(read(off, '.vibe-coding/delivery/ONBOARDING.md'), /测试已关闭/);
});
