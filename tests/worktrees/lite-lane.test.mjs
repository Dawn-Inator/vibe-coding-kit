import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { acquireResourcesSync } from '../../src/quality/resource-pool.mjs';
import { loadConfig } from '../../src/worktrees/config.mjs';
import { reportFinishMetrics } from '../../src/worktrees/finish-metrics.mjs';
import { primaryLockHookIsInstalled, stashGuardStatus } from '../../src/worktrees/hooks.mjs';
import {
  DEFAULT_LITE_CONFIG,
  isLiteBranchAllowed,
  matchGlob,
  resolveLiteSettings,
} from '../../src/worktrees/lite-lane.mjs';
import { readWorktreeMetadata } from '../../src/worktrees/worktree-core.mjs';
import { commit, fixtureEnv, git, makeProject } from '../support/submodule-fixture.mjs';
import { cleanupTempDirs } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);

const cliPath = fileURLToPath(new URL('../../src/worktrees/cli.mjs', import.meta.url));

function makeLiteRepo({
  lite = {},
  branch = 'dev',
  extraWorktrees = {},
  adapterHooks = ['afterCreate', 'beforeCandidate', 'verifyCandidate', 'beforePush', 'afterLand'],
  adapterPath = 'engineering/automation/vibe-coding/project-adapter.mjs',
  withLockfile = false,
  withCustomCheck = false,
  checkBehavior = 'pass',
} = {}) {
  const fixture = makeProject();
  const tracePath = join(fixture.root, 'trace.jsonl');
  const depsMarker = join(fixture.root, 'deps-installed.marker');
  const checkLog = join(fixture.root, 'checks.jsonl');
  writeFileSync(tracePath, '');
  writeFileSync(checkLog, '');

  const adapterDir = join(fixture.project, adapterPath, '..');
  mkdirSync(adapterDir, { recursive: true });
  const hookMap = Object.fromEntries(adapterHooks.map((phase) => [phase, 'record']));
  writeFileSync(join(fixture.project, adapterPath), `
import { appendFileSync } from 'node:fs';
export const adapterContract = { schemaVersion: 1, hooks: ${JSON.stringify(hookMap)} };
export async function record(context) {
  appendFileSync(process.env.LITE_TRACE_PATH, JSON.stringify({
    phase: context.phase,
    lane: context.lane ?? null,
    lite: context.lite ?? null,
  }) + '\\n');
}
`);

  mkdirSync(join(fixture.project, 'apps/admin/src/locales'), { recursive: true });
  mkdirSync(join(fixture.project, 'docs'), { recursive: true });
  mkdirSync(join(fixture.project, 'src'), { recursive: true });
  writeFileSync(join(fixture.project, 'apps/admin/src/locales/zh.json'), '{\n  "save": "Save"\n}\n');
  writeFileSync(join(fixture.project, 'docs/guide.md'), '# Guide\n\nOriginal text.\n');
  writeFileSync(join(fixture.project, 'src/app.js'), 'export const ok = true;\n');

  if (withLockfile) {
    writeFileSync(join(fixture.project, 'package-lock.json'), '{"lockfileVersion":3}\n');
  }

  let checkScript = '';
  if (withCustomCheck) {
    mkdirSync(join(fixture.project, 'scripts'), { recursive: true });
    checkScript = 'scripts/lite-check.mjs';
    writeFileSync(join(fixture.project, checkScript), `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const name = process.argv[2] || 'check';
const behavior = process.env.LITE_CHECK_BEHAVIOR || 'pass';
appendFileSync(process.env.LITE_CHECK_LOG, JSON.stringify({ name }) + '\\n');
if (behavior === 'fail') {
  console.error('lite check failed intentionally');
  process.exit(1);
}
if (behavior === 'mutate') {
  writeFileSync('mutated-by-check.txt', 'dirty\\n');
}
if (behavior === 'move-remote-once' && !existsSync(process.env.LITE_REMOTE_MOVED_FLAG)) {
  writeFileSync(process.env.LITE_REMOTE_MOVED_FLAG, 'yes');
  const mainRepo = process.env.LITE_REMOTE_REPO;
  const branch = process.env.LITE_REMOTE_BRANCH;
  const baseSha = execFileSync('git', ['rev-parse', 'refs/heads/' + branch], { cwd: mainRepo }).toString().trim();
  const next = execFileSync(
    'git',
    ['-c', 'user.name=Sibling', '-c', 'user.email=sibling@example.org', 'commit-tree', baseSha + '^{tree}', '-p', baseSha, '-m', 'sibling move'],
    { cwd: mainRepo },
  ).toString().trim();
  execFileSync('git', ['update-ref', 'refs/heads/' + branch, next, baseSha], { cwd: mainRepo });
}
`);
  }

  const configPath = join(fixture.project, '.vibe-coding/project.config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.adapter = adapterPath;
  config.identity = { name: 'Lite CI Agent', email: 'lite-agent@example.com' };
  config.worktrees = {
    ...extraWorktrees,
    ...(withLockfile ? {
      nodeDeps: {
        lockfile: 'package-lock.json',
        stampFile: 'node_modules/.worktree-guard-lockfile-stamp',
        installCommand: `node -e "require('fs').writeFileSync(${JSON.stringify(depsMarker)}, 'yes')"`,
      },
    } : {}),
    lite: {
      enabled: true,
      allowedBranches: ['dev', 'develop', '*/develop'],
      allowPaths: ['apps/admin/src/locales/**', 'docs/**'],
      checks: withCustomCheck ? [
        {
          name: 'locale-check',
          command: process.execPath,
          args: [checkScript, 'locale-check'],
          match: ['apps/admin/src/locales/**'],
          timeoutMs: 15_000,
        },
        {
          name: 'docs-check',
          command: process.execPath,
          args: [checkScript, 'docs-check'],
          match: ['docs/**'],
          timeoutMs: 15_000,
        },
      ] : [],
      ...lite,
    },
  };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

  const remote = join(fixture.root, 'origin.git');
  git(fixture.root, ['init', '--bare', '--initial-branch=main', remote]);
  git(fixture.project, ['remote', 'add', 'origin', remote]);

  if (branch !== 'main') {
    git(fixture.project, ['checkout', '-b', branch]);
  }
  const baseSha = commit(fixture.project, 'configure lite lane fixture');
  git(fixture.project, ['push', '-u', 'origin', branch]);

  const remoteMovedFlag = join(fixture.root, 'remote-moved');
  const env = {
    ...fixtureEnv,
    WTG_WORKTREE_TOOL: 'claude',
    WTG_CONFIG_PATH: '',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'protocol.file.allow',
    GIT_CONFIG_VALUE_0: 'always',
    LITE_TRACE_PATH: tracePath,
    LITE_CHECK_LOG: checkLog,
    LITE_CHECK_BEHAVIOR: checkBehavior,
    LITE_REMOTE_REPO: remote,
    LITE_REMOTE_BRANCH: branch,
    LITE_REMOTE_MOVED_FLAG: remoteMovedFlag,
  };

  const run = (cwd, args, extraEnv = {}) => spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
    timeout: 60_000,
  });

  const worktreeRoot = join(fixture.root, 'worktrees');
  const listWorktrees = () => git(fixture.project, ['worktree', 'list', '--porcelain']).stdout
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice(9));
  const createTree = (name = 'lite task', extraArgs = []) => {
    const before = new Set(listWorktrees());
    const res = run(fixture.project, ['create', '--name', name, '--worktree-root', worktreeRoot, ...extraArgs]);
    if (res.status !== 0) return { res, tree: null };
    const created = listWorktrees().find((entry) => !before.has(entry)) ?? null;
    return { res, tree: created };
  };

  const readTrace = () => {
    const text = readFileSync(tracePath, 'utf8').trim();
    return text ? text.split('\n').map((line) => JSON.parse(line)) : [];
  };

  const readChecks = () => {
    const text = readFileSync(checkLog, 'utf8').trim();
    return text ? text.split('\n').map((line) => JSON.parse(line).name) : [];
  };

  const remoteTip = () => git(remote, ['rev-parse', `refs/heads/${branch}`]).stdout.trim();
  const stateDir = extraWorktrees.stateDir ?? join(fixture.project, '.git/worktree-guard-state');

  return {
    ...fixture,
    branch,
    baseSha,
    remote,
    stateDir,
    depsMarker,
    worktreeRoot,
    run,
    createTree,
    readTrace,
    readChecks,
    remoteTip,
  };
}

