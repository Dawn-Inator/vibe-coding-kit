import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readFileSync,
  existsSync,
  readdirSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { groups } from '../../src/platform/catalog.mjs';
import { makeConfig } from '../../src/platform/index.mjs';

const kit = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const all = Object.values(groups).flat();
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'platform-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function invoke(root, ...args) {
  return spawnSync(process.execPath, [join(kit, 'cli.mjs'), 'delivery', ...args, '--project-root', root], {
    encoding: 'utf8',
  });
}
function successful(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}
const configPath = (root) => join(root, '.vibe-coding/delivery/platform.json');

test('config includes only selected modules and demo covers every module synthetically', (t) => {
  const config = makeConfig(all, 'standard', 0);
  assert.deepEqual(new Set(Object.keys(config.modules)), new Set(all));
  const root = fixture(t);
  successful(
    invoke(root, 'setup', '--profile', 'standard', '--testing', 'off', '--platform', 'all', '--confirm', 'yes'),
  );
  const plan = successful(invoke(root, 'platform', 'plan', '--stage', 'dev'));
  assert.deepEqual(new Set(Object.keys(plan.modules)), new Set(all));
  const result = successful(invoke(root, 'platform', 'demo', '--stage', 'dev'));
  assert.equal(result.ok, true);
  assert.equal(result.synthetic, true);
  assert.deepEqual(new Set(Object.keys(result.modules)), new Set(all));
  writeFileSync(join(root, 'demo.json'), JSON.stringify(result));
  const replay = invoke(
    root,
    'platform',
    'check',
    '--stage',
    'dev',
    '--input',
    'demo.json',
    '--revision',
    'a'.repeat(40),
  );
  assert.ok(
    replay.status !== 0 || JSON.parse(replay.stdout).ok === false,
    'demo output must not count as evidence',
  );
});

test('platform is optional and preview does not write; no-test projects can select modules', (t) => {
  const root = fixture(t);
  successful(invoke(root, 'setup', '--profile', 'rapid', '--check'));
  assert.deepEqual(readdirSync(root), []);
  successful(invoke(root, 'setup', '--profile', 'rapid', '--confirm', 'yes'));
  assert.equal(existsSync(configPath(root)), false);
  successful(
    invoke(
      root,
      'setup',
      '--profile',
      'standard',
      '--testing',
      'off',
      '--platform',
      'drift,secrets',
      '--confirm',
      'yes',
    ),
  );
  const config = JSON.parse(readFileSync(configPath(root), 'utf8'));
  assert.deepEqual(new Set(Object.keys(config.modules)), new Set(['drift', 'secrets']));
});

test('upgrade, disable and reconnect retain compatibility with existing setup', (t) => {
  const root = fixture(t);
  successful(invoke(root, 'setup', '--profile', 'rapid', '--confirm', 'yes'));
  successful(invoke(root, 'upgrade'));
  assert.equal(existsSync(configPath(root)), false);
  successful(invoke(root, 'setup', '--profile', 'rapid', '--platform', 'drift', '--confirm', 'yes'));
  successful(invoke(root, 'setup', '--profile', 'rapid', '--platform', 'none', '--confirm', 'yes'));
  successful(invoke(root, 'setup', '--profile', 'rapid', '--platform', 'secrets', '--confirm', 'yes'));
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(configPath(root), 'utf8')).modules), ['secrets']);
});

test('check rejects missing, malformed and mismatched evidence', (t) => {
  const root = fixture(t);
  successful(invoke(root, 'setup', '--profile', 'rapid', '--platform', 'drift', '--confirm', 'yes'));
  assert.notEqual(invoke(root, 'platform', 'check').status, 0);
  writeFileSync(join(root, 'evidence.json'), '{bad');
  assert.notEqual(invoke(root, 'platform', 'check', '--input', 'evidence.json').status, 0);
  writeFileSync(
    join(root, 'evidence.json'),
    JSON.stringify({ project: 'wrong-project', stage: 'prod', observedAt: 0, modules: {} }),
  );
  const result = invoke(root, 'platform', 'check', '--stage', 'dev', '--input', 'evidence.json');
  assert.ok(result.status !== 0 || JSON.parse(result.stdout).ok === false);
});

