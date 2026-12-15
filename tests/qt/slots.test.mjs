import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withHostBudget } from '../../src/github-delivery/slots.mjs';
function fixture(capacity = true) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'budget-')));
  if (capacity)
    writeFileSync(
      join(directory, 'kit-delivery-capacity.json'),
      JSON.stringify({ version: 1, slots: 2, resources: { cpu: 2, memoryMb: 1024 } }),
    );
  return directory;
}
test('shared capacity rejects oversubscription and releases', async () => {
  const directory = fixture();
  try {
    await withHostBudget({ directory, resources: { cpu: 1, memoryMb: 512 } }, async () => {
      await withHostBudget({ directory, resources: { cpu: 1, memoryMb: 512 } }, async () => {
        await assert.rejects(withHostBudget({ directory, waitMs: 0 }, async () => {}));
      });
    });
    await withHostBudget({ directory, slots: 2, resources: { cpu: 2, memoryMb: 1024 } }, async () => {});
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test('exclusive and legacy locks block and callback errors release', async () => {
  const directory = fixture();
  try {
    await assert.rejects(
      withHostBudget({ directory, exclusive: true }, async () => {
        await assert.rejects(withHostBudget({ directory, waitMs: 0 }, async () => {}));
        throw Error('failure');
      }),
    );
    await withHostBudget({ directory }, async () => {});
    mkdirSync(join(directory, 'kit-delivery-host.lock'));
    await assert.rejects(withHostBudget({ directory, waitMs: 0 }, async () => {}));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test('without capacity the conservative lock is exclusive', async () => {
  const directory = fixture(false);
  try {
    await withHostBudget({ directory }, async () =>
      assert.rejects(withHostBudget({ directory, waitMs: 0 }, async () => {})),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test('named exclusive resources coordinate across processes', async () => {
  const { spawnSync } = await import('node:child_process');
  const { pathToFileURL } = await import('node:url');
  const directory = fixture();
  try {
    await withHostBudget({ directory, exclusiveResource: 'database' }, async () => {
      const module = pathToFileURL(
        new URL('../../src/github-delivery/slots.mjs', import.meta.url).pathname,
      ).href;
      const child = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import {withHostBudget} from ${JSON.stringify(module)}; await withHostBudget({directory:${JSON.stringify(directory)},exclusiveResource:'database',waitMs:0},async()=>{});`,
        ],
        { encoding: 'utf8' },
      );
      assert.notEqual(child.status, 0);
      await withHostBudget({ directory, exclusiveResource: 'other', waitMs: 0 }, async () => {});
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test('symlinked budget state is rejected', async () => {
  const { symlinkSync } = await import('node:fs');
  const directory = fixture();
  try {
    const lock = join(directory, 'kit-delivery-host.lock');
    mkdirSync(lock, { mode: 0o700 });
    symlinkSync(join(directory, 'kit-delivery-capacity.json'), join(lock, 'slots.json'));
    await assert.rejects(withHostBudget({ directory, waitMs: 0 }, async () => {}));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test('GitHub quality fails before API if host lock directory is missing', async () => {
  const { quality } = await import('../../src/github-delivery/cli.mjs');
  let calls = 0;
  await assert.rejects(
    quality({}, async () => {
      calls++;
    }),
  );
  assert.equal(calls, 0);
});
test('quality negotiates pool protocol and holds exclusive fallback for old revisions',async()=>{const {runWithQualityBudget}=await import('../../src/github-delivery/cli.mjs');const directory=fixture();try{await runWithQualityBudget(directory,{},async owned=>{assert.equal(owned,true);await assert.rejects(withHostBudget({directory,waitMs:0},async()=>{}));});await runWithQualityBudget(directory,{HOST_BUDGET_VERSION:1},async owned=>{assert.equal(owned,false);await withHostBudget({directory,waitMs:0},async()=>{});});await runWithQualityBudget(directory,{HOST_BUDGET_VERSION:2},async owned=>{assert.equal(owned,true);await assert.rejects(withHostBudget({directory,waitMs:0},async()=>{}));});}finally{rmSync(directory,{recursive:true,force:true});}});