test('matchGlob handles **, *, ?, dotfiles, and literal regex characters', () => {
  assert.equal(matchGlob('apps/admin/src/locales/**', 'apps/admin/src/locales/zh-CN.json'), true);
  assert.equal(matchGlob('apps/admin/src/locales/**', 'apps/admin/src/locales/sub/en.json'), true);
  assert.equal(matchGlob('apps/admin/src/locales/**', 'apps/admin/src/locales'), true);
  assert.equal(matchGlob('apps/admin/src/locales/*.json', 'apps/admin/src/locales/zh-CN.json'), true);
  assert.equal(matchGlob('apps/admin/src/locales/*.json', 'apps/admin/src/locales/sub/zh-CN.json'), false);
  assert.equal(matchGlob('**/migrations/**', 'migrations/001.sql'), true);
  assert.equal(matchGlob('**/migrations/**', 'apps/api/migrations/001.sql'), true);
  assert.equal(matchGlob('**/migrations/**', 'apps/api/src/index.ts'), false);
  assert.equal(matchGlob('.vibe-coding/**', '.vibe-coding/project.config.json'), true);
  assert.equal(matchGlob('apps/web/src/app/[locale]/page.tsx', 'apps/web/src/app/[locale]/page.tsx'), true);
  assert.equal(matchGlob('apps/web/src/app/[locale]/page.tsx', 'apps/web/src/app/l/page.tsx'), false);
  assert.equal(matchGlob('docs/v?.md', 'docs/v1.md'), true);
  assert.equal(matchGlob('docs/v?.md', 'docs/v10.md'), false);
  assert.equal(matchGlob('*/develop', 'alice/develop'), true);
  assert.equal(matchGlob('*/develop', 'a/b/develop'), false);
  assert.equal(matchGlob('release/*', 'release/1.2'), true);
  assert.equal(matchGlob('', 'a'), false);
});

