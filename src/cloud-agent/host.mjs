import { readFileSync, realpathSync, readdirSync, existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateProject, validateRequest } from './contract.mjs';
import { sanitizedGitEnv } from '../git-environment.mjs';
import { target } from '../delivery/index.mjs';
import { validateHostDirectory } from '../github-delivery/host-lease.mjs';
import { withHostBudget } from '../github-delivery/slots.mjs';
const operations = ['host-test', 'host-build', 'deploy-dev'];
const read = (root, path) => JSON.parse(readFileSync(target(root, path), 'utf8'));
function cleanEnvironment() {
  for (const key of Object.keys(process.env))
    if (/^(KIT_CLOUD_AGENT_.*TOKEN|KIT_CLOUD_AGENT_URL|GITHUB_TOKEN|GH_TOKEN)$/i.test(key))
      delete process.env[key];
}
function checkout(root, revision) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      env: sanitizedGitEnv(),
      encoding: 'utf8',
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  if (
    realpathSync(git('rev-parse', '--show-toplevel')) !== root ||
    git('rev-parse', '--verify', 'HEAD^{commit}') !== revision ||
    git('status', '--porcelain=v1', '--untracked-files=all')
  )
    throw new Error('Clean checkout at exact revision required');
}
export async function executeHost(operation, parameters, env = process.env) {
  cleanEnvironment();
  if (!operations.includes(operation)) throw new Error('Unknown operation');
  const request = { version: 1, operation, ...parameters };
  validateRequest(request);
  if (request.operation !== operation) throw new Error('Operation mismatch');
  if (
    typeof env.KIT_CLOUD_AGENT_ROOT !== 'string' ||
    !isAbsolute(env.KIT_CLOUD_AGENT_ROOT) ||
    resolve(env.KIT_CLOUD_AGENT_ROOT) !== env.KIT_CLOUD_AGENT_ROOT
  )
    throw new Error('Absolute checkout root required');
  const root = realpathSync(env.KIT_CLOUD_AGENT_ROOT);
  const lock = env.KIT_HOST_LOCK_DIRECTORY;
  validateHostDirectory(lock);
  if (process.env.KIT_HOST_LOCK_DIRECTORY !== lock) throw new Error('Host lock environment mismatch');
  const state = read(root, '.vibe-coding/delivery/install.json');
  const config = validateProject(read(root, '.vibe-coding/delivery/cloud-agent.json'));
  if (
    state.version !== 1 ||
    !Array.isArray(state.components) ||
    !state.components.includes('cloud-agent') ||
    !config.operations.includes(operation) ||
    config.project !== request.project
  )
    throw new Error('Cloud agent is not enabled for project and operation');
  checkout(root, request.revision);
  if (operation === 'host-test') {
    if (!state.components.includes('quality')) throw new Error('Quality not enabled');
    const quality = await import('../quality/index.mjs');
    const plan = await quality.run(root, 'plan', { module: request.module });
    if (!plan.ok || plan.project !== request.project || plan.modules?.length !== 1)
      throw new Error('Quality project or module mismatch');
    const pool = await import('../pool/index.mjs');
    let placement = { pool: 'local' };
    if (existsSync(target(root, '.vibe-coding/delivery/pool.json'))) {
      const id = env.KIT_CLOUD_AGENT_HOST_ID;
      if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(id))
        throw new Error('Trusted host ID required');
      let assignedHost;
      for (const task of plan.modules[0].tasks) {
        const host = pool
          .eligibleHosts(root, {
            project: plan.project,
            module: request.module,
            requires: task.requires,
            resources: task.resources,
          })
          .find((h) => h.id === id);
        if (!host) throw new Error('Host not eligible for module task');
        assignedHost = host;
      }
      if (!assignedHost) throw new Error('No tasks');
      placement = { assignedHost };
    }
    const result = await quality.runQuality(root, {
      module: request.module,
      revision: request.revision,
      ...placement,
    });
    if (!result.ok) throw new Error('Quality operation failed');
    return { ok: true, operation, requestId: request.requestId };
  }
  return withHostBudget({ directory: lock, exclusive: true }, async () => {
    checkout(root, request.revision);
    if (operation === 'host-build') {
      if (!state.components.includes('build')) throw new Error('Build not enabled');
      const build = await import('../build/index.mjs');
      const plan = await build.run(root, 'plan', { recipe: request.recipe });
      if (
        !plan.ok ||
        plan.project !== request.project ||
        plan.recipes?.length !== 1 ||
        plan.recipes[0].environment !== 'dev'
      )
        throw new Error('Build recipe must match project and dev');
      const result = await build.run(root, 'build', {
        recipe: request.recipe,
        revision: request.revision,
        execute: 'yes',
        approve: 'yes',
      });
      if (
        !result.ok ||
        !['synthetic', 'command'].includes(result.buildMode) ||
        !/^artifact-[a-z0-9-]+$/.test(result.artifactId || '') ||
        !/^[a-f0-9]{64}$/.test(result.artifactSha256 || '')
      )
        throw new Error('Build failed');
      return {
        ok: true,
        operation,
        requestId: request.requestId,
        buildMode: result.buildMode,
        artifactId: result.artifactId,
        artifactSha256: result.artifactSha256,
      };
    }
    if (!state.components.includes('release') || !state.components.includes('policy'))
      throw new Error('Release and policy required');
    const dir = target(root, '.kit-delivery/candidates');
    const found = readdirSync(dir)
      .filter((x) => /^[a-z0-9-]+\.json$/.test(x))
      .map((name) => ({
        path: `.kit-delivery/candidates/${name}`,
        value: read(root, `.kit-delivery/candidates/${name}`),
      }))
      .filter(
        ({ value }) =>
          value.type === 'candidate' &&
          value.ok === true &&
          value.candidate?.project === request.project &&
          value.candidate?.environment === 'dev' &&
          value.candidate?.revision === request.revision,
      );
    if (found.length !== 1) throw new Error('Exactly one matching dev candidate required');
    const { path, value } = found[0];
    if (!Array.isArray(value.candidate.receipts)) throw new Error('Invalid candidate receipts');
    const runs = Object.fromEntries(value.candidate.receipts.map((r) => [r.module, r.runId]));
    if (Object.keys(runs).length !== value.candidate.receipts.length)
      throw new Error('Duplicate candidate receipts');
    const { run } = await import('../delivery/index.mjs');
    const result = await run(root, 'release', {
      positional: ['release', 'deploy'],
      environment: 'dev',
      revision: request.revision,
      candidate: path,
      runs: JSON.stringify(runs),
      ...(value.candidate.artifact ? { artifact: value.candidate.artifact.id } : {}),
      approve: 'yes',
    });
    if (!result.ok) throw new Error('Deploy failed');
    return { ok: true, operation, requestId: request.requestId };
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const operation = process.argv[2];
    if (process.argv.length !== 3) throw new Error('Expected fixed operation and JSON on stdin');
    const raw = readFileSync(0, 'utf8');
    if (Buffer.byteLength(raw) > 4096) throw new Error('Request too large');
    const result = await executeHost(operation, JSON.parse(raw));
    process.stdout.write(JSON.stringify({ ok: true, result }) + '\n');
  } catch {
    process.stderr.write('Host request rejected or operation failed\n');
    process.exitCode = 1;
  }
}
