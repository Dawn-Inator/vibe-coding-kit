import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { commit, fixtureEnv, git, makeProject } from '../support/submodule-fixture.mjs';
import { acquireResourcesSync } from '../../src/quality/resource-pool.mjs';
import { reportFinishMetrics } from '../../src/worktrees/finish-metrics.mjs';
import { cleanupTempDirs } from '../support/temp-dirs.mjs';

after(cleanupTempDirs);

const cli = fileURLToPath(new URL('../../src/worktrees/cli.mjs', import.meta.url));

function fixture(scenario) {
  const { root, project } = makeProject();
  const config = join(project, '.vibe-coding/project.config.json');
  const settings = JSON.parse(readFileSync(config, 'utf8'));
  settings.identity = { name: 'Lifecycle CI Agent', email: 'lifecycle-agent@example.com' };
  settings.adapter = 'adapter.mjs';
  settings.worktrees = { verifyOutsideLock: true, stateDir: join(root, 'state') };
  if (scenario === 'pooled') settings.worktrees.verificationSlots = 2;
  if (scenario === 'adaptive') {
    settings.worktrees.verificationSlots = 2;
    settings.worktrees.verificationPressure = { minFreeDiskGiB: 1e15 };
  }
  const clock = join(root, 'clock.mjs');
  const serialized = scenario === 'queued' || scenario === 'overrun';
  if (serialized) {
    settings.worktrees.serializeVerification = true;
    // Advance only this CLI's hold clock. Simulate 30 minutes (more than
    // the 10-minute hold budget, within the 45-minute queue budget).
    writeFileSync(clock, `
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const { LOCK, TRACE, SCENARIO } = process.env;
const state = dirname(LOCK);
const trigger = SCENARIO === 'queued' ? join(state, 'verification/finish.queue') : TRACE;
const now = Date.now;
let offset = 0;
Date.now = () => {
  if (!offset && existsSync(trigger)) {
    const leases = join(state, 'candidates');
    if (readdirSync(leases).some(key => existsSync(join(leases, key, 'finish.lock')))) {
      offset = 30 * 60 * 1000;
      writeFileSync(join(state, 'advanced'), 'yes');
    }
  }
  return now() + offset;
};
`);
  }
  writeFileSync(config, JSON.stringify(settings));
  writeFileSync(join(project, 'adapter.mjs'), `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
export const adapterContract = { schemaVersion: 1, hooks: { verifyCandidate: 'verify', beforePush: 'admit' } };
const { TRACE, LOCK, SCENARIO, MAIN } = process.env;
${scenario === 'adaptive' ? `import { acquireResourcesSync } from '${new URL('../../src/quality/resource-pool.mjs', import.meta.url).href}';
import { realpathSync } from 'node:fs';
import assert from 'node:assert/strict';` : ''}
export function verify({remoteRef, baseSha, candidateSha, remoteTrackingRef}) {
  if (SCENARIO === 'adaptive') {
    assert.throws(() => acquireResourcesSync(realpathSync(join(LOCK, '..')), { candidate: 2 },
      { candidate: 1 }, { timeoutMs: 0 }), { code: 'ETIMEDOUT' });
  }
  const first = !existsSync(TRACE);
  appendFileSync(TRACE, JSON.stringify({remoteRef, baseSha, candidateSha, remoteTrackingRef, locked: existsSync(LOCK)}) + '\\n');
  if (SCENARIO === 'always' || (SCENARIO === 'once' && first)) {
    const git = (...args) => execFileSync('git', args, {cwd: MAIN});
    const next = git('-c','user.name=Sibling','-c','user.email=sibling@example.org',
      'commit-tree', baseSha + '^{tree}', '-p', baseSha, '-m', 'sibling').toString().trim();
    git('update-ref', 'refs/heads/main', next, baseSha);
  }
  if (SCENARIO === 'reject') return false;
}
export function admit() {
  if (!existsSync(LOCK)) throw new Error('admission missing lock');
  if (SCENARIO === 'dirty') writeFileSync('unexpected', 'stop');
}
`);
  const base = commit(project, 'configure outside verification');
  const remote = join(root, 'origin.git');
  git(root, ['init', '--bare', '--initial-branch=main', remote]);
  git(project, ['remote', 'add', 'origin', remote]);
  git(project, ['push', '-u', 'origin', 'main']);
  const env = {
    ...fixtureEnv, WTG_WORKTREE_TOOL: 'claude', WTG_CONFIG_PATH: '',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always',
    TRACE: join(root, 'trace'), LOCK: join(root, 'state/finish.lock'), SCENARIO: scenario, MAIN: remote,
  };
  const run = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8', timeout: 600000 });
  const create = run(project, 'create', '--name', 'outside', '--worktree-root', join(root, 'tasks'));
  assert.equal(create.status, 0, create.stderr);
  const tree = git(project, ['worktree', 'list', '--porcelain']).stdout.split('\n').filter(l => l.startsWith('worktree '))[1].slice(9);
  writeFileSync(join(tree, 'change'), 'work\n');
  return {
    base, tree, state: settings.worktrees.stateDir,
    tip: () => git(remote, ['rev-parse', 'refs/heads/main']).stdout.trim(),
    trace: () => readFileSync(env.TRACE, 'utf8').trim().split('\n').map(line => JSON.parse(line)),
    finish: (...flags) => {
      if (!serialized) return run(tree, 'finish', '--no-wait', ...flags);
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(clock).href, cli, 'finish'], {
        cwd: tree, env, encoding: 'utf8', timeout: 600000,
      });
      assert.ok(existsSync(join(root, 'state/advanced')), result.stderr || 'clock did not advance');
      return result;
    },
  };
}

