import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaults,
  validate,
  example,
  evaluate,
  execute,
  queryReview,
} from '../../../src/platform/publishing/mobile.mjs';
const ctx = { project: 'demo', stage: 'dev', version: '1.2.3', build: 42 };
const auth = { ...ctx, targets: ['android:sample:internal'] };
const digest = `sha256:${'a'.repeat(64)}`;
test('移动端证据及灰度边界', () => {
  const { config, input } = example();
  assert.deepEqual(validate(defaults()), []);
  assert.equal(evaluate(config, input).ok, true);
  assert.equal(evaluate(defaults(), {}).ok, false);
  input.apps[0].batches = [20, 10];
  assert.equal(evaluate(config, input).ok, false);
  input.apps[0].batches = [5, 10];
  input.apps[0].reviewStatus = 'pending';
  assert.equal(evaluate(config, input).ok, false);
});
test('独立查询只调用读取适配器并过滤响应', async () => {
  const { config } = example();
  let calls = 0;
  const result = await queryReview(config, ctx, async ({ app }) => {
    calls++;
    assert.equal(app.channel, 'internal');
    return { ok: true, reviewStatus: 'pending', secret: 'hidden' };
  });
  assert.equal(calls, 1);
  assert.equal(result.apps[0].reviewStatus, 'pending');
  assert.equal(result.apps[0].secret, undefined);
});
test('发布前验证授权，传递签名摘要并过滤返回', async () => {
  const { config } = example();
  const calls = [];
  const adapters = {
    build: async () => {
      calls.push('build');
      return { ok: true, artifactDigest: digest, secret: 'hidden' };
    },
    sign: async (s) => {
      calls.push('sign');
      assert.equal(s.artifactDigest, digest);
      return { ok: true, artifactDigest: digest, signer: 'signer', secret: 'hidden' };
    },
    upload: async (s) => {
      calls.push('upload');
      assert.equal(s.artifactDigest, digest);
      return { ok: true, uploadId: 'id', secret: 'hidden' };
    },
    distribute: async () => {
      calls.push('distribute');
      return { ok: true, batches: [5, 10] };
    },
    reviewStatus: async () => {
      calls.push('reviewStatus');
      return { ok: true, reviewStatus: 'approved', secret: 'hidden' };
    },
  };
  assert.equal((await execute(config, ctx, {})).targets.length, 1);
  await assert.rejects(execute(config, ctx, adapters, { apply: true, authorization: { ...auth, stage: 'prod' } }));
  assert.deepEqual(calls, []);
  const result = await execute(config, ctx, adapters, { apply: true, authorization: auth });
  assert.equal(result.apps[0].secret, undefined);
  assert.equal(evaluate(config, result).ok, true);
  assert.deepEqual(calls, ['build', 'sign', 'upload', 'distribute', 'reviewStatus']);
  adapters.distribute = async () => ({ ok: true, batches: [10, 5] });
  await assert.rejects(execute(config, ctx, adapters, { apply: true, authorization: auth }));
});
