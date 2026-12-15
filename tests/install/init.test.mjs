import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import { cleanupTempDirs } from '../support/temp-dirs.mjs';
import { commit, git, makeProject } from '../support/submodule-fixture.mjs';

const cliPath = new URL('../../cli.mjs', import.meta.url);
const cliFilePath = fileURLToPath(cliPath);
after(cleanupTempDirs);

function cli(args) {
  return spawnSync(process.execPath, [cliFilePath, ...args], { encoding: 'utf8' });
}

function freshRegisteredProject() {
  const fixture = makeProject();
  const commonSkills = fileURLToPath(new URL('../../skills', import.meta.url));
  for (const entry of readdirSync(commonSkills, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(fixture.source, 'skills', entry.name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.fixture'), 'synthetic skill name for init coverage\n');
  }
  commit(fixture.source, 'seed synthetic skill source names');
  const skillTree = git(fixture.source, ['rev-parse', 'HEAD']).stdout.trim();
  git(fixture.project, ['-C', '.vibe-coding/kit', 'fetch', 'origin', skillTree]);
  git(fixture.project, ['-C', '.vibe-coding/kit', 'checkout', '--detach', skillTree]);
  commit(fixture.project, 'pin synthetic skill source names');
  unlinkSync(join(fixture.project, '.vibe-coding/project.config.json'));
  commit(fixture.project, 'remove initial fixture config');
  return fixture;
}

test('init check is read-only, init creates minimal files, and reruns are idempotent', () => {
  const fixture = freshRegisteredProject();
  const args = [
    'init', '--project-root', fixture.project,
    '--url', pathToFileURL(fixture.source).href,
    '--identity-name', 'Fixture User',
    '--identity-email', 'fixture@example.invalid',
  ];
  const check = cli([...args, '--check']);
  assert.equal(check.status, 1);
  assert.equal(existsSync(join(fixture.project, '.vibe-coding/project.config.json')), false);
  assert.equal(existsSync(join(fixture.project, '.gitignore')), false);
  assert.equal(existsSync(join(fixture.project, '.nvmrc')), false);
  assert.match(check.stdout, /create .*\.nvmrc/);
  assert.equal(existsSync(join(fixture.project, 'package.json')), false);

  const initialized = cli(args);
  assert.equal(initialized.status, 0, initialized.stderr || initialized.stdout);
  assert.equal(readFileSync(join(fixture.project, '.nvmrc'), 'utf8'), '26\n');
  const config = JSON.parse(readFileSync(join(fixture.project, '.vibe-coding/project.config.json'), 'utf8'));
  assert.equal(config.identity.email, 'fixture@example.invalid');
  assert.equal(config.skills.mirrorPolicy, 'local');
  const gitignore = readFileSync(join(fixture.project, '.gitignore'), 'utf8');
  assert.match(gitignore, /BEGIN vibe-coding-kit local skill mirrors[\s\S]*\/.agents\/skills\/[\s\S]*\/.claude\/skills\/[\s\S]*END vibe-coding-kit local skill mirrors/);
  const checkIgnored = (path) => git(fixture.project, ['check-ignore', '-q', path], { allowFailure: true }).status === 0;
  assert.equal(checkIgnored('.agents/skills/example/SKILL.md'), true);
  assert.equal(checkIgnored('.claude/skills/example/SKILL.md'), true);
  assert.equal(checkIgnored('.vibe-coding/skills/example/SKILL.md'), false);
  assert.equal(checkIgnored('AGENTS.md'), false);
  assert.equal(checkIgnored('CLAUDE.md'), false);
  assert.equal(existsSync(join(fixture.project, 'engineering/automation/vibe-coding/bootstrap.mjs')), true);
  assert.equal(existsSync(join(fixture.project, 'package.json')), false);
  assert.ok(Object.keys(config.skills.skills).length > 0);
  assert.ok(Object.entries(config.skills.skills).every(([name, skill]) => skill.mode === 'replace' && skill.replaces === name && skill.rationale));
  const skill = Object.keys(config.skills.skills)[0];
  assert.equal(readFileSync(join(fixture.project, '.vibe-coding/skills', skill, 'SKILL.md'), 'utf8'), readFileSync(fileURLToPath(new URL(`../../skills/${skill}/SKILL.md`, import.meta.url)), 'utf8'));
  assert.match(readFileSync(join(fixture.project, '.agents/skills', skill, 'SKILL.md'), 'utf8'), new RegExp(`Source: \\.vibe-coding/skills/${skill}/SKILL\\.md`));
  assert.equal(cli(['skills', 'check', '--project-root', fixture.project]).status, 0);
  assert.equal(cli([...args, '--check']).status, 0);
  assert.equal(cli(args).status, 0);
  unlinkSync(join(fixture.project, '.nvmrc'));
  assert.equal(cli([...args, '--check']).status, 0);
  assert.equal(cli(args).status, 0);
  assert.equal(existsSync(join(fixture.project, '.nvmrc')), false);
  const sourcePath = join(fixture.project, '.vibe-coding/skills', skill, 'SKILL.md');
  writeFileSync(sourcePath, `${readFileSync(sourcePath, 'utf8')}\nLocal snapshot marker\n`);
  const synchronized = cli(['skills', 'sync', '--project-root', fixture.project]);
  assert.equal(synchronized.status, 0, synchronized.stderr || synchronized.stdout);
  for (const tool of ['.agents', '.claude']) {
    assert.match(readFileSync(join(fixture.project, tool, 'skills', skill, 'SKILL.md'), 'utf8'), /Local snapshot marker/);
  }
  assert.equal(git(fixture.project, ['-C', '.vibe-coding/kit', 'status', '--porcelain']).stdout.trim(), '');
});

test('init reports and preserves existing project files that differ from templates', () => {
  const fixture = freshRegisteredProject();
  const adapter = join(fixture.project, 'engineering/automation/vibe-coding/project-adapter.mjs');
  mkdirSync(join(fixture.project, 'engineering/automation/vibe-coding'), { recursive: true });
  writeFileSync(adapter, 'export const localAdapter = true;\n');
  const result = cli([
    'init', '--project-root', fixture.project,
    '--url', pathToFileURL(fixture.source).href,
    '--identity-name', 'Fixture User',
    '--identity-email', 'fixture@example.invalid',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /conflict .*project-adapter\.mjs/);
  assert.equal(readFileSync(adapter, 'utf8'), 'export const localAdapter = true;\n');
  assert.equal(existsSync(join(fixture.project, '.vibe-coding/project.config.json')), false);
});

test('init merges runtime scripts into an existing JavaScript package without replacing its scripts', () => {
  const fixture = freshRegisteredProject();
  const packagePath = join(fixture.project, 'package.json');
  writeFileSync(packagePath, `${JSON.stringify({ name: 'consumer-app', scripts: { test: 'node app-test.mjs' }, dependencies: { example: '1.0.0' } }, null, 2)}\n`);
  const result = cli([
    'init', '--project-root', fixture.project,
    '--url', pathToFileURL(fixture.source).href,
    '--identity-name', 'Fixture User',
    '--identity-email', 'fixture@example.invalid',
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'));
  assert.equal(packageJson.name, 'consumer-app');
  assert.equal(packageJson.scripts.test, 'node app-test.mjs');
  assert.equal(packageJson.scripts['worktree:begin'], 'node engineering/automation/vibe-coding/bootstrap.mjs worktree begin');
  assert.equal(packageJson.scripts['skills:sync'], 'node engineering/automation/vibe-coding/bootstrap.mjs skills sync');
  assert.equal(packageJson.scripts['worktree:status'], 'node engineering/automation/vibe-coding/bootstrap.mjs worktree status');
  assert.equal(packageJson.scripts['worktree:cleanup'], 'node engineering/automation/vibe-coding/bootstrap.mjs worktree cleanup');
  assert.equal(packageJson.scripts['worktree:sync-primary'], 'node engineering/automation/vibe-coding/bootstrap.mjs worktree sync-primary');
  assert.deepEqual(packageJson.dependencies, { example: '1.0.0' });
});

test('init merges only its managed mirror ignore block and preserves existing ignore bytes', () => {
  const fixture = freshRegisteredProject();
  const ignorePath = join(fixture.project, '.gitignore');
  const original = '# consumer ignore rules\nnode_modules/\nlocal-output/\n';
  writeFileSync(ignorePath, original);
  const args = [
    'init', '--project-root', fixture.project,
    '--url', pathToFileURL(fixture.source).href,
    '--identity-name', 'Fixture User',
    '--identity-email', 'fixture@example.invalid',
  ];
  const result = cli(args);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const merged = readFileSync(ignorePath, 'utf8');
  assert.ok(merged.startsWith(original));
  assert.equal((merged.match(/BEGIN vibe-coding-kit local skill mirrors/g) || []).length, 1);
  assert.match(merged, /node_modules\//);
  assert.match(merged, /local-output\//);
  assert.equal(cli([...args, '--check']).status, 0);
  assert.equal(cli(args).status, 0);
  assert.equal(readFileSync(ignorePath, 'utf8'), merged);
});

test('init tracked mirror policy omits its managed ignore block and records the policy', () => {
  const fixture = freshRegisteredProject();
  const result = cli([
    'init', '--project-root', fixture.project,
    '--url', pathToFileURL(fixture.source).href,
    '--identity-name', 'Fixture User',
    '--identity-email', 'fixture@example.invalid',
    '--mirror-policy', 'tracked',
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const config = JSON.parse(readFileSync(join(fixture.project, '.vibe-coding/project.config.json'), 'utf8'));
  assert.equal(config.skills.mirrorPolicy, 'tracked');
  assert.equal(existsSync(join(fixture.project, '.gitignore')), false);
  assert.notEqual(git(fixture.project, ['check-ignore', '-q', '.agents/skills/example/SKILL.md'], { allowFailure: true }).status, 0);
});

test('root worktree command checks and prepares the configured kit before dispatch', () => {
  const fixture = makeProject();
  const result = cli(['worktree', 'status', '--project-root', fixture.project]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /primary|worktree|branch/iu);
});

function enableFixtureOnboarding(fixture) {
  const sourceDelivery = join(fixture.source, 'src/delivery');
  mkdirSync(sourceDelivery, { recursive: true });
  writeFileSync(join(fixture.source, 'cli.mjs'), `console.log('--identity-name --onboarding delivery setup');\n`);
  writeFileSync(join(sourceDelivery, 'index.mjs'), `import { writeFileSync } from 'node:fs'; import { join } from 'node:path';
    export async function run(root, action, options) {
      if (action !== 'setup') throw Error('wrong action');
      if (!options.check) writeFileSync(join(root, 'fixture-onboarding.json'), JSON.stringify(options));
      return { ok: true, action, options };
    }\n`);
  commit(fixture.source, 'seed compatible onboarding fixture');
  const ref = git(fixture.source, ['rev-parse', 'HEAD']).stdout.trim();
  // Fetch the source branch so both the prior pin and its new descendant remain reachable.
  git(fixture.project, ['-C', '.vibe-coding/kit', 'fetch', 'origin', 'main:refs/remotes/origin/main']);
  git(fixture.project, ['-C', '.vibe-coding/kit', 'checkout', '--detach', ref]);
  git(fixture.project, ['add', '--', '.vibe-coding/kit']);
}

test('init uses the pinned onboarding implementation, previews safely, and skips on repeat by default', () => {
  const fixture = freshRegisteredProject();
  enableFixtureOnboarding(fixture);
  const args = ['init', '--project-root', fixture.project, '--url', pathToFileURL(fixture.source).href, '--identity-name', 'Fixture User', '--identity-email', 'fixture@example.invalid'];
  const preview = cli([...args, '--onboarding', 'rapid', '--check']);
  assert.equal(preview.status, 1);
  assert.match(preview.stdout, /Would request delivery setup profile rapid/);
  assert.equal(existsSync(join(fixture.project, 'fixture-onboarding.json')), false);
  const initialized = cli([...args, '--onboarding', 'rapid']);
  assert.equal(initialized.status, 0, initialized.stderr || initialized.stdout);
  assert.deepEqual(JSON.parse(readFileSync(join(fixture.project, 'fixture-onboarding.json'), 'utf8')), { profile: 'rapid', testing: 'off' });
  unlinkSync(join(fixture.project, 'fixture-onboarding.json'));
  const repeat = cli(args);
  assert.equal(repeat.status, 0, repeat.stderr || repeat.stdout);
  assert.equal(existsSync(join(fixture.project, 'fixture-onboarding.json')), false);
  assert.equal(cli([...args, '--onboarding', 'skip']).status, 0);
  assert.equal(existsSync(join(fixture.project, 'fixture-onboarding.json')), false);
});

test('init rejects an incompatible pinned onboarding revision and invalid profile before writing', () => {
  const fixture = freshRegisteredProject();
  const args = ['init', '--project-root', fixture.project, '--url', pathToFileURL(fixture.source).href, '--identity-name', 'Fixture User', '--identity-email', 'fixture@example.invalid'];
  const old = cli([...args, '--onboarding', 'rapid']);
  assert.notEqual(old.status, 0);
  assert.match(old.stderr, /pinned Kit revision does not support delivery onboarding/);
  assert.equal(existsSync(join(fixture.project, '.vibe-coding/project.config.json')), false);
  const invalid = cli([...args, '--onboarding', 'other']);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /--onboarding must be/);
  assert.equal(existsSync(join(fixture.project, '.vibe-coding/project.config.json')), false);
});

test('delivery setup rejects unknown options before invoking the setup implementation', () => {
  const fixture = makeProject();
  const result = cli(['delivery', 'setup', '--project-root', fixture.project, '--profile', 'rapid', '--unexpected', 'value']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Usage: cli\.mjs delivery setup/);
});


test('interactive onboarding offer accepts yes and safely skips a blank answer', { skip: process.platform === 'win32' }, () => {
  // A real pseudo-terminal is needed because a pipe does not set isTTY.
  const python = `import os, pty, select, subprocess, sys, time
master, slave = pty.openpty()
child = subprocess.Popen(sys.argv[2:], stdin=slave, stdout=slave, stderr=slave, close_fds=True)
os.close(slave)
output = b''
sent = False
deadline = time.monotonic() + 30
while time.monotonic() < deadline:
    ready, _, _ = select.select([master], [], [], 0.1)
    if ready:
        try: data = os.read(master, 65536)
        except OSError: break
        if not data: break
        output += data
        if not sent and '开始可选配置吗？'.encode() in output:
            os.write(master, sys.argv[1].encode() + b'\\n')
            sent = True
    if child.poll() is not None and not ready: break
if child.poll() is None:
    try: child.wait(timeout=2)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait()
        sys.stdout.buffer.write(output)
        sys.exit(124)
os.close(master)
sys.stdout.buffer.write(output)
sys.exit(child.wait())`;
  for (const { answer, profile } of [{ answer: '' }, { answer: 'y' }, { answer: '', profile: 'rapid' }]) {
    const fixture = freshRegisteredProject();
    enableFixtureOnboarding(fixture);
    const args = ['init', '--project-root', fixture.project, '--url', pathToFileURL(fixture.source).href, '--identity-name', 'Fixture User', '--identity-email', 'fixture@example.invalid'];
    if (profile) args.push('--onboarding', profile);
    const result = spawnSync('python3', ['-c', python, answer, process.execPath, cliFilePath, ...args], { encoding: 'utf8', timeout: 40000 });
    assert.equal(result.status, 0, result.error?.message || result.stdout || result.stderr);
    assert.equal((result.stdout.match(/开始可选配置吗？/g) || []).length, profile ? 0 : 1);
    const marker = join(fixture.project, 'fixture-onboarding.json');
    assert.equal(existsSync(marker), answer === 'y' || !!profile);
    if (profile) assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')), { profile });
    else if (answer === 'y') assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')), {});
    else assert.match(result.stdout, /已跳过可选配置/);
  }
});

test('first init preserves existing Node runtime authorities', () => {
  const cases = [
    ['.nvmrc', '22\n'],
    ['.node-version', '24.0.0\n'],
    ['.tool-versions', 'python 3.12\nnodejs 22.14.0\n'],
    ['.mise.toml', '[tools]\nnode = "24"\n'],
    ['package.json', JSON.stringify({ name: 'consumer', engines: { node: '>=20' } })],
    ['package.json', JSON.stringify({ name: 'consumer', volta: { node: '22.1.0' } })],
    ['package.json', JSON.stringify({ name: 'consumer', devEngines: { runtime: { name: 'node', version: '>=22' } } })],
  ];
  for (const [name, content] of cases) {
    const fixture = freshRegisteredProject();
    writeFileSync(join(fixture.project, name), content);
    const args = ['init', '--project-root', fixture.project, '--url', pathToFileURL(fixture.source).href,
      '--identity-name', 'Fixture User', '--identity-email', 'fixture@example.invalid'];
    const preview = cli([...args, '--check']);
    assert.equal(preview.status, 1, preview.stderr || preview.stdout);
    if (name !== '.nvmrc') assert.equal(existsSync(join(fixture.project, '.nvmrc')), false, name);
    const result = cli(args);
    assert.equal(result.status, 0, `${name}: ${result.stderr || result.stdout}`);
    if (name === '.nvmrc') assert.equal(readFileSync(join(fixture.project, name), 'utf8'), content);
    else assert.equal(existsSync(join(fixture.project, '.nvmrc')), false, name);
    if (name === 'package.json') {
      const original = JSON.parse(content);
      const actual = JSON.parse(readFileSync(join(fixture.project, name), 'utf8'));
      for (const key of ['engines', 'volta', 'devEngines']) if (original[key]) assert.deepEqual(actual[key], original[key]);
    } else assert.equal(readFileSync(join(fixture.project, name), 'utf8'), content);
  }
});

test('unrelated tool versions do not suppress the Node default', () => {
  const fixture = freshRegisteredProject();
  writeFileSync(join(fixture.project, '.tool-versions'), 'python 3.12\n');
  const result = cli(['init', '--project-root', fixture.project, '--url', pathToFileURL(fixture.source).href,
    '--identity-name', 'Fixture User', '--identity-email', 'fixture@example.invalid']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(readFileSync(join(fixture.project, '.nvmrc'), 'utf8'), '26\n');
  assert.equal(readFileSync(join(fixture.project, '.tool-versions'), 'utf8'), 'python 3.12\n');
});

test('symlinked Node version authority is preserved without following it', { skip: process.platform === 'win32' }, () => {
  const fixture = freshRegisteredProject();
  symlinkSync('/nonexistent-outside-version', join(fixture.project, '.nvmrc'));
  const result = cli(['init', '--project-root', fixture.project, '--url', pathToFileURL(fixture.source).href,
    '--identity-name', 'Fixture User', '--identity-email', 'fixture@example.invalid']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(existsSync(join(fixture.project, '.nvmrc')), false);
  assert.equal(readlinkSync(join(fixture.project, '.nvmrc')), '/nonexistent-outside-version');
});

test('repeating init preserves explicit reduced bundle and project snapshots', () => {
  const fixture = freshRegisteredProject();
  const args = ['init', '--project-root', fixture.project, '--url', pathToFileURL(fixture.source).href,
    '--identity-name', 'Fixture User', '--identity-email', 'fixture@example.invalid'];
  const configPath = join(fixture.project, '.vibe-coding/project.config.json');
  const first = cli([...args, '--skill-bundles', 'core']);
  assert.equal(first.status, 0, first.stderr || first.stdout);
  const before = readFileSync(configPath, 'utf8');
  const decisions = JSON.parse(before).skills.skills;
  assert.equal(decisions['client-routing-and-deeplink'].mode, 'exclude');
  const snapshot = join(fixture.project, '.vibe-coding/skills/test-gate-router/SKILL.md');
  const original = readFileSync(snapshot, 'utf8');
  for (const extra of [[], ['--skill-bundles', 'core']]) {
    const repeat = cli([...args, ...extra]);
    assert.equal(repeat.status, 0, repeat.stderr || repeat.stdout);
    assert.equal(readFileSync(configPath, 'utf8'), before);
    assert.equal(readFileSync(snapshot, 'utf8'), original);
  }
});
