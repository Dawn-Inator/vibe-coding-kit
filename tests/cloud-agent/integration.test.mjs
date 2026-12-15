import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '../../src/cloud-agent/client.mjs';
import { createBroker } from '../../src/cloud-agent/broker.mjs';

const request = {
  version: 1,
  project: 'project',
  operation: 'host-test',
  requestId: 'f38f1243-f530-43d2-b36f-630d5049c18e',
  revision: 'a'.repeat(40),
  module: 'api',
};
const token = 'mock-credential-'.repeat(4);
async function fixture(provider, selectedRequest = request) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cloud-agent-integration-'));
  const config = {
    version: 1,
    project: 'project',
    operations: [selectedRequest.operation],
    grants: [{ request: selectedRequest, expiresAt: '2099-01-01T00:00:00.000Z' }],
  };
  const broker = createBroker({ config, directory, dispatch: provider.dispatch, refresh: provider.refresh });
  const transport = async ({ url, method, headers, body }) => {
    assert.equal(headers.authorization, `Bearer ${token}`);
    try {
      const pathname = new URL(url).pathname;
      let result;
      if (method === 'POST' && pathname === '/v1/requests') result = await broker.submit(JSON.parse(body));
      else if (method === 'GET') {
        const parts = pathname.split('/');
        result = await broker.status(parts[3], parts[4]);
      } else throw Error('unsupported route');
      return { status: 200, body: JSON.stringify(result) };
    } catch {
      return { status: 403, body: '{}' };
    }
  };
  return {
    directory,
    client: createClient({
      env: { KIT_CLOUD_AGENT_URL: 'https://agent.example.com', KIT_CLOUD_AGENT_TOKEN: token },
      transport,
    }),
  };
}

test('client to broker grants exact request, persists identity and refreshes safely', async () => {
  let writes = 0,
    reads = 0;
  const f = await fixture({
    dispatch: async () => {
      writes++;
      return { state: 'submitted', providerId: 'run-1', credential: token };
    },
    refresh: async () => {
      reads++;
      return { state: 'succeeded', project: 'other', requestId: 'wrong', digest: token, providerId: token };
    },
  });
  try {
    const first = await f.client.send(request);
    assert.equal(first.state, 'submitted');
    assert.equal(first.replayed, false);
    assert.deepEqual(await f.client.send(request), {...first,replayed:true});
    await assert.rejects(f.client.send({ ...request, revision: 'b'.repeat(40) }));
    await assert.rejects(f.client.send({ ...request, project: 'other' }));
    await assert.rejects(f.client.status('other', request.requestId));
    const after = await f.client.status('project', request.requestId);
    assert.equal(after.state, 'succeeded');
    assert.equal(after.project, first.project);
    assert.equal(after.requestId, first.requestId);
    assert.equal(after.digest, first.digest);
    assert.equal(after.providerId, first.providerId);
    assert.equal(after.fresh, true);
    assert.equal(after.refreshError, null);
    assert.equal(typeof after.observedAt, 'number');
    assert.equal(after.lastRefreshAt, after.observedAt);
    assert.equal(writes, 1);
    assert.equal(reads, 1);
    assert.equal(JSON.stringify(after).includes(token), false);
    const disk = await readFile(path.join(f.directory, `${request.requestId}.json`), 'utf8');
    assert.equal(disk.includes(token), false);
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

test('uncertain provider result is never retried or exposed', async () => {
  let writes = 0,
    reads = 0;
  const f = await fixture({
    dispatch: async () => {
      writes++;
      throw Error(token);
    },
    refresh: async () => {
      reads++;
      return { state: 'succeeded' };
    },
  });
  try {
    const first = await f.client.send(request);
    assert.equal(first.state, 'unknown');
    assert.equal(first.replayed, false);
    assert.deepEqual(await f.client.send(request), {...first,replayed:true});
    const stale = await f.client.status('project', request.requestId);
    assert.equal(stale.state, first.state);
    assert.equal(stale.fresh, false);
    assert.equal(stale.refreshError, 'not-refreshed');
    assert.equal(writes, 1);
    assert.equal(reads, 0);
    assert.equal(
      (await readFile(path.join(f.directory, `${request.requestId}.json`), 'utf8')).includes(token),
      false,
    );
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});


test('host build refresh preserves construction evidence and successful readback', async () => {
  const build={version:1,project:'project',operation:'host-build',requestId:request.requestId,revision:'a'.repeat(40),recipe:'demo'};
  const f=await fixture({dispatch:async()=>({state:'submitted',providerId:'run-1'}),refresh:async()=>({state:'succeeded',buildMode:'synthetic',artifactId:'artifact-demo',artifactSha256:'b'.repeat(64), credential:token})},build);
  try {
    await f.client.send(build);
    const fresh=await f.client.status('project',build.requestId);
    assert.equal(fresh.state,'succeeded'); assert.equal(fresh.fresh,true); assert.equal(fresh.buildMode,'synthetic');
    assert.equal(fresh.artifactId,'artifact-demo'); assert.equal(fresh.artifactSha256,'b'.repeat(64));
    const stored=await f.client.status('project',build.requestId);
    assert.equal(stored.buildMode,'synthetic'); assert.equal(stored.artifactSha256,'b'.repeat(64)); assert.equal(stored.fresh,false);
    assert.equal(JSON.stringify(stored).includes(token),false);
  } finally {await rm(f.directory,{recursive:true,force:true});}
});

test('refresh failure preserves previous build status with stale indicator', async () => {
  const build={version:1,project:'project',operation:'host-build',requestId:request.requestId,revision:'a'.repeat(40),recipe:'demo'};
  let queries=0;
  const f=await fixture({dispatch:async()=>({state:'submitted',providerId:'run-1'}),refresh:async()=>{queries++; if(queries===1)return {state:'running',buildMode:'synthetic',artifactId:'artifact-demo',artifactSha256:'c'.repeat(64)}; throw Error(token);}},build);
  try {
    await f.client.send(build); const fresh=await f.client.status('project',build.requestId);
    const stale=await f.client.status('project',build.requestId);
    assert.equal(stale.state,'running'); assert.equal(stale.fresh,false); assert.equal(stale.refreshError,'refresh-failed');
    assert.equal(stale.observedAt,fresh.observedAt); assert.equal(stale.buildMode,'synthetic'); assert.equal(stale.artifactSha256,'c'.repeat(64));
    assert.equal(JSON.stringify(stale).includes(token),false);
  } finally {await rm(f.directory,{recursive:true,force:true});}
});
