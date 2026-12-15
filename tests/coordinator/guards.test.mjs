import test from 'node:test';
import assert from 'node:assert/strict';
import { run, reservation, isPreExecutionContention } from '../../src/coordinator/index.mjs';

test('plan is offline and describes dedicated database requirement', async () => {
  const plan = await run(process.cwd(), 'plan');
  assert.equal(plan.backend, 'postgresql');
  assert.ok(plan.requires.includes('dedicated test control database'));
});
test('migration refuses to connect without explicit database opt-in', async () => {
  await assert.rejects(run(process.cwd(), 'migrate', {}), /PGSERVICE|test-db/);
});
test('invalid identifiers are refused before querying', async () => {
  await assert.rejects(run(process.cwd(), 'export', { job: '../../escape', attempt: '1' }), /invalid job/);
  await assert.rejects(run(process.cwd(), 'cancel', { job: '../../escape' }), /invalid job/);
});

test('missing host budget conservatively reserves the whole host', async () => {
  const old = process.env.KIT_HOST_LOCK_DIRECTORY;
  delete process.env.KIT_HOST_LOCK_DIRECTORY;
  try {
    assert.equal((await reservation({}, 'shared', { resources: { cpu: 1 } })).exclusive, true);
  } finally {
    if (old !== undefined) process.env.KIT_HOST_LOCK_DIRECTORY = old;
  }
});
test('exclusive pool never enables sharing', async () => {
  assert.equal((await reservation({}, 'exclusive', { resources: { cpu: 1 } })).exclusive, true);
});

test('only pre-execution host contention can requeue', () => {
  const busy = { status: 'blocked', reason: 'host busy or legacy lease requires administrator recovery' };
  assert.equal(isPreExecutionContention([busy]), true);
  assert.equal(
    isPreExecutionContention([busy, { status: 'blocked', reason: 'Dependency setup did not pass' }]),
    true,
  );
  assert.equal(isPreExecutionContention([{ ...busy, scheduledAt: '2026-01-01' }]), false);
  assert.equal(isPreExecutionContention([busy, { status: 'failed', reason: 'assertion' }]), false);
  assert.equal(isPreExecutionContention([{ status: 'blocked', reason: 'bad config' }]), false);
});

test('structured queue timeout requeues only when every task and shard is unstarted', () => {
  const timeout = {
    status: 'blocked',
    reasonCode: 'HOST_QUEUE_TIMEOUT',
    reason: 'Host capacity wait timed out before execution',
  };
  assert.equal(isPreExecutionContention([timeout]), true);
  assert.equal(isPreExecutionContention([{ status: 'blocked', shards: [timeout, timeout] }]), true);
  assert.equal(
    isPreExecutionContention([
      { status: 'blocked', shards: [timeout, { status: 'passed', startedAt: 'now' }] },
    ]),
    false,
  );
  assert.equal(isPreExecutionContention([{ ...timeout, startedAt: 'now' }]), false);
  assert.equal(isPreExecutionContention([timeout, { status: 'passed' }]), false);
});
