import { spawn, spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, lstat, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const migration = fileURLToPath(
  new URL('../../optional/runner-pool/migrations/001-coordinator.sql', import.meta.url),
);
const idPattern = /^[a-z][a-z0-9-]{0,62}$/;
const shaPattern = /^[0-9a-f]{40,64}$/;
function id(value, name) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw new Error(`${name} must match ${idPattern}`);
  return value;
}
function revision(value) {
  if (typeof value !== 'string' || !shaPattern.test(value))
    throw new Error('revision must be a full lowercase Git object ID');
  return value;
}
function database(options) {
  if (!process.env.PGSERVICE || !/^[A-Za-z0-9_.-]+$/.test(process.env.PGSERVICE))
    throw new Error('Set PGSERVICE to an operator-configured libpq service');
  if (
    options.testDb !== 'yes' ||
    typeof options.database !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(options.database)
  )
    throw new Error('Pass --test-db yes --database NAME for the dedicated control database');
  return options.database;
}
function psql(sql, vars = {}) {
  return new Promise((resolve, reject) => {
    const args = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
    const settings = Object.entries(vars)
      .map(([key, value]) => {
        if (!/^[a-z][a-z0-9_]*$/.test(key)) throw new Error('invalid SQL variable');
        return `\\set ${key} '${String(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'\n`;
      })
      .join('');
    const child = spawn('psql', args, { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
    let out = '',
      err = '';
    child.stdout.setEncoding('utf8').on('data', (s) => {
      out += s;
    });
    child.stderr.setEncoding('utf8').on('data', (s) => {
      err += s;
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(out.trim()) : reject(new Error(`psql failed: ${err.trim() || code}`)),
    );
    child.stdin.on('error', () => {});
    child.stdin.end(settings + sql);
  });
}
async function query(sql, options, vars = {}) {
  const expected = database(options);
  // SQL raises before any mutation if the service resolves to a different database.
  const guard = `DO $guard$ BEGIN IF current_database() <> ${quoteLiteral(expected)} THEN RAISE EXCEPTION 'wrong control database'; END IF; END $guard$;\n`;
  return psql(guard + sql, vars);
}
function quoteLiteral(s) {
  return `'${s.replaceAll("'", "''")}'`;
}
function canonical(value) {
  return JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
}
function parseJsonLines(text) {
  return text
    ? text
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
}
async function config(root) {
  const data = JSON.parse(await readFile(join(root, '.vibe-coding/delivery/quality.json'), 'utf8'));
  id(data.project, 'project');
  if (!Array.isArray(data.modules)) throw new Error('quality modules must be an array');
  for (const module of data.modules) {
    id(module.id, 'module');
    if (!Array.isArray(module.tasks)) throw new Error('invalid tasks');
  }
  return data;
}
function requirements(module) {
  const requires = [...new Set(module.tasks.flatMap((task) => task.requires ?? []))];
  const resources = {};
  for (const task of module.tasks)
    for (const [key, value] of Object.entries(task.resources ?? {})) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
        throw new Error('invalid resource requirement');
      resources[key] = Math.max(resources[key] ?? 0, value);
    }
  resources.cpu ??= 1;
  const exclusiveResources = [...new Set(module.tasks.map((task) => task.exclusiveResource).filter(Boolean))];
  return { requires, resources, exclusiveResources };
}
function checkCheckout(root, sha) {
  const run = (args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`git ${args[0]} failed`);
    return result.stdout.trim();
  };
  if (run(['rev-parse', 'HEAD']) !== sha) throw new Error('checkout HEAD does not match revision');
  if (run(['status', '--porcelain=v1', '--untracked-files=all']))
    throw new Error('checkout must be clean (ignore runtime directory in Git)');
}
const jobFields = `id, project, revision, module, submission, requirements, state, attempt, host, physical_host, pool, lease_until, created_at, updated_at`;
async function submit(root, options) {
  const sha = revision(options.revision),
    moduleId = id(options.module, 'module');
  checkCheckout(root, sha);
  const data = await config(root),
    module = data.modules.find((m) => m.id === moduleId);
  if (!module) throw new Error('unknown module');
  // Explicit submission key permits safe retries of a lost submit response; default is deterministic.
  const submission = options.submission === undefined ? 'default' : id(options.submission, 'submission');
  const job = randomUUID();
  const rows = await query(
    `INSERT INTO kit_coordinator.jobs(id,project,revision,module,submission,requirements)
    VALUES (:'job',:'project',:'revision',:'module',:'submission',:'requirements'::jsonb)
    ON CONFLICT(project,revision,module,submission) DO NOTHING;
    SELECT row_to_json(j) FROM (SELECT ${jobFields} FROM kit_coordinator.jobs WHERE project=:'project' AND revision=:'revision' AND module=:'module' AND submission=:'submission') j;`,
    options,
    {
      job,
      project: data.project,
      revision: sha,
      module: moduleId,
      submission,
      requirements: JSON.stringify(requirements(module)),
    },
  );
  const stored = parseJsonLines(rows)[0];
  const replayed = stored.id !== job;
  const receiptStatus =
    stored.state === 'finished'
      ? await query(
          `SELECT payload->>'status' FROM kit_coordinator.receipts WHERE job_id=:'job' AND attempt=:'attempt'::integer;`,
          options,
          { job: stored.id, attempt: stored.attempt },
        )
      : undefined;
  return {
    ok: true,
    job: stored,
    replayed,
    ...(stored.state === 'finished' ? { receiptStatus: receiptStatus || null } : {}),
  };
}
async function reclaim(options) {
  // A finished or expired token cannot write, even if its worker returns later.
  return query(
    `UPDATE kit_coordinator.jobs SET state='queued', token=NULL, host=NULL, physical_host=NULL, pool=NULL, lease_until=NULL, updated_at=clock_timestamp() WHERE state='running' AND lease_until <= clock_timestamp();`,
    options,
  );
}
// Sharing is enabled only when the trusted host budget is explicitly installed and
// matches this runner's configured physical capacity. Otherwise one module per host.
export async function reservation(host, pool, req) {
  const fallback = { exclusive: true, slots: 1, resources: req.resources };
  const directory = process.env.KIT_HOST_LOCK_DIRECTORY;
  if (!directory || pool === 'exclusive') return fallback;
  try {
    const { validateHostDirectory } = await import('../github-delivery/host-lease.mjs');
    validateHostDirectory(directory);
    const directoryStat = await lstat(directory);
    const authority = { directory, dev: String(directoryStat.dev), ino: String(directoryStat.ino) };
    const file = join(directory, 'kit-delivery-capacity.json');
    const st = await lstat(file);
    if (!st.isFile() || st.isSymbolicLink() || st.uid !== process.getuid() || st.mode & 0o022)
      return fallback;
    const c = JSON.parse(await readFile(file, 'utf8'));
    const keys = ['cpu', 'memoryMb', 'db', 'diskMb'];
    if (
      c.version !== 1 ||
      !Number.isSafeInteger(c.slots) ||
      c.slots < 1 ||
      c.slots !== host.physicalSlots ||
      !c.resources ||
      keys.some(
        (k) =>
          !Number.isFinite(c.resources[k]) ||
          c.resources[k] < 0 ||
          c.resources[k] !== host.physicalResources[k],
      )
    )
      return fallback;
    return {
      exclusive: false,
      slots: c.slots,
      authority,
      capacity: Object.fromEntries(keys.map((k) => [k, c.resources[k]])),
      resources: Object.fromEntries(keys.map((k) => [k, req.resources[k] ?? 0])),
    };
  } catch {
    return fallback;
  }
}
async function busyResources() {
  const directory = process.env.KIT_HOST_LOCK_DIRECTORY;
  if (!directory) return { all: false, names: [] };
  try {
    const { validateHostDirectory } = await import('../github-delivery/host-lease.mjs');
    validateHostDirectory(directory);
    const lock = join(directory, 'kit-delivery-host.lock');
    let st;
    try {
      st = await lstat(lock);
    } catch (e) {
      if (e.code === 'ENOENT') return { all: false, names: [] };
      throw e;
    }
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid() || st.mode & 0o077)
      return { all: true, names: [] };
    const file = join(lock, 'slots.json');
    const fs = await lstat(file);
    if (
      !fs.isFile() ||
      fs.isSymbolicLink() ||
      fs.uid !== process.getuid() ||
      fs.mode & 0o077 ||
      fs.size > 1048576
    )
      return { all: true, names: [] };
    const data = JSON.parse(await readFile(file, 'utf8'));
    if (
      !Array.isArray(data.leases) ||
      data.leases.some(
        (x) =>
          !x ||
          typeof x.exclusive !== 'boolean' ||
          (x.exclusiveResource !== undefined && typeof x.exclusiveResource !== 'string'),
      )
    )
      return { all: true, names: [] };
    return {
      all: data.leases.some((x) => x.exclusive),
      names: data.leases.map((x) => x.exclusiveResource).filter(Boolean),
    };
  } catch {
    return { all: true, names: [] };
  }
}
async function claim(options, project, sha, host, physicalHost, pool, candidates) {
  const token = randomUUID();
  const text = await query(
    `BEGIN;
    SELECT pg_advisory_xact_lock(hashtextextended('kit-fair:' || :'project' || ':' || :'revision',0));
    SELECT pg_advisory_xact_lock(hashtextextended('kit-host:' || :'physicalhost',0));
    SET LOCAL kit_coordinator.claim_version = '3';
    WITH choices AS (SELECT * FROM jsonb_to_recordset(:'candidates'::jsonb) AS x(module text,budget jsonb)), candidate AS (
      SELECT j.id,c.budget FROM kit_coordinator.jobs j JOIN choices c ON c.module=j.module
      WHERE j.state='queued' AND j.project=:'project' AND j.revision=:'revision'
      AND NOT EXISTS (SELECT 1 FROM kit_coordinator.jobs b WHERE b.state='running' AND COALESCE(b.physical_host,b.host)=:'physicalhost'
        AND (b.host_reservation IS NULL OR NOT (b.host_reservation ? 'exclusiveResources') OR (b.host_reservation->>'exclusive')::boolean OR (c.budget->>'exclusive')::boolean OR b.host_reservation->'authority' IS DISTINCT FROM c.budget->'authority' OR b.host_reservation->'capacity' IS DISTINCT FROM c.budget->'capacity' OR b.host_reservation->>'slots' IS DISTINCT FROM c.budget->>'slots'
          OR (b.host_reservation->'exclusiveResources') ?| ARRAY(SELECT jsonb_array_elements_text(c.budget->'exclusiveResources'))))
      AND ((c.budget->>'exclusive')::boolean OR (
        (SELECT count(*) FROM kit_coordinator.jobs b WHERE b.state='running' AND COALESCE(b.physical_host,b.host)=:'physicalhost') < (c.budget->>'slots')::integer
        AND NOT EXISTS (SELECT 1 FROM jsonb_each_text(c.budget->'capacity') cap WHERE
          COALESCE((SELECT sum((b.host_reservation->'resources'->>cap.key)::numeric) FROM kit_coordinator.jobs b WHERE b.state='running' AND COALESCE(b.physical_host,b.host)=:'physicalhost'),0) + COALESCE((c.budget->'resources'->>cap.key)::numeric,0) > cap.value::numeric)))
      ORDER BY (SELECT max(p.last_served_at) FROM kit_coordinator.jobs p WHERE p.project=j.project AND p.revision=j.revision AND p.module=j.module) ASC NULLS FIRST,j.created_at,j.id
      FOR UPDATE OF j SKIP LOCKED LIMIT 1
    ), claimed AS (UPDATE kit_coordinator.jobs j SET state='running',attempt=j.attempt+1,token=:'token',host=:'host',physical_host=:'physicalhost',pool=:'pool',host_reservation=c.budget,last_served_at=clock_timestamp(),lease_until=clock_timestamp()+interval '60 seconds',updated_at=clock_timestamp() FROM candidate c WHERE j.id=c.id RETURNING j.*)
    SELECT row_to_json(c) FROM (SELECT ${jobFields}, token FROM claimed) c;
    COMMIT;`,
    options,
    {
      project,
      revision: sha,
      host,
      physicalhost: physicalHost,
      pool,
      token,
      candidates: JSON.stringify(candidates),
    },
  );
  return parseJsonLines(text)[0];
}
async function heartbeat(options, job) {
  const text = await query(
    `WITH updated AS (UPDATE kit_coordinator.jobs SET lease_until=clock_timestamp()+interval '60 seconds',updated_at=clock_timestamp() WHERE id=:'job' AND attempt=:'attempt'::integer AND token=:'token' AND state='running' AND lease_until>clock_timestamp() RETURNING id) SELECT count(*) FROM updated;`,
    options,
    { job: job.id, attempt: job.attempt, token: job.token },
  );
  return text === '1';
}
async function event(options, job, payload, eventId) {
  const text = await query(
    `WITH current_job AS (SELECT id FROM kit_coordinator.jobs WHERE id=:'job' AND attempt=:'attempt'::integer AND token=:'token' AND state='running' AND lease_until>clock_timestamp() FOR UPDATE), added AS (
    INSERT INTO kit_coordinator.events(job_id,attempt,event_id,payload) SELECT id,:'attempt'::integer,:'event',:'payload'::jsonb FROM current_job ON CONFLICT DO NOTHING RETURNING 1)
    SELECT EXISTS(SELECT 1 FROM current_job);`,
    options,
    { job: job.id, attempt: job.attempt, token: job.token, event: eventId, payload: JSON.stringify(payload) },
  );
  return text === 't';
}
async function finish(options, job, receipt) {
  const payload = JSON.stringify(receipt);
  const outboxId = createHash('sha256').update(`${job.id}:${job.attempt}`).digest('hex');
  const text = await query(
    `WITH finished AS (
    UPDATE kit_coordinator.jobs SET state='finished',token=NULL,lease_until=NULL,updated_at=clock_timestamp()
    WHERE id=:'job' AND attempt=:'attempt'::integer AND token=:'token' AND state='running' AND lease_until>clock_timestamp() RETURNING id,attempt
  ), saved AS (INSERT INTO kit_coordinator.receipts(job_id,attempt,payload) SELECT id,attempt,:'payload'::jsonb FROM finished RETURNING job_id,attempt,payload),
  notification AS (INSERT INTO kit_coordinator.outbox(id,job_id,attempt,payload) SELECT :'outbox',job_id,attempt,payload FROM saved RETURNING id)
  SELECT count(*) FROM notification;`,
    options,
    { job: job.id, attempt: job.attempt, token: job.token, payload, outbox: outboxId },
  );
  return text === '1';
}
export function isPreExecutionContention(tasks) {
  const leaves = tasks.flatMap((t) => (Array.isArray(t.shards) ? t.shards : [t]));
  const busyReason = (t) =>
    t.reasonCode === 'HOST_QUEUE_TIMEOUT' ||
    (typeof t.reason === 'string' && /^(host busy|host budget busy|Host is busy)/.test(t.reason));
  return (
    tasks.every((t) => !t.startedAt && !t.scheduledAt) &&
    leaves.some(busyReason) &&
    leaves.every(
      (t) =>
        t.status === 'blocked' &&
        !t.scheduledAt &&
        !t.startedAt &&
        (busyReason(t) || (typeof t.reason === 'string' && /^Dependency .+ did not pass$/.test(t.reason))),
    )
  );
}
async function work(root, options) {
  const sha = revision(options.revision),
    host = id(options.host, 'host'),
    pool = id(options.pool ?? 'shared', 'pool');
  if (!['shared', 'dedicated', 'mixed', 'exclusive'].includes(pool)) throw new Error('unsupported pool');
  checkCheckout(root, sha);
  const data = await config(root);
  const { eligibleHosts } = await import('../pool/index.mjs');
  const { runQuality } = await import('../quality/index.mjs');
  await reclaim(options);
  const busy = await busyResources();
  if (busy.all) return { ok: true, claimed: false };
  const candidates = [],
    hostsByModule = new Map();
  for (const module of data.modules) {
    const req = requirements(module);
    if (req.exclusiveResources.some((name) => busy.names.includes(name))) continue;
    const matched = eligibleHosts(root, { pool, project: data.project, module: module.id, ...req }).find(
      (h) => h.id === host,
    );
    if (!matched) continue;
    const budget = await reservation(matched, pool, req);
    budget.exclusiveResources = req.exclusiveResources;
    candidates.push({ module: module.id, budget });
    hostsByModule.set(module.id, matched);
  }
  if (!candidates.length) return { ok: true, claimed: false };
  const physicalHost = id(hostsByModule.values().next().value.physicalHost ?? host, 'physical host');
  const job = await claim(options, data.project, sha, host, physicalHost, pool, candidates);
  const assignedHost = job && hostsByModule.get(job.module);
  if (!job) return { ok: true, claimed: false };
  let lost = false,
    beatBusy = false,
    pending = Promise.resolve();
  const controller = new AbortController();
  const lose = () => {
    lost = true;
    controller.abort();
  };
  const timer = setInterval(() => {
    if (beatBusy || lost) return;
    beatBusy = true;
    heartbeat(options, job)
      .then((ok) => {
        if (!ok) lose();
      })
      .catch(() => {
        lose();
      })
      .finally(() => {
        beatBusy = false;
      });
  }, 10000);
  timer.unref();
  let result;
  try {
    result = await runQuality(root, {
      revision: sha,
      module: job.module,
      pool,
      assignedHost,
      signal: controller.signal,
      onProgress: (progress) => {
        const eventId = randomUUID();
        pending = pending
          .then(async () => {
            if (!(await event(options, job, progress, eventId))) lose();
          })
          .catch(() => {
            lose();
          });
      },
    });
    await pending;
    if (lost) return { ok: false, error: 'lease lost; result rejected', job: job.id };
    const receipts = result?.receipts;
    if (!Array.isArray(receipts) || receipts.length !== 1)
      throw new Error('quality did not return exactly one module receipt');
    const receipt = receipts[0];
    if (
      !receipt ||
      receipt.project !== job.project ||
      receipt.revision !== sha ||
      receipt.module !== job.module ||
      !receipt.runId
    )
      throw new Error('quality receipt identity mismatch');
    const tasks = receipt.tasks ?? [];
    const contention = isPreExecutionContention(tasks);
    if (contention) {
      const released = await query(
        `WITH released AS (UPDATE kit_coordinator.jobs SET state='queued',token=NULL,host=NULL,physical_host=NULL,pool=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE id=:'job' AND attempt=:'attempt'::integer AND token=:'token' AND state='running' AND lease_until>clock_timestamp() RETURNING id) SELECT count(*) FROM released;`,
        options,
        { job: job.id, attempt: job.attempt, token: job.token },
      );
      return released === '1'
        ? { ok: true, claimed: true, requeued: true, job: job.id, attempt: job.attempt }
        : { ok: false, error: 'lease expired; result rejected', job: job.id };
    }
    if (!(await finish(options, job, receipt)))
      return { ok: false, error: 'lease expired; result rejected', job: job.id };
    return { ok: result.ok === true, claimed: true, job: job.id, attempt: job.attempt, receipt };
  } finally {
    clearInterval(timer);
  }
}
async function retry(options) {
  const job = options.job;
  if (typeof job !== 'string' || !/^[0-9a-f-]{36}$/.test(job)) throw new Error('invalid job id');
  const text = await query(
    `WITH updated AS (UPDATE kit_coordinator.jobs SET state='queued',host=NULL,physical_host=NULL,pool=NULL,updated_at=clock_timestamp() WHERE id=:'job' AND (state='cancelled' OR (state='finished' AND EXISTS (SELECT 1 FROM kit_coordinator.receipts r WHERE r.job_id=kit_coordinator.jobs.id AND r.attempt=kit_coordinator.jobs.attempt AND r.payload->>'status' <> 'passed'))) RETURNING ${jobFields}) SELECT row_to_json(updated) FROM updated;`,
    options,
    { job },
  );
  const row = parseJsonLines(text)[0];
  if (!row) throw new Error('job is not a finished non-passing attempt');
  return { ok: true, job: row };
}
async function status(options) {
  const clauses = [],
    vars = {};
  if (options.revision) {
    vars.revision = revision(options.revision);
    clauses.push("revision=:'revision'");
  }
  if (options.module) {
    vars.module = id(options.module, 'module');
    clauses.push("module=:'module'");
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const text = await query(
    `SELECT row_to_json(j) FROM (SELECT ${jobFields} FROM kit_coordinator.jobs ${where} ORDER BY created_at,id) j;`,
    options,
    vars,
  );
  return { ok: true, jobs: parseJsonLines(text) };
}
async function exportReceipt(root, options) {
  if (!options.job || !/^[0-9a-f-]{36}$/.test(options.job)) throw new Error('invalid job id');
  const attempt = Number(options.attempt);
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error('attempt is required');
  const text = await query(
    `SELECT payload FROM kit_coordinator.receipts WHERE job_id=:'job' AND attempt=:'attempt'::integer;`,
    options,
    { job: options.job, attempt },
  );
  if (!text) throw new Error('receipt not found');
  const receipt = JSON.parse(text);
  if (options.exportToProject === 'yes') {
    id(receipt.runId, 'run id');
    id(receipt.module, 'module');
    let current = root;
    for (const part of ['.kit-delivery', 'receipts', receipt.runId]) {
      current = join(current, part);
      try {
        if ((await lstat(current)).isSymbolicLink()) throw new Error('symlink in receipt path');
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        await mkdir(current);
      }
    }
    const target = join(current, `${receipt.module}.json`);
    try {
      await writeFile(target, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (
        (await lstat(target)).isSymbolicLink() ||
        canonical(JSON.parse(await readFile(target, 'utf8'))) !== canonical(receipt)
      )
        throw new Error('receipt destination already exists with different content');
    }
  }
  return { ok: true, receipt };
}
export async function run(root, action, options = {}) {
  if (action === 'plan')
    return {
      ok: true,
      backend: 'postgresql',
      migration: 'optional/runner-pool/migrations/001-coordinator.sql',
      migrations: [
        'optional/runner-pool/migrations/001-coordinator.sql',
        'optional/runner-pool/migrations/002-shared-capacity.sql',
        'optional/runner-pool/migrations/003-fairness.sql',
      ],
      downgrade: 'optional/runner-pool/migrations/002-shared-capacity-down.sql',
      downgrades: [
        { action: 'down-v3', version: 2, migration: 'optional/runner-pool/migrations/003-fairness-down.sql' },
        {
          action: 'down-v2',
          version: 1,
          migrations: [
            'optional/runner-pool/migrations/003-fairness-down.sql',
            'optional/runner-pool/migrations/002-shared-capacity-down.sql',
          ],
        },
      ],
      requires: ['psql', 'PGSERVICE', 'dedicated test control database', 'trusted clean checkout'],
    };
  if (action === 'migrate') {
    await query(await readFile(migration, 'utf8'), options);
    await query(
      await readFile(
        fileURLToPath(
          new URL('../../optional/runner-pool/migrations/002-shared-capacity.sql', import.meta.url),
        ),
        'utf8',
      ),
      options,
    );
    await query(
      await readFile(
        fileURLToPath(new URL('../../optional/runner-pool/migrations/003-fairness.sql', import.meta.url)),
        'utf8',
      ),
      options,
    );
    return { ok: true, version: 3 };
  }
  if (action === 'submit') return submit(root, options);
  if (action === 'work') return work(root, options);
  if (action === 'retry') return retry(options);
  if (action === 'status') return status(options);
  if (action === 'export') return exportReceipt(root, options);
  if (action === 'cancel') {
    if (!options.job || !/^[0-9a-f-]{36}$/.test(options.job)) throw new Error('invalid job id');
    const result = await query(
      `WITH cancelled AS (UPDATE kit_coordinator.jobs SET state='cancelled',token=NULL,host=NULL,physical_host=NULL,pool=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE id=:'job' AND state IN ('queued','running') RETURNING id,attempt), saved AS (INSERT INTO kit_coordinator.events(job_id,attempt,event_id,payload) SELECT id,attempt,'cancelled', '{"type":"cancelled"}'::jsonb FROM cancelled ON CONFLICT DO NOTHING RETURNING 1) SELECT count(*) FROM cancelled;`,
      options,
      { job: options.job },
    );
    return { ok: result === '1', cancelled: result === '1' };
  }
  if (action === 'down-v3') {
    if (options.confirmEmpty !== 'yes')
      throw new Error('down-v3 requires --confirm-empty yes after fencing workers');
    await query(
      await readFile(
        fileURLToPath(
          new URL('../../optional/runner-pool/migrations/003-fairness-down.sql', import.meta.url),
        ),
        'utf8',
      ),
      options,
    );
    return { ok: true, version: 2 };
  }
  if (action === 'down-v2') {
    if (options.confirmEmpty !== 'yes')
      throw new Error('down-v2 requires --confirm-empty yes after fencing workers');
    await query(
      await readFile(
        fileURLToPath(
          new URL('../../optional/runner-pool/migrations/003-fairness-down.sql', import.meta.url),
        ),
        'utf8',
      ),
      options,
    );
    await query(
      await readFile(
        fileURLToPath(
          new URL('../../optional/runner-pool/migrations/002-shared-capacity-down.sql', import.meta.url),
        ),
        'utf8',
      ),
      options,
    );
    return { ok: true, version: 1 };
  }
  if (action === 'down') {
    if (options.confirmEmpty !== 'yes') throw new Error('down requires --confirm-empty yes');
    await query(
      await readFile(
        fileURLToPath(
          new URL('../../optional/runner-pool/migrations/001-coordinator-down.sql', import.meta.url),
        ),
        'utf8',
      ),
      options,
    );
    return { ok: true };
  }
  if (action === 'events') {
    if (!options.job || !/^[0-9a-f-]{36}$/.test(options.job)) throw new Error('invalid job id');
    const text = await query(
      `SELECT row_to_json(e) FROM (SELECT job_id,attempt,event_id,payload,created_at FROM kit_coordinator.events WHERE job_id=:'job' ORDER BY created_at,event_id) e;`,
      options,
      { job: options.job },
    );
    return { ok: true, events: parseJsonLines(text) };
  }
  if (action === 'outbox') {
    const text = await query(
      `SELECT row_to_json(o) FROM (SELECT id,job_id,attempt,payload,created_at,delivered_at FROM kit_coordinator.outbox ORDER BY created_at,id) o;`,
      options,
    );
    return { ok: true, notifications: parseJsonLines(text) };
  }
  if (action === 'ack') {
    if (typeof options.id !== 'string' || !/^[0-9a-f]{64}$/.test(options.id))
      throw new Error('invalid outbox id');
    await query(
      `UPDATE kit_coordinator.outbox SET delivered_at=COALESCE(delivered_at,clock_timestamp()) WHERE id=:'id';`,
      options,
      { id: options.id },
    );
    return { ok: true };
  }
  throw new Error(`unknown coordinator action: ${action}`);
}
