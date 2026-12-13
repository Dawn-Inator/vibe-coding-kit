import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { samePathIdentity } from './lib/path-identity.mjs';
import { sanitizedGitEnv } from './git-environment.mjs';

export const DEFAULT_SECRET_LOCAL_PATH = 'secret-key';
const REPO_PATTERN = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/;
const LEGACY_LOCAL_PATH_PATTERN = /^\.\.\/[A-Za-z0-9_.-]+-secret-key$/;

export function isValidSecretLocalPath(localPath) {
  return localPath === DEFAULT_SECRET_LOCAL_PATH || LEGACY_LOCAL_PATH_PATTERN.test(localPath || '');
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...sanitizedGitEnv(process.env), GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' },
  });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} ${args.slice(0, 2).join(' ')} failed: ${(result.stderr || result.error?.message || 'unknown error').trim()}`);
  }
  return result.stdout.trim();
}

function resolvePrimaryRoot(root) {
  const rootPath = realpathSync(root);
  const common = spawnSync('git', ['rev-parse', '--git-common-dir'], {
    cwd: rootPath,
    encoding: 'utf8',
    env: sanitizedGitEnv(process.env),
  });
  if (common.error || common.status !== 0) return rootPath;
  const rawCommon = (common.stdout || '').trim();
  if (!rawCommon) return rootPath;
  const resolvedCommon = isAbsolute(rawCommon) ? rawCommon : resolve(rootPath, rawCommon);
  let realCommon;
  try {
    realCommon = realpathSync(resolvedCommon);
  } catch {
    return rootPath;
  }
  return basename(realCommon) === '.git' ? dirname(realCommon) : rootPath;
}

export function resolveSecretTarget(root, localPath) {
  if (!isValidSecretLocalPath(localPath)) {
    throw new Error('Invalid secrets repository or local path');
  }
  const primaryRoot = resolvePrimaryRoot(root);
  const target = localPath === DEFAULT_SECRET_LOCAL_PATH
    ? join(primaryRoot, DEFAULT_SECRET_LOCAL_PATH)
    : join(dirname(primaryRoot), basename(localPath));
  return { primaryRoot, target };
}

export function planSecrets(root, method) {
  if (!['github', 'vault'].includes(method)) throw new Error('--secrets must be github or vault');
  if (method === 'vault') return { method: 'vault', status: 'not-provisioned' };
  const rootPath = realpathSync(root);
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], {
    cwd: rootPath,
    encoding: 'utf8',
    env: sanitizedGitEnv(process.env),
  });
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec((remote.stdout || '').trim());
  const owner = match?.[1] || run('gh', ['api', 'user', '--jq', '.login'], rootPath);
  const projectName = match?.[2] || basename(rootPath);
  const name = `${projectName}-secret-key`;
  if (!/^[A-Za-z0-9-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name) || name.length > 100) {
    throw new Error('Cannot derive a valid GitHub owner or secret repository name');
  }
  const { target } = resolveSecretTarget(rootPath, DEFAULT_SECRET_LOCAL_PATH);
  if (lstatOrNull(target)) {
    throw new Error(`Secret repository destination already exists: ${target}; preserve it and reconcile manually`);
  }
  return { method: 'github', repository: `${owner}/${name}`, localPath: DEFAULT_SECRET_LOCAL_PATH };
}

export function createSecretRepository(root, plan) {
  if (!REPO_PATTERN.test(plan?.repository || '') || !isValidSecretLocalPath(plan?.localPath)) {
    throw new Error('Invalid secrets repository or local path');
  }
  const { target } = resolveSecretTarget(root, plan.localPath);
  if (lstatOrNull(target)) throw new Error(`Secret repository destination already exists: ${target}`);
  try {
    run('gh', ['repo', 'create', plan.repository, '--private', '--add-readme'], root);
  } catch (error) {
    throw new Error(`Could not create private GitHub secret repository ${plan.repository}; nothing was reused. ${error.message}`);
  }
  try {
    const visibility = run('gh', ['api', `repos/${plan.repository}`, '--jq', '.visibility'], root);
    if (visibility !== 'private') throw new Error(`GitHub reported visibility ${visibility}; private is required`);
    run('gh', ['repo', 'clone', plan.repository, target], root);
  } catch (error) {
    throw new Error(`GitHub repository ${plan.repository} was created but setup did not complete. Preserve it and inspect visibility and ${target} before retrying; no rollback was attempted. ${error.message}`);
  }
}

export function verifySecretRepository(root, plan) {
  if (!REPO_PATTERN.test(plan?.repository || '') || !isValidSecretLocalPath(plan?.localPath)) {
    throw new Error('Invalid secrets repository or local path');
  }
  const { target } = resolveSecretTarget(root, plan.localPath);
  const stat = lstatOrNull(target);
  if (!stat) throw new Error(`Secret repository clone is missing: ${target}`);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Secret repository destination must be a real directory: ${target}`);
  }
  const gitEntry = lstatOrNull(join(target, '.git'));
  if (!gitEntry || gitEntry.isSymbolicLink() || !gitEntry.isDirectory()) {
    throw new Error(`Secret repository destination is not an independent Git checkout: ${target}`);
  }
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: target,
    encoding: 'utf8',
    env: { ...sanitizedGitEnv(process.env), GIT_TERMINAL_PROMPT: '0' },
  });
  if (top.error || top.status !== 0) {
    throw new Error(`Secret repository destination is not an independent Git checkout: ${target}`);
  }
  let topReal;
  let targetReal;
  try {
    topReal = realpathSync(top.stdout.trim());
    targetReal = realpathSync(target);
  } catch {
    throw new Error(`Secret repository destination is not an independent Git checkout: ${target}`);
  }
  if (!samePathIdentity(topReal, targetReal)) {
    throw new Error(`Secret repository destination is not an independent Git checkout: ${target}`);
  }
  const expected = `https://github.com/${plan.repository}.git`;
  const remote = run('git', ['remote', 'get-url', 'origin'], target);
  const canonical = remote
    .replace(/^git@github\.com:/, 'https://github.com/')
    .replace(/^ssh:\/\/git@github\.com\//, 'https://github.com/')
    .replace(/\/?$/, '')
    .replace(/\.git$/, '');
  if (canonical !== expected.slice(0, -4)) {
    throw new Error('Secret repository clone origin does not match the chosen GitHub repository');
  }
  if (run('gh', ['api', `repos/${plan.repository}`, '--jq', '.visibility'], root) !== 'private') {
    throw new Error('Secret repository must be private');
  }
}

