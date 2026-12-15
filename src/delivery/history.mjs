import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { validateVersion } from './catalog.mjs';
const statePath = '.vibe-coding/delivery/install.json';
const headPath = '.kit-delivery/history/head.json';
const examplePaths = new Set([
  'integration/contract.mjs',
  'integration/checkout.mjs',
  'shared/api.mjs',
  'shared/check.mjs',
  'orders/check.mjs',
  'orders/service.mjs',
  'stock/contract.mjs',
  'stock/check.mjs',
  'stock/service.mjs',
  'client/check.mjs',
  'client/service.mjs',
]);
const sha = (data) => createHash('sha256').update(data).digest('hex');
const json = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const digestPattern = /^[a-f0-9]{64}$/;
function safe(root, path, history = false) {
  if (
    typeof path !== 'string' ||
    isAbsolute(path) ||
    path.includes('\\') ||
    path.split('/').some((p) => !p || p === '.' || p === '..')
  )
    throw new Error('Unsafe history path');
  const allowed =
    path === statePath ||
    (path.startsWith('.vibe-coding/delivery/') && !path.startsWith('.vibe-coding/delivery/history/')) ||
    path === 'engineering/testing/registry/suites.json' ||
    /^engineering\/testing\/modules\/[a-z][a-z0-9-]{0,62}\/unit\/check\.mjs$/.test(path) ||
    /^engineering\/testing\/integration\/(contract|e2e)\.mjs$/.test(path) ||
    examplePaths.has(path) ||
    ['.github/workflows/kit-module.yml', '.github/workflows/kit-build.yml'].includes(path);
  if (!(history ? /^\.kit-delivery\/history\/(head\.json|[a-f0-9]{64}\.json)$/.test(path) : allowed))
    throw new Error(`Path outside managed scope: ${path}`);
  let current = root;
  if (lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) throw new Error('Unsafe root');
  for (const part of path.split('/')) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) throw new Error('Symlink in history path');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}
