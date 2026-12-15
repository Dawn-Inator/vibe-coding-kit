import { outcome, executionStatus } from '../outcome.mjs';
import { readFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { target } from '../delivery/index.mjs';
import { sanitizedGitEnv } from '../git-environment.mjs';
import { validateProject, validateRequest, digestRequest } from './contract.mjs';
import { parity } from './parity.mjs';
import { send, status, inspectClient } from './client.mjs';

function git(root, ...args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: sanitizedGitEnv(),
    timeout: 15000,
    maxBuffer: 10 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
function checkout(root, revision) {
  if (realpathSync(git(root, 'rev-parse', '--show-toplevel')) !== realpathSync(root))
    throw new Error('Use checkout root');
  const head = git(root, 'rev-parse', '--verify', 'HEAD^{commit}');
  if (!/^[a-f0-9]{40}$/.test(head) || (revision !== undefined && head !== revision))
    throw new Error('Revision must match checked-out HEAD');
  if (git(root, 'status', '--porcelain=v1', '--untracked-files=all'))
    throw new Error('Clean checkout required');
  return head;
}
function projectConfig(root) {
  return validateProject(
    JSON.parse(readFileSync(target(root, '.vibe-coding/delivery/cloud-agent.json'), 'utf8')),
  );
}
// A workflow's success alone does not prove that a real build was produced.
export function executionProjection(result) {
  if (['host-build', 'app-build'].includes(result.operation) && result.state === 'succeeded') {
    if (result.buildMode === 'synthetic') return 'simulated';
    if (result.buildMode !== 'command' || !result.artifactId || !result.artifactSha256) return 'unknown';
  }
  return executionStatus(result.state);
}
const allowed = {
  bootstrap: ['check'],
  parity: ['query'],
  plan: ['operation', 'requestId', 'revision', 'module', 'recipe', 'runner'],
  run: ['operation', 'requestId', 'revision', 'module', 'recipe', 'runner', 'execute'],
  status: ['requestId'],
};
const common = ['command', 'positional', 'skill', 'optional', 'projectRoot'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export async function run(root, action, options = {}) {
  try {
    if (!Object.hasOwn(allowed, action)) throw new Error('Unknown cloud-agent action');
    for (const key of Object.keys(options))
      if (!common.includes(key) && !allowed[action].includes(key))
        throw new Error(`Unsupported cloud-agent option: ${key}`);
    if (
      options.positional &&
      (options.positional.length !== 2 ||
        options.positional[0] !== 'cloud-agent' ||
        options.positional[1] !== action)
    )
      throw new Error('Invalid positional arguments');
    const config = projectConfig(root);
    if (action === 'bootstrap') {
      if (options.check !== undefined && ![true, false, 'yes', 'no'].includes(options.check))
        throw new Error('Invalid check');
      let head = null,
        checkoutError = null;
      try {
        head = checkout(root);
      } catch (error) {
        checkoutError = error.message;
      }
      const brokerConfigured = !!(process.env.KIT_CLOUD_AGENT_URL && process.env.KIT_CLOUD_AGENT_TOKEN);
      let client = null;
      try {
        client = await inspectClient();
      } catch {
        /* setup may be absent */
      }
      const node26 = Number(process.versions.node.split('.')[0]) === 26;
      const environment = {
        claudeRemote: process.env.CLAUDE_CODE_REMOTE === 'true',
        codexCloud: process.env.CODEX_CLOUD === '1',
        kitCloudAgent: process.env.KIT_CLOUD_AGENT === '1',
      };
      return {
        ok: node26 && !!head && brokerConfigured && !!client?.configured,
        action,
        node26,
        head,
        checkoutError,
        brokerConfigured,
        environment,
        client,
      };
    }
    if (action === 'parity') {
      if (options.query !== undefined && (typeof options.query !== 'string' || !options.query.trim()))
        throw new Error('Invalid query');
      return await parity(root, config, options.query);
    }
    if (action === 'status') {
      if (typeof options.requestId !== 'string' || !uuid.test(options.requestId))
        throw new Error('Valid requestId required');
      const result = await status(config.project, options.requestId);
      return {
        ok: true,
        action,
        status: 'queried',
        stages: outcome({ execution: executionProjection(result) }),
        result,
        admitted: false,
      };
    }
    if (typeof options.operation !== 'string' || !config.operations.includes(options.operation))
      throw new Error('Operation is not enabled');
    if (action === 'run' && (options.execute !== 'yes' || !options.requestId))
      throw new Error('run requires --execute yes and explicit requestId');
    const request = {
      version: 1,
      project: config.project,
      operation: options.operation,
      requestId: options.requestId ?? randomUUID(),
    };
    for (const key of ['revision', 'module', 'recipe', 'runner'])
      if (options[key] !== undefined) request[key] = options[key];
    validateRequest(request);
    if (options.operation !== 'host-status') checkout(root, request.revision);
    const digest = digestRequest(request);
    if (action === 'plan') return { ok: true, action, request, digest, admitted: false };
    const result = await send(request);
    return {
      ok: true,
      action,
      status:
        result.replayed === true
          ? 'replayed'
          : result.replayed === false
            ? 'response-received'
            : 'response-received-replay-unknown',
      replayed: result.replayed ?? null,
      stages: outcome({ execution: executionProjection(result) }),
      request,
      digest,
      result,
      admitted: false,
    };
  } catch (error) {
    return { ok: false, action, error: error.message, admitted: false };
  }
}