function assertSecretPathIgnored(primaryRoot, localPath) {
  if (localPath !== DEFAULT_SECRET_LOCAL_PATH || !lstatOrNull(join(primaryRoot, '.git'))) return;
  const env = sanitizedGitEnv(process.env);
  const tracked = spawnSync('git', ['ls-files', '--stage', '--', localPath], {
    cwd: primaryRoot,
    encoding: 'utf8',
    env,
  });
  if (!tracked.error && tracked.status === 0 && tracked.stdout.trim()) {
    throw new Error(`Nested secret repository path '${localPath}' must not be tracked or registered as a submodule in ${primaryRoot}`);
  }
  const ignored = spawnSync('git', ['check-ignore', '-q', '--', `${localPath}/`], {
    cwd: primaryRoot,
    encoding: 'utf8',
    env,
  });
  if (ignored.error || ignored.status !== 0) {
    throw new Error(`Nested secret repository path '${localPath}' is not ignored by Git in ${primaryRoot}; add /secret-key/ to .gitignore`);
  }
}

function readSecretsConfig(root) {
  const configPath = resolve(root, '.vibe-coding/project.config.json');
  if (!existsSync(configPath)) throw new Error('Required project config is missing: .vibe-coding/project.config.json');
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid .vibe-coding/project.config.json: ${error.message}`);
  }
  return config?.secrets ?? null;
}

export function checkSecretRepository(root) {
  const secrets = readSecretsConfig(root);
  if (!secrets) return { configured: false };
  if (secrets.method === 'vault') return { configured: true, method: 'vault', status: secrets.status || 'not-provisioned' };
  if (secrets.method !== 'github') throw new Error(`Unsupported secrets method: ${secrets.method}`);
  const { primaryRoot, target } = resolveSecretTarget(root, secrets.localPath);
  assertSecretPathIgnored(primaryRoot, secrets.localPath);
  verifySecretRepository(root, secrets);
  return { configured: true, method: 'github', repository: secrets.repository, localPath: secrets.localPath, target };
}

export function prepareSecretRepository(root) {
  const secrets = readSecretsConfig(root);
  if (!secrets) return { configured: false, cloned: false };
  if (secrets.method === 'vault') {
    return { configured: true, method: 'vault', status: secrets.status || 'not-provisioned', cloned: false };
  }
  if (secrets.method !== 'github') throw new Error(`Unsupported secrets method: ${secrets.method}`);
  if (!REPO_PATTERN.test(secrets.repository || '') || !isValidSecretLocalPath(secrets.localPath)) {
    throw new Error('Invalid secrets repository or local path');
  }
  const { primaryRoot, target } = resolveSecretTarget(root, secrets.localPath);
  assertSecretPathIgnored(primaryRoot, secrets.localPath);
  let cloned = false;
  if (!lstatOrNull(target)) {
    const visibility = run('gh', ['api', `repos/${secrets.repository}`, '--jq', '.visibility'], root);
    if (visibility !== 'private') throw new Error('Secret repository must be private');
    run('gh', ['repo', 'clone', secrets.repository, target], primaryRoot);
    cloned = true;
  }
  verifySecretRepository(root, secrets);
  return { configured: true, method: 'github', repository: secrets.repository, localPath: secrets.localPath, target, cloned };
}
