import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { digest } from '../../src/estate/digest.mjs';
import { signEvidence, verifySignature } from '../../src/estate/signatures.mjs';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'signed-estate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519'),
    now = 100000;
  const model = { project: 'demo', stages: [{ id: 'dev' }] },
    input = {
      project: 'demo',
      digest: digest(model),
      collector: 'collector-a',
      stages: [{ stage: 'dev', observedAt: now - 100 }],
    };
  const trust = {
    version: 1,
    project: 'demo',
    maxAgeMs: 1000,
    keys: [
      {
        id: 'key-a',
        collector: 'collector-a',
        publicKey: publicKey.export({ format: 'pem', type: 'spki' }),
        stages: ['dev'],
        validFrom: now - 1000,
        validUntil: now + 1000,
        revoked: false,
      },
    ],
  };
  const path = join(root, '.vibe-coding/delivery/trust.json');
  mkdirSync(join(root, '.vibe-coding/delivery'), { recursive: true });
  return {
    root,
    privateKey,
    now,
    model,
    input,
    trust,
    path,
    write: () => writeFileSync(path, JSON.stringify(trust)),
  };
}
test('optional unsigned and trusted signed evidence', (t) => {
  const f = fixture(t);
  assert.deepEqual(verifySignature(f.root, f.model, f.input, f.now), []);
  const signed = signEvidence(f.input, f.privateKey, 'key-a', f.now);
  assert.ok(verifySignature(f.root, f.model, signed, f.now).length);
  f.write();
  assert.deepEqual(verifySignature(f.root, f.model, signed, f.now), []);
  signed.stages[0].observedAt--;
  assert.ok(verifySignature(f.root, f.model, signed, f.now).length);
  assert.ok(verifySignature(f.root, f.model, f.input, f.now).length);
});
test('scope, revocation, validity and age fail closed', (t) => {
  const f = fixture(t),
    signed = signEvidence(f.input, f.privateKey, 'key-a', f.now);
  f.write();
  assert.ok(verifySignature(f.root, f.model, signed, f.now + 1001).length);
  f.trust.keys[0].revoked = true;
  f.write();
  assert.ok(verifySignature(f.root, f.model, signed, f.now).length);
  f.trust.keys[0].revoked = false;
  f.trust.keys[0].stages = ['prod'];
  f.write();
  assert.ok(verifySignature(f.root, f.model, signed, f.now).length);
});
test('symlink trust and malformed null fail closed', (t) => {
  const f = fixture(t);
  writeFileSync(f.path, 'null');
  assert.ok(verifySignature(f.root, f.model, f.input, f.now).length);
  rmSync(f.path);
  symlinkSync('/tmp/no-such-trust', f.path);
  assert.ok(verifySignature(f.root, f.model, f.input, f.now).length);
});
