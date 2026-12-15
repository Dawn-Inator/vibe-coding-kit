import { mkdir, lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateProject, validateRequest, validateGrant, digestRequest } from './contract.mjs';

const safeId = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9-]{0,127}$/.test(value);
const safeProvider = (value) =>
  typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value);
const states = new Set(['submitted', 'running', 'succeeded', 'failed', 'unknown']);
export function createBroker({ config, directory, dispatch, refresh, loadConfig = async () => config }) {
  validateProject({ version: config?.version, project: config?.project, operations: config?.operations });
  if (
    !safeId(config.project) ||
    !Array.isArray(config.grants) ||
    !path.isAbsolute(directory || '') ||
    typeof dispatch !== 'function'
  )
    throw new Error('invalid broker configuration');
  for (const grant of config.grants) validateGrant(grant);
  const stable = (value) =>
    JSON.stringify(value, function (k, v) {
      return v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
        : v;
    });
  const fixed = ({ grants, ...rest }) => stable(rest);
  const pending = new Map();
  const refreshing = new Map();
  if (refresh !== undefined && typeof refresh !== 'function') throw new Error('invalid refresh');
  const active = new Map();
  const ready = (async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const stat = await lstat(directory);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (typeof process.getuid === 'function' && stat.uid !== process.getuid()) ||
      (process.platform !== 'win32' && stat.mode & 0o077)
    )
      throw new Error('untrusted state directory');
  })();
  const fileFor = (id) => path.join(directory, `${id}.json`);
  async function load(id) {
    const file = fileFor(id);
    const st = await lstat(file);
    if (
      !st.isFile() ||
      st.isSymbolicLink() ||
      (process.platform !== 'win32' && st.mode & 0o077) ||
      (typeof process.getuid === 'function' && st.uid !== process.getuid()) ||
      st.size > 16384
    )
      throw new Error('invalid receipt');
    const r = JSON.parse(await readFile(file, 'utf8'));
    if (
      r.version !== 1 ||
      r.project !== config.project ||
      r.requestId !== id ||
      !safeId(r.operation) ||
      typeof r.digest !== 'string' ||
      !states.has(r.state) ||
      (r.providerId !== undefined && !safeProvider(r.providerId))
    )
      throw new Error('invalid receipt');
    return r;
  }
  async function syncDir() {
    if (process.platform === 'win32') return;
    const dir = await open(directory, 'r');
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  }
  async function replace(r) {
    const tmp = path.join(directory, `.${randomUUID()}.tmp`);
    let f;
    try {
      f = await open(tmp, 'wx', 0o600);
      await f.writeFile(JSON.stringify(r));
      await f.sync();
      await f.close();
      f = null;
      await rename(tmp, fileFor(r.requestId));
      await syncDir();
    } finally {
      if (f) await f.close();
      await unlink(tmp).catch(() => {});
    }
  }
  async function status(projectId, requestId) {
    await ready;
    if (projectId !== config.project || !safeId(requestId)) throw new Error('invalid request');
    if (pending.has(requestId)) return pending.get(requestId).promise;
    const receipt = await load(requestId);
    if (receipt.state === 'running' && !receipt.providerId && !active.has(requestId)) {
      const unknown = { ...receipt, state: 'unknown' };
      await replace(unknown);
      return unknown;
    }
    if (
      refresh &&
      receipt.providerId &&
      ['submitted', 'running'].includes(receipt.state) &&
      !active.has(requestId)
    ) {
      if (refreshing.has(requestId)) return refreshing.get(requestId);
      const work = (async () => {
        try {
          const current = await loadConfig();
          if (fixed(current) !== fixed(config)) throw new Error('configuration changed');
          const result = await refresh(receipt, current);
          if (!['running', 'succeeded', 'failed'].includes(result?.state)) return receipt;
          const updated = { ...receipt, state: result.state };
          await replace(updated);
          return updated;
        } catch {
          return receipt;
        }
      })().finally(() => refreshing.delete(requestId));
      refreshing.set(requestId, work);
      return work;
    }
    return receipt;
  }
  async function submitOnce(request) {
    await ready;
    validateRequest(request);
    const current = await loadConfig();
    validateProject({
      version: current?.version,
      project: current?.project,
      operations: current?.operations,
    });
    if (!Array.isArray(current.grants) || fixed(current) !== fixed(config))
      throw new Error('configuration changed');
    for (const grant of current.grants) validateGrant(grant);
    if (
      request.project !== config.project ||
      !safeId(request.requestId) ||
      !safeId(request.operation) ||
      !config.operations.includes(request.operation)
    )
      throw new Error('invalid request');
    const digest = digestRequest(request);
    if (typeof digest !== 'string' || !digest) throw new Error('invalid digest');
    if (request.operation !== 'host-status') {
      const authorized = current.grants.some((grant) => {
        const expires = typeof grant.expiresAt === 'number' ? grant.expiresAt : Date.parse(grant.expiresAt);
        return Number.isFinite(expires) && expires > Date.now() && digestRequest(grant.request) === digest;
      });
      if (!authorized) throw new Error('not authorized');
    }
    const base = {
      version: 1,
      project: config.project,
      requestId: request.requestId,
      operation: request.operation,
      digest,
      state: 'running',
    };
    let f;
    try {
      f = await open(fileFor(request.requestId), 'wx', 0o600);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const previous = await load(request.requestId);
      if (previous.digest !== digest || previous.operation !== request.operation)
        throw new Error('request id conflict');
      if (previous.state === 'running' && !previous.providerId) {
        const unknown = { ...previous, state: 'unknown' };
        await replace(unknown);
        return unknown;
      }
      return previous;
    }
    // Mark active before the first await after exclusive creation.
    active.set(request.requestId, true);
    try {
      await f.writeFile(JSON.stringify(base));
      await f.sync();
      await f.close();
      f = null;
      await syncDir();
      let timer;
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => dispatch(request, config)),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve({ state: 'unknown' }), 30000);
          }),
        ]);
        const state = states.has(result?.state) ? result.state : 'unknown';
        const receipt = {
          ...base,
          state,
          ...(result?.providerId && safeProvider(result.providerId) ? { providerId: result.providerId } : {}),
        };
        await replace(receipt);
        return receipt;
      } catch {
        const receipt = { ...base, state: 'unknown' };
        await replace(receipt);
        return receipt;
      } finally {
        clearTimeout(timer);
      }
    } finally {
      if (f) await f.close();
      active.delete(request.requestId);
    }
  }
  function submit(request) {
    validateRequest(request);
    const snapshot = structuredClone(request);
    const digest = digestRequest(snapshot);
    const existing = pending.get(snapshot.requestId);
    if (existing)
      return existing.digest === digest ? existing.promise : Promise.reject(new Error('request id conflict'));
    const promise = submitOnce(snapshot).finally(() => pending.delete(snapshot.requestId));
    pending.set(snapshot.requestId, { digest, promise });
    return promise;
  }
  return { submit, status };
}
