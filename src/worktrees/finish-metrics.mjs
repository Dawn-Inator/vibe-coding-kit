// Best-effort local diagnostics only. These files are never verification evidence.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const retainedRuns = 500;
const runName = /^\d{13}-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.json$/;
const checkCounts = ['executed', 'reused', 'invalidated'];
const resourceCounters = ['resourceWaitMs', 'resourceMaxWaitMs', 'resourceRequests', 'resourceRunMs'];
const baseCounters = ['lockHeldMs', 'attempts', ...checkCounts];
const counters = [...baseCounters, ...resourceCounters, 'candidateWaitMs', 'adaptiveAttempts', 'pressureLimitedAttempts'];
const phases = new Set([
  'start', 'beforeCandidate', 'commit', 'prepare', 'verificationQueue', 'queue', 'fetch', 'rebase', 'verifyCandidate', 'verifyLite',
  'beforePush', 'push', 'retry', 'confirm', 'afterLand', 'delivery', 'cleanup', 'plan', 'record', 'other',
]);
const outcomes = new Set(['failed', 'landed', 'landed_pending', 'landed_superseded', 'landed_failed', 'no_push', 'unknown', 'other']);
const validNumber = value => Number.isFinite(value) && value >= 0;
const validCounter = (key, value) => validNumber(value) && (baseCounters.includes(key) ||
  (key === 'candidateWaitMs' ? value <= Number.MAX_SAFE_INTEGER : Number.isSafeInteger(value)));
const fingerprint = value => createHash('sha256').update(value ?? '').digest('hex').slice(0, 16);

function directory(stateDir, create) {
  const root = resolve(stateDir);
  if (create) mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error('Invalid state directory');
  const dir = join(root, 'finish-metrics');
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error('Invalid metrics directory');
  return dir;
}

function prune(dir) {
  const files = readdirSync(dir);
  for (const file of files.filter(name => runName.test(name)).sort().reverse().slice(retainedRuns)) {
    try { unlinkSync(join(dir, file)); } catch { /* concurrent pruning */ }
  }
  // A process killed before rename may leave its private temporary file.
  for (const file of files) {
    if (file.endsWith('.tmp') && runName.test(file.slice(0, -4))) {
      const path = join(dir, file);
      try {
        if (Date.now() - lstatSync(path).mtimeMs > 86400000) unlinkSync(path);
      } catch { /* concurrent writer */ }
    }
  }
}

export function createFinishMetrics(stateDir, { branch, baseBranch } = {}) {
  try {
    const dir = directory(stateDir, true);
    const startedAt = Date.now();
    const path = join(dir, `${startedAt}-${randomUUID()}.json`);
    const record = {
      version: 1, startedAt, branchId: fingerprint(branch), baseId: fingerprint(baseBranch),
      outcome: 'running', phaseMs: {}, visits: {},
    };
    const start = performance.now();
    let previous = start;
    function checkpoint(next) {
      const now = next === 'start' && !record.current ? start : performance.now();
      const last = record.current;
      if (last) record.phaseMs[last] = (record.phaseMs[last] ?? 0) + now - previous;
      previous = now;
      record.durationMs = now - start;
      record.current = next;
      if (next) record.visits[next] = (record.visits[next] ?? 0) + 1;
      const tmp = path + '.tmp';
      try {
        if (!lstatSync(dir).isDirectory()) return;
        writeFileSync(tmp, JSON.stringify(record), { mode: 0o600, flag: 'wx', flush: !next });
        renameSync(tmp, path);
      } catch {
        // A failed diagnostic write must not alter the exit status of finish.
      }
    }
    checkpoint('start');
    prune(dir);
    return {
      pressure(limited) {
        if (record.outcome !== 'running' || typeof limited !== 'boolean') return;
        record.adaptiveAttempts = (record.adaptiveAttempts ?? 0) + 1;
        record.pressureLimitedAttempts = (record.pressureLimitedAttempts ?? 0) + Number(limited);
      },
      candidateWait(ms) {
        if (record.outcome !== 'running' || !validNumber(ms)) return;
        const total = (record.candidateWaitMs ?? 0) + ms;
        if (validCounter('candidateWaitMs', total)) record.candidateWaitMs = total;
      },
      verification(stats) {
        if (record.outcome !== 'running' || !checkCounts.every(key => Number.isSafeInteger(stats?.[key]) &&
            stats[key] >= 0 && Number.isSafeInteger((record[key] ?? 0) + stats[key]))) return;
        for (const key of checkCounts) record[key] = (record[key] ?? 0) + stats[key];
        // Resource timings are optional. Never lose the check counts from a
        // legacy adapter or allow an invalid timing to poison the whole run.
        for (const key of resourceCounters) {
          const value = stats[key];
          if (!validCounter(key, value)) continue;
          const previous = record[key] ?? 0;
          const next = key === 'resourceMaxWaitMs' ? Math.max(previous, value) : previous + value;
          if (validCounter(key, next)) record[key] = next;
        }
      },
      phase(name) {
        if (record.outcome === 'running') checkpoint(phases.has(name) ? name : 'other');
      },
      end(outcome, extra = {}) {
        if (record.outcome !== 'running') return;
        record.outcome = outcomes.has(outcome) ? outcome : 'other';
        for (const key of counters) if (validCounter(key, extra?.[key])) record[key] = extra[key];
        checkpoint(null);
      },
    };
  } catch {
    return { pressure() {}, candidateWait() {}, verification() {}, phase() {}, end() {} };
  }
}

