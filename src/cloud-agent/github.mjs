import { validateRequest } from './contract.mjs';
let active = 0;
const MAX_ACTIVE = 4;
const TIMEOUT_MS = 15000;
export async function github(request, config) {
  validateRequest(request);
  if (!['module-test', 'app-build'].includes(request.operation))
    throw new Error('Unsupported GitHub operation');
  if (
    !config ||
    Object.getPrototypeOf(config) !== Object.prototype ||
    Object.keys(config).length !== 1 ||
    typeof config.repository !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(config.repository)
  )
    throw new Error('Invalid GitHub repository');
  const token = process.env.KIT_CLOUD_AGENT_GITHUB_TOKEN;
  if (!token || /[\r\n]/.test(token)) throw new Error('GitHub credential unavailable');
  if (active >= MAX_ACTIVE) throw new Error('GitHub dispatch capacity exceeded');
  const workflow = request.operation === 'module-test' ? 'kit-module.yml' : 'kit-build.yml';
  const inputs =
    request.operation === 'module-test'
      ? { revision: request.revision, module: request.module, runner: request.runner }
      : {
          revision: request.revision,
          runner: request.runner,
          recipe: request.recipe,
          action: 'build',
          authorize: 'build',
        };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  active++;
  try {
    const response = await fetch(
      `https://api.github.com/repos/${config.repository}/actions/workflows/${workflow}/dispatches`,
      {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'x-github-api-version': '2026-03-10',
        },
        body: JSON.stringify({ ref: 'main', inputs }),
      },
    );
    if (response.status === 204) return { state: 'submitted' };
    if (response.status !== 200) throw new Error('GitHub dispatch rejected');
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Invalid GitHub response');
    let size = 0;
    const chunks = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 16384) throw new Error('Response too large');
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!Number.isSafeInteger(body.workflow_run_id) || body.workflow_run_id < 1)
      throw new Error('Invalid GitHub response');
    return { state: 'submitted', providerId: String(body.workflow_run_id) };
  } catch {
    throw new Error('GitHub dispatch failed or outcome unknown');
  } finally {
    clearTimeout(timeout);
    active--;
  }
}

export async function refreshGithub(receipt, config) {
  if (
    !receipt ||
    !['module-test', 'app-build'].includes(receipt.operation) ||
    !['submitted', 'running'].includes(receipt.state) ||
    typeof receipt.providerId !== 'string' ||
    !/^[1-9][0-9]{0,15}$/.test(receipt.providerId) ||
    !Number.isSafeInteger(Number(receipt.providerId))
  )
    throw new Error('Invalid GitHub receipt');
  if (
    !config ||
    Object.getPrototypeOf(config) !== Object.prototype ||
    Object.keys(config).length !== 1 ||
    typeof config.repository !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(config.repository)
  )
    throw new Error('Invalid GitHub repository');
  const token = process.env.KIT_CLOUD_AGENT_GITHUB_TOKEN;
  if (!token || /[\r\n]/.test(token)) throw new Error('GitHub credential unavailable');
  if (active >= MAX_ACTIVE) throw new Error('GitHub query capacity exceeded');
  const controller = new AbortController(),
    timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  active++;
  try {
    const response = await fetch(
      `https://api.github.com/repos/${config.repository}/actions/runs/${receipt.providerId}`,
      {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2026-03-10',
        },
      },
    );
    if (response.status !== 200 || !response.body) throw new Error('query failed');
    const reader = response.body.getReader(),
      chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 65536) throw new Error('response too large');
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const run = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const workflow = receipt.operation === 'module-test' ? 'kit-module.yml' : 'kit-build.yml';
    if (
      !Number.isSafeInteger(run.id) ||
      String(run.id) !== receipt.providerId ||
      run.path !== `.github/workflows/${workflow}` ||
      run.head_branch !== 'main' ||
      run.event !== 'workflow_dispatch' ||
      run.repository?.full_name !== config.repository
    )
      throw new Error('run binding mismatch');
    if (typeof run.status !== 'string' || !run.status) throw new Error('status missing');
    if (['queued', 'in_progress', 'waiting', 'requested', 'pending'].includes(run.status))
      return { state: 'running' };
    if (
      run.status !== 'completed' ||
      ![
        'success',
        'failure',
        'cancelled',
        'timed_out',
        'action_required',
        'neutral',
        'skipped',
        'stale',
        'startup_failure',
      ].includes(run.conclusion)
    )
      throw new Error('status or conclusion unknown');
    return { state: run.conclusion === 'success' ? 'succeeded' : 'failed' };
  } catch {
    throw new Error('GitHub query failed or outcome unknown');
  } finally {
    clearTimeout(timeout);
    active--;
  }
}
