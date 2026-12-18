import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planImpact, gitChangedPaths, createEvidenceSession, runImpactPlan } from '../../src/quality/impact.mjs';

const candidateSha = 'a'.repeat(40);
const nextSha = 'b'.repeat(40);
const reuse = { deterministic: true, isolated: true };
const inputs = {
  policyDigest: 'b'.repeat(64), inputDigest: 'c'.repeat(64),
  environmentDigest: 'd'.repeat(64), dependencyDigest: 'e'.repeat(64),
};
const graph = () => ({
  modules: [
    { id: 'core', inputs: ['src/core'], tasks: ['compile'] },
    { id: 'service', inputs: ['src/api'], tasks: ['unit'], dependsOn: ['core'] },
    { id: 'app', inputs: ['web'], tasks: ['web'], dependsOn: ['service'] },
    { id: 'other', inputs: ['src/core2'], tasks: ['independent'] },
  ],
  tasks: [
    { id: 'unit', dependsOn: ['compile'], reason: 'requires build', reuse },
    { id: 'compile', command: ['build'], reuse },
    { id: 'independent' },
    { id: 'web', dependsOn: ['unit'], reason: 'requires unit', reuse },
  ],
  changedPaths: ['src/core/file.js'],
  globalInputs: ['lock'],
});
const create = (execute) => createEvidenceSession({ project: 'demo', trustDomain: 'private', execute });
const pass = ({ id }) => ({ id, status: 'passed' });

test('literal path ownership, transitive consumers, DAG prerequisites, full fallback', () => {
  const data = graph();
  assert.deepEqual(planImpact(data).modules, ['core', 'service', 'app']);
  assert.deepEqual(planImpact({ ...data, changedPaths: ['src/core2/file'] }).modules, ['other']);
  assert.deepEqual(planImpact({ ...data, changedPaths: ['web'] }).tasks.map((t) => t.id), ['unit','compile','web']);
  for (const changedPaths of [null, [], ['lock'], ['../x'], ['src/api/new', 'new']]) {
    const result = planImpact({ ...data, changedPaths });
    assert.equal(result.full, true);
    assert.equal(result.tasks.length, 4);
  }
  assert.deepEqual(planImpact({ ...data, changedPaths: ['new'] }).unknownPaths, ['new']);
  assert.equal(planImpact({ ...data, tasks: [...data.tasks, { id: 'unmapped' }] }).full, true);
  data.tasks[2].dependsOn = ['compile'];
  data.tasks[2].reason = 'same compiler';
  data.changedPaths = ['web'];
  const dependent = planImpact(data);
  assert.deepEqual(dependent.modules, ['app']);
  assert.deepEqual(dependent.tasks.map((t) => t.id), ['unit', 'compile', 'web']);
});

test('malformed mappings, cycles and ambiguous serialization fail closed even for unselected modules', () => {
  for (const mutate of [
    (g) => { g.modules[0].dependsOn = ['app']; },
    (g) => { g.modules[3].dependsOn = ['absent']; },
    (g) => { g.modules[3].tasks = ['missing']; },
    (g) => { g.modules[0].inputs = ['../input']; },
    (g) => { g.tasks[1].dependsOn = ['web']; g.tasks[1].reason = 'broken'; },
    (g) => { g.tasks[0].command = [undefined]; },
    (g) => { g.tasks[0].command = Array(1); },
  ]) {
    const data = graph();
    mutate(data);
    assert.throws(() => planImpact(data));
  }
});

test('git captures old and new paths without quoted non-ASCII names', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'kit-impact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  function commit() {
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'test');
    return git('rev-parse', 'HEAD');
  }
  git('init', '-q');
  writeFileSync(path.join(root, 'old file'), 'old');
  const base = commit();
  renameSync(path.join(root, 'old file'), path.join(root, '新名字'));
  const sha = commit();
  assert.deepEqual((await gitChangedPaths(root, base, sha)).sort(), ['old file', '新名字']);
  await assert.rejects(gitChangedPaths(root, 'HEAD', sha), /full revisions/);
  await assert.rejects(gitChangedPaths(root, candidateSha, sha));
});

test('trusted sessions reject forged imports, bind immutable definitions and complete digests', async () => {
  const data = graph();
  const task = data.tasks[1];
  const session = create((t) => {
    assert.throws(() => t.command.push('extra'), TypeError);
    return { ...pass(t), detail: { checked: 1 } };
  });
  const first = await session.run(task, { ...inputs, candidateSha });
  assert.equal(first.reused, false);
  assert.throws(() => { first.detail.checked = 0; }, TypeError);
  assert.equal((await session.run(task, { ...inputs, candidateSha: nextSha })).originSha, candidateSha);
  for (const name of Object.keys(inputs)) {
    for (const value of [undefined, 'x', 'f'.repeat(64)]) {
      assert.equal((await session.run(task, { ...inputs, [name]: value, candidateSha })).reused, false);
    }
  }
  task.command.push('new');
  assert.equal((await session.run(task, { ...inputs, candidateSha })).reused, false);
  const fresh = create(pass);
  assert.equal((await fresh.run(task, { ...inputs, candidateSha, receipt: first })).reused, false);
  await assert.rejects(runImpactPlan(data, { session: { run: pass }, candidateSha }), /trusted session/);
});

test('DAG reuse follows prerequisite invalidation and revokes on unknowns, policy or graph changes', async () => {
  const session = create(pass);
  const data = graph();
  const run = (ctx = () => inputs) => runImpactPlan(data, { session, candidateSha, contextFor: ctx });
  const reused = (result) => result.results.map((r) => r.reused);
  assert.deepEqual(reused(await run()), [false, false, false]);
  assert.deepEqual(reused(await run()), [true, true, true]);
  assert.deepEqual(reused(await run((t) => t.id === 'unit' ? { ...inputs, inputDigest: '1'.repeat(64) } : inputs)),
    [false, true, false]);
  assert.deepEqual(reused(await run((t) => t.id === 'compile' ? {} : inputs)), [false, false, false]);
  data.modules[0].inputs.push('second');
  assert.deepEqual(reused(await run()), [false, false, false]);
  data.changedPaths = ['unknown'];
  assert.deepEqual(reused(await run()), [false, false, false, false]);
});

test('failures block dependents only, abort and missing opt-in never yield cached success', async () => {
  const data = graph();
  data.changedPaths.push('src/core2');
  let failure = true;
  const session = create((t) => t.id === 'compile' && failure ? { id: t.id, status: 'failed' } : pass(t));
  const options = { session, candidateSha, contextFor: () => inputs };
  const first = await runImpactPlan(data, options);
  assert.equal(first.ok, false);
  assert.deepEqual(first.results.map((r) => r.status), ['blocked','failed','passed','blocked']);
  failure = false;
  assert.ok((await runImpactPlan(data, options)).results.every((r) => !r.reused));
  assert.equal((await runImpactPlan(data, options)).results[2].reused, false);
  const cancelled = await runImpactPlan(data, { ...options, signal: AbortSignal.abort() });
  assert.equal(cancelled.ok, false);
  assert.ok(cancelled.results.every((r) => r.status === 'cancelled'));
});
