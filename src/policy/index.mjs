import { outcome } from '../outcome.mjs';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createPool } from '../pool/index.mjs';
import { target } from '../delivery/index.mjs';
import { audit } from '../architecture/index.mjs';
import { runQuality } from '../quality/index.mjs';
import { execute, integrationResult, runIntegrations, run as release } from '../release/index.mjs';
import { digest, ensure, load, resolveGate } from './config.mjs';
import { affectedPaths, checkout } from './checkout.mjs';
import { runTasks } from '../parallel/index.mjs';

const read = (root, file) => JSON.parse(readFileSync(target(root, file), 'utf8'));
const gatePath = (path) => {
  ensure(
    typeof path === 'string' && /^\.kit-delivery\/candidates\/[a-z0-9-]+\.json$/.test(path),
    'Expected a candidate evidence path',
  );
  return path.replace('/candidates/', '/gates/');
};

export async function inspectPolicy(root, components) {
  try {
    const config = await load(root, components);
    return {
      ok: true,
      policyDigest: config.policyDigest,
      kitDigest: config.kitDigest,
      profile: config.profile,
      events: config.tests.events,
      routes: config.branches.map((row) => ({
        ...row,
        ...config.gates[row.gate],
        available:
          (!config.gates[row.gate].release || !!config.release) &&
          (!(config.gates[row.gate].release || config.gates[row.gate].architecture === true) ||
            components.includes('architecture')),
      })),
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function select(root, c, rule, base, revision) {
  let modules = c.quality.modules;
  let reason = rule.scope === 'all' ? 'all-required' : 'no-base';
  if (rule.scope === 'none') return { modules: [], deferred: [], reason: 'no-modules' };
  if (base && rule.scope.startsWith('affected')) {
    try {
      const paths = affectedPaths(root, base, revision);
      const owners = paths.map((path) =>
        modules.filter((m) => m.inputs.some((input) => path === input || path.startsWith(input + '/'))),
      );
      if (owners.every((group) => group.length)) {
        const selected = new Set(owners.flat());
        modules = modules.filter((m) => selected.has(m));
        reason = 'declared-inputs';
      } else reason = 'unknown-impact';
    } catch {
      reason = 'unavailable-base';
    }
  }
  // Light mode defers a mixed module as a unit; a receipt must never cover a partial task list.
  const selected = [];
  const deferred = [];
  for (const m of modules) {
    const weight = m.tasks.every((t) => c.tests.lightTaskIds.includes(t.id)) ? 'light' : 'heavy';
    if (rule.scope === 'affected-light' && weight === 'heavy') deferred.push(m.id);
    else selected.push({ id: m.id, weight, tasks: m.tasks.map((t) => t.id) });
  }
  return { modules: selected, deferred, reason };
}

function plan(root, c, options, state) {
  const event = options.event ?? 'manual';
  const branch = state?.branch ?? options.branch;
  const rule = resolveGate(c, branch, event, options.environment);
  ensure(!options.base || rule.scope !== 'none', 'Static checks do not take a base');
  ensure(!options.base || rule.scope.startsWith('affected'), 'Base is only allowed for affected scope');
  const base = options.base ?? state?.base ?? null;
  const scope = select(root, c, rule, base, state?.revision ?? options.revision);
  const checks = rule.checks.map((id) => c.checks.get(id));
  const describe = (type) => checks.filter((x) => x.type === type).map(({ id, weight }) => ({ id, weight }));
  return {
    project: c.quality.project,
    revision: state?.revision ?? options.revision ?? null,
    base,
    ...rule,
    ...scope,
    policyDigest: c.policyDigest,
    kitDigest: c.kitDigest,
    static: [...(rule.architecture ? [{ id: 'architecture', weight: 'light' }] : []), ...describe('static')],
    dynamic: [
      ...describe('dynamic').map((item) => ({ ...item, source: 'check' })),
      ...scope.modules.map(({ id, weight }) => ({ id, weight, source: 'module' })),
      ...((rule.release || rule.integrations) ? c.release.integrations.map(({ id }) => ({ id, source: 'release' })) : []),
    ],
    integrations: (rule.release || rule.integrations) ? c.release.integrations.map((i) => i.id) : [],
    artifactRequired:
      rule.release && (rule.environment === 'prod' || c.release.environments[rule.environment].requireArtifact),
  };
}

async function custom(root, c, names, payload) {
  const items = names.map((name) => c.checks.get(name));
  if (!items.length) return [];
  const pool = createPool(realpathSync(root), {});
  const runId = `policy-${randomBytes(12).toString('hex')}`;
  return runTasks(
    items,
    async (item) => {
      const r = await pool.schedule(
        {
          project: c.quality.project,
          module: 'policy',
          task: item.id,
          runId,
          requires: [],
          resources: { cpu: 1 },
          exclusiveResource: item.exclusiveResource,
        },
        () => execute(item.command, root, payload, item.timeoutMs, true),
      );
      const ok =
        item.type === 'static' ? r.code === 0 && !r.timedOut : integrationResult(item, r).status === 'passed';
      return { id: item.id, status: ok ? 'passed' : 'failed', ok, exitCode: r.code ?? null, timedOut: r.timedOut };
    },
    { limit: c.tests.maxParallel },
  );
}

async function unchanged(root, components, c, state, event) {
  ensure(digest(checkout(root, event)) === digest(state), 'Checkout or staged index changed during gate');
  ensure((await load(root, components)).policyDigest === c.policyDigest, 'Policy changed during gate');
}

async function evaluate(root, c, components, options) {
  ensure(options.execute === 'yes', 'Execution requires --execute yes');
  const event = options.event ?? 'manual';
  ensure(
    !['push', 'pr'].includes(event) || options.base === undefined,
    'Cannot override event baseline during push or PR execution',
  );
  const state = checkout(root, event, options);
  const p = plan(root, c, options, state);
  ensure(!(options.runId && options.runs), 'Use one receipt selector');
  const reuse = !!(options.runId || options.runs);
  ensure(p.release || (!reuse && !options.artifact), 'Only a release gate accepts existing evidence or artifacts');
  ensure(!p.artifactRequired || options.artifact, 'This environment requires --artifact');
  const result = { ok: false, admitted: false, gatePassed: false, gate: p.gate, plan: p };
  if (p.scope.startsWith('affected') && !p.release) {
    const checkedModules = p.modules.map((module) => module.id);
    const unverifiedModules = c.quality.modules
      .map((module) => module.id)
      .filter((id) => !checkedModules.includes(id));
    if (p.feedbackOnly || unverifiedModules.length)
      Object.assign(result, { feedbackOnly: true, checkedModules, unverifiedModules });
  }
  if (p.architecture) {
    ensure(components.includes('architecture'), 'Architecture component is required for this gate');
    result.architecture = await audit(root, components);
  }
  const staticIds = p.static.filter((x) => x.id !== 'architecture').map((x) => x.id);
  const dynamicIds = p.dynamic.filter((x) => x.source === 'check').map((x) => x.id);
  const [checkResults, outcome] = await Promise.all([
    custom(root, c, [...staticIds, ...dynamicIds], p),
    !reuse && p.modules.length
      ? runQuality(root, { revision: state.revision, modules: p.modules.map((m) => m.id) }).catch((e) => ({
          ok: false,
          receipts: [],
          error: e.message,
        }))
      : null,
  ]);
  result.static = checkResults.filter((item) => staticIds.includes(item.id));
  result.dynamic = checkResults.filter((item) => dynamicIds.includes(item.id));
  if (outcome) result.quality = outcome;
  let runId = options.runId;
  if (outcome) runId = outcome.runId;
  if (result.architecture && !result.architecture.ok) return { ...result, blockedAt: 'architecture' };
  if (result.static.some((r) => r.status !== 'passed')) return { ...result, blockedAt: 'static' };
  if (result.dynamic.some((r) => r.status !== 'passed')) return { ...result, blockedAt: 'dynamic' };
  if (outcome && (!outcome.ok || outcome.receipts.length !== p.modules.length))
    return { ...result, blockedAt: 'modules' };
  if (p.integrations.length && !p.release) {
    const batch = await runIntegrations(root, c.release);
    result.integrations = batch.results;
    result.integrationPeakConcurrency = batch.peakConcurrency;
    if (!batch.ok) return {...result, blockedAt:'integration'};
  }
  if (p.release) {
    const candidate = await release(root, 'check', {
      revision: state.revision,
      environment: p.environment,
      artifact: options.artifact,
      runId,
      runs: options.runs,
    });
    result.candidate = candidate;
    if (!candidate.ok) return { ...result, blockedAt: 'release' };
  }
  await unchanged(root, components, c, state, event);
  if (p.release && event !== 'pr') {
    const { evidencePath, ...evidence } = result.candidate;
    const path = gatePath(evidencePath);
    const record = {
      version: 1,
      branch: p.branch,
      gate: p.gate,
      event,
      revision: p.revision,
      environment: p.environment,
      policyDigest: p.policyDigest,
      kitDigest: p.kitDigest,
      evidenceDigest: digest(evidence),
      candidate: evidencePath,
    };
    mkdirSync(target(root, '.kit-delivery/gates'), { recursive: true });
    writeFileSync(target(root, path), JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
    result.admissionPath = path;
  }
  const admitted = !!result.admissionPath;
  return {
    ...result,
    ...(p.feedbackOnly || result.feedbackOnly ? {feedbackOnly:true} : {}),
    ok:true,
    gatePassed:true,
    admitted,
    ...(admitted ? {admittedFor:p.gate} : {}),
  };
}

// Check the policy record in addition to the release engine's fresh snapshot and approval.
export async function requireAdmission(root, components, options) {
  const c = await load(root, components);
  const event = process.env.GITHUB_EVENT_NAME === 'push' ? 'push' : 'manual';
  const state = checkout(root, event, options);
  const { branch, revision } = state;
  const environment = options.environment || 'dev';
  const route = resolveGate(c, branch, event, environment);
  if (environment === 'dev') return;
  ensure(route.release, 'Branch does not admit releases');
  const record = read(root, gatePath(options.candidate));
  const evidence = read(root, options.candidate);
  ensure(
    record.version === 1 &&
      record.candidate === options.candidate &&
      record.evidenceDigest === digest(evidence) &&
      record.branch === branch &&
      record.gate === route.gate &&
      record.revision === revision &&
      record.environment === environment &&
      ['manual', 'push'].includes(record.event) &&
      c.tests.events.includes(record.event) &&
      record.kitDigest === c.kitDigest &&
      record.policyDigest === c.policyDigest,
    'Missing, mismatched or stale branch admission',
  );
}

async function smoke(root, c, components, options) {
  ensure(options.execute === 'yes' && c.tests.smoke.length, 'Configure smoke checks and pass --execute yes');
  ensure(
    typeof options.deployment === 'string' &&
      /^\.kit-delivery\/deployments\/[a-z0-9-]+\.json$/.test(options.deployment),
    'Provide --deployment with a deployment record',
  );
  const record = read(root, options.deployment);
  const candidate = record.candidate;
  ensure(
    record.type === 'deployment' &&
      record.version === 1 &&
      candidate?.project === c.quality.project &&
      digest(candidate) === record.candidateDigest &&
      record.readback?.environment === candidate.environment &&
      record.readback.revision === candidate.revision &&
      record.readback.artifactSha256 === (candidate.artifact?.sha256 ?? null),
    'Invalid deployment readback',
  );
  ensure(candidate.environment !== 'dev', 'Smoke requires a formal deployment');
  await requireAdmission(root, components, {
    candidate: record.candidatePath,
    revision: candidate.revision,
    environment: candidate.environment,
  });
  ensure(
    read(root, record.candidatePath).candidateDigest === record.candidateDigest,
    'Deployment candidate mismatch',
  );
  const results = await custom(root, c, c.tests.smoke, record.readback);
  return { ok: results.every((r) => r.status === 'passed'), results, readback: record.readback };
}

function withStages(result) {
  const ran = !!(result.quality || result.architecture || result.static?.length || result.dynamic?.length || result.integrations?.length || result.candidate);
  const formal = result.candidate;
  return {...result, stages:outcome({
    execution: result.blockedAt ? 'failed' : ran ? (result.ok ? 'passed' : 'failed') : 'not-run',
    acceptance: formal ? (formal.ok ? 'passed' : 'failed') : 'not-run',
    integration: result.integrations ? (result.integrations.every(x=>x.status==='passed') ? 'passed' : 'failed') : formal?.results ? (formal.results.every(x=>x.status==='passed') ? 'passed' : 'failed') : 'not-run',
    admission: result.admissionPath ? 'granted' : 'not-granted',
  })};
}
export async function run(root, action, options, components) {
  try {
    const allowed = {
      check: [],
      plan: ['event', 'branch', 'environment', 'base', 'revision'],
      run: ['event', 'branch', 'environment', 'base', 'revision', 'artifact', 'runId', 'runs', 'execute'],
      smoke: ['execute', 'deployment'],
    };
    ensure(Object.hasOwn(allowed, action), 'Use policy check, plan, run or smoke');
    const flags = new Set(['command', 'positional', 'skill', 'optional', 'projectRoot', ...allowed[action]]);
    for (const key of Object.keys(options)) ensure(flags.has(key), 'Unsupported policy option: ' + key);
    if (action === 'check') return inspectPolicy(root, components);
    const c = await load(root, components);
    if (action === 'plan') return { ok: true, admitted: false, preview: true, plan: plan(root, c, options) };
    if (action === 'smoke') return await smoke(root, c, components, options);
    return withStages(await evaluate(root, c, components, options));
  } catch (e) {
    const result = { ok: false, admitted: false, error: e.message };
    return action === 'run' ? withStages(result) : result;
  }
}

export async function planTests(root, options, components) {
  const c = await load(root, components);
  return plan(root, c, options);
}
