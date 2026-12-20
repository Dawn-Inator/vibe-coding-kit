import test from 'node:test';
import assert from 'node:assert/strict';
import { planNodeTestGroups } from '../../src/quality/node-test-groups.mjs';

const flags = ['--test', '--test-concurrency=4'];
const paths = ['a', 'b', 'c', 'd', 'e', 'f'].map(name => 'contracts/' + name + '.test.mjs');
const options = { isolated: [], maxFiles: 2 };

test('isolated Node tests split batches without reordering or dropping flags', () => {
  const files = Object.freeze([...flags, ...paths]);
  const [a, b, c, d, e, f] = paths;
  const isolated = Object.freeze([e, d]);
  assert.deepEqual(planNodeTestGroups(files, { isolated, maxFiles: 2 }),
    [[...flags, a, b], [...flags, c], [...flags, d], [...flags, e], [...flags, f]]);
  assert.deepEqual(planNodeTestGroups(['--test', '--test-concurrency=12', 'a b.cjs', '测试.ts'], options),
    [['--test', '--test-concurrency=12', 'a b.cjs', '测试.ts']]);
});

test('every isolation subset and batch size preserves the exact Node inventory', () => {
  for (let mask = 0; mask < 2 ** paths.length; mask++) {
    const isolated = paths.filter((_, i) => mask & (1 << i));
    for (const maxFiles of [1, 2, 3, 8]) {
      const runs = planNodeTestGroups([...flags, ...paths], { isolated, maxFiles });
      assert.deepEqual(runs.flatMap(run => run.slice(2)), paths);
      for (const run of runs) {
        assert.deepEqual(run.slice(0, 2), flags);
        assert.ok(run.length > 2 && run.length <= maxFiles + 2);
        if (run.some(file => isolated.includes(file))) assert.equal(run.length, 3);
      }
    }
  }
});

test('rejects implicit discovery, duplicate, ambiguous or nonliteral Node test paths', () => {
  for (const file of [null, '', 'a/', '.', 'a', '/a.js', '../a.js', './a.js', 'a/../b.js',
    'a//b.js', 'x./a.js', ' a.js', 'a\\b.js', 'C:/a.js', 'a\0.js', '--only.js', '?.js',
    '*.js', '[ab].js', '{a,b}.js', '@(a|b).js', paths[0].toUpperCase().replace('.MJS', '.mjs'), paths[0]]) {
    assert.throws(() => planNodeTestGroups([...flags, paths[0], file], options));
  }
  for (const args of [null, [], flags, ['--test', ...paths], ['--test', '--test-only', ...paths],
    [...flags, '--test-only', ...paths], ['--watch', flags[1], ...paths]])
    assert.throws(() => planNodeTestGroups(args, options));
  for (const n of [0, -1, 1.5, 'foo', '04', '1\n', Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => planNodeTestGroups(['--test', '--test-concurrency=' + n, ...paths], options));
});

test('rejects malformed budgets and stale or duplicate isolation rules', () => {
  const args = [...flags, ...paths];
  for (const maxFiles of [undefined, 0, -1, 0.5, NaN, Infinity, '1', Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => planNodeTestGroups(args, { ...options, maxFiles }));
  for (const isolated of [null, undefined, Array(1), paths[0], ['absent.js'], [paths[0], paths[0]]])
    assert.throws(() => planNodeTestGroups(args, { ...options, isolated }));
});
