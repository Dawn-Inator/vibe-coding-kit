import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { validateTasks, runTasks } from '../parallel/index.mjs';
import { spawn } from 'node:child_process';
import { getInputs, listModules, receiptTaskKey } from '../quality/index.mjs';

const idPattern = /^[a-z][a-z0-9-]{0,62}$/;
const shaPattern = /^[a-f0-9]{64}$/;
const hash = (value) => createHash('sha256').update(value).digest('hex');
function id(value, label) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw new Error(`Invalid ${label}`);
  return value;
}
function relative(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    path.isAbsolute(value) ||
    value.includes('\\') ||
    value.split(/[\\/]/).some((x) => x === '..' || x === '.' || !x)
  )
    throw new Error(`Unsafe path: ${value}`);
  return value;
}
async function safe(root, rel, missing = false) {
  relative(rel);
  let current = root;
  for (const part of rel.split('/')) {
    current = path.join(current, part);
    try {
      if ((await fs.lstat(current)).isSymbolicLink()) throw new Error(`Symlink rejected: ${rel}`);
    } catch (e) {
      if (e.code !== 'ENOENT' || !missing) throw e;
    }
  }
  return current;
}
async function readJson(root, rel) {
  return JSON.parse(await fs.readFile(await safe(root, rel), 'utf8'));
}
async function digestInputs(root, inputs) {
  const entries = [];
  async function visit(rel) {
    const p = await safe(root, rel);
    const s = await fs.lstat(p);
    if (s.isDirectory()) {
      for (const name of (await fs.readdir(p)).sort()) await visit(`${rel}/${name}`);
    } else if (s.isFile()) entries.push([rel, hash(await fs.readFile(p))]);
    else throw new Error(`Unsupported input: ${rel}`);
  }
  for (const input of [...new Set(inputs)].sort()) await visit(relative(input));
  return hash(JSON.stringify(entries));
}
function commandValid(c) {
  return (
    Array.isArray(c) && c.length > 0 && c.every((v) => typeof v === 'string' && v.length > 0 && !v.includes('\0'))
  );
}
export async function config(root) {
  const c = await readJson(root, '.vibe-coding/delivery/release.json');
  if (
    c.version !== 1 ||
    !Array.isArray(c.integrations) ||
    !c.integrations.length ||
    !c.environments ||
    typeof c.environments !== 'object' ||
    !c.adapters ||
    typeof c.adapters !== 'object'
  )
    throw new Error('Invalid release configuration');
  id(c.project, 'project');
  const seen = new Set();
  for (const item of c.integrations) {
    id(item.id, 'integration');
    if (
      seen.has(item.id) ||
      !commandValid(item.command) ||
      !Array.isArray(item.inputs) ||
      !item.inputs.length ||
      !Number.isInteger(item.timeoutMs) ||
      item.timeoutMs < 1 ||
      item.timeoutMs > 3600000
    )
      throw new Error('Invalid integration configuration');
    item.inputs.forEach(relative);
    seen.add(item.id);
  }
  if (c.maxParallel !== undefined && (!Number.isInteger(c.maxParallel) || c.maxParallel < 1 || c.maxParallel > 32))
    throw new Error('Invalid maxParallel');
  validateTasks(c.integrations);
  for (const [name, policy] of Object.entries(c.environments)) {
    id(name, 'environment');
    if (!policy || typeof policy.requireArtifact !== 'boolean') throw new Error('Invalid environment policy');
    if (Object.hasOwn(policy, 'requireDelivery') && typeof policy.requireDelivery !== 'boolean')
      throw new Error('Invalid requireDelivery policy');
    if (policy.requireDelivery && !commandValid(c.adapters.verifyDelivery))
      throw new Error('Delivery policy requires a verifyDelivery adapter');
  }
  for (const [name, cmd] of Object.entries(c.adapters))
    if (!['deploy', 'readback', 'rollback', 'verifyInputs', 'verifyDelivery'].includes(name) || !commandValid(cmd))
      throw new Error('Invalid adapter');
  return c;
}
export async function execute(command, root, payload, timeoutMs = 30000, isolated = false, scratchPath) {
  const ownedScratch = isolated && !scratchPath ? await fs.mkdtemp(path.join(os.tmpdir(), 'kit-delivery-')) : null;
  const scratch = scratchPath || ownedScratch;
  const env = isolated
    ? Object.fromEntries(
        ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']
          .filter((k) => process.env[k] !== undefined)
          .map((k) => [k, process.env[k]]),
      )
    : { ...process.env };
  if (isolated) env.KIT_DELIVERY_WORKERS = '1';
  if (scratch)
    Object.assign(env, { TMPDIR: scratch, TMP: scratch, TEMP: scratch, KIT_DELIVERY_TASK_DIR: scratch });
  try {
    return await new Promise((resolve) => {
      let out = '',
        err = '',
        done = false,
        timedOut = false;
      const child = spawn(command[0], command.slice(1), {
        cwd: root,
        stdio: ['pipe', 'pipe', 'pipe'],
        env,
        detached: process.platform !== 'win32',
      });
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {}
        child.stdout.destroy();
        child.stderr.destroy();
        child.stdin.destroy();
        // Wait for the direct child to close before releasing resources. Destroying
        // our pipe ends avoids waiting for descendants that inherited them.
      }, timeoutMs);
      child.stdout.on('data', (x) => {
        out = (out + x).slice(-1048576);
      });
      child.stderr.on('data', (x) => {
        err = (err + x).slice(-1048576);
      });
      child.on('error', (e) => finish({ error: e.message }));
      child.on('close', (code, signal) => finish({ code, signal }));
      child.stdin.on('error', () => {});
      child.stdin.end(payload === undefined ? '' : JSON.stringify(payload));
      function finish(result) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ ...result, timedOut, stdout: out, stderr: err });
      }
    });
  } finally {
    if (ownedScratch) await fs.rm(ownedScratch, { recursive: true, force: true });
  }
}

