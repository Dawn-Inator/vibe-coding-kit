// worktree-guard/lite-lane.mjs
//
// Deterministic policy validation and check execution for the opt-in
// `--lite` worktree fast lane.
//
// Agents may propose `--lite` for small, low-risk edits (for example UI copy
// or documentation), never self-authorize skipping verification: `finish --lite`
// evaluates the real integrated Git diff against the BASE commit's configured
// `worktrees.lite` policy (plus unconditional governance hard-deny paths) before
// skipping full `verifyCandidate`.
//
// Node built-ins only, zero third-party dependencies, ESM.

import { spawn, spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

import { sanitizedGitEnv } from '../git-environment.mjs';
import { isPathWithin } from '../lib/path-identity.mjs';

export const HARD_DENY_PATHS = Object.freeze([
  '.vibe-coding/**',
  '.gitmodules',
  'engineering/automation/vibe-coding/**',
  '.github/workflows/**',
  '.claude/settings.json',
  '.claude/settings.local.json',
]);

export const DEFAULT_LITE_DENIED_BRANCHES = Object.freeze([
  'main',
  'master',
  'staging',
  'prod',
  'production',
  'release/*',
]);

export const DEFAULT_LITE_DENY_PATHS = Object.freeze([
  '.vibe-coding/**',
  '.gitmodules',
  '.github/**',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'go.mod',
  'go.sum',
  '**/migrations/**',
  '**/schema/**',
]);

export const DEFAULT_LITE_CONFIG = Object.freeze({
  enabled: false,
  allowedBranches: Object.freeze([]),
  deniedBranches: DEFAULT_LITE_DENIED_BRANCHES,
  allowPaths: Object.freeze([]),
  denyPaths: DEFAULT_LITE_DENY_PATHS,
  maxFiles: 3,
  maxChangedLines: 40,
  maxDiffBytes: 32 * 1024,
  allowAdd: false,
  allowDelete: false,
  allowRename: false,
  allowBinary: false,
  skipAfterCreate: true,
  skipBeforeCandidate: false,
  checks: Object.freeze([]),
});

const LITE_CONFIG_KEYS = new Set(Object.keys(DEFAULT_LITE_CONFIG));
const BOOLEAN_KEYS = new Set([
  'enabled',
  'allowAdd',
  'allowDelete',
  'allowRename',
  'allowBinary',
  'skipAfterCreate',
  'skipBeforeCandidate',
]);
const POSITIVE_INT_KEYS = new Set(['maxFiles', 'maxChangedLines', 'maxDiffBytes']);
const CHECK_KEYS = new Set(['name', 'command', 'args', 'cwd', 'match', 'timeoutMs']);
const DEFAULT_CHECK_TIMEOUT_MS = 30_000;
const MAX_CHECK_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_GIT_BUFFER_BYTES = 32 * 1024 * 1024;
const PROJECT_CONFIG_PATH = '.vibe-coding/project.config.json';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matchSegment(pattern, segment) {
  let p = 0;
  let s = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (s < segment.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === segment[s])) {
      p += 1;
      s += 1;
    } else if (p < pattern.length && pattern[p] === '*') {
      starIdx = p;
      matchIdx = s;
      p += 1;
    } else if (starIdx !== -1) {
      p = starIdx + 1;
      matchIdx += 1;
      s = matchIdx;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p += 1;
  return p === pattern.length;
}

/**
 * Segment-based POSIX glob matcher.
 * - `**` as a whole path segment matches 0 or more path segments.
 * - Within a non-`**` segment, `*` matches 0+ chars and `?` matches 1 char.
 * - All other characters (including `.`, `+`, `[`, `]`, `(`, `)`) match literally.
 *
 * @param {string} pattern
 * @param {string} value
 * @returns {boolean}
 */
export function matchGlob(pattern, value) {
  if (typeof pattern !== 'string' || typeof value !== 'string') return false;
  if (!pattern || !value) return false;
  const pParts = pattern.split('/');
  const vParts = value.split('/');
  const pLen = pParts.length;
  const vLen = vParts.length;
  const cols = vLen + 1;
  // 0 = unvisited, 1 = false, 2 = true
  const memo = new Uint8Array((pLen + 1) * cols);

  // Bottom-up DP avoids recursion limits and guarantees O(pLen * vLen) time.
  memo[pLen * cols + vLen] = 2;
  for (let pi = pLen - 1; pi >= 0; pi -= 1) {
    const pSeg = pParts[pi];
    if (pSeg === '**') {
      for (let vi = vLen; vi >= 0; vi -= 1) {
        const matchZero = memo[(pi + 1) * cols + vi] === 2;
        const matchMore = vi < vLen && memo[pi * cols + (vi + 1)] === 2;
        memo[pi * cols + vi] = matchZero || matchMore ? 2 : 1;
      }
    } else {
      for (let vi = vLen - 1; vi >= 0; vi -= 1) {
        const ok = matchSegment(pSeg, vParts[vi]) && memo[(pi + 1) * cols + (vi + 1)] === 2;
        memo[pi * cols + vi] = ok ? 2 : 1;
      }
      memo[pi * cols + vLen] = 1;
    }
  }
  return memo[0] === 2;
}

function validateBranchGlobList(value, fieldName) {
  if (!Array.isArray(value)) throw new Error(`${fieldName} must be an array of branch patterns`);
  return value.map((entry, idx) => {
    if (typeof entry !== 'string' || !entry || entry !== entry.trim() || entry.includes('\\') || entry.includes('\0')) {
      throw new Error(`${fieldName}[${idx}] must be a non-empty POSIX branch pattern without backslashes or outer whitespace`);
    }
    return entry;
  });
}

function validateRelativePathValue(value, fieldName, { allowDot = false } = {}) {
  if (typeof value !== 'string' || !value || value !== value.trim() || value.includes('\\') || value.includes('\0') || value.startsWith('/')) {
    throw new Error(`${fieldName} must be a non-empty relative POSIX path without backslashes or outer whitespace`);
  }
  if (!allowDot && value === '.') {
    throw new Error(`${fieldName} must not be "."`);
  }
  const segments = value.split('/');
  if (segments.some((seg) => seg === '' || seg === '..')) {
    throw new Error(`${fieldName} must not contain empty or ".." segments`);
  }
  return value;
}

function validatePathGlobList(value, fieldName) {
  if (!Array.isArray(value)) throw new Error(`${fieldName} must be an array of relative POSIX path globs`);
  return value.map((entry, idx) => validateRelativePathValue(entry, `${fieldName}[${idx}]`));
}

function validateChecks(value) {
  if (!Array.isArray(value)) throw new Error('worktrees.lite.checks must be an array');
  return value.map((entry, idx) => {
    const label = `worktrees.lite.checks[${idx}]`;
    if (!isPlainObject(entry)) throw new Error(`${label} must be an object`);
    for (const key of Object.keys(entry)) {
      if (!CHECK_KEYS.has(key)) throw new Error(`${label} has unknown key "${key}"`);
    }
    if (typeof entry.name !== 'string' || !entry.name.trim()) {
      throw new Error(`${label}.name must be a non-empty string`);
    }
    if (typeof entry.command !== 'string' || !entry.command.trim() || entry.command.includes('\0')) {
      throw new Error(`${label}.command must be a non-empty string without NUL bytes`);
    }
    const args = entry.args === undefined ? [] : entry.args;
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
      throw new Error(`${label}.args must be an array of strings without NUL bytes`);
    }
    const cwd = entry.cwd === undefined
      ? '.'
      : validateRelativePathValue(entry.cwd, `${label}.cwd`, { allowDot: true });
    const match = entry.match === undefined ? [] : validatePathGlobList(entry.match, `${label}.match`);
    const timeoutMs = entry.timeoutMs === undefined ? DEFAULT_CHECK_TIMEOUT_MS : entry.timeoutMs;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_CHECK_TIMEOUT_MS) {
      throw new Error(`${label}.timeoutMs must be an integer between 1 and ${MAX_CHECK_TIMEOUT_MS}`);
    }
    return {
      name: entry.name.trim(),
      command: entry.command,
      args: [...args],
      cwd,
      match,
      timeoutMs,
    };
  });
}

