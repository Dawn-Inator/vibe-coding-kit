import { runCheckpoint } from './candidate-checkpoint.mjs';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { GO_GROUP_JSON, planGoGroups } from './go-groups.mjs';
import { assertGroupCoverage, planFileGroups } from './file-groups.mjs';
import { vitestFiles, vitestPassed } from './vitest-inventory.mjs';

// execute must synchronously acquire the project's resource lease, run one
// command, reject nonzero exits, signals, truncation and timeouts, then release.
// In particular no lease spans the loop, so other suites can interleave.
function invoke(execute, name, command, args, cwd) {
  const output = execute(name, command, args, cwd);
  if (typeof output !== 'string') throw new Error('Expected synchronous command stdout for ' + name);
  return output;
}

export function runGoGroups({ name, args, cwd, execute, maxPackages = 6, maxWeight = 96, onFallback }) {
  if (!Number.isSafeInteger(maxPackages) || maxPackages < 1 || !Number.isSafeInteger(maxWeight) || maxWeight < 1)
    throw new Error('Invalid Go group size');
  const race = args[0] === 'test' && args[1] === '-race';
  const list = args[0] === 'test' && args[1] === '-list' && args[2] === '^Test';
  const offset = race ? 2 : list ? 3 : args[0] === 'vet' ? 1 : 0;
  const paths = args.slice(offset);
  const run = (label, argv) => invoke(execute, label, 'go', argv, cwd);
  const wildcard = paths.some(p => p.endsWith('/...'));
  if (!offset || !paths.length || (!wildcard && paths.length <= maxPackages) ||
      paths.some(p => !/^\.\/(?:[\w-]+\/)*(?:[\w-]+|\.\.\.)$/.test(p))) return run(name, args);

  const flags = race ? ['-race'] : [];
  const graph = run(name + '-graph', ['list', '-deps', '-test', ...flags, GO_GROUP_JSON, ...paths]);
  // A wildcard may match many roots. Check against Go's independent root
  // enumeration, not only the subset present in the graph.
  const expected = wildcard
    ? run(name + '-roots', ['list', ...flags, '-f', '{{.Dir}}', ...paths]).split(/\r?\n/).map(dir => {
      const path = relative(realpathSync(cwd), realpathSync(dir)).split(sep).join('/');
      return path ? './' + path : '.';
    }) : [...new Set(paths)];
  let groups;
  try {
    groups = planGoGroups(paths, graph, { maxPackages, maxWeight });
    const actual = groups.flat();
    if (new Set(expected).size !== expected.length || actual.length !== expected.length || new Set(actual).size !== actual.length ||
        expected.some(p => !actual.includes(p))) throw new Error('Go inventory mismatch');
  } catch (error) {
    // Only planning ambiguity falls back. Never retry or mask a failed group.
    onFallback?.(name, error);
    return run(name, args);
  }
  const prefix = args.slice(0, offset);
  return groups.map((group, i) => run(name + '-part-' + (i + 1) + (name.endsWith('-race') ? '-race' : ''),
    [...prefix, ...group])).join('\n');
}

// The project owns the original test command, resource weights and deadlines.
// Pass absolute file filters so a matching suffix cannot widen a group.
export function runVitestGroups({ name, cwd, resultRoot, execute, weight, maxFiles, maxWeight,
  command, args, checkpoint, vitest = resolve(cwd, 'node_modules/vitest/vitest.mjs') }) {
  const discovery = invoke(execute, name + '-inventory', process.execPath,
    [vitest, 'list', '--filesOnly', '--json'], cwd);
  const paths = vitestFiles(cwd, discovery);
  const groups = planFileGroups(paths.map(path => ({ path, weight: weight(path) })), { maxFiles, maxWeight });
  assertGroupCoverage(paths, groups.flat());
  const dir = mkdtempSync(join(resultRoot, 'vitest-'));
  const passed = [];
  // Discovery always runs. Only a complete window of validated reports can
  // survive interruption. A different plan invalidates even matching windows.
  const size = checkpoint?.enabled === true ? checkpoint.groupsPerCheckpoint : groups.length;
  if (!Number.isSafeInteger(size) || size < 1) throw new Error('Invalid checkpoint window');
  for (let start = 0; start < groups.length; start += size) {
    const window = groups.slice(start, start + size);
    const expected = window.flat();
    function verify() {
      const files = [];
      for (const [offset, group] of window.entries()) {
        const number = start + offset + 1;
        const file = join(dir, number + '.json');
        invoke(execute, name + '-part-' + number, command,
          [...args, '--reporter=json', '--outputFile=' + file, ...group.map(p => resolve(cwd, p))], cwd);
        const verified = vitestPassed(cwd, readFileSync(file, 'utf8'));
        assertGroupCoverage(group, verified);
        files.push(...verified);
      }
      assertGroupCoverage(expected, files);
      return JSON.stringify(expected);
    }
    if (checkpoint?.enabled !== true) {
      verify();
    } else {
      if (typeof checkpoint.task !== 'string' || !checkpoint.task.trim())
        throw new Error('Missing Vitest checkpoint policy');
      const task = JSON.stringify(['vitest-reports-v1', checkpoint.task, cwd, command, args, vitest,
        maxFiles, maxWeight, groups, size, start]);
      const { proof, ...receipt } = runCheckpoint({ ...checkpoint, task }, verify);
      if (proof !== JSON.stringify(expected)) throw new Error('Invalid checkpoint coverage');
      checkpoint.onCheckpoint?.({ ...receipt, firstGroup: start + 1, groups: window.length, files: expected });
    }
    passed.push(...expected);
  }
  assertGroupCoverage(paths, passed);
  return passed;
}
