import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test, { after } from 'node:test';
import { cleanupTempDirs, mkdtempTracked } from '../support/temp-dirs.mjs';
after(cleanupTempDirs);
import { fakeGhEnvironment } from '../support/fake-gh.mjs';
import { isolatedFixtureGitEnv, withFixtureCommitIdentity } from '../support/isolated-git-env.mjs';
import { samePathIdentity } from '../../src/lib/path-identity.mjs';
import {
  DEFAULT_SECRET_LOCAL_PATH,
  planSecrets,
  createSecretRepository,
  verifySecretRepository,
  checkSecretRepository,
  prepareSecretRepository,
} from '../../src/secrets-setup.mjs';

const fixtureEnv = isolatedFixtureGitEnv();
const git = (cwd, ...args) => assert.equal(spawnSync('git', withFixtureCommitIdentity(args), { cwd, env: fixtureEnv }).status, 0);

test('plans a private flat GitHub repository and local secret-key/ path and refuses an occupied destination', () => {
  const tmp = mkdtempTracked('kit-secret-plan-');
  const root = join(tmp, 'local'); mkdirSync(root);
  git(root, 'init'); git(root, 'remote', 'add', 'origin', 'git@github.com:ExampleOrg/my-app.git');
  const plan = planSecrets(root, 'github');
  assert.deepEqual(plan, { method: 'github', repository: 'ExampleOrg/my-app-secret-key', localPath: DEFAULT_SECRET_LOCAL_PATH });
  mkdirSync(join(root, 'secret-key'));
  assert.throws(() => planSecrets(root, 'github'), /already exists/);
  assert.deepEqual(planSecrets(root, 'vault'), { method: 'vault', status: 'not-provisioned' });
  assert.throws(() => planSecrets(root, 'unknown'), /github or vault/);
});

test('creates only private GitHub repository, verifies independent git checkout, and supports legacy sibling paths', () => {
  const tmp = mkdtempTracked("kit-secret-create-' space-");
  const root = join(tmp, 'app'); mkdirSync(root);
  const log = join(tmp, 'calls');
  const old = { ...process.env };
  Object.assign(process.env, fakeGhEnvironment(tmp, { log }));
  try {
    const plan = { method: 'github', repository: 'owner/app-secret-key', localPath: 'secret-key' };
    createSecretRepository(root, plan);
    const clone = join(root, 'secret-key');
    assert.ok(existsSync(clone));
    assert.throws(() => verifySecretRepository(root, plan), /not an independent Git checkout/);
    git(clone, 'init');
    git(clone, 'remote', 'add', 'origin', 'https://github.com/owner/app-secret-key.git');
    for (const remote of ['https://github.com/owner/app-secret-key.git', 'git@github.com:owner/app-secret-key.git', 'ssh://git@github.com/owner/app-secret-key.git']) {
      git(clone, 'remote', 'set-url', 'origin', remote);
      assert.doesNotThrow(() => verifySecretRepository(root, plan), remote);
    }
    git(clone, 'remote', 'set-url', 'origin', 'https://github.com/other/app-secret-key.git');
    assert.throws(() => verifySecretRepository(root, plan), /does not match/);
    assert.match(readFileSync(log, 'utf8'), /repo create owner\/app-secret-key --private/);
    assert.throws(() => createSecretRepository(root, plan), /already exists/);

    const legacySibling = join(tmp, 'legacy-secret-key');
    mkdirSync(legacySibling);
    git(legacySibling, 'init');
    git(legacySibling, 'remote', 'add', 'origin', 'https://github.com/owner/legacy-secret-key.git');
    assert.doesNotThrow(() => verifySecretRepository(root, { method: 'github', repository: 'owner/legacy-secret-key', localPath: '../legacy-secret-key' }));

    process.env.TEST_VISIBILITY = 'public';
    assert.throws(() => createSecretRepository(root, { ...plan, repository: 'owner/other-secret-key', localPath: '../other-secret-key' }), /visibility public/);
    assert.equal(existsSync(join(tmp, 'other-secret-key')), false);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
    Object.assign(process.env, old);
  }
});

test('prepareSecretRepository and checkSecretRepository enforce gitignore and resolve primary root from worktrees', () => {
  const tmp = mkdtempTracked('kit-secret-prepare-');
  const proj = join(tmp, 'proj');
  mkdirSync(join(proj, '.vibe-coding'), { recursive: true });
  git(proj, 'init', '-b', 'main');
  writeFileSync(join(proj, '.vibe-coding/project.config.json'), `${JSON.stringify({
    schemaVersion: 1,
    kit: { path: '.vibe-coding/kit', url: 'https://example.invalid/kit.git' },
    adapter: 'engineering/automation/vibe-coding/project-adapter.mjs',
    identity: { name: 'Test User', email: 'test@example.invalid' },
    secrets: { method: 'github', repository: 'owner/proj-secret-key', localPath: 'secret-key' },
  }, null, 2)}\n`);
  git(proj, 'add', '.vibe-coding/project.config.json');
  git(proj, 'commit', '-m', 'init config');

  const old = { ...process.env };
  Object.assign(process.env, fakeGhEnvironment(tmp, { cloneGit: true }));
  try {
    assert.throws(() => checkSecretRepository(proj), /not ignored by Git/);
    assert.throws(() => prepareSecretRepository(proj), /not ignored by Git/);
    assert.equal(existsSync(join(proj, 'secret-key')), false);

    writeFileSync(join(proj, '.gitignore'), '/secret-key/\n');
    git(proj, 'add', '.gitignore');
    git(proj, 'commit', '-m', 'ignore secret-key');

    const prepared = prepareSecretRepository(proj);
    assert.equal(prepared.configured, true);
    assert.equal(prepared.cloned, true);
    assert.equal(samePathIdentity(prepared.target, join(realpathSync(proj), 'secret-key')), true);
    assert.ok(existsSync(join(proj, 'secret-key/.git')));

    const second = prepareSecretRepository(proj);
    assert.equal(second.cloned, false);

    const wt = join(tmp, 'wt-feature');
    git(proj, 'worktree', 'add', '-b', 'feat', wt);
    const fromWt = checkSecretRepository(wt);
    assert.equal(samePathIdentity(fromWt.target, join(realpathSync(proj), 'secret-key')), true);
    assert.equal(existsSync(join(wt, 'secret-key')), false);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
    Object.assign(process.env, old);
  }
});
