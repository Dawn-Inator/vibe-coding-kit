import assert from 'node:assert/strict';
import test from 'node:test';
import { createVerificationPressure } from '../../src/quality/verification-pressure.mjs';

test('construction validates and snapshots thresholds without probing', () => {
  const paths = [];
  const options = { minFreeDiskGiB: 25 };
  const read = createVerificationPressure('state', options, {
    history(dir) { paths.push(dir); return false; },
    sample(dir, limits) {
      paths.push(dir, limits.minFreeDiskGiB);
      return 'normal';
    },
  });
  options.minFreeDiskGiB = 0;
  assert.deepEqual(paths, []);
  assert.equal(read(), 'normal');
  assert.deepEqual(paths, ['state', 'state', 25]);
  assert.throws(() => createVerificationPressure('state', { minFreeMemoryRatio: 2 }), TypeError);
  assert.throws(() => createVerificationPressure(''), TypeError);
});

test('waiting commands can recover without a host probe on each poll', () => {
  let clock = 0, hosts = 0, scans = 0;
  const read = createVerificationPressure('state', {}, {
    now: () => clock,
    history: () => { scans++; return false; },
    sample: () => ++hosts === 1 ? 'high' : 'normal',
  });
  assert.equal(read(), 'high');
  clock = 999;
  assert.equal(read(), 'high');
  clock = 1000;
  assert.equal(read(), 'normal');
  assert.deepEqual([hosts, scans], [2, 1]);
});

test('history suppresses host work while congested and refreshes during a long wait', () => {
  let clock = 0, hosts = 0, scans = 0;
  const read = createVerificationPressure('state', {}, {
    now: () => clock,
    history: () => ++scans === 2,
    sample: () => { hosts++; return 'normal'; },
  });
  assert.equal(read(), 'normal');
  clock = 60000;
  assert.equal(read(), 'high');
  clock = 119999;
  assert.equal(read(), 'high');
  assert.deepEqual([hosts, scans], [1, 2]);
  clock = 120000;
  assert.equal(read(), 'normal');
  assert.deepEqual([hosts, scans], [2, 3]);
});

test('invalid or failed live probes stay conservative and expire even when history fails', () => {
  let clock = 0, calls = 0;
  const read = createVerificationPressure('state', {}, {
    now: () => clock,
    history() { throw Error('no history'); },
    sample() {
      if (++calls === 1) throw Error('unavailable');
      return calls === 2 ? null : 'normal';
    },
  });
  assert.equal(read(), 'unknown');
  assert.equal(read(), 'unknown');
  clock = 1000;
  assert.equal(read(), 'unknown');
  clock = 2000;
  assert.equal(read(), 'normal');
});