function cloneDefaultLiteConfig() {
  return {
    enabled: DEFAULT_LITE_CONFIG.enabled,
    allowedBranches: [...DEFAULT_LITE_CONFIG.allowedBranches],
    deniedBranches: [...DEFAULT_LITE_CONFIG.deniedBranches],
    allowPaths: [...DEFAULT_LITE_CONFIG.allowPaths],
    denyPaths: [...DEFAULT_LITE_CONFIG.denyPaths],
    maxFiles: DEFAULT_LITE_CONFIG.maxFiles,
    maxChangedLines: DEFAULT_LITE_CONFIG.maxChangedLines,
    maxDiffBytes: DEFAULT_LITE_CONFIG.maxDiffBytes,
    allowAdd: DEFAULT_LITE_CONFIG.allowAdd,
    allowDelete: DEFAULT_LITE_CONFIG.allowDelete,
    allowRename: DEFAULT_LITE_CONFIG.allowRename,
    allowBinary: DEFAULT_LITE_CONFIG.allowBinary,
    skipAfterCreate: DEFAULT_LITE_CONFIG.skipAfterCreate,
    skipBeforeCandidate: DEFAULT_LITE_CONFIG.skipBeforeCandidate,
    checks: [],
  };
}

/**
 * Strictly validate and normalize `config.lite`, filling omitted keys from
 * `DEFAULT_LITE_CONFIG`. Fails closed on unknown keys or invalid values.
 *
 * @param {object} [config]
 */
