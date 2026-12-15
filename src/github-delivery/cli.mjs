#!/usr/bin/env node
// Manual-dispatch adapter. GitHub is a notification channel, never receipt authority.
import { appendFile, access, realpath } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { resolve, relative, isAbsolute, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { withHostBudget } from './slots.mjs';

const idPattern = /^[a-z][a-z0-9-]{0,62}$/;
const shaPattern = /^[0-9a-f]{40}$/;
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function parseJson(value, name) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${name} must be valid JSON`);
  }
}
function id(value, name) {
  assert(typeof value === 'string' && idPattern.test(value), `invalid ${name}`);
  return value;
}
function sha(value, name) {
  assert(typeof value === 'string' && shaPattern.test(value), `${name} must be a full lowercase commit SHA`);
  return value;
}
function outputValue(value) {
  assert(!/[\r\n]/.test(String(value)), 'invalid output');
  return String(value);
}
async function writeOutputs(file, values) {
  assert(file, 'GITHUB_OUTPUT is required');
  await appendFile(
    file,
    Object.entries(values)
      .map(([k, v]) => `${k}=${outputValue(v)}\n`)
      .join(''),
  );
}
export function selectRunner(env) {
  const repo = env.GITHUB_REPOSITORY;
  assert(typeof repo === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo), 'invalid repository');
  const repos = parseJson(env.KIT_TRUSTED_REPOSITORIES, 'KIT_TRUSTED_REPOSITORIES');
  assert(
    Array.isArray(repos) && repos.length > 0 && repos.every((x) => typeof x === 'string') && repos.includes(repo),
    'repository is not explicitly trusted',
  );
  assert(env.GITHUB_EVENT_NAME === 'workflow_dispatch', 'only manual dispatch is permitted');
  assert(env.GITHUB_REF === 'refs/heads/main', 'workflow must run from main');
  const key = id(env.INPUT_RUNNER, 'runner key');
  const allowlist = parseJson(env.KIT_TRUSTED_RUNNERS, 'KIT_TRUSTED_RUNNERS');
  assert(
    allowlist && !Array.isArray(allowlist) && typeof allowlist === 'object' && Object.hasOwn(allowlist, key),
    'runner is not explicitly allowed',
  );
  const entry = allowlist[key];
  assert(
    entry && typeof entry === 'object' && !Array.isArray(entry),
    'runner entry must declare its trust class and labels',
  );
  assert(
    ['module', 'build'].includes(env.INPUT_CLASS) && entry.class === env.INPUT_CLASS,
    'runner trust class does not match the workflow',
  );
  id(entry.host || key, 'runner host ID');
  const labels = entry.labels;
  assert(
    Array.isArray(labels) &&
      labels.length >= 2 &&
      labels.length <= 8 &&
      labels[0] === 'self-hosted' &&
      labels.every((x) => typeof x === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(x)) &&
      new Set(labels).size === labels.length,
    'runner labels must be a unique, explicit self-hosted label list',
  );
  sha(env.INPUT_REVISION, 'revision');
  sha(env.GITHUB_SHA, 'workflow SHA');
  return labels;
}
export function githubApi(env, fetchImpl = globalThis.fetch) {
  assert(env.GITHUB_TOKEN, 'GITHUB_TOKEN is required');
  const base = env.GITHUB_API_URL || 'https://api.github.com';
  const parsed = new URL(base);
  assert(
    parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)),
    'invalid API URL',
  );
  const repo = env.GITHUB_REPOSITORY;
  assert(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || ''), 'invalid repository');
  return async (method, path, body) => {
    let response;
    try {
      response = await fetchImpl(`${base.replace(/\/$/, '')}/repos/${repo}/${path}`, {
        method,
        signal: AbortSignal.timeout(3000),
        headers: {
          authorization: `Bearer ${env.GITHUB_TOKEN}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'x-github-api-version': '2022-11-28',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new Error('GitHub request failed or timed out');
    }
    if (!response.ok) throw new Error(`GitHub API ${method} ${path} returned ${response.status}`);
    return response.status === 204 ? {} : response.json();
  };
}
export async function verifyRevision(env, api) {
  const revision = sha(env.INPUT_REVISION, 'revision');
  const anchor = sha(env.GITHUB_SHA, 'workflow SHA');
  const comparison = await api('GET', `compare/${revision}...${anchor}`);
  assert(
    ['ahead', 'identical'].includes(comparison.status),
    'revision is not an ancestor of the trusted workflow commit',
  );
  assert(
    comparison.base_commit?.sha === revision,
    'GitHub comparison did not establish the requested revision as merge base',
  );
}
async function gitOutput(root, args) {
  return new Promise((resolvePromise, reject) => {
    const proc = spawn('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (x) => {
      out += x;
    });
    proc.on('error', reject);
    proc.on('close', (code) =>
      code === 0 ? resolvePromise(out.trim()) : reject(new Error('cannot read checkout HEAD')),
    );
  });
}
async function within(root, path) {
  const actualRoot = await realpath(root);
  const actual = await realpath(path);
  const rel = relative(actualRoot, actual);
  assert(rel && !rel.startsWith('..') && !isAbsolute(rel), 'path escapes source checkout');
  return actual;
}
async function sourceRoot(env) {
  const root = await realpath(env.SOURCE_ROOT || 'source');
  assert(
    (await gitOutput(root, ['rev-parse', 'HEAD'])) === sha(env.INPUT_REVISION, 'revision'),
    'checked out HEAD does not match revision',
  );
  assert(
    !(await gitOutput(root, ['status', '--porcelain=v1', '--untracked-files=all'])),
    'checkout must be clean before execution',
  );
  return root;
}
async function importKit(root, name) {
  const module = await within(root, join(root, '.vibe-coding/kit/src', name, 'index.mjs'));
  return import(pathToFileURL(module).href);
}
export function selectAssignedHost(env, pool, root, plan, moduleId, configured) {
  const entries = parseJson(env.KIT_TRUSTED_RUNNERS, 'KIT_TRUSTED_RUNNERS');
  const hostId = configured ? id(entries[env.INPUT_RUNNER].host || env.INPUT_RUNNER, 'runner host ID') : 'local';
  let assignedHost;
  for (const task of plan.modules[0].tasks) {
    const candidates = pool.eligibleHosts(root, {
      project: plan.project,
      module: moduleId,
      requires: task.requires,
      resources: task.resources,
    });
    const match = candidates.find((host) => host.id === hostId);
    assert(match, `runner host ${hostId} is not eligible for task ${task.id}`);
    assignedHost = match;
  }
  assert(assignedHost, 'module has no tasks');
  return assignedHost;
}
export async function runWithQualityBudget(directory, pool, run) {
  if (pool.HOST_BUDGET_VERSION === 1) return run(false);
  return withHostBudget({ directory, exclusive: true }, () => run(true));
}
async function qualityUnlocked(env, api) {
  selectRunner(env);
  await verifyRevision(env, api);
  const root = await sourceRoot(env);
  const moduleId = id(env.INPUT_MODULE, 'module');
  let checkId;
  let notificationError = '';
  const notify = async (method, path, body) => {
    try {
      return await api(method, path, body);
    } catch (error) {
      notificationError = error.message;
      return null;
    }
  };
  const check = await notify('POST', 'check-runs', {
    name: `module/${moduleId}`,
    head_sha: env.INPUT_REVISION,
    status: 'in_progress',
    output: { title: `Module ${moduleId}`, summary: 'Module run started.' },
  });
  checkId = check?.id;
  // Coalesce events: at most one in-flight update and one pending latest event.
  let pending = null;
  let updates = Promise.resolve();
  let updating = false;
  const onProgress = (event) => {
    if (!checkId) return;
    pending = JSON.stringify(event).slice(0, 4000);
    if (updating) return;
    updating = true;
    updates = (async () => {
      while (pending !== null) {
        const summary = pending;
        pending = null;
        await notify('PATCH', `check-runs/${checkId}`, {
          status: 'in_progress',
          output: { title: `Module ${moduleId}`, summary },
        });
      }
      updating = false;
    })();
  };
  let result;
  let errorText = '';
  try {
    // Avoid passing the reporting token to subprocesses launched by project tasks.
    delete process.env.GITHUB_TOKEN;
    const qualityModule = await importKit(root, 'quality');
    const plan = await qualityModule.run(root, 'plan', { module: moduleId });
    assert(plan.ok && plan.modules?.length === 1, 'module plan is unavailable');
    const pool = await importKit(root, 'pool');
    let configured = true;
    try {
      await access(join(root, '.vibe-coding/delivery/pool.json'));
    } catch (e) {
      if (e.code === 'ENOENT') configured = false;
      else throw e;
    }
    const assignedHost = selectAssignedHost(env, pool, root, plan, moduleId, configured);
    result = await runWithQualityBudget(env.KIT_HOST_LOCK_DIRECTORY, pool, ownedHostLease => qualityModule.runQuality(root, {
      revision: env.INPUT_REVISION,
      module: moduleId,
      ...(configured ? { assignedHost } : { pool: 'local' }),
      onProgress,
      ...(ownedHostLease ? { ownedHostLease: true } : {}),
    }));
  } catch (error) {
    errorText = error.message;
    result = { ok: false };
  }
  await updates;
  const receipts = Array.isArray(result.receipts) ? result.receipts : [];
  const valid =
    receipts.length === 1 &&
    receipts[0]?.module === moduleId &&
    receipts[0]?.revision === env.INPUT_REVISION &&
    receipts[0]?.status === 'passed';
  const passed = Boolean(result.ok && valid);
  if (checkId)
    await notify('PATCH', `check-runs/${checkId}`, {
      status: 'completed',
      conclusion: passed ? 'success' : 'failure',
      output: {
        title: `Module ${moduleId}: ${passed ? 'passed' : 'not passed'}`,
        summary:
          errorText ||
          `Module receipt status: ${receipts[0]?.status || 'missing'}. GitHub status is a notification; the immutable receipt is authoritative.`,
      },
    });
  await writeOutputs(env.GITHUB_OUTPUT, {
    passed: passed ? 'true' : 'false',
    run_id: result.runId || '',
    notification_error: notificationError.replace(/[\r\n]/g, ' '),
  });
  return { passed, notificationError };
}
export async function quality(env, api) {
  // Quality's per-task scheduler acquires the same host budget using actual task resources.
  assert(env.KIT_HOST_LOCK_DIRECTORY && process.env.KIT_HOST_LOCK_DIRECTORY === env.KIT_HOST_LOCK_DIRECTORY, 'quality requires the host budget directory in the worker environment');
  return qualityUnlocked(env, api);
}
// Only validated, non-secret fields are rendered from a selected revision's result.
export function buildSummary(action, result) {
  const artifact = result?.artifact && typeof result.artifact === 'object' ? result.artifact : null;
  const id = typeof artifact?.id === 'string' && /^artifact-[a-z0-9-]{1,80}$/.test(artifact.id) ? artifact.id : 'unavailable';
  const digest = typeof artifact?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(artifact.sha256) ? artifact.sha256 : 'unavailable';
  let kind = 'unknown';
  if (action === 'build' && result?.ok === true && artifact?.synthetic === true) kind = 'synthetic';
  else if (action === 'build' && result?.ok === true && artifact?.synthetic === false) kind = 'actual';
  const status = result?.ok === true ? 'success' : 'failed';
  return `## Build feedback\n\n- Action: ${action === 'build' ? 'build' : 'plan'}\n- Status: ${status}\n- Build type: ${kind}${action === 'plan' ? ' (plan only)' : ''}\n- Artifact ID: ${id}\n- SHA-256: ${digest}\n\nBuild authorization does not cover signing, upload, or publication.\n`;
}
export function assertNode26(version = process.versions.node) {
  assert(/^26\.\d+\.\d+$/.test(version), 'Node 26.x is required');
}
export async function main(env = process.env) {
  assertNode26();
  const action = process.argv[2];
  if (action === 'select') {
    const labels = selectRunner(env);
    const api = githubApi(env);
    await verifyRevision(env, api);
    await writeOutputs(env.GITHUB_OUTPUT, { labels: JSON.stringify(labels) });
  } else if (action === 'quality') {
    const api = githubApi({ ...env });
    await quality({ ...env }, api);
  } else if (action === 'build') {
    selectRunner(env);
    await verifyRevision(env, githubApi(env));
    await withHostBudget({directory:env.KIT_HOST_LOCK_DIRECTORY, exclusive:true}, async () => {
      const root = await sourceRoot(env);
      id(env.INPUT_RECIPE, 'recipe');
      assert(['plan', 'build'].includes(env.INPUT_ACTION), 'build action must be plan or build');
      assert(
        env.INPUT_ACTION !== 'build' || env.INPUT_AUTHORIZE === 'build',
        'build requires the exact authorization build',
      );
      delete process.env.GITHUB_TOKEN;
      const build = await importKit(root, 'build');
      const result = await build.run(root, env.INPUT_ACTION, {
        recipe: env.INPUT_RECIPE,
        revision: env.INPUT_REVISION,
        ...(env.INPUT_ACTION === 'build' ? { execute: 'yes' } : {}),
      });
      const summary = buildSummary(env.INPUT_ACTION, result);
      assert(env.GITHUB_STEP_SUMMARY, 'GITHUB_STEP_SUMMARY is required');
      await appendFile(env.GITHUB_STEP_SUMMARY, summary);
      console.log(summary);
      if (!result?.ok) throw new Error('build operation failed');
    });
  } else throw new Error('expected select, quality, or build');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
