// A candidate suite may need several exclusive resources at once. Reserve
// them together, without letting a busy suite block unrelated work.
const validName = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);

function snapshot(value) {
  if (value === null || ['string', 'boolean', 'undefined'].includes(typeof value) || Number.isFinite(value)) return value;
  const array = Array.isArray(value);
  if (typeof value !== 'object' || (!array && Object.getPrototypeOf(value) !== Object.prototype))
    throw new TypeError('Expected plain candidate data');
  const keys = Object.keys(value);
  if (Reflect.ownKeys(value).length !== keys.length + Number(array) ||
      (array && (keys.length !== value.length || keys.some((k, i) => k !== String(i)))))
    throw new TypeError('Expected plain candidate data');
  const entries = keys.map(key => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!('value' in field)) throw new TypeError('Expected plain candidate data');
    return [key, snapshot(field.value)];
  });
  return Object.freeze(array ? entries.map(([, v]) => v) : Object.fromEntries(entries));
}

function plan(suites) {
  if (!Array.isArray(suites)) throw new TypeError('Expected candidate suites');
  const ids = new Set();
  return snapshot(suites).map(suite => {
    if (!suite || !Object.hasOwn(suite, 'id') || !validName(suite.id)) throw new TypeError('Invalid suite id');
    if (ids.has(suite.id)) throw new Error('Duplicate suite id: ' + suite.id);
    ids.add(suite.id);
    const { resources = Object.freeze([]) } = suite;
    if (!Array.isArray(resources) || !resources.every(validName) || new Set(resources).size !== resources.length)
      throw new TypeError('Invalid suite resources: ' + suite.id);
    return Object.freeze({ ...suite, resources });
  });
}

export async function runCandidateSuites(suites, execute, { limit = 2, signal, onResult } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid concurrency limit');
  if (typeof execute !== 'function') throw new TypeError('Expected suite executor');
  if (onResult !== undefined && typeof onResult !== 'function') throw new TypeError('Invalid onResult');
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError('Invalid abort signal');

  const items = plan(suites);
  const pending = new Set(items);
  const active = new Map();
  const held = new Set();
  const results = new Map();
  const errors = [];
  let stopped = false;

  async function report(suite, outcome) {
    const result = Object.freeze({ ...outcome, id: suite.id });
    results.set(suite, result);
    if (result.status !== 'passed') stopped = true;
    try {
      await onResult?.(suite, result);
    } catch (error) {
      stopped = true;
      errors.push(error);
    }
  }

  async function run(suite) {
    let outcome;
    try {
      // A synchronous launch failure must stop the current admission loop
      // before it starts the next suite.
      const started = execute(suite);
      outcome = snapshot(typeof started?.then === 'function' ? await started : started);
      if (!outcome || !Object.hasOwn(outcome, 'status') || !['passed', 'failed', 'cancelled'].includes(outcome.status))
        throw new Error('Invalid suite result');
      if (signal?.aborted && outcome.status === 'passed')
        outcome = { status: 'cancelled', reason: 'Cancelled during execution' };
    } catch (error) {
      outcome = { status: 'failed', reason: error instanceof Error ? error.message : 'Suite execution failed' };
    }
    await report(suite, outcome);
  }

  while (pending.size || active.size) {
    for (const suite of pending) {
      if (stopped || signal?.aborted || active.size >= limit) break;
      if (suite.resources.some(name => held.has(name))) continue;
      pending.delete(suite);
      for (const name of suite.resources) held.add(name);
      active.set(suite, run(suite).finally(() => {
        active.delete(suite);
        for (const name of suite.resources) held.delete(name);
      }));
    }
    if (!active.size) break;
    await Promise.race(active.values());
  }
  for (const suite of pending) {
    await report(suite, {
      status: 'cancelled', reason: signal?.aborted ? 'Cancelled before execution' : 'Stopped after suite failure',
    });
  }
  if (errors.length) throw new AggregateError(errors, 'Candidate onResult failed');
  const ordered = items.map(item => results.get(item));
  // An abort while publishing the final success must not produce an all-green run.
  if (signal?.aborted && ordered.every(result => result.status === 'passed')) signal.throwIfAborted();
  return Object.freeze(ordered);
}