test('all configured examples pass real checks and one failed module leaves others independent', async (t) => {
  const root = fixture(t);
  successful(
    invoke(root, 'setup', '--profile', 'standard', '--testing', 'off', '--platform', 'all', '--confirm', 'yes'),
  );
  const revision = 'a'.repeat(40);
  const ctx = {
    project: 'project',
    profile: 'standard',
    stage: 'dev',
    stages: ['dev', 'stg', 'prod'],
    now: Date.now(),
    revision,
    root: kit,
  };
  const config = JSON.parse(readFileSync(configPath(root), 'utf8'));
  const inputs = {};
  for (const [group, ids] of Object.entries(groups))
    for (const id of ids) {
      const mod = await import(`../../src/platform/${group}/${id}.mjs`);
      const sample = mod.example(ctx);
      config.modules[id] = sample.config;
      inputs[id] = sample.input;
    }
  const demoFixture = 'templates/delivery/platform/security/supply-chain-demo.json';
  mkdirSync(join(root, 'templates/delivery/platform/security'), { recursive: true });
  copyFileSync(join(kit, demoFixture), join(root, demoFixture));
  const migrations = 'templates/delivery/platform/engineering/migrations';
  mkdirSync(join(root, migrations), { recursive: true });
  for (const file of ['up.sql', 'down.sql'])
    copyFileSync(join(kit, migrations, file), join(root, migrations, file));
  writeFileSync(configPath(root), JSON.stringify(config));
  const evidence = { project: config.project, stage: 'dev', observedAt: Date.now(), revision, modules: inputs };
  writeFileSync(join(root, 'evidence.json'), JSON.stringify(evidence));
  const good = successful(
    invoke(root, 'platform', 'check', '--stage', 'dev', '--input', 'evidence.json', '--revision', revision),
  );
  assert.equal(good.ok, true, JSON.stringify(good.findings));
  assert.deepEqual(new Set(Object.keys(good.modules)), new Set(all));
  for (const id of all) assert.equal(good.modules[id].ok, true, id);

  const mismatch = invoke(
    root,
    'platform',
    'check',
    '--stage',
    'dev',
    '--input',
    'evidence.json',
    '--revision',
    'b'.repeat(40),
  );
  assert.ok(mismatch.status !== 0 || JSON.parse(mismatch.stdout).ok === false);

  delete evidence.modules.drift;
  evidence.observedAt = Date.now();
  writeFileSync(join(root, 'evidence.json'), JSON.stringify(evidence));
  const bad = invoke(
    root,
    'platform',
    'check',
    '--stage',
    'dev',
    '--input',
    'evidence.json',
    '--revision',
    revision,
  );
  const checked = JSON.parse(bad.stdout);
  assert.equal(checked.ok, false);
  assert.equal(checked.modules.drift.ok, false);
  assert.ok(checked.modules.drift.findings.some((f) => f.code === 'missing-evidence'));
  for (const id of all.filter((id) => id !== 'drift')) assert.equal(checked.modules[id].ok, true, id);
});

