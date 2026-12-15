import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { run } from '../../src/build/index.mjs';

function fixture(t, recipe = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'kit-build-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = {
    version: 1,
    project: 'demo',
    recipes: [
      {
        id: 'apk',
        app: 'app',
        channel: 'internal',
        environment: 'dev',
        platform: 'android',
        format: 'apk',
        mode: 'synthetic',
        ...recipe,
      },
    ],
  };
  mkdirSync(path.join(root, '.vibe-coding/delivery/build'), { recursive: true });
  const save = () =>
    writeFileSync(path.join(root, '.vibe-coding/delivery/build/recipes.json'), JSON.stringify(config));
  save();
  return { root, config, save };
}
function git(root, ...args) {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test('synthetic artifacts verify, versions increase and tampering is detected', async (t) => {
  const { root } = fixture(t);
  const first = await run(root, 'build', { recipe: 'apk', revision: 'demo-1' });
  const second = await run(root, 'build', { recipe: 'apk', revision: 'demo-1' });
  assert.equal(first.ok, true);
  assert.equal(first.buildMode, 'synthetic');
  assert.equal(first.artifactId, first.artifact.id);
  assert.equal(first.artifactSha256, first.artifact.sha256);
  assert.equal(first.stages.execution, 'simulated');
  assert.equal(first.stages.admission, 'not-granted');
  assert.equal(second.ok, true);
  assert.equal(first.artifact.buildVersion, 1);
  assert.equal(second.artifact.buildVersion, 2);
  assert.notEqual(first.artifact.id, second.artifact.id);
  assert.equal((await run(root, 'verify', { artifact: first.artifact.id })).ok, true);
  assert.equal(
    (await run(root, 'sign', { artifact: first.artifact.id, execute: 'yes', approve: 'yes' })).ok,
    false,
  );
  writeFileSync(path.join(root, first.artifact.file), 'tampered');
  assert.match((await run(root, 'verify', { artifact: first.artifact.id })).error, /digest mismatch/);
  assert.equal((await run(root, 'verify', { artifact: '../escape' })).ok, false);
});

test('check and invalid synthetic production build do not allocate', async (t) => {
  const f = fixture(t, { environment: 'prod' });
  assert.equal((await run(f.root, 'build', { recipe: 'apk', revision: 'demo-1' })).ok, false);
  f.config.recipes[0].environment = 'dev';
  f.save();
  const preview = await run(f.root, 'build', { recipe: 'apk', revision: 'demo-1', check: true });
  assert.equal(preview.ok, true);
  assert.equal(preview.stages.execution, 'not-run');
  assert.equal(preview.artifactId, undefined);
  assert.equal((await run(f.root, 'build', { recipe: 'apk', revision: 'demo-1' })).artifact.buildVersion, 1);
});

test('command workflow gates, binds recipe, and rejects repeat side effects', async (t) => {
  const build = "require('fs').writeFileSync(process.env.KIT_OUTPUT_FILE,'real-stub')";
  const sign = "require('fs').copyFileSync(process.env.KIT_ARTIFACT_FILE,process.env.KIT_SIGNED_OUTPUT)";
  const upload = "require('fs').appendFileSync('upload-count','1')";
  const f = fixture(t, {
    mode: 'command',
    output: 'out/app.apk',
    signedOutput: 'out/signed.apk',
    identityRef: 'vault:key',
    commands: {
      build: [process.execPath, '-e', build],
      sign: [process.execPath, '-e', sign],
      upload: [process.execPath, '-e', upload],
    },
  });
  writeFileSync(path.join(f.root, '.gitignore'), '.kit-delivery/\nout/\nupload-count\n');
  git(f.root, 'init');
  git(f.root, 'add', '.');
  git(f.root, 'commit', '-m', 'fixture');
  const revision = git(f.root, 'rev-parse', 'HEAD');
  assert.equal((await run(f.root, 'build', { recipe: 'apk', revision })).ok, false);
  const result = await run(f.root, 'build', { recipe: 'apk', revision, execute: 'yes' });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.buildMode, 'command');
  assert.equal(result.stages.execution, 'passed');
  assert.equal(result.stages.admission, 'not-granted');
  assert.equal(result.artifactSha256, result.artifact.sha256);
  const artifact = result.artifact.id;
  assert.equal((await run(f.root, 'upload', { artifact, execute: 'yes', approve: 'yes' })).ok, false);
  assert.equal((await run(f.root, 'sign', { artifact, execute: 'yes' })).ok, false);
  f.config.recipes[0].identityRef = 'vault:other';
  f.save();
  assert.match(
    (await run(f.root, 'sign', { artifact, execute: 'yes', approve: 'yes' })).error,
    /recipe or project mismatch/,
  );
  f.config.recipes[0].identityRef = 'vault:key';
  f.save();
  const signed = await run(f.root, 'sign', { artifact, execute: 'yes', approve: 'yes' });
  assert.equal(signed.ok, true, signed.error);
  assert.equal((await run(f.root, 'sign', { artifact, execute: 'yes', approve: 'yes' })).ok, false);
  assert.equal(
    (await run(f.root, 'upload', { artifact: signed.artifact.id, execute: 'yes', approve: 'yes' })).ok,
    true,
  );
  assert.equal(
    (await run(f.root, 'upload', { artifact: signed.artifact.id, execute: 'yes', approve: 'yes' })).ok,
    false,
  );
  assert.equal(readFileSync(path.join(f.root, 'upload-count'), 'utf8'), '1');
});

