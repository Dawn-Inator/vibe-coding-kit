import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run } from '../../src/delivery/index.mjs';
import { selectRunner } from '../../src/github-delivery/cli.mjs';
import { eligibleHosts } from '../../src/pool/index.mjs';

const kit = resolve(fileURLToPath(new URL('../..', import.meta.url)));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-onboarding-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const read = (root, name) => readFileSync(join(root, name), 'utf8');
const json = (root, name) => JSON.parse(read(root, name));
const invoke = (root, ...args) =>
  spawnSync(process.execPath, [join(kit, 'cli.mjs'), 'delivery', ...args, '--project-root', root], {
    encoding: 'utf8',
  });
const rejected = async (root, options) => {
  let result;
  try {
    result = await run(root, 'setup', { ...options, confirm: 'yes' });
  } catch (error) {
    assert.ok(error instanceof Error);
    return;
  }
  assert.equal(result.ok, false, JSON.stringify(result));
};

// A preview must not create even its lock, state, or runtime directory.
test('CLI setup preview is read-only and validates choices', (t) => {
  const root = fixture(t);
  const preview = invoke(root, 'setup', '--profile', 'rapid', '--check');
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).ok, true);
  assert.deepEqual(readdirSync(root), []);
  const invalid = invoke(root, 'setup', '--profile', 'not-a-profile', '--check');
  assert.notEqual(invalid.status, 0);
  assert.deepEqual(readdirSync(root), []);
});

test('CLI setup applies only after explicit noninteractive confirmation', (t) => {
  const root = fixture(t);
  const declined = invoke(root, 'setup', '--profile', 'rapid', '--confirm', 'no');
  assert.equal(declined.status, 0, declined.stderr);
  assert.deepEqual(readdirSync(root), []);
  const accepted = invoke(root, 'setup', '--profile', 'rapid', '--confirm', 'yes');
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(JSON.parse(accepted.stdout).ok, true);
  assert.equal(json(root, '.vibe-coding/delivery/onboarding.json').testing, 'off');
});

test('rapid defaults to no tests, with no workflow or machine configuration', async (t) => {
  const root = fixture(t);
  const result = await run(root, 'setup', { profile: 'rapid', confirm: 'yes' });
  assert.equal(result.ok, true, JSON.stringify(result));
  const selection = json(root, '.vibe-coding/delivery/onboarding.json');
  assert.equal(selection.profile, 'rapid');
  assert.equal(selection.testing, 'off');
  assert.equal(selection.github, false);
  assert.equal(Object.hasOwn(selection, 'provider'), false);
  assert.equal(selection.machines, 0);
  assert.equal(existsSync(join(root, '.vibe-coding/delivery/quality.json')), false);
  assert.equal(existsSync(join(root, '.vibe-coding/delivery/pool.json')), false);
  assert.equal(existsSync(join(root, '.github/workflows')), false);
});

