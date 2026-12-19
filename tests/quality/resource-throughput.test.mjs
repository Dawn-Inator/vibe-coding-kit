import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { fixtureGitIdentityArgs, isolatedFixtureGitEnv } from '../support/isolated-git-env.mjs';
import { cleanupTempDirs, mkdtempTracked } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);
const worker = fileURLToPath(new URL('../support/resource-throughput-worker.mjs', import.meta.url));
const run = promisify(execFile);

// Real Go test processes must rendezvous in independent lanes. This proves
// overlap without imposing any speed requirement on a shared CI machine.
const source = `package fixture

import (
  "os"
  "path/filepath"
  "testing"
  "time"
)

func TestWork(t *testing.T) {
  if os.Getenv("MODE") == "parallel" {
    lane := os.Getenv("LANE")
    peer := map[string]string{"compile": "contract", "contract": "compile"}[lane]
    path := func(name string) string { return filepath.Join(os.Getenv("PROBE"), name+".started") }
    if err := os.WriteFile(path(lane), nil, 0600); err != nil { t.Fatal(err) }
    limit := time.Now().Add(45 * time.Second)
    for {
      if _, err := os.Stat(path(peer)); err == nil { break }
      if time.Now().After(limit) { t.Fatal("other lane never entered") }
      time.Sleep(10 * time.Millisecond)
    }
  }
  if os.Getenv("JOB") == "fail" { t.Fatal("intentional fixture failure") }
}
`;

test('linked worktrees admit independent Go tests, serialize conflicts and recover failed slots', async t => {
  const root = realpathSync(mkdtempTracked('kit-resource-throughput-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const env = isolatedFixtureGitEnv({
    ...process.env, GOWORK: 'off', GOENV: 'off', GOPROXY: 'off', GOFLAGS: '',
    GOTOOLCHAIN: 'local', CGO_ENABLED: '0', JOB: 'warmup', MODE: 'warmup',
  });
  const git = (...args) => execFileSync('git', [...fixtureGitIdentityArgs(), ...args],
    { cwd: repo, env, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'go.mod'), 'module example.org/work\n\ngo 1.22\n');
  writeFileSync(join(repo, 'work_test.go'), source);
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const lanes = ['compile', 'compile', 'contract', 'contract'];
  const dirs = lanes.map((_, index) => {
    const dir = join(root, String(index));
    git('worktree', 'add', '-q', '--detach', dir, 'HEAD');
    return dir;
  });
  execFileSync('go', ['test', '-count=1', '.'], { cwd: repo, env, stdio: 'pipe', timeout: 120000 });

  async function job(mode, id, index) {
    const { stdout } = await run(process.execPath, [worker, mode, id, lanes[index], join(root, mode)],
      { cwd: dirs[index], env, timeout: 225000 });
    const row = JSON.parse(stdout);
    assert.equal(row.common, realpathSync(join(repo, '.git')));
    assert.equal(row.id, id);
    assert.equal(row.lane, lanes[index]);
    assert.ok(Number.isSafeInteger(row.waitMs) && row.waitMs >= 0);
    return row;
  }

  for (const mode of ['serial', 'parallel']) {
    mkdirSync(join(root, mode));
    const start = performance.now();
    const results = await Promise.allSettled(dirs.map((_, i) => job(mode, String(i), i)));
    const elapsed = performance.now() - start;
    const rows = results.map(result => {
      if (result.status === 'rejected') throw result.reason;
      assert.equal(result.value.status, 0, result.value.output);
      assert.match(result.value.output, /--- PASS: TestWork/);
      return result.value;
    });
    const waits = rows.map(row => row.waitMs).sort((a, b) => a - b);
    t.diagnostic(JSON.stringify({ mode, completed: rows.length, elapsedMs: Math.round(elapsed),
      jobsPerMinute: +(rows.length * 60000 / elapsed).toFixed(2), queueMs: waits,
      taskMs: rows.map(row => row.runMs) }));
  }

  mkdirSync(join(root, 'recovery'));
  const failure = await job('recovery', 'fail', 0);
  assert.equal(failure.status, 1);
  assert.match(failure.output, /intentional fixture failure/);
  const retry = await job('recovery', 'retry', 1);
  assert.equal(retry.status, 0, retry.output);
});
