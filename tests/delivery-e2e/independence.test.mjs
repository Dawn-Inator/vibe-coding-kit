import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = resolve(fileURLToPath(new URL('../../cli.mjs', import.meta.url)));
const pause = (ms) => new Promise((resolvePause) => setTimeout(resolvePause, ms));

function start(root, ...args) {
  const child = spawn(process.execPath, [cli, 'delivery', ...args, '--project-root', root], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk;
  });
  const done = new Promise((resolveDone, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      try {
        resolveDone({ code, result: JSON.parse(stdout), stderr });
      } catch {
        reject(new Error(`Invalid CLI JSON (${code}): ${stdout}\n${stderr}`));
      }
    });
  });
  return { child, done };
}

async function command(root, ...args) {
  return start(root, ...args).done;
}

async function waitForReceipt(root, module, until) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    let runs = [];
    try {
      runs = await readdir(join(root, '.kit-delivery/runs'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    for (const runId of runs) {
      try {
        const content = await readFile(join(root, '.kit-delivery/receipts', runId, `${module}.json`), 'utf8');
        if (!content.trim()) continue;
        const receipt = JSON.parse(content);
        if (receipt.status === 'passed') return receipt;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    if (until()) throw new Error(`${module} did not finish before the whole run`);
    await pause(25);
  }
  throw new Error(`Timed out waiting for ${module}`);
}

const outcomes = [];
for (const layout of ['shared', 'dedicated', 'mixed']) {
  test(`independent delivery in ${layout} layout`, { timeout: 60000 }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'kit-delivery-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const init = await command(
      root,
      'init',
      '--components',
      'quality,pool,release',
      '--pool',
      layout,
      '--example',
      'yes',
    );
    assert.equal(init.code, 0, init.stderr);
    assert.equal((await command(root, 'doctor')).code, 0);
    await writeFile(join(root, 'stock/fail.flag'), 'failure\n');
    await writeFile(join(root, 'client/slow.flag'), 'delay\n');
    const running = start(root, 'quality', 'run', '--revision', 'demo-1');
    let ended = false;
    running.done.finally(() => {
      ended = true;
    });
    const orders = await waitForReceipt(root, 'orders', () => ended);
    const initial = await running.done;
    assert.notEqual(initial.code, 0, 'stock failure must fail the run');
    const receipts = initial.result.receipts;
    assert.equal(receipts.find((r) => r.module === 'stock').status, 'failed');
    assert.equal(receipts.find((r) => r.module === 'client').status, 'passed');
    const ordersPath = join(root, '.kit-delivery/receipts', orders.runId, 'orders.json');
    const savedOrders = await readFile(ordersPath, 'utf8');
    await rm(join(root, 'stock/fail.flag'));
    const retry = await command(
      root,
      'quality',
      'retry',
      '--revision',
      'demo-1',
      '--module',
      'stock',
      '--run-id',
      initial.result.runId,
    );
    assert.equal(retry.code, 0, retry.stderr);
    assert.deepEqual(
      retry.result.receipts.map((r) => r.module),
      ['stock'],
    );
    assert.equal(retry.result.receipts[0].status, 'passed');
    assert.equal(await readFile(ordersPath, 'utf8'), savedOrders);
    await writeFile(join(root, 'integration/e2e-fail.flag'), 'failure\n');
    const runs = JSON.stringify({
      orders: initial.result.runId,
      client: initial.result.runId,
      stock: retry.result.runId,
    });
    const release = await command(root, 'release', 'check', '--revision', 'demo-1', '--runs', runs);
    assert.notEqual(release.code, 0, 'checkout failure must prevent release');
    assert.equal(release.result.results.find((r) => r.id === 'contract').status, 'passed');
    const checkout = release.result.results.find((r) => r.id === 'checkout');
    assert.equal(checkout.status, 'failed');
    assert.equal(checkout.exitCode, 1);
    assert.equal(await readFile(ordersPath, 'utf8'), savedOrders);
    await rm(join(root, 'integration/e2e-fail.flag'));
    const recovered = await command(root, 'release', 'check', '--revision', 'demo-1', '--runs', runs);
    assert.equal(recovered.code, 0, JSON.stringify(recovered.result));
    assert.deepEqual(
      recovered.result.results.map((r) => r.status),
      ['passed', 'passed'],
    );
    assert.equal(await readFile(ordersPath, 'utf8'), savedOrders);
    outcomes.push({
      inputs: [orders, receipts.find((r) => r.module === 'client'), retry.result.receipts[0]].map(
        (r) => r.inputDigest,
      ),
      statuses: recovered.result.results.map((r) => r.status),
    });
    assert.equal((await command(root, 'upgrade', '--check')).code, 0);
    assert.equal((await command(root, 'disable', '--components', 'release')).code, 0);
    assert.equal((await command(root, 'doctor')).code, 0);
  });
}

test('layouts preserve inputs and conclusions', () => {
  assert.equal(outcomes.length, 3);
  assert.deepEqual(outcomes[1], outcomes[0]);
  assert.deepEqual(outcomes[2], outcomes[0]);
});
