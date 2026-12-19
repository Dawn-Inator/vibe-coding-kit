// Trusted local execution only. The caller supplies a canonical state directory
// outside the checkout and complete, stable input/dependency/tool fingerprints.
// A MAC detects damaged or fabricated receipts, not a hostile process with the
// same OS account. Only opt in deterministic checks with non-sensitive output.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

const maxOutput = 64 * 1024;
const maxReceipt = maxOutput * 6 + 1024; // including escaped JSON control characters
const capacity = 256;
const isSha = s => typeof s === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s) && !/^0+$/.test(s);
const isDigest = s => isSha(s) && s.length === 64;
const validLabel = s => typeof s === 'string' && s.trim() !== '';
const mac = (key, data) => createHmac('sha256', key).update(data).digest();

function privateFile(stat) {
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o077))
    throw new Error('Unsafe evidence file');
}

function read(path, limit) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    privateFile(stat);
    if (stat.size > limit) throw new Error('Oversized evidence');
    return readFileSync(file);
  } finally { closeSync(file); }
}

function storage(root) {
  if (!process.getuid || !constants.O_NOFOLLOW || !isAbsolute(root) || resolve(root) !== root ||
      realpathSync(root) !== root) throw new Error('Unsafe evidence root');
  const base = lstatSync(root);
  if (!base.isDirectory() || base.uid !== process.getuid() || (base.mode & 0o022))
    throw new Error('Unsafe evidence root');
  const dir = join(root, 'candidate-evidence-v1');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077))
    throw new Error('Unsafe evidence directory');
  const file = join(dir, 'key');
  if (!lstatSync(file, { throwIfNoEntry: false })) {
    try { writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  // A concurrent key creator may still be writing. In that case execute fresh.
  const secret = read(file, 32);
  if (secret.length !== 32) throw new Error('Invalid evidence key');
  return { dir, secret };
}

function lookup(path, secret, key, ttlMs) {
  const raw = read(path, maxReceipt);
  if (raw.length < 32 || !timingSafeEqual(raw.subarray(0, 32), mac(secret, raw.subarray(32))))
    throw new Error('Invalid evidence signature');
  const record = JSON.parse(raw.subarray(32).toString('utf8'));
  const age = Date.now() - record.at;
  if (record.key !== key || !isSha(record.originSha) || !Number.isSafeInteger(record.at) ||
      age < 0 || age >= ttlMs || typeof record.stdout !== 'string' || Buffer.byteLength(record.stdout) > maxOutput)
    throw new Error('Invalid or expired evidence');
  return record;
}

function prune(dir) {
  const entries = [];
  for (const name of readdirSync(dir)) {
    if (!/^(?:[a-f0-9]{64}\.pass|[a-f0-9-]{36}\.tmp)$/.test(name)) continue;
    const path = join(dir, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1) continue;
    if (name.endsWith('.tmp')) {
      if (Date.now() - stat.mtimeMs > 3600000) unlinkSync(path);
    } else entries.push({ path, time: stat.mtimeMs });
  }
  for (const { path } of entries.sort((a, b) => b.time - a.time).slice(capacity)) unlinkSync(path);
}

function publish({ dir, secret }, key, originSha, stdout, at, ttlMs) {
  const data = Buffer.from(JSON.stringify({ key, originSha, stdout, at }));
  const path = join(dir, key + '.pass');
  const tmp = join(dir, randomUUID() + '.tmp');
  // Serialize only publication for this key. No process holds this lock while
  // running checks. A busy or abandoned lock costs a miss, never a pass.
  const lock = path + '.writing';
  const fd = openSync(lock, 'wx', 0o600);
  try {
    if (Date.now() < at || Date.now() - at >= ttlMs) return;
    const existing = lstatSync(path, { throwIfNoEntry: false });
    if (existing) {
      privateFile(existing);
      // A delayed callback may arrive after a fresh success from another run.
      try { lookup(path, secret, key, ttlMs); return; }
      catch { /* Replace only invalid or expired receipts. */ }
    }
    writeFileSync(tmp, Buffer.concat([mac(secret, data), data]), { flag: 'wx', mode: 0o600, flush: true });
    try { renameSync(tmp, path); }
    catch (error) { unlinkSync(tmp); throw error; }
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
  prune(dir);
}

// Optional defer(commit) receives a one-shot callback. Drop it on a failed
// enclosing suite or snapshot check. No provisional success is visible on disk.
export function createCandidateEvidence({ stateDir, project, trustDomain, ttlMs, defer }) {
  if (defer !== undefined && typeof defer !== 'function') throw new TypeError('Expected defer callback');
  return Object.freeze({
    run(context, execute) {
      const { candidateSha, policyDigest, inputDigest, environmentDigest, dependencyDigest, taskDigest } = context ?? {};
      const digests = [policyDigest, inputDigest, environmentDigest, dependencyDigest, taskDigest];
      let evidenceKey = null, cache, invalidated = false;
      if (validLabel(project) && validLabel(trustDomain) && isSha(candidateSha) &&
          Number.isSafeInteger(ttlMs) && ttlMs > 0 && digests.every(isDigest)) {
        evidenceKey = createHash('sha256').update(JSON.stringify([1, project, trustDomain, ttlMs, ...digests])).digest('hex');
        try {
          cache = storage(stateDir);
          const path = join(cache.dir, evidenceKey + '.pass');
          if (lstatSync(path, { throwIfNoEntry: false })) {
            const record = lookup(path, cache.secret, evidenceKey, ttlMs);
            return { status: 0, stdout: record.stdout, stderr: '', signal: null, reused: true,
              originSha: record.originSha, evidenceKey, invalidated: false };
          }
        } catch { invalidated = true; }
      }
      const at = Date.now();
      const result = execute(); // Never catch, replay, or downgrade execution errors.
      if (!result || typeof result !== 'object' || typeof result.then === 'function')
        throw new TypeError('Expected synchronous candidate execution result');
      if (cache && result.status === 0 && result.signal == null && result.error == null &&
          typeof result.stdout === 'string' && result.stderr === '' && Buffer.byteLength(result.stdout) <= maxOutput) {
        const stdout = result.stdout;
        let used = false;
        const commit = () => {
          if (used) return;
          used = true;
          try {
            // Revalidate directory/key after running the check.
            const current = storage(stateDir);
            if (current.secret.equals(cache.secret)) publish(current, evidenceKey, candidateSha, stdout, at, ttlMs);
          } catch { /* Storage is optional. Preserve the real command outcome. */ }
        };
        if (defer) defer(commit);
        else commit();
      }
      return { ...result, reused: false, originSha: candidateSha, evidenceKey, invalidated };
    },
  });
}
