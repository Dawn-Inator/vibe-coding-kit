import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaults,
  validate,
  plan,
  evaluate,
  example,
  runLocal,
} from '../../../src/platform/engineering/local.mjs';
test('local DAG and evidence', () => {
  const { config, input } = example();
  assert.equal(evaluate(config, input).ok, true);
  assert.equal(evaluate(defaults(), {}).ok, false);
  assert.ok(validate({ services: [{ id: 'a', port: 1, dependsOn: ['a'] }] }).length);
  assert.deepEqual(
    plan({
      services: [
        { id: 'a', port: 1, dependsOn: [] },
        { id: 'b', port: 2, dependsOn: ['a'] },
      ],
    }).stopWaves,
    [['b'], ['a']],
  );
  assert.equal(evaluate(config, { services: [{ ...input.services[0], cleanupVerified: false }] }).ok, false);
});
test('local cleans up on readiness failure', async () => {
  const calls = [];
  await assert.rejects(
    runLocal(example().config, {
      isPortFree: async () => true,
      start: async () => 'h',
      waitReady: async () => false,
      stop: async (h) => calls.push(h),
    }),
  );
  assert.deepEqual(calls, ['h']);
});

test('wave waits for in-flight starts before cleanup', async () => {
  const config = {
    services: [
      { id: 'a', dependsOn: [], port: 1 },
      { id: 'b', dependsOn: [], port: 2 },
    ],
  };
  const events = [];
  await assert.rejects(
    runLocal(
      config,
      {
        isPortFree: async () => true,
        start: async (s) => {
          if (s.id === 'b') await new Promise((r) => setTimeout(r, 10));
          events.push(`start:${s.id}`);
          return s.id;
        },
        waitReady: async (h) => h !== 'a',
        stop: async (h) => events.push(`stop:${h}`),
      },
      { concurrency: 2 },
    ),
  );
  assert.ok(events.indexOf('start:b') < events.indexOf('stop:a'));
  assert.deepEqual(events.slice(-2), ['stop:b', 'stop:a']);
});
