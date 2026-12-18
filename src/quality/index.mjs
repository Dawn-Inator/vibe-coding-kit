import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, link, lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { realpath } from 'node:fs/promises';
import { createPool } from '../pool/index.mjs';
import { validateTasks, runTasks } from '../parallel/index.mjs';
import { availableParallelism, cpus } from 'node:os';

// Shard intervals exclude queued-only records; work is the sum of all occupied times.
export function summarizeShardTiming(shards) {
  const intervals = shards.flatMap(({ startedAt, finishedAt }) => {
    if (typeof startedAt !== 'string' || typeof finishedAt !== 'string') return [];
    const start = Date.parse(startedAt), end = Date.parse(finishedAt);
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? [[start, end]] : [];
  }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let durationMs = 0, workMs = 0, start, end;
  for (const [a, b] of intervals) {
    workMs += b - a;
    if (start === undefined) { start = a; end = b; }
    else if (a <= end) end = Math.max(end, b);
    else { durationMs += end - start; start = a; end = b; }
  }
  if (start !== undefined) durationMs += end - start;
  return { durationMs, workMs };
}
const ID = /^[a-z][a-z0-9-]{0,62}$/;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const stable = (value) =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
export function receiptTaskKey(project, moduleId, inputDigest, task, environmentDigest) {
  return hash(stable({ project, module: moduleId, inputDigest, task, environmentDigest }));
}
function id(value, name) {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error(`Invalid ${name}`);
  return value;
}
function relative(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    path.isAbsolute(value) ||
    value.includes('\\') ||
    value.split('/').some((x) => !x || x === '.' || x === '..')
  )
    throw new Error(`Unsafe path: ${value}`);
  return value;
}
async function safe(root, rel, { missing = false } = {}) {
  relative(rel);
  let current = root;
  for (const part of rel.split('/')) {
    current = path.join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error(`Symlink forbidden: ${rel}`);
    } catch (e) {
      if (e.code !== 'ENOENT' || !missing) throw e;
    }
  }
  return current;
}
async function directory(root, rel) {
  await safe(root, rel, { missing: true });
  await mkdir(path.join(root, rel), { recursive: true });
  await safe(root, rel);
}
async function atomic(root, rel, data, exclusive = false) {
  const parent = path.posix.dirname(rel);
  await directory(root, parent);
  const target = await safe(root, rel, { missing: true });
  const tempRel = `${parent}/tmp-${randomUUID()}`;
  const temp = await safe(root, tempRel, { missing: true });
  await writeFile(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  await safe(root, rel, { missing: true });
  if (exclusive) {
    try {
      await link(temp, target);
    } finally {
      await unlink(temp);
    }
  } else await rename(temp, target);
}
async function json(root, rel) {
  return JSON.parse(await readFile(await safe(root, rel), 'utf8'));
}
export async function config(root) {
  const cfg = await json(root, '.vibe-coding/delivery/quality.json');
  if (cfg.version !== 1 || !Array.isArray(cfg.modules) || !cfg.modules.length)
    throw new Error('Invalid quality config');
  id(cfg.project, 'project');
  const seen = new Set();
  for (const m of cfg.modules) {
    id(m.id, 'module');
    if (seen.has(m.id)) throw new Error('Duplicate module');
    seen.add(m.id);
  }
  return cfg;
}
export function validateModule(m) {
  if (!Array.isArray(m.inputs) || !m.inputs.length || !Array.isArray(m.tasks) || !m.tasks.length)
    throw new Error(`Module ${m.id} needs inputs and tasks`);
  m.inputs.forEach(relative);
  validateTasks(m.tasks);
  const seen = new Set();
  for (const t of m.tasks) {
    id(t.id, 'task');
    if (
      t.resources?.cpu !== undefined &&
      (typeof t.resources.cpu !== 'number' || !Number.isFinite(t.resources.cpu) || t.resources.cpu < 1)
    )
      throw new Error(`Invalid CPU request for ${t.id}`);
    if (t.shardFiles !== undefined) {
      if (
        !Array.isArray(t.shardFiles) ||
        !t.shardFiles.length ||
        new Set(t.shardFiles).size !== t.shardFiles.length ||
        t.command?.filter((x) => x === '{files}').length !== 1 ||
        (t.shardCount !== undefined &&
          (!Number.isInteger(t.shardCount) || t.shardCount < 1 || t.shardCount > 1024))
      )
        throw new Error(`Invalid shards for ${t.id}`);
      for (const file of t.shardFiles) {
        relative(file);
        if (!m.inputs.some((input) => file === input || file.startsWith(input + '/')))
          throw new Error(`Shard file outside inputs: ${file}`);
      }
    } else if (t.shardCount !== undefined || t.command?.includes('{files}'))
      throw new Error(`Invalid shards for ${t.id}`);
    if (seen.has(t.id)) throw new Error(`Duplicate task ${t.id}`);
    seen.add(t.id);
    if (
      !Array.isArray(t.command) ||
      !t.command.length ||
      t.command.some((x) => typeof x !== 'string' || !x || x.includes('\0')) ||
      !Array.isArray(t.requires) ||
      t.requires.some((x) => typeof x !== 'string' || !ID.test(x)) ||
      !Number.isInteger(t.timeoutMs) ||
      t.timeoutMs < 1 ||
      t.timeoutMs > 86400000 ||
      t.report !== 'counts'
    )
      throw new Error(`Invalid task ${t.id}`);
  }
}
async function digestInputs(root, m) {
  validateModule(m);
  const records = [];
  async function walk(rel) {
    const file = await safe(root, rel);
    const stat = await lstat(file);
    if (stat.isDirectory()) {
      records.push([rel, 'dir']);
      for (const child of (await readdir(file)).sort()) await walk(`${rel}/${child}`);
    } else if (stat.isFile()) records.push([rel, stat.mode & 0o111, hash(await readFile(file))]);
    else throw new Error(`Unsupported input: ${rel}`);
  }
  for (const rel of [...new Set(m.inputs)].sort()) await walk(rel);
  // Command file arguments are included even when accidentally omitted from inputs.
  for (const arg of [...new Set(m.tasks.flatMap((t) => t.command.slice(1)))].sort()) {
    if (
      arg.startsWith('-') ||
      path.isAbsolute(arg) ||
      arg.includes('\\') ||
      arg.split('/').some((x) => !x || x === '.' || x === '..')
    )
      continue;
    try {
      const file = await safe(root, arg);
      if ((await lstat(file)).isFile()) records.push(['command', arg, hash(await readFile(file))]);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      records.push(['command', arg, null]);
    }
  }
  for (const t of m.tasks)
    for (const file of t.shardFiles ?? []) {
      const stat = await lstat(await safe(root, file));
      if (!stat.isFile()) throw new Error(`Shard input is not a file: ${file}`);
    }
  return hash(
    stable({
      module: m,
      records,
      scheduler: hash(await readFile(new URL('../parallel/index.mjs', import.meta.url))),
    }),
  );
}
export async function listModules(root) {
  return (await config(await realpath(path.resolve(root)))).modules.map((m) => m.id);
}
export async function getInputs(root, moduleId) {
  root = await realpath(path.resolve(root));
  id(moduleId, 'module');
  const cfg = await config(root);
  const m = cfg.modules.find((x) => x.id === moduleId);
  if (!m) throw new Error(`Unknown module ${moduleId}`);
  return hash(stable({ project: cfg.project, inputs: await digestInputs(root, m) }));
}
function notify(options, event) {
  try {
    options.onProgress?.(event);
  } catch {
    /* observers cannot affect results */
  }
}
async function exists(root, rel) {
  try {
    await access(await safe(root, rel), constants.F_OK);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}
function taskEnvironment() {
  const env = {};
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SYSTEMROOT', 'WINDIR', 'PATHEXT'])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  return env;
}
let nodeDigestPromise;
async function nodeDigest() {
  return (nodeDigestPromise ??= readFile(process.execPath).then(hash));
}
const execFileAsync = promisify(execFile);
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const policyFile = fileURLToPath(import.meta.url);
const permissionPolicy = 'declared-input-node-permission-v1';
async function verifyRevision(root, revision) {
  if (!SHA.test(revision)) return false;
  const invoke = async (...args) =>
    (
      await execFileAsync('git', args, {
        cwd: root,
        env: taskEnvironment(),
        timeout: 10000,
        maxBuffer: 1024 * 1024,
      })
    ).stdout.trim();
  const top = await invoke('rev-parse', '--show-toplevel');
  if ((await realpath(top)) !== (await realpath(root)))
    throw new Error('Revision verification requires the checkout root');
  const head = await invoke('rev-parse', '--verify', 'HEAD');
  if (head.toLowerCase() !== revision.toLowerCase()) throw new Error('Revision does not match HEAD');
  const dirty = await invoke(
    'status',
    '--porcelain=v1',
    '--untracked-files=all',
    '--',
    '.',
    ':(exclude).kit-delivery',
  );
  if (dirty) throw new Error('Checkout is not clean');
  return true;
}
async function currentEnvironmentDigest(m) {
  return hash(
    stable({
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      execPath: process.execPath,
      executable: await nodeDigest(),
      env: taskEnvironment(),
      reuse: m.reuse ?? null,
      dependencyPolicy: permissionPolicy,
      producerPolicy: hash(await readFile(policyFile)),
    }),
  );
}
function canRestrict(root, m, task, safeReuse) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!safeReuse || major < 20 || (major === 20 && minor < 19)) return false;
  if (task.command.length !== 2 || task.command[0] !== 'node' || !task.command[1].endsWith('.mjs')) return false;
  if (!task.requires.every((x) => x === 'node')) return false;
  const entry = task.command[1].replace(/^\.\//, '');
  if (path.isAbsolute(entry) || entry.split('/').some((x) => !x || x === '.' || x === '..')) return false;
  if ([root, ...m.inputs].some((x) => /\*/.test(x))) return false;
  return m.inputs.some((input) => entry === input || entry.startsWith(input + '/'));
}
function permissionArgs(root, inputs, scratch) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const flag = major > 23 || (major === 23 && minor >= 5) ? '--permission' : '--experimental-permission';
  return [flag, ...[...inputs.map((x) => path.join(root, x)), scratch].map((p) => `--allow-fs-read=${p}`)];
}
async function execute(root, task, host, scratch, signal, inputs, restricted) {
  const startedAt = new Date().toISOString();
  let timedOut = false;
  let cancelled = false;
  return new Promise((resolve) => {
    const env = {
      ...taskEnvironment(),
      TMPDIR: scratch,
      TEMP: scratch,
      TMP: scratch,
      KIT_DELIVERY_TASK_DIR: scratch,
      KIT_DELIVERY_MAX_WORKERS: '1',
      KIT_DELIVERY_WORKERS: '1',
      VITEST_MAX_THREADS: '1',
      VITEST_MIN_THREADS: '1',
      UV_THREADPOOL_SIZE: '1',
    };
    let out = '';
    let err = '';
    let done = false;
    let timer;
    const args = [...(restricted ? permissionArgs(root, inputs, scratch) : []), ...task.command.slice(1)];
    const child = spawn(task.command[0] === 'node' ? process.execPath : task.command[0], args, {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    function kill() {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {}
    }
    function abort() {
      cancelled = true;
      kill();
    }
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, task.timeoutMs);
    child.stdout.on('data', (d) => {
      out = (out + d).slice(-1048576);
    });
    child.stderr.on('data', (d) => {
      err = (err + d).slice(-1048576);
    });
    function finish(code, error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      let counts;
      try {
        counts = JSON.parse(out.trim().split(/\r?\n/).at(-1));
      } catch {}
      const valid =
        counts && ['passed', 'failed', 'skipped'].every((k) => Number.isSafeInteger(counts[k]) && counts[k] >= 0);
      let status = 'passed';
      let reason = '';
      if (cancelled) {
        status = 'cancelled';
        reason = 'Cancelled';
      } else if (timedOut) {
        status = 'infra';
        reason = 'Timed out';
      } else if (error) {
        status = error.code === 'ENOENT' ? 'blocked' : 'infra';
        reason = error.message;
      } else if (code !== 0) {
        status = 'failed';
        reason = `Exit code ${code}`;
      } else if (!valid || counts.passed + counts.failed + counts.skipped === 0 || counts.skipped > 0) {
        status = 'incomplete';
        reason = 'Missing, empty, or skipped test evidence';
      } else if (counts.failed > 0) {
        status = 'failed';
        reason = 'Reported failures';
      }
      resolve({
        id: task.id,
        status,
        reason,
        counts: valid ? counts : null,
        startedAt,
        finishedAt: new Date().toISOString(),
        host: host?.id ?? null,
        stdout: out,
        stderr: err,
      });
    }
    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  });
}
async function moduleRun(root, cfg, m, runId, revision, options, pool) {
  const startedAt = new Date().toISOString();
  const base = `.kit-delivery/runs/${runId}/${m.id}`;
  const state = {
    version: 1,
    revisionVerified: false,
    dependencyClosureVerified: false,
    project: cfg.project,
    revision,
    runId,
    module: m.id,
    startedAt,
    total: Array.isArray(m.tasks) ? m.tasks.length : 0,
    completed: 0,
    reused: 0,
    running: null,
    runningTasks: [],
    peakParallelism: 0,
    status: 'running',
    tasks: [],
  };
  let inputDigest = null;
  let progress = Promise.resolve();
  let sequence = 0;
  const active = new Map();
  function update(event, mutate = () => {}) {
    progress = progress.then(async () => {
      mutate();
      state.runningTasks = [...active.keys()].sort();
      state.running = state.runningTasks[0] ?? null;
      state.peakParallelism = Math.max(
        state.peakParallelism,
        [...active.values()].reduce((a, b) => a + b, 0),
      );
      state.lastEvent = { ...event, sequence: ++sequence };
      await atomic(root, `${base}/status.json`, state);
      notify(options, {
        ...state.lastEvent,
        project: cfg.project,
        runId,
        module: m.id,
        completed: state.completed,
        total: state.total,
      });
    });
    return progress;
  }
  const controller = new AbortController();
  const externalAbort = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener('abort', externalAbort, { once: true });
  let polling = false;
  const poll = setInterval(async () => {
    if (polling) return;
    polling = true;
    try {
      if (await exists(root, `${base}/cancel.json`)) controller.abort();
    } catch {
      controller.abort();
    } finally {
      polling = false;
    }
  }, 150);
  try {
    await update({ type: 'started', at: startedAt });
    state.revisionVerified = await verifyRevision(root, revision);
    state.dependencyClosureVerified = false;
    state.dependencyPolicy = permissionPolicy;
    inputDigest = hash(stable({ project: cfg.project, inputs: await digestInputs(root, m) }));
    if (inputDigest !== (await getInputs(root, m.id)))
      throw new Error('Quality configuration changed before execution');
    let previous = null;
    if (options.retry) {
      id(options.retry, 'run id');
      try {
        previous = await json(root, `.kit-delivery/receipts/${options.retry}/${m.id}.json`);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
      if (
        previous &&
        (previous.project !== cfg.project || previous.module !== m.id || previous.runId !== options.retry)
      )
        throw new Error('Retry receipt does not match module');
      if (!previous && !options.retryOptional) throw new Error('Retry receipt not found for module');
    }
    // Reuse is opt-in and only for the same explicitly described trust/environment and identical inputs and definitions.
    const reuseSafe =
      m.reuse?.safe === true &&
      typeof m.reuse.trustDomain === 'string' &&
      m.reuse.trustDomain.length > 0 &&
      typeof m.reuse.environment === 'string' &&
      m.reuse.environment.length > 0;
    const environmentDigest = await currentEnvironmentDigest(m);
    state.environmentDigest = environmentDigest;
    const retryableBaseline =
      previous &&
      ['passed', 'failed', 'blocked'].includes(previous.status) &&
      previous.inputDigest === inputDigest &&
      previous.environmentDigest === environmentDigest &&
      !previous.reason &&
      Array.isArray(previous.tasks) &&
      previous.tasks.length === m.tasks.length &&
      m.tasks.every((task) => previous.tasks.filter((result) => result.id === task.id).length === 1) &&
      (previous.status !== 'blocked' ||
        (previous.tasks.some((result) => result.status === 'blocked') &&
          previous.tasks
            .filter((result) => result.status === 'blocked')
            .every((result) => {
              const task = m.tasks.find((item) => item.id === result.id);
              return result.reasonCode === 'HOST_QUEUE_TIMEOUT' || (task?.dependsOn ?? []).some(
                (dep) =>
                  result.reason === `Dependency ${dep} did not pass` &&
                  previous.tasks.some((item) => item.id === dep && item.status !== 'passed'),
              );
            })));
    const cpuCap = Math.max(
      1,
      typeof availableParallelism === 'function' ? availableParallelism() : cpus().length,
    );
    const keyFor = (task) => receiptTaskKey(cfg.project, m.id, inputDigest, task, environmentDigest);
    const runOne = async (task, command, suffix, restricted) => {
      const queuedAt = new Date().toISOString();
      const scratchRel = `${base}/tasks/${task.id}${suffix ? `/${suffix}` : ''}`;
      await directory(root, scratchRel);
      await update({ type: 'queued', task: task.id, shard: suffix || undefined });
      let result;
      let executionStartedAt;
      try {
        result = await pool.schedule(
          {
            project: cfg.project,
            module: m.id,
            task: suffix ? `s-${hash(`${task.id}/${suffix}`).slice(0, 24)}` : task.id,
            requires: task.requires,
            runId,
            signal: controller.signal,
            resources: { ...task.resources, cpu: task.resources?.cpu ?? 1 },
            exclusiveResource: task.exclusiveResource,
          },
          async (host) => {
            const scheduledAt = new Date().toISOString();
            await update({ type: 'task-started', task: task.id, shard: suffix || undefined, host: host?.id }, () =>
              active.set(task.id, (active.get(task.id) ?? 0) + 1),
            );
            try {
              executionStartedAt = new Date().toISOString();
              const output = await execute(
                root,
                { ...task, command },
                host,
                path.join(root, scratchRel),
                controller.signal,
                m.inputs,
                restricted,
              );
              return {
                ...output,
                queuedAt,
                scheduledAt,
                queueMs: Math.max(0, Date.parse(scheduledAt) - Date.parse(queuedAt)),
                durationMs: Math.max(0, Date.parse(output.finishedAt) - Date.parse(output.startedAt)),
              };
            } finally {
              await update({ type: 'execution-finished', task: task.id, shard: suffix || undefined }, () => {
                const count = (active.get(task.id) ?? 1) - 1;
                if (count) active.set(task.id, count);
                else active.delete(task.id);
              });
            }
          },
          (reason) => {
            void update({ type: 'waiting', task: task.id, reason }).catch(() => {});
          },
        );
      } catch (e) {
        const finishedAt = new Date().toISOString();
        const queueTimeout = !controller.signal.aborted && !executionStartedAt && e?.code === 'HOST_QUEUE_TIMEOUT';
        result = {
          id: task.id,
          status: controller.signal.aborted ? 'cancelled' : executionStartedAt ? 'infra' : 'blocked',
          reason: queueTimeout ? 'Host capacity wait timed out before execution' : String(e?.message ?? e),
          ...(queueTimeout ? { reasonCode: 'HOST_QUEUE_TIMEOUT' } : {}),
          counts: null,
          queuedAt,
          finishedAt,
          queueMs: Math.max(0, Date.parse(executionStartedAt ?? finishedAt) - Date.parse(queuedAt)),
          ...(executionStartedAt ? { startedAt: executionStartedAt, scheduledAt: executionStartedAt } : {}),
          durationMs: executionStartedAt ? Math.max(0, Date.parse(finishedAt) - Date.parse(executionStartedAt)) : 0,
        };
      }
      const { stdout, stderr, ...summary } = result;
      summary.dependencyClosureVerified = restricted && summary.status === 'passed';
      if (stdout !== undefined || stderr !== undefined) {
        await atomic(root, `${scratchRel}/log.json`, { stdout: stdout ?? '', stderr: stderr ?? '' }, true);
        summary.log = `${scratchRel}/log.json`;
      }
      return summary;
    };
    const executeTask = async (task) => {
      const key = keyFor(task);
      const taskQueuedAt = new Date().toISOString();
      const restricted = !task.shardFiles && canRestrict(root, m, task, reuseSafe);
      const old =
        restricted &&
        retryableBaseline &&
        previous.tasks.find(
          (t) =>
            t.id === task.id &&
            t.status === 'passed' &&
            t.dependencyClosureVerified === true &&
            t.key === key &&
            Number.isSafeInteger(t.counts?.passed) &&
            t.counts.passed > 0 &&
            t.counts?.failed === 0 &&
            t.counts?.skipped === 0,
        );
      if (controller.signal.aborted)
        return { id: task.id, key, status: 'cancelled', reason: 'Cancelled before execution' };
      if (old)
        return {
          ...old,
          key,
          reusedFrom: { runId: previous.runId, revision: previous.revision, task: task.id },
          reuseReason: 'Matching restricted evidence',
        };
      if (!task.shardFiles) return { ...(await runOne(task, task.command, '', restricted)), id: task.id, key };
      const count = Math.min(task.shardFiles.length, task.shardCount ?? cpuCap, cpuCap);
      const groups = Array.from({ length: count }, () => []);
      task.shardFiles.forEach((file, index) => groups[index % count].push(file));
      const settled = await Promise.allSettled(
        groups.map((files, index) =>
          runOne(
            task,
            task.command.flatMap((arg) => (arg === '{files}' ? files : [arg])),
            `shard-${index + 1}`,
            false,
          ),
        ),
      );
      const shards = settled.map((result, index) => ({
        ...(result.status === 'fulfilled'
          ? result.value
          : {
              id: task.id,
              status: 'infra',
              reason: String(result.reason?.message ?? result.reason),
              counts: null,
            }),
        shard: `shard-${index + 1}`,
        files: [...groups[index]],
      }));
      const status =
        ['cancelled', 'infra', 'failed', 'blocked', 'incomplete'].find((s) =>
          shards.some((shard) => shard.status === s),
        ) ?? 'passed';
      const counts = shards.every((shard) => shard.counts)
        ? Object.fromEntries(
            ['passed', 'failed', 'skipped'].map((k) => [k, shards.reduce((n, shard) => n + shard.counts[k], 0)]),
          )
        : null;
      const finishedAt = new Date().toISOString();
      return {
        id: task.id,
        key,
        status,
        ...(status === 'blocked' && shards.filter((s) => s.status !== 'passed').every((s) => s.status === 'blocked' && s.reasonCode === 'HOST_QUEUE_TIMEOUT') ? { reasonCode: 'HOST_QUEUE_TIMEOUT', reason: 'Host capacity wait timed out before execution' } : {}),
        counts,
        shards,
        queuedAt: taskQueuedAt,
        finishedAt,
        queueMs: shards.some((s) => s.queueMs !== undefined)
          ? Math.min(...shards.filter((s) => s.queueMs !== undefined).map((s) => s.queueMs))
          : null,
        ...summarizeShardTiming(shards),
        dependencyClosureVerified: false,
      };
    };
    const ordered = await runTasks(m.tasks, executeTask, {
      signal: controller.signal,
      limit: m.tasks.length,
      onResult: async (task, result) => {
        const normalized = { queueMs: null, durationMs: 0, ...result, id: task.id, key: keyFor(task) };
        await update({ type: 'task-finished', task: task.id, status: normalized.status }, () => {
          state.tasks.push(normalized);
          state.tasks.sort(
            (a, b) => m.tasks.findIndex((t) => t.id === a.id) - m.tasks.findIndex((t) => t.id === b.id),
          );
          state.completed = state.tasks.length;
          if (normalized.reusedFrom) state.reused++;
        });
      },
    });
    // The scheduler includes blocked/cancelled tasks in its ordered result.
    if (ordered.length !== m.tasks.length || state.tasks.length !== m.tasks.length)
      throw new Error('Scheduler returned incomplete task results');
    state.dependencyClosureVerified =
      state.tasks.length === m.tasks.length &&
      state.tasks.every((task) => task.dependencyClosureVerified === true);
    if (state.revisionVerified) await verifyRevision(root, revision);
    const after = await getInputs(root, m.id);
    state.status =
      after !== inputDigest
        ? 'incomplete'
        : (['cancelled', 'infra', 'failed', 'blocked', 'incomplete'].find((s) =>
            state.tasks.some((t) => t.status === s),
          ) ?? 'passed');
    if (after !== inputDigest) state.reason = 'Inputs changed during execution';
  } catch (e) {
    state.revisionVerified = false;
    state.status = controller.signal.aborted ? 'cancelled' : 'blocked';
    state.reason = String(e?.message ?? e);
  } finally {
    clearInterval(poll);
    options.signal?.removeEventListener('abort', externalAbort);
  }
  await progress;
  state.finishedAt = new Date().toISOString();
  state.durationMs = Math.max(0, Date.parse(state.finishedAt) - Date.parse(startedAt));
  state.inputDigest = inputDigest;
  const receipt = { ...state };
  delete receipt.running;
  delete receipt.lastEvent;
  await atomic(root, `.kit-delivery/receipts/${runId}/${m.id}.json`, receipt, true);
  await update({ type: 'module-finished', status: state.status, at: state.finishedAt });
  return receipt;
}
export async function runQuality(root, options = {}) {
  root = await realpath(path.resolve(root));
  const cfg = await config(root);
  if (typeof options.revision !== 'string' || !options.revision.trim() || options.revision.length > 200)
    throw new Error('A revision is required');
  if (options.module) id(options.module, 'module');
  if (options.retry && !options.module && !options.retryOptional) throw new Error('Retry requires one module');
  const modules = options.module
    ? cfg.modules.filter((m) => m.id === options.module)
    : options.modules
      ? cfg.modules.filter((m) => options.modules.includes(m.id))
      : cfg.modules;
  if (!modules.length) throw new Error('Unknown module');
  if (options.pool && !['local', 'shared', 'dedicated', 'mixed', 'exclusive'].includes(options.pool))
    throw new Error('Invalid pool');
  if (
    options.assignedHost !== undefined &&
    (!options.assignedHost || typeof options.assignedHost !== 'object' || Array.isArray(options.assignedHost))
  )
    throw new Error('Invalid assigned host');
  const runId = `r-${randomUUID()}`;
  const pool = createPool(root, { pool: options.pool, assignedHost: options.assignedHost, adaptive: options.adaptive });
  await atomic(
    root,
    `.kit-delivery/runs/${runId}/run.json`,
    {
      version: 1,
      runId,
      project: cfg.project,
      revision: options.revision,
      modules: modules.map((m) => m.id),
      startedAt: new Date().toISOString(),
    },
    true,
  );
  notify(options, {
    type: 'run-started',
    runId,
    project: cfg.project,
    revision: options.revision,
    modules: modules.map((m) => m.id),
  });
  const results = await Promise.allSettled(
    modules.map((m) => moduleRun(root, cfg, m, runId, options.revision, options, pool)),
  );
  const receipts = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const errors = results.filter((r) => r.status === 'rejected').map((r) => String(r.reason?.message ?? r.reason));
  return {
    ok: !errors.length && receipts.every((r) => r.status === 'passed'),
    runId,
    receipts,
    ...(errors.length ? { errors } : {}),
  };
}
async function changed(root, runId) {
  id(runId, 'run id');
  const cfg = await config(root);
  const baseline = await json(root, `.kit-delivery/runs/${runId}/run.json`);
  if (baseline.project !== cfg.project) throw new Error('Baseline project does not match');
  const modules = await Promise.all(
    cfg.modules.map(async (m) => {
      try {
        const inputDigest = await getInputs(root, m.id);
        let previous;
        try {
          previous = await json(root, `.kit-delivery/receipts/${runId}/${m.id}.json`);
        } catch (e) {
          if (e.code !== 'ENOENT') throw e;
          return { module: m.id, changed: true, reason: 'Baseline receipt missing', inputDigest };
        }
        if (
          previous.project !== cfg.project ||
          previous.module !== m.id ||
          typeof previous.inputDigest !== 'string'
        )
          return { module: m.id, changed: true, reason: 'Invalid baseline receipt', inputDigest };
        if (previous.inputDigest !== inputDigest)
          return { module: m.id, changed: true, reason: 'Inputs or policy changed', inputDigest };
        const environmentDigest = await currentEnvironmentDigest(m);
        if (previous.environmentDigest !== environmentDigest)
          return { module: m.id, changed: true, reason: 'Execution environment changed', inputDigest };
        const valid =
          previous.runId === runId &&
          previous.dependencyClosureVerified === true &&
          previous.status === 'passed' &&
          !previous.reason &&
          Array.isArray(previous.tasks) &&
          previous.tasks.length === m.tasks.length &&
          m.tasks.every((task) => {
            const matches = previous.tasks.filter((t) => t.id === task.id);
            const evidence = matches[0];
            return (
              matches.length === 1 &&
              evidence.status === 'passed' &&
              evidence.dependencyClosureVerified === true &&
              !task.shardFiles &&
              canRestrict(
                root,
                m,
                task,
                m.reuse?.safe === true &&
                  typeof m.reuse.trustDomain === 'string' &&
                  m.reuse.trustDomain.length > 0 &&
                  typeof m.reuse.environment === 'string' &&
                  m.reuse.environment.length > 0,
              ) &&
              evidence.key === receiptTaskKey(cfg.project, m.id, inputDigest, task, environmentDigest) &&
              Number.isSafeInteger(evidence.counts?.passed) &&
              evidence.counts.passed > 0 &&
              evidence.counts.failed === 0 &&
              evidence.counts.skipped === 0
            );
          });
        return {
          module: m.id,
          changed: !valid,
          reason: valid
            ? 'Inputs, environment and passed evidence unchanged'
            : 'Baseline is not complete passed evidence',
          inputDigest,
        };
      } catch (e) {
        return { module: m.id, changed: true, reason: `Invalid current input or baseline: ${e.message}` };
      }
    }),
  );
  const removed = baseline.modules.filter((module) => !cfg.modules.some((m) => m.id === module));
  return { ok: true, baseline: runId, modules, removed };
}
async function qualityStatus(root, options) {
  if (options.runId) {
    const runId = id(options.runId, 'run id');
    const info = await json(root, `.kit-delivery/runs/${runId}/run.json`);
    const selected = options.module ? [id(options.module, 'module')] : info.modules;
    if (selected.some((module) => !info.modules.includes(module))) throw new Error('Unknown module for run');
    const modules = await Promise.all(
      selected.map(async (module) => {
        try {
          return await json(root, `.kit-delivery/runs/${runId}/${module}/status.json`);
        } catch (e) {
          if (e.code === 'ENOENT') return { module, status: 'pending' };
          throw e;
        }
      }),
    );
    return { ok: true, runId, modules };
  }
  let entries;
  try {
    entries = await readdir(await safe(root, '.kit-delivery/runs'));
  } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, runs: [] };
    throw e;
  }
  const runs = [];
  for (const runId of entries.filter((x) => ID.test(x))) {
    try {
      const info = await json(root, `.kit-delivery/runs/${runId}/run.json`);
      const status = await qualityStatus(root, { runId });
      runs.push({
        ...info,
        modules: status.modules.map(({ module, status, completed, total }) => ({
          module,
          status,
          completed,
          total,
        })),
      });
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  return { ok: true, runs: runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 50) };
}
export async function run(root, action, options = {}) {
  try {
    root = await realpath(path.resolve(root));
    const allowed = new Set([
      'command',
      'positional',
      'skill',
      'optional',
      'projectRoot',
      'check',
      'module',
      'runId',
      'revision',
      'pool',
      'changedFrom',
      'onlyChanged',
      'adaptive',
    ]);
    for (const key of Object.keys(options))
      if (!allowed.has(key)) throw new Error(`Unsupported quality option: ${key}`);
    if (
      options.onlyChanged !== undefined &&
      ![true, false, 'yes', 'no', 'true', 'false'].includes(options.onlyChanged)
    )
      throw new Error('onlyChanged must be yes or no');
    if (options.adaptive !== undefined) {
      if (!['run', 'retry'].includes(action) || ![true, false, 'yes', 'no'].includes(options.adaptive))
        throw new Error('adaptive must be yes or no on run or retry');
      options = { ...options, adaptive: [true, 'yes'].includes(options.adaptive) };
    }
    if (action === 'plan') {
      const cfg = await config(root);
      const modules = options.module
        ? cfg.modules.filter((m) => m.id === id(options.module, 'module'))
        : cfg.modules;
      if (!modules.length) throw new Error('Unknown module');
      return {
        ok: true,
        project: cfg.project,
        modules: await Promise.all(
          modules.map(async (m) => ({ id: m.id, inputDigest: await getInputs(root, m.id), tasks: m.tasks })),
        ),
      };
    }
    if (action === 'changed') return await changed(root, options.runId);
    if (action === 'run' && options.changedFrom) {
      const comparison = await changed(root, options.changedFrom);
      const selected = [true, 'yes', 'true'].includes(options.onlyChanged)
        ? comparison.modules.filter((m) => m.changed).map((m) => m.module)
        : undefined;
      if (selected && !selected.length)
        return {
          ok: true,
          status: 'no-op',
          accepted: false,
          runId: null,
          receipts: [],
          reason: 'No changed modules; no acceptance was performed',
        };
      return await runQuality(root, {
        ...options,
        modules: selected,
        retry: options.changedFrom,
        retryOptional: true,
      });
    }
    if (action === 'run' || action === 'retry') {
      if (action === 'retry' && (!options.runId || !options.module))
        throw new Error('Retry needs --run-id and --module');
      return await runQuality(root, { ...options, retry: action === 'retry' ? options.runId : undefined });
    }
    if (action === 'status') return await qualityStatus(root, options);
    if (action === 'cancel') {
      const runId = id(options.runId, 'run id');
      const module = id(options.module, 'module');
      const info = await json(root, `.kit-delivery/runs/${runId}/run.json`);
      if (!info.modules.includes(module)) throw new Error('Unknown module for run');
      if (await exists(root, `.kit-delivery/receipts/${runId}/${module}.json`))
        throw new Error('Module already finished');
      await atomic(root, `.kit-delivery/runs/${runId}/${module}/cancel.json`, {
        requestedAt: new Date().toISOString(),
      });
      return { ok: true, runId, module, status: 'cancellation-requested' };
    }
    throw new Error(`Unknown quality action: ${action}`);
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) };
  }
}
