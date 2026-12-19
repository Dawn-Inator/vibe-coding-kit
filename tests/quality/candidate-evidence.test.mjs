import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCandidateEvidence } from '../../src/quality/candidate-evidence.mjs';

const digest = 'a'.repeat(64);
const context = {
  candidateSha: '1'.repeat(40), inputDigest: digest, dependencyDigest: digest,
  environmentDigest: digest, policyDigest: digest, taskDigest: digest,
};
const clean = () => ({ status: 0, stdout: 'pass', stderr: '' });
function fixture(t) {
  const stateDir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-evidence-')));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  return { stateDir, project: 'demo', trustDomain: 'host', ttlMs: 60000 };
}

test('incomplete context or missing trust bindings always execute', t => {
  const options = fixture(t);
  const cache = createCandidateEvidence(options);
  for (const field of Object.keys(context)) {
    for (const value of [undefined, '0'.repeat(64), 'A'.repeat(64), 1, digest + '!', null]) {
      const input = { ...context, [field]: value };
      assert.equal(cache.run(input, clean).evidenceKey, null);
      assert.equal(cache.run(input, clean).reused, false);
    }
  }
  for (const bad of [{ project: '' }, { trustDomain: null }, { ttlMs: 0 }, { ttlMs: Infinity }]) {
    assert.equal(createCandidateEvidence({ ...options, ...bad }).run(context, clean).evidenceKey, null);
  }
});

test('failures, interruptions, diagnostics and oversized output cannot authorize reuse', t => {
  for (const override of [{ status: 1 }, { status: null }, { signal: 'SIGTERM' }, { error: Error('boom') },
    { stderr: 'warning' }, { stdout: Buffer.from('ok') }, { stdout: '字'.repeat(25000) }]) {
    const cache = createCandidateEvidence(fixture(t));
    const value = { ...clean(), ...override };
    assert.equal(cache.run(context, () => value).status, value.status);
    assert.equal(cache.run(context, clean).reused, false);
  }
});

test('unavailable storage preserves real execution failures and never retries the command', t => {
  const options = fixture(t);
  const stateDir = join(options.stateDir, 'file');
  writeFileSync(stateDir, 'x');
  const cache = createCandidateEvidence({ ...options, stateDir });
  let calls = 0;
  const failure = Error('execution failed');
  assert.throws(() => cache.run(context, () => { calls++; throw failure; }), error => error === failure);
  assert.equal(calls, 1);
  assert.throws(() => cache.run(context, async () => clean()), /synchronous/);
  const result = cache.run(context, clean);
  assert.equal(result.reused, false);
  assert.equal(result.invalidated, true);
});
