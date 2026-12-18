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
  cfg.adapters.verifyInputs = ['node', 'fixture-verifier.mjs'];
  await writeFile(configPath, JSON.stringify(cfg));
  await writeFile(path.join(root, '.gitignore'), 'verifier-mismatch.flag\n');
  await writeFile(
    path.join(root, 'fixture-verifier.mjs'),
    `
import { access } from 'node:fs/promises';
let text = ''; for await (const chunk of process.stdin) text += chunk;
const binding = JSON.parse(text); let mismatch = false;
try { await access('verifier-mismatch.flag'); mismatch = true; } catch {}
console.log(JSON.stringify({...binding, verified:true, module:mismatch ? 'wrong-module' : binding.module}));
`,
  );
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
  await writeFile(path.join(root, 'verifier-mismatch.flag'), 'mismatch');
  const mismatch = await run(root, 'check', options);
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error, /binding mismatch/);
  await rm(path.join(root, 'verifier-mismatch.flag'));
  const receiptPath = path.join(runtime, 'receipts', quality.runId, 'orders.json');
  const original = await readFile(receiptPath, 'utf8');
  const receipt = JSON.parse(original);
  assert.equal(receipt.revisionVerified, true);
  assert.equal(receipt.dependencyClosureVerified, true);
  receipt.dependencyClosureVerified = false;
  await writeFile(receiptPath, JSON.stringify(receipt));
  assert.equal((await run(root, 'check', options)).ok, true);
  receipt.dependencyClosureVerified = true;
  receipt.tasks[0].dependencyClosureVerified = false;
  await writeFile(receiptPath, JSON.stringify(receipt));
  assert.equal((await run(root, 'check', options)).ok, true);
  receipt.tasks[0].dependencyClosureVerified = true;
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

test('formal release rejects an unverified task that read an ignored undeclared file', async (t) => {
  const root = await fixture(t);
  const releasePath = path.join(root, '.vibe-coding/delivery/release.json');
  const release = JSON.parse(await readFile(releasePath, 'utf8'));
  release.environments.preview = { requireArtifact: false };
  await writeFile(releasePath, JSON.stringify(release));
  const qualityPath = path.join(root, '.vibe-coding/delivery/quality.json');
  const qualityConfig = JSON.parse(await readFile(qualityPath, 'utf8'));
  delete qualityConfig.modules.find((m) => m.id === 'orders').reuse;
  await writeFile(qualityPath, JSON.stringify(qualityConfig));
  await writeFile(path.join(root, '.gitignore'), '.ignored-input\n');
  await writeFile(path.join(root, '.ignored-input'), 'first');
  await writeFile(
    path.join(root, 'orders/check.mjs'),
    "\nimport { readFileSync } from 'node:fs';\nreadFileSync('.ignored-input');\n",
    { flag: 'a' },
  );
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  const revision = git('rev-parse', 'HEAD');
  const quality = await runQuality(root, { revision, pool: 'local' });
  assert.equal(quality.ok, true);
  const receipt = JSON.parse(
    await readFile(path.join(root, '.kit-delivery/receipts', quality.runId, 'orders.json'), 'utf8'),
  );
  assert.equal(receipt.dependencyClosureVerified, false);
  await writeFile(path.join(root, '.ignored-input'), 'changed but ignored by Git');
  const result = await run(root, 'check', { revision, runId: quality.runId, environment: 'preview' });
  assert.equal(result.ok, false);
  assert.match(result.error, /Unverified dependency closure/);
  const receiptPath = path.join(root, '.kit-delivery/receipts', quality.runId, 'orders.json');
  receipt.dependencyClosureVerified = true;
  await writeFile(receiptPath, JSON.stringify(receipt));
  const taskOnly = await run(root, 'check', { revision, runId: quality.runId, environment: 'preview' });
  assert.equal(taskOnly.ok, false);
  assert.match(taskOnly.error, /Unverified dependency closure/);
});

