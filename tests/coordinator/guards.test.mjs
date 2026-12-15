import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../../src/coordinator/index.mjs';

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
