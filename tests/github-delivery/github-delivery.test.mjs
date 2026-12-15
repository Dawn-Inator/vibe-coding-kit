import test from 'node:test';
import assert from 'node:assert/strict';
import { selectRunner, selectAssignedHost, githubApi, verifyRevision } from '../../src/github-delivery/cli.mjs';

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
