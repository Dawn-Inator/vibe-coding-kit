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
    auth = {
      authorized: true,
      drillId: 'run',
      target: 'x',
      sourceId: 'source',
      kind: 'tair',
      isolation: 'isolated',
    };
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
  await assert.rejects(
    runDrill(t, a, {
      authorized: true,
      drillId: 'run',
      target: 'x',
      sourceId: 'source',
      kind: 'rds',
      isolation: 'i',
    }),
    /cleanup unconfirmed/,
  );
});

test('换源、重复回执和授权不匹配均拒绝', async () => {
  const ctx = { now: 100000000 };
  const { config, input } = example(ctx);
  config.targets[0].sourceId = 'other';
  assert.equal(evaluate(config, input, ctx).ok, false);
  config.targets[0].sourceId = 'source';
  input.receipts.push({ ...input.receipts[0] });
  assert.equal(evaluate(config, input, ctx).ok, false);
  await assert.rejects(
    runDrill(
      { id: 'x', sourceId: 'source', kind: 'rds', isolation: 'i' },
      {},
      { authorized: true, drillId: 'run', target: 'x', sourceId: 'wrong', kind: 'rds', isolation: 'i' },
    ),
    /authorization/,
  );
});

test('成功演练回执可被检查消费', async () => {
  const target = { id: 'x', sourceId: 'source', kind: 'rds', isolation: 'i' };
  const adapter = {
    createIsolated: async (_, token) => ({
      id: 'temp',
      ownerToken: token,
      createdForDrill: true,
      isolation: 'i',
      isProduction: false,
    }),
    restore: async () => ({ id: 'restored' }),
    verify: async () => [{ name: 'read', ok: true }],
    cleanup: async () => ({ id: 'cleaned', deleted: true }),
    confirmAbsent: async () => ({ id: 'temp', absent: true }),
  };
  const receipt = await runDrill(
    target,
    adapter,
    { authorized: true, drillId: 'run', target: 'x', sourceId: 'source', kind: 'rds', isolation: 'i' },
    () => 100000,
  );
  assert.equal(
    evaluate({ targets: [target], maxAgeHours: 24 }, { receipts: [receipt] }, { now: 100000 }).ok,
    true,
  );
});
