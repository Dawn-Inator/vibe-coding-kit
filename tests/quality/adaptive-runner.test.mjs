import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { after, test } from 'node:test';
import { createResourceRunner } from '../../src/quality/resource-runner.mjs';
import { isolatedFixtureGitEnv } from '../support/isolated-git-env.mjs';
import { cleanupTempDirs, mkdtempTracked } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);
const limits = { worker: 2, heavy: 2, web: 1, race: 1 };
const race = { worker: 1, heavy: 1, race: 1 };
const web = { worker: 1, heavy: 1, web: 1 };
const light = { worker: 1 };
const timeout = { code: 'ETIMEDOUT' };
const idle = { sampled: 0, limited: 0 };

function checkout() {
  const root = realpathSync(mkdtempTracked('kit-adaptive-runner-'));
  execFileSync('git', ['init', '-q'], { cwd: root, env: isolatedFixtureGitEnv() });
  return root;
}

test('pressure options must select a configured capacity and supply a probe', () => {
  const root = checkout();
  const pressure = () => 'normal';
  for (const options of [{ pressure }, { pressureResource: 'heavy' },
    { pressureResource: 'heavy', pressure: true }, { pressureResource: 'missing', pressure },
    { pressureResource: 'toString', pressure }, { pressureResource: null, pressure }])
    assert.throws(() => createResourceRunner(root, limits, options), /pressure resource/);
  for (const heavy of [0, 1.5, '2', NaN]) {
    assert.throws(() => createResourceRunner(root, { heavy }, { pressureResource: 'heavy', pressure }),
      /pressure resource/);
  }
});

test('heavy admission serializes only under pressure and preserves light capacity', () => {
  const root = checkout();
  let probes = 0, signal = 'high';
  const make = () => createResourceRunner(root, limits, {
    timeoutMs: 0, pressureResource: 'heavy', pressure: () => { probes++; return signal; },
  });
  const a = make(), b = make();
  const runWeb = () => b.runSync(web, () => 7);
  a.runSync(light, () => b.runSync(light, () => {}));
  assert.equal(probes, 0);
  assert.throws(() => a.runSync(race, () => {
    b.runSync(light, () => assert.throws(() => a.runSync(light, () => {}), timeout));
    assert.equal(probes, 1);
    signal = 'normal';
    assert.throws(runWeb, timeout);
    assert.deepEqual(b.pressureStats(), idle);
    throw new Error('failed gate');
  }), /failed gate/);
  assert.deepEqual(a.pressureStats(), { sampled: 1, limited: 1 });
  assert.equal(a.runSync(race, runWeb), 7);
  assert.deepEqual(a.pressureStats(), { sampled: 2, limited: 1 });
  assert.deepEqual(b.pressureStats(), { sampled: 1, limited: 0 });
  assert.deepEqual(Object.keys(a.stats()).sort(),
    ['resourceMaxWaitMs', 'resourceRequests', 'resourceRunMs', 'resourceWaitMs']);
  assert.equal(a.stats().resourceRequests, 3);
  assert.equal(b.stats().resourceRequests, 3);
});

test('probe failure stays conservative until a provisional operation settles', async () => {
  const root = checkout();
  const owner = createResourceRunner(root, limits, {
    pressureResource: 'heavy', pressure: () => { throw Error('no sample'); },
  });
  const peer = createResourceRunner(root, limits, { timeoutMs: 0 });
  let settle;
  assert.throws(() => owner.runSync(web, () => new Promise(resolve => { settle = resolve; })), /synchronous/);
  assert.deepEqual(owner.pressureStats(), { sampled: 1, limited: 1 });
  assert.throws(() => peer.runSync(race, () => {}), timeout);
  peer.runSync(light, () => {});
  settle();
  await Promise.resolve();
  peer.runSync(race, () => {});
  assert.deepEqual(peer.pressureStats(), idle);
});

test('one-slot resources never sample or inflate adaptive counters', () => {
  let calls = 0;
  const fixed = createResourceRunner(checkout(), { ...limits, heavy: 1 }, {
    pressureResource: 'heavy', pressure: () => { calls++; return 'high'; },
  });
  fixed.runSync(race, () => {});
  assert.equal(calls, 0);
  assert.deepEqual(fixed.pressureStats(), idle);
});
