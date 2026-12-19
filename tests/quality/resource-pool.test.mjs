import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs, { linkSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireResources, acquireResourcesSync } from '../../src/quality/resource-pool.mjs';

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'resource-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const caps = { worker: 2, race: 1, web: 1 };
const race = { worker: 1, race: 1 };
const web = { worker: 1, web: 1 };
const now = { timeoutMs: 0 };
const timeout = { code: 'ETIMEDOUT' };

test('all-or-none requests, idempotent release and conservative live limits', t => {
  const dir = fixture(t);
  const a = acquireResourcesSync(dir, caps, race);
  assert.throws(() => acquireResourcesSync(dir, { race: 5 }, { race: 1 }, now), timeout);
  assert.throws(() => acquireResourcesSync(dir, caps, { worker: 2, web: 1 }, now), timeout);
  const b = acquireResourcesSync(dir, caps, web, now);
  assert.ok(Number.isInteger(b.waitMs) && b.waitMs >= 0);
  a.release();
  a.release();
  assert.throws(() => acquireResourcesSync(dir, caps, web, now), timeout);
  b.release();
  acquireResourcesSync(dir, caps, { worker: 2 }, now).release();
});

test('backfill cannot starve a waiter, unrelated lanes remain available', async t => {
  const dir = fixture(t);
  const holder = acquireResourcesSync(dir, caps, race);
  const waiting = acquireResources(dir, caps, race, { timeoutMs: 5000 });
  for (let i = 0; i < 8; i++) acquireResourcesSync(dir, caps, web, now).release();
  assert.throws(() => acquireResourcesSync(dir, caps, web, now), timeout);
  acquireResourcesSync(dir, { candidate: 2 }, { candidate: 1 }, now).release();
  holder.release();
  assert.throws(() => acquireResourcesSync(dir, caps, race, now), timeout);
  const lease = await waiting;
  lease.release();
});

test('older multi-slot demand reserves a shared bottleneck until cancelled or timed out', async t => {
  const dir = fixture(t);
  const holder = acquireResourcesSync(dir, caps, race);
  const abort = new AbortController();
  const waiting = acquireResources(dir, caps, { worker: 2 }, { signal: abort.signal });
  assert.throws(() => acquireResourcesSync(dir, caps, web, now), timeout);
  abort.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  await assert.rejects(acquireResources(dir, caps, race, { timeoutMs: 20 }), timeout);
  acquireResourcesSync(dir, caps, web, now).release();
  holder.release();
  assert.throws(() => acquireResourcesSync(dir, caps, web, { signal: abort.signal }), { name: 'AbortError' });
});

test('a child process holds capacity across connections until release or verified process death',
  { timeout: 30000 }, async t => {
    const dir = fixture(t);
    const source = new URL('../../src/quality/resource-pool.mjs', import.meta.url).href;
    for (const crash of [false, true]) {
      const child = spawn(process.execPath, ['--input-type=module', '-e', `
        import { acquireResourcesSync } from ${JSON.stringify(source)};
        const lease = acquireResourcesSync(process.argv[1], {race:1}, {race:1});
        process.stdin.once('data', () => { lease.release(); process.exit(0); });
        console.log('ready');
      `, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
      const exited = once(child, 'exit');
      try {
        const ready = await Promise.race([once(child.stdout, 'data'), exited]);
        assert.equal(String(ready[0]).trim(), 'ready');
        assert.throws(() => acquireResourcesSync(dir, caps, race, { timeoutMs: 40 }), timeout);
        const waiting = acquireResources(dir, caps, race, { timeoutMs: 5000 });
        if (crash) child.kill('SIGKILL');
        else child.stdin.end('release');
        await exited;
        (await waiting).release();
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await exited;
      }
    }
  });

test('invalid maps and unsafe shared storage cannot grant leases', t => {
  const dir = fixture(t);
  for (const req of [{}, [], null, { worker: 0 }, { race: 2 }, { race: 0.5 }, { race: NaN },
    { missing: 1 }, { '../escape': 1 }, { get race() { return 1; } }])
    assert.throws(() => acquireResourcesSync(dir, caps, req));
  for (const timeoutMs of [-1, Infinity, 1.5]) assert.throws(() => acquireResourcesSync(dir, caps, race, { timeoutMs }));
  const path = join(dir, 'verification-resources.sqlite');
  writeFileSync(path, '');
  linkSync(path, join(dir, 'other'));
  assert.throws(() => acquireResourcesSync(dir, caps, race), /Unsafe/);
});

test('only a trusted unlinked rollback journal gets one fresh check', t => {
  const dir = fixture(t);
  const path = join(dir, 'verification-resources.sqlite');
  const original = fs.lstatSync;
  const gone = { isFile: () => true, uid: process.getuid?.(), mode: 0o100644, nlink: 0 };
  function check(suffix, snapshots, success = false) {
    const pending = [...snapshots];
    let count = 0;
    fs.lstatSync = (name, ...args) => {
      if (name !== path + suffix) return original(name, ...args);
      count++;
      return pending.shift();
    };
    syncBuiltinESMExports();
    let lease;
    try {
      const take = () => acquireResourcesSync(dir, caps, race);
      if (success) lease = take();
      else assert.throws(take, /Unsafe resource pool database/);
      assert.equal(count, snapshots.length);
    } finally {
      fs.lstatSync = original;
      syncBuiltinESMExports();
      lease?.release();
    }
  }
  check('-journal', [gone, undefined], true);
  check('-journal', [gone, { ...gone, nlink: 1 }], true);
  check('-journal', [gone, gone]);
  for (const suffix of ['', '-wal', '-shm']) check(suffix, [gone]);
  const unsafe = [{ ...gone, nlink: 2 }, { ...gone, isFile: () => false }];
  if (process.getuid) unsafe.push({ ...gone, uid: gone.uid + 1 }, { ...gone, mode: 0o100666 });
  for (const stat of unsafe) {
    check('-journal', [stat]);
    check('-journal', [gone, stat]);
  }
});

test('concurrent SQLite journal creation and removal keep valid leases usable', async t => {
  const dir = fixture(t);
  const source = new URL('../../src/quality/resource-pool.mjs', import.meta.url).href;
  const children = Array.from({ length: 4 }, () => spawn(process.execPath, ['--input-type=module', '-e', `
    import { acquireResourcesSync } from ${JSON.stringify(source)};
    for (let i = 0; i < 24; i++)
      acquireResourcesSync(process.argv[1], {worker:4}, {worker:1}, {timeoutMs:30000}).release();
  `, dir], { stdio: ['ignore', 'ignore', 'inherit'] }));
  const exits = await Promise.all(children.map(child => once(child, 'exit')));
  for (const [code] of exits) assert.equal(code, 0);
  acquireResourcesSync(dir, {worker:4}, {worker:4}, now).release();
});
