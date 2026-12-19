import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

function requireValid(condition, message) {
  if (!condition) throw new Error('Invalid Vitest inventory: ' + message);
}

function parse(json) {
  return typeof json === 'string' ? JSON.parse(json) : json;
}

// A single project's physical files are our unit of work. Never collapse two
// projects running the same file into one or trust a redirected input.
function files(root, rows, key) {
  requireValid(isAbsolute(root) && Array.isArray(rows) && rows.length > 0, 'expected files');
  const base = realpathSync(root);
  const seen = new Set();
  const result = [];
  for (const row of rows) {
    const name = row?.[key];
    requireValid(typeof name === 'string' && name && !/[\0\r\n]/.test(name) &&
      !name.split(/[\\/]/).includes('..'), 'invalid file path');
    const path = resolve(root, name);
    const canonical = realpathSync(path);
    const local = relative(base, canonical);
    requireValid(local && !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep) &&
      (canonical === path || resolve(root, local) === path) && statSync(canonical).isFile(),
    'outside root or redirected file');
    const id = local.split(sep).join('/');
    requireValid(!id.includes('\\') && !seen.has(id), 'ambiguous or duplicate file ' + id);
    seen.add(id);
    result.push(id);
  }
  return result;
}

// Vitest 5 list --filesOnly --json
export function vitestFiles(root, json) {
  return files(root, parse(json), 'file');
}

// Vitest 5 run --reporter=json. The caller must also require exit zero
// and compare these paths against the precise files assigned to this group.
export function vitestPassed(root, json) {
  const report = parse(json);
  requireValid(report?.success === true && report.numFailedTestSuites === 0 &&
    report.numPendingTestSuites === 0 && report.numFailedTests === 0 &&
    report.numPendingTests === 0 && report.numTodoTests === 0 &&
    report.snapshot?.failure === false, 'failed, skipped or incomplete run');
  const paths = files(root, report.testResults, 'name');
  // Suites include nested describe blocks, so the file count is a lower bound.
  requireValid(Number.isSafeInteger(report.numTotalTestSuites) &&
    report.numTotalTestSuites >= paths.length && report.numTotalTestSuites === report.numPassedTestSuites,
  'inconsistent suite counts');
  let count = 0;
  for (const row of report.testResults) {
    requireValid(row.status === 'passed' && row.message === '' &&
      Array.isArray(row.assertionResults) && row.assertionResults.length, 'missing or failed tests in ' + row.name);
    for (const assertion of row.assertionResults) {
      requireValid(assertion?.status === 'passed' && Array.isArray(assertion.failureMessages) &&
        assertion.failureMessages.length === 0, 'non-passing assertion in ' + row.name);
      count++;
    }
  }
  requireValid(count === report.numTotalTests && count === report.numPassedTests, 'inconsistent test counts');
  return paths;
}
