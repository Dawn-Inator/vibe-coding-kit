// Explicit opt-in, disposable control database only. Leaves database evidence for inspection.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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
const temp = await mkdtemp(join(await realpath(tmpdir()), 'kit-coordinator-smoke-'));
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
  const locks = join(temp, 'locks');
  await mkdir(locks, { mode: 0o700 });
  await writeFile(
    join(locks, 'kit-delivery-capacity.json'),
    JSON.stringify({ version: 1, slots: 2, resources: { cpu: 2, memoryMb: 2048, db: 0, diskMb: 2048 } }),
    { mode: 0o600 },
  );
  process.env.KIT_HOST_LOCK_DIRECTORY = locks;
  const task = {
    id: 'unit',
    command: ['node', 'check.mjs'],
    requires: ['node'],
    timeoutMs: 10000,
    report: 'counts',
    execution: 'exclusive',
    exclusiveResource: 'smoke-database',
    reason: 'shared smoke database',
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
      modules: ['orders', 'stock', 'free-one', 'free-two', 'free-three'].map((id) => ({
        id,
        inputs: ['check.mjs'],
        tasks: [
          id.startsWith('free-')
            ? { ...task, execution: 'parallel', exclusiveResource: undefined, reason: undefined }
            : task,
        ],
      })),
    }),
  );
  const host = (id) => ({
    id,
    physicalHost: 'smoke-machine',
    environment: 'local',
    capabilities: ['node'],
    slots: 2,
    resources: { cpu: 2, memoryMb: 2048, db: 0, diskMb: 2048 },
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
  const repeated = await run(a, 'submit', { ...dbopts, revision, module: 'orders' });
  assert.equal(repeated.job.id, one.id);
  assert.equal(repeated.replayed, true);
  assert.equal(repeated.job.state, 'queued');
  await run(a, 'submit', { ...dbopts, revision, module: 'free-one' });
  // Separate Node processes share the budget and contend on one named resource.
  const workerFile = join(temp, 'worker.mjs');
  await writeFile(
    workerFile,
    `import {run} from ${JSON.stringify(fileURLToPath(new URL('../../src/coordinator/index.mjs', import.meta.url)))}; const [root,revision,host,database]=process.argv.slice(2); const result=await run(root,'work',{testDb:'yes',database,revision,host,pool:'shared'}); console.log(JSON.stringify(result));`,
  );
  const worker = (root, host) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [workerFile, root, revision, host, db], { env: process.env });
      let out = '',
        err = '';
      child.stdout.on('data', (x) => (out += x));
      child.stderr.on('data', (x) => (err += x));
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
    });
  const first = await Promise.all([worker(a, 'worker-a'), worker(b, 'worker-b')]);
  assert.equal(first.filter((x) => x.claimed).length, 2, 'two workers share the physical host');
  assert.ok(first.every((x) => x.receipt.status === 'passed'));
  assert.equal(new Set(first.map((x) => x.job)).size, 2);
  const interval = (x) => {
    const t = x.receipt.tasks[0];
    return [Date.parse(t.scheduledAt), Date.parse(t.finishedAt)];
  };
  const [left, right] = first.map(interval);
  assert.ok(
    Math.max(left[0], right[0]) < Math.min(left[1], right[1]),
    'conflicting module yields to free module',
  );
  assert.ok(first.some((x) => x.receipt.module === 'free-one'));
  assert.equal((await worker(b, 'worker-b')).receipt.module, 'stock');
  const done = await run(a, 'submit', { ...dbopts, revision, module: 'orders' });
  assert.equal(done.replayed, true);
  assert.equal(done.job.state, 'finished');
  assert.equal(done.receiptStatus, 'passed');
  for (const module of ['free-one', 'free-two', 'free-three'])
    await run(a, 'submit', { ...dbopts, revision, module, submission: 'parallel-round' });
  const three = await Promise.all([worker(a, 'worker-a'), worker(b, 'worker-b'), worker(a, 'worker-a')]);
  assert.equal(three.filter((x) => x.claimed).length, 2, 'third concurrent worker cannot exceed two slots');
  const [i, j] = three.filter((x) => x.claimed).map(interval);
  assert.ok(Math.max(i[0], j[0]) < Math.min(i[1], j[1]), 'unrelated tasks run concurrently');
  assert.equal((await worker(b, 'worker-b')).claimed, true, 'remaining job can run after release');
  const queued = (
    await run(a, 'submit', { ...dbopts, revision, module: 'orders', submission: 'cancel-case' })
  ).job;
  assert.equal((await run(a, 'cancel', { ...dbopts, job: queued.id })).cancelled, true);
  const cancelledReplay = await run(a, 'submit', {
    ...dbopts,
    revision,
    module: 'orders',
    submission: 'cancel-case',
  });
  assert.equal(cancelledReplay.replayed, true);
  assert.equal(cancelledReplay.job.state, 'cancelled');
  assert.equal((await run(a, 'retry', { ...dbopts, job: queued.id })).job.state, 'queued');
  // Simulate a dead worker's expired lease. The test does not start such a worker.
  sql(
    `BEGIN; SET LOCAL kit_coordinator.claim_version='3'; UPDATE kit_coordinator.jobs SET host_reservation='{"exclusive":true}'::jsonb,state='running',attempt=1,token='stale-token',host='worker-a',physical_host='smoke-machine',pool='shared',lease_until=clock_timestamp()-interval '1 second' WHERE id='${queued.id}'; COMMIT;`,
  );
  const runningReplay = await run(a, 'submit', {
    ...dbopts,
    revision,
    module: 'orders',
    submission: 'cancel-case',
  });
  assert.equal(runningReplay.replayed, true);
  assert.equal(runningReplay.job.state, 'running');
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
  const exported = await run(a, 'export', {
    ...dbopts,
    job: queued.id,
    attempt: '2',
    exportToProject: 'yes',
  });
  assert.equal(exported.receipt.runId, reclaimed.receipt.runId);
  const events = await run(a, 'events', { ...dbopts, job: queued.id });
  assert.ok(events.events.some((e) => e.payload.type === 'cancelled'));
  assert.ok(events.events.some((e) => e.attempt === 2));
  const notifications = await run(a, 'outbox', dbopts);
  assert.ok(notifications.notifications.some((n) => n.job_id === queued.id && n.attempt === 2));
  assert.ok(first.some((x) => [one.id, two.id].includes(x.job)));
  const fairnessA = (
    await run(a, 'submit', { ...dbopts, revision, module: 'orders', submission: 'fairness' })
  ).job;
  const fairnessB = (await run(a, 'submit', { ...dbopts, revision, module: 'stock', submission: 'fairness' }))
    .job;
  sql(
    `UPDATE kit_coordinator.jobs SET last_served_at=CASE WHEN module='orders' THEN clock_timestamp() ELSE clock_timestamp()-interval '1 day' END WHERE project='${project}' AND module IN ('orders','stock') AND last_served_at IS NOT NULL;`,
  );
  assert.equal((await worker(a, 'worker-a')).job, fairnessB.id, 'least recently served module wins');
  assert.equal((await worker(a, 'worker-a')).job, fairnessA.id);
  const legacy = (
    await run(a, 'submit', { ...dbopts, revision, module: 'orders', submission: 'legacy-check' })
  ).job;
  assert.throws(
    () =>
      sql(
        `UPDATE kit_coordinator.jobs SET state='running', token='legacy', host='worker-a' WHERE id='${legacy.id}';`,
      ),
    /runner upgrade required/,
  );
  const before = sql('SELECT count(*) FROM kit_coordinator.jobs;');
  assert.equal((await run(a, 'down-v3', { ...dbopts, confirmEmpty: 'yes' })).version, 2);
  sql(
    `BEGIN; SET LOCAL kit_coordinator.claim_version='2'; UPDATE kit_coordinator.jobs SET state='running',token='v2-test',host='worker-a',host_reservation='{"exclusive":true}'::jsonb WHERE id='${legacy.id}'; COMMIT;`,
  );
  assert.equal(
    sql(`SELECT state FROM kit_coordinator.jobs WHERE id='${legacy.id}';`),
    'running',
    'v2 claim accepted after v3 downgrade',
  );
  sql(
    `UPDATE kit_coordinator.jobs SET state='queued',token=NULL,host=NULL,host_reservation=NULL WHERE id='${legacy.id}';`,
  );
  assert.equal((await run(a, 'down-v2', { ...dbopts, confirmEmpty: 'yes' })).version, 1);
  assert.equal(sql('SELECT count(*) FROM kit_coordinator.jobs;'), before, 'downgrade preserves jobs');
  assert.equal((await run(a, 'migrate', dbopts)).version, 3);
  console.log(
    JSON.stringify({
      ok: true,
      project,
      revision,
      assertions: [
        'idempotent-submit',
        'shared-capacity-and-overlap',
        'module-fairness',
        'submit-replay-states',
        'resource-conflict-yields',
        'third-worker-denied',
        'legacy-runner-fenced',
        'v3-down-v2-claim',
        'data-preserving-down-and-up',
        'physical-host-budget-and-named-exclusion',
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
