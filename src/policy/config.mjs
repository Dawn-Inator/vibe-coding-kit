import { readFileSync, existsSync } from 'node:fs';
import { validateTasks } from '../parallel/index.mjs';
import { createHash } from 'node:crypto';
import { target } from '../delivery/index.mjs';
import { resolveBranchEnvironment } from '../env-config/index.mjs';
import { config as qualityConfig, validateModule } from '../quality/index.mjs';
import { config as releaseConfig } from '../release/index.mjs';

export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// An external Kit checkout can move without changing the project's Git revision.
// Bind the executing policy and its admission dependencies, independent of install path.
const engineFiles = [
  '../../cli.mjs',
  './index.mjs',
  '../outcome.mjs',
  './config.mjs',
  './checkout.mjs',
  './selection.mjs',
  '../profiles.mjs',
  '../delivery/catalog.mjs',
  '../delivery/history.mjs',
  '../dispatch/index.mjs',
  '../github-delivery/slots.mjs',
  '../github-delivery/host-lease.mjs',
  '../../templates/delivery/policy/branch-policy.json',
  '../../templates/delivery/policy/gates.json',
  '../../templates/delivery/policy/test-policy.json',
  '../git-environment.mjs',
  '../architecture/index.mjs',
  '../delivery/index.mjs',
  '../env-config/index.mjs',
  '../pool/index.mjs',
  '../parallel/index.mjs',
  '../quality/index.mjs',
  '../release/index.mjs',
];
function engineDigest() {
  return digest(
    engineFiles.map((file) => [
      file,
      createHash('sha256')
        .update(readFileSync(new URL(file, import.meta.url)))
        .digest('hex'),
    ]),
  );
}
export function ensure(value, message) {
  if (!value) throw new Error(message);
}
const id = (value) => typeof value === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(value);
const unique = (items, predicate) =>
  Array.isArray(items) && items.every(predicate) && new Set(items).size === items.length;