test('remote movement forces fresh out-of-lock verification on the new immutable base', () => {
  const f = fixture('once');
  const result = f.finish();
  assert.equal(result.status, 0, result.stderr);
  const rows = f.trace();
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.locked, false);
    assert.equal(row.remoteRef, row.baseSha);
    assert.equal(row.remoteTrackingRef, 'origin/main');
  }
  assert.equal(rows[0].baseSha, f.base);
  assert.notEqual(rows[1].baseSha, f.base);
  assert.notEqual(rows[0].candidateSha, rows[1].candidateSha);
  assert.equal(f.tip(), rows[1].candidateSha);
  assert.ok(!existsSync(f.tree));
});

test('perpetually moving base refuses after five validations and keeps local work', () => {
  const f = fixture('always');
  const result = f.finish();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /after 5 attempts/);
  assert.equal(f.trace().length, 5);
  assert.ok(!f.trace().some(row => row.candidateSha === f.tip()));
  assert.ok(existsSync(f.tree));
});

for (const scenario of ['reject', 'dirty', 'no-push']) {
  test(`outside verification retains candidate and remote on ${scenario}`, () => {
    const f = fixture(scenario);
    const result = f.finish(...(scenario === 'no-push' ? ['--no-push'] : []));
    assert.equal(result.status, scenario === 'no-push' ? 0 : 1, result.stderr);
    assert.equal(f.tip(), f.base);
    assert.ok(existsSync(f.tree));
    assert.equal(f.trace()[0].locked, false);
  });
}

test('serialized verification starts a fresh hold budget after waiting in the lane queue', () => {
  const f = fixture('queued');
  const result = f.finish();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.trace().length, 1);
  assert.equal(f.tip(), f.trace()[0].candidateSha);
  assert.ok(!existsSync(f.tree));
});

test('serialized verification still enforces its execution hold budget before push', () => {
  const f = fixture('overrun');
  const result = f.finish();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /finish lock hold limit/);
  assert.equal(f.trace().length, 1);
  assert.equal(f.tip(), f.base);
  assert.ok(existsSync(f.tree));
});


test('bounded verification rejects excess admission, retains work and frees its slot before landing', () => {
  const f = fixture('pooled');
  mkdirSync(f.state, { recursive: true, mode: 0o700 });
  const state = realpathSync(f.state);
  const take = () => acquireResourcesSync(state, { candidate: 2 }, { candidate: 1 }, { timeoutMs: 0 });
  const first = take(), second = take();
  try {
    const blocked = f.finish();
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /Resource queue timeout/);
    assert.equal(f.tip(), f.base);
    assert.ok(existsSync(f.tree));
    second.release();
    const result = f.finish();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.trace().length, 1);
    assert.equal(f.trace()[0].locked, false);
    assert.equal(f.tip(), f.trace()[0].candidateSha);
    assert.equal(reportFinishMetrics(state).counters.candidateWaitMs.count, 2);
    take().release();
  } finally {
    second.release();
    first.release();
  }
});

test('host pressure limits admission but preserves verification and landing', () => {
  const f = fixture('adaptive');
  mkdirSync(f.state, { recursive: true, mode: 0o700 });
  const state = realpathSync(f.state);
  const peer = acquireResourcesSync(state, { candidate: 2 }, { candidate: 1 });
  try {
    const blocked = f.finish();
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /Resource queue timeout/);
    assert.equal(f.tip(), f.base);
  } finally {
    peer.release();
  }
  const success = f.finish();
  assert.equal(success.status, 0, success.stderr);
  assert.equal(f.trace().length, 1);
  assert.equal(f.tip(), f.trace()[0].candidateSha);
  assert.equal(reportFinishMetrics(state).counters.pressureLimitedAttempts.total, 1);
});
