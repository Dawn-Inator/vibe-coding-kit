import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';

const kit = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const templateRoot = join(kit, 'templates/delivery');
import { componentNames as names, assertDependencies, validateVersion } from './catalog.mjs';
import { recordChange, rollback } from './history.mjs';
const statePath = '.vibe-coding/delivery/install.json';
const workflows = { quality: '.github/workflows/kit-module.yml', build: '.github/workflows/kit-build.yml' };
const ignoreLine = '/.kit-delivery/';
const digest = (data) => createHash('sha256').update(data).digest('hex');
const json = (data) => Buffer.from(`${JSON.stringify(data, null, 2)}\n`);
const safe = (p) =>
  typeof p === 'string' &&
  p &&
  !isAbsolute(p) &&
  !p.includes('\\') &&
  p.split('/').every((x) => x && x !== '.' && x !== '..');
export function target(root, path) {
  if (!safe(path)) throw new Error(`Unsafe path: ${path}`);
  const absolute = resolve(root, path);
  const rel = relative(root, absolute);
  if (rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel))
    throw new Error(`Path escapes project: ${path}`);
  let current = root;
  if (lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory())
    throw new Error('Project root must be a real directory');
  for (const part of path.split('/')) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) throw new Error(`Symlink is not allowed: ${current}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return absolute;
}
function read(root, path) {
  const full = target(root, path);
  try {
    return readFileSync(full);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function loadState(root) {
  const content = read(root, statePath);
  if (!content) return null;
  let state;
  try {
    state = JSON.parse(content.toString());
  } catch {
    throw new Error('Invalid delivery install state');
  }
  if (
    state.version !== 1 ||
    !Array.isArray(state.components) ||
    state.components.some((x) => !names.includes(x)) ||
    !state.files ||
    typeof state.files !== 'object' ||
    Array.isArray(state.files) ||
    Object.entries(state.files).some(([p, h]) => !safe(p) || !/^[a-f0-9]{64}$/.test(h))
  )
    throw new Error('Invalid delivery install state');
  validateVersion(state);
  for (const path of Object.keys(state.files)) {
    if (path.startsWith('.github/workflows/') && !Object.values(workflows).includes(path))
      throw new Error(`Unrecognized managed workflow: ${path}`);
  }
  return state;
}
function tree(src, destination, entries) {
  if (!existsSync(src)) throw new Error(`Missing template: ${src}`);
  if (lstatSync(src).isSymbolicLink()) throw new Error(`Symlink template: ${src}`);
  if (lstatSync(src).isDirectory()) {
    for (const name of readdirSync(src).sort()) tree(join(src, name), `${destination}/${name}`, entries);
  } else if (lstatSync(src).isFile())
    entries.set(destination, { data: readFileSync(src), mode: lstatSync(src).mode & 0o777 });
  else throw new Error(`Unsupported template: ${src}`);
}
function template(entries, source, dest) {
  tree(join(templateRoot, source), dest, entries);
}
function selections(value) {
  const parts =
    typeof value === 'string'
      ? value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  if (new Set(parts).size !== parts.length || parts.some((s) => !names.includes(s)))
    throw new Error(`--components must be a comma-separated selection of ${names.join(', ')}`);
  return parts;
}
function yesNo(value, flag, fallback = false) {
  if (value === undefined) return fallback;
  if (value === 'yes') return true;
  if (value === 'no') return false;
  throw new Error(`--${flag} must be yes or no`);
}
async function choose(options) {
  if (options.components !== undefined) return selections(options.components);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Pass --components in non-interactive mode');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return selections(
      await prompt.question(`Select components (${names.join(', ')}), comma separated; empty for none: `),
    );
  } finally {
    prompt.close();
  }
}
function planTemplates(components, pool, example, github, setup = false) {
  const entries = new Map();
  if (components.includes('cloud-agent')) template(entries, 'cloud-agent/project.json', '.vibe-coding/delivery/cloud-agent.json');
  if (components.includes('architecture') && !setup)
    template(entries, 'suites.json', 'engineering/testing/registry/suites.json');
  if (components.includes('quality')) template(entries, 'quality.json', '.vibe-coding/delivery/quality.json');
  if (components.includes('pool')) template(entries, `pool/${pool === 'exclusive' && setup ? 'shared' : pool}.json`, '.vibe-coding/delivery/pool.json');
  if (components.includes('build') && !setup) template(entries, 'build', '.vibe-coding/delivery/build');
  if (components.includes('release')) template(entries, 'release.json', '.vibe-coding/delivery/release.json');
  if (components.includes('topology') && !setup) template(entries, 'network', '.vibe-coding/delivery/network');
  if (example) template(entries, 'example', '');
  if (github)
    for (const component of components) {
      const path = workflows[component];
      if (path) template(entries, `github/${path.split('/').at(-1)}`, path);
    }
  return new Map([...entries].map(([key, value]) => [key.replace(/^\//, ''), value]));
}
function difference(current, desired) {
  const a = current.toString('utf8').split('\n');
  const b = desired.toString('utf8').split('\n');
  const lines = [];
  for (let i = 0; i < Math.max(a.length, b.length) && lines.length < 8; i++) if (a[i] !== b[i]) lines.push(i + 1);
  return { currentSha256: digest(current), proposedSha256: digest(desired), differingLines: lines };
}
// Preflight all paths before any mutation, and roll back writes if a later write fails.
export function applyTransaction(root, writes, { beforeCommit = () => {} } = {}) {
  const staged = [];
  const committed = [];
  const directories = [];
  try {
    for (const [path, content, before, requestedMode] of writes) {
      const full = target(root, path);
      let dir = dirname(full);
      const pending = [];
      while (dir !== root && !existsSync(dir)) {
        pending.push(dir);
        dir = dirname(dir);
      }
      for (const item of pending.reverse()) {
        mkdirSync(item);
        directories.push(item);
      }
      target(root, path);
      const tmp = `${full}.kit-tmp-${randomBytes(8).toString('hex')}`;
      const mode = before === null ? (requestedMode ?? 0o644) : lstatSync(full).mode & 0o777;
      if (content !== null) writeFileSync(tmp, content, { flag: 'wx', mode });
      staged.push({ path, full, tmp, before, content, mode });
    }
    for (const item of staged) {
      beforeCommit(item.path);
      const actual = read(root, item.path);
      if ((actual === null) !== (item.before === null) || (actual && !actual.equals(item.before)))
        throw new Error(`File changed during installation: ${item.path}`);
      if (item.content === null) unlinkSync(item.full);
      else renameSync(item.tmp, item.full);
      committed.push(item);
    }
  } catch (error) {
    const rollbackErrors = [];
    for (const item of committed.reverse()) {
      try {
        target(root, item.path);
        const actual = read(root, item.path);
        if (item.content === null ? actual !== null : !actual || !actual.equals(item.content))
          throw new Error('file changed since commit; manual recovery required');
        if (item.before === null) unlinkSync(item.full);
        else {
          const tmp = `${item.full}.kit-rollback-${randomBytes(8).toString('hex')}`;
          writeFileSync(tmp, item.before, { flag: 'wx', mode: item.mode });
          renameSync(tmp, item.full);
        }
      } catch (rollbackError) {
        rollbackErrors.push(`${item.path}: ${rollbackError.message}`);
      }
    }
    for (const item of staged) {
      try {
        unlinkSync(item.tmp);
      } catch (e) {
        if (e.code !== 'ENOENT') rollbackErrors.push(e.message);
      }
    }
    for (const dir of directories.reverse()) {
      try {
        rmdirSync(dir);
      } catch (e) {
        if (e.code !== 'ENOTEMPTY' && e.code !== 'ENOENT') rollbackErrors.push(e.message);
      }
    }
    throw new Error(
      `${error.message}${rollbackErrors.length ? `; rollback incomplete: ${rollbackErrors.join('; ')}` : '; changes rolled back'}`,
    );
  }
}
async function install(root, action, options, setup = null) {
  const previous = loadState(root);
  if (action === 'upgrade' && !previous) throw new Error('Delivery is not initialized');
  const components = setup
    ? [
        ...new Set([
          ...(previous?.components || []).filter(
            (name) => (!['ops', 'platform', 'architecture', 'release', 'cloud-agent'].includes(name) || setup.components.includes(name)) && !(setup.config.testing === 'off' && ['quality', 'pool', 'policy', 'coordinator'].includes(name)),
          ),
          ...setup.components,
        ]),
      ]
    : options.components !== undefined || !previous
      ? await choose(options)
      : previous.components;
  if (!setup && action === 'upgrade' && options.components === undefined && components.includes('topology') && !components.includes('estate') && !previous?.estateDisabled) components.push('estate');
  assertDependencies(components);
  let pool = setup?.config.pool || options.pool || previous?.pool;
  if (!pool && components.includes('pool') && process.stdin.isTTY && process.stdout.isTTY && !options.check) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      pool = (await prompt.question('Pool layout (shared/dedicated/mixed/exclusive) [shared]: ')).trim() || 'shared';
    } finally {
      prompt.close();
    }
  }
  pool ||= 'shared';
  if (!['shared', 'dedicated', 'mixed', 'exclusive'].includes(pool))
    throw new Error('--pool must be shared, dedicated, mixed, or exclusive');
  const example = setup
    ? previous?.example || false
    : yesNo(options.example, 'example', previous?.example || false);
  const github = setup ? setup.config.github : yesNo(options.github, 'github', previous?.github || false);
  if (
    previous &&
    previous.components.some(
      (name) => !components.includes(name) && !(setup && (['ops', 'platform', 'architecture', 'release', 'cloud-agent'].includes(name) || (setup.config.testing === 'off' && ['quality', 'pool', 'policy', 'coordinator'].includes(name)))),
    )
  )
    throw new Error('Use delivery disable to deactivate components and their managed workflows before upgrading');
  const entries = planTemplates(components, pool, example, github, !!setup);
  if (components.includes('ops') && !setup) {
    const { makeConfig } = await import('../ops/index.mjs');
    entries.set('.vibe-coding/delivery/ops.json', { data: json(makeConfig('all', 'standard')), mode: 0o644 });
  }
  if (components.includes('platform') && !setup) {
    const { makeConfig } = await import('../platform/index.mjs');
    entries.set('.vibe-coding/delivery/platform.json', { data: json(makeConfig('all', 'standard')), mode: 0o644 });
  }
  if (components.includes('estate') && !setup) {
    const { createEstate } = await import('../estate/model.mjs');
    entries.set('.vibe-coding/delivery/estate.json', { data: json(createEstate({ profile: 'standard', ops: [] }, {})), mode: 0o644 });
  }
  let policy = previous?.policy;
  if (components.includes('policy')) {
    if (!components.includes('quality')) throw new Error('Select quality with policy');
    const { selectPolicy } = await import('../policy/selection.mjs');
    const policyOptions = setup
      ? {
          ...options,
          branchMode: setup.config.profile,
          testMode: setup.config.testMode,
          trigger: setup.config.trigger,
          acceptance: setup.config.acceptance ?? (setup.config.profile === 'rapid' ? 'feedback' : 'release'),
        }
      : options;
    policy = await selectPolicy(policyOptions, policy);
    for (const [name, data] of Object.entries(policy.files)) {
      entries.set('.vibe-coding/delivery/' + name, { data: json(data), mode: 0o644 });
    }
    policy = policy.selection;
    if (['pre-commit', 'mixed'].includes(policy.trigger))
      template(entries, 'policy/pre-commit.mjs', '.vibe-coding/delivery/triggers/pre-commit.mjs');
    if (['push', 'pr', 'mixed'].includes(policy.trigger))
      template(entries, 'policy/github.mjs', '.vibe-coding/delivery/triggers/github.mjs');
  } else if (!setup && ['branchMode', 'testMode', 'trigger'].some((k) => options[k] !== undefined)) {
    throw new Error('Policy options require --components including policy');
  }
  if (setup && components.includes('cloud-agent')) {
    const key = '.vibe-coding/delivery/cloud-agent.json';
    const currentTemplate = entries.get(key);
    const value = JSON.parse(currentTemplate.data.toString('utf8'));
    value.project = setup.config.projectId ?? 'project';
    if (setup.config.executor === 'cloud-agent' && !value.operations.includes('module-test')) value.operations.push('module-test');
    entries.set(key, { ...currentTemplate, data: json(value) });
  }
  if (setup) {
    // A disabled test setup still declares branch mappings in machine-readable form.
    if (!components.includes('policy')) {
      const { selectPolicy } = await import('../policy/selection.mjs');
      const selected = await selectPolicy({
        branchMode: setup.config.profile,
        testMode: setup.config.testMode,
        trigger: setup.config.trigger,
        acceptance: setup.config.acceptance ?? (setup.config.profile === 'rapid' ? 'feedback' : 'release'),
        check: true,
      });
      entries.set('.vibe-coding/delivery/branch-policy.json', {
        data: json(selected.files['branch-policy.json']),
        mode: 0o644,
      });
    }
    for (const [path, value] of Object.entries(setup.files)) {
      if (!safe(path)) throw new Error(`Unsafe generated path: ${path}`);
      entries.set(path, { data: typeof value === 'string' ? Buffer.from(value) : json(value), mode: 0o644 });
    }
  }
  const files = { ...(previous?.files || {}) };
  const conflicts = [];
  const writes = [];
  const unmanaged = [];
  const customized = [];
  for (const [path, { data, mode }] of entries) {
    if (path === statePath || path === '.gitignore') throw new Error(`Reserved install path: ${path}`);
    const current = read(root, path);
    if (current && !current.equals(data) && (!files[path] || digest(current) !== files[path])) {
      if (files[path] && digest(data) === files[path]) {
        customized.push(path);
        continue;
      }
      conflicts.push({ path, ...difference(current, data) });
      continue;
    }
    if (current && !files[path]) {
      unmanaged.push(path);
      continue;
    }
    files[path] = digest(data);
    if (!current || !current.equals(data)) writes.push([path, data, current, mode]);
  }
  {
    const obsolete = new Set(setup ? ['.vibe-coding/delivery/network/fleet.json', '.vibe-coding/delivery/network/aliyun.json'] : []);
    for (const path of Object.values(workflows)) if (!github) obsolete.add(path);
    if (setup) for (const path of ['.vibe-coding/delivery/triggers/pre-commit.mjs', '.vibe-coding/delivery/triggers/github.mjs']) if (!entries.has(path)) obsolete.add(path);
    for (const path of obsolete) {
      if (!files[path] || entries.has(path)) continue;
      const current = read(root, path);
      if (current && digest(current) !== files[path]) { conflicts.push({ path, currentSha256: digest(current), managedSha256: files[path] }); continue; }
      if (current) writes.push([path, null, current]);
      delete files[path];
    }
  }
  const ignore = read(root, '.gitignore');
  const ignoreText = ignore?.toString('utf8') || '';
  if (!ignoreText.split(/\r?\n/).includes(ignoreLine))
    writes.push([
      '.gitignore',
      Buffer.from(`${ignoreText}${ignoreText && !ignoreText.endsWith('\n') ? '\n' : ''}${ignoreLine}\n`),
      ignore,
    ]);
  const state = {
    version: 1,
    configVersion: 2,
    components,
    pool,
    example,
    github,
    ...(policy && { policy }),
    ...(previous?.estateDisabled && !components.includes('estate') && { estateDisabled: true }),
    ...((setup?.config || previous?.onboarding) && { onboarding: setup?.config || previous.onboarding }),
    files,
  };
  const stateBefore = read(root, statePath);
  const next = json(state);
  if (!stateBefore || !stateBefore.equals(next)) writes.push([statePath, next, stateBefore]);
  else if (writes.some(([path]) => path !== '.gitignore')) writes.push([statePath, next, stateBefore]);
  if (conflicts.length) return { ok: false, action, conflicts, unmanaged, customized, writes: [] };
  let historyWarning;
  if (previous && writes.length) {
    const history = recordChange(root, writes, previous, state, read, { onWarning: message => { historyWarning = message; } });
    writes.push(...history);
  }
  if (!options.check) applyTransaction(root, writes);
  return {
    ok: true,
    action,
    check: !!options.check,
    components,
    ...(policy && { policy }),
    ...(previous?.estateDisabled && !components.includes('estate') && { estateDisabled: true }),
    ...(setup && { onboarding: setup.config, summary: setup.summary, machines: setup.machines }),
    pool,
    example,
    github,
    writes: writes.map(([p]) => p),
    unmanaged,
    customized,
    ...(historyWarning && { historyWarning }),
  };
}
async function doctor(root) {
  const state = loadState(root);
  if (!state) return { ok: false, problems: ['Delivery is not initialized'] };
  const problems = [];
  const customized = [];
  for (const [path, expected] of Object.entries(state.files)) {
    const current = read(root, path);
    if (!current) { problems.push(`${path}: missing`); continue; }
    const modified = digest(current) !== expected;
    if (modified && (path.startsWith('.github/workflows/') || path.startsWith('.vibe-coding/delivery/triggers/'))) { problems.push(`${path}: modified executable`); continue; }
    if (path.endsWith('.json')) {
      try {
        const value = JSON.parse(current.toString('utf8'));
        let errors = [];
        if (path.endsWith('/estate.json')) errors = (await import('../estate/model.mjs')).validateEstate(value);
        else if (path.endsWith('/network/topology.json') || path.endsWith('/network/fleet.json') || path.endsWith('/network/aliyun.json')) errors = (await import('../topology/index.mjs')).validate(value);
        else if (path.endsWith('/ops.json')) errors = (await import('../ops/index.mjs')).validate(value);
        else if (path.endsWith('/cloud-agent.json')) (await import('../cloud-agent/contract.mjs')).validateProject(value);
        else if (path.endsWith('/platform.json')) errors = (await import('../platform/index.mjs')).validate(value);
        else if (path.endsWith('/onboarding.json')) (await import('../onboarding/choices.mjs')).normalizeSetup(value);
        else if (path.endsWith('/pool.json')) { const result = await (await import('../pool/index.mjs')).run(root, 'plan'); if (!result.ok) throw new Error(result.error || 'Invalid pool configuration'); }
        else if (path.endsWith('/quality.json')) await (await import('../quality/index.mjs')).config(root);
        else if (path.endsWith('/release.json')) await (await import('../release/index.mjs')).config(root);
        if (errors.length) throw new Error(errors.join('; '));
      } catch (error) { problems.push(`${path}: invalid: ${error.message}`); continue; }
    }
    if (modified) customized.push(path);
  }
  if (!(read(root, '.gitignore')?.toString('utf8') || '').split(/\r?\n/).includes(ignoreLine))
    problems.push('.gitignore: runtime ignore missing');
  if (state.onboarding?.executor === 'cloud-agent') {
    try {
      const value = JSON.parse(read(root, '.vibe-coding/delivery/cloud-agent.json').toString('utf8'));
      if (!Array.isArray(value.operations) || !value.operations.includes('module-test')) problems.push('.vibe-coding/delivery/cloud-agent.json: cloud-agent executor requires module-test operation');
    } catch { problems.push('.vibe-coding/delivery/cloud-agent.json: cannot check module-test operation'); }
  }
  const reports = {};
  if (state.onboarding) {
    const { checkProject } = await import('../onboarding/project.mjs');
    problems.push(...await checkProject(root, state));
  }
  if (state.components.includes('policy')) {
    const { inspectPolicy } = await import('../policy/index.mjs');
    reports.policy = await inspectPolicy(root, state.components);
  }
  if (state.components.includes('architecture')) {
    const { audit } = await import('../architecture/index.mjs');
    reports.architecture = await audit(root, state.components);
  }
  return {
    ok: !problems.length && Object.values(reports).every((r) => r.ok),
    components: state.components,
    problems,
    customized,
    ...reports,
  };
}
function disable(root, options) {
  const state = loadState(root);
  if (!state) throw new Error('Delivery is not initialized');
  const disabled = options.components === undefined ? state.components : selections(options.components);
  if (state.components.includes('policy') && !disabled.includes('policy') && disabled.includes('quality'))
    throw new Error('Disable policy with its required components');
  const files = { ...state.files };
  const writes = [];
  const conflicts = [];
  // Only workflows belonging to the disabled components may be removed.
  const disabledWorkflows = new Set(disabled.map((item) => workflows[item]).filter(Boolean));
  for (const [path, hash] of Object.entries(files)) {
    if (!disabledWorkflows.has(path)) continue;
    const current = read(root, path);
    if (current && digest(current) !== hash) {
      conflicts.push({ path, currentSha256: digest(current), managedSha256: hash });
      continue;
    }
    if (current) writes.push([path, null, current]);
    delete files[path];
  }
  if (conflicts.length) return { ok: false, conflicts, disabled: [] };
  const remaining = state.components.filter((item) => !disabled.includes(item));
  const next = {
    ...state,
    components: remaining,
    ...(disabled.includes('estate') && { estateDisabled: true }),
    github: state.github && remaining.some((item) => Object.hasOwn(workflows, item)),
    ...(state.onboarding &&
      disabled.some((item) => state.components.includes(item)) && { onboardingNeedsReconfigure: true }),
    files,
  };
  const before = read(root, statePath);
  const after = json(next);
  if (!before.equals(after)) writes.push([statePath, after, before]);
  else if (writes.length) writes.push([statePath, after, before]);
  let historyWarning;
  const history = writes.length ? recordChange(root, writes, state, next, read, { onWarning: message => { historyWarning = message; } }) : [];
  writes.push(...history);
  if (!options.check) applyTransaction(root, writes);
  return {
    ok: true,
    disabled,
    components: next.components,
    check: !!options.check,
    removedWorkflows: writes
      .filter(([p, content]) => p.startsWith('.github/workflows/') && content === null)
      .map(([p]) => p),
    retainedFiles: Object.keys(files),
    ...(historyWarning && { historyWarning }),
  };
}
async function locked(root, operation) {
  const path = '.kit-delivery-install.lock';
  const full = target(root, path);
  const token = `${process.pid}:${randomBytes(16).toString('hex')}\n`;
  try {
    writeFileSync(full, token, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new Error('Another delivery install is active or its lock remains: .kit-delivery-install.lock');
    throw error;
  }
  try {
    return await operation();
  } finally {
    const current = read(root, path);
    if (!current || current.toString() !== token)
      throw new Error('Delivery install lock changed; inspect it before retrying');
    unlinkSync(full);
  }
}
export async function run(root, action, options = {}) {
  root = resolve(root);
  if (['init', 'upgrade', 'setup', 'disable'].includes(action)) {
    if (options.positional && options.positional.length !== 1)
      throw new Error(`Unexpected delivery ${action} arguments`);
    const baseKeys = new Set(['command', 'positional', 'skill', 'optional', 'projectRoot', 'check']);
    const supplied = Object.keys(options).filter((key) => !baseKeys.has(key));
    const choices = {
      setup: [
        'profile',
        'testing',
        'machines',
        'provider',
        'slots',
        'source',
        'pool',
        'github',
        'autoStop',
        'builds',
        'buildPool',
        'topology',
        'ops',
        'platform',
        'cloudAgent',
        'executor',
        'projectId',
        'modules',
        'moduleInputs',
        'acceptance',
        'trigger',
        'testMode',
        'confirm',
      ],
      init: ['components', 'pool', 'example', 'github', 'branchMode', 'testMode', 'trigger'],
      upgrade: ['components', 'pool', 'example', 'github', 'branchMode', 'testMode', 'trigger'],
      disable: ['components'],
    };
    const unsupported = supplied.filter((key) => !choices[action].includes(key));
    if (unsupported.length || options.skill?.length || options.optional?.length)
      throw new Error(`Unsupported delivery ${action} options: ${unsupported.join(', ') || 'skill/optional'}`);
    if (action === 'setup') {
      const { chooseSetup } = await import('../onboarding/choices.mjs');
      const { setupPlan } = await import('../onboarding/plan.mjs');
      const current = loadState(root);
      if (current && !current.onboarding) {
        const extra = supplied.filter((key) => !['cloudAgent', 'confirm'].includes(key));
        if (options.cloudAgent === undefined || extra.length) throw new Error('Existing delivery installation predates setup; use upgrade/disable or specify only --cloud-agent yes|no');
        if (options.confirm !== undefined && !['yes', 'no'].includes(options.confirm)) throw new Error('confirm must be yes or no');
        if (options.confirm === 'no') return { ok: true, action, declined: true, writes: [] };
        if (!['yes', 'no', true, false].includes(options.cloudAgent)) throw new Error('cloudAgent must be yes or no');
        const enable = options.cloudAgent === 'yes' || options.cloudAgent === true;
        if (enable === current.components.includes('cloud-agent')) return { ok: true, action, unchanged: true, writes: [] };
        const expected = JSON.stringify(current);
        const operation = () => {
          if (JSON.stringify(loadState(root)) !== expected) throw new Error('Delivery setup changed while choices were being made; retry');
          return enable
            ? install(root, 'upgrade', { components: [...current.components, 'cloud-agent'].join(','), check: options.check })
            : disable(root, { components: 'cloud-agent', check: options.check });
        };
        return options.check ? operation() : locked(root, operation);
      }
      if (current?.onboardingNeedsReconfigure && !supplied.length)
        throw new Error('Components were disabled; explicitly reconfigure delivery setup');
      if (current?.onboarding && !supplied.length)
        return { ok: true, action, unchanged: true, onboarding: current.onboarding, writes: [] };
      const requestedRemoteForExecutor = (testing) => ['remote', 'hybrid'].includes(testing);
      const prior = current?.onboarding || {};
      const inherited = { ...prior };
      if (options.testing === 'off' && prior.testing !== 'off') {
        for (const key of ['modules', 'moduleInputs', 'acceptance', 'trigger', 'testMode', 'executor'])
          if (options[key] === undefined) delete inherited[key];
        if (options.buildPool === undefined && prior.buildPool === 'shared') delete inherited.buildPool;
      }
      if (options.pool === 'exclusive' && options.slots === undefined && prior.pool !== 'exclusive') delete inherited.slots;
      if (options.testing !== 'off' && !options.modules && Array.isArray(prior.modules) && !prior.modules.length && ['dedicated', 'mixed'].includes(prior.pool)) {
        const quality = read(root, '.vibe-coding/delivery/quality.json');
        if (quality) {
          const saved = JSON.parse(quality.toString());
          if (Array.isArray(saved.modules) && saved.modules.length) inherited.modules = saved.modules.map(item => item.id);
        }
      }

      if (options.profile !== undefined) {
        delete inherited.scale;
        if (options.profile === 'rapid' && options.acceptance === undefined) delete inherited.acceptance;
        if (options.topology === undefined && (options.profile === 'scale' || (options.profile === 'standard' && prior.profile === 'rapid'))) inherited.topology = true;
      }
      const wasRemote = ['remote', 'hybrid'].includes(prior.testing);
      if (wasRemote && prior.executor === undefined && ['remote', 'hybrid'].includes(options.testing ?? prior.testing) && options.executor === undefined) inherited.executor = 'coordinator';
      if (options.testing !== undefined && options.testing !== prior.testing && options.executor === undefined && !(wasRemote && ['remote', 'hybrid'].includes(options.testing) && prior.executor === undefined)) delete inherited.executor;
      if ((options.cloudAgent === 'no' || options.cloudAgent === false) && options.executor === undefined && inherited.executor === 'cloud-agent') inherited.executor = requestedRemoteForExecutor(options.testing ?? prior.testing) ? 'coordinator' : 'local';
      if (options.github !== undefined && options.executor === undefined && (options.github === 'no' || options.github === false) && ['github', 'cloud-agent'].includes(inherited.executor)) inherited.executor = requestedRemoteForExecutor(options.testing ?? prior.testing) ? 'coordinator' : 'local';
      const requestedRemote = ['remote', 'hybrid'].includes(options.testing ?? prior.testing);
      if (
        wasRemote &&
        requestedRemote &&
        !Object.hasOwn(prior, 'provider') &&
        options.provider === undefined &&
        options.confirm !== 'no'
      ) {
        throw new Error(
          'Existing remote setup has no provider. Choose explicitly with delivery setup --provider custom or --provider aliyun; existing GitHub setting will be retained unless changed.',
        );
      }
      if (!wasRemote && requestedRemote) {
        // Local-only defaults are not choices for a newly selected remote fleet.
        for (const key of ['machines', 'github', 'provider'])
          if (options[key] === undefined) delete inherited[key];
      } else if (wasRemote && !requestedRemote) {
        for (const key of ['machines', 'autoStop', 'provider'])
          if (options[key] === undefined) delete inherited[key];
        const builds = options.builds ?? prior.builds;
        const hasBuilds = Array.isArray(builds) ? builds.length > 0 : !!builds && builds !== 'none';
        if ((options.testing ?? prior.testing) === 'off' && options.github === undefined && !hasBuilds)
          delete inherited.github;
      }
      const chosen = await chooseSetup(root, { ...inherited, ...options });
      if (!chosen) return { ok: true, action, declined: true, writes: [] };
      const plan = setupPlan(chosen);
      if (current?.onboarding) {
        if (
          plan.config.testing !== 'off' && current.components.some((name) => ['quality', 'architecture'].includes(name)) &&
          JSON.stringify(inherited.modules) !== JSON.stringify(plan.config.modules)
        )
          throw new Error(
            'Changing modules requires disabling quality, policy, architecture and release first; review retained starter files before reconfiguring',
          );
        const previousPlan = setupPlan({ ...current.onboarding, modules: options.testing === 'off' ? prior.modules : inherited.modules });
        if (
          previousPlan.components.some(
            (name) =>
              !['ops', 'platform', 'architecture', 'release', 'cloud-agent'].includes(name) &&
              current.components.includes(name) &&
              !(plan.config.testing === 'off' && ['quality', 'pool', 'policy', 'coordinator'].includes(name)) &&
              !plan.components.includes(name),
          )
        )
          throw new Error('Use delivery disable before removing previously enabled components');
      }
      const expected = JSON.stringify(current);
      const operation = () => {
        if (JSON.stringify(loadState(root)) !== expected)
          throw new Error('Delivery setup changed while choices were being made; retry');
        return install(root, 'setup', options, plan);
      };
      return options.check ? operation() : locked(root, operation);
    }
    const operation = async () => {
      if (action === 'disable') return disable(root, options);
      const current = loadState(root);
      if (action === 'init' && current?.onboarding)
        throw new Error('This project uses delivery setup; use setup or upgrade rather than init');
      if (action === 'upgrade' && current?.onboarding) {
        if (supplied.length) throw new Error('Use delivery setup to change onboarding settings');
        if (current.onboardingNeedsReconfigure)
          throw new Error('A setup component was disabled; use delivery setup to reconfigure');
        if (
          ['remote', 'hybrid'].includes(current.onboarding.testing) &&
          !Object.hasOwn(current.onboarding, 'provider')
        ) {
          throw new Error(
            'Existing remote setup has no provider. Use delivery setup --provider custom or --provider aliyun to select it explicitly before upgrading; existing GitHub setting will be retained unless changed.',
          );
        }
        const { setupPlan } = await import('../onboarding/plan.mjs');
        let saved = current.onboarding;
        if (['remote', 'hybrid'].includes(saved.testing) && saved.executor === undefined) saved = { ...saved, executor: 'coordinator' };
        if (Array.isArray(saved.modules) && !saved.modules.length && ['dedicated', 'mixed'].includes(saved.pool)) {
          const quality = read(root, '.vibe-coding/delivery/quality.json');
          if (quality) { const parsed = JSON.parse(quality.toString()); if (parsed.modules?.length) saved = { ...saved, modules: parsed.modules.map(item => item.id) }; }
        }
        const plan = setupPlan(saved);
        if (plan.components.some((name) => name !== 'estate' && !current.components.includes(name)))
          throw new Error('A setup component was disabled; use delivery setup to reconfigure');
        return install(root, action, options, plan);
      }
      return install(root, action, options);
    };
    return options.check ? operation() : locked(root, operation);
  }
  if (action === 'rollback') {
    const allowed = new Set(['command', 'positional', 'skill', 'optional', 'projectRoot', 'check', 'confirm']);
    if ((options.positional && (options.positional.length !== 1 || options.positional[0] !== 'rollback')) || options.skill?.length || options.optional?.length || Object.keys(options).some(key => !allowed.has(key))) throw new Error('Usage: delivery rollback [--check] [--confirm yes]');
    const operation = () => rollback(root, options, { read, applyTransaction, loadState });
    return options.check ? operation() : locked(root, operation);
  }
  if (action === 'doctor') return doctor(root);
  if (action === 'test') {
    const state = loadState(root);
    if (!state) throw new Error('Delivery is not initialized');
    const dispatch = await import('../dispatch/index.mjs');
    return dispatch.run(root, options, state.components);
  }
  if (!names.includes(action)) throw new Error(`Unknown delivery command: ${action}`);
  const state = loadState(root);
  if (!state?.components.includes(action)) throw new Error(`Delivery component '${action}' is not enabled`);
  const componentAction = options.positional?.[1];
  if (!componentAction || options.positional.length !== 2)
    throw new Error(`Usage: delivery ${action} <action> [options]`);
  const component = await import(`../${action}/index.mjs`);
  if (action === 'release' && componentAction === 'deploy') {
    const { outcome } = await import('../outcome.mjs');
    let admitted = false;
    let started = false;
    try {
      if (state.onboarding && (state.onboarding.acceptance ?? (state.onboarding.profile === 'rapid' ? 'feedback' : 'release')) !== 'release') throw new Error('Release deploy requires release acceptance');
      if (!options.check && state.components.includes('policy')) {
        const { requireAdmission } = await import('../policy/index.mjs');
        await requireAdmission(root, state.components, options);
        admitted = (options.environment || 'dev') !== 'dev';
      }
      started = true;
      const result = await component.run(root, componentAction, options);
      return { ...result, stages: outcome({ execution: options.check ? 'not-run' : result.ok ? 'passed' : 'failed', deployment: options.check ? 'not-run' : result.ok ? 'passed' : 'failed', admission: admitted ? 'granted' : 'not-granted' }) };
    } catch (error) {
      error.stages = outcome({ execution: options.check ? 'not-run' : 'failed', deployment: started && !options.check ? 'failed' : 'not-run', admission: admitted ? 'granted' : 'not-granted' });
      throw error;
    }
  }
  if (action === 'architecture' || action === 'policy')
    return component.run(root, componentAction, options, state.components);
  return component.run(root, componentAction, options);
}
