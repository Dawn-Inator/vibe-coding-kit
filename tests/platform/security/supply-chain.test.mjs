import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { example, evaluate, generateSbom } from '../../../src/platform/security/supply-chain.mjs';
test('摘要及平台检查', () => {
  const ctx = { root: process.cwd() };
  const { config, input } = example(ctx);
  assert.equal(evaluate(config, input, ctx).ok, true);
  config.artifacts[0].sha256 = '0'.repeat(64);
  assert.equal(evaluate(config, input, ctx).ok, false);
  input.tools[0].platform = 'other';
  assert.equal(evaluate(config, input, ctx).ok, false);
});
test('生成组件清单', () => {
  assert.equal(generateSbom([{ name: 'a', version: '1' }]).components[0].name, 'a');
  assert.throws(() => generateSbom([{}]));
});
test('拒绝跨平台穿越路径和目录', () => {
  const ctx = { root: process.cwd() };
  const { config, input } = example(ctx);
  for (const path of ['..\\secret', 'a/../secret', 'tests']) {
    config.artifacts[0].path = path;
    assert.equal(evaluate(config, input, ctx).ok, false);
  }
});
