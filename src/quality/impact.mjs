import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { runTasks, validateTasks } from '../parallel/index.mjs';

const git = promisify(execFile);
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isSha = (value) => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) && !/^0+$/.test(value);

// No lossy JSON coercions (functions, array holes, accessors, NaN) in evidence keys.
// The executor sees the same immutable definition that was hashed.
function snapshot(value) {
  if (value === null || ['string', 'boolean'].includes(typeof value) || (Number.isFinite(value) && !Object.is(value, -0))) return value;
  if (typeof value !== 'object') throw new Error('Expected plain JSON data');
  const array = Array.isArray(value);
  const keys = Object.keys(value);
  if (
    (!array && Object.getPrototypeOf(value) !== Object.prototype) ||
    (array && (keys.length !== value.length || keys.some((key, i) => key !== String(i)))) ||
    Reflect.ownKeys(value).length !== keys.length + Number(array)
  ) throw new Error('Expected plain JSON data');
  const entries = keys.map((key) => {
    const prop = Object.getOwnPropertyDescriptor(value, key);
    if (!('value' in prop)) throw new Error('Expected plain JSON data');
    return [key, snapshot(prop.value)];
  });
  return Object.freeze(array ? entries.map(([, item]) => item) : Object.fromEntries(entries));
}

function validPath(file) {
  return typeof file === 'string' && !/[\\\0*?]/.test(file) && !/^[A-Za-z]:/.test(file) &&
    !file.split('/').some((part) => !part || part === '.' || part === '..');
}

export async function gitChangedPaths(root, baseSha, candidateSha) {
  if (!isSha(baseSha) || !isSha(candidateSha)) throw new Error('Expected full revisions');
  // --no-renames preserves both sides of a move. No text conversion, path quoting or replacement objects.
  const { stdout } = await git('git', [
    '--no-replace-objects', 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=none',
    '--name-only', '-z', baseSha + '^{commit}', candidateSha + '^{commit}', '--',
  ], { cwd: root, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  const names = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout).split('\0');
  if (names.pop() !== '') throw new Error('Incomplete git diff');
  return names;
}

function paths(list) {
  if (!Array.isArray(list) || !list.every(validPath)) throw new Error('Expected literal relative input paths');
}
const matches = (file, inputs) => inputs.some((input) => file === input || file.startsWith(input + '/'));

// Inputs are literal files or directory roots. Owners declare module dependencies
// separately from execution dependencies. A task can belong to multiple modules.
export function planImpact({ modules, tasks, changedPaths, globalInputs = [] }) {
  const graph = snapshot({ modules, tasks, globalInputs });
  ({ modules, tasks, globalInputs } = graph);
  if (!Array.isArray(modules) || !modules.length || !tasks?.length) throw new Error('Empty impact graph');
  validateTasks(tasks);
  validateTasks(modules.map(({ id, dependsOn }) => ({ id, dependsOn, reason: 'module dependency' })));
  paths(globalInputs);
  const owners = new Map(tasks.map((task) => [task.id, []]));
  for (const module of modules) {
    paths(module.inputs);
    if (!module.inputs.length || !Array.isArray(module.tasks) || !module.tasks.length)
      throw new Error('Missing module inputs or tasks');
    for (const id of module.tasks) {
      if (!owners.has(id)) throw new Error('Unknown task ' + id);
      owners.get(id).push(module.id);
    }
  }
  const affected = new Set(), selected = new Set(), unknownPaths = [];
  let full = !Array.isArray(changedPaths) || !changedPaths.length || [...owners.values()].some((ids) => !ids.length);
  if (Array.isArray(changedPaths)) {
    for (const file of changedPaths) {
      if (!validPath(file)) {
        full = true;
        continue;
      }
      const direct = modules.filter((m) => matches(file, m.inputs));
      if (matches(file, globalInputs)) full = true;
      else if (!direct.length) {
        full = true;
        unknownPaths.push(file);
      }
      for (const m of direct) affected.add(m.id);
    }
  }
  // A changed prerequisite can invalidate consumers even across module boundaries.
  // A prerequisite needed solely for execution is not itself a changed input.
  let previous;
  do {
    previous = affected.size + selected.size;
    for (const m of modules) {
      if (full || m.dependsOn?.some((id) => affected.has(id))) affected.add(m.id);
      if (affected.has(m.id)) for (const id of m.tasks) selected.add(id);
    }
    for (const task of tasks) {
      if (full || task.dependsOn?.some((id) => selected.has(id))) selected.add(task.id);
      if (!selected.has(task.id)) continue;
      for (const id of owners.get(task.id)) affected.add(id);
    }
  } while (previous !== affected.size + selected.size);
  // Add only the prerequisite closure, without fanning out to unrelated consumers.
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  for (const id of selected) {
    for (const dep of taskById.get(id).dependsOn ?? []) selected.add(dep);
  }
  return snapshot({
    graphDigest: digest(graph), full, unknownPaths,
    modules: modules.map((m) => m.id).filter((id) => affected.has(id)),
    tasks: tasks.filter((task) => selected.has(task.id)),
  });
}

const sessions = new WeakMap();
const validDigest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value);

