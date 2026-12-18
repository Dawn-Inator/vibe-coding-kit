import { runProjectHook } from '../contracts/project-adapter.mjs';
import { drainDelivery, listDeliveries, observeGitDelivery } from '../delivery/queue.mjs';

// Run from a trusted, maintained checkout. The adapter receives a revision,
// never a command or an adapter path from the outbox. It must use that revision
// as its immutable source and validate the destination before external effects.
export async function runDeliveryWorker(projectRoot, stateDir, flags) {
  if (flags.execute === undefined) return listDeliveries(stateDir);
  if (flags.execute !== 'yes' || !flags.remote || !flags.base) {
    throw new Error('delivery requires --execute yes --remote <remote> --base <branch>');
  }
  async function invoke(phase, job) {
    const { id, remote, baseBranch, head } = job;
    const reply = await runProjectHook({
      projectRoot, phase,
      context: { id, remote, baseBranch, head, remoteRef: remote + '/' + baseBranch },
    });
    if (!reply.ran) throw new Error('Missing delivery handler for ' + phase);
    return reply.result;
  }
  return drainDelivery(stateDir, {
    remote: flags.remote, baseBranch: flags.base,
    observe: job => observeGitDelivery(projectRoot, job),
    reconcile: job => invoke('reconcileDelivery', job),
    execute: job => invoke('executeDelivery', job),
  });
}
