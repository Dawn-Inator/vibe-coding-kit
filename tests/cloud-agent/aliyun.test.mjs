import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { aliyun } from '../../src/cloud-agent/aliyun.mjs';
const config = {
  region: 'cn-hangzhou',
  instanceId: 'i-test1234',
  commands: { 'host-test': 'c-test1234', 'host-build': 'c-build1234', 'deploy-dev': 'c-deploy1234' },
};
const base = { version: 1, project: 'project', requestId: '123e4567-e89b-42d3-a456-426614174000' };
const env = {
  ALIBABA_CLOUD_ACCESS_KEY_ID: 'key123',
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: 'secret123',
  ALIBABA_CLOUD_SECURITY_TOKEN: 'token123',
};
const options = { env, now: () => new Date('2026-01-02T03:04:05Z'), nonce: () => 'nonce' };
test('status signs fixed regional HTTPS request and checks returned identity', async () => {
  let sent;
  const out = await aliyun({ ...base, operation: 'host-status' }, config, {
    ...options,
    transport: async (r) => {
      sent = r;
      return {
        status: 200,
        body: JSON.stringify({
          Instances: { Instance: [{ InstanceId: config.instanceId, Status: 'Running' }] },
        }),
      };
    },
  });
  assert.deepEqual(out, { state: 'succeeded', providerId: 'Running' });
  assert.equal(sent.hostname, 'ecs.cn-hangzhou.aliyuncs.com');
  assert.equal(new URLSearchParams(sent.body).get('InstanceIds'), '["i-test1234"]');
  assert.equal(sent.headers['x-acs-security-token'], 'token123');
  const names = Object.keys(sent.headers)
    .filter((x) => x !== 'authorization')
    .sort();
  const digest = (x) => createHash('sha256').update(x).digest('hex');
  const canonical = [
    'POST',
    '/',
    '',
    names.map((k) => `${k}:${sent.headers[k]}\n`).join(''),
    names.join(';'),
    digest(sent.body),
  ].join('\n');
  const sig = createHmac('sha256', env.ALIBABA_CLOUD_ACCESS_KEY_SECRET)
    .update(`ACS3-HMAC-SHA256\n${digest(canonical)}`)
    .digest('hex');
  assert.ok(sent.headers.authorization.endsWith(`Signature=${sig}`));
});
test('invocation limits fields and binds idempotency token', async () => {
  let sent;
  const req = { ...base, operation: 'host-test', revision: 'a'.repeat(40), module: 'unit' };
  const out = await aliyun(req, config, {
    ...options,
    transport: async (r) => {
      sent = r;
      return { status: 200, body: '{"InvokeId":"t-test1234"}' };
    },
  });
  assert.equal(out.state, 'submitted');
  const p = new URLSearchParams(sent.body);
  assert.equal(p.get('CommandId'), 'c-test1234');
  assert.equal(p.get('InstanceId.1'), config.instanceId);
  assert.equal(p.get('RepeatMode'), 'Once');
  assert.equal(p.get('ClientToken'), base.requestId);
  assert.deepEqual(JSON.parse(p.get('Parameters')), {
    project: 'project',
    requestId: base.requestId,
    revision: 'a'.repeat(40),
    module: 'unit',
  });
});
test('rejects unsafe config, identity mismatch, API failure and malformed response', async () => {
  const req = { ...base, operation: 'host-status' };
  await assert.rejects(aliyun(req, { ...config, endpoint: 'evil' }, options));
  await assert.rejects(
    aliyun(req, config, {
      ...options,
      transport: async () => ({
        status: 200,
        body: '{"Instances":{"Instance":[{"InstanceId":"i-other","Status":"Running"}]}}',
      }),
    }),
  );
  await assert.rejects(
    aliyun(req, config, { ...options, transport: async () => ({ status: 302, body: 'secret123' }) }),
    (e) => !e.message.includes('secret123'),
  );
  await assert.rejects(
    aliyun(req, config, {
      ...options,
      transport: async () => ({ status: 200, body: '{"Code":"Forbidden"}' }),
    }),
  );
});
test('refresh verifies invocation identity and maps only evidenced terminal states', async () => {
  const { refreshAliyun } = await import('../../src/cloud-agent/aliyun.mjs');
  const receipt = { operation: 'host-test', state: 'submitted', providerId: 't-test1234' };
  const item = {
    InvokeId: 't-test1234',
    InstanceId: config.instanceId,
    CommandId: config.commands['host-test'],
    InvocationStatus: 'Success',
    ExitCode: 0,
    Output: 'private log',
  };
  let sent;
  const call = async (records) =>
    refreshAliyun(receipt, config, {
      ...options,
      transport: async (r) => {
        sent = r;
        return {
          status: 200,
          body: JSON.stringify({ Invocation: { InvocationResults: { InvocationResult: records } } }),
        };
      },
    });
  assert.deepEqual(await call([item]), { state: 'succeeded' });
  const params = new URLSearchParams(sent.body);
  assert.equal(sent.headers['x-acs-action'], 'DescribeInvocationResults');
  assert.equal(params.get('InvokeId'), receipt.providerId);
  assert.equal(params.get('InstanceId'), config.instanceId);
  assert.equal(params.get('CommandId'), config.commands['host-test']);
  assert.deepEqual(await call([{ ...item, InvocationStatus: 'Running' }]), { state: 'running' });
  assert.deepEqual(await call([{ ...item, InvocationStatus: 'Timeout' }]), { state: 'failed' });
  assert.deepEqual(await call([{ ...item, ExitCode: 1 }]), { state: 'unknown' });
  assert.deepEqual(await call([{ ...item, CommandId: 'c-other' }]), { state: 'unknown' });
  assert.deepEqual(await call([]), { state: 'unknown' });
  assert.deepEqual(await call([item, item]), { state: 'unknown' });
  assert.deepEqual(await call([{ ...item, InvocationStatus: 'unrecognized' }]), { state: 'unknown' });
});
test('empty STS token is omitted and mixed-case provider IDs are accepted', async () => {
  let headers;
  const mixed = {
    ...config,
    instanceId: 'i-AbC123',
    commands: { ...config.commands, 'host-test': 'c-AbC123' },
  };
  const result = await aliyun(
    { ...base, operation: 'host-test', revision: 'a'.repeat(40), module: 'unit' },
    mixed,
    {
      ...options,
      env: { ...env, ALIBABA_CLOUD_SECURITY_TOKEN: '' },
      transport: async (r) => {
        headers = r.headers;
        return { status: 200, body: '{"InvokeId":"t-AbC123"}' };
      },
    },
  );
  assert.equal(result.providerId, 't-AbC123');
  assert.equal(headers['x-acs-security-token'], undefined);
  await assert.rejects(
    aliyun({ ...base, operation: 'host-status' }, mixed, {
      ...options,
      env: { ...env, ALIBABA_CLOUD_SECURITY_TOKEN: 'bad\nvalue' },
    }),
  );
});
test('build refresh accepts only bounded request-bound structured output and redacts logs', async () => {
  const { refreshAliyun } = await import('../../src/cloud-agent/aliyun.mjs');
  const receipt = {operation:'host-build',state:'submitted',providerId:'t-build1234',requestId:base.requestId};
  const result = {ok:true,operation:'host-build',requestId:base.requestId,buildMode:'synthetic',artifactId:'artifact-123',artifactSha256:'a'.repeat(64)};
  const encode = x => Buffer.from(JSON.stringify(x)).toString('base64');
  const item = {InvokeId:receipt.providerId,InstanceId:config.instanceId,CommandId:config.commands['host-build'],InvocationStatus:'Success',ExitCode:0};
  const call = async output => refreshAliyun(receipt,config,{...options,transport:async()=>({status:200,body:JSON.stringify({Invocation:{InvocationResults:{InvocationResult:[{...item,Output:output}]}}})})});
  assert.deepEqual(await call(encode({ok:true,result})),{state:'succeeded',buildMode:'synthetic',artifactId:'artifact-123',artifactSha256:'a'.repeat(64)});
  for (const output of ['secret raw logs',encode({ok:true,result:{...result,requestId:'wrong'}}),encode({ok:true,result:{...result,extra:'private'}}),encode({ok:true,result:{...result,artifactSha256:'bad'}}),encode({ok:true,result:{...result,buildMode:'preview'}})]) assert.deepEqual(await call(output),{state:'unknown'});
});
