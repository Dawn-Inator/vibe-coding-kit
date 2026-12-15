// platform-gate: posix-only
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import { cleanupTempDirs } from '../support/temp-dirs.mjs';
import { commit, git, makeProject } from '../support/submodule-fixture.mjs';
const cliFilePath = fileURLToPath(new URL('../../cli.mjs', import.meta.url));
after(cleanupTempDirs);
function cli(args) { return spawnSync(process.execPath, [cliFilePath, ...args], { encoding: 'utf8' }); }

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

test('interactive onboarding offer accepts yes and safely skips a blank answer', () => {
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

test('symlinked Node version authority is preserved without following it', () => {
  const fixture = freshRegisteredProject();
  symlinkSync('/nonexistent-outside-version', join(fixture.project, '.nvmrc'));
  const result = cli(['init', '--project-root', fixture.project, '--url', pathToFileURL(fixture.source).href,
    '--identity-name', 'Fixture User', '--identity-email', 'fixture@example.invalid']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(existsSync(join(fixture.project, '.nvmrc')), false);
  assert.equal(readlinkSync(join(fixture.project, '.nvmrc')), '/nonexistent-outside-version');
});
