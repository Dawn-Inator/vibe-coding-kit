import { outcome } from '../outcome.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
  rmdirSync,
  existsSync,
} from 'node:fs';
import path from 'node:path';

const idPattern = /^[a-z][a-z0-9-]{0,62}$/;
const revisionPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const runtime = '.kit-delivery';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
function id(value, label) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw new Error(`Invalid ${label}`);
  return value;
}
function revision(value) {
  if (typeof value !== 'string' || !revisionPattern.test(value)) throw new Error('Invalid revision');
  return value;
}
function safe(root, relative, createParents = false) {
  if (
    typeof relative !== 'string' ||
    !relative ||
    path.isAbsolute(relative) ||
    relative.split(/[\\/]/).some((p) => p === '..' || p === '.' || !p)
  )
    throw new Error('Invalid relative path');
  const parts = relative.split(/[\\/]/);
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) throw new Error(`Symlink path rejected: ${relative}`);
      if (i < parts.length - 1 && !stat.isDirectory()) throw new Error(`Not a directory: ${relative}`);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      if (createParents && i < parts.length - 1) mkdirSync(current);
    }
  }
  return current;
}
function readJson(root, file) {
  return JSON.parse(readFileSync(safe(root, file), 'utf8'));
}
function put(root, file, value) {
  writeFileSync(safe(root, file, true), `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
}
function config(root) {
  const data = readJson(root, '.vibe-coding/delivery/build/recipes.json');
  if (data.version !== 1 || !Array.isArray(data.recipes) || !data.recipes.length)
    throw new Error('Invalid recipes config');
  id(data.project, 'project');
  if (data.allocator !== undefined) {
    if (
      !data.allocator ||
      !Array.isArray(data.allocator.command) ||
      !data.allocator.command.length ||
      data.allocator.command.some((v) => typeof v !== 'string' || !v || v.includes('\0')) ||
      !Array.isArray(data.allocator.env) ||
      data.allocator.env.some((v) => typeof v !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(v))
    )
      throw new Error('Invalid allocator');
  }
  const seen = new Set();
  for (const recipe of data.recipes) {
    id(recipe.id, 'recipe id');
    id(recipe.app, 'app');
    id(recipe.channel, 'channel');
    id(recipe.environment, 'environment');
    if (seen.has(recipe.id)) throw new Error('Duplicate recipe');
    seen.add(recipe.id);
    if (
      !['android', 'ios', 'docker', 'web'].includes(recipe.platform) ||
      !['apk', 'aab', 'archive', 'ipa', 'image', 'bundle'].includes(recipe.format) ||
      !['synthetic', 'command'].includes(recipe.mode)
    )
      throw new Error('Invalid recipe');
    if (
      !{ android: ['apk', 'aab'], ios: ['archive', 'ipa'], docker: ['image'], web: ['bundle'] }[
        recipe.platform
      ].includes(recipe.format)
    )
      throw new Error('Invalid platform format');
    for (const action of ['build', 'sign', 'upload', 'testflight']) {
      const cmd = recipe.commands?.[action];
      if (
        cmd !== undefined &&
        (!Array.isArray(cmd) || !cmd.length || cmd.some((x) => typeof x !== 'string' || !x || x.includes('\0')))
      )
        throw new Error(`Invalid ${action} command`);
    }
    if (recipe.platform === 'web' && recipe.mode !== 'synthetic')
      throw new Error('Web recipes currently support synthetic builds only');
    if (recipe.mode === 'command' && (!recipe.commands?.build || !recipe.output))
      throw new Error('Command recipes require build command and output');
    if (
      recipe.signFormat !== undefined &&
      !(recipe.platform === 'ios' && recipe.format === 'archive' && recipe.signFormat === 'ipa')
    )
      throw new Error('Invalid sign format');
    if (recipe.output) safe(root, recipe.output);
    if (recipe.signedOutput) safe(root, recipe.signedOutput);
    if (
      recipe.identityRef !== undefined &&
      (typeof recipe.identityRef !== 'string' || !/^[a-zA-Z0-9:/._-]{1,128}$/.test(recipe.identityRef))
    )
      throw new Error('Invalid identity reference');
    if (recipe.env !== undefined) {
      if (!recipe.env || Array.isArray(recipe.env) || typeof recipe.env !== 'object')
        throw new Error('Invalid action env allowlists');
      for (const [action, names] of Object.entries(recipe.env)) {
        if (
          !['build', 'sign', 'upload', 'testflight'].includes(action) ||
          !Array.isArray(names) ||
          names.some((v) => typeof v !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(v))
        )
          throw new Error('Invalid action env allowlist');
      }
      const privileged = new Set(['sign', 'upload', 'testflight'].flatMap((action) => recipe.env[action] || []));
      if (
        (recipe.env.build || []).some(
          (name) => privileged.has(name) || /(?:SECRET|TOKEN|PASS|PRIVATE|CREDENTIAL|KEYSTORE|API_KEY)/.test(name),
        )
      )
        throw new Error('Build env cannot include privileged variables');
    }
  }
  return data;
}
function findRecipe(data, value) {
  const r = data.recipes.find((r) => r.id === id(value, 'recipe'));
  if (!r) throw new Error('Unknown recipe');
  return r;
}
function unique(prefix) {
  return `${prefix}-${randomUUID()}`;
}
function allocation(root, recipe) {
  // A lock per app/channel serializes all environments. An abandoned lock requires operator investigation.
  const key = `${recipe.app}--${recipe.channel}`;
  const lock = safe(root, `${runtime}/versions/${key}.lock`, true);
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Version lock busy: ${key}`);
    throw error;
  }
  try {
    const rel = `${runtime}/versions/${key}.json`;
    const file = safe(root, rel, true);
    const previous = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version: 1, last: 0 };
    if (
      previous.version !== 1 ||
      !Number.isSafeInteger(previous.last) ||
      previous.last < 0 ||
      previous.last >= Number.MAX_SAFE_INTEGER
    )
      throw new Error('Invalid version state');
    const next = previous.last + 1;
    const temp = safe(root, `${runtime}/versions/${key}-${randomUUID()}.tmp`, true);
    writeFileSync(temp, `${JSON.stringify({ version: 1, last: next })}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
    return next;
  } finally {
    rmdirSync(lock);
  }
}
function reserve(root, data, recipe, rev) {
  let number;
  const source = data.allocator && recipe.mode === 'command' ? 'external' : 'local';
  if (source === 'local') number = allocation(root, recipe);
  else {
    const requestId = unique('reservation');
    put(root, `${runtime}/version-requests/${requestId}.json`, {
      version: 1,
      id: requestId,
      project: data.project,
      app: recipe.app,
      channel: recipe.channel,
      revision: rev,
      createdAt: new Date().toISOString(),
    });
    const env = {};
    for (const name of ['PATH', 'HOME', 'TMPDIR', 'SystemRoot', ...data.allocator.env])
      if (process.env[name] !== undefined) env[name] = process.env[name];
    Object.assign(env, {
      KIT_PROJECT: data.project,
      KIT_APP: recipe.app,
      KIT_CHANNEL: recipe.channel,
      KIT_BUILD_REVISION: rev,
      KIT_RESERVATION_ID: requestId,
    });
    const result = spawnSync(data.allocator.command[0], data.allocator.command.slice(1), {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30000,
      maxBuffer: 4096,
    });
    if (result.error || result.status !== 0 || !/^[1-9][0-9]*\n?$/.test(result.stdout || ''))
      throw new Error('Version authority failed or returned an invalid reservation');
    number = Number(result.stdout.trim());
    if (!Number.isSafeInteger(number)) throw new Error('Version authority returned an invalid reservation');
  }
  put(root, `${runtime}/version-claims/${recipe.app}--${recipe.channel}--${number}.json`, {
    version: 1,
    project: data.project,
    app: recipe.app,
    channel: recipe.channel,
    revision: rev,
    number,
    source,
    reservedAt: new Date().toISOString(),
  });
  return number;
}
function execute(root, recipe, action, vars) {
  const command = recipe.commands?.[action];
  if (!command) throw new Error(`No ${action} command configured`);
  const env = {};
  for (const name of ['PATH', 'HOME', 'TMPDIR', 'SystemRoot', ...(recipe.env?.[action] || [])])
    if (process.env[name] !== undefined) env[name] = process.env[name];
  Object.assign(env, vars);
  const result = spawnSync(command[0], command.slice(1), { cwd: root, env, stdio: 'ignore', timeout: 3600000 });
  if (result.error || result.status !== 0)
    throw new Error(`${action} command failed${result.signal ? ` (${result.signal})` : ''}`);
}
function loadArtifact(root, artifactId) {
  id(artifactId, 'artifact id');
  const manifest = readJson(root, `${runtime}/artifacts/${artifactId}.json`);
  if (manifest.id !== artifactId || typeof manifest.file !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.sha256))
    throw new Error('Invalid artifact manifest');
  const bytes = readFileSync(safe(root, manifest.file));
  if (hash(bytes) !== manifest.sha256) throw new Error('Artifact digest mismatch');
  return manifest;
}
function manifest(root, data, recipe, rev, version, bytes, extra = {}) {
  const artifactId = unique('artifact');
  const file = `${runtime}/files/${artifactId}.${recipe.format === 'image' ? 'tar' : recipe.format === 'archive' || recipe.format === 'bundle' ? 'zip' : recipe.format}`;
  writeFileSync(safe(root, file, true), bytes, { flag: 'wx', mode: 0o600 });
  const result = {
    version: 1,
    id: artifactId,
    project: data.project,
    revision: rev,
    recipe: recipe.id,
    app: recipe.app,
    channel: recipe.channel,
    environment: recipe.environment,
    platform: recipe.platform,
    format: recipe.format,
    buildVersion: version,
    recipeDigest: hash(JSON.stringify(recipe)),
    synthetic: recipe.mode === 'synthetic',
    file,
    sha256: hash(bytes),
    createdAt: new Date().toISOString(),
    ...extra,
  };
  put(root, `${runtime}/artifacts/${artifactId}.json`, result);
  return result;
}
function consent(options) {
  if (options.execute !== 'yes' || options.approve !== 'yes')
    throw new Error('This action requires --execute yes --approve yes');
}
function verifyCheckout(root, rev) {
  const git = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024 });
  const head = git(['rev-parse', 'HEAD']);
  const status = git(['status', '--porcelain', '--untracked-files=all', '--', '.', `:(exclude)${runtime}`]);
  if (head.status !== 0 || head.stdout.trim() !== rev || status.status !== 0 || status.stdout.trim())
    throw new Error('Command build requires clean checkout at exact HEAD');
}
export async function run(projectRoot, action, options = {}) {
  try {
    const root = realpathSync(projectRoot);
    const data = config(root);
    if (action === 'plan') {
      const recipes = options.recipe ? [findRecipe(data, options.recipe)] : data.recipes;
      return {
        ok: true,
        project: data.project,
        recipes: recipes.map(({ id, app, channel, environment, platform, format, mode }) => ({
          id,
          app,
          channel,
          environment,
          platform,
          format,
          mode,
        })),
        effects: 'none',
        gates:
          'command build requires --execute yes; sign, upload and testflight require --execute yes --approve yes',
      };
    }
    if (action === 'build') {
      const recipe = findRecipe(data, options.recipe);
      const rev = revision(options.revision);
      if (recipe.mode === 'synthetic' && recipe.environment === 'prod')
        throw new Error('Synthetic builds cannot target prod');
      if (options.check) return { ok: true, action, recipe: recipe.id, revision: rev, effects: 'none', buildMode: recipe.mode, stages: outcome({ execution: 'not-run' }) };
      if (recipe.mode === 'command') {
        if (options.execute !== 'yes') throw new Error('Command build requires --execute yes');
        verifyCheckout(root, rev);
      }
      const version = reserve(root, data, recipe, rev);
      let bytes;
      if (recipe.mode === 'synthetic')
        bytes = Buffer.from(
          `Synthetic artifact\nproject=${data.project}\nrecipe=${recipe.id}\nrevision=${rev}\nversion=${version}\n`,
        );
      else {
        // Avoid accepting an old output as a fresh build; no automatic deletion.
        if (existsSync(safe(root, recipe.output))) throw new Error('Output exists; choose a fresh output path');
        execute(root, recipe, 'build', {
          KIT_BUILD_VERSION: String(version),
          KIT_BUILD_REVISION: rev,
          KIT_OUTPUT_FILE: safe(root, recipe.output, true),
        });
        bytes = readFileSync(safe(root, recipe.output));
      }
      if (!bytes.length) throw new Error('Empty artifact');
      const artifact = manifest(root, data, recipe, rev, version, bytes);
      return { ok: true, artifact, buildMode: recipe.mode, artifactId: artifact.id, artifactSha256: artifact.sha256, stages: outcome({ execution: recipe.mode === 'synthetic' ? 'simulated' : 'passed' }) };
    }
    if (['sign', 'upload', 'testflight'].includes(action)) {
      const artifact = loadArtifact(root, options.artifact);
      const recipe = findRecipe(data, artifact.recipe);
      if (artifact.project !== data.project || artifact.recipeDigest !== hash(JSON.stringify(recipe)))
        throw new Error('Artifact recipe or project mismatch');
      if (action !== 'sign' && artifact.platform === 'ios' && artifact.format !== 'ipa')
        throw new Error('iOS upload requires an IPA');
      if (
        action === 'sign' &&
        artifact.platform === 'ios' &&
        artifact.format === 'archive' &&
        recipe.signFormat !== 'ipa'
      )
        throw new Error('iOS archive export must produce an IPA');
      if (action === 'testflight' && (artifact.platform !== 'ios' || artifact.format !== 'ipa'))
        throw new Error('TestFlight requires an iOS IPA');
      if (options.check)
        return { ok: true, action, artifact: artifact.id, effects: 'none', synthetic: artifact.synthetic };
      if (artifact.synthetic) throw new Error('Synthetic artifacts cannot be signed or uploaded');
      consent(options);
      if (action === 'sign' && artifact.signedFrom) throw new Error('Artifact is already signed');
      if (action === 'sign' && (!recipe.signedOutput || existsSync(safe(root, recipe.signedOutput))))
        throw new Error('Fresh signedOutput required');
      if (action !== 'sign' && !artifact.signedFrom && artifact.platform !== 'docker')
        throw new Error('Upload requires a signed artifact');
      if (action !== 'sign' && artifact.platform !== 'docker' && artifact.signedFrom) {
        const parent = loadArtifact(root, artifact.signedFrom);
        if (
          parent.signedFrom ||
          parent.recipeDigest !== artifact.recipeDigest ||
          parent.project !== artifact.project ||
          parent.revision !== artifact.revision ||
          parent.buildVersion !== artifact.buildVersion
        )
          throw new Error('Invalid signing lineage');
      }
      if (!recipe.commands?.[action]) throw new Error(`No ${action} command configured`);
      // Claim before side effects; a crash or failure requires manual reconciliation.
      put(root, `${runtime}/claims/${action}-${artifact.id}.json`, {
        version: 1,
        action,
        artifact: artifact.id,
        sha256: artifact.sha256,
        claimedAt: new Date().toISOString(),
      });
      if (action === 'sign') {
        execute(root, recipe, action, {
          KIT_ARTIFACT_FILE: safe(root, artifact.file),
          KIT_SIGNED_OUTPUT: safe(root, recipe.signedOutput, true),
          KIT_BUILD_VERSION: String(artifact.buildVersion),
        });
        loadArtifact(root, artifact.id);
        const bytes = readFileSync(safe(root, recipe.signedOutput));
        if (!bytes.length) throw new Error('Empty signed output');
        const signedRecipe = recipe.signFormat ? { ...recipe, format: recipe.signFormat } : recipe;
        return {
          ok: true,
          artifact: manifest(root, data, signedRecipe, artifact.revision, artifact.buildVersion, bytes, {
            signedFrom: artifact.id,
            recipeDigest: artifact.recipeDigest,
            identityRef: recipe.identityRef || null,
          }),
        };
      }
      execute(root, recipe, action, {
        KIT_ARTIFACT_FILE: safe(root, artifact.file),
        KIT_ARTIFACT_SHA256: artifact.sha256,
        KIT_BUILD_VERSION: String(artifact.buildVersion),
      });
      loadArtifact(root, artifact.id);
      const receipt = {
        version: 1,
        id: unique('operation'),
        action,
        artifact: artifact.id,
        sha256: artifact.sha256,
        completedAt: new Date().toISOString(),
      };
      put(root, `${runtime}/operations/${receipt.id}.json`, receipt);
      return { ok: true, receipt, note: 'Command succeeded; verify remote state independently before retrying.' };
    }
    if (action === 'verify') return { ok: true, artifact: loadArtifact(root, options.artifact) };
    throw new Error('Unknown build action');
  } catch (error) {
    return { ok: false, error: error.message };
  }
}
