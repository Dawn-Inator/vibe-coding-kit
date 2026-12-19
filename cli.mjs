#!/usr/bin/env node
import { selectBundles, parseBundles } from './src/skills/bundles.mjs';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { arch, platform, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runReuseCatalog } from './src/contracts/reuse-catalog.mjs';
import { checkHygiene, writeBaseline } from './src/hygiene/check.mjs';
import { checkKit, getKitRegistration, inspectKit, prepareKit } from './src/dependencies/submodule.mjs';
import { syncProjectSkills } from './src/skills/project-sync.mjs';
import { composeSources } from './src/skills/composition.mjs';
import { isMainModule } from './src/lib/main-module.mjs';
import { isPathWithin, samePathIdentity } from './src/lib/path-identity.mjs';
import { sanitizedGitEnv } from './src/git-environment.mjs';
import { DEFAULT_SECRET_LOCAL_PATH, planSecrets, createSecretRepository, verifySecretRepository, checkSecretRepository, prepareSecretRepository } from './src/secrets-setup.mjs';
import { createInterface } from 'node:readline/promises';
import { loadOptionalCatalog, resolveOptionalSelection } from './src/optional/catalog.mjs';
import { planOptionalConfiguration } from './src/optional/configuration.mjs';
import { OPTIONAL_GROUPS, validateOptionalPreferences } from './src/optional/preferences.mjs';
import { inspectOptionalComponent, installOptionalComponent } from './src/optional/runtime.mjs';

const REPO_ROOT = dirname(fileURLToPath(import.meta.url));
const DEFAULT_URL = 'https://github.com/Dawn-Inator/vibe-coding-kit.git';
const KIT_PATH = '.vibe-coding/kit';
const LOADING_SYNC_MESSAGES = {
  migrated: 'Added the kit-managed block to .vibe-coding/loading.md; its previous text is now the extra block. Review the extra block and remove rules that the Kit block now covers.',
  'kit-updated': 'Refreshed the kit-managed block of .vibe-coding/loading.md from the pinned Kit; the extra block is unchanged.',
  normalized: 'Normalized the block layout of .vibe-coding/loading.md; no rules changed.',
};
const MIRROR_IGNORE_BEGIN = '# BEGIN vibe-coding-kit local skill mirrors';
const MIRROR_IGNORE_END = '# END vibe-coding-kit local skill mirrors';
const MIRROR_IGNORE_BLOCK = `${MIRROR_IGNORE_BEGIN}\n/.agents/skills/\n/.claude/skills/\n/.claude/agents/explorer.md\n/.claude/agents/module-owner.md\n/.claude/agents/reviewer.md\n/.claude/agents/sub-planner.md\n${MIRROR_IGNORE_END}\n`;
const SECRETS_IGNORE_BEGIN = '# BEGIN vibe-coding-kit local secret repository';
const SECRETS_IGNORE_END = '# END vibe-coding-kit local secret repository';
const SECRETS_IGNORE_BLOCK = `${SECRETS_IGNORE_BEGIN}\n/secret-key/\n${SECRETS_IGNORE_END}\n`;

function parseArgs(argv) {
  const [command = 'help', ...rest] = argv;
  const options = { command, positional: [] };
  options.skill = [];
  options.optional = [];
  if (command === 'worktree' || command === 'worktrees') {
    options.forwarded = [];
    for (let index = 0; index < rest.length; index += 1) {
      const value = rest[index];
      if (value === '--project-root') {
        const next = rest[index + 1];
        if (!next || next.startsWith('--')) throw new Error('Option --project-root requires a value');
        options.projectRoot = next;
        index += 1;
        continue;
      }
      if (value === '--offline') { options.offline = true; continue; }
      if (value.startsWith('--project-root=')) {
        options.projectRoot = value.slice('--project-root='.length);
        if (!options.projectRoot) throw new Error('Option --project-root requires a value');
        continue;
      }
      options.forwarded.push(value);
      if (value.startsWith('--') && !value.includes('=')) {
        const next = rest[index + 1];
        if (next && !next.startsWith('--')) { options.forwarded.push(next); index += 1; }
      }
    }
    return options;
  }
  for (let index = 0; index < rest.length; index += 1) {
    const value = rest[index];
    if (!value.startsWith('--')) { options.positional.push(value); continue; }
    if (value === '--check') { options.check = true; continue; }
    if (value === '--offline') { options.offline = true; continue; }
    const optionText = value.slice(2);
    const equalsAt = optionText.indexOf('=');
    const key = equalsAt < 0 ? optionText : optionText.slice(0, equalsAt);
    const inline = equalsAt < 0 ? undefined : optionText.slice(equalsAt + 1);
    const next = inline ?? rest[index + 1];
    if (inline === undefined) index += 1;
    if (!next || next.startsWith('--')) throw new Error(`Option --${key} requires a value`);
    const normalized = key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    if (normalized === 'skill') options.skill.push(next);
    else if (normalized === 'optional') options.optional.push(next);
    else options[normalized] = next;
  }
  return options;
}

function git(root, args, { allowFailure = false, env = process.env } = {}) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: sanitizedGitEnv(env) });
  if (result.error) throw result.error;
  if (!allowFailure && result.status !== 0) throw new Error(`git ${args.join(' ')} failed (${result.status}): ${(result.stderr || result.stdout || '').trim()}`);
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

const ONBOARDING_PROFILES = new Set(['rapid', 'standard', 'scale', 'single', 'dual', 'custom', 'skip']);
function validateOnboarding(options) {
  if (options.onboarding !== undefined && !ONBOARDING_PROFILES.has(options.onboarding)) throw new Error('--onboarding must be rapid, standard, scale, single, dual, custom, or skip');
}
function supportsOnboarding(kitRoot) {
  const cli = resolve(kitRoot, 'cli.mjs');
  if (!existsSync(cli) || !existsSync(resolve(kitRoot, 'src/delivery/index.mjs'))) return false;
  const help = spawnSync(process.execPath, [cli, 'help'], { encoding: 'utf8' });
  return !help.error && help.status === 0 && help.stdout.includes('--onboarding') && help.stdout.includes('delivery setup');
}
function printSetupResult(result, { check = false } = {}) {
  if (check || !result.ok || !process.stdin.isTTY || !process.stdout.isTTY) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.declined) { console.log('已取消可选配置。'); return; }
  if (result.unchanged) { console.log('配置已存在，未作更改。'); return; }
  const files = Array.isArray(result.writes) ? result.writes : [];
  console.log(files.length ? `配置完成，已写入 ${files.length} 个文件：${files.slice(0, 8).join('、')}${files.length > 8 ? ' 等' : ''}` : '配置完成，没有新增文件。');
  console.log('配置位置：.vibe-coding/delivery/install.json');
  console.log('下一步：运行 node .vibe-coding/kit/cli.mjs delivery doctor 检查配置。');
}
async function onboarding(root, profile, { check = false, interactive = false } = {}) {
  if (profile === 'skip') return;
  const kitRoot = resolve(root, KIT_PATH);
  if (!supportsOnboarding(kitRoot)) {
    if (profile !== undefined) throw new Error('The pinned Kit revision does not support delivery onboarding; update the Kit pin before opting in. Existing configuration was preserved.');
    console.log('The pinned Kit revision has no delivery onboarding; core initialization is complete.');
    return;
  }
  if (interactive && profile === undefined) {
    console.log('可以现在配置自动化测试、分支与机器规划，也可以跳过，稍后再设置。');
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    let answer;
    try { answer = (await prompt.question('开始可选配置吗？[y/N] ')).trim().toLowerCase(); } finally { prompt.close(); }
    if (!['y', 'yes'].includes(answer)) { console.log('已跳过可选配置。'); return; }
  }
  const { run } = await import(pathToFileURL(resolve(kitRoot, 'src/delivery/index.mjs')).href);
  const tty = process.stdin.isTTY && process.stdout.isTTY;
  const args = { ...(profile === undefined ? {} : { profile, ...(!tty || check ? { testing: 'off' } : {}) }), ...(check ? { check: true } : {}) };
  const result = await run(root, 'setup', args);
  printSetupResult(result, { check });
  if (!result.ok) throw new Error('Delivery setup did not complete; inspect the reported conflicts or error.');
}

