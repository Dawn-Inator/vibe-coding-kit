// Explicit opt-in, disposable control database only. Leaves database evidence for inspection.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { run } from '../../src/coordinator/index.mjs';

if (
  process.env.KIT_COORDINATOR_TEST !== 'yes' ||
  !process.env.PGSERVICE ||
  !/^[A-Za-z0-9_-]+$/.test(process.env.KIT_COORDINATOR_TEST_DB ?? '')
)
  throw new Error(
    'Set KIT_COORDINATOR_TEST=yes, PGSERVICE, and KIT_COORDINATOR_TEST_DB for a disposable dedicated control database',
  );
const db = process.env.KIT_COORDINATOR_TEST_DB;
const dbopts = { testDb: 'yes', database: db };
const temp = await mkdtemp(join(tmpdir(), 'kit-coordinator-smoke-'));
const seed = join(temp, 'seed'),
  a = join(temp, 'clone-a'),
  b = join(temp, 'clone-b');
const project = `smoke-${randomUUID()}`;
function command(program, args, cwd, input) {
  const r = spawnSync(program, args, { cwd, input, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${program} failed: ${r.stderr || r.error?.message}`);
  return r.stdout.trim();
}
function git(cwd, ...args) {
  return command('git', args, cwd);
}
function sql(text) {
  return command(
    'psql',
    ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
    temp,
    `DO $$ BEGIN IF current_database() <> '${db}' THEN RAISE EXCEPTION 'wrong database'; END IF; END $$;\n${text}`,
  );
}
try {
  await mkdir(join(seed, '.vibe-coding', 'delivery'), { recursive: true });
  await writeFile(join(seed, '.gitignore'), '.kit-delivery/\n');
  const task = {
    id: 'unit',
    command: ['node', 'check.mjs'],
    requires: ['node'],
    timeoutMs: 10000,
    report: 'counts',
  };
  await writeFile(
    join(seed, 'check.mjs'),
    'setTimeout(() => console.log(JSON.stringify({passed:1,failed:0,skipped:0})), 1500);\n',
  );
  await writeFile(
    join(seed, '.vibe-coding', 'delivery', 'quality.json'),
    JSON.stringify({
      version: 1,
      project,
      modules: ['orders', 'stock'].map((id) => ({ id, inputs: ['check.mjs'], tasks: [task] })),
    }),
  );
  const host = (id) => ({
    id,
    physicalHost: 'smoke-machine',
    environment: 'local',
    capabilities: ['node'],
    slots: 1,
    resources: { cpu: 1, memoryMb: 1024, db: 0, diskMb: 1024 },
    projects: [project],
    modules: ['*'],
  });
  await writeFile(
    join(seed, '.vibe-coding', 'delivery', 'pool.json'),
    JSON.stringify({ version: 1, mode: 'shared', hosts: [host('worker-a'), host('worker-b')] }),
  );
  git(seed, 'init', '-q');
  git(seed, 'add', '.');
  git(
    seed,
    '-c',
    'user.name=Synthetic Smoke',
    '-c',
    'user.email=smoke@example.invalid',
    'commit',
    '-qm',
    'synthetic fixture',
  );
  const revision = git(seed, 'rev-parse', 'HEAD');
  git(temp, 'clone', '-q', seed, a);
  git(temp, 'clone', '-q', seed, b);
  await run(a, 'migrate', dbopts);
  const one = (await run(a, 'submit', { ...dbopts, revision, module: 'orders' })).job;
  const two = (await run(b, 'submit', { ...dbopts, revision, module: 'stock' })).job;
  assert.equal((await run(a, 'submit', { ...dbopts, revision, module: 'orders' })).job.id, one.id);
  // Independent clean clones contend for aliases of the same physical host.
  const first = await Promise.all([
    run(a, 'work', { ...dbopts, revision, host: 'worker-a', pool: 'shared' }),
    run(b, 'work', { ...dbopts, revision, host: 'worker-b', pool: 'shared' }),
  ]);
  assert.equal(first.filter((x) => x.claimed).length, 1, 'one valid lease per physical machine');
  assert.equal(first.find((x) => x.claimed).receipt.status, 'passed');
  const next = await run(b, 'work', { ...dbopts, revision, host: 'worker-b', pool: 'shared' });
  assert.equal(next.claimed, true);
  assert.equal(next.receipt.status, 'passed');
  assert.notEqual(next.job, first.find((x) => x.claimed).job);
  const queued = (await run(a, 'submit', { ...dbopts, revision, module: 'orders', submission: 'cancel-case' }))
    .job;
  assert.equal((await run(a, 'cancel', { ...dbopts, job: queued.id })).cancelled, true);
  assert.equal((await run(a, 'retry', { ...dbopts, job: queued.id })).job.state, 'queued');
  // Simulate a dead worker's expired lease. The test does not start such a worker.
  sql(
    `UPDATE kit_coordinator.jobs SET state='running',attempt=1,token='stale-token',host='worker-a',physical_host='smoke-machine',pool='shared',lease_until=clock_timestamp()-interval '1 second' WHERE id='${queued.id}';`,
  );
  const reclaimed = await run(b, 'work', { ...dbopts, revision, host: 'worker-b', pool: 'shared' });
  assert.equal(reclaimed.job, queued.id);
  assert.equal(reclaimed.attempt, 2);
  assert.equal(reclaimed.receipt.status, 'passed');
  assert.equal(
    sql(
      `WITH stale AS (UPDATE kit_coordinator.jobs SET state='finished' WHERE id='${queued.id}' AND attempt=1 AND token='stale-token' AND state='running' AND lease_until>clock_timestamp() RETURNING 1) SELECT count(*) FROM stale;`,
    ),
    '0',
  );
  const exported = await run(a, 'export', { ...dbopts, job: queued.id, attempt: '2', exportToProject: 'yes' });
  assert.equal(exported.receipt.runId, reclaimed.receipt.runId);
  const events = await run(a, 'events', { ...dbopts, job: queued.id });
  assert.ok(events.events.some((e) => e.payload.type === 'cancelled'));
  assert.ok(events.events.some((e) => e.attempt === 2));
  const notifications = await run(a, 'outbox', dbopts);
  assert.ok(notifications.notifications.some((n) => n.job_id === queued.id && n.attempt === 2));
  assert.ok([one.id, two.id].includes(first.find((x) => x.claimed).job));
  console.log(
    JSON.stringify({
      ok: true,
      project,
      revision,
      assertions: [
        'idempotent-submit',
        'physical-host-exclusion',
        'two-clones',
        'queued-cancel',
        'retry',
        'expired-lease-reclaim',
        'stale-rejected',
        'receipt-export',
        'events',
        'outbox',
      ],
    }),
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
