import { createHash } from 'node:crypto';
import { isAbsolute, relative, sep } from 'node:path';
import { createCandidateEvidence } from './candidate-evidence.mjs';
import { candidateInputs, candidateInventory } from './candidate-inputs.mjs';

const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

// One synchronous session per isolated suite. Call finish only after all
// assertions and postconditions pass. Dropping a session publishes nothing.
export function createCandidateChecks({
  projectRoot, candidateSha, project, trustDomain, ttlMs, exclude = [], fingerprint, enabled = true,
}) {
  const pending = [];
  let started = false, closed = false, hit = false, before, store, digestScope;
  function capture(initial = false) {
    const inputs = initial && Array.isArray(exclude) && !exclude.length
      ? candidateInventory({ projectRoot, candidateSha })
      : candidateInputs({ projectRoot, candidateSha, exclude });
    if (initial) digestScope = inputs.digestScope;
    const { policyDigest, dependencyDigest, environmentDigest } = fingerprint();
    if (![policyDigest, dependencyDigest, environmentDigest].every(
      value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value)))
      throw new Error('Incomplete candidate fingerprints');
    return { stateDir: inputs.stateDir, inputDigest: inputs.inputDigest, policyDigest, dependencyDigest, environmentDigest };
  }
  return Object.freeze({
    run(task, execute) {
      if (closed) throw new Error('Candidate checks already finished');
      const { deterministic, command, args, cwd, timeout, context = '', scope } = task;
      const scoped = Object.hasOwn(task, 'scope');
      const cold = () => ({ ...execute(), reused: false, invalidated: false });
      if (enabled !== true || deterministic !== true || typeof command !== 'string' || !command ||
          !Array.isArray(args) || Array.from(args).some(arg => typeof arg !== 'string') ||
          !Number.isSafeInteger(timeout) || timeout <= 0 || typeof context !== 'string' ||
          typeof cwd !== 'string' || !isAbsolute(cwd)) return cold();
      if (scoped && (typeof scope !== 'function' || !Array.isArray(exclude) || exclude.length)) return cold();
      const dir = relative(projectRoot, cwd);
      if (isAbsolute(dir) || dir.split(sep)[0] === '..') return cold();
      if (!started) {
        started = true;
        try {
          before = capture(true);
          store = createCandidateEvidence({
            project, trustDomain, ttlMs, stateDir: before.stateDir, defer: publish => pending.push(publish),
          });
        } catch { return cold(); }
      }
      if (!store) return cold();
      // The trusted resolver must cover all repository inputs. Scope only the
      // receipt key, never the suite-wide drift check in finish().
      let inputDigest = before.inputDigest;
      const identity = [command, args, dir, timeout, context, exclude];
      if (scoped) {
        try {
          const selection = scope();
          if (selection instanceof Promise) {
            selection.catch(() => {});
            throw new TypeError('Expected synchronous scope');
          }
          inputDigest = digestScope(selection);
        } catch { return cold(); }
        identity.push('candidate-scoped-v1');
      }
      const result = store.run({ ...before, inputDigest, candidateSha, taskDigest: hash(identity) }, execute);
      hit ||= result.reused;
      return result;
    },
    finish() {
      if (closed) throw new Error('Candidate checks already finished');
      closed = true;
      if (!hit && !pending.length) return;
      let stable = false;
      try { stable = hash(before) === hash(capture()); } catch { /* unverifiable */ }
      if (!stable) {
        if (hit) throw new Error('Candidate inputs changed after evidence reuse');
        return;
      }
      for (const publish of pending) publish();
    },
  });
}
