import test from 'node:test';
import assert from 'node:assert/strict';
import { assertGroupCoverage, planFileGroups } from '../../src/quality/file-groups.mjs';

const files = (...weights) => weights.map((weight, i) => ({ path: String.fromCharCode(97 + i), weight }));

test('balances descending weights, isolates oversized files and keeps input order intact', () => {
  const items = files(1, 2, 3, 4, 8, 9);
  const budget = { maxFiles: 2, maxWeight: 5 };
  const expected = [['f'], ['e'], ['d', 'a'], ['c', 'b']];
  assert.deepEqual(planFileGroups(items, budget), expected);
  assert.deepEqual(planFileGroups([...items].reverse(), budget), expected);
  assert.deepEqual(items, files(1, 2, 3, 4, 8, 9));
  assert.deepEqual(planFileGroups(files(7, 5), { maxWeight: 1 }), [['a'], ['b']]);
  assert.deepEqual(planFileGroups(files(3, 3, 3), budget), [['a'], ['b'], ['c']]);
});

test('file cap and weight cap hold across mixed budgets without losing a single file', () => {
  const equal = Array.from({ length: 30 }, (_, i) => ({ path: String(i), weight: 1 }));
  assert.equal(planFileGroups(equal, { maxFiles: 10, maxWeight: 10 }).length, 3);
  assert.equal(planFileGroups(files(Number.MAX_VALUE, Number.MAX_VALUE), { maxWeight: Number.MAX_VALUE }).length, 2);
  const items = Array.from({ length: 121 }, (_, i) => ({ path: 'src/' + i + '.test.tsx', weight: (i % 17 + 1) / 2 }));
  const paths = items.map(item => item.path);
  const weights = new Map(items.map(({ path, weight }) => [path, weight]));
  for (const maxFiles of [1, 3, 8, 121]) {
    for (const maxWeight of [0.25, 4, 8, 19, 1000]) {
      const plan = planFileGroups(items, { maxFiles, maxWeight });
      assertGroupCoverage(paths, plan.flat());
      assert.deepEqual(plan, planFileGroups([...items].reverse(), { maxFiles, maxWeight }));
      for (const group of plan) {
        assert.ok(group.length >= 1 && group.length <= maxFiles);
        assert.ok(group.length === 1 || group.reduce((n, file) => n + weights.get(file), 0) <= maxWeight);
      }
    }
  }
});

test('rejects malformed paths, empty discovery, duplicate names and invalid budgets or weights', () => {
  for (const path of ['', '.', '..', '../x', 'a/../x', './a', 'a//x', 'a/', '/a', 'C:/a', 'a\\x',
    'a\0x', 'a\nx', '--help', '*', null, 1]) {
    assert.throws(() => planFileGroups([{ path, weight: 1 }]), /path/);
    assert.throws(() => assertGroupCoverage(['ok'], [path]), /path/);
  }
  for (const items of [null, [], Array(1), [null], [...files(1), ...files(2)]])
    assert.throws(() => planFileGroups(items));
  for (const value of [0, -1, NaN, Infinity, '1', null]) {
    assert.throws(() => planFileGroups(files(value)), /weight/);
    assert.throws(() => planFileGroups(files(1), { maxWeight: value }), /budget/);
    assert.throws(() => planFileGroups(files(1), { maxFiles: value }), /budget/);
  }
  assert.throws(() => planFileGroups(files(1), { maxFiles: 1.5 }), /budget/);
});

test('coverage requires exact paths, not counts, prefixes, order or normalized aliases', () => {
  const names = ['src/用户 [id].test.tsx', 'src/other.test.ts'];
  assertGroupCoverage(names, names.slice().reverse());
  assert.throws(() => assertGroupCoverage(names, [names[1]]), /Missing/);
  assert.throws(() => assertGroupCoverage(names, ['new', names[1]]), /Missing/);
  assert.throws(() => assertGroupCoverage(names, [...names, 'x']), /Unexpected/);
  assert.throws(() => assertGroupCoverage(names, [names[1], names[1]]), /Duplicate/);
  assert.throws(() => assertGroupCoverage(['a', 'a'], ['a']), /Duplicate/);
  assert.throws(() => assertGroupCoverage([], []), /Empty/);
  assert.throws(() => assertGroupCoverage(names, []), /Empty/);
});