function fields(value, keys, where, extra = []) {
  ensure(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      keys.every((k) => Object.hasOwn(value, k)) &&
      Object.keys(value).every((k) => keys.includes(k) || extra.includes(k)),
    'Invalid keys in ' + where,
  );
}
export function validBranch(value, pattern = false) {
  return (
    typeof value === 'string' &&
    value.length <= 255 &&
    value
      .split('/')
      .every(
        (s) =>
          (pattern && s === '*') ||
          (/^[\p{L}\p{N}_][\p{L}\p{N}._-]*$/u.test(s) &&
            !s.includes('..') &&
            !s.endsWith('.') &&
            !s.endsWith('.lock')),
      )
  );
}
function read(root, name, keys, editable = false, extra = []) {
  const data = JSON.parse(readFileSync(target(root, '.vibe-coding/delivery/' + name + '.json'), 'utf8'));
  fields(data, ['version', ...keys], name, [...(editable ? ['configured'] : []), ...extra]);
  ensure(
    data.version === 1 && (!Object.hasOwn(data, 'configured') || data.configured === true),
    'Review and configure ' + name + '.json first',
  );
  return data;
}
export async function load(root, components) {
  for (const component of ['quality']) ensure(components.includes(component), 'Policy requires ' + component);
  const branchPolicy = read(root, 'branch-policy', ['branches'], true, ['profile', 'acceptance']);
  ensure(branchPolicy.profile === undefined || branchPolicy.profile === 'rapid', 'Invalid branch profile');
  const { branches } = branchPolicy;
  ensure(branchPolicy.acceptance === undefined || ['feedback','integration','release'].includes(branchPolicy.acceptance), 'Invalid acceptance');
  const acceptance = branchPolicy.acceptance;
  ensure(branchPolicy.profile !== 'rapid' || acceptance === undefined, 'Rapid requires legacy feedback policy');
  const rapid = branchPolicy.profile === 'rapid';
  const { gates } = read(root, 'gates', ['gates'], true);
  const tests = read(root, 'test-policy', ['events', 'lightTaskIds', 'checks', 'smoke'], false, ['maxParallel']);
  if (rapid) {
    const exactRoutes = [
      { pattern: 'dev', environment: 'dev', gate: 'rapid-dev' },
      { pattern: 'main', environment: 'prod', gate: 'rapid-prod' },
    ];
    ensure(
      Array.isArray(branches) &&
        branches.length === 2 &&
        exactRoutes.every((expected) =>
          branches.some(
            (row) =>
              row &&
              Object.keys(row).length === 3 &&
              Object.entries(expected).every(([key, value]) => row[key] === value),
          ),
        ),
      'Rapid requires exactly dev and main routes',
    );
    ensure(
      Array.isArray(tests.events) &&
        tests.events.length === 1 &&
        tests.events[0] === 'manual' &&
        Array.isArray(tests.checks) &&
        tests.checks.length === 0 &&
        Array.isArray(tests.smoke) &&
        tests.smoke.length === 0,
      'Rapid permits manual business-test feedback only',
    );
    ensure(
      gates &&
        typeof gates === 'object' &&
        !Array.isArray(gates) &&
        Object.keys(gates).length === 3 &&
        ['precommit', 'rapid-dev', 'rapid-prod'].every((name) => Object.hasOwn(gates, name)),
      'Invalid rapid gates',
    );
    for (const name of ['rapid-dev', 'rapid-prod']) {
      const gate = gates[name];
      ensure(
        gate &&
          Object.keys(gate).length === 4 &&
          gate.scope === 'affected' &&
          Array.isArray(gate.checks) &&
          gate.checks.length === 0 &&
          gate.release === false &&
          gate.architecture === false,
        'Rapid gates must be affected feedback only',
      );
    }
    const precommit = gates.precommit;
    ensure(
      precommit &&
        Object.keys(precommit).length === 3 &&
        precommit.scope === 'none' &&
        Array.isArray(precommit.checks) &&
        precommit.checks.length === 0 &&
        precommit.release === false,
      'Invalid rapid precommit placeholder',
    );
  }
  ensure(
    unique(tests.events, (e) => ['manual', 'pre-commit', 'push', 'pr'].includes(e)) && tests.events.length,
    'Invalid events',
  );
  ensure(
    unique(tests.lightTaskIds, id) && Array.isArray(tests.checks) && unique(tests.smoke, id),
    'Invalid test classification',
  );
  ensure(
    tests.maxParallel === undefined ||
      (Number.isInteger(tests.maxParallel) && tests.maxParallel >= 1 && tests.maxParallel <= 32),
    'Invalid maxParallel',
  );
  const checks = new Map();
  for (const c of tests.checks) {
    fields(c, ['id', 'type', 'weight', 'command', 'timeoutMs'], 'check', [
      'dependsOn',
      'execution',
      'exclusiveResource',
      'reason',
    ]);
    ensure(
      id(c.id) &&
        !checks.has(c.id) &&
        c.id !== 'architecture' &&
        ['static', 'dynamic'].includes(c.type) &&
        ['light', 'heavy'].includes(c.weight) &&
        Array.isArray(c.command) &&
        c.command.length &&
        c.command.every((s) => typeof s === 'string' && s.trim() && !s.includes('\0')) &&
        Number.isSafeInteger(c.timeoutMs) &&
        c.timeoutMs > 0 &&
        c.timeoutMs <= 3600000,
      'Invalid or duplicate check ' + c.id,
    );
    checks.set(c.id, c);
  }
  ensure(
    tests.smoke.every((name) => checks.get(name)?.type === 'dynamic'),
    'Smoke checks must reference dynamic checks',
  );
  validateTasks(tests.smoke.map((key) => checks.get(key)));
  ensure(gates && !Array.isArray(gates) && Object.hasOwn(gates, 'precommit'), 'Missing precommit gate');
  for (const [name, g] of Object.entries(gates)) {
    fields(g, ['scope', 'checks', 'release'], name, ['architecture', 'integrations']);
    ensure(g.integrations === undefined || typeof g.integrations === 'boolean', 'Invalid integrations setting');
    ensure(!g.integrations || (!g.release && acceptance === 'integration'), 'Invalid integration gate');
    ensure(g.architecture === undefined || typeof g.architecture === 'boolean', 'Invalid architecture setting');
    ensure(!g.release || g.architecture !== false, 'Formal release requires architecture');
    ensure(
      id(name) &&
        ['none', 'affected-light', 'affected', 'all'].includes(g.scope) &&
        unique(g.checks, (k) => checks.has(k) && !tests.smoke.includes(k)) &&
        typeof g.release === 'boolean',
      'Invalid gate ' + name,
    );
    validateTasks(g.checks.map((key) => checks.get(key)));
    ensure(!g.release || g.scope === 'all', 'Release gates require every module');
    if (name === 'precommit')
      ensure(
        g.scope === 'none' &&
          !g.release &&
          g.checks.every((k) => checks.get(k).type === 'static' && checks.get(k).weight === 'light'),
        'Pre-commit only permits light static checks',
      );
  }
  ensure(Array.isArray(branches) && branches.length, 'Missing branch mappings');
  const patterns = new Set();
  for (const row of branches) {
    fields(row, ['pattern', 'environment', 'gate'], 'branch');
    ensure(
      validBranch(row.pattern, true) &&
        !patterns.has(row.pattern) &&
        !['__proto__', 'constructor', 'prototype'].includes(row.pattern) &&
        id(row.environment) &&
        id(row.gate) &&
        row.gate !== 'precommit' &&
        Object.hasOwn(gates, row.gate),
      'Invalid or duplicate branch mapping ' + row.pattern,
    );
    patterns.add(row.pattern);
    const gate = gates[row.gate];
    ensure(rapid || acceptance === 'feedback' || acceptance === 'integration' || row.environment !== 'prod' || gate.release, 'Production requires release evidence');
    if (acceptance === 'feedback' || acceptance === 'integration') {
      ensure(!gate.release && gate.architecture === false, 'Feedback policy cannot admit releases');
      ensure(!gate.integrations || row.environment !== 'dev', 'Integrations require a formal stage');
      if (acceptance === 'integration' && row.environment === 'prod') ensure(gate.integrations === true, 'Missing production integration gate');
    }
    ensure(rapid || row.environment === 'dev' || gate.scope === 'all', 'Non-dev requires every module');
    ensure(!gate.release || row.environment !== 'dev', 'Formal gates require a non-dev environment');
  }
  const quality = await qualityConfig(root);
  quality.modules.forEach(validateModule);
  const release = components.includes('release') ? await releaseConfig(root) : null;
  if (acceptance === 'integration') ensure(release, 'Integration acceptance requires release component');
  if (release) {
    ensure(quality.project === release.project, 'Project mismatch');
    for (const row of branches)
      if (gates[row.gate].release)
        ensure(
          Object.hasOwn(release.environments, row.environment),
          'Missing release environment ' + row.environment,
        );
  }
  const kitDigest = engineDigest();
  const policyDigest = digest({
    kitDigest,
    acceptance: acceptance ?? null,
    profile: branchPolicy.profile ?? null,
    branches,
    gates,
    tests,
    quality,
    release,
    registry:
      components.includes('architecture') && existsSync(target(root, 'engineering/testing/registry/suites.json'))
        ? readFileSync(target(root, 'engineering/testing/registry/suites.json'), 'utf8')
        : null,
  });
  return {
    branches,
    gates,
    tests,
    quality,
    release,
    checks,
    policyDigest,
    kitDigest,
    acceptance: acceptance ?? null,
    profile: branchPolicy.profile ?? null,
  };
}

