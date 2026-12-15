import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runQuality } from '../../src/quality/index.mjs';
import { run } from '../../src/release/index.mjs';

const templates = fileURLToPath(new URL('../../templates/delivery/', import.meta.url));
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'release-evidence-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(path.join(templates, 'example'), root, { recursive: true });
  await mkdir(path.join(root, '.vibe-coding/delivery'), { recursive: true });
  for (const name of ['quality.json', 'release.json'])
    await cp(path.join(templates, name), path.join(root, '.vibe-coding/delivery', name));
  return root;
}

test('independent integration and candidate fail closed for missing, stale and failed evidence', async (t) => {
  const root = await fixture(t);
  assert.equal((await run(root, 'integration', { integration: 'contract', revision: 'demo-1' })).ok, true);
  assert.equal((await run(root, 'check', { revision: 'demo-1', runId: 'r-missing' })).ok, false);
  const quality = await runQuality(root, { revision: 'demo-1', pool: 'local' });
  assert.equal(quality.ok, true);
  const opts = { revision: 'demo-1', runId: quality.runId };
  assert.equal((await run(root, 'check', opts)).ok, true);
  const receiptPath = path.join(root, '.kit-delivery/receipts', quality.runId, 'orders.json');
  const receiptBefore = await readFile(receiptPath, 'utf8');
  await writeFile(path.join(root, 'integration/e2e-fail.flag'), 'fail');
  assert.equal((await run(root, 'check', opts)).ok, false);
  assert.equal(await readFile(receiptPath, 'utf8'), receiptBefore);
  await rm(path.join(root, 'integration/e2e-fail.flag'));
  await writeFile(path.join(root, 'shared/api.mjs'), '\n// changed\n', { flag: 'a' });
  assert.equal((await run(root, 'check', opts)).ok, false);
});

test('partial receipts, artifact mismatch and missing live adapters block release', async (t) => {
  const root = await fixture(t);
  const quality = await runQuality(root, { revision: 'demo-1', pool: 'local' });
  const opts = { revision: 'demo-1', runId: quality.runId };
  const candidate = await run(root, 'check', opts);
  assert.equal(candidate.ok, true);
  assert.equal(
    (await run(root, 'deploy', { ...opts, candidate: candidate.evidencePath, approve: 'yes' })).ok,
    false,
  );
  const receiptPath = path.join(root, '.kit-delivery/receipts', quality.runId, 'orders.json');
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  receipt.tasks = [];
  await writeFile(receiptPath, JSON.stringify(receipt));
  assert.equal((await run(root, 'check', opts)).ok, false);
  assert.equal((await run(root, 'check', { ...opts, environment: 'prod' })).ok, false);
});

test('configured deployment and rollback read back the selected immutable candidate', async (t) => {
  const root = await fixture(t);
  const configPath = path.join(root, '.vibe-coding/delivery/release.json');
  const cfg = JSON.parse(await readFile(configPath, 'utf8'));
  cfg.adapters = Object.fromEntries(
    ['deploy', 'readback', 'rollback'].map((action) => [action, ['node', 'adapter.mjs', action]]),
  );
  await writeFile(configPath, JSON.stringify(cfg));
  await writeFile(
    path.join(root, 'adapter.mjs'),
    `
import { readFile, writeFile, access } from 'node:fs/promises';
let input = ''; for await (const part of process.stdin) input += part;
const payload = JSON.parse(input); const state = '.kit-delivery/adapter-state.json';
if (process.argv[2] !== 'readback') {
  if (payload.approval !== 'yes') process.exit(2);
  const c = payload.candidate;
  await writeFile(state, JSON.stringify({environment:c.environment, revision:c.revision, artifactSha256:c.artifact?.sha256 || null}));
  try { await access('fail-adapter.flag'); process.exit(3); } catch {}
}
console.log(process.argv[2] === 'readback' ? await readFile(state, 'utf8') : JSON.stringify({accepted:true}));
`,
  );
  const quality = await runQuality(root, { revision: 'demo-1', pool: 'local' });
  assert.equal(quality.ok, true);
  const options = { revision: 'demo-1', runId: quality.runId };
  const candidate = await run(root, 'check', options);
  assert.equal(candidate.ok, true);
  assert.equal((await run(root, 'deploy', { ...options, candidate: candidate.evidencePath })).ok, false);
  const deployed = await run(root, 'deploy', { ...options, candidate: candidate.evidencePath, approve: 'yes' });
  assert.equal(deployed.ok, true);
  assert.equal(deployed.readback.revision, 'demo-1');
  const preview = await run(root, 'rollback', {
    deployment: deployed.evidencePath,
    environment: 'dev',
    check: true,
  });
  assert.equal(preview.ok, true);
  const rollback = await run(root, 'rollback', {
    deployment: deployed.evidencePath,
    environment: 'dev',
    approve: 'yes',
  });
  assert.equal(rollback.ok, true);
  assert.equal(rollback.readback.revision, 'demo-1');
  await writeFile(path.join(root, 'fail-adapter.flag'), 'fail');
  assert.equal(
    (await run(root, 'deploy', { ...options, candidate: candidate.evidencePath, approve: 'yes' })).ok,
    false,
  );
  await rm(path.join(root, 'fail-adapter.flag'));
  assert.match(
    (await run(root, 'deploy', { ...options, candidate: candidate.evidencePath, approve: 'yes' })).error,
    /Unreconciled/,
  );
  assert.equal((await run(root, 'reconcile', { environment: 'dev', approve: 'yes' })).ok, true);
  assert.equal(
    (await run(root, 'deploy', { ...options, candidate: candidate.evidencePath, approve: 'yes' })).ok,
    true,
  );
});

