import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { vitestFiles, vitestPassed } from '../../src/quality/vitest-inventory.mjs';
import { cleanupTempDirs, mkdtempTracked } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);
const parent = mkdtempTracked('vitest-inventory-');
const root = join(parent, 'web');
mkdirSync(join(root, 'src'), { recursive: true });
const file = join(root, 'src', 'x.test.tsx');
const outside = join(parent, 'other.test.ts');
for (const name of [file, outside]) writeFileSync(name, '');
const report = {
  success: true, snapshot: { failure: false },
  numTotalTestSuites: 2, numPassedTestSuites: 2, numPendingTestSuites: 0, numFailedTestSuites: 0,
  numTotalTests: 1, numPassedTests: 1, numPendingTests: 0, numTodoTests: 0, numFailedTests: 0,
  testResults: [{ name: file, status: 'passed', message: '',
    assertionResults: [{ status: 'passed', failureMessages: [] }] }],
};

test('Vitest list and nested suite JSON normalize to the same project paths', () => {
  const expected = ['src/x.test.tsx'];
  assert.deepEqual(vitestFiles(root, JSON.stringify([{ file }])), expected);
  assert.deepEqual(vitestFiles(root, [{ file: expected[0] }]), expected);
  assert.deepEqual(vitestPassed(root, JSON.stringify(report)), expected);
});

test('inventory rejects empty, repeated, missing, redirected and out-of-root inputs', () => {
  for (const data of [null, [], '{', [null], [{ file: '..' }], [{ file: outside }],
    [{ file: 'src' }], [{ file: 'missing.ts' }], [{ file }, { file: 'src/x.test.tsx' }]])
    assert.throws(() => vitestFiles(root, data));
  symlinkSync(join(root, 'src'), join(root, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => vitestFiles(root, [{ file: 'redirect/x.test.tsx' }]));
});

test('success alone never admits incomplete, skipped or inconsistent reports', () => {
  for (const change of [{ success: false }, { numPendingTests: 1 }, { numTodoTests: 1 },
    { numFailedTests: 1 }, { numTotalTests: 2 }, { numPassedTests: 0 }, { numPassedTestSuites: 0 },
    { numFailedTestSuites: 1 }, { numPendingTestSuites: 1 }, { testResults: [] },
    { snapshot: { failure: true } }, { testResults: [...report.testResults, ...report.testResults] }])
    assert.throws(() => vitestPassed(root, { ...report, ...change }));
});

test('file and assertion failures remain blocking despite passing counters', () => {
  for (const change of [{ status: 'failed' }, { name: outside }, { message: 'failed hook' },
    { assertionResults: [] }, { assertionResults: [{ status: 'passed', failureMessages: ['failure'] }] },
    ...['failed', 'skipped', 'todo', 'pending'].map(status => ({ assertionResults: [{ status, failureMessages: [] }] }))])
    assert.throws(() => vitestPassed(root, { ...report, testResults: [{ ...report.testResults[0], ...change }] }));
});