test('resolveLiteSettings returns defaults and fails closed on invalid input', () => {
  const defaults = resolveLiteSettings({});
  assert.deepEqual(defaults, DEFAULT_LITE_CONFIG);
  assert.equal(defaults.enabled, false);
  defaults.allowPaths.push('mutated');
  assert.deepEqual(DEFAULT_LITE_CONFIG.allowPaths, []);

  assert.throws(() => resolveLiteSettings({ lite: null }), /plain object/);
  assert.throws(() => resolveLiteSettings({ lite: [] }), /plain object/);
  assert.throws(() => resolveLiteSettings({ lite: { unknownKey: true } }), /unknown key/);
  assert.throws(() => resolveLiteSettings({ lite: { enabled: 'yes' } }), /boolean/);
  assert.throws(() => resolveLiteSettings({ lite: { maxFiles: 0 } }), /positive safe integer/);
  assert.throws(() => resolveLiteSettings({ lite: { maxChangedLines: 1.5 } }), /positive safe integer/);
  assert.throws(() => resolveLiteSettings({ lite: { allowedBranches: ['bad\\branch'] } }), /branch pattern/);
  assert.throws(() => resolveLiteSettings({ lite: { allowPaths: ['/abs/path'] } }), /relative POSIX path/);
  assert.throws(() => resolveLiteSettings({ lite: { allowPaths: ['a/../b'] } }), /\.\./);
  assert.throws(() => resolveLiteSettings({ lite: { checks: [{ name: 'x', command: 'echo', extra: 1 }] } }), /unknown key/);
  assert.throws(() => resolveLiteSettings({ lite: { checks: [{ name: 'x', command: 'echo', cwd: '../out' }] } }), /\.\./);
  assert.throws(() => resolveLiteSettings({ lite: { checks: [{ name: 'x', command: 'echo', timeoutMs: 300_001 }] } }), /timeoutMs/);

  const partial = resolveLiteSettings({ lite: { enabled: true, maxFiles: 5 } });
  assert.equal(partial.enabled, true);
  assert.equal(partial.maxFiles, 5);
  assert.equal(partial.maxChangedLines, DEFAULT_LITE_CONFIG.maxChangedLines);
  assert.deepEqual(partial.deniedBranches, DEFAULT_LITE_CONFIG.deniedBranches);
});

