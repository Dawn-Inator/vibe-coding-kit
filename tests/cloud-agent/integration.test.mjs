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
async function fixture(provider) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cloud-agent-integration-'));
  const config = {
    version: 1,
    project: 'project',
    operations: ['host-test'],
    grants: [{ request, expiresAt: '2099-01-01T00:00:00.000Z' }],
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
    assert.deepEqual(await f.client.send(request), first);
    await assert.rejects(f.client.send({ ...request, revision: 'b'.repeat(40) }));
    await assert.rejects(f.client.send({ ...request, project: 'other' }));
    await assert.rejects(f.client.status('other', request.requestId));
    const after = await f.client.status('project', request.requestId);
    assert.deepEqual(after, { ...first, state: 'succeeded' });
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
    assert.deepEqual(await f.client.send(request), first);
    assert.deepEqual(await f.client.status('project', request.requestId), first);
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
