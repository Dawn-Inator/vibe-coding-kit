import test from 'node:test';
import assert from 'node:assert/strict';
import {
  selectRunner,
  selectAssignedHost,
  githubApi,
  verifyRevision,
  assertNode26,
} from '../../src/github-delivery/cli.mjs';

const revision = 'a'.repeat(40);
const anchor = 'b'.repeat(40);
const environment = () => ({
  GITHUB_REPOSITORY: 'example/project',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: anchor,
  INPUT_REVISION: revision,
  INPUT_RUNNER: 'linux',
  INPUT_CLASS: 'module',
  GITHUB_TOKEN: 'fake',
  KIT_TRUSTED_REPOSITORIES: JSON.stringify(['example/project']),
  KIT_TRUSTED_RUNNERS: JSON.stringify({
    linux: { class: 'module', labels: ['self-hosted', 'linux', 'kit-linux'] },
    macos: { class: 'build', labels: ['self-hosted', 'macOS', 'kit-macos'] },
  }),
});

test('selection uses only the trusted repository and exact named runner label set', () => {
  const env = environment();
  assert.deepEqual(selectRunner(env), ['self-hosted', 'linux', 'kit-linux']);
  assert.deepEqual(selectRunner({ ...env, INPUT_RUNNER: 'macos', INPUT_CLASS: 'build' }), [
    'self-hosted',
    'macOS',
    'kit-macos',
  ]);
  for (const overrides of [
    { GITHUB_REPOSITORY: 'attacker/project' },
    { INPUT_RUNNER: 'missing' },
    { INPUT_RUNNER: '__proto__' },
    { INPUT_RUNNER: 'macos' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REF: 'refs/heads/feature' },
    { INPUT_REVISION: 'main' },
    { KIT_TRUSTED_RUNNERS: JSON.stringify({ linux: { class: 'module', labels: ['ubuntu-latest'] } }) },
    {
      KIT_TRUSTED_RUNNERS: JSON.stringify({
        linux: { class: 'module', labels: ['self-hosted', 'linux\ninjected'] },
      }),
    },
    { KIT_TRUSTED_REPOSITORIES: 'not-json' },
  ])
    assert.throws(() => selectRunner({ ...env, ...overrides }));
});

test('compare verifies full SHA against the workflow commit and rejects divergence', async () => {
  const env = environment();
  const calls = [];
  await verifyRevision(env, async (...args) => {
    calls.push(args);
    return { status: 'ahead', base_commit: { sha: revision } };
  });
  assert.deepEqual(calls, [['GET', `compare/${revision}...${anchor}`]]);
  for (const data of [
    { status: 'behind', base_commit: { sha: revision } },
    { status: 'diverged', base_commit: { sha: revision } },
    { status: 'ahead', base_commit: { sha: anchor } },
  ])
    await assert.rejects(verifyRevision(env, async () => data));
});

test('fake API receives expected check payload and errors remain visible', async () => {
  const env = { ...environment(), GITHUB_API_URL: 'http://127.0.0.1:4321' };
  const requests = [];
  const api = githubApi(env, async (url, options) => {
    requests.push({ url, ...options });
    return { ok: true, status: 201, json: async () => ({ id: 42 }) };
  });
  const body = { name: 'module/orders', head_sha: revision, status: 'in_progress' };
  assert.deepEqual(await api('POST', 'check-runs', body), { id: 42 });
  assert.equal(requests[0].url, 'http://127.0.0.1:4321/repos/example/project/check-runs');
  assert.deepEqual(JSON.parse(requests[0].body), body);
  const failing = githubApi(env, async () => ({ ok: false, status: 503 }));
  await assert.rejects(failing('PATCH', 'check-runs/42', {}), /503/);
  assert.throws(() => githubApi({ ...env, GITHUB_API_URL: 'http://example.org' }));
});

test('host must match the selected trusted runner and satisfy every task', () => {
  const env = environment();
  const plan = {
    project: 'demo',
    modules: [
      {
        tasks: [
          { id: 'unit', requires: ['node'], resources: { cpu: 1 } },
          { id: 'db', requires: ['node', 'postgres'], resources: { db: 1 } },
        ],
      },
    ],
  };
  const calls = [];
  const pool = {
    eligibleHosts: (_root, request) => {
      calls.push(request);
      return [{ id: 'linux', capabilities: ['node', 'postgres'] }];
    },
  };
  assert.equal(selectAssignedHost(env, pool, '/source', plan, 'orders', true).id, 'linux');
  assert.deepEqual(
    calls.map((x) => x.requires),
    [['node'], ['node', 'postgres']],
  );
  const insufficient = {
    eligibleHosts: (_root, request) => (request.requires.includes('postgres') ? [] : [{ id: 'linux' }]),
  };
  assert.throws(() => selectAssignedHost(env, insufficient, '/source', plan, 'orders', true), /not eligible/);
  const fallback = { eligibleHosts: () => [{ id: 'local' }] };
  assert.equal(selectAssignedHost(env, fallback, '/source', plan, 'orders', false).id, 'local');
});

