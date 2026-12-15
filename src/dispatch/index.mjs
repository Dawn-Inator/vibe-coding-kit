import { outcome, executionStatus } from '../outcome.mjs';
import { run as cloudAgentRun } from '../cloud-agent/index.mjs';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { target } from '../delivery/index.mjs';
import { sanitizedGitEnv } from '../git-environment.mjs';
import { run as policyRun } from '../policy/index.mjs';
import { checkout } from '../policy/checkout.mjs';
import { runQuality } from '../quality/index.mjs';
import { run as coordinatorRun } from '../coordinator/index.mjs';

// Receipt state is evidence about execution, never release admission.
export function cloudResult(response) {
  const execution = response?.ok ? executionStatus(response.result?.state) : 'unknown';
  return { execution, replayed: response?.replayed ?? response?.result?.replayed ?? null };
}
export function coordinatorResult(module, response) {
  if (!response?.ok || !response.job) return { module, ok: false, execution: 'unknown', error: response?.error ?? 'No job returned' };
  const state = response.job.state === 'finished' ? response.receiptStatus : response.job.state;
  const execution = executionStatus(state);
  return { module, ok: !['failed', 'blocked', 'cancelled', 'unknown'].includes(execution), execution, job: response.job, replayed: response.replayed ?? null, receiptStatus: response.receiptStatus ?? null };
}
export function aggregateResults(items) {
  if (!items.length) return { execution: 'not-run', status: 'no-op', ok: true };
  const states = new Set(items.map(item => item.execution));
  const hasMissing = items.some(item => !item.job);
  const hasJob = items.some(item => item.job);
  if (hasMissing && hasJob) return { execution: 'partial', status: 'partial-submission', ok: false };
  if (states.size > 1) return { execution: 'partial', status: 'mixed', ok: items.every(item => item.ok) };
  const execution = items[0].execution;
  return { execution, status: execution, ok: items.every(item => item.ok) };
}

// Retain raw receipt/task classifications, including queue timeout and infrastructure errors.
export function localResults(modules, result) {
  const receipts = Array.isArray(result.receipts) ? result.receipts : [];
  const items = modules.map(module => {
    const matches = receipts.filter(receipt => receipt.module === module);
    if (matches.length !== 1) return { module, status: 'unknown', execution: 'unknown', reason: 'Missing or duplicate receipt' };
    const receipt = matches[0];
    return { module, status: receipt.status, execution: executionStatus(receipt.status), tasks: receipt.tasks ?? [], ...(receipt.reason ? { reason: receipt.reason } : {}) };
  });
  const statuses = new Set(items.map(item => item.execution));
  const execution = statuses.size === 0 ? 'not-run' : statuses.size === 1 ? items[0].execution : 'partial';
  const ok = result.ok === true && items.every(item => item.execution === 'passed') && !result.errors?.length;
  return { modules: items, execution: result.errors?.length && execution === 'passed' ? 'unknown' : execution, ok };
}