// Trusted coordinator API. Only execute() can mint evidence. It owns isolation,
// exact snapshot verification and validation of the task's pass criteria. The
// caller supplies digests over the complete input and dependency closure, never
// read from candidate-authored JSON. No receipt import or persistence.
export function createEvidenceSession({ project, trustDomain, execute }) {
  if (![project, trustDomain].every((v) => typeof v === 'string' && v.trim()) || typeof execute !== 'function')
    throw new Error('Expected project, trust domain and trusted executor');
  const evidence = new Map();
  async function run(definition, context, graphDigest = null, previous = new Map()) {
    const task = snapshot(definition);
    if (graphDigest === null) validateTasks([task]);
    const { candidateSha, policyDigest, inputDigest, environmentDigest, dependencyDigest, signal } = context;
    if (!isSha(candidateSha)) throw new Error('Expected full candidate SHA');
    const digests = [policyDigest, inputDigest, environmentDigest, dependencyDigest];
    const prerequisites = (task.dependsOn ?? []).map((id) => previous.get(id));
    const reusable = task.reuse?.deterministic === true && task.reuse.isolated === true &&
      digests.every(validDigest) && prerequisites.every(validDigest) && graphDigest !== false;
    const key = reusable ? digest([project, trustDomain, graphDigest, task, digests, prerequisites]) : null;
    const cancelled = () => Object.freeze({ id: task.id, status: 'cancelled' });
    if (signal?.aborted) return cancelled();
    const cached = key && evidence.get(key);
    const outcome = cached?.result ?? snapshot(await execute(task, Object.freeze({
      candidateSha, policyDigest, inputDigest, environmentDigest, dependencyDigest, signal,
    })));
    if (signal?.aborted) return cancelled();
    if (outcome.id !== task.id || typeof outcome.status !== 'string') throw new Error('Invalid task result');
    if (key && outcome.status === 'passed') {
      if (!cached) evidence.set(key, { result: outcome, candidateSha });
      previous.set(task.id, key);
    }
    return Object.freeze({
      ...outcome, reused: Boolean(cached), candidateSha, originSha: cached?.candidateSha ?? candidateSha,
    });
  }
  const session = Object.freeze({ run: (task, context) => run(task, context) });
  sessions.set(session, run);
  return session;
}

export async function runImpactPlan(graph, { session, candidateSha, contextFor, signal, limit, onResult }) {
  const run = sessions.get(session);
  if (!run || !isSha(candidateSha)) throw new Error('Expected trusted session and full candidate SHA');
  const plan = planImpact(graph);
  const previous = new Map();
  const results = await runTasks(plan.tasks, async (task) => {
    const context = await contextFor?.(task, plan);
    return run(task, { ...context, candidateSha, signal }, plan.full ? false : plan.graphDigest, previous);
  }, { signal, limit, onResult });
  return { plan, results, ok: !signal?.aborted && results.length > 0 && results.every((r) => r.status === 'passed') };
}
