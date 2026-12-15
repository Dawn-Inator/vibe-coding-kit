import { mkdir, lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { bounded, BROKER_TIMEOUT_MS } from './timing.mjs';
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
  const construction = (operation, result) => {
    const evidence = {};
    if (operation === 'host-build') {
      if (['synthetic', 'command'].includes(result?.buildMode)) evidence.buildMode = result.buildMode;
      if (
        typeof result?.artifactId === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(result.artifactId)
      )
        evidence.artifactId = result.artifactId;
      if (typeof result?.artifactSha256 === 'string' && /^[a-f0-9]{64}$/.test(result.artifactSha256))
        evidence.artifactSha256 = result.artifactSha256;
    }
    return evidence;
  };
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
    delete r.replayed;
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
  const view = (r, fresh = false, lastRefreshAt = null, refreshError = 'not-refreshed') => ({
    ...r,
    fresh,
    observedAt: Number.isSafeInteger(r.observedAt) ? r.observedAt : null,
    lastRefreshAt,
    refreshError,
  });
  async function status(projectId, requestId) {
    await ready;
    if (projectId !== config.project || !safeId(requestId)) throw new Error('invalid request');
    if (pending.has(requestId)) {
      const { replayed, ...receipt } = await pending.get(requestId).promise;
      return view(receipt);
    }
    const receipt = await load(requestId);
    if (receipt.state === 'running' && !receipt.providerId && !active.has(requestId)) {
      const unknown = { ...receipt, state: 'unknown' };
      await replace(unknown);
      return view(unknown);
    }
    if (
      refresh &&
      receipt.providerId &&
      ['submitted', 'running'].includes(receipt.state) &&
      !active.has(requestId)
    ) {
      if (refreshing.has(requestId)) return refreshing.get(requestId);
      const work = (async () => {
        const attemptedAt = Date.now();
        try {
          const result = await bounded(async () => {
            const current = await loadConfig();
            if (fixed(current) !== fixed(config)) return { configChanged: true };
            return refresh(receipt, current);
          });
          if (result?.configChanged) return view(receipt, false, attemptedAt, 'config-changed');
          if (!['running', 'succeeded', 'failed'].includes(result?.state))
            return view(receipt, false, attemptedAt, 'unknown-result');
          const observedAt = Date.now();
          const updated = {
            ...receipt,
            state: result.state,
            observedAt,
            ...construction(receipt.operation, result),
          };
          await replace(updated);
          return view(updated, true, observedAt, null);
        } catch {
          return view(receipt, false, attemptedAt, 'refresh-failed');
        }
      })().finally(() => refreshing.delete(requestId));
      refreshing.set(requestId, work);
      return work;
    }
    if (
      !receipt.providerId &&
      ['module-test', 'app-build'].includes(receipt.operation) &&
      receipt.state === 'submitted'
    )
      return view(receipt, false, null, 'provider-id-unavailable');
    return view(receipt);
  }
  async function submitOnce(request) {
    await ready;
    validateRequest(request);
    const startedAt = Date.now();
    const current = await bounded(() => loadConfig());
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
    // Existing identical IDs are read-only replays even after the grant expires or is revoked.
    try {
      const previous = await load(request.requestId);
      if (previous.digest !== digest || previous.operation !== request.operation)
        throw new Error('request id conflict');
      if (previous.state === 'running' && !previous.providerId && !active.has(request.requestId)) {
        const unknown = { ...previous, state: 'unknown' };
        await replace(unknown);
        return { ...unknown, replayed: true };
      }
      return { ...previous, replayed: true };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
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
        return { ...unknown, replayed: true };
      }
      return { ...previous, replayed: true };
    }
    // Mark active before the first await after exclusive creation.
    active.set(request.requestId, true);
    try {
      await f.writeFile(JSON.stringify(base));
      await f.sync();
      await f.close();
      f = null;
      await syncDir();
      try {
        const result = await bounded(
          async () => {
            const latest = await loadConfig();
            if (Date.now() - startedAt >= BROKER_TIMEOUT_MS) throw new Error('dispatch deadline expired');
            if (fixed(latest) !== fixed(config) || !Array.isArray(latest.grants))
              throw new Error('configuration changed');
            for (const grant of latest.grants) validateGrant(grant);
            if (
              request.operation !== 'host-status' &&
              !latest.grants.some(
                (g) => Date.parse(g.expiresAt) > Date.now() && digestRequest(g.request) === digest,
              )
            )
              throw new Error('not authorized');
            return dispatch(request, latest);
          },
          Math.max(1, BROKER_TIMEOUT_MS - (Date.now() - startedAt)),
        );
        const state = states.has(result?.state) ? result.state : 'unknown';
        const receipt = {
          ...base,
          state,
          ...(state !== 'unknown' ? { observedAt: Date.now() } : {}),
          ...(result?.providerId && safeProvider(result.providerId) ? { providerId: result.providerId } : {}),
          ...construction(request.operation, result),
        };
        await replace(receipt);
        return { ...receipt, replayed: false };
      } catch {
        const receipt = { ...base, state: 'unknown' };
        await replace(receipt);
        return { ...receipt, replayed: false };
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
      return existing.digest === digest
        ? existing.promise.then((result) => ({ ...result, replayed: true }))
        : Promise.reject(new Error('request id conflict'));
    const promise = submitOnce(snapshot).finally(() => pending.delete(snapshot.requestId));
    pending.set(snapshot.requestId, { digest, promise });
    return promise;
  }
  return { submit, status };
}