test('bound trusted verifier can establish an otherwise unverified task for this candidate', async (t) => {
  const root = await fixture(t);
  const releasePath = path.join(root, '.vibe-coding/delivery/release.json');
  const release = JSON.parse(await readFile(releasePath, 'utf8'));
  release.environments.preview = { requireArtifact: false };
  release.adapters.verifyInputs = ['node', 'fixture-verifier.mjs'];
  await writeFile(releasePath, JSON.stringify(release));
  const qualityPath = path.join(root, '.vibe-coding/delivery/quality.json');
  const qualityConfig = JSON.parse(await readFile(qualityPath, 'utf8'));
  delete qualityConfig.modules.find((m) => m.id === 'orders').reuse;
  await writeFile(qualityPath, JSON.stringify(qualityConfig));
  // Fixture simulates independent producer attestations; it is not a production verifier.
  await writeFile(
    path.join(root, 'fixture-verifier.mjs'),
    `
import {readFile} from 'node:fs/promises';
let text=''; for await (const chunk of process.stdin) text += chunk;
const request=JSON.parse(text);
const evidence=JSON.parse(await readFile('.kit-delivery/attestations/'+request.module+'.json','utf8'));
if (Object.keys(request).some(key => request[key] !== evidence[key])) process.exit(2);
console.log(JSON.stringify({...evidence, verified:true}));
`,
  );
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  const revision = git('rev-parse', 'HEAD');
  const quality = await runQuality(root, { revision, pool: 'local' });
  assert.equal(quality.ok, true);
  const attestationDir = path.join(root, '.kit-delivery/attestations');
  await mkdir(attestationDir, { recursive: true });
  for (const module of ['orders', 'stock', 'client']) {
    const raw = await readFile(path.join(root, '.kit-delivery/receipts', quality.runId, `${module}.json`), 'utf8');
    const receipt = JSON.parse(raw);
    if (module === 'orders') assert.equal(receipt.dependencyClosureVerified, false);
    const binding = {
      project: 'demo',
      module,
      revision,
      runId: quality.runId,
      environment: 'preview',
      inputDigest: receipt.inputDigest,
      receiptDigest: createHash('sha256').update(JSON.stringify(receipt)).digest('hex'),
    };
    await writeFile(path.join(attestationDir, `${module}.json`), JSON.stringify(binding));
  }
  const options = { revision, runId: quality.runId, environment: 'preview' };
  assert.equal((await run(root, 'check', options)).ok, true);
  const attestationPath = path.join(attestationDir, 'orders.json');
  const binding = JSON.parse(await readFile(attestationPath, 'utf8'));
  binding.receiptDigest = '0'.repeat(64);
  await writeFile(attestationPath, JSON.stringify(binding));
  assert.equal((await run(root, 'check', options)).ok, false);
});