test('host-local lease excludes another process and permits a later owner', async () => {
  const { mkdtempSync, realpathSync, rmdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawn, spawnSync } = await import('node:child_process');
  const leaseUrl = new URL('../../src/github-delivery/host-lease.mjs', import.meta.url).href;
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'kit-host-test-'));
  const holderCode = `import {acquireHostLease} from ${JSON.stringify(leaseUrl)};
    const release = acquireHostLease(process.argv[1]);
    process.stdout.write('READY\\n');
    process.stdin.once('data', () => { release(); process.exit(0); });`;
  const contenderCode = `import {acquireHostLease} from ${JSON.stringify(leaseUrl)};
    try { const release = acquireHostLease(process.argv[1]); release(); }
    catch (error) { process.stderr.write(error.message); process.exit(23); }`;
  const holder = spawn(process.execPath, ['--input-type=module', '-e', holderCode, directory], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    await new Promise((resolve, reject) => {
      let text = '';
      holder.stdout.on('data', (chunk) => {
        text += chunk;
        if (text.includes('READY\n')) resolve();
      });
      holder.once('error', reject);
      holder.once('exit', (code) => reject(new Error(`holder exited before readiness: ${code}`)));
    });
    const blocked = spawnSync(process.execPath, ['--input-type=module', '-e', contenderCode, directory], {
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(blocked.status, 23);
    assert.match(blocked.stderr, /busy or a prior host lease/);
    const finished = new Promise((resolve) => holder.once('exit', resolve));
    holder.stdin.write('release\n');
    assert.equal(await finished, 0);
    const next = spawnSync(process.execPath, ['--input-type=module', '-e', contenderCode, directory], {
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(next.status, 0, next.stderr);
  } finally {
    if (holder.exitCode === null) holder.kill();
    rmdirSync(directory);
  }
});

test('host-local lease rejects unsafe paths and fails closed after abrupt exit', async () => {
  const { mkdtempSync, realpathSync, chmodSync, mkdirSync, unlinkSync, rmdirSync, symlinkSync } =
    await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const { acquireHostLease } = await import('../../src/github-delivery/host-lease.mjs');
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'kit-host-safety-'));
  const actual = join(root, 'actual');
  const alias = join(root, 'alias');
  mkdirSync(actual, { mode: 0o700 });
  try {
    assert.throws(() => acquireHostLease('relative/path'), /absolute/);
    assert.throws(() => acquireHostLease(join(root, 'missing')), /must already exist/);
    symlinkSync(actual, alias);
    assert.throws(() => acquireHostLease(alias), /real directories/);
    chmodSync(actual, 0o777);
    assert.throws(() => acquireHostLease(actual), /not group\/world writable/);
    chmodSync(actual, 0o700);
    const leaseUrl = new URL('../../src/github-delivery/host-lease.mjs', import.meta.url).href;
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import {acquireHostLease} from ${JSON.stringify(leaseUrl)}; acquireHostLease(process.argv[1]);`,
        actual,
      ],
      { timeout: 5000 },
    );
    assert.equal(child.status, 0);
    assert.throws(() => acquireHostLease(actual), /administrator recovery/);
    unlinkSync(join(actual, 'kit-delivery-host.lock', 'owner.json'));
    rmdirSync(join(actual, 'kit-delivery-host.lock'));
  } finally {
    unlinkSync(alias);
    rmdirSync(actual);
    rmdirSync(root);
  }
});

test('manual delivery requires Node 26 and cannot fall back to a hosted runner', () => {
  for (const version of ['26.0.0', '26.12.3']) assert.doesNotThrow(() => assertNode26(version));
  for (const version of ['20.0.0', '22.0.0', '25.0.0', '27.0.0', '26', '26.0.0-injected'])
    assert.throws(() => assertNode26(version));
  const invalid = environment();
  invalid.KIT_TRUSTED_RUNNERS = JSON.stringify({
    linux: { class: 'module', labels: ['ubuntu-latest', 'kit-linux'] },
  });
  assert.throws(() => selectRunner(invalid));
});

test('workflow templates use trusted manual refs and self-hosted runners only', async () => {
  const { readFileSync } = await import('node:fs');
  const policy = readFileSync(
    new URL('../../templates/delivery/policy/workflow.example.yml', import.meta.url),
    'utf8',
  );
  assert.match(policy, /workflow_dispatch:/);
  assert.doesNotMatch(policy, /pull_request:|ubuntu-latest|\n  push:/);
  assert.match(policy, /runs-on: \[self-hosted, linux, kit-policy\]/);
  assert.match(policy, /github\.ref == 'refs\/heads\/main'/);
  assert.match(policy, /git rev-parse HEAD/);
  assert.match(policy, /delivery policy run --event manual --execute yes/);
  for (const name of ['kit-module.yml', 'kit-build.yml']) {
    const workflow = readFileSync(new URL(`../../templates/delivery/github/${name}`, import.meta.url), 'utf8');
    assert.doesNotMatch(workflow, /ubuntu-latest|pull_request:|\n  push:/);
    assert.match(workflow, /runs-on: \[self-hosted, kit-control\]/);
    assert.match(workflow, /runs-on: \$\{\{ fromJSON\(needs\.select\.outputs\.labels\) \}\}/);
    assert.equal((workflow.match(/name: Require Node 26/g) || []).length, 2);
  }
  assert.match(policy, /name: Require Node 26/);
});

test('build summary safely distinguishes synthetic, actual and older unknown results', async () => {
  const { buildSummary } = await import('../../src/github-delivery/cli.mjs');
  const artifact = { id: 'artifact-abc', sha256: 'a'.repeat(64), synthetic: true, secret: 'never-print-this' };
  const synthetic = buildSummary('build', { ok: true, artifact });
  assert.match(synthetic, /Build type: synthetic/);
  assert.match(synthetic, /artifact-abc/);
  assert.match(synthetic, new RegExp('a'.repeat(64)));
  assert.doesNotMatch(synthetic, /never-print-this/);
  assert.match(buildSummary('build', { ok: true, artifact: { ...artifact, synthetic: false } }), /Build type: actual/);
  assert.match(buildSummary('build', { ok: true, artifact: { id: 'legacy', sha256: 'oops' } }), /Build type: unknown/);
  assert.match(buildSummary('build', { ok: true, artifact: 'legacy' }), /Artifact ID: unavailable/);
  assert.match(buildSummary('plan', { ok: true, artifact }), /unknown \(plan only\)/);
  assert.match(buildSummary('build', { ok: false, artifact }), /Build type: unknown/);
});

test('host budget queue reports wait, times out, and cancels without running the callback', async () => {
  const { mkdtempSync, rmSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { withHostBudget } = await import('../../src/github-delivery/slots.mjs');
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'kit-budget-'));
  let release, ready;
  const held = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { ready = resolve; });
  const holder = withHostBudget({ directory: dir }, async () => { ready(); await held; });
  try {
    await started;
    let invoked = false;
    await assert.rejects(withHostBudget({ directory: dir, waitMs: 0 }, () => { invoked = true; }), { code: 'HOST_QUEUE_TIMEOUT' });
    assert.equal(invoked, false);
    const controller = new AbortController(); let notices = 0;
    await assert.rejects(withHostBudget({ directory: dir, waitMs: 1000, signal: controller.signal, onWait: () => { notices++; controller.abort(); } }, () => { invoked = true; }), { code: 'HOST_QUEUE_CANCELLED' });
    assert.equal(notices, 1); assert.equal(invoked, false);
    release(); await holder;
    assert.equal(await withHostBudget({ directory: dir, waitMs: 0 }, () => 'acquired'), 'acquired');
  } finally { release(); await holder; rmSync(dir, { recursive: true, force: true }); }
});

test('host budget validates queue environment and retains explicit zero override', async () => {
  const { mkdtempSync, rmSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { withHostBudget } = await import('../../src/github-delivery/slots.mjs');
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'kit-budget-env-'));
  const previous = process.env.KIT_HOST_QUEUE_TIMEOUT_MS;
  try {
    process.env.KIT_HOST_QUEUE_TIMEOUT_MS = '0';
    await assert.rejects(withHostBudget({ directory: dir }, () => {}), /invalid KIT_HOST_QUEUE_TIMEOUT_MS/);
    assert.equal(await withHostBudget({ directory: dir, waitMs: 0 }, () => 7), 7);
  } finally {
    if (previous === undefined) delete process.env.KIT_HOST_QUEUE_TIMEOUT_MS; else process.env.KIT_HOST_QUEUE_TIMEOUT_MS = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