async function writeEvidence(root, kind, value) {
  const dir = `.kit-delivery/${kind}`;
  const targetDir = await safe(root, dir, true);
  await fs.mkdir(targetDir, { recursive: true });
  await safe(root, dir); // reject pre-existing symlinks
  const name = `${Date.now()}-${randomUUID()}.json`;
  const target = await safe(root, `${dir}/${name}`, true);
  await fs.writeFile(target, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  return `${dir}/${name}`;
}
function runMap(options, modules) {
  let map;
  if (options.runs) {
    try {
      map = JSON.parse(options.runs);
    } catch {
      throw new Error('--runs must be a JSON object mapping module IDs to run IDs');
    }
  } else if (options.runId) map = Object.fromEntries(modules.map((m) => [m, options.runId]));
  else throw new Error('Provide --run-id or --runs');
  if (
    !map ||
    Array.isArray(map) ||
    typeof map !== 'object' ||
    Object.keys(map).sort().join() !== [...modules].sort().join()
  )
    throw new Error('Run map must contain exactly the configured modules');
  for (const m of modules) {
    id(m, 'module');
    id(map[m], 'run ID');
  }
  return map;
}
async function artifact(root, artifactId, project, revision, environment, required) {
  if (!artifactId) {
    if (required) throw new Error('Environment requires an artifact');
    return null;
  }
  id(artifactId, 'artifact ID');
  const a = await readJson(root, `.kit-delivery/artifacts/${artifactId}.json`);
  if (
    a.id !== artifactId ||
    a.project !== project ||
    a.revision !== revision ||
    a.environment !== environment ||
    (environment === 'prod' &&
      (a.synthetic !== false ||
        !['android', 'ios', 'docker'].includes(a.platform) ||
        (['android', 'ios'].includes(a.platform) && !idPattern.test(a.signedFrom || '')))) ||
    !shaPattern.test(a.sha256 || '') ||
    typeof a.file !== 'string'
  )
    throw new Error('Artifact manifest does not match candidate or has no verifiable file');
  const file = await safe(root, relative(a.file));
  if (!(await fs.stat(file)).isFile() || hash(await fs.readFile(file)) !== a.sha256)
    throw new Error('Artifact content digest mismatch');
  return { id: a.id, sha256: a.sha256, manifestDigest: hash(JSON.stringify(a)) };
}
function validateShardEvidence(task, result) {
  const expected = task.shardFiles;
  if (
    !Array.isArray(expected) ||
    !expected.length ||
    new Set(expected).size !== expected.length ||
    !Array.isArray(result.shards) ||
    !result.shards.length ||
    result.shards.length > expected.length ||
    (task.shardCount !== undefined && result.shards.length > task.shardCount)
  )
    throw new Error(`Invalid shard evidence: ${task.id}`);
  const files = [];
  let passed = 0;
  for (const [index, shard] of result.shards.entries()) {
    if (
      shard.shard !== `shard-${index + 1}` ||
      shard.status !== 'passed' ||
      !Array.isArray(shard.files) ||
      !shard.files.length ||
      shard.files.some((file) => typeof file !== 'string') ||
      !Number.isSafeInteger(shard.counts?.passed) ||
      shard.counts.passed < 1 ||
      shard.counts.failed !== 0 ||
      shard.counts.skipped !== 0
    )
      throw new Error(`Invalid shard evidence: ${task.id}`);
    files.push(...shard.files);
    passed += shard.counts.passed;
  }
  if (
    !Number.isSafeInteger(passed) ||
    passed !== result.counts.passed ||
    result.counts.failed !== 0 ||
    result.counts.skipped !== 0 ||
    files.length !== expected.length ||
    new Set(files).size !== files.length ||
    files.some((file) => !expected.includes(file))
  )
    throw new Error(`Incomplete shard evidence: ${task.id}`);
}
// The trusted verifier must inspect the actual remote and exact downstream
// receipts. Queue completion or a locally cached successful job is insufficient.
async function deliveryProof(root, c, { revision, environment, artifact }) {
  const binding = { project: c.project, revision, environment, artifactSha256: artifact?.sha256 ?? null };
  const result = await adapter(c, 'verifyDelivery', root, binding);
  if (result?.confirmed !== true || typeof result.proofDigest !== 'string' ||
      !shaPattern.test(result.proofDigest) || /^0+$/.test(result.proofDigest) ||
      Object.entries(binding).some(([key, value]) => result[key] !== value))
    throw new Error('Delivery not confirmed or proof binding mismatch');
  return result.proofDigest;
}

async function assertCurrentDelivery(root, c, candidate) {
  if (!c.environments[candidate.environment].requireDelivery) return;
  const latest = await config(root);
  if (candidate.configDigest !== hash(JSON.stringify(latest)) ||
      candidate.deliveryProofDigest !== await deliveryProof(root, latest, candidate))
    throw new Error('Delivery proof or policy changed');
}

async function snapshot(root, c, options) {
  const revision = options.revision;
  if (typeof revision !== 'string' || !revision || revision.length > 200 || /[\x00-\x1f]/.test(revision))
    throw new Error('Provide a revision');
  const environment = id(options.environment || 'dev', 'environment');
  // Only the explicitly named dev environment accepts local revision labels.
  // Every other environment, including project-defined ones, is a formal release.
  if (environment !== 'dev') {
    if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Formal releases require a full Git SHA');
    const head = await execute(['git', 'rev-parse', 'HEAD'], root);
    const status = await execute(
      ['git', 'status', '--porcelain', '--untracked-files=all', '--', '.', ' :(exclude).kit-delivery'.trim()],
      root,
    );
    if (head.code !== 0 || head.stdout.trim() !== revision || status.code !== 0 || status.stdout.trim())
      throw new Error('Formal releases require a clean checkout at the exact revision');
  }
  const policy = c.environments[environment];
  if (!policy) throw new Error('Unknown environment');
  // Production always requires a pinned artifact regardless of policy.
  const built = await artifact(
    root,
    options.artifact,
    c.project,
    revision,
    environment,
    policy.requireArtifact || environment === 'prod',
  );
  const modules = await listModules(root);
  if (!Array.isArray(modules) || !modules.length || new Set(modules).size !== modules.length)
    throw new Error('No valid modules');
  const runs = runMap(options, modules);
  const quality = await readJson(root, '.vibe-coding/delivery/quality.json');
  if (quality.project !== c.project || !Array.isArray(quality.modules))
    throw new Error('Quality project mismatch');
  const receipts = [];
  for (const module of modules) {
    const r = await readJson(root, `.kit-delivery/receipts/${runs[module]}/${module}.json`);
    const digest = await getInputs(root, module);
    if (
      r.version !== 1 ||
      r.project !== c.project ||
      r.revision !== revision ||
      (environment !== 'dev' && r.revisionVerified !== true) ||
      r.module !== module ||
      r.runId !== runs[module] ||
      r.status !== 'passed' ||
      r.inputDigest !== digest ||
      !Array.isArray(r.tasks) ||
      !r.tasks.length
    )
      throw new Error(`Missing, failed or stale receipt: ${module}`);
    const definition = quality.modules.find((m) => m.id === module);
    if (
      !definition ||
      !Array.isArray(definition.tasks) ||
      new Set(r.tasks.map((t) => t.id)).size !== r.tasks.length ||
      r.tasks.length !== definition.tasks.length ||
      r.total !== definition.tasks.length ||
      r.completed !== definition.tasks.length
    )
      throw new Error(`Partial receipt: ${module}`);
    if (!shaPattern.test(r.environmentDigest || ''))
      throw new Error(`Missing execution environment digest: ${module}`);
    for (const task of definition.tasks) {
      const result = r.tasks.find((t) => t.id === task.id);
      const expectedKey = receiptTaskKey(c.project, module, digest, task, r.environmentDigest);
      if (
        !result ||
        result.status !== 'passed' ||
        result.key !== expectedKey ||
        !result.counts ||
        !Number.isSafeInteger(result.counts.passed) ||
        result.counts.passed < 1 ||
        result.counts.failed !== 0 ||
        result.counts.skipped !== 0
      )
        throw new Error(`Task evidence changed or incomplete: ${module}/${task.id}`);
      if (task.shardFiles !== undefined) {
        validateShardEvidence(task, result);
        if (environment !== 'dev' && !c.adapters.verifyInputs)
          throw new Error(`Sharded task requires trusted input verifier: ${module}/${task.id}`);
      }
    }
    const closureVerified =
      r.dependencyClosureVerified === true && r.tasks.every((task) => task.dependencyClosureVerified === true);
    if (environment !== 'dev' && !closureVerified && !c.adapters.verifyInputs)
      throw new Error(`Unverified dependency closure: ${module}`);
    const receiptDigest = hash(JSON.stringify(r));
    if (environment !== 'dev' && c.adapters.verifyInputs) {
      const binding = {
        project: c.project,
        module,
        revision,
        runId: r.runId,
        environment,
        inputDigest: digest,
        receiptDigest,
      };
      const verified = await adapter(c, 'verifyInputs', root, binding);
      if (
        !verified ||
        verified.verified !== true ||
        Object.entries(binding).some(([key, value]) => verified[key] !== value)
      )
        throw new Error(`Input verification failed or binding mismatch: ${module}`);
    }
    receipts.push({ module, runId: r.runId, inputDigest: digest, receiptDigest });
  }
  const integrations = [];
  for (const item of c.integrations)
    integrations.push({ id: item.id, inputDigest: await digestInputs(root, item.inputs) });
  return {
    project: c.project,
    revision,
    environment,
    artifact: built,
    ...(policy.requireDelivery ? {
      deliveryProofDigest: await deliveryProof(root, c, { revision, environment, artifact: built }),
    } : {}),
    receipts,
    integrations,
    configDigest: hash(JSON.stringify(c)),
  };
}
export function integrationResult(item, result, changed = false) {
  let raw;
  try {
    raw = JSON.parse(result.stdout.trim().split('\n').at(-1));
  } catch {}
  const valid = raw && Number.isSafeInteger(raw.passed) && raw.passed > 0 && raw.failed === 0 && raw.skipped === 0;
  const passed = !changed && result.code === 0 && !result.timedOut && valid;
  return {
    id: item.id,
    status: passed ? 'passed' : 'failed',
    exitCode: Number.isInteger(result.code) ? result.code : null,
    timedOut: result.timedOut,
    reason: changed
      ? 'Inputs changed'
      : result.timedOut
        ? 'Timed out'
        : result.code !== 0
          ? 'Command failed'
          : !valid
            ? 'Invalid or incomplete counts'
            : '',
    counts: valid ? { passed: raw.passed, failed: raw.failed, skipped: raw.skipped } : null,
  };
}
export async function runIntegrations(root, c) {
  const inputsBefore = await Promise.all(c.integrations.map(item => digestInputs(root, item.inputs)));
  const queuedAt = performance.now();
  let active = 0,
    peak = 0;
  const resultItems = await runTasks(
    c.integrations,
    async (item) => {
      const started = performance.now();
      active++;
      peak = Math.max(peak, active);
      try {
        const result = await execute(item.command, root, undefined, item.timeoutMs, true);
        return {
          ...integrationResult(item, result),
          queueMs: Math.max(0, started - queuedAt),
          durationMs: Math.max(0, performance.now() - started),
        };
      } finally {
        active--;
      }
    },
    {
      limit:
        c.maxParallel ??
        Math.max(
          1,
          Math.min(
            4,
            typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length || 1,
          ),
        ),
    },
  );
  const results = resultItems.map((item) => ({
    ...item,
    queueMs: item.queueMs ?? Math.max(0, performance.now() - queuedAt),
    durationMs: item.durationMs ?? 0,
  }));
  const inputsAfter = await Promise.all(c.integrations.map(item => digestInputs(root, item.inputs)));
  for (let i = 0; i < results.length; i++) if (inputsBefore[i] !== inputsAfter[i]) results[i] = {...results[i],status:'failed',reason:'Inputs changed'};
  return {results,peakConcurrency:peak,ok:results.every(x=>x.status==='passed')};
}
async function check(root, c, options) {
  const before = await snapshot(root, c, options);
  const {results, peakConcurrency, ok} = await runIntegrations(root, c);
  const after = await snapshot(root, await config(root), options);
  if (JSON.stringify(before) !== JSON.stringify(after))
    throw new Error('Candidate changed during integration checks');
  const evidence = {
    version: 1,
    type: 'candidate',
    candidate: before,
    candidateDigest: hash(JSON.stringify(before)),
    results,
    peakConcurrency,
    ok,
    createdAt: new Date().toISOString(),
  };
  const evidencePath = await writeEvidence(root, 'candidates', evidence);
  return { ...evidence, evidencePath };
}
async function adapter(c, name, root, payload) {
  if (!c.adapters[name]) throw new Error(`No ${name} adapter configured`);
  const r = await execute(c.adapters[name], root, payload);
  if (r.code !== 0 || r.timedOut)
    throw new Error(
      `${name} adapter failed (exit ${r.code ?? 'unavailable'}${r.timedOut ? ', timeout' : ''}); external state may require inspection`,
    );
  try {
    return JSON.parse(r.stdout.trim().split('\n').at(-1));
  } catch {
    throw new Error(`${name} adapter did not return JSON`);
  }
}
function verifyReadback(readback, candidate) {
  if (
    !readback ||
    readback.environment !== candidate.environment ||
    readback.revision !== candidate.revision ||
    readback.artifactSha256 !== (candidate.artifact?.sha256 || null)
  )
    throw new Error('Readback does not match candidate');
}
async function operate(root, action, candidate, perform) {
  const dir = '.kit-delivery/operations';
  await fs.mkdir(await safe(root, dir, true), { recursive: true });
  const lock = await safe(root, `${dir}/${candidate.environment}.json`, true);
  const intent = { version: 1, id: `op-${randomUUID()}`, action, candidate, createdAt: new Date().toISOString() };
  try {
    await fs.writeFile(lock, JSON.stringify(intent), { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Unreconciled operation exists for this environment');
    throw error;
  }
  await writeEvidence(root, 'operation-events', { ...intent, type: 'intent' });
  try {
    const value = await perform();
    await writeEvidence(root, 'operation-events', {
      version: 1,
      operation: intent.id,
      type: 'succeeded',
      createdAt: new Date().toISOString(),
    });
    await fs.unlink(await safe(root, `${dir}/${candidate.environment}.json`));
    return value;
  } catch (error) {
    await writeEvidence(root, 'operation-events', {
      version: 1,
      operation: intent.id,
      type: 'failed',
      reason: 'Adapter, readback, or evidence failure; reconcile before retry',
      createdAt: new Date().toISOString(),
    });
    throw new Error(`${action} failed; reconcile the environment before retry`);
  }
}
export async function run(root, action, options = {}) {
  try {
    root = path.resolve(root);
    const c = await config(root);
    if (action === 'plan')
      return {
        ok: true,
        project: c.project,
        integrations: c.integrations,
        environments: c.environments,
        adapters: Object.keys(c.adapters),
      };
    if (action === 'integration') {
      const integration = c.integrations.find((x) => x.id === id(options.integration, 'integration'));
      if (!integration || typeof options.revision !== 'string' || !options.revision.trim())
        throw new Error('Integration and revision required');
      if (integration.dependsOn?.length)
        throw new Error(
          'Standalone integration requires prerequisites; use release check to execute the dependency graph',
        );
      const before = await digestInputs(root, integration.inputs);
      const result = await execute(integration.command, root, undefined, integration.timeoutMs, true);
      const after = await digestInputs(root, integration.inputs);
      const outcome = integrationResult(integration, result, before !== after);
      const record = {
        version: 1,
        type: 'integration',
        project: c.project,
        revision: options.revision,
        integration: integration.id,
        inputDigest: before,
        definitionDigest: hash(JSON.stringify(integration)),
        ...outcome,
        ok: outcome.status === 'passed',
        createdAt: new Date().toISOString(),
      };
      return { ...record, evidencePath: await writeEvidence(root, 'integrations', record) };
    }
    if (action === 'check') return await check(root, c, options);
    if (action === 'reconcile') {
      const environment = id(options.environment, 'environment');
      if (options.approve !== 'yes')
        throw new Error('Reconciliation requires --approve yes after inspecting external state');
      if (!c.environments[environment] || !c.adapters.readback)
        throw new Error('Configured environment and readback required');
      const lockRel = `.kit-delivery/operations/${environment}.json`;
      const intent = await readJson(root, lockRel);
      if (
        !intent.candidate ||
        intent.candidate.environment !== environment ||
        !['deploy', 'rollback'].includes(intent.action) ||
        !idPattern.test(intent.id || '')
      )
        throw new Error('Invalid operation intent');
      const observed = await adapter(c, 'readback', root, { candidate: intent.candidate, reconcile: true });
      if (
        !observed ||
        observed.environment !== environment ||
        typeof observed.revision !== 'string' ||
        !observed.revision ||
        !(observed.artifactSha256 === null || shaPattern.test(observed.artifactSha256 || ''))
      )
        throw new Error('Readback cannot establish environment state');
      const record = {
        version: 1,
        type: 'reconciled',
        operation: intent.id,
        readback: { environment, revision: observed.revision, artifactSha256: observed.artifactSha256 },
        createdAt: new Date().toISOString(),
      };
      const evidencePath = await writeEvidence(root, 'operation-events', record);
      await fs.unlink(await safe(root, lockRel));
      return { ok: true, ...record, evidencePath };
    }
    if (action === 'deploy') {
      if (options.check) return { ok: true, preview: true, candidate: await snapshot(root, c, options) };
      if (process.env.GITHUB_EVENT_NAME === 'pull_request' || process.env.GITHUB_EVENT_NAME === 'pull_request_target') throw new Error('PR events cannot deploy');
      let install;
      try { install = await readJson(root, '.vibe-coding/delivery/install.json'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (install) {
        if (install.version !== 1 || !Array.isArray(install.components)) throw new Error('Invalid delivery install state');
        if (install.components.includes('policy')) {
          const { requireAdmission } = await import('../policy/index.mjs');
          await requireAdmission(root, install.components, options);
        }
      } else {
        try { await fs.lstat(await safe(root, '.vibe-coding/delivery/branch-policy.json')); throw new Error('Policy install state required for deploy'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      if (options.approve !== 'yes') throw new Error('Deploy requires --approve yes');
      if (!c.adapters.deploy || !c.adapters.readback)
        throw new Error('Deploy and readback adapters must both be configured');
      const candidatePath = relative(options.candidate);
      if (!candidatePath.startsWith('.kit-delivery/candidates/'))
        throw new Error('Candidate evidence path required');
      const evidence = await readJson(root, candidatePath);
      const current = await snapshot(root, c, options);
      if (
        evidence.type !== 'candidate' ||
        !evidence.ok ||
        evidence.candidateDigest !== hash(JSON.stringify(current)) ||
        JSON.stringify(evidence.candidate) !== JSON.stringify(current) ||
        !Array.isArray(evidence.results) ||
        evidence.results.length !== c.integrations.length ||
        evidence.results.some((x, i) => x.id !== c.integrations[i].id || x.status !== 'passed')
      )
        throw new Error('Candidate evidence is invalid or stale');
      return await operate(root, 'deploy', current, async () => {
        const response = await adapter(c, 'deploy', root, { candidate: current, approval: 'yes' });
        const readback = await adapter(c, 'readback', root, { candidate: current, response });
        verifyReadback(readback, current);
        await assertCurrentDelivery(root, c, current);
        const record = {
          version: 1,
          type: 'deployment',
          candidate: current,
          candidateDigest: evidence.candidateDigest,
          candidatePath,
          readback: {
            environment: readback.environment,
            revision: readback.revision,
            artifactSha256: readback.artifactSha256,
          },
          createdAt: new Date().toISOString(),
        };
        return { ok: true, ...record, evidencePath: await writeEvidence(root, 'deployments', record) };
      });
    }
    if (action === 'rollback') {
      const targetPath = relative(options.deployment);
      if (!targetPath.startsWith('.kit-delivery/deployments/'))
        throw new Error('Previous deployment evidence required');
      const target = await readJson(root, targetPath);
      if (
        target.type !== 'deployment' ||
        !target.candidate ||
        target.candidateDigest !== hash(JSON.stringify(target.candidate))
      )
        throw new Error('Invalid deployment evidence');
      verifyReadback(target.readback, target.candidate);
      if (target.candidate.environment === 'prod') {
        const status = await execute(
          ['git', 'status', '--porcelain', '--untracked-files=all', '--', '.', ' :(exclude).kit-delivery'.trim()],
          root,
        );
        if (status.code !== 0 || status.stdout.trim())
          throw new Error('Production rollback requires a clean checkout');
      }
      if (target.candidate.configDigest !== hash(JSON.stringify(c)))
        throw new Error('Release policy changed since target deployment');
      if (target.candidate.project !== c.project || !c.environments[target.candidate.environment])
        throw new Error('Deployment project or environment mismatch');
      if (target.candidate.artifact) {
        const actual = await artifact(
          root,
          target.candidate.artifact.id,
          c.project,
          target.candidate.revision,
          target.candidate.environment,
          true,
        );
        if (JSON.stringify(actual) !== JSON.stringify(target.candidate.artifact))
          throw new Error('Rollback artifact changed');
      } else if (
        target.candidate.environment === 'prod' ||
        c.environments[target.candidate.environment].requireArtifact
      )
        throw new Error('Rollback artifact missing');
      if (options.environment !== target.candidate.environment)
        throw new Error('Explicit environment must match target');
      await assertCurrentDelivery(root, c, target.candidate);
      if (options.check) return { ok: true, preview: true, target: target.candidate };
      if (options.approve !== 'yes') throw new Error('Rollback requires --approve yes');
      if (!c.adapters.rollback || !c.adapters.readback)
        throw new Error('Rollback and readback adapters must both be configured');
      return await operate(root, 'rollback', target.candidate, async () => {
        const response = await adapter(c, 'rollback', root, { candidate: target.candidate, approval: 'yes' });
        const readback = await adapter(c, 'readback', root, { candidate: target.candidate, response });
        verifyReadback(readback, target.candidate);
        await assertCurrentDelivery(root, c, target.candidate);
        const record = {
          version: 1,
          type: 'rollback',
          targetPath,
          candidate: target.candidate,
          readback: {
            environment: readback.environment,
            revision: readback.revision,
            artifactSha256: readback.artifactSha256,
          },
          createdAt: new Date().toISOString(),
        };
        return { ok: true, ...record, evidencePath: await writeEvidence(root, 'deployments', record) };
      });
    }
    throw new Error(`Unknown release action: ${action}`);
  } catch (error) {
    return { ok: false, error: error.message };
  }
}
