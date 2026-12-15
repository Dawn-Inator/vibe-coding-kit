import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBroker } from '../../src/cloud-agent/broker.mjs';
const request = {
  version: 1,
  project: 'project',
  operation: 'host-test',
  requestId: 'f38f1243-f530-43d2-b36f-630d5049c18e',
  revision: 'a'.repeat(40),
  module: 'api',
};
test('precise grant and persistent idempotence', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  try {
    let calls = 0;
    const config = {
      version: 1,
      project: 'project',
      operations: ['host-test'],
      grants: [{ request, expiresAt: '2099-01-01T00:00:00.000Z' }],
    };
    const b = createBroker({
      config,
      directory: dir,
      dispatch: async () => {
        calls++;
        return { state: 'succeeded', providerId: 'run-1' };
      },
    });
    const first = await b.submit(request);
    assert.equal(first.state, 'succeeded');
    assert.deepEqual(await b.submit(request), first);
    assert.equal(calls, 1);
    await assert.rejects(b.submit({ ...request, revision: 'b'.repeat(40) }));
    const status = await b.status('project', request.requestId);
    assert.equal(status.state, first.state);
    assert.equal(status.fresh, false);
    assert.equal(status.refreshError, 'not-refreshed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('expired grant denied and dispatch failure remains unknown', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  try {
    const expired = {
      version: 1,
      project: 'project',
      operations: ['host-test'],
      grants: [{ request, expiresAt: '2000-01-01T00:00:00.000Z' }],
    };
    await assert.rejects(
      createBroker({ config: expired, directory: dir, dispatch: async () => {} }).submit(request),
    );
    const config = { ...expired, grants: [{ request, expiresAt: '2099-01-01T00:00:00.000Z' }] };
    let calls = 0;
    const b = createBroker({
      config,
      directory: dir,
      dispatch: async () => {
        calls++;
        throw Error('secret');
      },
    });
    assert.equal((await b.submit(request)).state, 'unknown');
    assert.equal((await b.submit(request)).state, 'unknown');
    assert.equal(calls, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('concurrent identical requests share one dispatch and grants can be revoked', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  try {
    const original = {
      version: 1,
      project: 'project',
      operations: ['host-test'],
      grants: [{ request, expiresAt: '2099-01-01T00:00:00.000Z' }],
    };
    let current = original,
      calls = 0,
      release;
    const gate = new Promise((r) => {
      release = r;
    });
    const b = createBroker({
      config: original,
      directory: dir,
      loadConfig: async () => current,
      dispatch: async () => {
        calls++;
        await gate;
        return { state: 'succeeded', providerId: 'run-1' };
      },
    });
    const first = b.submit(request),
      second = b.submit(request);
    release();
    assert.deepEqual(await first, await second);
    assert.equal(calls, 1);
    current = { ...original, grants: [] };
    assert.equal((await b.submit(request)).state, 'succeeded');
    await assert.rejects(b.submit({ ...request, requestId: 'a38f1243-f530-43d2-b36f-630d5049c18e' }));
    current = { ...original, project: 'other' };
    await assert.rejects(b.submit(request));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('explicit status refreshes provider state without redispatch', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  try {
    const config = {
      version: 1,
      project: 'project',
      operations: ['host-test'],
      grants: [{ request, expiresAt: '2099-01-01T00:00:00.000Z' }],
    };
    let dispatches = 0,
      checks = 0;
    const b = createBroker({
      config,
      directory: dir,
      dispatch: async () => {
        dispatches++;
        return { state: 'submitted', providerId: 'run-1' };
      },
      refresh: async () => {
        checks++;
        if (checks === 1) throw Error('temporary');
        return { state: 'succeeded' };
      },
    });
    assert.equal((await b.submit(request)).state, 'submitted');
    assert.equal((await b.submit(request)).state, 'submitted');
    assert.equal(checks, 0);
    const stale = await b.status('project', request.requestId);
    assert.equal(stale.state, 'submitted');
    assert.equal(stale.fresh, false);
    assert.equal(stale.refreshError, 'refresh-failed');
    const [a, c] = await Promise.all([
      b.status('project', request.requestId),
      b.status('project', request.requestId),
    ]);
    assert.equal(a.state, 'succeeded');
    assert.equal(a.fresh, true);
    assert.equal(a.refreshError, null);
    assert.deepEqual(a, c);
    assert.equal(a.providerId, 'run-1');
    assert.equal(checks, 2);
    assert.equal(dispatches, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('request is snapshotted before asynchronous dispatch', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  try {
    const input = { ...request };
    const config = {
      version: 1,
      project: 'project',
      operations: ['host-test'],
      grants: [{ request: { ...request }, expiresAt: '2099-01-01T00:00:00.000Z' }],
    };
    let observed;
    const b = createBroker({
      config,
      directory: dir,
      dispatch: async (r) => {
        observed = r.revision;
        return { state: 'succeeded' };
      },
    });
    const result = b.submit(input);
    input.revision = 'b'.repeat(40);
    assert.equal((await result).state, 'succeeded');
    assert.equal(observed, 'a'.repeat(40));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('unknown refresh is stale and never invents an observation', async () => {
  const dir=await mkdtemp(path.join(os.tmpdir(),'broker-'));
  try {
    const config={version:1,project:'project',operations:['host-test'],grants:[{request,expiresAt:'2099-01-01T00:00:00.000Z'}]};
    const broker=createBroker({config,directory:dir,dispatch:async()=>({state:'submitted',providerId:'run-1'}),refresh:async()=>({state:'unknown'})});
    const first=await broker.submit(request); const result=await broker.status('project',request.requestId);
    assert.equal(result.state,'submitted'); assert.equal(result.observedAt,first.observedAt); assert.equal(result.fresh,false); assert.equal(result.refreshError,'unknown-result'); assert.equal(typeof result.lastRefreshAt,'number');
  } finally { await rm(dir,{recursive:true,force:true}); }
});