test('rejects symlink redirects for configuration and runtime writes', async (t) => {
  const f = fixture(t);
  const outside = mkdtempSync(path.join(tmpdir(), 'kit-build-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  symlinkSync(outside, path.join(f.root, '.kit-delivery'));
  assert.equal((await run(f.root, 'build', { recipe: 'apk', revision: 'demo-1' })).ok, false);
});

test('per-action env separates build from signing and upload credentials', async (t) => {
  const build =
    "if(process.env.KIT_TEST_SIGNING_SECRET||process.env.KIT_TEST_UPLOAD_TOKEN)process.exit(4);require('fs').writeFileSync(process.env.KIT_OUTPUT_FILE,process.env.KIT_TEST_BUILD_SETTING||'missing')";
  const sign =
    "if(process.env.KIT_TEST_SIGNING_SECRET!=='secret'||process.env.KIT_TEST_UPLOAD_TOKEN)process.exit(4);require('fs').copyFileSync(process.env.KIT_ARTIFACT_FILE,process.env.KIT_SIGNED_OUTPUT)";
  const upload =
    "if(process.env.KIT_TEST_UPLOAD_TOKEN!=='token'||process.env.KIT_TEST_SIGNING_SECRET)process.exit(4)";
  const f = fixture(t, {
    mode: 'command',
    output: 'out/app.apk',
    signedOutput: 'out/signed.apk',
    env: {
      build: ['KIT_TEST_BUILD_SETTING'],
      sign: ['KIT_TEST_SIGNING_SECRET'],
      upload: ['KIT_TEST_UPLOAD_TOKEN'],
    },
    commands: {
      build: [process.execPath, '-e', build],
      sign: [process.execPath, '-e', sign],
      upload: [process.execPath, '-e', upload],
    },
  });
  const names = ['KIT_TEST_BUILD_SETTING', 'KIT_TEST_SIGNING_SECRET', 'KIT_TEST_UPLOAD_TOKEN'];
  const old = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  Object.assign(process.env, {
    KIT_TEST_BUILD_SETTING: 'configured',
    KIT_TEST_SIGNING_SECRET: 'secret',
    KIT_TEST_UPLOAD_TOKEN: 'token',
  });
  t.after(() => {
    for (const name of names) {
      if (old[name] === undefined) delete process.env[name];
      else process.env[name] = old[name];
    }
  });
  writeFileSync(path.join(f.root, '.gitignore'), '.kit-delivery/\nout/\n');
  git(f.root, 'init');
  git(f.root, 'add', '.');
  git(f.root, 'commit', '-m', 'fixture');
  const revision = git(f.root, 'rev-parse', 'HEAD');
  const built = await run(f.root, 'build', { recipe: 'apk', revision, execute: 'yes' });
  assert.equal(built.ok, true, built.error);
  assert.equal(readFileSync(path.join(f.root, built.artifact.file), 'utf8'), 'configured');
  const signed = await run(f.root, 'sign', { artifact: built.artifact.id, execute: 'yes', approve: 'yes' });
  assert.equal(signed.ok, true, signed.error);
  const uploaded = await run(f.root, 'upload', { artifact: signed.artifact.id, execute: 'yes', approve: 'yes' });
  assert.equal(uploaded.ok, true, uploaded.error);
  f.config.recipes[0].env.build.push('KIT_TEST_SIGNING_SECRET');
  f.save();
  assert.match((await run(f.root, 'plan', {})).error, /privileged/);
});

test('external authority reserves a number and duplicate claims fail closed', async (t) => {
  const allocator =
    "if(!process.env.KIT_RESERVATION_ID||process.env.KIT_APP!=='app'||process.env.KIT_CHANNEL!=='internal'||!process.env.KIT_BUILD_REVISION)process.exit(2);console.log('42')";
  const build = "require('fs').writeFileSync(process.env.KIT_OUTPUT_FILE,'artifact')";
  const f = fixture(t, {
    mode: 'command',
    output: 'out/app.apk',
    commands: { build: [process.execPath, '-e', build] },
  });
  f.config.allocator = { command: [process.execPath, '-e', allocator], env: [] };
  f.save();
  writeFileSync(path.join(f.root, '.gitignore'), '.kit-delivery/\nout/\n');
  git(f.root, 'init');
  git(f.root, 'add', '.');
  git(f.root, 'commit', '-m', 'fixture');
  const revision = git(f.root, 'rev-parse', 'HEAD');
  const first = await run(f.root, 'build', { recipe: 'apk', revision, execute: 'yes' });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.artifact.buildVersion, 42);
  assert.equal((await run(f.root, 'build', { recipe: 'apk', revision, execute: 'yes' })).ok, false);
  const claim = JSON.parse(
    readFileSync(path.join(f.root, '.kit-delivery/version-claims/app--internal--42.json'), 'utf8'),
  );
  assert.equal(claim.source, 'external');
  assert.equal(claim.revision, revision);
});

test('bad external authority response blocks build', async (t) => {
  const f = fixture(t, {
    mode: 'command',
    output: 'out/app.apk',
    commands: { build: [process.execPath, '-e', 'process.exit(0)'] },
  });
  f.config.allocator = { command: [process.execPath, '-e', "console.log('0')"], env: [] };
  f.save();
  writeFileSync(path.join(f.root, '.gitignore'), '.kit-delivery/\nout/\n');
  git(f.root, 'init');
  git(f.root, 'add', '.');
  git(f.root, 'commit', '-m', 'fixture');
  const result = await run(f.root, 'build', {
    recipe: 'apk',
    revision: git(f.root, 'rev-parse', 'HEAD'),
    execute: 'yes',
  });
  assert.match(result.error, /authority failed/);
});
