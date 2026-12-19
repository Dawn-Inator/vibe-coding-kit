import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { goClosure, GO_LIST_JSON } from '../../src/quality/go-closure.mjs';

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-closure-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projectRoot = join(dir, 'repo');
  const cwd = join(projectRoot, 'app');
  const put = (name, text) => {
    const file = join(projectRoot, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  put('app/go.mod', 'module example.org/app\nrequire example.org/local v0.0.0\nreplace example.org/local => ../local\n');
  put('app/go.sum', '');
  put('local/go.mod', 'module example.org/local\n');
  put('local/lib.go', 'package local');
  put('local/unselected_test.go', 'package local');
  put('app/p/p.go', 'package p; import _ "example.org/local"');
  put('app/p/p.s', '');
  put('app/p/ignore.go', '//go:build ignore\n\npackage p');
  put('app/p/p_test.go', 'package p\nimport (_ "embed"; _ "example.org/app/testdep")\n//go:embed data/file.txt\nvar data string');
  put('app/p/data/file.txt', 'hello');
  put('app/p/x_test.go', 'package p_test; import _ "example.org/app/p"');
  put('app/testdep/lib.go', 'package testdep');
  put('app/other/other.go', 'package other');
  const run = (...args) => execFileSync('go', args, {
    cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: 'pipe',
    env: { ...process.env, GOENV: 'off', GOFLAGS: '', GOTOOLCHAIN: 'local', GOWORK: 'off',
      GO111MODULE: 'on', GOPROXY: 'off', GOSUMDB: 'off', CGO_ENABLED: '0' },
  });
  const patterns = ['./p', './p/...'];
  const { GOROOT: goRoot, GOMODCACHE: moduleCache } = JSON.parse(run('env', '-json', 'GOROOT', 'GOMODCACHE'));
  const args = { goRoot, moduleCache, projectRoot, cwd, patterns };
  const output = run('list', '-deps', '-test', GO_LIST_JSON, ...patterns);
  return { args, output, run };
}

test('compact and full offline Go graphs cover replacements, tests, embed, assembly and ignored files', t => {
  const { args, output, run } = fixture(t);
  const scope = goClosure({ ...args, output });
  assert.deepEqual(scope, {
    files: ['app/go.mod', 'app/go.sum', 'app/p/data/file.txt', 'app/p/ignore.go', 'app/p/p.go',
      'app/p/p.s', 'app/p/p_test.go', 'app/p/x_test.go', 'app/testdep/lib.go', 'local/go.mod', 'local/lib.go'],
    directories: [],
  });
  assert.deepEqual(goClosure({ ...args, output: run('list', '-deps', '-test', '-json', ...args.patterns) }), scope);
});

test('missing roots, incomplete graph, unsupported sources and escapes cannot certify a closure', t => {
  const { args, output } = fixture(t);
  const rows = output.trim().split(/\r?\n(?=\{)/).map(row => JSON.parse(row));
  const root = rows.find(p => p.ImportPath === 'example.org/app/p');
  const reject = values => assert.throws(() => goClosure({ ...args, output: values.map(v => JSON.stringify(v)).join('\n') }));
  for (const invalid of ['', output.slice(0, -10), 'null'])
    assert.throws(() => goClosure({ ...args, output: invalid }));
  for (const missing of ['example.org/app/p', 'example.org/app/testdep', 'example.org/app/p.test', 'example.org/local'])
    reject(rows.filter(p => p.ImportPath !== missing));
  for (const change of [{ Error: {} }, { DepsErrors: [{}] }, { Incomplete: true }, { Match: ['./p'] },
    { CgoFiles: ['p.go'] }, { GoFiles: ['../other/other.go'] }, { EmbedFiles: ['/etc/passwd'] }])
    reject(rows.map(p => p === root ? { ...p, ...change } : p));
  const data = join(args.cwd, 'p/data');
  rmSync(data, { recursive: true });
  symlinkSync(join(args.cwd, 'other'), data, 'junction');
  writeFileSync(join(args.cwd, 'other/file.txt'), 'hello');
  reject(rows);
});
