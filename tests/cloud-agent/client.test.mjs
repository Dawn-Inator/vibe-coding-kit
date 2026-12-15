import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../../src/cloud-agent/client.mjs';
import { digestRequest } from '../../src/cloud-agent/contract.mjs';
const env = { KIT_CLOUD_AGENT_URL: 'https://agent.example', KIT_CLOUD_AGENT_TOKEN: 'x'.repeat(32) };
const request = {
  version: 1,
  project: 'demo',
  operation: 'host-status',
  requestId: 'a1234567-1234-4234-8234-123456789abc',
};
const result = () => ({
  version: 1,
  project: request.project,
  requestId: request.requestId,
  operation: request.operation,
  digest: digestRequest(request),
  state: 'submitted',
});
const response = (x) => ({ status: 200, body: JSON.stringify(x) });
test('sends validated requests and verifies bound receipt', async () => {
  let got;
  const c = createClient({
    env,
    transport: async (x) => {
      got = x;
      return response(result());
    },
  });
  assert.deepEqual(await c.send(request), result());
  assert.equal(got.method, 'POST');
  assert.equal(got.url, 'https://agent.example/v1/requests');
  assert.equal(JSON.stringify(c.inspectClient()).includes(env.KIT_CLOUD_AGENT_TOKEN), false);
  assert.deepEqual(await c.status(request.project, request.requestId), result());
  assert.equal(got.method, 'GET');
});
test('rejects invalid endpoints and tokens', () => {
  for (const url of [
    'http://host',
    'https://host/path',
    'https://host/a/..',
    'https://host:444',
    'https://user:pass@host',
    'https://host/?x=1',
  ])
    assert.throws(() => createClient({ env: { ...env, KIT_CLOUD_AGENT_URL: url } }).inspectClient());
  assert.throws(() => createClient({ env: { ...env, KIT_CLOUD_AGENT_TOKEN: 'short' } }).inspectClient());
});
test('rejects redirects, oversized and unbound or unexpected receipts', async () => {
  for (const r of [
    { status: 302, body: '' },
    { status: 200, body: 'x'.repeat(65537) },
    response({ ...result(), digest: 'a'.repeat(64) }),
    response({ ...result(), extra: 'secret' }),
  ]) {
    const c = createClient({ env, transport: async () => r });
    await assert.rejects(c.send(request));
  }
});
test('rejects invalid request and identity before transport', async () => {
  let calls = 0;
  const c = createClient({
    env,
    transport: async () => {
      calls++;
      return response(result());
    },
  });
  await assert.rejects(c.send({ ...request, operation: 'unknown' }));
  await assert.rejects(c.status('../demo', request.requestId));
  await assert.rejects(c.status('demo', 'BAD'));
  assert.equal(calls, 0);
});
test('redacts underlying transport errors', async () => {
  const c = createClient({
    env,
    transport: async () => {
      throw Error(env.KIT_CLOUD_AGENT_TOKEN);
    },
  });
  await assert.rejects(c.send(request), (e) => !e.message.includes(env.KIT_CLOUD_AGENT_TOKEN));
});

test('construction evidence and status metadata are accepted only when safe', async () => {
  const build={version:1,project:'demo',operation:'host-build',requestId:request.requestId,revision:'a'.repeat(40),recipe:'build'};
  const r={version:1,project:'demo',requestId:build.requestId,operation:'host-build',digest:digestRequest(build),state:'succeeded',buildMode:'command',artifactId:'artifact-1',artifactSha256:'a'.repeat(64)};
  const c=createClient({env,transport:async()=>({status:200,body:JSON.stringify(r)})});
  assert.equal((await c.send(build)).buildMode,'command');
  r.artifactId='secret with spaces'; await assert.rejects(c.send(build));
});

test('accepts boolean replay and old receipts without guessing', async () => {
  const c=createClient({env,transport:async()=>({status:200,body:JSON.stringify({...result(),replayed:true})})});
  assert.equal((await c.send(request)).replayed,true);
  const legacy=createClient({env,transport:async()=>({status:200,body:JSON.stringify(result())})});
  assert.equal(Object.hasOwn(await legacy.send(request),'replayed'),false);
  const invalid=createClient({env,transport:async()=>({status:200,body:JSON.stringify({...result(),replayed:'yes'})})});
  await assert.rejects(invalid.send(request));
});
