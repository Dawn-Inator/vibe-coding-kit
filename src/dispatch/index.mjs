import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { target } from '../delivery/index.mjs';
import { sanitizedGitEnv } from '../git-environment.mjs';
import { run as policyRun } from '../policy/index.mjs';
import { checkout } from '../policy/checkout.mjs';
import { runQuality } from '../quality/index.mjs';
import { run as coordinatorRun } from '../coordinator/index.mjs';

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
    const executor = options.executor ?? (['remote', 'hybrid'].includes(testing) ? 'coordinator' : 'local');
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
    if (!['local', 'coordinator', 'github'].includes(executor)) throw new Error('Invalid executor');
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
    if (options.runner !== undefined && executor !== 'github')
      throw new Error('runner requires github executor');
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
    if (options.execute !== 'yes') return { ok: true, status: 'planned', ...common };
    if (!modules.length)
      return {
        ok: true,
        status: 'no-op',
        ...common,
        reason: 'No modules selected; no tests or admission performed',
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
      };
    if (executor === 'local') {
      const outcome = await runQuality(root, {
        revision,
        modules,
        ...(options.pool ? { pool: options.pool } : {}),
      });
      return { ...common, ...outcome, admitted: false, status: outcome.ok ? 'completed' : 'failed' };
    }
    const outcomes = [];
    // Bound submissions independently; a failed module never cancels its peers.
    for (let i = 0; i < modules.length; i += 3) {
      const batch = await Promise.all(
        modules.slice(i, i + 3).map(async (module) => {
          try {
            const result = await coordinatorRun(root, 'submit', {
              module,
              revision,
              database: options.database,
              testDb: options.testDb,
              ...(options.submission ? { submission: options.submission } : {}),
            });
            if (!result.ok || !result.job) throw new Error(result.error || 'No job returned');
            return { module, ok: true, job: result.job };
          } catch (error) {
            return { module, ok: false, error: error.message };
          }
        }),
      );
      outcomes.push(...batch);
    }
    jobs.push(...outcomes.filter((x) => x.ok).map((x) => x.job));
    const failed = outcomes.some((x) => !x.ok);
    return {
      ok: !failed,
      status: failed ? (jobs.length ? 'partial-submission' : 'failed') : 'submitted',
      ...common,
      jobs,
      outcomes,
      reason: 'Submitted jobs are not test results',
    };
  } catch (error) {
    return {
      ok: false,
      admitted: false,
      status: jobs.length ? 'partial-submission' : 'failed',
      error: error.message,
      ...(jobs.length ? { jobs } : {}),
    };
  }
}