test('isLiteBranchAllowed enforces deniedBranches over allowedBranches and fails closed when empty', () => {
  const empty = resolveLiteSettings({ lite: { enabled: true, allowedBranches: [] } });
  assert.equal(isLiteBranchAllowed('dev', empty).allowed, false);

  const settings = resolveLiteSettings({
    lite: {
      enabled: true,
      allowedBranches: ['dev', '*/develop', 'main'],
    },
  });
  assert.equal(isLiteBranchAllowed('dev', settings).allowed, true);
  assert.equal(isLiteBranchAllowed('alice/develop', settings).allowed, true);
  assert.equal(isLiteBranchAllowed('main', settings).allowed, false);
  assert.equal(isLiteBranchAllowed('release/1.0', settings).allowed, false);
  assert.equal(isLiteBranchAllowed('feature/x', settings).allowed, false);

  const explicitMain = resolveLiteSettings({
    lite: {
      enabled: true,
      allowedBranches: ['main'],
      deniedBranches: [],
    },
  });
  assert.equal(isLiteBranchAllowed('main', explicitMain).allowed, true);
});

test('begin --lite refuses disabled config, disallowed branches, and install flag conflicts', () => {
  const disabled = makeLiteRepo({ lite: { enabled: false } });
  assert.notEqual(disabled.createTree('disabled', ['--lite']).res.status, 0);

  const onMain = makeLiteRepo({ branch: 'main' });
  assert.notEqual(onMain.createTree('on-main', ['--lite']).res.status, 0);

  const conflict = makeLiteRepo();
  assert.notEqual(conflict.createTree('install-conflict', ['--lite', '--install']).res.status, 0);
  assert.notEqual(conflict.createTree('deps-conflict', ['--lite', '--with-deps']).res.status, 0);
});

