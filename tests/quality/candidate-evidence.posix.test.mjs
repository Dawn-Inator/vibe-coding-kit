// platform-gate: posix-only
import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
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
  const options = { stateDir, project: 'demo', trustDomain: 'host', ttlMs: 60000 };
  const dir = join(stateDir, 'candidate-evidence-v1');
  return { dir, options, cache: createCandidateEvidence(options) };
}

test('durable reuse binds all digests and exposes original provenance, not caller fields', t => {
  const { cache, options, dir } = fixture(t);
  const first = cache.run(context, () => ({ ...clean(), reused: true, secret: 'omit' }));
  assert.equal(first.reused, false);
  const next = { ...context, candidateSha: '2'.repeat(40) };
  const hit = createCandidateEvidence(options).run(next, () => assert.fail('unexpected execution'));
  assert.equal(hit.reused, true);
  assert.equal(hit.stdout, 'pass');
  assert.equal(hit.secret, undefined);
  assert.equal(hit.originSha, context.candidateSha);
  const path = join(dir, first.evidenceKey + '.pass');
  assert.equal(readFileSync(path).includes('omit'), false);
  for (const file of [dir, join(dir, 'key'), path]) assert.equal(statSync(file).mode & 0o077, 0);
  for (const field of Object.keys(context).filter(k => k !== 'candidateSha')) {
    assert.equal(cache.run({ ...next, [field]: 'b'.repeat(64) }, clean).reused, false);
  }
  for (const change of [{ project: 'other' }, { trustDomain: 'other' }, { ttlMs: 2000 }]) {
    assert.equal(createCandidateEvidence({ ...options, ...change }).run(context, clean).reused, false);
  }
});

test('expired, future, swapped and altered receipts force execution', t => {
  const { cache, dir } = fixture(t);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const first = cache.run(context, clean);
  const path = join(dir, first.evidenceKey + '.pass');
  const other = cache.run({ ...context, taskDigest: 'd'.repeat(64) }, clean);
  const original = readFileSync(path);
  for (const data of [Buffer.from('fake'), Buffer.concat([original, Buffer.from(' ')]),
    readFileSync(join(dir, other.evidenceKey + '.pass'))]) {
    writeFileSync(path, data);
    assert.equal(cache.run(context, clean).invalidated, true);
  }
  for (const offset of [60000, -1]) {
    Date.now.mock.mockImplementation(() => now + offset);
    const result = cache.run(context, () => ({ status: 1 }));
    assert.equal(result.status, 1);
    assert.equal(result.invalidated, true);
  }
});

test('unsafe links and permissions neither authorize reuse nor modify targets', t => {
  for (const field of ['key', 'record', 'directory', 'root', 'hardlink', 'permissions']) {
    const { options, cache, dir } = fixture(t);
    const first = cache.run(context, clean);
    const file = join(dir, first.evidenceKey + '.pass');
    const target = join(options.stateDir, 'target');
    if (field === 'permissions') chmodSync(dir, 0o755);
    else if (field === 'hardlink') linkSync(file, target);
    else if (field === 'root') {
      symlinkSync(options.stateDir, target);
      options.stateDir = target;
    } else if (field === 'directory') {
      rmSync(dir, { recursive: true });
      mkdirSync(target, { mode: 0o700 });
      symlinkSync(target, dir);
    } else {
      const victim = field === 'key' ? join(dir, 'key') : file;
      writeFileSync(target, readFileSync(victim), { mode: 0o600 });
      unlinkSync(victim);
      symlinkSync(target, victim);
    }
    const result = createCandidateEvidence(options).run(context, () => ({ ...clean(), stdout: 'again' }));
    assert.equal(result.reused, false, field);
    if (field === 'directory') assert.deepEqual(readdirSync(target), []);
    if (['record', 'hardlink'].includes(field)) assert.equal(readFileSync(target).includes('again'), false);
  }
});

test('concurrent processes publish whole receipts and survive restarts', async t => {
  const { cache, options } = fixture(t);
  const module = new URL('../../src/quality/candidate-evidence.mjs', import.meta.url);
  const code = `
    import {createCandidateEvidence} from '${module.href}';
    const cache = createCandidateEvidence(${JSON.stringify(options)});
    const result = cache.run(${JSON.stringify(context)}, () => ({status:0,stdout:'ok',stderr:''}));
    if (result.stdout !== 'ok') process.exitCode=1;
  `;
  await Promise.all(Array.from({ length: 5 }, () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code])));
  assert.equal(cache.run(context, clean).stdout, 'ok');
});

test('retention bounds only owned receipts', t => {
  const { cache, dir } = fixture(t);
  cache.run(context, clean);
  writeFileSync(join(dir, 'other'), 'preserve');
  for (let i = 1; i <= 260; i++) writeFileSync(join(dir, i.toString(16).padStart(64, '0') + '.pass'), 'dummy');
  cache.run({ ...context, taskDigest: 'f'.repeat(64) }, clean);
  assert.equal(readdirSync(dir).filter(x => x.endsWith('.pass')).length, 256);
  assert.equal(readFileSync(join(dir, 'other'), 'utf8'), 'preserve');
});

test('deferred passes remain private until committed and cannot overwrite newer success', t => {
  const { options, cache } = fixture(t);
  const pending = [];
  const staged = createCandidateEvidence({ ...options, defer: commit => pending.push(commit) });
  const old = clean();
  staged.run(context, () => old);
  old.stdout = 'mutated';
  const next = { ...context, candidateSha: '3'.repeat(40) };
  assert.equal(staged.run(next, () => ({ ...clean(), stdout: 'newer' })).reused, false);
  assert.equal(pending.length, 2);
  pending[1]();
  pending[0]();
  const result = cache.run(context, () => assert.fail('expected hit'));
  assert.equal(result.stdout, 'newer');
  assert.equal(result.originSha, next.candidateSha);
  const other = { ...context, environmentDigest: 'e'.repeat(64) };
  staged.run(other, () => ({ status: 0, stderr: '', stdout: '', signal: 'SIGKILL' }));
  assert.equal(pending.length, 2);
});

test('deferred publication preserves original TTL and snapshots output', t => {
  const { options, cache } = fixture(t);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let publish;
  const staged = createCandidateEvidence({ ...options, defer: commit => { publish = commit; } });
  const value = clean();
  staged.run(context, () => value);
  value.stdout = 'changed after completion';
  Date.now.mock.mockImplementation(() => now + 59000);
  publish();
  assert.equal(cache.run(context, () => assert.fail()).stdout, 'pass');
  Date.now.mock.mockImplementation(() => now + 60000);
  assert.equal(cache.run(context, () => ({ status: 1 })).invalidated, true);
  staged.run(context, clean);
  Date.now.mock.mockImplementation(() => now + 120001);
  publish();
  assert.equal(cache.run(context, clean).reused, false);
});
