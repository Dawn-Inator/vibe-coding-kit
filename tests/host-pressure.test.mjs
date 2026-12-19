import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleHostPressure, validatePressureOptions } from '../src/quality/host-pressure.mjs';

const sample = (host, options) => sampleHostPressure('/pool', options, host);
function linux() {
  return {
    platform: 'linux',
    os: { availableParallelism: () => 4, loadavg: () => [5, 10, 15] },
    read: () => 'MemTotal:  10000 kB\nMemFree:  1 kB\nMemAvailable:  500 kB\n',
    statfs: () => ({ bsize: 4096n, bavail: 1310720n }),
  };
}

test('pressure thresholds are strict own data fields with immutable defaults', () => {
  assert.deepEqual(validatePressureOptions(), { maxLoadPerCpu: 1.5, minFreeMemoryRatio: 0.05, minFreeDiskGiB: 5 });
  assert.ok(Object.isFrozen(validatePressureOptions()));
  for (const bad of [null, 1, false, [], new Date(), { load: 1 }, { maxLoadPerCpu: 0 },
    { maxLoadPerCpu: '1' }, { minFreeMemoryRatio: 1.01 }, { minFreeDiskGiB: -1 },
    { minFreeDiskGiB: NaN }, { maxLoadPerCpu: Infinity }, { minFreeMemoryRatio: undefined },
    { [Symbol()]: 1 }, Object.create({ maxLoadPerCpu: 1 }), JSON.parse('{"__proto__":1}'),
    { get maxLoadPerCpu() { throw new Error('unexpected getter'); } }])
    assert.throws(() => sample(linux(), bad), TypeError);
});

test('one-minute load per CPU, available memory and disk thresholds are independent', () => {
  const host = linux();
  assert.equal(sample(host), 'normal');
  assert.equal(sample(host, { maxLoadPerCpu: 1.25 }), 'high');
  assert.equal(sample(host, { minFreeMemoryRatio: 0.051 }), 'high');
  assert.equal(sample(host, { minFreeDiskGiB: 5.01 }), 'high');
  host.os.loadavg = () => [6, 0, 0];
  assert.equal(sample(host), 'high');
});

test('missing and invalid samples never report normal', () => {
  for (const override of [
    { read: () => 'MemTotal: 1 kB' }, { read: () => 'MemTotal: 1 kB\nMemAvailable: 2 kB' },
    { statfs: () => ({ bsize: 0n, bavail: 42n }) }, { statfs: () => { throw new Error('disk'); } },
    { os: { ...linux().os, availableParallelism: () => 0 } }, { os: { ...linux().os, loadavg: () => [NaN] } },
  ]) assert.equal(sample({ ...linux(), ...override }), 'unknown');
  assert.equal(sampleHostPressure(import.meta.filename + "/missing", { maxLoadPerCpu: Number.MAX_VALUE }), 'unknown');
});

test('macOS uses bounded query with fixed locale and fails conservatively', () => {
  let called;
  const host = { ...linux(), platform: 'darwin', exec(...args) {
    called = args;
    return 'The system has ...\nSystem-wide memory free percentage: 5%\n';
  } };
  assert.equal(sample(host), 'normal');
  assert.equal(called[0], '/usr/bin/memory_pressure');
  assert.deepEqual(called[1], ['-Q']);
  assert.equal(called[2].env.LC_ALL, 'C');
  assert.equal(called[2].timeout, 1000);
  assert.equal(sample(host, { minFreeMemoryRatio: 0.1 }), 'high');
  host.exec = () => 'unrecognized 90%';
  assert.equal(sample(host), 'unknown');
  host.exec = () => { throw new Error('timeout'); };
  assert.equal(sample(host), 'unknown');
});

test('Windows uses CPU time deltas, never the zero load average', () => {
  let user = 10, idle = 10;
  const host = { ...linux(), platform: 'win32', os: {
    freemem: () => 50, totalmem: () => 100,
    cpus: () => [{ times: { user, nice: 0, sys: 0, idle, irq: 0 } }],
  } };
  assert.equal(sample(host), 'unknown');
  idle += 100;
  assert.equal(sample(host), 'normal');
  user += 95; idle += 5;
  assert.equal(sample(host), 'high');
  assert.equal(sample(host), 'unknown');
  user += 75; idle += 25;
  assert.equal(sample(host, { maxLoadPerCpu: 0.7 }), 'high');
  idle = 0;
  assert.equal(sample(host), 'unknown');
});