async function install(root, options) {
  if (options.managedDockOptIn !== undefined || options.installMediated !== undefined) {
    throw new Error('The managed Dock setup options are retired and no longer supported.');
  }
  validateOnboarding(options);
  const allowed = new Set(['command', 'positional', 'skill', 'optional', 'projectRoot', 'url', 'ref', 'identityName', 'identityEmail', 'mirrorPolicy', 'check', 'secrets', 'onboarding', 'skillBundles']);
  const unsupported = Object.keys(options).filter((key) => !allowed.has(key));
  if (unsupported.length) throw new Error(`Unsupported install option(s): ${unsupported.map((key) => `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`).join(', ')}`);
  if (options.positional.length) throw new Error(`Unexpected install argument(s): ${options.positional.join(' ')}`);
  parseBundles(options.skillBundles);
  const optionalOverrides = parseOptionalOverrides(options.optional);
  const url = options.url || DEFAULT_URL;
  const mirrorPolicy = options.mirrorPolicy || 'local';
  if (!['local', 'tracked'].includes(mirrorPolicy)) throw new Error('--mirror-policy must be local or tracked');
  if (url.startsWith('-') || !url.trim() || /[\0\r\n]/.test(url)) throw new Error('--url must be a non-empty Git URL');
  if (options.ref && (options.ref.startsWith('-') || /[\0\r\n]/.test(options.ref))) throw new Error('--ref must be a non-empty Git ref or commit');
  const rootReal = realpathSync(root);
  const top = git(rootReal, ['rev-parse', '--show-toplevel']).stdout.trim();
  if (!samePathIdentity(top, rootReal)) throw new Error(`--project-root must be the existing Git project root (${top})`);
  assertNoSymlinkPaths(rootReal, [resolve(rootReal, '.gitmodules')]);
  const status = git(rootReal, ['status', '--porcelain=v1', '--untracked-files=all']);
  git(rootReal, ['rev-parse', '--verify', 'HEAD']);
  const registration = getKitRegistrationOrNull(rootReal);
  if (registration) {
    if (registration.name !== 'vibe-coding-kit' || registration.path !== KIT_PATH) throw new Error(`Kit registration must be named vibe-coding-kit at ${KIT_PATH}`);
    if (registration.url !== url) throw new Error(`Registered kit URL ${registration.url} differs from requested URL ${url}; pass --url to select the registered source explicitly`);
    const ready = checkKit({ projectRoot: rootReal });
    if (options.ref) {
      const requested = git(ready.path, ['rev-parse', '--verify', '--end-of-options', `${options.ref}^{commit}`], { allowFailure: true });
      if (requested.status !== 0) {
        throw new Error(`Requested --ref '${options.ref}' is not a locally known commit in the installed kit. Repeats do not fetch; use the project's explicit kit update workflow to change the pin.`);
      }
      const requestedCommit = requested.stdout.trim();
      if (requestedCommit !== ready.commit) {
        throw new Error(`Project is pinned to ${ready.commit}, while --ref '${options.ref}' resolves locally to ${requestedCommit}; install does not upgrade registered kits. Use the project's explicit kit update workflow to change the pin.`);
      }
    }
    if (options.skillBundles !== undefined) console.log('Existing skill selections and snapshots are preserved; --skill-bundles does not change an initialized project.');
    if (options.onboarding && options.onboarding !== 'skip' && !supportsOnboarding(resolve(rootReal, KIT_PATH))) throw new Error('The pinned Kit revision does not support delivery onboarding; update the Kit pin before opting in.');
    if (options.check) {
      if (options.onboarding && options.onboarding !== 'skip') await onboarding(rootReal, options.onboarding, { check: true });
      if (options.optional.length) await configureOptional(rootReal, resolve(rootReal, KIT_PATH), optionalOverrides, { interactive: false, checkOnly: true });
      const skills = syncProjectSkills({ projectRoot: rootReal, kitRoot: resolve(rootReal, KIT_PATH), checkOnly: true });
      if (!skills.ok) throw new Error(`Kit is initialized but skill projections need repair: ${skills.problems.join('; ')}. Run the project's skills:sync command.`);
      console.log(`Kit ${ready.commit} is ready; check performed without changing configuration or starting optional setup.`);
      return;
    }
    if (options.optional.length) await configureOptional(rootReal, resolve(rootReal, KIT_PATH), optionalOverrides, { interactive: false });
    if (options.onboarding && options.onboarding !== 'skip') await onboarding(rootReal, options.onboarding);
    const skills = syncProjectSkills({ projectRoot: rootReal, kitRoot: resolve(rootReal, KIT_PATH), checkOnly: true });
    if (!skills.ok) throw new Error(`Kit is initialized but skill projections need repair: ${(skills.problems || []).join('; ')}. Run the project's skills:sync command.`);
    console.log(options.optional.length
      ? `Kit ${ready.commit} is ready; requested optional configuration was applied.`
      : `Kit ${ready.commit} is ready; existing configuration and local files were preserved.`);
    return;
  }
  if (!options.identityName?.trim() || !options.identityEmail?.trim()) throw new Error('fresh install requires --identity-name and --identity-email');
  if (status.stdout.trim()) throw new Error(`Refusing first install into a dirty Git project; commit or remove existing changes first:\n${status.stdout.trim()}`);
  assertSafeInstallTargets(rootReal);
  assertProjectionTargetsAvailable(rootReal);
  assertNoSymlinkPaths(rootReal, ['.gitignore', 'package.json', '.vibe-coding/skills', 'engineering/automation/vibe-coding'].map((path) => resolve(rootReal, path)));
  // Validate all init options and conflicts before the first repository mutation.
  const secrets = options.secrets ? planSecrets(rootReal, options.secrets) : undefined;
  const optional = Object.fromEntries(OPTIONAL_GROUPS.map((group) => [group, false]));
  const currentConfig = projectConfig(rootReal);
  const detected = options.check ? new Map() : await inspectPluginComponents(REPO_ROOT, process.env);
  applyInstalledPluginDefaults(REPO_ROOT, optional, detected, currentConfig.optional, optionalOverrides);
  Object.assign(optional, optionalOverrides);
  if (!options.optional.length && process.stdin.isTTY && process.stdout.isTTY && !options.check) {
    const asked = await askOptionalCategories(REPO_ROOT, optional, detected, currentConfig.optional);
    Object.assign(optional, asked);
  }
  const selectionPlan = resolveOptionalSelection({ kitRoot: REPO_ROOT, projectRoot: rootReal, projectConfig: {}, overrides: optional, fresh: true });
  const optionalStatuses = options.check ? new Map() : await preflightOptionalComponents(REPO_ROOT, selectionPlan.components, process.env, detected);
  if (!options.check) assertOptionalPreflight(selectionPlan.components, optionalStatuses);
  const plan = plannedInitFiles(rootReal, { ...options, url, mirrorPolicy, secretsPlan: secrets, optionalSelection: optional });
  assertNoSymlinkPaths(rootReal, [
    ...plan.entries.map(({ path }) => path),
    resolve(rootReal, '.gitmodules'),
    ...(secrets?.localPath === DEFAULT_SECRET_LOCAL_PATH ? [resolve(rootReal, DEFAULT_SECRET_LOCAL_PATH)] : []),
  ]);
  if (plan.conflicts.length) throw new Error(`Install preflight found conflicts: ${plan.conflicts.join(', ')}`);
  validateSkillPlan(rootReal, plan.config, plan.entries);
  if (options.check) {
    if (secrets) console.log(`Secrets choice: ${secrets.method}${secrets.repository ? `; would create private ${secrets.repository} and clone to ${secrets.localPath}` : '; Vault setup remains project-owned'}.`);
    printOptionalSummary(optional, selectionPlan);
    if (options.onboarding && options.onboarding !== 'skip') console.log(`Would request delivery setup profile ${options.onboarding} with testing off after initialization; selected revision compatibility and delivery changes cannot be checked before registration.`);
    if (plan.writes.some(({ path }) => path === resolve(rootReal, '.nvmrc'))) console.log('Would create .nvmrc with Node 26.');
    console.log(`Would register ${url} at ${KIT_PATH}, initialize the selected kit revision, and create ${plan.writes.length} project file(s). Remote state was not checked.`);
    process.exitCode = 1;
    return;
  }
  const add = ['submodule', 'add', '--name', 'vibe-coding-kit', '--', url, KIT_PATH];
  try { git(rootReal, add, { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }); }
  catch (error) {
    throw new Error(`${error.message}\nNo rollback was attempted. Inspect .gitmodules, the index, and ${KIT_PATH} for partial registration before retrying.`);
  }
  let resolvedRef;
  if (options.ref) {
    const fetched = git(resolve(rootReal, KIT_PATH), ['fetch', '--no-tags', 'origin', options.ref], {
      allowFailure: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    if (fetched.status !== 0) throw new Error(`Submodule registered and initialized, but --ref '${options.ref}' could not be fetched. Registration and checkout remain in place; repair with git -C ${KIT_PATH} fetch origin ${options.ref}.`);
    resolvedRef = git(resolve(rootReal, KIT_PATH), ['rev-parse', '--verify', 'FETCH_HEAD^{commit}']).stdout.trim();
    const tagRef = options.ref.startsWith('refs/tags/') ? options.ref : `refs/tags/${options.ref}`;
    const looksLikeCommit = /^[0-9a-f]{7,64}$/i.test(options.ref);
    const validTagRef = !looksLikeCommit && git(resolve(rootReal, KIT_PATH), ['check-ref-format', tagRef], { allowFailure: true }).status === 0;
    if (validTagRef) {
      let localTag = git(resolve(rootReal, KIT_PATH), ['rev-parse', '--verify', '--end-of-options', `${tagRef}^{commit}`], { allowFailure: true });
      if (localTag.status !== 0) {
        const tagFetch = git(resolve(rootReal, KIT_PATH), ['fetch', '--no-tags', 'origin', `${tagRef}:${tagRef}`], {
          allowFailure: true,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        });
        if (tagFetch.status !== 0) {
          throw new Error(`Submodule is registered and initialized, but requested tag '${options.ref}' could not be retained as a local ref for repeat installs. Registration remains at its initial pin; repair with git -C ${KIT_PATH} fetch origin ${tagRef}:${tagRef}.`);
        }
        localTag = git(resolve(rootReal, KIT_PATH), ['rev-parse', '--verify', '--end-of-options', `${tagRef}^{commit}`], { allowFailure: true });
      }
      if (localTag.status !== 0 || localTag.stdout.trim() !== resolvedRef) throw new Error(`Requested --ref '${options.ref}' resolved to ${resolvedRef}, but its local tag ref ${tagRef} resolves differently. Registration remains; inspect the tag and submodule pin before retrying.`);
    }
    try {
      git(resolve(rootReal, KIT_PATH), ['checkout', '--detach', resolvedRef]);
      git(rootReal, ['add', '--', KIT_PATH]);
    } catch (error) {
      throw new Error(`Submodule is registered at ${KIT_PATH}; ref ${options.ref} was fetched as ${resolvedRef}, but pinning did not complete. No rollback was attempted. Inspect the checkout and parent index before retrying. ${error.message}`);
    }
  }
  const targetCli = resolve(rootReal, KIT_PATH, 'cli.mjs');
  if (!existsSync(targetCli)) throw new Error(`Kit submodule is registered at ${KIT_PATH}${resolvedRef ? ` (${resolvedRef})` : ''}, but that revision has no cli.mjs to run init. Registration remains; inspect the pin and use a supported kit revision.`);
  const help = spawnSync(process.execPath, [targetCli, 'help'], { cwd: rootReal, encoding: 'utf8' });
  if (help.error || help.status !== 0 || !help.stdout.includes('--identity-name')) throw new Error(`Selected kit revision does not support the required init options; kit registration remains. Choose a compatible revision before configuring project configuration.`);
  if (options.skillBundles !== undefined && !help.stdout.includes('--skill-bundles')) throw new Error('Selected Kit revision does not support --skill-bundles; choose a compatible pin before initialization');
  if (options.onboarding && options.onboarding !== 'skip' && !supportsOnboarding(resolve(rootReal, KIT_PATH))) throw new Error('Selected Kit revision does not support delivery onboarding. Registration remains; choose a compatible pin before initialization.');
  if (secrets?.method === 'github') {
    try { createSecretRepository(rootReal, secrets); } catch (error) {
      throw new Error(`${error.message} To recover, inspect GitHub ${secrets.repository} and local checkout ${secrets.localPath}; create a private repository only if absent, verify its ownership and privacy, clone it to that path, then run init with these arguments: ${JSON.stringify(['init', '--project-root', rootReal, '--url', url, '--identity-name', options.identityName, '--identity-email', options.identityEmail, '--mirror-policy', mirrorPolicy, '--secrets', 'github', '--secrets-repository', secrets.repository, '--secrets-local-path', secrets.localPath, ...options.skill.flatMap((skill) => ['--skill', skill])])}. Pass each JSON string as one argument.`);
    }
    console.log(`Created private secret repository ${secrets.repository} and cloned it to ${secrets.localPath}; it will be preserved if later setup fails.`);
  }
  const initArgs = ['init', '--project-root', rootReal, '--url', url, '--identity-name', options.identityName, '--identity-email', options.identityEmail, '--mirror-policy', mirrorPolicy];
  if (options.onboarding !== undefined && supportsOnboarding(resolve(rootReal, KIT_PATH))) initArgs.push('--onboarding', options.onboarding);
  if (options.skillBundles !== undefined) initArgs.push('--skill-bundles', options.skillBundles);
  if (secrets?.method) initArgs.push('--secrets', secrets.method);
  if (secrets?.method === 'github') initArgs.push('--secrets-repository', secrets.repository, '--secrets-local-path', secrets.localPath);
  for (const skill of options.skill) initArgs.push('--skill', skill);
  for (const [group, enabled] of Object.entries(optional)) initArgs.push('--optional', `${group}=${enabled ? 'on' : 'off'}`);
  const initialized = spawnSync(process.execPath, [targetCli, ...initArgs], { cwd: rootReal, stdio: 'inherit', env: sanitizedGitEnv(process.env) });
  if (initialized.error) throw initialized.error;
  if (initialized.status !== 0) throw new Error(`Kit submodule is registered${resolvedRef ? ` at ${resolvedRef}` : ''}, but project initialization did not complete. Registration and some setup may remain; no rollback was attempted. Inspect the project config, generated projections, and reported setup failure before retrying. Recovery arguments (pass each JSON string as one argument): ${JSON.stringify(initArgs)}.`);
  // Older compatible pinned Kit revisions may not create the runtime default.
  // Recheck all authorities after their init, and create only with exclusive open.
  if (plan.writes.some(({ path }) => path === resolve(rootReal, '.nvmrc')) && !hasNodeRuntimePin(rootReal)) {
    assertNoSymlinkPaths(rootReal, [resolve(rootReal, '.nvmrc')]);
    writeFileSync(resolve(rootReal, '.nvmrc'), '26\n', { flag: 'wx' });
  }
  const readyKit = resolve(rootReal, KIT_PATH);
  const selected = resolveOptionalSelection({ kitRoot: readyKit, projectRoot: rootReal, projectConfig: JSON.parse(readFileSync(resolve(rootReal, '.vibe-coding/project.config.json'), 'utf8')), fresh: true });
  printOptionalSummary(optional, selected);
}

function validateSkillPlan(projectRoot, config, entries = [], kitRoot = REPO_ROOT) {
  const scratch = mkdtempSync(resolve(tmpdir(), 'vibe-coding-kit-install-preflight-'));
  try {
    const localSkills = resolve(projectRoot, '.vibe-coding/skills');
    const scratchSkills = resolve(scratch, '.vibe-coding/skills');
    mkdirSync(scratchSkills, { recursive: true });
    if (existsSync(localSkills)) cpSync(localSkills, scratchSkills, { recursive: true });
    for (const entry of entries.filter((item) => item.skillSnapshot)) {
      const destination = resolve(scratchSkills, entry.skillSnapshot);
      mkdirSync(dirname(destination), { recursive: true });
      if (!existsSync(destination)) writeFileSync(destination, entry.content, { mode: entry.mode });
    }
    for (const [name, decision] of Object.entries(config.skills.skills)) {
      if (decision.mode === 'extend' && !existsSync(resolve(scratchSkills, name, 'EXTENSION.md'))) {
        const target = resolve(scratchSkills, name, 'EXTENSION.md');
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, `---\nname: ${name}\n---\n\nAdd project-specific guidance here.\n`);
      }
    }
    composeSources({ projectRoot: scratch, kitRoot, skillsConfig: config.skills, projectConfig: config });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function getKitRegistrationOrNull(root) {
  try { return getKitRegistration({ projectRoot: root, path: KIT_PATH }); }
  catch (error) { if (error.message.startsWith('No .gitmodules entry registers ')) return null; throw error; }
}

function assertSafeInstallTargets(root) {
  const target = resolve(root, KIT_PATH);
  for (const path of [resolve(root, '.vibe-coding'), target]) {
    if (isSymlink(path)) throw new Error(`Refusing symlink install target: ${path}`);
  }
  if (existsSync(target)) {
    if (readdirSync(target).length) throw new Error(`Install target is occupied and will be preserved: ${target}`);
    throw new Error(`Install target already exists; remove or register it explicitly: ${target}`);
  }
  const modules = git(root, ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.(path|url)$'], { allowFailure: true });
  if (modules.status === 0) {
    const entries = new Map();
    for (const line of modules.stdout.split(/\r?\n/).filter(Boolean)) {
      const at = line.indexOf(' ');
      if (at < 0) continue;
      const match = /^submodule\.(.+)\.(path|url)$/.exec(line.slice(0, at));
      if (match) entries.set(match[1], { ...(entries.get(match[1]) || {}), [match[2]]: line.slice(at + 1) });
    }
    for (const [name, entry] of entries) {
      if ((name === 'vibe-coding-kit' && entry.path !== KIT_PATH) || (entry.path === KIT_PATH && name !== 'vibe-coding-kit')) {
        throw new Error(`Conflicting .gitmodules registration '${name}' targets ${entry.path || '(unknown path)'}`);
      }
    }
  }
  if (modules.status > 1) throw new Error(`Could not parse .gitmodules: ${modules.stderr.trim()}`);
}

function assertNoSymlinkPaths(root, paths) {
  for (const target of paths) {
    let current = target;
    while (true) {
      if (isSymlink(current)) throw new Error(`Refusing symlink install path: ${current}`);
      if (!isPathWithin(root, current)) throw new Error(`Refusing install path outside the project root: ${current}`);
      if (samePathIdentity(root, current)) break;
      if (dirname(current) === current) throw new Error(`Refusing install path outside the project root: ${current}`);
      current = dirname(current);
    }
  }
}

function isSymlink(path) {
  try { return lstatSync(path).isSymbolicLink(); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error; }
}

function assertProjectionTargetsAvailable(root) {
  const targets = ['AGENTS.md', 'CLAUDE.md', '.agents/skills', '.claude/skills'].map((path) => resolve(root, path));
  for (const target of targets) {
    if (isSymlink(target)) throw new Error(`Refusing symlink skill projection target: ${target}`);
    if (existsSync(target)) throw new Error(`Skill projection target already exists and will be preserved: ${target}. Move or merge it manually before installing.`);
  }
  assertNoSymlinkPaths(root, targets);
}

function projectRoot(options) {
  return resolve(options.projectRoot || process.cwd());
}

function parseOptionalOverrides(values = []) {
  const result = {};
  for (const value of values) {
    const match = /^([a-z0-9]+(?:-[a-z0-9]+)*)=(on|off)$/.exec(value);
    if (!match || !OPTIONAL_GROUPS.includes(match[1])) throw new Error(`Invalid --optional '${value}'; use ${OPTIONAL_GROUPS.join('|')}=on|off`);
    if (Object.hasOwn(result, match[1])) throw new Error(`Optional category ${match[1]} was selected more than once`);
    result[match[1]] = match[2] === 'on';
  }
  return result;
}

function projectConfig(root) {
  const path = resolve(root, '.vibe-coding/project.config.json');
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('project config must be an object');
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

// Host capabilities the optional pipeline depends on. Injectable so every platform branch (darwin-arm64 plugin reuse,
// missing tools, ...) is exercised on any machine; production always uses the real operating system.
export function systemHost() {
  return { platform: platform(), arch: arch(), env: process.env, runner: undefined };
}

async function inspectPluginComponents(kitRoot, env, host = systemHost()) {
  const catalog = loadOptionalCatalog(kitRoot);
  const detected = new Map();
  if (!catalog) return detected;
  for (const [id, component] of Object.entries(catalog.components)) {
    if (component.type !== 'plugin') continue;
    detected.set(id, await inspectOptionalComponent({ kitRoot, component: { id, ...component }, platform: host.platform, arch: host.arch, runner: host.runner, env }));
    if (!['installed', 'missing', 'unsupported', 'error'].includes(detected.get(id)?.status)) {
      detected.set(id, { status: 'error', message: `invalid inspection result for ${id}` });
    }
  }
  return detected;
}

function applyInstalledPluginDefaults(kitRoot, preferences, detected, savedPreferences, overrides = {}) {
  const catalog = loadOptionalCatalog(kitRoot);
  if (!catalog) return;
  for (const [group, descriptor] of Object.entries(catalog.groups)) {
    for (const id of descriptor.components) {
      const component = catalog.components[id];
      if (component.type !== 'plugin') continue;
      const status = detected.get(id);
      if (status?.status === 'error') {
        console.log(`${group}: plugin detection failed (${status.message || 'inspection failed'}); it will not be offered or reused.`);
        if (overrides[group] === true || (overrides[group] !== false && savedPreferences?.[group] === true)) {
          throw new Error(`Could not detect selected optional plugin ${id}: ${status.message || 'inspection failed'}. Plugin setup was not started.`);
        }
        preferences[group] = false;
        continue;
      }
      if (status?.status === 'unsupported') {
        preferences[group] = false;
        console.log(`${group}: unavailable (${status.message || 'unsupported platform'})`);
        continue;
      }
      const mayDefaultInstalled = savedPreferences === undefined || savedPreferences[group] === true;
      if (status?.status === 'installed' && mayDefaultInstalled && overrides[group] !== false) preferences[group] = true;
    }
  }
}

async function askOptionalCategories(kitRoot, current, detected = new Map(), savedPreferences = {}, consentGroups = new Set()) {
  const catalog = loadOptionalCatalog(kitRoot);
  if (!catalog) return Object.fromEntries(OPTIONAL_GROUPS.map((group) => [group, false]));
  const available = optionalWizardGroups(catalog, detected);
  for (const [group, descriptor] of Object.entries(catalog.groups)) {
    for (const id of descriptor.components.filter((componentId) => catalog.components[componentId].type === 'plugin')) {
        const mayDefaultInstalled = savedPreferences === undefined || savedPreferences[group] === true;
        if (detected.get(id)?.status === 'installed' && mayDefaultInstalled) current[group] = true;
    }
  }
  if (!available.length) return { ...current };
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Optional category selection needs a terminal; pass --optional <group>=on|off or run optional configure with explicit flags');
  const defaults = available.filter((group) => current[group] === true);
  const questions = available.map((group) => `${group}: ${catalog.groups[group].question}`).join('\n');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await prompt.question(`Optional categories to enable [${defaults.join(',') || 'none'}]:\n${questions}\nEnter comma-separated category IDs, or none (Enter keeps defaults): `)).trim();
    if (!answer) return { ...current, ...Object.fromEntries(available.map((group) => [group, defaults.includes(group)])) };
    const chosen = answer.toLowerCase() === 'none' ? [] : answer.split(',').map((item) => item.trim()).filter(Boolean);
    for (const group of chosen) {
      if (!available.includes(group)) throw new Error(`Optional category ${group} is unavailable or already installed and was not offered`);
    }
    for (const group of chosen) consentGroups.add(group);
    return { ...current, ...Object.fromEntries(available.map((group) => [group, chosen.includes(group)])) };
  } finally { prompt.close(); }
}

function optionalWizardGroups(catalog, detected) {
  const hidden = new Set();
  for (const [group, descriptor] of Object.entries(catalog.groups)) {
    for (const id of descriptor.components.filter((componentId) => catalog.components[componentId].type === 'plugin')) {
      if (['installed', 'unsupported', 'error'].includes(detected.get(id)?.status)) hidden.add(group);
    }
  }
  return OPTIONAL_GROUPS.filter((group) => !hidden.has(group));
}

async function preflightOptionalComponents(kitRoot, components, env, knownStatuses = new Map(), host = systemHost()) {
  const statuses = new Map(knownStatuses);
  for (const component of components) {
    if (statuses.has(component.id)) continue;
    statuses.set(component.id, await inspectOptionalComponent({ kitRoot, component, platform: host.platform, arch: host.arch, runner: host.runner, env }));
    if (!['installed', 'missing', 'unsupported', 'error'].includes(statuses.get(component.id)?.status)) {
      statuses.set(component.id, { status: 'error', message: `invalid inspection result for ${component.id}` });
    }
  }
  return statuses;
}

function assertOptionalPreflight(components, statuses) {
  for (const component of components) {
    const status = statuses.get(component.id);
    if (status?.status === 'error') throw new Error(`Could not inspect optional ${component.id}: ${status.message || 'inspection failed'}. No project files were changed.`);
    if (status?.status === 'unsupported') throw new Error(`Optional ${component.id} is unsupported (${status.message || 'unsupported platform'}); remove the selection before continuing. No project files were changed.`);
  }
}

async function installOptionalComponents(kitRoot, components, env, statuses, host = systemHost()) {
  for (const component of components) {
    const inspected = statuses?.get(component.id);
    if (inspected?.status === 'installed') {
      console.log(`Optional ${component.id}: already installed; reused.`);
      continue;
    }
    if (inspected?.status === 'unsupported') {
      throw new Error(`Optional ${component.id} is unsupported (${inspected.message || 'unsupported platform'}). Optional setup was not completed; core setup is preserved.`);
    }
    if (inspected?.status === 'error') throw new Error(`Optional ${component.id} could not be inspected: ${inspected.message || 'inspection failed'}. Optional setup was not completed; core setup is preserved.`);
    const result = await installOptionalComponent({ kitRoot, component, env, platform: host.platform, arch: host.arch, runner: host.runner });
    if (!result || result.status !== 'installed') {
      const status = result?.status || 'invalid-result';
      throw new Error(`Optional ${component.id} setup is incomplete (${status}): ${result?.message || 'no successful installation was confirmed'}. Core setup is preserved; optional setup may need repair.`);
    }
    console.log(`Optional ${component.id}: ready.`);
  }
}

function printOptionalSummary(preferences, selection) {
  console.log('Optional categories:');
  for (const group of OPTIONAL_GROUPS) {
    const enabled = preferences?.[group] ?? selection.selection[group];
    console.log(`  ${group}: ${enabled ? 'on' : 'off'}`);
  }
  if (selection.components.length) console.log(`Selected components: ${selection.components.map(({ id }) => id).join(', ')}`);
}

export async function configureOptional(root, kitRoot, overrides, { interactive = false, checkOnly = false } = {}, host = systemHost()) {
  const config = projectConfig(root);
  const currentSelection = resolveOptionalSelection({ kitRoot, projectRoot: root, projectConfig: config });
  let next = { ...currentSelection.selection, ...overrides };
  const explicitGroups = new Set(Object.keys(overrides));
  const detected = checkOnly ? new Map() : await inspectPluginComponents(kitRoot, host.env, host);
  if (!checkOnly) applyInstalledPluginDefaults(kitRoot, next, detected, config.optional, overrides);
  if (!checkOnly) {
    const catalog = loadOptionalCatalog(kitRoot);
    if (catalog) {
      for (const [group, descriptor] of Object.entries(catalog.groups)) {
        const installedPlugin = descriptor.components.some((id) => catalog.components[id].type === 'plugin' && detected.get(id)?.status === 'installed');
        if (installedPlugin && config.optional?.[group] === undefined && overrides[group] !== false && next[group]) explicitGroups.add(group);
      }
    }
  }
  if (interactive && !checkOnly && Object.keys(overrides).length === 0) {
    const catalog = loadOptionalCatalog(kitRoot);
    const offered = catalog ? optionalWizardGroups(catalog, detected) : [];
    const consentGroups = new Set();
    next = await askOptionalCategories(kitRoot, next, detected, config.optional, consentGroups);
    for (const group of offered) if (consentGroups.has(group) && next[group] === true) explicitGroups.add(group);
  }
  validateOptionalPreferences(next);
  const nextProjectConfig = planOptionalConfiguration({ kitRoot, projectRoot: root, projectConfig: config, nextSelection: next, explicitGroups: [...explicitGroups] });
  const selection = resolveOptionalSelection({ kitRoot, projectRoot: root, projectConfig: nextProjectConfig });
  if (checkOnly) {
    validateSkillPlan(root, nextProjectConfig, [], kitRoot);
    printOptionalSummary(nextProjectConfig.optional, selection);
    console.log('Optional configuration check is read-only; no setup was started.');
    return;
  }
  const statuses = await preflightOptionalComponents(kitRoot, selection.components, host.env, detected, host);
  assertOptionalPreflight(selection.components, statuses);
  validateSkillPlan(root, nextProjectConfig, [], kitRoot);
  const configPath = resolve(root, '.vibe-coding/project.config.json');
  assertNoSymlinkPaths(root, [configPath]);
  const serialized = `${JSON.stringify(nextProjectConfig, null, 2)}\n`;
  if (existsSync(configPath)) writeFileSync(configPath, serialized);
  else throw new Error(`Project is not initialized: missing ${configPath}`);
  let synced;
  try { synced = syncProjectSkills({ projectRoot: root, kitRoot }); }
  catch (error) {
    throw new Error(`Optional preferences were saved, but generated skill projections did not finish synchronizing. Some mirrors may be partial; local sources and other project files were preserved. Repair with the project's skills:sync command. ${error.message}`);
  }
  if (!synced || !Number.isInteger(synced.written)) {
    throw new Error('Optional preferences were saved, but the skill synchronization result was invalid. Generated mirrors may be partial; verify them with the project skills:check command.');
  }
  console.log(`Synchronized ${synced.written} generated skill projection file(s).`);
  await installOptionalComponents(kitRoot, selection.components, host.env, statuses, host);
  printOptionalSummary(nextProjectConfig.optional, selection);
}

// Preserve any existing Node authority. Unreadable, non-regular or symlinked
// authority files count as configured; never follow them to decide a write.
function hasNodeRuntimePin(root) {
  const entry = (name) => {
    try { return lstatSync(resolve(root, name)); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  for (const name of ['.nvmrc', '.node-version', '.volta']) if (entry(name)) return true;
  const candidates = [
    ['.tool-versions', /^\s*(?:nodejs|node)\s+\S/m],
    ['.mise.toml', /^\s*(?:node|nodejs)\s*=/m],
    ['mise.toml', /^\s*(?:node|nodejs)\s*=/m],
    ['.prototools', /^\s*(?:node|nodejs)\s*=/m],
    ['.npmrc', /^\s*node-version\s*=/m],
  ];
  for (const [name, pattern] of candidates) {
    const info = entry(name);
    if (!info) continue;
    if (!info.isFile() || info.isSymbolicLink()) return true;
    if (pattern.test(readFileSync(resolve(root, name), 'utf8'))) return true;
  }
  const packageInfo = entry('package.json');
  if (packageInfo) {
    assertNoSymlinkPaths(root, [resolve(root, 'package.json')]);
    if (!packageInfo.isFile()) throw new Error('package.json must be a regular file');
    let pkg;
    try { pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')); }
    catch (error) { throw new Error(`Cannot merge runtime scripts into invalid package.json: ${error.message}`); }
    if (pkg?.engines && Object.hasOwn(pkg.engines, 'node')) return true;
    if (pkg?.volta && Object.hasOwn(pkg.volta, 'node')) return true;
    const runtime = pkg?.devEngines?.runtime;
    if ((Array.isArray(runtime) ? runtime : [runtime]).some((item) => item && ['node', 'nodejs'].includes(item.name) && Object.hasOwn(item, 'version'))) return true;
  }
  return false;
}

function plannedInitFiles(root, options) {
  assertNoSymlinkPaths(root, [resolve(root, 'package.json')]);
  const configPath = resolve(root, '.vibe-coding/project.config.json');
  const configTemplate = JSON.parse(readFileSync(resolve(REPO_ROOT, 'templates/project.config.json'), 'utf8'));
  configTemplate.kit.url = options.url || DEFAULT_URL;
  configTemplate.identity.name = options.identityName || '';
  configTemplate.identity.email = options.identityEmail || '';
  const existingConfig = projectConfig(root);
  const existingOptional = existingConfig.optional;
  const optionalOverrides = parseOptionalOverrides(options.optional || []);
  const freshProject = !existsSync(configPath);
  if (options.optionalSelection) {
    configTemplate.optional = options.optionalSelection;
  } else if (freshProject || existingOptional !== undefined || Object.keys(optionalOverrides).length) {
    configTemplate.optional = { ...(existingOptional || {}), ...optionalOverrides };
    if (freshProject) configTemplate.optional = { ...Object.fromEntries(OPTIONAL_GROUPS.map((group) => [group, false])), ...configTemplate.optional };
  } else delete configTemplate.optional;
  if (options.secretsPlan) configTemplate.secrets = options.secretsPlan;
  else if (options.secrets === 'vault') configTemplate.secrets = { method: 'vault', status: 'not-provisioned' };
  else if (options.secrets === 'github' && options.secretsRepository && options.secretsLocalPath) configTemplate.secrets = { method: 'github', repository: options.secretsRepository, localPath: options.secretsLocalPath };
  else if (options.secrets) throw new Error('init requires a valid secrets method and GitHub repository details');
  const mirrorPolicy = options.mirrorPolicy || 'local';
  if (!['local', 'tracked'].includes(mirrorPolicy)) throw new Error('--mirror-policy must be local or tracked');
  configTemplate.skills = { ...configTemplate.skills, ...(freshProject ? {} : existingConfig.skills), mirrorPolicy: options.mirrorPolicy || existingConfig.skills?.mirrorPolicy || mirrorPolicy, skills: {} };
  const selected = new Map(Object.entries(freshProject ? {} : (existingConfig.skills?.skills || {})));
  const explicitSkills = new Set();
  const snapshots = new Map();
  const optionalSkills = [];
  {
    const commonSkills = resolve(REPO_ROOT, 'skills');
    const commonNames = awaitlessReaddir(commonSkills);
    const localRoot = resolve(root, '.vibe-coding/skills');
    const localNames = existsSync(localRoot) ? awaitlessReaddir(localRoot) : [];
    const optionalProjectConfig = { ...existingConfig };
    if (configTemplate.optional !== undefined) optionalProjectConfig.optional = configTemplate.optional;
    const optionalSelection = resolveOptionalSelection({
      kitRoot: REPO_ROOT,
      projectRoot: root,
      projectConfig: optionalProjectConfig,
      overrides: options.optionalSelection ? {} : optionalOverrides,
      fresh: freshProject,
    });
    const optionalCatalog = loadOptionalCatalog(REPO_ROOT);
    const optionalSourceRoots = optionalSelection.skills;
    const optionalNames = new Set(Object.values(optionalCatalog?.components ?? {}).flatMap((component) => component.skills));
    const optionalGroups = new Map();
    for (const [group, descriptor] of Object.entries(optionalCatalog?.groups ?? {})) {
      for (const id of descriptor.components) for (const name of optionalCatalog.components[id].skills) optionalGroups.set(name, group);
    }
    const knownNames = new Set([...commonNames, ...optionalSourceRoots.keys()]);
    for (const specification of options.skill) {
      const match = /^([a-z0-9]+(?:-[a-z0-9]+)*):?(?:=)?(adopt|extend|replace|local|exclude)?(?::(.+))?$/.exec(specification);
      if (!match) throw new Error(`Invalid --skill '${specification}'; use name=adopt, name=extend, name=replace:rationale, or name=exclude:rationale`);
      const [, name, mode = 'adopt', rationale] = match;
      if (explicitSkills.has(name)) throw new Error(`Skill ${name} was selected more than once`);
      explicitSkills.add(name);
      if (optionalNames.has(name) && !optionalSourceRoots.has(name) && mode !== 'exclude') {
        throw new Error(`Optional skill ${name} belongs to the disabled ${optionalGroups.get(name)} category; enable it with --optional ${optionalGroups.get(name)}=on before selecting this mode`);
      }
      if (!knownNames.has(name) && mode !== 'local' && !(optionalNames.has(name) && mode === 'exclude')) throw new Error(`Unknown public skill: ${name}`);
      const decision = { mode };
      if (mode === 'replace') { decision.rationale = rationale; decision.replaces = name; }
      if (mode === 'exclude') decision.rationale = rationale;
      selected.set(name, decision);
      if (mode === 'replace' && !existsSync(configPath) && optionalSourceRoots.has(name)) snapshots.set(name, optionalSourceRoots.get(name).root);
    }
    // Secret access is an installer-selected project-owned skill, not a new
    // public skill that would force a decision on existing kit consumers.
    const method = configTemplate.secrets?.method;
    const optionalName = method === 'github' ? 'secret-repository-access' : method === 'vault' ? 'vault-secret-access' : null;
    if (optionalName) {
      const otherName = method === 'github' ? 'vault-secret-access' : 'secret-repository-access';
      if (localNames.includes(otherName) || selected.has(otherName)) throw new Error(`Conflicting secret access skill ${otherName}; preserve it and resolve the project authority before installing`);
      if (explicitSkills.has(optionalName)) throw new Error(`Secret access skill ${optionalName} is selected automatically; do not pass --skill for it`);
      if (!selected.has(optionalName)) { selected.set(optionalName, { mode: 'local' }); optionalSkills.push(optionalName); }
    }
    const bundled = selectBundles(options.skillBundles, {kitRoot:REPO_ROOT, onboarding:options.onboarding, fresh:freshProject});
    for (const name of commonNames) {
      if (selected.has(name)) continue;
      if (!bundled.has(name) && !localNames.includes(name)) { selected.set(name, {mode:'exclude', rationale:'Not selected by skill bundles.'}); continue; }
      if (localNames.includes(name) && !existsSync(configPath)) { selected.set(name, {mode:'replace', rationale:'Preserve existing project-owned skill.', replaces:name}); continue; }
      selected.set(name, { mode: 'replace', rationale: 'Project-owned snapshot initialized from the kit.', replaces: name });
      if (!existsSync(configPath)) snapshots.set(name, commonSkills);
    }
    for (const name of optionalSourceRoots.keys()) {
      if (selected.has(name)) continue;
      selected.set(name, { mode: 'adopt' });
    }
    configTemplate.skills.skills = Object.fromEntries(selected);
  }
  const adapterPath = resolve(root, 'engineering/automation/vibe-coding/project-adapter.mjs');
  const bootstrapPath = resolve(root, 'engineering/automation/vibe-coding/bootstrap.mjs');
  const loadingPath = resolve(root, '.vibe-coding/loading.md');
  const configContent = `${JSON.stringify(configTemplate, null, 2)}\n`;
  const entries = [
    { path: configPath, content: configContent },
    { path: adapterPath, content: readFileSync(resolve(REPO_ROOT, 'templates/project-adapter.mjs'), 'utf8') },
    { path: bootstrapPath, content: readFileSync(resolve(REPO_ROOT, 'templates/bootstrap.mjs'), 'utf8') },
    { path: loadingPath, content: readFileSync(resolve(REPO_ROOT, 'templates/loading.md'), 'utf8') },
    { path: resolve(root, 'docs/repository-layout.md'), content: readFileSync(resolve(REPO_ROOT, 'templates/repository-layout.md'), 'utf8') },
    { path: resolve(root, 'engineering/automation/root-layout/check-root-layout.mjs'), content: readFileSync(resolve(REPO_ROOT, 'templates/check-root-layout.mjs'), 'utf8') },
  ];
  if (freshProject && !hasNodeRuntimePin(root)) {
    entries.push({ path: resolve(root, '.nvmrc'), content: '26\n' });
  }
  const addSnapshot = (source, target, skillPath) => {
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      if (entry.name === '.DS_Store' || entry.name === 'node_modules' || entry.name === '.git') continue;
      const sourcePath = resolve(source, entry.name);
      const targetPath = resolve(target, entry.name);
      const snapshotPath = `${skillPath}/${entry.name}`;
      if (entry.isSymbolicLink()) throw new Error(`Refusing symlink in skill source: ${sourcePath}`);
      if (entry.isDirectory()) addSnapshot(sourcePath, targetPath, snapshotPath);
      else if (entry.isFile()) entries.push({ path: targetPath, content: readFileSync(sourcePath), mode: lstatSync(sourcePath).mode & 0o777, skillSnapshot: snapshotPath });
    }
  };
  for (const [name, sourceRoot] of snapshots) addSnapshot(resolve(sourceRoot, name), resolve(root, '.vibe-coding/skills', name), name);
  for (const name of optionalSkills) addSnapshot(resolve(REPO_ROOT, 'templates/optional-skills', name), resolve(root, '.vibe-coding/skills', name), name);
  const gitignorePath = resolve(root, '.gitignore');
  const currentGitignore = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf8') : '';
  const withMirrorIgnore = mergeManagedIgnoreBlock(currentGitignore, {
    begin: MIRROR_IGNORE_BEGIN,
    end: MIRROR_IGNORE_END,
    block: MIRROR_IGNORE_BLOCK,
    include: mirrorPolicy !== 'tracked',
    label: 'mirror',
  });
  const mergedGitignore = mergeManagedIgnoreBlock(withMirrorIgnore, {
    begin: SECRETS_IGNORE_BEGIN,
    end: SECRETS_IGNORE_END,
    block: SECRETS_IGNORE_BLOCK,
    include: configTemplate.secrets?.method === 'github' && configTemplate.secrets?.localPath === DEFAULT_SECRET_LOCAL_PATH,
    label: 'secret repository',
  });
  if (existsSync(gitignorePath) || mergedGitignore) {
    entries.push({ path: gitignorePath, content: mergedGitignore, mergeExisting: true });
  }
  for (const [name, decision] of selected) {
    if (decision.mode !== 'extend') continue;
    entries.push({
      path: resolve(root, `.vibe-coding/skills/${name}/EXTENSION.md`),
      content: `---\nname: ${name}\n---\n\nAdd project-specific guidance here.\n`,
    });
  }
  const conflicts = [];
  const packagePath = resolve(root, 'package.json');
  if (existsSync(packagePath)) {
    let packageJson;
    try { packageJson = JSON.parse(readFileSync(packagePath, 'utf8')); }
    catch (error) { throw new Error(`Cannot merge runtime scripts into invalid package.json: ${error.message}`); }
    const requestedScripts = {
      'skills:sync': 'node engineering/automation/vibe-coding/bootstrap.mjs skills sync',
      'skills:check': 'node engineering/automation/vibe-coding/bootstrap.mjs skills check',
      'layout:check': 'node engineering/automation/root-layout/check-root-layout.mjs',
      'worktree:begin': 'node engineering/automation/vibe-coding/bootstrap.mjs worktree begin',
      'worktree:end': 'node engineering/automation/vibe-coding/bootstrap.mjs worktree finish',
      'worktree:status': 'node engineering/automation/vibe-coding/bootstrap.mjs worktree status',
      'worktree:cleanup': 'node engineering/automation/vibe-coding/bootstrap.mjs worktree cleanup',
      'worktree:sync-primary': 'node engineering/automation/vibe-coding/bootstrap.mjs worktree sync-primary',
    };
    packageJson.scripts = packageJson.scripts && typeof packageJson.scripts === 'object' && !Array.isArray(packageJson.scripts)
      ? packageJson.scripts : {};
    const collisions = Object.entries(requestedScripts).filter(([name, command]) => packageJson.scripts[name] && packageJson.scripts[name] !== command);
    if (collisions.length) {
      for (const [name] of collisions) conflicts.push(`package.json scripts.${name}`);
    } else {
      Object.assign(packageJson.scripts, requestedScripts);
      entries.push({ path: packagePath, content: `${JSON.stringify(packageJson, null, 2)}\n`, mergeExisting: true });
    }
  }
  const writes = [];
  for (const entry of entries) {
    if (!existsSync(entry.path)) { writes.push(entry); continue; }
    const current = readFileSync(entry.path, Buffer.isBuffer(entry.content) ? undefined : 'utf8');
    const same = Buffer.isBuffer(entry.content) ? current.equals(entry.content) : current === entry.content;
    if (entry.mergeExisting) {
      if (!same) writes.push(entry);
      continue;
    }
    if (!same) conflicts.push(entry.path);
  }
  if (!configTemplate.identity.name.trim() || !configTemplate.identity.email.trim()) {
    conflicts.push('identity.name and identity.email (pass --identity-name and --identity-email)');
  }
  return { entries, writes, conflicts, config: configTemplate };
}

function mergeManagedIgnoreBlock(current, { begin, end, block, include, label }) {
  const beginAt = current.indexOf(begin);
  const endAt = current.indexOf(end);
  if ((beginAt < 0) !== (endAt < 0) || (beginAt >= 0 && current.indexOf(begin, beginAt + 1) >= 0)
      || (endAt >= 0 && current.indexOf(end, endAt + 1) >= 0)) {
    throw new Error(`Cannot merge malformed or duplicated vibe-coding-kit ${label} block in .gitignore`);
  }
  let base = current;
  if (beginAt >= 0) {
    const lineStart = beginAt === 0 || current[beginAt - 1] === '\n';
    const endLine = endAt + end.length;
    const lineEnd = endLine === current.length || current[endLine] === '\n' || current.slice(endLine, endLine + 2) === '\r\n';
    if (!lineStart || !lineEnd || endAt < beginAt) throw new Error(`Cannot merge malformed vibe-coding-kit ${label} block in .gitignore`);
    let after = endLine;
    if (current.slice(after, after + 2) === '\r\n') after += 2;
    else if (current[after] === '\n') after += 1;
    base = `${current.slice(0, beginAt)}${current.slice(after)}`;
  }
  if (!include) return base;
  if (beginAt >= 0) return `${base.slice(0, beginAt)}${block}${base.slice(beginAt)}`;
  if (!base) return block;
  return `${base}${base.endsWith('\n') ? '\n' : '\n\n'}${block}`;
}

function awaitlessReaddir(path) {
  return requireReaddirSync(path).filter((name) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name));
}

function requireReaddirSync(path) {
  return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function init(root, options) {
  validateOnboarding(options);
  const firstInit = !existsSync(resolve(root, '.vibe-coding/project.config.json'));
  if (!firstInit && options.skillBundles !== undefined) console.log('Existing skill selections and snapshots are preserved; --skill-bundles does not change an initialized project.');
  selectBundles(options.skillBundles, {kitRoot:REPO_ROOT, onboarding:options.onboarding, fresh:firstInit});
  if (options.onboarding && options.onboarding !== 'skip' && !supportsOnboarding(resolve(root, KIT_PATH))) throw new Error('The pinned Kit revision does not support delivery onboarding; update the Kit pin before opting in.');
  if (options.managedDockOptIn !== undefined || options.installMediated !== undefined) {
    throw new Error('The managed Dock setup options are retired and no longer supported.');
  }
  if (options.secrets === 'github') verifySecretRepository(root, { repository: options.secretsRepository, localPath: options.secretsLocalPath });
  const registration = getKitRegistration({ projectRoot: root });
  if (registration.name !== 'vibe-coding-kit') throw new Error(`Expected .gitmodules submodule name vibe-coding-kit, found ${registration.name}`);
  const expectedUrl = options.url || DEFAULT_URL;
  if (registration.url !== expectedUrl) {
    throw new Error(`Registered kit URL ${registration.url} differs from requested URL ${expectedUrl}; pass --url to select the registered source explicitly`);
  }
  const plan = plannedInitFiles(root, options);
  const selected = resolveOptionalSelection({ kitRoot: REPO_ROOT, projectRoot: root, projectConfig: plan.config, overrides: options.optional?.length ? parseOptionalOverrides(options.optional) : {}, fresh: !existsSync(resolve(root, '.vibe-coding/project.config.json')) });
  const optionalStatuses = options.check ? new Map() : await preflightOptionalComponents(REPO_ROOT, selected.components, process.env);
  if (!options.check) assertOptionalPreflight(selected.components, optionalStatuses);
  if (!existsSync(resolve(root, '.vibe-coding/project.config.json'))) assertProjectionTargetsAvailable(root);
  assertNoSymlinkPaths(root, plan.entries.map(({ path }) => path));
  validateSkillPlan(root, plan.config, plan.entries);
  for (const entry of plan.writes) console.log(`create ${entry.path}`);
  for (const entry of plan.entries.filter(({ path }) => existsSync(path))) {
    if (plan.conflicts.includes(entry.path)) continue;
    console.log(`${entry.mergeExisting && plan.writes.includes(entry) ? 'merge' : 'keep '} ${entry.path}`);
  }
  if (plan.conflicts.length) {
    for (const conflict of plan.conflicts) console.error(`conflict ${conflict}`);
    throw new Error('Initialization needs an explicit conflict or missing-identity resolution');
  }
  if (options.check) {
    if (options.onboarding && options.onboarding !== 'skip') {
      if (firstInit) console.log(`Would request delivery setup profile ${options.onboarding} with testing off after core initialization; delivery changes are not yet planned.`);
      else await onboarding(root, options.onboarding, { check: true });
    }
    if (plan.writes.length) process.exitCode = 1;
    return;
  }
  for (const entry of plan.writes) {
    mkdirSync(dirname(entry.path), { recursive: true });
    writeFileSync(entry.path, entry.content, entry.mergeExisting ? undefined : { flag: 'wx', mode: entry.mode });
  }
  prepareKit({ projectRoot: root });
  mkdirSync(resolve(root, '.vibe-coding/skills'), { recursive: true });
  syncProjectSkills({ projectRoot: root, kitRoot: resolve(root, '.vibe-coding/kit') });
  await installOptionalComponents(resolve(root, '.vibe-coding/kit'), selected.components, process.env, optionalStatuses);
  printOptionalSummary(plan.config.optional, selected);
  console.log('Initialization complete. No package.json or business dependencies were created.');
  if (options.onboarding !== undefined) await onboarding(root, options.onboarding);
  else if (firstInit && process.stdin.isTTY && process.stdout.isTTY) await onboarding(root, undefined, { interactive: true });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const root = projectRoot(options);

  switch (options.command) {
    case 'delivery': {
      const action = options.positional[0];
      if (!action) throw new Error('Usage: cli.mjs delivery <init|upgrade|doctor|disable|component> [action] [options]');
      if (['init', 'upgrade', 'doctor', 'disable', 'setup', 'configure'].includes(action) && options.positional.length !== 1) throw new Error(`Unexpected delivery arguments: ${options.positional.slice(1).join(' ')}`);
      if (action === 'setup' || action === 'configure') {
        const allowed = new Set(['command', 'positional', 'skill', 'optional', 'projectRoot', 'profile', 'testing', 'modules', 'machines', 'provider', 'source', 'pool', 'slots', 'github', 'autoStop', 'builds', 'buildPool', 'trigger', 'testMode', 'topology', 'ops', 'platform', 'moduleInputs', 'acceptance', 'cloudAgent', 'executor', 'projectId', 'confirm', 'check', ...(action === 'configure' ? ['addModules', 'removeModules'] : [])]);
        if (Object.keys(options).some(key => !allowed.has(key)) || options.skill.length || options.optional.length) throw new Error(`Usage: cli.mjs delivery ${action} [setup options] ${action === 'configure' ? '[--add-modules <list>] [--remove-modules <list>] (--check | --confirm yes)' : '[--check]'}`);
      }
      const { run } = await import('./src/delivery/index.mjs');
      const setupKeys = ['profile', 'testing', 'modules', 'machines', 'provider', 'source', 'pool', 'slots', 'github', 'autoStop', 'builds', 'buildPool', 'trigger', 'testMode', 'topology', 'ops', 'platform', 'moduleInputs', 'acceptance', 'cloudAgent', 'executor', 'projectId', 'confirm', 'check'];
      if (action === 'configure' && !options.check && options.confirm !== 'yes') throw new Error('delivery configure requires --check or --confirm yes');
      const forwarded = ['setup', 'configure'].includes(action) ? Object.fromEntries([...setupKeys, ...(action === 'configure' ? ['addModules', 'removeModules'] : [])].filter(key => options[key] !== undefined).map(key => [key, options[key]])) : options;
      const result = await run(root, action, forwarded);
      if (action === 'setup') printSetupResult(result, { check: options.check });
      else console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
      return;
    }
    case 'reuse-catalog': {
      const allowed = new Set(['command', 'positional', 'skill', 'optional', 'projectRoot']);
      if (Object.keys(options).some((key) => !allowed.has(key)) || options.skill.length || options.optional.length || options.positional.length !== 1 || !['check', 'regen'].includes(options.positional[0])) throw new Error('Usage: cli.mjs reuse-catalog <check|regen> --project-root <path>');
      const result = await runReuseCatalog({ projectRoot: root, action: options.positional[0] });
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
      return;
    }
    case 'install': await install(root, options); return;
    case 'backend-check': {
      const result = spawnSync(process.execPath, [resolve(REPO_ROOT, 'src/backend/dispatch.mjs'),
        '--project-root', root, '--config', options.config || '.vibe-coding/backend-architecture.json'], {
        cwd: root,
        stdio: 'inherit',
      });
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
      return;
    }
    case 'hygiene': {
      const usage = 'Usage: cli.mjs hygiene <check|write-baseline> --project-root <path> [--config <path>] [--base-ref <ref>] [--owner <x> --expiry <YYYY-MM-DD> --issue <x> --removal-plan <x>]';
      const action = options.positional[0];
      if (options.positional.length !== 1 || !['check', 'write-baseline'].includes(action)) throw new Error(usage);
      const configPath = options.config;
      if (action === 'check') {
        const result = checkHygiene({ projectRoot: root, configPath, baseRef: options.baseRef });
        console.log(JSON.stringify(result, null, 2));
        if (!result.ok) process.exitCode = 1;
        return;
      }
      const metadata = { owner: options.owner, expiry: options.expiry, issue: options.issue, removal_plan: options.removalPlan };
      console.log(JSON.stringify(writeBaseline({ projectRoot: root, configPath, metadata }), null, 2));
      return;
    }
    case 'init': await init(root, options); return;
    case 'optional': {
      const action = options.positional[0];
      if (action !== 'configure') throw new Error('Usage: cli.mjs optional configure --project-root <path> [--optional <group>=on|off]');
      const allowed = new Set(['command', 'positional', 'skill', 'optional', 'projectRoot', 'check']);
      const unsupported = Object.keys(options).filter((key) => !allowed.has(key));
      if (unsupported.length) throw new Error(`Unsupported optional option(s): ${unsupported.map((key) => `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`).join(', ')}`);
      if (options.positional.length !== 1) throw new Error('Usage: cli.mjs optional configure --project-root <path> [--optional <group>=on|off]');
      const kitState = checkKit({ projectRoot: root });
      if (!kitState.applicable) throw new Error('Optional configuration requires a registered .vibe-coding/kit submodule');
      const overrides = parseOptionalOverrides(options.optional);
      await configureOptional(root, resolve(root, KIT_PATH), overrides, { interactive: Object.keys(overrides).length === 0, checkOnly: options.check });
      return;
    }
    case 'check': {
      const result = checkKit({ projectRoot: root });
      console.log(result.applicable ? `Kit ${result.commit} is ready.` : 'No vibe-coding-kit submodule is registered.');
      return;
    }
    case 'prepare': {
      const result = prepareKit({ projectRoot: root, allowNetwork: !options.offline });
      console.log(result.applicable ? `Prepared kit ${result.commit}.` : 'No vibe-coding-kit submodule is registered.');
      return;
    }
    case 'inspect': {
      console.log(JSON.stringify(inspectKit({ projectRoot: root }), null, 2));
      return;
    }
    case 'secrets': {
      const allowed = new Set(['command', 'positional', 'skill', 'optional', 'projectRoot']);
      if (Object.keys(options).some((key) => !allowed.has(key)) || options.skill.length || options.optional.length || options.positional.length > 1) {
        throw new Error('Usage: cli.mjs secrets [check|prepare] --project-root <path>');
      }
      const action = options.positional[0] || 'check';
      if (!['check', 'prepare'].includes(action)) throw new Error('Usage: cli.mjs secrets [check|prepare] --project-root <path>');
      const result = action === 'prepare' ? prepareSecretRepository(root) : checkSecretRepository(root);
      if (!result.configured) {
        console.log('No secrets authority is configured.');
      } else if (result.method === 'vault') {
        console.log(`Secrets authority is vault (${result.status}).`);
      } else if (action === 'prepare') {
        console.log(`${result.cloned ? 'Cloned' : 'Verified'} private secret repository ${result.repository} at ${result.target}.`);
      } else {
        console.log(`Secret repository ${result.repository} at ${result.target} is ready.`);
      }
      return;
    }
    case 'skills': {
      const action = options.positional[0] || 'check';
      if (!['check', 'sync'].includes(action)) throw new Error('Usage: cli.mjs skills <check|sync> --project-root <path>');
      const kitState = checkKit({ projectRoot: root });
      if (!kitState.applicable) throw new Error('No vibe-coding-kit submodule is registered');
      const result = syncProjectSkills({
        projectRoot: root,
        kitRoot: resolve(root, '.vibe-coding/kit'),
        checkOnly: action === 'check',
      });
      if (action === 'check' && !result.ok) {
        for (const problem of result.problems) console.error(problem);
        process.exitCode = 1;
      } else {
        console.log(action === 'check' ? 'Skill projections are current.' : `Synchronized ${result.written} skill projection file(s).`);
        if (action === 'sync' && result.loading) console.log(LOADING_SYNC_MESSAGES[result.loading]);
        const roles = result.roles;
        if (action === 'sync' && roles) {
          if (roles.written || roles.removed) console.log(`Updated ${roles.written} and removed ${roles.removed} Claude role definition(s) in .claude/agents.`);
          for (const problem of roles.problems) console.error(`Role definitions: ${problem}`);
          if (!roles.ok) process.exitCode = 1;
        }
      }
      return;
    }
    case 'worktree':
    case 'worktrees': {
      const prepared = prepareKit({ projectRoot: root, allowNetwork: !options.offline });
      if (!prepared.applicable) throw new Error('Worktree commands require a registered .vibe-coding/kit submodule');
      checkKit({ projectRoot: root });
      const forwarded = options.forwarded;
      const command = forwarded[0] || 'status';
      const result = spawnSync(process.execPath, [resolve(REPO_ROOT, 'src/worktrees/cli.mjs'), command, ...forwarded.slice(1)], {
        cwd: root,
        stdio: 'inherit',
      });
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
      return;
    }
    case 'help':
      console.log(`Usage: vibe-coding-kit install --project-root <path> --identity-name <name> --identity-email <email> [--url <git-url>] [--ref <tag-or-commit>] [--skill <selection>] [--skill-bundles core,frontend,backend,mobile,testing,cloud,scale|all] [--optional <group>=on|off] [--mirror-policy local|tracked] [--secrets github|vault] [--onboarding rapid|standard|scale|single|dual|custom|skip] [--check]\n       node cli.mjs <init|check|prepare|inspect|secrets|skills|optional configure|worktree|backend-check|hygiene|reuse-catalog|delivery> --project-root <path> [options]\nOptional delivery setup: node cli.mjs delivery setup [--profile rapid|standard|scale|single|dual|custom] [--testing off|local|remote|hybrid] [--provider aliyun|custom] [--ops all|none|<list>] [--platform all|none|<list>] [--module-inputs <path>] [--acceptance feedback|integration|release] [--pool exclusive] [--executor local|coordinator|github|cloud-agent] [--check].\nConfigure: delivery configure [setup options] [--add-modules <list>] [--remove-modules <list>] (--check | --confirm yes).\nPool evidence: delivery pool refresh --host <id> [--check].\nCloud Agent: delivery cloud-agent bootstrap|parity|plan|run|status [--operation <name>] [--revision <SHA>] [--module <id>] [--recipe <id>] [--runner <id>] [--request-id <id>] [--execute yes].\nTest: delivery test [--executor local|coordinator|github] [--execute yes]. Rollback: delivery rollback [--check] [--confirm yes].\nEstate: node cli.mjs delivery estate plan|check|render|verify [--config <path>] [--input <path>].\nPlatform: node cli.mjs delivery platform validate|plan|demo [--stage dev]; node cli.mjs delivery platform check --stage dev --input <path> [--revision <SHA>]. publishing、supply-chain、contracts、migrations、debt 的 check 必须提供 revision。\nOptional groups: ${OPTIONAL_GROUPS.join(', ')}. Backend: --config <project-relative JSON path>`);
      return;
    default: throw new Error(`Unknown command: ${options.command}`);
  }
}

if (isMainModule(import.meta.url)) {
  try { await main(); }
  catch (error) { console.error(`[vibe-coding-kit] ${error.message}`); process.exitCode = 1; }
}
