import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkKit } from '../dependencies/submodule.mjs';
import { sanitizedGitEnv } from '../git-environment.mjs';
import { runProjectHook } from '../contracts/project-adapter.mjs';
import { drainDelivery, listDeliveries, observeGitDelivery } from '../delivery/queue.mjs';

function git(projectRoot, ...args) {
  return execFileSync('git', args, {
    cwd: projectRoot, encoding: 'utf8', timeout: 60_000, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...sanitizedGitEnv(), GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' },
  }).trim();
}

function checkCheckout(projectRoot, head) {
  if (git(projectRoot, 'rev-parse', '--verify', 'HEAD') !== head ||
      git(projectRoot, 'status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none')) {
    throw new Error('Delivery checkout changed since verification');
  }
  checkKit({ projectRoot });
}

// Run from a trusted, maintained checkout. The adapter receives a revision,
// never a command or an adapter path from the outbox. It must use that revision
// as its immutable source and validate the destination before external effects.
export async function runDeliveryWorker(projectRoot, stateDir, flags, options = {}) {
  if (flags.execute === undefined) return listDeliveries(stateDir);
  if (flags.execute !== 'yes' || !flags.remote || !flags.base) {
    throw new Error('delivery requires --execute yes --remote <remote> --base <branch>');
  }
  async function invoke(phase, job) {
    const { id, remote, baseBranch, head } = job;
    if (options.expectedHead) checkCheckout(projectRoot, options.expectedHead);
    const reply = await runProjectHook({
      projectRoot, phase,
      context: { id, remote, baseBranch, head, remoteRef: remote + '/' + baseBranch },
    });
    if (options.expectedHead) checkCheckout(projectRoot, options.expectedHead);
    if (!reply.ran) throw new Error('Missing delivery handler for ' + phase);
    return reply.result;
  }
  return drainDelivery(stateDir, {
    remote: flags.remote, baseBranch: flags.base,
    allowSuperseded: options.allowSuperseded === true,
    throughId: options.throughId,
    isAncestor(job, successor) {
      try {
        git(projectRoot, 'merge-base', '--is-ancestor', job.head, successor.head);
        return true;
      } catch { return false; }
    },
    observe: job => observeGitDelivery(projectRoot, job),
    reconcile: job => invoke('reconcileDelivery', job),
    execute: job => invoke('executeDelivery', job),
  });
}

// Only contention is retryable here. The project hook timeout bounds each
// external effect independently of the budget for waiting on another worker.
export async function awaitOwnDelivery(projectRoot, stateDir, job, { allowSuperseded = false, timeoutMs = 3_600_000 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid delivery wait timeout');
  const deadline = performance.now() + timeoutMs;
  const flags = { execute: 'yes', remote: job.remote, base: job.baseBranch };
  const options = { allowSuperseded, throughId: job.id, expectedHead: job.head };
  function readOwn() {
    const row = listDeliveries(stateDir).find(item => item.id === job.id);
    if (!row || row.seq !== job.seq || row.head !== job.head ||
        row.remote !== job.remote || row.baseBranch !== job.baseBranch ||
        row.status === 'rejected' || row.status === 'intent') throw new Error('Missing or invalid confirmed delivery');
    return row.status;
  }
  readOwn();
  checkCheckout(projectRoot, job.head);
  let delay = 500;
  for (;;) {
    const { blocked } = await runDeliveryWorker(projectRoot, stateDir, flags, options);
    const status = readOwn();
    if (status === 'done' || (allowSuperseded === true && status === 'superseded')) {
      checkCheckout(projectRoot, job.head);
      return status;
    }
    if (blocked?.reason !== 'busy-or-changed') {
      throw new Error(`Delivery blocked at ${blocked?.id ?? job.id}: ${blocked?.reason ?? status}`);
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error('Timed out waiting for delivery worker');
    await sleep(Math.min(delay, remaining));
    if (performance.now() >= deadline) throw new Error('Timed out waiting for delivery worker');
    delay = Math.min(delay * 2, 30_000);
  }
}
