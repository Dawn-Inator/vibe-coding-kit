import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSetup } from '../../src/onboarding/choices.mjs';
import { machinePlan, moduleNames } from '../../src/onboarding/machines.mjs';
import { testingFiles } from '../../src/onboarding/starter.mjs';

test('machine count never invents module names and exclusive permits serial shared modules', () => {
  const config = normalizeSetup({
    profile: 'standard',
    testing: 'remote',
    machines: 3,
    pool: 'exclusive',
    modules: 'orders,stock',
  });
  assert.equal(config.slots, 1);
  const plan = machinePlan(config);
  assert.ok(plan.hosts.every((h) => h.slots === 1 && h.modules.includes('*')));
  assert.deepEqual(moduleNames({ ...config, modules: [] }), ['app']);
  assert.throws(() => normalizeSetup({ ...config, slots: 2 }), /one slot/);
  assert.throws(
    () => normalizeSetup({ profile: 'standard', testing: 'hybrid', machines: 1, pool: 'mixed' }),
    /mixed/,
  );
  assert.throws(
    () =>
      normalizeSetup({ profile: 'standard', testing: 'local', pool: 'dedicated', modules: 'orders,stock' }),
    /dedicated/,
  );
});

test('explicit module input maps add paths without dropping starter roots', () => {
  const config = normalizeSetup({
    profile: 'standard',
    testing: 'local',
    modules: 'orders,stock',
    moduleInputs: 'orders=apps/orders,stock=apps/stock',
  });
  const files = testingFiles(config, machinePlan(config));
  const modules = files['.vibe-coding/delivery/quality.json'].modules;
  assert.deepEqual(modules[0].inputs, ['engineering/testing/modules/orders', 'apps/orders']);
  assert.deepEqual(modules[1].inputs, ['engineering/testing/modules/stock', 'apps/stock']);
  for (const bad of [
    'orders=../other',
    'orders=/absolute',
    'orders=apps/../secret',
    'other=apps/other',
    'orders=a,orders=b',
  ])
    assert.throws(() =>
      normalizeSetup({ profile: 'standard', testing: 'local', modules: 'orders', moduleInputs: bad }),
    );
  const unmapped = testingFiles(
    normalizeSetup({ profile: 'standard', testing: 'local', modules: 'orders' }),
    {},
  );
  assert.deepEqual(unmapped['.vibe-coding/delivery/quality.json'].modules[0].inputs, [
    'engineering/testing/modules/orders',
  ]);
});

test('acceptance modes preserve failing starter checks and choose appropriate files', () => {
  for (const mode of ['feedback', 'integration', 'release']) {
    const config = normalizeSetup({ profile: 'standard', testing: 'local', acceptance: mode });
    const files = testingFiles(config, machinePlan(config));
    assert.ok(files['.vibe-coding/delivery/quality.json']);
    assert.match(files['engineering/testing/modules/app/unit/check.mjs'], /process.exitCode = 1/);
    assert.equal(Boolean(files['.vibe-coding/delivery/release.json']), mode !== 'feedback');
    assert.equal(Boolean(files['engineering/testing/registry/suites.json']), mode === 'release');
  }
  assert.throws(() => normalizeSetup({ profile: 'rapid', testing: 'local', acceptance: 'integration' }));
  assert.throws(() => normalizeSetup({ profile: 'standard', testing: 'off', acceptance: 'feedback' }));
});
