import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runCheckpoint } from '../../src/quality/candidate-checkpoint.mjs';
import { createCandidateEvidence } from '../../src/quality/candidate-evidence.mjs';

const supported = typeof process.getuid === 'function';
const digest = 'e'.repeat(64);
function fixture(t) {
  const stateDir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-checkpoint-')));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  return { stateDir, project: 'demo', candidateSha: '1'.repeat(40), task: 'web-unit', ttlMs: 60000,
    fingerprint: () => digest, enabled: true };
}

test('only identical complete checkpoints transfer across consumers', t => {
  const options = fixture(t);
  const first = runCheckpoint(options, () => 'inventory');
  const next = runCheckpoint({ ...options }, () => 'fallback');
  assert.equal(first.reused, false);
  assert.equal(next.reused, supported);
  assert.equal(next.proof, supported ? 'inventory' : 'fallback');
  assert.equal(next.evidenceKey, first.evidenceKey);
  for (const overrides of [{ task: 'build' }, { candidateSha: '2'.repeat(40) }, { project: 'another' },
    { ttlMs: 3000 }, { fingerprint: () => 'b'.repeat(64) }]) {
    const different = runCheckpoint({ ...options, ...overrides }, () => 'new');
    assert.equal(different.reused, false);
    assert.notEqual(different.evidenceKey, first.evidenceKey);
  }
});

test('no opt-in, invalid config or incomplete snapshot always executes cold', t => {
  const options = fixture(t);
  runCheckpoint(options, () => 'old');
  for (const overrides of [{ enabled: undefined }, { enabled: 1 }, { enabled: false }, { project: '' },
    { candidateSha: '0'.repeat(40) }, { stateDir: 'relative' }, { ttlMs: 0 }, { task: ' ' },
    { fingerprint: () => '0'.repeat(64) }, { fingerprint: () => 'bad' },
    { fingerprint: async () => digest }, { fingerprint: () => { throw Error('missing'); } }]) {
    assert.deepEqual(runCheckpoint({ ...options, ...overrides }, () => 'new'),
      { proof: 'new', reused: false, invalidated: false, evidenceKey: null });
  }
});

test('partial results, invalid proof and failed checks never publish or retry', t => {
  const options = fixture(t);
  let calls = 0;
  const failure = Error('failed');
  assert.throws(() => runCheckpoint(options, () => { calls++; throw failure; }), e => e === failure);
  assert.equal(calls, 1);
  for (const value of [' ', undefined, { status: 0 }, Promise.resolve('done')]) {
    assert.throws(() => runCheckpoint(options, () => value), /synchronous/);
  }
  assert.equal(runCheckpoint(options, () => 'done').reused, false);
});

test('snapshot drift or disappearance rejects both fresh and reused proofs', t => {
  for (const after of ['a'.repeat(64), null]) {
    const options = fixture(t);
    for (const seeded of [false, true]) {
      let samples = 0, calls = 0;
      const fingerprint = () => ++samples === 1 ? digest : after;
      assert.throws(() => runCheckpoint({ ...options, fingerprint }, () => { calls++; return 'proof'; }), /changed/);
      assert.equal(calls, seeded && supported ? 0 : 1);
      if (!seeded) assert.equal(runCheckpoint(options, () => 'seed').reused, false);
    }
  }
});

test('expired or damaged evidence requires fresh verification', t => {
  const options = fixture(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const first = runCheckpoint(options, () => 'one');
  now += options.ttlMs;
  const expired = runCheckpoint(options, () => 'two');
  assert.equal(expired.reused, false);
  assert.equal(expired.invalidated, true);
  if (supported) writeFileSync(join(options.stateDir, 'candidate-evidence-v1', first.evidenceKey + '.pass'), 'broken');
  const damaged = runCheckpoint(options, () => 'three');
  assert.equal(damaged.reused, false);
  assert.equal(damaged.invalidated, true);
  assert.equal(damaged.proof, 'three');
});

test('even valid generic evidence with a different origin cannot satisfy a checkpoint', t => {
  const options = fixture(t);
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const trustDomain = 'candidate-checkpoint-v1';
  const generic = createCandidateEvidence({ ...options, trustDomain });
  const context = {
    candidateSha: '2'.repeat(40), policyDigest: hash(trustDomain), inputDigest: digest,
    dependencyDigest: digest, environmentDigest: digest, taskDigest: hash([options.candidateSha, options.task]),
  };
  generic.run(context, () => ({ status: 0, stdout: 'wrong', stderr: '' }));
  const result = runCheckpoint(options, () => 'fresh');
  assert.equal(result.reused, false);
  assert.equal(result.invalidated, true);
  assert.equal(result.proof, 'fresh');
});
