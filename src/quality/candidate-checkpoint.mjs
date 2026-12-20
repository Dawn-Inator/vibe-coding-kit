import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { createCandidateEvidence } from './candidate-evidence.mjs';

const label = value => typeof value === 'string' && value.trim() !== '';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const domain = 'candidate-checkpoint-v1';

function snapshot(fingerprint) {
  try {
    const value = fingerprint();
    if (value instanceof Promise) value.catch(() => {});
    if (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value)) return value;
  } catch { /* A missing initial snapshot forces execution. */ }
  return null;
}

// Each task must be independently deterministic and complete. Its identity
// includes all invocation and validation semantics. The snapshot covers all
// inputs, policies, dependencies and environment. Return only non-sensitive
// proof after validating every postcondition. Failed units throw, never retry.
export function runCheckpoint(options, execute) {
  const { stateDir, candidateSha, project, task, ttlMs, fingerprint, enabled } = options ?? {};
  function fresh() {
    const proof = execute();
    if (proof instanceof Promise) proof.catch(() => {});
    if (!label(proof)) throw new TypeError('Expected a nonempty synchronous checkpoint proof');
    return proof;
  }
  const cold = () => ({ proof: fresh(), reused: false, invalidated: false, evidenceKey: null });
  if (enabled !== true || !label(stateDir) || !isAbsolute(stateDir) || !label(project) || !label(task) ||
      !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || typeof candidateSha !== 'string' ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(candidateSha) || /^0+$/.test(candidateSha) ||
      typeof fingerprint !== 'function') return cold();
  const before = snapshot(fingerprint);
  if (!before) return cold();

  let publish;
  const evidence = createCandidateEvidence({
    stateDir, project, ttlMs, trustDomain: domain, defer(commit) { publish = commit; },
  });
  // Generic evidence permits cross-revision hits. Bind this key to the
  // candidate and independently require the recorded origin to match.
  const result = evidence.run({
    candidateSha, taskDigest: digest([candidateSha, task]), policyDigest: digest(domain),
    inputDigest: before, dependencyDigest: before, environmentDigest: before,
  }, () => ({ status: 0, stdout: fresh(), stderr: '' }));
  const rejected = result.reused && (result.originSha !== candidateSha || !label(result.stdout));
  const proof = rejected ? fresh() : result.stdout;
  if (snapshot(fingerprint) !== before) throw new Error('Checkpoint inputs changed or became unverifiable');
  publish?.();
  return {
    proof, reused: result.reused && !rejected, invalidated: rejected || result.invalidated,
    evidenceKey: rejected ? null : result.evidenceKey,
  };
}
