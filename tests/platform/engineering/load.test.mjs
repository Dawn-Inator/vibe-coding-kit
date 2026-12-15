import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults, evaluate, example, runLoad } from '../../../src/platform/engineering/load.mjs';
test('load thresholds and evidence', () => {
  const { config, input } = example();
  assert.equal(evaluate(config, input).ok, true);
  assert.equal(evaluate(defaults(), {}).ok, false);
  assert.equal(evaluate(config, { ...input, phases: [{ ...input.phases[0], errors: 100 }] }).ok, false);
  assert.equal(evaluate(config, { ...input, machines: [{ ...input.machines[0], reclaimed: false }] }).ok, false);
});
test('load releases acquired workers after failure', async () => {
  const released = [];
  await assert.rejects(
    runLoad(
      example().config,
      {
        acquire: async () => 'h',
        runPhase: async () => {
          throw Error('failed');
        },
        release: async (h) => released.push(h),
      },
      { apply: true, stage: 'dev', runId: 'r' },
    ),
  );
  assert.deepEqual(released, ['h']);
});

test('load requires explicit dev apply before touching adapters', async () => {
  let called = false;
  await assert.rejects(
    runLoad(
      example().config,
      {
        acquire: async () => {
          called = true;
        },
      },
      { apply: true, stage: 'prod', runId: 'r' },
    ),
  );
  assert.equal(called, false);
});
test('load returns observed phase and cleanup evidence', async () => {
  const { config, input } = example();
  const result = await runLoad(
    config,
    {
      acquire: async () => 'h',
      runPhase: async () => input.phases[0],
      release: async () => ({ isolated: true, reclaimed: true }),
    },
    { apply: true, stage: 'dev', runId: 'r' },
  );
  assert.equal(result.assessment.ok, true);
});
