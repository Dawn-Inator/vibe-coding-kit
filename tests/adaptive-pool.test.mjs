import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { acquireResources, acquireResourcesSync } from '../src/quality/resource-pool.mjs';

const caps = { candidate: 2 }, one = { candidate: 1 };
const timeout = { code: 'ETIMEDOUT' };
const high = () => 'high', normal = () => 'normal';

function setup(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'adaptive-pool-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, take: pressure => acquireResourcesSync(dir, caps, one, { timeoutMs: 0, pressure }) };
}

test('pressure serializes new candidates even when a probe fails', t => {
  const { take } = setup(t);
  const first = take(normal);
  assert.equal(first.pressureLimited, false);
  for (const probe of [high, () => 'unknown', () => undefined, () => { throw Error(); }, async () => 'normal'])
    assert.throws(() => take(probe), timeout);
  const second = take(normal);
  assert.equal(second.pressureLimited, false);
  assert.throws(() => take(normal), timeout);
  first.release();
  assert.throws(() => take(high), timeout);
  second.release();
  take(() => 'unknown').release();
});

test('mixed versions: a pressured owner binds static clients until release', t => {
  const { dir, take } = setup(t);
  for (const probe of [high, () => 'unknown']) {
    const owner = take(probe);
    assert.equal(owner.pressureLimited, true);
    assert.throws(() => take(normal), timeout);
    assert.throws(() => acquireResourcesSync(dir, { candidate: 4 }, one, { timeoutMs: 0 }), timeout);
    owner.release();
    const staticOwner = take();
    take(normal).release();
    staticOwner.release();
  }
});

test('waiting candidate resamples outside the transaction and keeps its FIFO place through recovery', async t => {
  const { dir, take } = setup(t);
  const owner = take();
  let samples = 0;
  const waiting = acquireResources(dir, caps, one, { timeoutMs: 10000, pressure() {
    samples++;
    acquireResourcesSync(dir, { web: 1 }, { web: 1 }, { timeoutMs: 0 }).release();
    return samples === 1 ? 'high' : 'normal';
  } });
  assert.throws(() => take(), timeout);
  const recovered = await waiting;
  assert.equal(samples, 2);
  assert.ok(recovered.waitMs >= 500);
  assert.equal(recovered.pressureLimited, true);
  assert.throws(() => take(), timeout);
  owner.release();
  take().release();
  recovered.release();
});

test('sync probe in another process respects a live static ticket and recovers without eviction', t => {
  const { dir, take } = setup(t);
  const owner = take();
  const source = new URL('../src/quality/resource-pool.mjs', import.meta.url);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { acquireResourcesSync } from ${JSON.stringify(source.href)};
    import assert from 'node:assert/strict';
    let samples = 0;
    const lease = acquireResourcesSync(process.argv[1], {candidate:2}, {candidate:1}, {
      pressure: () => ++samples === 1 ? 'unknown' : 'normal', timeoutMs: 10000,
    });
    assert.equal(lease.pressureLimited, true);
    assert.equal(samples, 2);
    lease.release();
  `, dir], { encoding: 'utf8', timeout: 20000 });
  assert.equal(child.status, 0, child.stderr);
  assert.throws(() => take(high), timeout);
  owner.release();
});

test('invalid requests fail before admission and cancelled probes leave no tickets', async t => {
  const { dir, take } = setup(t);
  assert.throws(() => take(true), TypeError);
  for (const req of [{ candidate: 2 }, { candidate: 1, worker: 1 }, { worker: 1 }])
    assert.throws(() => acquireResourcesSync(dir, { ...caps, worker: 1 }, req, { pressure: normal }), TypeError);
  const controller = new AbortController();
  await assert.rejects(acquireResources(dir, caps, one, {
    timeoutMs: 0, signal: controller.signal, pressure: () => controller.abort(),
  }), { name: 'AbortError' });
  const owner = take();
  const abort = new AbortController();
  const pending = acquireResources(dir, caps, one, { signal: abort.signal, pressure: high });
  abort.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  take(normal).release();
  owner.release();
});

test('one-slot static owner remains binding even with normal pressure', t => {
  const { dir, take } = setup(t);
  const owner = acquireResourcesSync(dir, one, one);
  assert.throws(() => take(normal), timeout);
  owner.release();
  take(high).release();
});
