import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePytest, parseVitest, parsePlaywright } from '../../src/reporters/parsers.mjs';

test('pytest JUnit combines independent suites and records errors and skips', () => {
  const report =
    '<?xml version="1.0"?><testsuites><testsuite tests="4" failures="1" errors="1" skipped="1"></testsuite><testsuite tests="2" failures="0" errors="0" skipped="0"/></testsuites>';
  assert.deepEqual(parsePytest(report), { passed: 3, failed: 2, skipped: 1 });
  assert.throws(() => parsePytest('<testsuite tests="1" failures="0" errors="0" skipped="2"/>'));
  assert.throws(() => parsePytest('<!DOCTYPE x [<!ENTITY a "x">]><testsuite tests="1" failures="0" errors="0"/>'));
  assert.throws(() => parsePytest('<testsuite tests="1" failures="0" errors="0">'));
});

test('Vitest structured counts cannot hide pending or missing tests', () => {
  assert.deepEqual(
    parseVitest(JSON.stringify({ numTotalTests: 5, numPassedTests: 3, numFailedTests: 1, numPendingTests: 1 })),
    { passed: 3, failed: 1, skipped: 1 },
  );
  assert.throws(() => parseVitest(JSON.stringify({ numTotalTests: 5, numPassedTests: 5, numFailedTests: 0 })));
  assert.throws(() =>
    parseVitest(JSON.stringify({ numTotalTests: 5, numPassedTests: 4, numFailedTests: 0, numPendingTests: 0 })),
  );
});

test('Playwright flaky cases fail and skipped cases remain visible', () => {
  assert.deepEqual(
    parsePlaywright(JSON.stringify({ stats: { expected: 4, unexpected: 1, flaky: 2, skipped: 3 } })),
    { passed: 4, failed: 3, skipped: 3 },
  );
  assert.throws(() => parsePlaywright(JSON.stringify({ stats: { expected: 4, unexpected: 0, skipped: 0 } })));
});

test('scheduler worker contract bounds supported adapters and rejects overrides', async () => {
  const { workerArgs } = await import('../../src/reporters/workers.mjs');
  const env = { KIT_DELIVERY_WORKERS: '1' };
  assert.deepEqual(workerArgs('node', [], env), ['--test-concurrency=1']);
  assert.deepEqual(workerArgs('vitest', [], env), ['--maxWorkers=1', '--minWorkers=1']);
  assert.deepEqual(workerArgs('playwright', [], env), ['--workers=1']);
  assert.deepEqual(workerArgs('pytest', [], env), []);
  assert.deepEqual(workerArgs('node', ['--test-concurrency=4'], {}), []);
  for (const [runner, flag] of [
    ['node', '--test-concurrency=4'],
    ['vitest', '--maxWorkers=4'],
    ['playwright', '--workers=4'],
    ['pytest', '-n4'],
  ]) {
    assert.throws(() => workerArgs(runner, [flag], env));
  }
  assert.throws(() => workerArgs('node', [], { KIT_DELIVERY_WORKERS: '2' }));
});
