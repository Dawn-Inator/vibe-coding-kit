import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { example, evaluate, runDrill } from '../../../src/platform/security/restore.mjs';
test('演练成功和证据过期', () => {
  const ctx = { now: 100000000 };
  const { config, input } = example(ctx);
  assert.equal(evaluate(config, input, ctx).ok, true);
  input.receipts[0].completedAt = 0;
  assert.equal(evaluate(config, input, ctx).ok, false);
});
test('故障清理并回读，未证明所有权不清理', async () => {
  let cleaned = 0,
    read = 0;
  const target = { id: 'x', sourceId: 'source', kind: 'tair', isolation: 'isolated' },
    auth = { authorized: true, drillId: 'run' };
  const adapter = {
    createIsolated: async (_, token) => ({
      id: 'temp',
      ownerToken: token,
      createdForDrill: true,
      isolation: 'isolated',
      isProduction: false,
    }),
    restore: async () => {
      throw Error('secret');
    },
    verify: async () => [],
    cleanup: async () => {
      cleaned++;
      return { id: 'c', deleted: true };
    },
    confirmAbsent: async (r) => {
      read++;
      return { id: r.id, absent: true };
    },
  };
  await assert.rejects(runDrill(target, adapter, auth), /drill failed/);
  assert.equal(cleaned, 1);
  assert.equal(read, 1);
  adapter.createIsolated = async (_, token) => ({
    id: 'source',
    ownerToken: token,
    createdForDrill: true,
    isolation: 'isolated',
    isProduction: false,
  });
  await assert.rejects(runDrill(target, adapter, auth), /ownership unconfirmed/);
  assert.equal(cleaned, 1);
  await assert.rejects(runDrill(target, adapter, {}), /authorization/);
});
test('清理未回读成功不能发回执', async () => {
  const t = { id: 'x', sourceId: 'source', kind: 'rds', isolation: 'i' };
  const a = {
    createIsolated: async (_, token) => ({
      id: 'tmp',
      ownerToken: token,
      createdForDrill: true,
      isolation: 'i',
      isProduction: false,
    }),
    restore: async () => ({ id: 'r' }),
    verify: async () => [{ name: 'read', ok: true }],
    cleanup: async () => ({ id: 'c', deleted: true }),
    confirmAbsent: async () => ({ id: 'tmp', absent: false }),
  };
  await assert.rejects(runDrill(t, a, { authorized: true, drillId: 'run' }), /cleanup unconfirmed/);
});
