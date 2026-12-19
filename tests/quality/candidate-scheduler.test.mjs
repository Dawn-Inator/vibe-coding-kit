import assert from 'node:assert/strict';
import test from 'node:test';
import { runCandidateSuites } from '../../src/quality/candidate-scheduler.mjs';

function latch() {
  let open;
  const wait = new Promise(resolve => { open = resolve; });
  return { wait, open };
}
const passed = { status: 'passed' };
const items = [{ id: 'B00' }, { id: 'B01' }, { id: 'B02' }];

test('suite scheduler reserves sets atomically, bypasses blocked work and reports before peers finish', async () => {
  const suites = [
    { id: 'B00', resources: ['web', 'gateway'] },
    { id: 'B08', resources: ['web', 'db'] },
    { id: 'B03', resources: ['db'] },
    { id: 'B04', resources: ['gateway'] },
    { id: 'B01', resources: [] },
  ];
  const first = latch(), independent = latch();
  const started = [], completed = [];
  const task = runCandidateSuites(suites, async ({ id }) => {
    started.push(id);
    if (id === 'B00') await first.wait;
    if (id === 'B03') await independent.wait;
    return { ...passed, id: 'spoof' };
  }, {
    onResult(suite, result) {
      completed.push(result.id);
      assert.equal(suite.id, result.id);
      if (suite.id === 'B01') first.open();
    },
  });
  assert.deepEqual(started, ['B00', 'B03']);
  independent.open();
  const results = await task;
  assert.deepEqual(started, ['B00', 'B03', 'B01', 'B08', 'B04']);
  assert.deepEqual(completed.slice(0, 3), ['B03', 'B01', 'B00']);
  assert.deepEqual(results.map(r => r.id), suites.map(s => s.id));
  assert.equal(results.every(r => r.status === 'passed'), true);
});

test('suite limit is enforced and results remain immutable across caller mutations', async () => {
  const suites = [{ id: 'B00' }, { id: 'B01', resources: ['web'], meta: { tag: 'original' } }];
  const gate = latch();
  const seen = [];
  const stats = { checks: [1, 2] };
  const result = runCandidateSuites(suites, async item => {
    seen.push(item);
    await gate.wait;
    return { ...passed, stats };
  }, { limit: 1 });
  assert.equal(seen.length, 1);
  suites[1].meta.tag = 'new';
  suites[1].resources.push('go');
  gate.open();
  const results = await result;
  stats.checks.push(3);
  assert.deepEqual(seen[1], { id: 'B01', resources: ['web'], meta: { tag: 'original' } });
  assert.deepEqual(results[1].stats.checks, [1, 2]);
  for (const v of [seen[1], seen[1].resources, seen[1].meta, results, results[1], results[1].stats.checks])
    assert.ok(Object.isFrozen(v));
});

test('failure stops admission immediately and drains running work before returning', async () => {
  const release = latch(), failure = latch();
  const started = [], reported = [];
  const run = runCandidateSuites(items, async ({ id }) => {
    started.push(id);
    if (id === 'B00') return { status: 'failed', reason: 'nonzero exit' };
    await release.wait;
    return passed;
  }, {
    onResult(suite, result) {
      reported.push(result.id);
      if (suite.id === 'B00') failure.open();
    },
  });
  await failure.wait;
  assert.deepEqual(started, ['B00', 'B01']);
  assert.deepEqual(reported, ['B00']);
  release.open();
  const outcomes = await run;
  assert.deepEqual(outcomes.map(r => r.status), ['failed', 'passed', 'cancelled']);
  assert.equal(outcomes[0].reason, 'nonzero exit');
  assert.deepEqual(started, ['B00', 'B01']);
  assert.deepEqual(reported, ['B00', 'B01', 'B02']);
});

test('throw, rejection and invalid executor output fail closed', async () => {
  for (const fn of [
    () => { throw new Error('spawn error'); },
    () => Promise.reject(new Error('exit error')),
    () => null, () => false, () => ({ status: 'unknown' }), () => ({ status: 0 }),
    () => ({ get status() { return 'passed'; } }),
  ]) {
    const result = await runCandidateSuites(items, fn, { limit: 1 });
    assert.deepEqual(result.map(r => r.status), ['failed', 'cancelled', 'cancelled']);
  }
  const thrown = await runCandidateSuites(items, () => { throw new Error('spawn error'); });
  assert.deepEqual(thrown.map(r => r.status), ['failed', 'cancelled', 'cancelled']);
  const failed = await runCandidateSuites(items, () => ({ status: 'failed' }));
  assert.deepEqual(failed.map(r => r.status), ['failed', 'cancelled', 'cancelled']);
});

test('aborted work never passes and callbacks report every cancellation', async () => {
  for (const before of [true, false]) {
    const ac = new AbortController();
    const started = [], reported = [];
    if (before) ac.abort();
    const result = await runCandidateSuites(items, async item => {
      started.push(item.id);
      ac.abort();
      return passed;
    }, { signal: ac.signal, onResult: (_, outcome) => reported.push(outcome.id) });
    assert.equal(started.length, before ? 0 : 1);
    assert.deepEqual(reported, items.map(s => s.id));
    assert.ok(result.every(r => r.status === 'cancelled'));
  }
  const ac = new AbortController();
  await assert.rejects(runCandidateSuites([items[0]], () => passed, {
    signal: ac.signal, onResult: () => ac.abort(),
  }), { name: 'AbortError' });
});

test('report errors reject after active work drains and no more suites start', async () => {
  const started = [], reported = [];
  const gate = latch();
  const task = runCandidateSuites(items, async ({ id }) => {
    started.push(id);
    if (id === 'B01') await gate.wait;
    return passed;
  }, { onResult: async ({ id }) => {
    reported.push(id);
    if (id === 'B00') {
      gate.open();
      throw new Error('evidence write failed');
    }
  } });
  await assert.rejects(task, AggregateError);
  assert.deepEqual(started, ['B00', 'B01']);
  assert.deepEqual(reported, ['B00', 'B01', 'B02']);
});

test('invalid plans reject before any work starts and empty selection is valid', async () => {
  let calls = 0;
  const execute = () => { calls++; return passed; };
  for (const suites of [
    null, {}, [null], [...items, items[0]], [...items, { id: '../suite' }], Array(1),
    [{ id: 'B01', resources: null }], [{ id: 'B01', resources: ['web', 'web'] }],
    [{ id: 'B01', resources: [''] }], [{ id: 'B01', resources: [42] }],
  ]) await assert.rejects(runCandidateSuites(suites, execute));
  for (const options of [{ limit: 0 }, { limit: 1.5 }, { limit: Infinity }, { signal: {} }, { onResult: 1 }])
    await assert.rejects(runCandidateSuites(items, execute, options));
  await assert.rejects(runCandidateSuites(items, false));
  assert.deepEqual(await runCandidateSuites([], execute), []);
  assert.equal(calls, 0);
});
