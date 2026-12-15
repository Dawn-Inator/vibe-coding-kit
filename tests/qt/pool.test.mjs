import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPool } from '../../src/pool/index.mjs';
test('exclusive mode serializes tasks on the physical host', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pool-exclusive-'));
  try {
    await mkdir(path.join(root, '.vibe-coding/delivery'), { recursive: true });
    await writeFile(
      path.join(root, '.vibe-coding/delivery/pool.json'),
      JSON.stringify({
        version: 1,
        mode: 'exclusive',
        hosts: [
          {
            id: 'local',
            environment: 'local',
            capabilities: ['node'],
            slots: 4,
            resources: { cpu: 4, memoryMb: 100, db: 0, diskMb: 100 },
            projects: ['*'],
            modules: ['*'],
          },
        ],
      }),
    );
    const pool = createPool(root, { pool: 'exclusive' });
    let active = 0,
      max = 0;
    const req = { project: 'project', module: 'module', task: 'task', runId: 'run', resources: { cpu: 1 } };
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    const first = pool.schedule(req, async () => {
      max = Math.max(max, ++active);
      await gate;
      active--;
    });
    const second = pool.schedule({ ...req, task: 'second' }, async () => {
      max = Math.max(max, ++active);
      active--;
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(active, 1);
    release();
    await Promise.all([first, second]);
    assert.equal(max, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('failed task releases pool capacity for the next task', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pool-errors-'));
  try {
    const pool = createPool(root);
    const req = {
      project: 'project',
      module: 'module',
      task: 'bad',
      runId: 'run',
      exclusiveResource: 'database',
    };
    const first = pool.schedule(req, async () => {
      throw new Error('failure');
    });
    const next = pool.schedule({ ...req, task: 'next' }, async () => 42);
    await assert.rejects(first, /failure/);
    assert.equal(await next, 42);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