// Testing only: no admission or release result is produced by this entry point.
export async function run(root, options = {}, components = []) {
  const jobs = [];
  try {
    const allowed = new Set([
      'command',
      'positional',
      'skill',
      'optional',
      'projectRoot',
      'branch',
      'base',
      'revision',
      'module',
      'executor',
      'execute',
      'pool',
      'database',
      'testDb',
      'submission',
      'runner',
      'requestId',
    ]);
    for (const key of Object.keys(options))
      if (!allowed.has(key)) throw new Error(`Unsupported test option: ${key}`);
    if (
      !Array.isArray(options.positional) ||
      options.positional.length !== 1 ||
      options.positional[0] !== 'test'
    )
      throw new Error('Usage: delivery test [options]');
    if (!components.includes('policy') || !components.includes('quality'))
      throw new Error('Enable policy and quality');
    const state = JSON.parse(readFileSync(target(root, '.vibe-coding/delivery/install.json'), 'utf8'));
    if (state.version !== 1 || !Array.isArray(state.components))
      throw new Error('Invalid delivery installation');
    if (state.onboardingNeedsReconfigure) throw new Error('Run delivery setup to reconfigure onboarding');
    const testing = state.onboarding?.testing;
    if (testing && !['local', 'remote', 'hybrid', 'off'].includes(testing))
      throw new Error('Invalid testing configuration');
    if (testing === 'off') throw new Error('Testing is disabled');
    const executor =
      options.executor ??
      state.onboarding?.executor ??
      (['remote', 'hybrid'].includes(testing) ? 'coordinator' : 'local');
    if (
      executor === 'coordinator' &&
      (!components.includes('coordinator') || !state.components.includes('coordinator'))
    )
      throw new Error('Enable coordinator');
    if (
      executor === 'github' &&
      !(state.onboarding ? state.onboarding.github === true : state.github === true)
    )
      throw new Error('GitHub workflows are not enabled');
    if (
      executor === 'cloud-agent' &&
      (!components.includes('cloud-agent') || !state.components.includes('cloud-agent'))
    )
      throw new Error('Enable cloud-agent');
    if (!['local', 'coordinator', 'github', 'cloud-agent'].includes(executor))
      throw new Error('Invalid executor');
    if (options.execute !== undefined && !['yes', 'no'].includes(options.execute))
      throw new Error('execute must be yes or no');
    if (
      options.pool !== undefined &&
      (executor !== 'local' || !['local', 'shared', 'dedicated', 'mixed', 'exclusive'].includes(options.pool))
    )
      throw new Error('pool is only supported by local executor');
    if (
      (options.database !== undefined || options.testDb !== undefined || options.submission !== undefined) &&
      executor !== 'coordinator'
    )
      throw new Error('coordinator options require coordinator executor');
    if (options.runner !== undefined && !['github', 'cloud-agent'].includes(executor))
      throw new Error('runner requires github or cloud-agent executor');
    if (options.requestId !== undefined && executor !== 'cloud-agent')
      throw new Error('requestId requires cloud-agent executor');
    if (
      executor === 'cloud-agent' &&
      (!options.module || !options.runner || !/^[a-f0-9]{40}$/.test(options.revision ?? ''))
    )
      throw new Error('cloud-agent requires a module, runner and full revision');
    if (executor === 'cloud-agent' && options.execute === 'yes' && !options.requestId)
      throw new Error('cloud-agent execution requires explicit requestId');
    if (
      options.module !== undefined &&
      (typeof options.module !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(options.module))
    )
      throw new Error('Invalid module');
    let branch = options.branch,
      revision = options.revision;
    if (!branch && options.execute !== 'yes') {
      try {
        branch = execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
          cwd: root,
          encoding: 'utf8',
          env: sanitizedGitEnv(),
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 15000,
        }).trim();
      } catch {
        throw new Error('Branch required when current branch is unavailable');
      }
    }
    if (options.execute === 'yes') {
      if (!/^[a-f0-9]{40}$/.test(revision ?? '')) throw new Error('Execution requires a full revision');
      const state = checkout(root, 'manual', { branch, revision });
      branch = state.branch;
      revision = state.revision;
    }
    const result = await policyRun(
      root,
      'plan',
      {
        positional: ['policy', 'plan'],
        event: 'manual',
        branch,
        ...(options.base ? { base: options.base } : {}),
        ...(revision ? { revision } : {}),
      },
      components,
    );
    if (!result.ok) throw new Error(result.error);
    const p = result.plan;
    const selected = p.modules.map((m) => m.id);
    if (options.module && !selected.includes(options.module))
      throw new Error('Module is not selected by policy');
    const modules = options.module ? [options.module] : selected;
    const common = { executor, revision: revision ?? null, branch, modules, policy: p, admitted: false };
    if (executor === 'cloud-agent') {
      const action = options.execute === 'yes' ? 'run' : 'plan';
      const response = await cloudAgentRun(root, action, {
        operation: 'module-test',
        module: options.module,
        runner: options.runner,
        revision,
        ...(options.requestId ? { requestId: options.requestId } : {}),
        ...(action === 'run' ? { execute: 'yes' } : {}),
      });
      const observed = action === 'plan' ? { execution: 'not-run', replayed: null } : cloudResult(response);
      const acceptable = ['queued', 'running', 'passed'].includes(observed.execution);
      return {
        ...common,
        ok: action === 'plan' ? response.ok : response.ok && acceptable,
        status: action === 'plan' ? (response.ok ? 'planned' : 'failed') : observed.execution,
        replayed: observed.replayed,
        cloudAgent: response,
        stages: outcome({ execution: observed.execution, acceptance: 'not-run' }),
      };
    }
    if (options.execute !== 'yes')
      return {
        ok: true,
        status: 'planned',
        ...common,
        stages: outcome({ execution: 'not-run', acceptance: 'not-run' }),
      };
    if (!modules.length)
      return {
        ok: true,
        status: 'no-op',
        ...common,
        reason: 'No modules selected; no tests or admission performed',
        stages: outcome({ execution: 'not-run', acceptance: 'not-run' }),
      };
    if (executor === 'github')
      return {
        ok: true,
        status: 'manual-handoff',
        ...common,
        workflow: '.github/workflows/kit-module.yml',
        instructions:
          'Manually dispatch each input on the trusted control branch after checking workflow requirements.',
        dispatchInputs: modules.map((module) => ({ revision, module, runner: options.runner ?? null })),
        stages: outcome({ execution: 'not-run', acceptance: 'not-run' }),
      };
    if (executor === 'local') {
      const qualityResult = await runQuality(root, {
        revision,
        modules,
        ...(options.pool ? { pool: options.pool } : {}),
      });
      const local = localResults(modules, qualityResult);
      return {
        ...common,
        ...qualityResult,
        ok: local.ok,
        admitted: false,
        status: local.execution,
        moduleResults: local.modules,
        stages: outcome({ execution: local.execution, acceptance: 'not-run' }),
      };
    }
    const outcomes = [];
    // Fixed worker count replenishes immediately; every submission is observed.
    let next = 0;
    async function worker() {
      while (next < modules.length) {
        const index = next++;
        const module = modules[index];
        try {
          const result = await coordinatorRun(root, 'submit', {
            module,
            revision,
            database: options.database,
            testDb: options.testDb,
            ...(options.submission ? { submission: options.submission } : {}),
          });
          outcomes[index] = coordinatorResult(module, result);
        } catch (error) {
          outcomes[index] = { module, ok: false, execution: 'unknown', error: error.message };
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, modules.length) }, () => worker()));
    jobs.push(...outcomes.filter((x) => x.job).map((x) => x.job));
    const summary = aggregateResults(outcomes);
    return {
      ...common,
      ok: summary.ok,
      status: summary.status,
      jobs,
      outcomes,
      reason: 'Job state is not release admission',
      stages: outcome({ execution: summary.execution, acceptance: 'not-run' }),
    };
  } catch (error) {
    return {
      ok: false,
      admitted: false,
      status: jobs.length ? 'partial-submission' : 'failed',
      error: error.message,
      stages: outcome({ execution: jobs.length ? 'partial' : 'not-run', acceptance: 'not-run' }),
      ...(jobs.length ? { jobs } : {}),
    };
  }
}