test('begin --lite skips nodeDeps and afterCreate while preserving guards and lane metadata', () => {
  const f = makeLiteRepo({ withLockfile: true });
  const { res, tree } = f.createTree('copy tweak', ['--lite']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(existsSync(f.depsMarker), false);
  assert.equal(existsSync(join(tree, 'node_modules/.worktree-guard-lockfile-stamp')), false);
  assert.deepEqual(f.readTrace(), []);

  const cfg = loadConfig(undefined, { WTG_CONFIG_PATH: '' });
  assert.equal(readWorktreeMetadata(tree, cfg).lane, 'lite');
  assert.equal(stashGuardStatus(tree, cfg).installed, true);
  assert.equal(primaryLockHookIsInstalled(f.project, cfg), true);

  const statusRun = f.run(f.project, ['status', '--json']);
  assert.equal(statusRun.status, 0, statusRun.stderr);
  const parsedStatus = JSON.parse(statusRun.stdout);
  assert.equal(parsedStatus.managed[0].lane, 'lite');

  const withAfterCreate = makeLiteRepo({ lite: { skipAfterCreate: false } });
  const second = withAfterCreate.createTree('with hook', ['--lite']);
  assert.equal(second.res.status, 0, second.res.stderr);
  assert.deepEqual(withAfterCreate.readTrace(), [{ phase: 'afterCreate', lane: 'lite', lite: null }]);
});

test('finish --lite skips verifyCandidate, runs only matching checks, forwards lite context, and records verifyLite', () => {
  const f = makeLiteRepo({ withCustomCheck: true });
  const { res, tree } = f.createTree('admin copy', ['--lite']);
  assert.equal(res.status, 0, res.stderr);
  writeFileSync(join(tree, 'apps/admin/src/locales/zh.json'), '{\n  "save": "保存"\n}\n');

  const finish = f.run(tree, ['finish', '--lite', '--no-wait', '--message', 'copy(admin): translate save button']);
  assert.equal(finish.status, 0, finish.stderr);
  assert.equal(existsSync(tree), false);
  assert.notEqual(f.remoteTip(), f.baseSha);
  assert.deepEqual(f.readChecks(), ['locale-check']);

  const trace = f.readTrace();
  assert.deepEqual(trace.map((entry) => entry.phase), ['beforeCandidate', 'beforePush', 'afterLand']);
  assert.equal(trace[0].lane, 'lite');
  assert.equal(trace[1].lane, 'lite');
  assert.equal(trace[2].lane, 'lite');
  assert.deepEqual(trace[1].lite.files, ['apps/admin/src/locales/zh.json']);
  assert.equal(trace[1].lite.fileCount, 1);
  assert.deepEqual(trace[1].lite.checks, ['locale-check']);

  const metrics = reportFinishMetrics(f.stateDir);
  assert.equal(metrics.phases.verifyLite.count, 1);
  assert.equal(metrics.phases.verifyCandidate, undefined);
});

test('finish --lite fails closed when a lite check fails or mutates the worktree', () => {
  const failing = makeLiteRepo({ withCustomCheck: true, checkBehavior: 'fail' });
  const first = failing.createTree('failing check', ['--lite']);
  writeFileSync(join(first.tree, 'apps/admin/src/locales/zh.json'), '{\n  "save": "保存"\n}\n');
  const failRes = failing.run(first.tree, ['finish', '--lite', '--no-wait', '--message', 'copy']);
  assert.equal(failRes.status, 1);
  assert.equal(failing.remoteTip(), failing.baseSha);
  assert.equal(existsSync(first.tree), true);

  const mutating = makeLiteRepo({ withCustomCheck: true, checkBehavior: 'mutate' });
  const second = mutating.createTree('mutating check', ['--lite']);
  writeFileSync(join(second.tree, 'apps/admin/src/locales/zh.json'), '{\n  "save": "保存"\n}\n');
  const mutateRes = mutating.run(second.tree, ['finish', '--lite', '--no-wait', '--message', 'copy']);
  assert.equal(mutateRes.status, 1);
  assert.match(mutateRes.stderr, /changed HEAD, worktree cleanliness, or kit pin/);
  assert.equal(mutating.remoteTip(), mutating.baseSha);
  assert.equal(existsSync(second.tree), true);
});

test('finish --lite rejects ineligible diffs and ignores candidate self-relaxation of project.config.json', () => {
  const cases = [
    ['outside allowPaths', {}, (tree) => {
      writeFileSync(join(tree, 'src/app.js'), 'export const ok = false;\n');
    }, /not in worktrees\.lite\.allowPaths/],
    ['denyPaths overrides broad allowPaths', { allowPaths: ['**'] }, (tree) => {
      writeFileSync(join(tree, 'package.json'), '{"name":"x"}\n');
      git(tree, ['add', 'package.json']);
    }, /denyPaths|not allowed/],
    ['candidate cannot relax project.config.json', {}, (tree) => {
      const cfgPath = join(tree, '.vibe-coding/project.config.json');
      const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
      cfg.worktrees.lite.allowPaths = ['**'];
      writeFileSync(cfgPath, `${JSON.stringify(cfg, null, 2)}\n`);
      writeFileSync(join(tree, 'src/app.js'), 'export const ok = false;\n');
    }, /(?=.*governance path forbidden)(?=.*not in worktrees\.lite\.allowPaths)/s],
    ['exceeds maxFiles', { maxFiles: 1 }, (tree) => {
      writeFileSync(join(tree, 'apps/admin/src/locales/zh.json'), '{\n  "save": "保存"\n}\n');
      writeFileSync(join(tree, 'docs/guide.md'), '# Guide\n\nUpdated text.\n');
    }, /maxFiles/],
    ['exceeds maxChangedLines', { maxChangedLines: 2 }, (tree) => {
      writeFileSync(join(tree, 'docs/guide.md'), '# Guide\n\nOne\nTwo\nThree\nFour\n');
    }, /maxChangedLines/],
    ['exceeds maxDiffBytes', { maxDiffBytes: 200 }, (tree) => {
      writeFileSync(join(tree, 'docs/guide.md'), `# Guide\n\n${'a'.repeat(250)}\n`);
    }, /maxDiffBytes/],
    ['disallowed add', { allowAdd: false }, (tree) => {
      writeFileSync(join(tree, 'docs/new.md'), 'hello\n');
    }, /file addition not allowed/],
    ['disallowed delete', { allowDelete: false }, (tree) => {
      unlinkSync(join(tree, 'docs/guide.md'));
    }, /file deletion not allowed/],
    ['disallowed rename', { allowRename: false }, (tree) => {
      git(tree, ['mv', 'docs/guide.md', 'docs/renamed.md']);
    }, /file rename not allowed/],
    ['disallowed binary', { allowBinary: false }, (tree) => {
      writeFileSync(join(tree, 'docs/guide.md'), Buffer.from([0, 1, 2, 3]));
    }, /binary file change not allowed/],
    ['disallowed mode change', {}, (tree) => {
      chmodSync(join(tree, 'docs/guide.md'), 0o755);
      git(tree, ['update-index', '--chmod=+x', 'docs/guide.md']);
    }, /file mode change/],
    ['empty diff', {}, () => {}, /no changes relative to base/],
  ];

  for (const [label, liteOverrides, mutate, expectedPattern] of cases) {
    const f = makeLiteRepo({ lite: liteOverrides });
    const { res, tree } = f.createTree(label, ['--lite']);
    assert.equal(res.status, 0, `${label}: ${res.stderr}`);
    mutate(tree);
    const finish = f.run(tree, ['finish', '--lite', '--no-wait', '--message', label]);
    assert.equal(finish.status, 1, `${label}: expected rejection`);
    assert.match(finish.stderr, expectedPattern, label);
    assert.equal(f.remoteTip(), f.baseSha, label);
    assert.equal(existsSync(tree), true, label);
  }
});

test('finish --lite rejects governance hard-deny paths even when allowPaths is ["**"] and denyPaths is []', () => {
  const f = makeLiteRepo({
    adapterPath: 'custom-adapter.mjs',
    lite: { allowPaths: ['**'], denyPaths: [], allowAdd: true },
  });
  for (const relPath of [
    '.github/workflows/ci.yml',
    '.claude/settings.json',
    'custom-adapter.mjs',
  ]) {
    const { res, tree } = f.createTree(`deny-${relPath}`, ['--lite']);
    assert.equal(res.status, 0, res.stderr);
    const full = join(tree, relPath);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, 'blocked\n');
    const finish = f.run(tree, ['finish', '--lite', '--no-wait', '--message', 'gov']);
    assert.equal(finish.status, 1, relPath);
    assert.match(finish.stderr, /governance path forbidden/, relPath);
    assert.equal(f.remoteTip(), f.baseSha, relPath);
  }
});

