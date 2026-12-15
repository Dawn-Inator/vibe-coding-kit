import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

const presets = [
  ['branchMode', 'Branch layout', ['standard', 'single', 'dual', 'rapid', 'custom']],
  ['testMode', 'Test profile', ['standard', 'light', 'strict', 'custom']],
  ['trigger', 'Accepted trigger', ['manual', 'pre-commit', 'push', 'pr', 'mixed']],
];
const template = (name) =>
  JSON.parse(readFileSync(new URL('../../templates/delivery/policy/' + name + '.json', import.meta.url), 'utf8'));

// Only generate defaults on install/upgrade. At runtime the project's three JSON files are authoritative.
export async function selectPolicy(options, previous) {
  const selection = {};
  const interactive = !options.check && process.stdin.isTTY && process.stdout.isTTY;
  let prompt;
  try {
    for (const [key, label, choices] of presets) {
      const fallback = previous?.[key] ?? choices[0];
      let value = options[key];
      if (value === undefined && selection.branchMode === 'rapid') {
        if (key === 'testMode') value = 'standard';
        if (key === 'trigger') value = 'manual';
      }
      if (value === undefined && !previous && interactive) {
        prompt ??= createInterface({ input: process.stdin, output: process.stdout });
        value =
          (await prompt.question(label + ' (' + choices.join('/') + ') [' + fallback + ']: ')).trim() || fallback;
      }
      value ??= fallback;
      if (!choices.includes(value)) throw new Error(label + ' must be ' + choices.join(', '));
      selection[key] = value;
    }
  } finally {
    prompt?.close();
  }
  let acceptance = options.acceptance ?? previous?.acceptance;
  if (selection.branchMode === 'rapid' && acceptance !== undefined && acceptance !== 'feedback') throw new Error('Rapid permits feedback acceptance only');
  if ((selection.branchMode === 'rapid' && acceptance === 'feedback') || (selection.branchMode !== 'rapid' && acceptance === 'release')) acceptance = undefined;
  if (acceptance !== undefined && !['feedback','integration','release'].includes(acceptance)) throw new Error('Invalid acceptance');
  if (acceptance !== undefined) selection.acceptance = acceptance;
  const branches = template('branch-policy');
  const tests = template('test-policy');
  const gates = template('gates');
  const { branchMode, testMode, trigger } = selection;
  if (branchMode === 'rapid') {
    if (testMode !== 'standard' || trigger !== 'manual')
      throw new Error('Rapid requires test-mode standard and trigger manual');
    branches.profile = 'rapid';
    branches.branches = [
      { pattern: 'dev', environment: 'dev', gate: 'rapid-dev' },
      { pattern: 'main', environment: 'prod', gate: 'rapid-prod' },
    ];
    gates.gates = {
      precommit: { scope: 'none', checks: [], release: false },
      'rapid-dev': { scope: 'affected', checks: [], release: false, architecture: false },
      'rapid-prod': { scope: 'affected', checks: [], release: false, architecture: false },
    };
  }
  if (branchMode === 'single' || branchMode === 'dual') {
    const keep = branchMode === 'single' ? ['production'] : ['develop', 'production'];
    branches.branches = branches.branches.filter((b) => keep.includes(b.gate));
  }
  if (trigger !== 'manual') tests.events.push(...(trigger === 'mixed' ? ['pre-commit', 'push', 'pr'] : [trigger]));
  if (testMode === 'light') {
    gates.gates.feedback.scope = 'affected-light';
    gates.gates.landing.scope = 'affected-light';
    gates.gates.develop.scope = 'affected-light';
  } else if (testMode === 'strict') {
    gates.gates.feedback.scope = 'affected';
    gates.gates.landing.scope = 'affected';
    gates.gates.develop.scope = 'all';
  }
  if (acceptance !== undefined) {
    branches.acceptance = acceptance;
    for (const row of branches.branches) {
      const gate = gates.gates[row.gate];
      if (acceptance !== 'release') {
        const wasRelease = gate.release;
        gate.release = false;
        gate.architecture = false;
        if (row.environment !== 'dev') gate.scope = 'all';
        if (acceptance === 'integration' && wasRelease) gate.integrations = true;
      } else if (row.environment !== 'dev') {
        gate.scope = 'all'; gate.release = true; gate.architecture = true;
      }
    }
  }
  // Custom profiles seed editable examples. Acknowledgement in the corresponding file is mandatory.
  if (branchMode === 'custom') branches.configured = false;
  if (testMode === 'custom') gates.configured = false;
  return { selection, files: { 'branch-policy.json': branches, 'test-policy.json': tests, 'gates.json': gates } };
}
