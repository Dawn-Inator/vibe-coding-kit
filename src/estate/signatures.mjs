import { lstatSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createPublicKey, createPrivateKey, sign, verify } from 'node:crypto';
import { canonical, digest } from './digest.mjs';

const id = (x) => typeof x === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(x);
const stages = new Set(['dev', 'stg', 'prod']);
const keysExactly = (o, fields) =>
  o &&
  typeof o === 'object' &&
  !Array.isArray(o) &&
  Object.keys(o).length === fields.length &&
  fields.every((k) => Object.hasOwn(o, k));
const message = (body, keyId, issuedAt) =>
  Buffer.from(canonical({ version: 1, keyId, issuedAt, payloadDigest: digest(body) }));
// The caller supplies a private key in memory or via its own key-management integration.
// No private material is persisted by this helper.
export function signEvidence(input, privateKey, keyId, issuedAt = Date.now()) {
  if (
    !id(keyId) ||
    !Number.isSafeInteger(issuedAt) ||
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.hasOwn(input, 'signature')
  )
    throw new Error('invalid signing input');
  const key = privateKey?.type === 'private' ? privateKey : createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Ed25519 key required');
  const value = sign(null, message(input, keyId, issuedAt), key).toString('base64');
  return { ...input, signature: { algorithm: 'ed25519', keyId, issuedAt, value } };
}
function loadTrust(root) {
  let current = resolve(root);
  for (const part of ['', '.vibe-coding', 'delivery', 'trust.json']) {
    if (part) current = join(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (e) {
      if (e.code === 'ENOENT') return undefined;
      throw e;
    }
    if (stat.isSymbolicLink()) throw new Error('symlink');
    if (part === 'trust.json' && (!stat.isFile() || stat.size > 1024 * 1024))
      throw new Error('invalid trust file');
  }
  return JSON.parse(readFileSync(current, 'utf8'));
}
function validTrust(t) {
  if (
    !keysExactly(t, ['version', 'project', 'maxAgeMs', 'keys']) ||
    t.version !== 1 ||
    !id(t.project) ||
    !Number.isSafeInteger(t.maxAgeMs) ||
    t.maxAgeMs <= 0 ||
    !Array.isArray(t.keys) ||
    !t.keys.length
  )
    return false;
  const seen = new Set();
  return t.keys.every((k) => {
    if (
      !keysExactly(k, ['id', 'collector', 'publicKey', 'stages', 'validFrom', 'validUntil', 'revoked']) ||
      !id(k.id) ||
      seen.has(k.id) ||
      typeof k.collector !== 'string' ||
      !k.collector.trim() ||
      typeof k.publicKey !== 'string' ||
      !Array.isArray(k.stages) ||
      !k.stages.length ||
      new Set(k.stages).size !== k.stages.length ||
      k.stages.some((s) => !stages.has(s)) ||
      !Number.isSafeInteger(k.validFrom) ||
      k.validFrom < 0 ||
      !Number.isSafeInteger(k.validUntil) ||
      k.validUntil < 0 ||
      k.validFrom >= k.validUntil ||
      typeof k.revoked !== 'boolean'
    )
      return false;
    seen.add(k.id);
    try {
      const pk = createPublicKey(k.publicKey);
      return pk.asymmetricKeyType === 'ed25519' && !k.publicKey.includes('PRIVATE KEY');
    } catch {
      return false;
    }
  });
}
export function verifySignature(root, model, input, now = Date.now()) {
  let trust;
  try {
    trust = loadTrust(root);
  } catch {
    return ['trust file unreadable or unsafe'];
  }
  if (trust === undefined)
    return input?.signature === undefined ? [] : ['signed evidence requires trust configuration'];
  if (!validTrust(trust)) return ['invalid trust configuration'];
  const sig = input?.signature;
  if (
    !keysExactly(sig, ['algorithm', 'keyId', 'issuedAt', 'value']) ||
    sig.algorithm !== 'ed25519' ||
    !id(sig.keyId) ||
    !Number.isSafeInteger(sig.issuedAt) ||
    typeof sig.value !== 'string' ||
    !/^[A-Za-z0-9+/]{86}==$/.test(sig.value)
  )
    return ['valid evidence signature required'];
  const k = trust.keys.find((x) => x.id === sig.keyId);
  if (!k || k.revoked) return ['signing key unknown or revoked'];
  if (
    !Number.isSafeInteger(now) ||
    sig.issuedAt > now ||
    now - sig.issuedAt > trust.maxAgeMs ||
    sig.issuedAt < k.validFrom ||
    sig.issuedAt >= k.validUntil ||
    now >= k.validUntil
  )
    return ['signature expired or outside key validity'];
  let modelDigest;
  try {
    modelDigest = digest(model);
  } catch {
    return ['invalid model'];
  }
  if (
    trust.project !== model?.project ||
    input?.project !== trust.project ||
    input?.collector !== k.collector ||
    input?.digest !== modelDigest
  )
    return ['signature scope mismatch'];
  if (!Array.isArray(input.stages) || !input.stages.length || !Array.isArray(model?.stages))
    return ['signature stage scope invalid'];
  const observed = input.stages.map((s) => s?.stage),
    expected = model.stages.map((s) => s?.id);
  if (
    new Set(observed).size !== observed.length ||
    observed.length !== expected.length ||
    expected.some((s) => !observed.includes(s)) ||
    observed.some((s) => !k.stages.includes(s))
  )
    return ['signature stage scope invalid'];
  if (
    input.stages.some(
      (s) =>
        !Number.isSafeInteger(s.observedAt) ||
        s.observedAt > sig.issuedAt ||
        sig.issuedAt - s.observedAt > trust.maxAgeMs ||
        now - s.observedAt > trust.maxAgeMs,
    )
  )
    return ['signature observation stale or future'];
  try {
    const { signature, ...body } = input;
    if (
      !verify(
        null,
        message(body, sig.keyId, sig.issuedAt),
        createPublicKey(k.publicKey),
        Buffer.from(sig.value, 'base64'),
      )
    )
      return ['signature verification failed'];
  } catch {
    return ['signature verification failed'];
  }
  return [];
}