test('stage overrides replace whole module configs, fall back to base and reject disabled bindings', async (t) => {
  const { validate, run } = await import('../../src/platform/index.mjs');
  const root = fixture(t);
  successful(
    invoke(root, 'setup', '--profile', 'standard', '--testing', 'off', '--platform', 'web', '--confirm', 'yes'),
  );
  const config = JSON.parse(readFileSync(configPath(root), 'utf8'));
  config.modules.web = { target: 'base-target', maxAgeMs: 300000 };
  config.stageModules = {
    dev: { web: { target: 'dev-target', maxAgeMs: 60000 } },
    prod: { web: { target: 'prod-target', maxAgeMs: 120000 } },
  };
  assert.deepEqual(validate(config), []);
  writeFileSync(configPath(root), JSON.stringify(config));
  for (const [stage, target] of [
    ['dev', 'dev-target'],
    ['stg', 'base-target'],
    ['prod', 'prod-target'],
  ]) {
    const plan = await run(root, 'plan', { stage });
    assert.equal(plan.ok, true, JSON.stringify(plan));
    assert.equal(plan.modules.web.target, target);
    const revision = 'a'.repeat(40),
      observedAt = Date.now();
    const observation = {
      target,
      stage,
      revision,
      observedAt,
      checks: Object.fromEntries(['origin', 'cdn', 'caddy', 'tls', 'route'].map((k) => [k, 'ok'])),
    };
    writeFileSync(
      join(root, 'stage-evidence.json'),
      JSON.stringify({ project: config.project, stage, revision, observedAt, modules: { web: observation } }),
    );
    const checked = await run(root, 'check', { stage, input: 'stage-evidence.json', revision });
    assert.equal(checked.ok, true, JSON.stringify(checked));
    observation.target = target === 'base-target' ? 'dev-target' : 'base-target';
    writeFileSync(
      join(root, 'stage-evidence.json'),
      JSON.stringify({ project: config.project, stage, revision, observedAt, modules: { web: observation } }),
    );
    assert.equal((await run(root, 'check', { stage, input: 'stage-evidence.json', revision })).ok, false);
  }
  assert.ok(
    validate({ ...config, stages: ['dev', 'stg'], stageModules: { prod: config.stageModules.prod } }).length,
  );
  assert.ok(validate({ ...config, stageModules: { dev: { drift: {} } } }).length);
  assert.ok(validate({ ...config, stageModules: { dev: { web: { target: 'partial' } } } }).length);
});

test('runtime evidence and revision-bound evidence require the appropriate scope and binding', async (t) => {
  const { run } = await import('../../src/platform/index.mjs');
  const { example } = await import('../../src/platform/infrastructure/drift.mjs');
  const root = fixture(t);
  successful(
    invoke(root, 'setup', '--profile', 'standard', '--testing', 'off', '--platform', 'drift', '--confirm', 'yes'),
  );
  const config = JSON.parse(readFileSync(configPath(root), 'utf8'));
  const sample = example({
    project: config.project,
    profile: 'standard',
    stage: 'dev',
    stages: config.stages,
    now: Date.now(),
    root,
  });
  config.modules.drift = sample.config;
  writeFileSync(configPath(root), JSON.stringify(config));
  const evidence = {
    project: config.project,
    stage: 'dev',
    observedAt: Date.now(),
    modules: { drift: sample.input },
  };
  const save = () => writeFileSync(join(root, 'drift-evidence.json'), JSON.stringify(evidence));
  save();
  const runtime = await run(root, 'check', { stage: 'dev', input: 'drift-evidence.json' });
  assert.equal(runtime.ok, true, JSON.stringify(runtime));
  assert.equal(runtime.scope, 'runtime');
  evidence.revision = 'a'.repeat(40);
  save();
  assert.equal((await run(root, 'check', { stage: 'dev', input: 'drift-evidence.json' })).ok, false);
  const bound = await run(root, 'check', {
    stage: 'dev',
    input: 'drift-evidence.json',
    revision: evidence.revision,
  });
  assert.equal(bound.ok, true, JSON.stringify(bound));
  assert.equal(bound.scope, 'revision');
  assert.equal(
    (await run(root, 'check', { stage: 'dev', input: 'drift-evidence.json', revision: 'b'.repeat(40) })).ok,
    false,
  );
});

test('all revision-bound modules require an explicit SHA before reading evidence', async (t) => {
  const { revisionModules } = await import('../../src/platform/catalog.mjs');
  const { run } = await import('../../src/platform/index.mjs');
  const required = [...groups.publishing, 'supply-chain', 'contracts', 'migrations', 'debt'];
  assert.deepEqual(new Set(revisionModules), new Set(required));
  assert.equal(revisionModules.length, required.length);
  const root = fixture(t);
  mkdirSync(join(root, '.vibe-coding/delivery'), { recursive: true });
  for (const id of required) {
    writeFileSync(configPath(root), JSON.stringify(makeConfig([id], 'standard', 0)));
    const result = await run(root, 'check', { stage: 'dev', input: 'missing-evidence.json' });
    assert.equal(result.ok, false, id);
    assert.match(result.error || '', /revision/i, `${id} must reject missing revision before reading input`);
  }
});