export function resolveLiteSettings(config) {
  const raw = config?.lite;
  if (raw === undefined) return cloneDefaultLiteConfig();
  if (!isPlainObject(raw)) {
    throw new Error('worktrees.lite must be a plain object');
  }
  for (const key of Object.keys(raw)) {
    if (!LITE_CONFIG_KEYS.has(key)) {
      throw new Error(`worktrees.lite has unknown key "${key}"`);
    }
  }

  const resolved = cloneDefaultLiteConfig();
  for (const key of BOOLEAN_KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    if (typeof raw[key] !== 'boolean') throw new Error(`worktrees.lite.${key} must be a boolean`);
    resolved[key] = raw[key];
  }
  for (const key of POSITIVE_INT_KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    if (!Number.isSafeInteger(raw[key]) || raw[key] < 1) {
      throw new Error(`worktrees.lite.${key} must be a positive safe integer`);
    }
    resolved[key] = raw[key];
  }
  if (Object.hasOwn(raw, 'allowedBranches')) {
    resolved.allowedBranches = validateBranchGlobList(raw.allowedBranches, 'worktrees.lite.allowedBranches');
  }
  if (Object.hasOwn(raw, 'deniedBranches')) {
    resolved.deniedBranches = validateBranchGlobList(raw.deniedBranches, 'worktrees.lite.deniedBranches');
  }
  if (Object.hasOwn(raw, 'allowPaths')) {
    resolved.allowPaths = validatePathGlobList(raw.allowPaths, 'worktrees.lite.allowPaths');
  }
  if (Object.hasOwn(raw, 'denyPaths')) {
    resolved.denyPaths = validatePathGlobList(raw.denyPaths, 'worktrees.lite.denyPaths');
  }
  if (Object.hasOwn(raw, 'checks')) {
    resolved.checks = validateChecks(raw.checks);
  }
  return resolved;
}

/**
 * Check whether `branch` is eligible for the lite lane.
 *
 * @param {string} branch
 * @param {ReturnType<typeof resolveLiteSettings>} settings
 * @returns {{allowed: true} | {allowed: false, reason: string}}
 */
export function isLiteBranchAllowed(branch, settings) {
  if (typeof branch !== 'string' || !branch.trim()) {
    return { allowed: false, reason: 'target branch is empty or unknown' };
  }
  if (settings.deniedBranches.some((pattern) => matchGlob(pattern, branch))) {
    return { allowed: false, reason: `target branch "${branch}" matches deniedBranches` };
  }
  if (settings.allowedBranches.length === 0) {
    return { allowed: false, reason: 'worktrees.lite.allowedBranches is empty' };
  }
  if (!settings.allowedBranches.some((pattern) => matchGlob(pattern, branch))) {
    return { allowed: false, reason: `target branch "${branch}" is not in worktrees.lite.allowedBranches` };
  }
  return { allowed: true };
}

function runGitBuffer(cwd, args, { allowFailure = false } = {}) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'buffer',
    maxBuffer: MAX_GIT_BUFFER_BYTES,
    env: sanitizedGitEnv(),
  });
  if (result.error) throw new Error(`git ${args[0]} failed: ${result.error.message}`);
  if (!allowFailure && result.status !== 0) {
    const detail = (result.stderr || Buffer.alloc(0)).toString('utf8').trim();
    throw new Error(`git ${args.join(' ')} failed (exit ${result.status})${detail ? `: ${detail}` : ''}`);
  }
  return result;
}

