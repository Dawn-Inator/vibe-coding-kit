import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireResourcesSync } from '../../src/quality/resource-pool.mjs';

const [mode, id, lane, probe] = process.argv.slice(2);
const common = realpathSync(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'],
  { encoding: 'utf8' }).trim());
const capacities = { candidate: 1, compile: 1, contract: 1 };
const request = mode === 'serial' ? { candidate: 1 } : { [lane]: 1 };
const lease = acquireResourcesSync(common, capacities, request, { timeoutMs: 120000 });
try {
  // An independent exclusive file catches double admission even if clocks have low resolution.
  const sentinel = join(probe, mode === 'serial' ? 'candidate' : lane);
  writeFileSync(sentinel, id, { flag: 'wx' });
  try {
    const started = performance.now();
    const result = spawnSync('go', ['test', '-count=1', '-v', '.'], {
      encoding: 'utf8', timeout: 90000,
      env: { ...process.env, PROBE: probe, MODE: mode, LANE: lane, JOB: id },
    });
    if (result.error) throw result.error;
    if (result.signal || !result.stdout.includes('=== RUN   TestWork')) {
      throw new Error(result.stderr + result.stdout);
    }
    console.log(JSON.stringify({
      common, id, lane, waitMs: lease.waitMs, runMs: Math.round(performance.now() - started),
      status: result.status, output: result.stdout + result.stderr,
    }));
  } finally {
    unlinkSync(sentinel);
  }
} finally {
  lease.release();
}
