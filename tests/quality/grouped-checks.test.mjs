import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runGoGroups, runVitestGroups } from '../../src/quality/grouped-checks.mjs';
import { cleanupTempDirs, mkdtempTracked } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);
const cwd = realpathSync(mkdtempTracked('grouped-checks-'));
const paths = ['a', 'b'].map(id => join(cwd, id));
for (const path of paths) mkdirSync(path);
const graph = pattern => paths.map((Dir, i) => {
  const id = 'ab'[i];
  return JSON.stringify({ ImportPath: 'example.org/' + id, Module: { Main: true, Path: 'example.org', Dir: cwd },
    Dir, Match: [pattern ?? './' + id] });
}).join('\n');

test('each Go group gets a separate call and retains command flags, including Race', () => {
  for (const prefix of [['test', '-race'], ['vet'], ['test', '-list', '^Test']]) {
    const race = prefix.includes('-race');
    const calls = [];
    const stdout = runGoGroups({ name: race ? 'demo-race' : 'other', cwd, maxPackages: 1,
      args: [...prefix, './...'], execute(name, command, args, root) {
        assert.equal(root, cwd);
        assert.equal(command, 'go');
        assert.equal(args.includes('-race'), race);
        if (args[0] === 'list') return args.includes('-deps') ? graph('./...') : paths.join('\n');
        assert.equal(name.endsWith('-race'), race);
        calls.push(args);
        return args.at(-1);
      } });
    assert.deepEqual(calls, [[...prefix, './a'], [...prefix, './b']]);
    assert.equal(stdout, './a\n./b');
  }
});

test('ambiguous Go graph runs all original targets, failures never fall back', () => {
  const args = ['vet', './a', './b'];
  const common = { name: 'demo', cwd, args, maxPackages: 1 };
  const calls = [];
  runGoGroups({ ...common, execute(name, command, argv) {
    calls.push(argv);
    return argv[0] === 'list' ? '{' : '';
  } });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], args);
  let ran = 0;
  assert.throws(() => runGoGroups({ ...common, execute(name, command, argv) {
    if (argv[0] === 'list') return graph();
    ran++;
    throw new Error('failed group');
  } }), /failed group/);
  assert.equal(ran, 1);
  assert.throws(() => runGoGroups({ ...common, execute: () => Promise.resolve('') }), /synchronous/);
});

test('Vitest cross-checks every group against discovery and never reads a prior report', () => {
  const files = ['a.test.ts', 'b.test.ts'].map(id => join(cwd, id));
  for (const path of files) writeFileSync(path, '');
  function run(mode) {
    return runVitestGroups({ name: 'web', cwd, resultRoot: cwd, command: 'npm', args: ['run', 'test', '--'],
      maxFiles: 1, maxWeight: 1, weight: () => 1, execute(name, cmd, args) {
        if (cmd === process.execPath) return JSON.stringify(files.map(file => ({ file })));
        assert.deepEqual(args.slice(0, 3), ['run', 'test', '--']);
        const target = args.find(v => v.startsWith('--outputFile=')).slice(13);
        if (mode !== 'missing') writeFileSync(target, JSON.stringify({
          success: true, snapshot: { failure: false },
          numTotalTestSuites: 1, numPassedTestSuites: 1, numPendingTestSuites: 0, numFailedTestSuites: 0,
          numTotalTests: 1, numPassedTests: 1, numPendingTests: 0, numTodoTests: 0, numFailedTests: 0,
          testResults: [{ name: mode === 'repeat' ? files[0] : args.at(-1), status: 'passed', message: '',
            assertionResults: [{ status: 'passed', failureMessages: [] }] }],
        }));
        return '';
      } });
  }
  assert.deepEqual(run(), ['a.test.ts', 'b.test.ts']);
  assert.throws(() => run('repeat'));
  assert.throws(() => run('missing'), /ENOENT/);
});

test('Vitest resumes only verified windows on the exact candidate, with fresh discovery', t => {
  if (!process.getuid) return t.skip('Private local receipts require POSIX');
  const stateDir = realpathSync(mkdtempTracked('vitest-receipts-'));
  const files = ['one', 'two', 'three'].map(id => join(cwd, id + '.test.ts'));
  for (const file of files) writeFileSync(file, '');
  let stop = true, discovered = 0;
  const ran = [], receipts = [];
  const checkpoint = { stateDir, enabled: true, project: 'demo', candidateSha: 'a'.repeat(40),
    ttlMs: 60000, fingerprint: () => 'c'.repeat(64), task: 'npm-test-180s', groupsPerCheckpoint: 2,
    onCheckpoint: row => receipts.push(row) };
  function run(name) {
    return runVitestGroups({ name, cwd, resultRoot: cwd, command: 'npm', args: ['run', 'test', '--'],
      checkpoint, maxFiles: 1, maxWeight: 1, weight: () => 1, execute(label, cmd, args) {
        if (cmd === process.execPath) {
          discovered++;
          return JSON.stringify(files.map(file => ({ file })));
        }
        ran.push(label);
        if (stop && label.endsWith('-3')) throw new Error('interrupted');
        writeFileSync(args.find(a => a.startsWith('--outputFile=')).slice(13), JSON.stringify({
          success: true, snapshot: { failure: false },
          numTotalTestSuites: 1, numPassedTestSuites: 1, numPendingTestSuites: 0, numFailedTestSuites: 0,
          numTotalTests: 1, numPassedTests: 1, numPendingTests: 0, numTodoTests: 0, numFailedTests: 0,
          testResults: [{ name: args.at(-1), status: 'passed', message: '',
            assertionResults: [{ status: 'passed', failureMessages: [] }] }],
        }));
        return '';
      } });
  }
  assert.throws(() => run('first'), /interrupted/);
  stop = false;
  ran.length = 0;
  assert.equal(run('second').length, 3);
  assert.deepEqual(ran, ['second-part-3']);
  assert.equal(run('third').length, 3);
  assert.equal(ran.length, 1);
  assert.deepEqual(receipts.map(r => r.reused), [false, true, false, true, true]);
  checkpoint.candidateSha = 'b'.repeat(40);
  run('rebased');
  assert.equal(ran.length, 4);
  checkpoint.enabled = false;
  run('disabled');
  assert.equal(ran.length, 7);
  assert.equal(discovered, 5);
});
