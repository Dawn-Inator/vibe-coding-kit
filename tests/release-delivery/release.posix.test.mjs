// platform-gate: posix-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execute } from '../../src/release/index.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'release-evidence-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('isolated timeout stops a subprocess tree and cleans its private scratch', async (t) => {
  const root = await fixture(t);
  await writeFile(
    path.join(root, 'timeout-fixture.mjs'),
    `
import {spawn} from 'node:child_process';
console.log(JSON.stringify({scratch:process.env.KIT_DELIVERY_TASK_DIR, pid:process.pid, workers:process.env.KIT_DELIVERY_WORKERS}));
spawn(process.execPath, ['-e', "setTimeout(()=>require('fs').writeFileSync('late-child','leaked'),1500)"], {stdio:'ignore'});
setInterval(()=>{}, 1000);
`,
  );
  const result = await execute(['node', 'timeout-fixture.mjs'], root, undefined, 800, true);
  assert.equal(result.timedOut, true);
  const { scratch, pid, workers } = JSON.parse(result.stdout.trim());
  assert.ok(scratch);
  assert.equal(workers, '1');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await assert.rejects(access(scratch));
  await new Promise((resolve) => setTimeout(resolve, 1700));
  await assert.rejects(access(path.join(root, 'late-child')));
});