test('finish --lite rejects merge commits on the branch', () => {
  const f = makeLiteRepo();
  const { res, tree } = f.createTree('merge branch', ['--lite']);
  assert.equal(res.status, 0, res.stderr);
  git(tree, ['checkout', '-b', 'side']);
  writeFileSync(join(tree, 'docs/guide.md'), '# Guide\n\nSide edit.\n');
  commit(tree, 'side edit');
  git(tree, ['checkout', '-']);
  git(tree, ['merge', '--no-ff', '-m', 'merge side', 'side']);
  const finish = f.run(tree, ['finish', '--lite', '--no-wait', '--message', 'merge']);
  assert.equal(finish.status, 1);
  assert.match(finish.stderr, /merge commits/);
  assert.equal(f.remoteTip(), f.baseSha);
  assert.equal(existsSync(tree), true);
});

test('plain finish escalates a --lite worktree by running verifyCandidate and provisioning nodeDeps', () => {
  const f = makeLiteRepo({ withLockfile: true });
  const { res, tree } = f.createTree('escalate', ['--lite']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(existsSync(f.depsMarker), false);
  writeFileSync(join(tree, 'src/app.js'), 'export const ok = "escalated";\n');

  const finish = f.run(tree, ['finish', '--no-wait', '--message', 'feat: full finish']);
  assert.equal(finish.status, 0, finish.stderr);
  assert.equal(existsSync(f.depsMarker), true);
  assert.equal(existsSync(tree), false);
  const trace = f.readTrace();
  assert.deepEqual(trace.map((entry) => entry.phase), ['beforeCandidate', 'verifyCandidate', 'beforePush', 'afterLand']);
  assert.equal(trace[2].lane, null);
  assert.equal(trace[2].lite, null);
});

test('finish --lite bypasses occupied verificationSlots and replans cleanly when remote moves', () => {
  const stateDir = join(makeProject().root, 'state');
  const f = makeLiteRepo({
    withCustomCheck: true,
    checkBehavior: 'move-remote-once',
    extraWorktrees: { verifyOutsideLock: true, verificationSlots: 1, stateDir },
  });
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const holder = acquireResourcesSync(realpathSync(stateDir), { candidate: 1 }, { candidate: 1 }, { timeoutMs: 0 });
  try {
    const { res, tree } = f.createTree('outside lite', ['--lite']);
    assert.equal(res.status, 0, res.stderr);
    writeFileSync(join(tree, 'apps/admin/src/locales/zh.json'), '{\n  "save": "保存"\n}\n');
    const finish = f.run(tree, ['finish', '--lite', '--no-wait', '--message', 'copy(admin): update']);
    assert.equal(finish.status, 0, finish.stderr);
    assert.equal(existsSync(tree), false);
    assert.deepEqual(f.readChecks(), ['locale-check', 'locale-check']);
  } finally {
    holder.release();
  }
});

test('lite-check --json inspects committed, staged, unstaged, and untracked changes', () => {
  const f = makeLiteRepo({ withCustomCheck: true });
  const { res, tree } = f.createTree('check cmd', ['--lite']);
  assert.equal(res.status, 0, res.stderr);

  writeFileSync(join(tree, 'apps/admin/src/locales/zh.json'), '{\n  "save": "保存"\n}\n');
  const eligible = f.run(tree, ['lite-check', '--json']);
  assert.equal(eligible.status, 0, eligible.stderr);
  const okJson = JSON.parse(eligible.stdout);
  assert.equal(okJson.eligible, true);
  assert.deepEqual(okJson.files, ['apps/admin/src/locales/zh.json']);
  assert.deepEqual(okJson.matchingChecks, ['locale-check']);

  writeFileSync(join(tree, 'apps/admin/src/locales/new.json'), '{}\n');
  const untracked = f.run(tree, ['lite-check', '--json']);
  assert.equal(untracked.status, 1);
  const badJson = JSON.parse(untracked.stdout);
  assert.equal(badJson.eligible, false);
  assert.ok(badJson.reasons.some((reason) => /file addition not allowed/.test(reason)));
});
