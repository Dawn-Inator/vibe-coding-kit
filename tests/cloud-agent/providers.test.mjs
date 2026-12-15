import test from 'node:test';
import assert from 'node:assert/strict';
import { github } from '../../src/cloud-agent/github.mjs';
const request = {
  version: 1,
  project: 'project',
  operation: 'module-test',
  requestId: '12345678-1234-4123-8123-123456789abc',
  revision: 'a'.repeat(40),
  module: 'api',
  runner: 'linux',
};
test('dispatch uses fixed endpoint and workflow fields', async () => {
  const before = globalThis.fetch,
    token = process.env.KIT_CLOUD_AGENT_GITHUB_TOKEN;
  process.env.KIT_CLOUD_AGENT_GITHUB_TOKEN = 'test-token';
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(
        url,
        'https://api.github.com/repos/example/repo/actions/workflows/kit-module.yml/dispatches',
      );
      assert.equal(options.redirect, 'error');
      assert.deepEqual(JSON.parse(options.body), {
        ref: 'main',
        inputs: { revision: request.revision, module: 'api', runner: 'linux' },
      });
      return new Response(JSON.stringify({ workflow_run_id: 1 }), { status: 200 });
    };
    assert.deepEqual(await github(request, { repository: 'example/repo' }), {
      state: 'submitted',
      providerId: '1',
    });
    globalThis.fetch = async (_, options) => {
      assert.deepEqual(JSON.parse(options.body).inputs, {
        revision: request.revision,
        runner: 'linux',
        recipe: 'ios',
        action: 'build',
        authorize: 'build',
      });
      return new Response(null, { status: 204 });
    };
    const { module, ...base } = request;
    assert.deepEqual(
      await github({ ...base, operation: 'app-build', recipe: 'ios' }, { repository: 'example/repo' }),
      { state: 'submitted' },
    );
    await assert.rejects(github(request, { repository: 'example/repo', url: 'https://bad.invalid' }));
  } finally {
    globalThis.fetch = before;
    if (token === undefined) delete process.env.KIT_CLOUD_AGENT_GITHUB_TOKEN;
    else process.env.KIT_CLOUD_AGENT_GITHUB_TOKEN = token;
  }
});
test('refresh binds workflow, branch, repository, ID and conclusion', async () => {
  const { refreshGithub } = await import('../../src/cloud-agent/github.mjs');
  const previous = globalThis.fetch,
    token = process.env.KIT_CLOUD_AGENT_GITHUB_TOKEN;
  process.env.KIT_CLOUD_AGENT_GITHUB_TOKEN = 'test-token';
  const receipt = { operation: 'module-test', state: 'submitted', providerId: '1' };
  const run = {
    id: 1,
    path: '.github/workflows/kit-module.yml',
    head_branch: 'main',
    event: 'workflow_dispatch',
    repository: { full_name: 'example/repo' },
    status: 'completed',
    conclusion: 'success',
  };
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'https://api.github.com/repos/example/repo/actions/runs/1');
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      return new Response(JSON.stringify(run), { status: 200 });
    };
    assert.deepEqual(await refreshGithub(receipt, { repository: 'example/repo' }), { state: 'succeeded' });
    run.conclusion = 'cancelled';
    assert.deepEqual(await refreshGithub(receipt, { repository: 'example/repo' }), { state: 'failed' });
    run.status = 'in_progress';
    assert.deepEqual(await refreshGithub(receipt, { repository: 'example/repo' }), { state: 'running' });
    run.head_branch = 'other';
    await assert.rejects(refreshGithub(receipt, { repository: 'example/repo' }));
    await assert.rejects(refreshGithub({ ...receipt, providerId: '' }, { repository: 'example/repo' }));
  } finally {
    globalThis.fetch = previous;
    if (token === undefined) delete process.env.KIT_CLOUD_AGENT_GITHUB_TOKEN;
    else process.env.KIT_CLOUD_AGENT_GITHUB_TOKEN = token;
  }
});