test('candidate integrations overlap, honor dependencies and resource exclusion, and continue after failures', async (t) => {
  const root = await fixture(t);
  const releasePath = path.join(root, '.vibe-coding/delivery/release.json');
  const cfg = JSON.parse(await readFile(releasePath, 'utf8'));
  cfg.maxParallel = 3;
  const scenario = (id, extra = {}) => ({
    id,
    command: ['node', 'integration/parallel-fixture.mjs', id],
    inputs: ['integration/parallel-fixture.mjs'],
    timeoutMs: 5000,
    ...extra,
  });
  cfg.integrations = [
    scenario('one'),
    scenario('two'),
    scenario('failure'),
    scenario('after', { dependsOn: ['one'], reason: 'Consumes one result' }),
    scenario('blocked', { dependsOn: ['failure'], reason: 'Requires successful predecessor' }),
    scenario('locked-one', { execution: 'exclusive', exclusiveResource: 'fixture', reason: 'Shared fixture' }),
    scenario('locked-two', { execution: 'exclusive', exclusiveResource: 'fixture', reason: 'Shared fixture' }),
  ];
  await writeFile(releasePath, JSON.stringify(cfg));
  await writeFile(
    path.join(root, 'integration/parallel-fixture.mjs'),
    `
import {appendFileSync} from 'node:fs';
const name=process.argv[2];
if (!process.env.KIT_DELIVERY_TASK_DIR || process.env.KIT_DELIVERY_TASK_DIR !== process.env.TMPDIR || process.env.KIT_DELIVERY_WORKERS !== '1') process.exit(5);
const record = (event) => appendFileSync('.kit-delivery/parallel-events', JSON.stringify({name,event,time:Date.now(),dir:process.env.TMPDIR})+'\\n');
record('start'); await new Promise(resolve=>setTimeout(resolve,350)); record('end');
console.log(JSON.stringify({passed:name === 'failure' ? 0 : 1,failed:name === 'failure' ? 1 : 0,skipped:0}));
if (name === 'failure') process.exitCode=1;
`,
  );
  const quality = await runQuality(root, { revision: 'demo-1', pool: 'local' });
  assert.equal(quality.ok, true);
  const standalone = await run(root, 'integration', { integration: 'after', revision: 'demo-1' });
  assert.equal(standalone.ok, false);
  assert.match(standalone.error, /prerequisites/);
  const result = await run(root, 'check', { revision: 'demo-1', runId: quality.runId });
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.results.map((x) => x.id),
    cfg.integrations.map((x) => x.id),
  );
  const byId = Object.fromEntries(result.results.map((x) => [x.id, x]));
  assert.equal(byId.one.status, 'passed');
  assert.equal(byId.two.status, 'passed');
  assert.equal(byId.failure.status, 'failed');
  assert.equal(byId.after.status, 'passed');
  assert.equal(byId.blocked.status, 'blocked');
  assert.equal(byId['locked-one'].status, 'passed');
  assert.equal(byId['locked-two'].status, 'passed');
  assert.ok(result.peakConcurrency >= 2 && result.peakConcurrency <= 3);
  assert.ok(result.results.every((x) => x.queueMs >= 0 && x.durationMs >= 0));
  const events = (await readFile(path.join(root, '.kit-delivery/parallel-events'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  const event = (name, type) => events.find((e) => e.name === name && e.event === type);
  assert.ok(
    event('one', 'start').time < event('two', 'end').time && event('two', 'start').time < event('one', 'end').time,
  );
  assert.ok(event('after', 'start').time >= event('one', 'end').time);
  assert.ok(event('locked-two', 'start').time >= event('locked-one', 'end').time);
  const dirs = events.filter((e) => e.event === 'start').map((e) => e.dir);
  assert.equal(new Set(dirs).size, dirs.length);
});


test('candidate rejects a sharded receipt with a missing shard', async (t) => {
  const root = await fixture(t);
  const qualityPath = path.join(root, '.vibe-coding/delivery/quality.json');
  const cfg = JSON.parse(await readFile(qualityPath, 'utf8'));
  const task = cfg.modules.find((m) => m.id === 'orders').tasks[0];
  task.command = ['node', 'orders/shard-fixture.mjs', '{files}'];
  task.shardFiles = ['orders/first.txt', 'orders/second.txt'];
  task.shardCount = 2;
  await writeFile(qualityPath, JSON.stringify(cfg));
  await writeFile(path.join(root, 'orders/first.txt'), 'first');
  await writeFile(path.join(root, 'orders/second.txt'), 'second');
  await writeFile(
    path.join(root, 'orders/shard-fixture.mjs'),
    `
import {readFileSync} from 'node:fs';
for (const file of process.argv.slice(2)) readFileSync(file);
console.log(JSON.stringify({passed:process.argv.length-2,failed:0,skipped:0}));
`,
  );
  const quality = await runQuality(root, { revision: 'demo-1', pool: 'local' });
  assert.equal(quality.ok, true);
  const options = { revision: 'demo-1', runId: quality.runId };
  assert.equal((await run(root, 'check', options)).ok, true);
  const receiptPath = path.join(root, '.kit-delivery/receipts', quality.runId, 'orders.json');
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  assert.ok(receipt.tasks[0].shards.length > 0);
  receipt.tasks[0].shards.pop();
  await writeFile(receiptPath, JSON.stringify(receipt));
  const result = await run(root, 'check', options);
  assert.equal(result.ok, false);
  assert.match(result.error, /shard evidence/);
});

test('delivery policy requires confirmed exact proof, rejects drift before and after deployment', async (t) => {
  const root = await fixture(t);
  const configPath = path.join(root, '.vibe-coding/delivery/release.json');
  const cfg = JSON.parse(await readFile(configPath, 'utf8'));
  cfg.environments.dev.requireDelivery = true;
  await writeFile(configPath, JSON.stringify(cfg));
  assert.match((await run(root, 'check')).error, /verifyDelivery/);

  for (const action of ['verifyDelivery', 'deploy', 'readback', 'rollback'])
    cfg.adapters[action] = ['node', 'delivery.mjs', action];
  await writeFile(configPath, JSON.stringify(cfg));
  await writeFile(path.join(root, 'delivery.mjs'), `
import { readFileSync, writeFileSync } from 'node:fs';
const payload = JSON.parse(readFileSync(0, 'utf8'));
const state = '.kit-delivery/proof.json';
const proof = JSON.parse(readFileSync(state));
const action = process.argv[2];
if (action === 'verifyDelivery') {
  if (proof.next) writeFileSync(state, JSON.stringify(proof.next));
  console.log(JSON.stringify({...payload, ...proof}));
} else {
  const { revision, environment } = payload.candidate;
  if (action === 'deploy' && proof.mutate) writeFileSync(state, '{}');
  console.log(JSON.stringify({ revision, environment, artifactSha256: null }));
}
`);
  const quality = await runQuality(root, { revision: 'demo-1', pool: 'local' });
  assert.equal(quality.ok, true);
  const opts = { revision: 'demo-1', runId: quality.runId };
  const proof = { confirmed: true, proofDigest: 'a'.repeat(64) };
  const changed = { ...proof, proofDigest: 'b'.repeat(64) };
  const put = (patch) => writeFile(path.join(root, '.kit-delivery/proof.json'), JSON.stringify({ ...proof, ...patch }));
  for (const invalid of [
    { confirmed: false }, { proofDigest: 'invalid' }, { project: 'other' }, { environment: 'stg' },
    { revision: 'other' }, { artifactSha256: 'a'.repeat(64) },
  ]) {
    await put(invalid);
    assert.match((await run(root, 'deploy', { ...opts, check: true })).error, /Delivery not confirmed/);
  }
  await put({ next: changed });
  assert.match((await run(root, 'check', opts)).error, /Candidate changed/);
  await put({});
  const candidate = await run(root, 'check', opts);
  assert.equal(candidate.ok, true, candidate.error);
  assert.equal(candidate.candidate.deliveryProofDigest, proof.proofDigest);
  const deploy = { ...opts, candidate: candidate.evidencePath, approve: 'yes' };
  await put(changed);
  assert.match((await run(root, 'deploy', deploy)).error, /stale/);
  await put({});
  const deployed = await run(root, 'deploy', deploy);
  assert.equal(deployed.ok, true, deployed.error);
  await put(changed);
  const rollback = { deployment: deployed.evidencePath, environment: 'dev', check: true };
  assert.match((await run(root, 'rollback', rollback)).error, /Delivery proof/);
  await put({ mutate: true });
  assert.match((await run(root, 'deploy', deploy)).error, /reconcile/);
  await put({});
  assert.match((await run(root, 'deploy', deploy)).error, /Unreconciled/);
});