function summarize(values) {
  values.sort((a, b) => a - b);
  const count = values.length;
  const rank = p => values[Math.ceil(count * p) - 1] ?? null;
  return { count, p50: rank(0.5), p95: rank(0.95), total: values.reduce((sum, n) => sum + n, 0) };
}

function cutoff(since, now) {
  if (since == null) return 0;
  const match = typeof since === 'string' && /^([1-9]\d{0,5})([mhd])$/.exec(since);
  if (!match) throw new Error('--since expects a positive interval such as 30m, 24h or 7d');
  return now - Number(match[1]) * { m: 60000, h: 3600000, d: 86400000 }[match[2]];
}

// Keep the existing started-at cohort for percentiles. Completion-based
// signals may include long finishes that started before the window.
function readRuns(stateDir, report, visit) {
  try {
    const dir = directory(stateDir, false);
    for (const file of readdirSync(dir)) {
      if (!runName.test(file)) continue;
      try {
        const path = join(dir, file);
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.size > 16384) throw new Error('Invalid metrics file');
        const row = JSON.parse(readFileSync(path, 'utf8'));
        if (row.version !== 1 || !validNumber(row.startedAt) || !validNumber(row.durationMs)
          || !row.phaseMs || typeof row.phaseMs !== 'object' || Array.isArray(row.phaseMs)
          || Object.entries(row.phaseMs).some(([key, ms]) => !phases.has(key) || !validNumber(ms))
          || baseCounters.some(key => Object.hasOwn(row, key) && !validNumber(row[key]))) {
          throw new Error('Invalid metrics record');
        }
        if (row.outcome !== 'running' && !outcomes.has(row.outcome)) throw new Error('Unknown outcome');
        visit(row, row.startedAt + Math.floor(row.durationMs));
      } catch { report.errors++; }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') report.errors++;
  }
}

// Use a supermajority of recent runs, giving one vote per finish regardless
// of retries. Only command-level waits count, avoiding feedback from our own
// candidate admission queue. Missing history leaves live sampling in control.
export function recentVerificationPressure(stateDir) {
  const now = Date.now();
  const samples = [];
  readRuns(stateDir, { errors: 0 }, (row, endedAt) => {
    if (endedAt < now - 86400000 || endedAt > now || row.outcome === 'running' ||
        !validCounter('resourceWaitMs', row.resourceWaitMs) ||
        !validCounter('resourceRunMs', row.resourceRunMs) || !row.resourceRunMs) return;
    samples.push({ endedAt, high: row.resourceWaitMs / row.resourceRunMs >= 0.25 });
  });
  const recent = samples.sort((a, b) => b.endedAt - a.endedAt).slice(0, 10);
  return recent.length >= 3 && recent.filter(sample => sample.high).length * 3 >= recent.length * 2;
}

// Each retained terminal run counts once, even if push retried. Source
// landings include pending, failed or superseded downstream delivery.
// This measures local finish completions, not unique remote commits.
export function reportFinishMetrics(stateDir, flags = {}) {
  const now = Date.now();
  const since = cutoff(flags.since, now);
  const report = { completed: 0, incomplete: 0, errors: 0, outcomes: {}, phases: {}, counters: {} };
  const rows = [];
  let landed = 0, sourceLanded = 0;
  readRuns(stateDir, report, (row, endedAt) => {
    if (endedAt >= since && endedAt <= now && row.outcome.startsWith('landed')) {
      sourceLanded++;
      if (row.outcome === 'landed') landed++;
    }
    if (row.startedAt < since) return;
    if (row.outcome === 'running') { report.incomplete++; return; }
    report.outcomes[row.outcome] = (report.outcomes[row.outcome] ?? 0) + 1;
    rows.push(row);
  });
  if (flags.since != null) {
    const hours = (now - since) / 3600000;
    report.throughput = { hours, landed, landedPerHour: landed / hours,
      sourceLanded, sourceLandedPerHour: sourceLanded / hours };
  }
  report.completed = rows.length;
  report.durationMs = summarize(rows.map(row => row.durationMs));
  for (const name of phases) {
    const values = rows.map(row => row.phaseMs[name]).filter(validNumber);
    if (values.length) report.phases[name] = summarize(values);
  }
  for (const key of counters) {
    const values = rows.map(row => row[key]).filter(value => validCounter(key, value));
    if (values.length) report.counters[key] = summarize(values);
  }
  return report;
}
