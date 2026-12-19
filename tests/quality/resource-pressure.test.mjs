import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireResources, acquireResourcesSync } from '../../src/quality/resource-pool.mjs';

const limits = { worker: 2, heavy: 2, race: 1, web: 1 };
const race = { worker: 1, heavy: 1, race: 1 };
const web = { worker: 1, heavy: 1, web: 1 };
const light = { worker: 1 };
const timeout = { code: 'ETIMEDOUT' };
const high = { pressureResource: 'heavy', pressure: () => 'high' };
function setup(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pressure-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const take = (needs, opts) => acquireResourcesSync(dir, limits, needs, { timeoutMs: 0, ...opts });
  return { dir, take };
}

test('a waiting heavy ticket permits bounded light backfill and retains its reservation through recovery', async t => {
  const { dir, take } = setup(t);
  const owner = take(race);
  let recovered = false;
  const waiting = acquireResources(dir, limits, web, {
    ...high, pressure: () => recovered ? 'normal' : 'high', timeoutMs: 30000,
  });
  assert.throws(() => take(web), timeout);
  for (let i = 0; i < 8; i++) take(light).release();
  assert.throws(() => take(light), timeout);
  recovered = true;
  const second = await waiting;
  assert.equal(second.pressureLimited, true);
  assert.throws(() => take(light), timeout);
  owner.release();
  take(race).release();
  second.release();
});

test('a static peer in a different process observes only the reduced heavy limit', t => {
  const { dir, take } = setup(t);
  const owner = take(race, high);
  const url = new URL('../../src/quality/resource-pool.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { acquireResourcesSync } from ${JSON.stringify(url)};
    const take = req => acquireResourcesSync(process.argv[1], {worker:4, heavy:4}, req, {timeoutMs:0});
    assert.throws(() => take({worker:1, heavy:1}), {code:'ETIMEDOUT'});
    const light = take({worker:1});
    assert.throws(() => take({worker:1}), {code:'ETIMEDOUT'});
    light.release();
  `, dir], { timeout: 30000, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  owner.release();
  take(web).release();
});

test('invalid pressure targets fail before admission, unavailable probes constrain only heavy work', t => {
  const { take } = setup(t);
  for (const pressureResource of [null, {}, 'missing', 'web', 'toString'])
    assert.throws(() => take(race, { ...high, pressureResource }), TypeError);
  assert.throws(() => take(race, { pressureResource: 'heavy' }), TypeError);
  assert.throws(() => take({ heavy: 2 }, high), TypeError);
  for (const pressure of [() => 'unknown', () => { throw Error(); }, async () => 'normal']) {
    const owner = take(web, { ...high, pressure });
    assert.equal(owner.pressureLimited, true);
    take(light).release();
    assert.throws(() => take(race), timeout);
    owner.release();
  }
  const owner = take(web, { ...high, pressure: () => 'normal' });
  assert.throws(() => take(web), timeout);
  take(race).release();
  owner.release();
});