function secretFree(data) {
  if (!data) return;
  if (data.length > 1048576 || data.includes(0))
    throw new Error('History cannot snapshot binary or large content');
  const text = data.toString('utf8');
  if (
    !Buffer.from(text).equals(data) ||
    /\bBearer\s+[A-Za-z0-9._~+\/-]{16,}|\b(?:ghp|github_pat|sk_live|AKIA)[_-]?[A-Za-z0-9_]{16,}/i.test(text) ||
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:password|secret|api[_-]?key|access[_-]?token|private[_-]?key|credential)\b\s*["']?\s*[:=]\s*["']?(?!\s*(?:null|false|true|\$\{|<|REPLACE|CHANGE|YOUR|example))[^\s"',}]+/i.test(
      text,
    )
  )
    throw new Error('History cannot snapshot potential secrets');
}
function readChecked(root, path, read, history = false) {
  safe(root, path, history);
  return read(root, path);
}
function parseHead(data) {
  if (!data) return null;
  let head;
  try {
    head = JSON.parse(data);
  } catch {
    throw new Error('Invalid history head');
  }
  if (!head || !digestPattern.test(head.id)) throw new Error('Invalid history head');
  return head.id;
}
function parseRecord(data, id) {
  if (!data || sha(data) !== id) throw new Error('History record integrity failure');
  let r;
  try {
    r = JSON.parse(data);
  } catch {
    throw new Error('Invalid history record');
  }
  if (r.version !== 1 || !Array.isArray(r.changes) || !(r.parent === null || digestPattern.test(r.parent)))
    throw new Error('Invalid history record');
  return r;
}
export function recordChange(root, writes, previous, state, read, { onWarning = () => {} } = {}) {
  validateVersion(state);
  const head = readChecked(root, headPath, read, true);
  const parent = parseHead(head);
  const breakChain = () => { onWarning('Rollback history chain was cleared because a changed file could not be safely recorded'); return head ? [[headPath, null, head]] : []; };
  const changes = [];
  const seen = new Set();
  for (const [path, after, before] of writes) {
    if (path === '.gitignore') continue;
    safe(root, path);
    if (seen.has(path)) throw new Error('Duplicate managed write');
    seen.add(path);
    if (examplePaths.has(path) && !(state.example || previous?.example))
      throw new Error('Example files require explicit opt-in');
    if (
      path !== statePath &&
      !Object.hasOwn(state.files ?? {}, path) &&
      !Object.hasOwn(previous?.files ?? {}, path)
    )
      throw new Error('Unmanaged history write');
    const actual = readChecked(root, path, read);
    if ((actual === null) !== (before === null) || (actual && !actual.equals(before)))
      throw new Error('History source changed');
    if (path !== statePath && before && (!previous?.files?.[path] || sha(before) !== previous.files[path]))
      return breakChain();
    if (
      path !== statePath &&
      ((after && state.files?.[path] !== sha(after)) ||
        (after === null && Object.hasOwn(state.files ?? {}, path)))
    )
      throw new Error('Content does not match managed state');
    if (path === statePath) {
      const parse = (data) => {
        if (!data) return null;
        try {
          return JSON.parse(data.toString());
        } catch {
          throw new Error('Invalid install state write');
        }
      };
      if (
        JSON.stringify(parse(before)) !== JSON.stringify(previous ?? null) ||
        JSON.stringify(parse(after)) !== JSON.stringify(state)
      )
        throw new Error('Install state does not match history');
    }
    try {
      secretFree(before);
      secretFree(after);
    } catch {
      return breakChain();
    }
    changes.push({
      path,
      before: before === null ? null : before.toString('base64'),
      beforeHash: before === null ? null : sha(before),
      afterHash: after === null ? null : sha(after),
    });
  }
  if (!changes.length) return [];
  const record = json({ version: 1, parent, changes });
  const id = sha(record);
  const path = `.kit-delivery/history/${id}.json`;
  const old = readChecked(root, path, read, true);
  if (old && !old.equals(record)) throw new Error('History collision');
  return [...(old ? [] : [[path, record, null, 0o600]]), [headPath, json({ id }), head, 0o600]];
}
export function rollback(root, options, { read, applyTransaction, loadState }) {
  const allowedOptions = new Set([
    'check',
    'confirm',
    'command',
    'positional',
    'projectRoot',
    'skill',
    'optional',
  ]);
  if (
    !options ||
    Object.keys(options).some((k) => !allowedOptions.has(k)) ||
    (options.positional &&
      (!Array.isArray(options.positional) ||
        options.positional.length !== 1 ||
        options.positional[0] !== 'rollback')) ||
    options.skill?.length ||
    options.optional?.length ||
    (options.confirm !== undefined && options.confirm !== 'yes') ||
    (options.check !== undefined && typeof options.check !== 'boolean')
  )
    throw new Error('Unsupported rollback options');
  if (!options?.check && options?.confirm !== 'yes')
    throw new Error('Rollback requires --check or --confirm yes');
  const currentState = loadState(root);
  if (!currentState) throw new Error('Delivery is not initialized');
  validateVersion(currentState);
  const head = readChecked(root, headPath, read, true);
  const id = parseHead(head);
  if (!id) throw new Error('No rollback history');
  const path = `.kit-delivery/history/${id}.json`;
  const record = parseRecord(readChecked(root, path, read, true), id);
  const stateChange = record.changes.find((c) => c.path === statePath);
  if (!stateChange || !(stateChange.before === null || typeof stateChange.before === 'string'))
    throw new Error('History lacks install state');
  let previousState = null;
  if (stateChange.before !== null) {
    try {
      previousState = JSON.parse(Buffer.from(stateChange.before, 'base64').toString());
      validateVersion(previousState);
    } catch {
      throw new Error('Invalid previous install state');
    }
  }
  const writes = [];
  const seen = new Set();
  for (const c of record.changes) {
    safe(root, c.path);
    if (examplePaths.has(c.path) && !(currentState.example || previousState?.example))
      throw new Error('Example files require explicit opt-in');
    if (seen.has(c.path)) throw new Error('Duplicate history path');
    seen.add(c.path);
    if (
      !(c.afterHash === null || digestPattern.test(c.afterHash)) ||
      !(c.beforeHash === null || digestPattern.test(c.beforeHash))
    )
      throw new Error('Invalid history hash');
    const current = readChecked(root, c.path, read);
    if ((current === null ? null : sha(current)) !== c.afterHash)
      throw new Error(`Managed file changed: ${c.path}`);
    if (
      c.path !== statePath &&
      ((c.afterHash !== null && currentState.files?.[c.path] !== c.afterHash) ||
        (c.beforeHash !== null && previousState?.files?.[c.path] !== c.beforeHash) ||
        (c.afterHash === null && Object.hasOwn(currentState.files ?? {}, c.path)) ||
        (c.afterHash === null && c.beforeHash === null))
    )
      throw new Error('File no longer managed');
    if (
      c.before !== null &&
      (typeof c.before !== 'string' ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(c.before))
    )
      throw new Error('Invalid history content');
    const before = c.before === null ? null : Buffer.from(c.before, 'base64');
    if ((before === null ? null : sha(before)) !== c.beforeHash)
      throw new Error('History content digest mismatch');
    secretFree(before);
    writes.push([c.path, before, current]);
  }
  if (!seen.has(statePath)) throw new Error('History lacks install state');
  writes.push([headPath, record.parent ? json({ id: record.parent }) : null, head]);
  if (!options.check) applyTransaction(root, writes);
  return {
    ok: true,
    action: 'rollback',
    check: !!options.check,
    id,
    files: record.changes.map((c) => c.path),
    retainedReceipt: path,
  };
}