test('integration does not inherit secrets or persist command output', async (t) => {
  const root = await fixture(t);
  const configPath = path.join(root, '.vibe-coding/delivery/release.json');
  const cfg = JSON.parse(await readFile(configPath, 'utf8'));
  cfg.integrations[0].command = ['node', 'integration/private-check.mjs'];
  await writeFile(configPath, JSON.stringify(cfg));
  await writeFile(
    path.join(root, 'integration/private-check.mjs'),
    `
if (process.env.TEST_RELEASE_SECRET) process.exit(4);
console.error('private-output');
console.log(JSON.stringify({passed:1,failed:0,skipped:0,secret:'private-output'}));
`,
  );
  process.env.TEST_RELEASE_SECRET = 'private-value';
  try {
    const result = await run(root, 'integration', { integration: 'contract', revision: 'demo-1' });
    assert.equal(result.ok, true);
    assert.doesNotMatch(JSON.stringify(result), /private-output|private-value/);
    assert.doesNotMatch(
      await readFile(path.join(root, result.evidencePath), 'utf8'),
      /private-output|private-value/,
    );
  } finally {
    delete process.env.TEST_RELEASE_SECRET;
  }
});

test('formal environments require verified receipts and a clean checkout at the exact commit', async (t) => {
  const root = await fixture(t);
  const configPath = path.join(root, '.vibe-coding/delivery/release.json');
  const cfg = JSON.parse(await readFile(configPath, 'utf8'));
  cfg.environments.preview = { requireArtifact: false };
  await writeFile(configPath, JSON.stringify(cfg));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  const revision = git('rev-parse', 'HEAD');
  const labels = await runQuality(root, { revision: 'demo-1', pool: 'local' });
  assert.equal(labels.ok, true);
  assert.equal((await run(root, 'check', { revision: 'demo-1', runId: labels.runId })).ok, true);
  for (const environment of ['stg', 'prod', 'preview']) {
    const result = await run(root, 'check', { revision: 'demo-1', runId: labels.runId, environment });
    assert.equal(result.ok, false);
    assert.match(result.error, /full Git SHA/);
  }
  const quality = await runQuality(root, { revision, pool: 'local' });
  assert.equal(quality.ok, true);
  const runtime = path.join(root, '.kit-delivery');
  await mkdir(path.join(runtime, 'artifacts'), { recursive: true });
  const bytes = Buffer.from('synthetic test fixture');
  await writeFile(path.join(runtime, 'fixture.bin'), bytes);
  await writeFile(
    path.join(runtime, 'artifacts', 'artifact-fixture.json'),
    JSON.stringify({
      id: 'artifact-fixture',
      project: 'demo',
      revision,
      environment: 'stg',
      file: '.kit-delivery/fixture.bin',
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }),
  );
  const options = { revision, runId: quality.runId, environment: 'stg', artifact: 'artifact-fixture' };
  assert.equal((await run(root, 'check', options)).ok, true);
  const receiptPath = path.join(runtime, 'receipts', quality.runId, 'orders.json');
  const original = await readFile(receiptPath, 'utf8');
  const receipt = JSON.parse(original);
  assert.equal(receipt.revisionVerified, true);
  receipt.revisionVerified = false;
  await writeFile(receiptPath, JSON.stringify(receipt));
  assert.equal((await run(root, 'check', options)).ok, false);
  await writeFile(receiptPath, original);
  const wrong = await run(root, 'check', { ...options, revision: '0'.repeat(40) });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /clean checkout at the exact revision/);
  await writeFile(path.join(root, 'orders/service.mjs'), '\n// uncommitted\n', { flag: 'a' });
  const dirty = await run(root, 'check', options);
  assert.equal(dirty.ok, false);
  assert.match(dirty.error, /clean checkout at the exact revision/);
});