test('rapid local tests are optional and describe dev and main independently', async (t) => {
  const root = fixture(t);
  const result = await run(root, 'setup', {
    profile: 'rapid',
    testing: 'local',
    trigger: 'manual',
    confirm: 'yes',
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const choice = json(root, '.vibe-coding/delivery/onboarding.json');
  assert.equal(choice.testing, 'local');
  assert.equal(Object.hasOwn(choice, 'provider'), false);
  assert.equal(choice.github, false);
  assert.equal(Object.hasOwn(json(root, '.vibe-coding/delivery/machine-plan.json'), 'provider'), false);
  const hosts = json(root, '.vibe-coding/delivery/pool.json').hosts;
  assert.equal(hosts.filter((host) => host.environment === 'local').length, 1);
  assert.equal(hosts.filter((host) => host.environment === 'remote').length, 0);
  const guide = read(root, '.vibe-coding/delivery/ONBOARDING.md');
  assert.match(guide, /dev/);
  assert.match(guide, /main/);
  assert.ok(existsSync(join(root, '.vibe-coding/delivery/quality.json')));
});

test('standard hybrid setup keeps exact requested machines, builds and topology', async (t) => {
  const root = fixture(t);
  const result = await run(root, 'setup', {
    profile: 'standard',
    testing: 'hybrid',
    machines: '3',
    slots: '2',
    pool: 'mixed',
    source: 'existing',
    builds: 'android,ios,web',
    buildPool: 'dedicated',
    github: 'no',
    autoStop: 'no',
    topology: 'yes',
    trigger: 'manual',
    testMode: 'standard',
    modules: 'orders,inventory,client',
    confirm: 'yes',
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const selection = json(root, '.vibe-coding/delivery/onboarding.json');
  assert.equal(selection.machines, 3);
  assert.equal(selection.testing, 'hybrid');
  assert.equal(selection.provider, 'aliyun');
  assert.equal(selection.github, false);
  assert.deepEqual(selection.modules, ['orders', 'inventory', 'client']);
  const quality = json(root, '.vibe-coding/delivery/quality.json');
  assert.equal(quality.project, 'project');
  assert.deepEqual(
    quality.modules.map((module) => module.id),
    selection.modules,
  );
  const pool = json(root, '.vibe-coding/delivery/pool.json');
  assert.equal(pool.hosts.filter((host) => host.environment === 'local').length, 1);
  assert.equal(pool.hosts.filter((host) => host.environment === 'remote').length, 3);
  assert.ok(pool.hosts.every((host) => host.slots === 2));
  const assignments = json(root, '.vibe-coding/delivery/build/assignments.json');
  assert.deepEqual(assignments.assignments.map((x) => x.platform).sort(), ['android', 'ios', 'web']);
  assert.equal(assignments.hosts.length, 3);
  const topology = json(root, '.vibe-coding/delivery/network/topology.json');
  assert.equal(
    topology.nodes.filter((node) => node.role === 'runner' && node.id.startsWith('configured-runner-')).length,
    4,
  );
  assert.equal(
    topology.nodes.filter((node) => node.role === 'builder' && node.id.startsWith('configured-builder-')).length,
    3,
  );
  assert.ok(topology.nodes.some((node) => node.role === 'builder' && node.platforms?.includes('web')));
});

for (const testing of ['remote', 'hybrid']) {
  test(`${testing} defaults to a planned Alibaba ECS self-hosted runner`, async (t) => {
    const root = fixture(t);
    const result = invoke(root, 'setup', '--profile', 'rapid', '--testing', testing, '--confirm', 'yes');
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(JSON.parse(result.stdout).ok, true);
    const selection = json(root, '.vibe-coding/delivery/onboarding.json');
    assert.equal(selection.testing, testing);
    assert.equal(selection.provider, 'aliyun');
    assert.equal(selection.github, true);
    assert.equal(selection.machines, 1);
    const plan = json(root, '.vibe-coding/delivery/machine-plan.json');
    assert.equal(plan.provider, 'aliyun');
    assert.equal(plan.github, true);
    assert.equal(plan.hosts.filter((host) => host.environment === 'remote').length, 1);
    assert.equal(plan.hosts.filter((host) => host.environment === 'local').length, testing === 'hybrid' ? 1 : 0);
    assert.deepEqual(plan.githubRunners, {
      'planned-remote-1': {
        host: 'planned-remote-1',
        class: 'module',
        labels: ['self-hosted', 'planned-remote-1'],
      },
    });
    assert.deepEqual(
      selectRunner({
        GITHUB_REPOSITORY: 'example/project',
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: 'b'.repeat(40),
        INPUT_REVISION: 'a'.repeat(40),
        INPUT_RUNNER: 'planned-remote-1',
        INPUT_CLASS: 'module',
        KIT_TRUSTED_REPOSITORIES: JSON.stringify(['example/project']),
        KIT_TRUSTED_RUNNERS: JSON.stringify(plan.githubRunners),
      }),
      ['self-hosted', 'planned-remote-1'],
    );
    const remote = plan.hosts.find((host) => host.environment === 'remote');
    const pool = json(root, '.vibe-coding/delivery/pool.json');
    assert.equal(Object.hasOwn(remote, 'health'), false);
    assert.equal(Object.hasOwn(pool.hosts.find((host) => host.id === remote.id), 'health'), false);
    const previousStateDirectory = process.env.KIT_POOL_STATE_DIRECTORY;
    try {
      delete process.env.KIT_POOL_STATE_DIRECTORY;
      const eligible = eligibleHosts(root, {project:'project', module:'app', requires:['node']});
      assert.equal(eligible.some(host => host.id === remote.id), false);
    } finally {
      if (previousStateDirectory === undefined) delete process.env.KIT_POOL_STATE_DIRECTORY;
      else process.env.KIT_POOL_STATE_DIRECTORY = previousStateDirectory;
    }
    const workflow = read(root, '.github/workflows/kit-module.yml');
    assert.match(workflow, /self-hosted/);
    assert.match(workflow, /workflow_dispatch/);
    assert.doesNotMatch(workflow, /runs-on:\s*(?:ubuntu|windows|macos)-latest/);
  });
}

test('custom remote provider and disabled GitHub workflow are respected', async (t) => {
  const root = fixture(t);
  const result = invoke(
    root,
    'setup',
    '--profile',
    'rapid',
    '--testing',
    'remote',
    '--provider',
    'custom',
    '--github',
    'no',
    '--machines',
    '2',
    '--confirm',
    'yes',
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(JSON.parse(result.stdout).ok, true);
  const selection = json(root, '.vibe-coding/delivery/onboarding.json');
  assert.equal(selection.provider, 'custom');
  assert.equal(selection.github, false);
  assert.equal(selection.machines, 2);
  const plan = json(root, '.vibe-coding/delivery/machine-plan.json');
  assert.equal(plan.provider, 'custom');
  assert.equal(plan.github, false);
  assert.deepEqual(plan.githubRunners, {});
  assert.equal(plan.hosts.filter((host) => host.environment === 'remote').length, 2);
  assert.equal(existsSync(join(root, '.github/workflows/kit-module.yml')), false);
});

test('turning tests on from off chooses remote defaults and honors a requested machine count', async (t) => {
  for (const [testing, requested, expected] of [
    ['remote', undefined, 1],
    ['hybrid', '3', 3],
  ]) {
    const root = fixture(t);
    assert.equal((await run(root, 'setup', { profile: 'rapid', testing: 'off', confirm: 'yes' })).ok, true);
    const result = await run(root, 'setup', {
      testing,
      ...(requested ? { machines: requested } : {}),
      confirm: 'yes',
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    const selection = json(root, '.vibe-coding/delivery/onboarding.json');
    assert.equal(selection.testing, testing);
    assert.equal(selection.github, true);
    assert.equal(selection.provider, 'aliyun');
    assert.equal(selection.machines, expected);
    const plan = json(root, '.vibe-coding/delivery/machine-plan.json');
    assert.equal(plan.hosts.filter((host) => host.environment === 'remote').length, expected);
    assert.equal(Object.keys(plan.githubRunners).length, expected);
    assert.equal(existsSync(join(root, '.github/workflows/kit-module.yml')), true);
  }
});

test('invalid setup combinations reject without leaving files', async (t) => {
  for (const options of [
    { profile: 'bad' },
    { profile: 'standard', testing: 'remote', machines: '0' },
    { profile: 'standard', testing: 'local', machines: '2' },
    { profile: 'standard', testing: 'hybrid', machines: '65' },
    { profile: 'standard', testing: 'local', slots: '33' },
    { profile: 'standard', testing: 'remote', machines: '2', pool: 'dedicated', modules: 'one,two,three' },
    { profile: 'standard', testing: 'remote', machines: '1', pool: 'mixed' },
    { profile: 'standard', testing: 'local', modules: 'same,same' },
    { profile: 'standard', testing: 'local', builds: 'android,unknown' },
    { profile: 'rapid', testing: 'off', builds: 'web', buildPool: 'shared' },
  ]) {
    const root = fixture(t);
    await rejected(root, options);
    assert.deepEqual(readdirSync(root), [], JSON.stringify(options));
  }
});

test('upgrade retains setup choices and preserves customized files', async (t) => {
  const root = fixture(t);
  const initial = await run(root, 'setup', {
    profile: 'standard',
    testing: 'remote',
    machines: '2',
    slots: '2',
    pool: 'shared',
    source: 'new',
    builds: 'web',
    buildPool: 'dedicated',
    topology: 'yes',
    github: 'no',
    autoStop: 'no',
    trigger: 'manual',
    testMode: 'light',
    confirm: 'yes',
  });
  assert.equal(initial.ok, true, JSON.stringify(initial));
  const onboarding = read(root, '.vibe-coding/delivery/onboarding.json');
  const poolPath = '.vibe-coding/delivery/pool.json';
  const edited = json(root, poolPath);
  edited.hosts[0].slots = 7;
  writeFileSync(join(root, poolPath), JSON.stringify(edited, null, 2) + '\n');
  const customized = read(root, poolPath);
  const preview = await run(root, 'upgrade', { check: true });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(read(root, poolPath), customized);
  const updated = await run(root, 'upgrade', {});
  assert.equal(updated.ok, true, JSON.stringify(updated));
  assert.equal(read(root, '.vibe-coding/delivery/onboarding.json'), onboarding);
  assert.equal(read(root, poolPath), customized);
});

test('setup refuses an existing conflicting project configuration', async (t) => {
  const root = fixture(t);
  mkdirSync(join(root, '.vibe-coding/delivery'), { recursive: true });
  const path = '.vibe-coding/delivery/quality.json';
  writeFileSync(join(root, path), 'owner configuration\n');
  await rejected(root, { profile: 'rapid', testing: 'local' });
  assert.equal(read(root, path), 'owner configuration\n');
  assert.equal(existsSync(join(root, '.vibe-coding/delivery/onboarding.json')), false);
});

// Reconfiguration must preserve user work while replacing the rapid branch policy.
test('rapid to standard setup previews without writes and preserves existing tests', async (t) => {
  function tree(root, rel = '') {
    return Object.fromEntries(
      readdirSync(join(root, rel), { withFileTypes: true })
        .flatMap((entry) => {
          const name = rel ? `${rel}/${entry.name}` : entry.name;
          return entry.isDirectory()
            ? Object.entries(tree(root, name))
            : [[name, readFileSync(join(root, name)).toString('base64')]];
        })
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  }
  for (const existingTests of [false, true]) {
    const root = fixture(t);
    const rapid = await run(root, 'setup', {
      profile: 'rapid',
      testing: existingTests ? 'local' : 'off',
      ...(existingTests ? { modules: 'orders,client' } : {}),
      confirm: 'yes',
    });
    assert.equal(rapid.ok, true, JSON.stringify(rapid));
    const testPath = 'engineering/testing/modules/orders/unit/check.mjs';
    const realTest = '// Project-owned regression test\nconsole.log("real test");\n';
    if (existingTests) writeFileSync(join(root, testPath), realTest);
    const before = tree(root);
    const args = ['setup', '--profile', 'standard', '--testing', 'local', '--topology', 'yes'];
    const preview = invoke(root, ...args, '--check');
    assert.equal(preview.status, 0, preview.stderr || preview.stdout);
    assert.equal(JSON.parse(preview.stdout).ok, true);
    assert.deepEqual(tree(root), before);
    const applied = invoke(root, ...args, '--confirm', 'yes');
    assert.equal(applied.status, 0, applied.stderr || applied.stdout);
    assert.equal(JSON.parse(applied.stdout).ok, true);
    const selection = json(root, '.vibe-coding/delivery/onboarding.json');
    assert.equal(selection.profile, 'standard');
    assert.equal(selection.testing, 'local');
    assert.equal(selection.topology, true);
    assert.ok(existsSync(join(root, '.vibe-coding/delivery/network/topology.json')));
    if (existingTests) {
      assert.equal(read(root, testPath), realTest);
      assert.deepEqual(
        json(root, '.vibe-coding/delivery/quality.json').modules.map((module) => module.id),
        ['orders', 'client'],
      );
    }
    const branchPolicy = json(root, '.vibe-coding/delivery/branch-policy.json');
    for (const [pattern, environment, gate] of [
      ['develop', 'dev', 'develop'],
      ['staging', 'stg', 'staging'],
      ['main', 'prod', 'production'],
    ])
      assert.ok(
        branchPolicy.branches.some(
          (branch) => branch.pattern === pattern && branch.environment === environment && branch.gate === gate,
        ),
      );
    const policy = await run(root, 'policy', { positional: ['policy', 'check'] });
    assert.equal(policy.ok, true, JSON.stringify(policy));
  }
});