export function resolveGate(config, branch, event, requestedEnvironment) {
  ensure(validBranch(branch), 'Invalid branch name');
  ensure(config.tests.events.includes(event), 'Disabled trigger: ' + event);
  const segments = branch.split('/');
  const exact = config.branches.find((b) => b.pattern === branch);
  const matches = exact
    ? [exact]
    : config.branches.filter(({ pattern }) => {
        const parts = pattern.split('/');
        return parts.length === segments.length && parts.every((part, i) => part === '*' || part === segments[i]);
      });
  ensure(matches.length === 1, 'Missing or ambiguous branch mapping: ' + branch);
  const row = matches[0];
  const environment = resolveBranchEnvironment({
    branches: { [branch]: row.environment },
    environments: [row.environment],
    branch,
    environment: requestedEnvironment,
  });
  const gate = event === 'pre-commit' ? 'precommit' : row.gate;
  const rule = config.gates[gate];
  ensure(!rule.release || config.release, 'Enable release for this branch');
  return {
    branch,
    event,
    environment,
    gate,
    ...rule,
    architecture: rule.release || rule.architecture === true,
    ...((config.profile === 'rapid' && !config.acceptance) || ['feedback','integration'].includes(config.acceptance) ? { feedbackOnly: true } : {}),
  };
}
