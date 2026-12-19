import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { GO_GROUP_JSON, planGoGroups } from '../../src/quality/go-groups.mjs';

function fixture(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kit-go-groups-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  function put(file, source) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), source + '\n');
  }
  put('go.mod', 'module example.org/demo\n\ngo 1.22');
  put('root.go', 'package demo');
  put('common/base.go', 'package common');
  put('bridge/bridge.go', 'package bridge; import _ "example.org/demo/common"');
  put('internal/a/a.go', 'package a');
  put('internal/a/a_test.go', 'package a; import _ "example.org/demo/bridge"');
  put('internal/a/x_test.go', 'package a_test; import _ "example.org/demo/internal/a"');
  put('internal/b/b.go', 'package b');
  put('internal/z/z.go', 'package z; import _ "example.org/demo/common"');
  const run = (...args) => execFileSync('go', args, {
    cwd, encoding: 'utf8', stdio: 'pipe', maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GOENV: 'off', GOFLAGS: '', GOWORK: 'off', GO111MODULE: 'on',
      GOTOOLCHAIN: 'local', GOPROXY: 'off', GOSUMDB: 'off', CGO_ENABLED: '0' },
  });
  const patterns = ['./internal/...', './internal/a', './internal/a'];
  const list = paths => run('list', '-deps', '-test', GO_GROUP_JSON, ...paths);
  return { patterns, list, output: list(patterns), run };
}

test('Go discovery covers wildcard overlap exactly once and clusters transitive test dependencies', t => {
  const { patterns, output, run, list } = fixture(t);
  const groups = planGoGroups(patterns, output, { maxPackages: 2 });
  assert.deepEqual(groups, [['./internal/a', './internal/z'], ['./internal/b']]);
  const imports = paths => run('list', ...paths).trim().split(/\r?\n/).sort();
  assert.deepEqual(groups.flatMap(imports).sort(), imports(patterns));
  assert.equal(planGoGroups(patterns, output, { maxPackages: 1 }).length, 3);
  const all = ['./...', '.', './internal/z/...'];
  assert.deepEqual(planGoGroups(all, list(all)).flat().sort(),
    ['.', './bridge', './common', './internal/a', './internal/b', './internal/z']);
});

test('oversized roots stand alone and ordering is independent of graph emission order', t => {
  const { output, patterns } = fixture(t);
  const rows = output.trim().split(/\r?\n(?=\{)/).map(s => JSON.parse(s));
  rows.find(n => n.ImportPath === 'example.org/demo/internal/b').GoFiles =
    Array.from({ length: 100 }, (_, i) => i + '.go');
  const plan = options => planGoGroups(patterns, rows.map(n => JSON.stringify(n)).join('\n'), options);
  assert.deepEqual(plan(), [['./internal/b'], ['./internal/a', './internal/z']]);
  assert.deepEqual(plan({ maxWeight: 96 }), plan());
  assert.deepEqual(plan({ maxWeight: 200 }), [plan().flat()]);
  assert.deepEqual(plan({ maxWeight: 200, maxPackages: 2 }),
    [['./internal/b', './internal/a'], ['./internal/z']]);
  assert.deepEqual(plan({ maxWeight: 1 }), plan().flat().map(pkg => [pkg]));
  rows.reverse();
  assert.deepEqual(plan(), [['./internal/b'], ['./internal/a', './internal/z']]);
});

test('rejects invalid patterns, mismatched targets and incomplete dependency graphs', t => {
  const { output, patterns } = fixture(t);
  const rows = output.trim().split(/\r?\n(?=\{)/).map(s => JSON.parse(s));
  const root = rows.find(n => n.ImportPath === 'example.org/demo/internal/a');
  const reject = bad => assert.throws(() => planGoGroups(patterns, bad.map(n => JSON.stringify(n)).join('\n')));
  for (const p of [[], ['../bad'], ['-race'], [...patterns, './missing'], ['./internal/a']])
    assert.throws(() => planGoGroups(p, output));
  for (const maxPackages of [0, -1, 1.5]) assert.throws(() => planGoGroups(patterns, output, { maxPackages }));
  for (const maxWeight of [0, -1, 1.5, '96', null, NaN, Infinity, 2 ** 53])
    assert.throws(() => planGoGroups(patterns, output, { maxWeight }));
  assert.throws(() => planGoGroups(patterns, output.slice(0, -10)));
  reject([...rows, root]);
  reject(rows.map(n => n.ImportPath === 'example.org/demo/internal/b' ? { ...n, Match: [] } : n));
  for (const id of ['common', 'internal/a', 'internal/a.test'])
    reject(rows.filter(n => n.ImportPath !== 'example.org/demo/' + id));
  for (const patch of [{ Incomplete: true }, { Error: {} }, { DepsErrors: [{}] },
    { Dir: dirname(root.Dir) }, { Module: { ...root.Module, Main: false } },
    { TestImports: ['missing'] }, { Match: ['./internal/b'] }])
    reject(rows.map(n => n === root ? { ...n, ...patch } : n));
});