function decodeUtf8Strict(buffer) {
  const value = buffer.toString('utf8');
  if (!Buffer.from(value, 'utf8').equals(buffer)) {
    throw new Error('git output contains invalid UTF-8 bytes');
  }
  return value;
}

function splitNul(buffer) {
  if (buffer.length === 0) return [];
  if (buffer[buffer.length - 1] !== 0) {
    throw new Error('git returned an incomplete NUL-delimited manifest');
  }
  const fields = [];
  let start = 0;
  for (let i = 0; i < buffer.length - 1; i += 1) {
    if (buffer[i] === 0) {
      fields.push(decodeUtf8Strict(buffer.subarray(start, i)));
      start = i + 1;
    }
  }
  fields.push(decodeUtf8Strict(buffer.subarray(start, buffer.length - 1)));
  return fields;
}

/**
 * Resolve the authoritative lite policy for a candidate.
 * Unless the caller passed an explicit `--config` / `WTG_CONFIG_PATH` override,
 * the policy is read from `.vibe-coding/project.config.json` in `baseSha` so
 * a candidate commit can never relax its own lite rules.
 */
export function resolveEffectiveLitePolicy({ cwd, baseSha, config, explicitConfigOverride = false }) {
  if (explicitConfigOverride) {
    return { settings: resolveLiteSettings(config), extraHardDenyPaths: [] };
  }
  const entry = decodeUtf8Strict(runGitBuffer(cwd, ['ls-tree', '-z', baseSha, '--', PROJECT_CONFIG_PATH]).stdout);
  if (!entry) {
    return { settings: resolveLiteSettings(config), extraHardDenyPaths: [] };
  }
  const trimmed = entry.endsWith('\0') ? entry.slice(0, -1) : entry;
  if (!/^100(?:644|755) blob [0-9a-f]+\t\.vibe-coding\/project\.config\.json$/u.test(trimmed)) {
    throw new Error(`${PROJECT_CONFIG_PATH} at base commit ${baseSha.slice(0, 12)} must be a regular file`);
  }
  const text = decodeUtf8Strict(runGitBuffer(cwd, ['show', `${baseSha}:${PROJECT_CONFIG_PATH}`]).stdout);
  let parsed;
  try { parsed = JSON.parse(text); }
  catch (error) {
    throw new Error(`Invalid ${PROJECT_CONFIG_PATH} at base commit ${baseSha.slice(0, 12)}: ${error.message}`, { cause: error });
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid ${PROJECT_CONFIG_PATH} at base commit ${baseSha.slice(0, 12)}: expected JSON object`);
  }
  if (parsed.worktrees !== undefined && !isPlainObject(parsed.worktrees)) {
    throw new Error(`Invalid ${PROJECT_CONFIG_PATH} at base commit ${baseSha.slice(0, 12)}: worktrees must be an object`);
  }
  const settings = resolveLiteSettings({ lite: parsed.worktrees?.lite });
  const extraHardDenyPaths = typeof parsed.adapter === 'string' && parsed.adapter.trim()
    ? [parsed.adapter.trim().replaceAll('\\', '/').replace(/^\.\//, '')]
    : [];
  return { settings, extraHardDenyPaths };
}

function parseRawDiffRecords(buffer) {
  const fields = splitNul(buffer);
  const records = [];
  for (let i = 0; i < fields.length;) {
    const header = fields[i++];
    const match = /^:([0-7]{6}) ([0-7]{6}) [0-9a-f]+ [0-9a-f]+ ([ACDMRTUXB])(\d{0,3})?$/u.exec(header);
    if (!match) throw new Error(`unexpected git diff --raw header: ${header}`);
    const [, oldMode, newMode, status] = match;
    const pathCount = status === 'R' || status === 'C' ? 2 : 1;
    if (i + pathCount > fields.length) {
      throw new Error('git diff --raw returned an incomplete path record');
    }
    const paths = [];
    for (let n = 0; n < pathCount; n += 1) paths.push(fields[i++]);
    records.push({ oldMode, newMode, status, paths });
  }
  return records;
}

function parseNumstatRecords(buffer) {
  const fields = splitNul(buffer);
  return fields.map((entry) => {
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/u.exec(entry);
    if (!match) throw new Error(`unexpected git diff --numstat entry: ${entry}`);
    const [, added, deleted, path] = match;
    return {
      binary: added === '-' || deleted === '-',
      added: added === '-' ? 0 : Number(added),
      deleted: deleted === '-' ? 0 : Number(deleted),
      path,
    };
  });
}

function selectMatchingLiteChecks(checks, files) {
  return checks.filter((check) => (
    check.match.length === 0
    || files.some((file) => check.match.some((pattern) => matchGlob(pattern, file)))
  ));
}

function validateLitePath(filePath, settings, hardDenyPaths, reasons) {
  if (hardDenyPaths.some((pattern) => matchGlob(pattern, filePath))) {
    reasons.push(`governance path forbidden in lite lane: ${filePath}`);
    return;
  }
  if (settings.denyPaths.some((pattern) => matchGlob(pattern, filePath))) {
    reasons.push(`path matches worktrees.lite.denyPaths: ${filePath}`);
    return;
  }
  if (settings.allowPaths.length === 0 || !settings.allowPaths.some((pattern) => matchGlob(pattern, filePath))) {
    reasons.push(`path not in worktrees.lite.allowPaths: ${filePath}`);
  }
}

function hasFirstParentMergeCommits(cwd, baseSha) {
  const out = decodeUtf8Strict(runGitBuffer(cwd, ['rev-list', '--merges', '--first-parent', `${baseSha}..HEAD`]).stdout).trim();
  return out.length > 0;
}

function countTextLines(buffer) {
  if (buffer.length === 0) return 0;
  let count = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === 0x0a) count += 1;
  }
  if (buffer[buffer.length - 1] !== 0x0a) count += 1;
  return count;
}

function evaluateDiff({
  cwd,
  baseSha,
  baseBranch,
  settings,
  extraHardDenyPaths = [],
  includeWorkingTree = false,
}) {
  const reasons = [];
  if (!settings.enabled) reasons.push('worktrees.lite is not enabled');
  const branchCheck = isLiteBranchAllowed(baseBranch, settings);
  if (!branchCheck.allowed) reasons.push(branchCheck.reason);
  if (hasFirstParentMergeCommits(cwd, baseSha)) {
    reasons.push('branch contains merge commits; use full worktree finish');
  }

  const hardDenyPaths = [...HARD_DENY_PATHS, ...extraHardDenyPaths];
  const diffTarget = includeWorkingTree ? [baseSha] : [baseSha, 'HEAD'];
  const rawRecords = parseRawDiffRecords(
    runGitBuffer(cwd, ['diff', '--no-ext-diff', '--find-renames', '--raw', '-z', ...diffTarget]).stdout,
  );
  const numstatRecords = parseNumstatRecords(
    runGitBuffer(cwd, ['diff', '--no-ext-diff', '--no-renames', '--numstat', '-z', ...diffTarget]).stdout,
  );
  const patchBuffer = runGitBuffer(cwd, ['diff', '--no-ext-diff', ...diffTarget]).stdout;

  const fileSet = new Set();
  let fileCount = rawRecords.length;
  let changedLines = 0;
  let diffBytes = patchBuffer.length;

  for (const record of rawRecords) {
    const { oldMode, newMode, status, paths } = record;
    if (oldMode === '160000' || newMode === '160000') {
      reasons.push(`submodule/gitlink change not allowed in lite lane: ${paths.join(' -> ')}`);
    } else if (oldMode === '120000' || newMode === '120000') {
      reasons.push(`symlink change not allowed in lite lane: ${paths.join(' -> ')}`);
    } else if (status === 'M' && oldMode !== newMode) {
      reasons.push(`file mode change (${oldMode} -> ${newMode}) not allowed in lite lane: ${paths[0]}`);
    } else if (status === 'A' && newMode !== '100644') {
      reasons.push(`new file mode ${newMode} not allowed in lite lane: ${paths[0]}`);
    }

    if (status === 'M') {
      // allowed
    } else if (status === 'A') {
      if (!settings.allowAdd) reasons.push(`file addition not allowed in lite lane: ${paths[0]}`);
    } else if (status === 'D') {
      if (!settings.allowDelete) reasons.push(`file deletion not allowed in lite lane: ${paths[0]}`);
    } else if (status === 'R') {
      if (!settings.allowRename) reasons.push(`file rename not allowed in lite lane: ${paths.join(' -> ')}`);
    } else {
      reasons.push(`unsupported change status "${status}" in lite lane: ${paths.join(' -> ')}`);
    }

    for (const filePath of paths) {
      fileSet.add(filePath);
      validateLitePath(filePath, settings, hardDenyPaths, reasons);
    }
  }

  for (const stat of numstatRecords) {
    fileSet.add(stat.path);
    if (stat.binary) {
      if (!settings.allowBinary) {
        reasons.push(`binary file change not allowed in lite lane: ${stat.path}`);
      }
      continue;
    }
    changedLines += stat.added + stat.deleted;
  }

  if (includeWorkingTree) {
    const untracked = splitNul(
      runGitBuffer(cwd, ['ls-files', '--others', '--exclude-standard', '-z']).stdout,
    );
    fileCount += untracked.length;
    for (const relPath of untracked) {
      fileSet.add(relPath);
      if (!settings.allowAdd) {
        reasons.push(`file addition not allowed in lite lane: ${relPath}`);
      }
      validateLitePath(relPath, settings, hardDenyPaths, reasons);
      const fullPath = resolve(cwd, relPath);
      let info;
      try { info = lstatSync(fullPath); }
      catch (error) {
        reasons.push(`could not inspect untracked file ${relPath}: ${error.message}`);
        continue;
      }
      if (info.isSymbolicLink()) {
        reasons.push(`symlink change not allowed in lite lane: ${relPath}`);
        continue;
      }
      if (!info.isFile()) {
        reasons.push(`non-regular untracked file not allowed in lite lane: ${relPath}`);
        continue;
      }
      if (process.platform !== 'win32' && (info.mode & 0o111) !== 0) {
        reasons.push(`new file mode 100755 not allowed in lite lane: ${relPath}`);
      }
      const buffer = readFileSync(fullPath);
      diffBytes += buffer.length;
      if (buffer.includes(0)) {
        if (!settings.allowBinary) {
          reasons.push(`binary file change not allowed in lite lane: ${relPath}`);
        }
      } else {
        changedLines += countTextLines(buffer);
      }
    }
  }

  if (fileCount === 0) {
    reasons.push('no changes relative to base (use `worktree close` for an untouched worktree)');
  }
  if (fileCount > settings.maxFiles) {
    reasons.push(`changed file count (${fileCount}) exceeds maxFiles (${settings.maxFiles})`);
  }
  if (changedLines > settings.maxChangedLines) {
    reasons.push(`changed lines (${changedLines}) exceeds maxChangedLines (${settings.maxChangedLines})`);
  }
  if (diffBytes > settings.maxDiffBytes) {
    reasons.push(`diff size (${diffBytes} bytes) exceeds maxDiffBytes (${settings.maxDiffBytes})`);
  }

  const files = [...fileSet].sort();
  const matchingChecks = selectMatchingLiteChecks(settings.checks, files).map((check) => check.name);
  return {
    eligible: reasons.length === 0,
    enabled: settings.enabled,
    baseBranch,
    baseSha,
    files,
    fileCount,
    changedLines,
    diffBytes,
    matchingChecks,
    reasons,
  };
}

/**
 * Evaluate a clean committed candidate (`baseSha..HEAD`) against the lite policy.
 */
export function evaluateLiteCandidate({ cwd, baseSha, baseBranch, settings, extraHardDenyPaths = [] }) {
  return evaluateDiff({ cwd, baseSha, baseBranch, settings, extraHardDenyPaths, includeWorkingTree: false });
}

/**
 * Evaluate the current working tree (committed + staged + unstaged + untracked)
 * relative to `baseSha`. Delegates to `evaluateLiteCandidate` when clean.
 */
export function evaluateLiteWorkingTree({ cwd, baseSha, baseBranch, settings, extraHardDenyPaths = [] }) {
  const status = decodeUtf8Strict(
    runGitBuffer(cwd, ['status', '--porcelain=v1', '--untracked-files=all']).stdout,
  );
  if (!status) {
    return evaluateLiteCandidate({ cwd, baseSha, baseBranch, settings, extraHardDenyPaths });
  }
  return evaluateDiff({ cwd, baseSha, baseBranch, settings, extraHardDenyPaths, includeWorkingTree: true });
}

function killCheckProcessTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    const result = spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 5_000,
    });
    if (!result.error && result.status === 0) return;
    try { process.kill(pid, 'SIGKILL'); } catch {}
    return;
  }
  try { process.kill(-pid, 'SIGKILL'); } catch {}
}

function runOneLiteCheck(rootReal, check, { remainingMs, onHoldExpired }) {
  const initialRemaining = remainingMs();
  if (Number.isFinite(initialRemaining) && initialRemaining <= 0) {
    onHoldExpired(`lite check ${check.name}`);
    throw new Error(`lite check "${check.name}" exceeded hold budget`);
  }
  const resolvedCwd = realpathSync(resolve(rootReal, check.cwd));
  if (!isPathWithin(rootReal, resolvedCwd)) {
    throw new Error(`lite check "${check.name}" cwd escapes the worktree: ${check.cwd}`);
  }
  const holdLimited = Number.isFinite(initialRemaining) && initialRemaining <= check.timeoutMs;
  const effectiveTimeoutMs = holdLimited
    ? Math.max(1, Math.ceil(initialRemaining))
    : check.timeoutMs;

  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let timedOut = false;
    let overflowChannel = null;
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;

    let child;
    try {
      child = spawn(check.command, check.args, {
        cwd: resolvedCwd,
        shell: false,
        env,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      rejectPromise(new Error(`could not launch lite check "${check.name}": ${error.message}`, { cause: error }));
      return;
    }

    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) rejectPromise(error);
      else resolvePromise();
    };

    const overflow = (channel) => {
      if (settled || overflowChannel) return;
      overflowChannel = channel;
      killCheckProcessTree(child.pid);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killCheckProcessTree(child.pid);
    }, effectiveTimeoutMs);

    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_OUTPUT_BYTES) return overflow('stdout');
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes > MAX_OUTPUT_BYTES) return overflow('stderr');
      stderr.push(chunk);
    });
    child.once('error', (error) => {
      finish(new Error(`could not launch lite check "${check.name}": ${error.message}`, { cause: error }));
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      if (stdout.length) process.stdout.write(Buffer.concat(stdout));
      if (stderr.length) process.stderr.write(Buffer.concat(stderr));
      if (overflowChannel) {
        finish(new Error(`lite check "${check.name}" exceeded its ${overflowChannel} output limit`));
        return;
      }
      if (timedOut) {
        if (holdLimited) {
          try { onHoldExpired(`lite check ${check.name}`); }
          catch (error) { finish(error); return; }
        }
        finish(new Error(`lite check "${check.name}" timed out after ${check.timeoutMs}ms`));
        return;
      }
      if (code !== 0 || signal !== null) {
        finish(new Error(`lite check "${check.name}" failed (exit ${code ?? signal})`));
        return;
      }
      finish(null);
    });
  });
}

/**
 * Run all matching lite checks sequentially under the remaining hold budget.
 */
export async function runLiteChecks({
  cwd,
  checks,
  files,
  remainingMs = () => Infinity,
  maxHoldMs,
  onHoldExpired = (step) => { throw new Error(`hold limit of ${maxHoldMs}ms reached during ${step}`); },
}) {
  const matched = selectMatchingLiteChecks(checks, files);
  if (matched.length === 0) return { executed: 0, checks: [] };
  const rootReal = realpathSync(cwd);
  for (const check of matched) {
    await runOneLiteCheck(rootReal, check, { remainingMs, onHoldExpired });
  }
  return { executed: matched.length, checks: matched.map((check) => check.name) };
}

/**
 * Human-readable multi-line summary of a lite evaluation verdict.
 */
export function formatLiteVerdict(verdict) {
  const lines = [
    `lite-check: ${verdict.eligible ? 'eligible' : 'ineligible'} (base: ${verdict.baseBranch}@${verdict.baseSha.slice(0, 12)})`,
    `  files=${verdict.fileCount} lines=${verdict.changedLines} bytes=${verdict.diffBytes}`,
    `  checks=${verdict.matchingChecks.length ? verdict.matchingChecks.join(', ') : '(none)'}`,
  ];
  if (!verdict.eligible && verdict.reasons.length) {
    lines.push('  reasons:');
    for (const reason of verdict.reasons) lines.push(`    - ${reason}`);
  }
  return lines.join('\n');
}
