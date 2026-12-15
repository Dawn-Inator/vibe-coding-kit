import https from 'node:https';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { validateRequest } from './contract.mjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const form = (value) => new URLSearchParams(Object.entries(value)).toString();
function configCheck(config) {
  if (
    !config ||
    typeof config !== 'object' ||
    Array.isArray(config) ||
    Object.keys(config).some((k) => !['region', 'instanceId', 'commands'].includes(k)) ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(config.region || '') ||
    !/^i-[A-Za-z0-9]{1,126}$/.test(config.instanceId || '') ||
    !config.commands ||
    typeof config.commands !== 'object' ||
    Array.isArray(config.commands) ||
    Object.keys(config.commands).some((k) => !['host-test', 'host-build', 'deploy-dev'].includes(k)) ||
    Object.values(config.commands).some((v) => typeof v !== 'string' || !/^c-[A-Za-z0-9]{1,126}$/.test(v))
  )
    throw new Error('Invalid Alibaba Cloud configuration');
}
function requestHttps({ hostname, headers, body }) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname, method: 'POST', path: '/', headers, timeout: 15000, rejectUnauthorized: true },
      (res) => {
        let data = '';
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > 1024 * 1024) {
            req.destroy();
            return;
          }
          data += chunk.toString('utf8');
        });
        res.on('error', () => reject(new Error('Alibaba Cloud request failed')));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      },
    );
    const timer = setTimeout(() => req.destroy(), 15000);
    req.on('close', () => clearTimeout(timer));
    req.on('timeout', () => req.destroy());
    req.on('error', () => reject(new Error('Alibaba Cloud request failed')));
    req.end(body);
  });
}
async function callAliyun(action, params, config, { env, transport, now, nonce }) {
  const key = env.ALIBABA_CLOUD_ACCESS_KEY_ID,
    secret = env.ALIBABA_CLOUD_ACCESS_KEY_SECRET,
    token = env.ALIBABA_CLOUD_SECURITY_TOKEN;
  if (
    typeof key !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(key) ||
    typeof secret !== 'string' ||
    !secret ||
    secret.length > 1024 ||
    (token !== undefined &&
      (typeof token !== 'string' || (token !== '' && !/^[\x21-\x7e]{1,8192}$/.test(token))))
  )
    throw new Error('Alibaba Cloud credentials unavailable');
  const hostname = `ecs.${config.region}.aliyuncs.com`,
    body = form(params),
    bodyHash = hash(body);
  const date = now()
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z');
  const headers = {
    host: hostname,
    'content-type': 'application/x-www-form-urlencoded',
    'x-acs-action': action,
    'x-acs-version': '2014-05-26',
    'x-acs-date': date,
    'x-acs-signature-nonce': nonce(),
    'x-acs-content-sha256': bodyHash,
  };
  if (token) headers['x-acs-security-token'] = token;
  const names = Object.keys(headers).sort();
  const signed = names.join(';');
  const canonicalHeaders = names.map((name) => `${name}:${headers[name].trim()}\n`).join('');
  const canonical = ['POST', '/', '', canonicalHeaders, signed, bodyHash].join('\n');
  const signature = createHmac('sha256', secret)
    .update(`ACS3-HMAC-SHA256\n${hash(canonical)}`)
    .digest('hex');
  headers.authorization = `ACS3-HMAC-SHA256 Credential=${key},SignedHeaders=${signed},Signature=${signature}`;
  let response;
  try {
    response = await transport({ hostname, headers, body });
  } catch {
    throw new Error('Alibaba Cloud request failed');
  }
  if (!response || response.status !== 200 || typeof response.body !== 'string')
    throw new Error('Alibaba Cloud request failed');
  let data;
  try {
    data = JSON.parse(response.body);
  } catch {
    throw new Error('Invalid Alibaba Cloud response');
  }
  if (!data || data.Code || data.code) throw new Error('Alibaba Cloud request failed');
  return data;
}
// transport is injectable only by the broker process, never by a request or project configuration.
export async function aliyun(
  request,
  config,
  { env = process.env, transport = requestHttps, now = () => new Date(), nonce = randomUUID } = {},
) {
  validateRequest(request);
  configCheck(config);
  if (!['host-status', 'host-test', 'host-build', 'deploy-dev'].includes(request.operation))
    throw new Error('Unsupported Alibaba Cloud operation');
  const action = request.operation === 'host-status' ? 'DescribeInstances' : 'InvokeCommand';
  let params = { RegionId: config.region };
  if (action === 'DescribeInstances') params.InstanceIds = JSON.stringify([config.instanceId]);
  else {
    const command = config.commands[request.operation];
    if (!command) throw new Error('Alibaba Cloud command is not configured');
    const arguments_ = { project: request.project, requestId: request.requestId, revision: request.revision };
    if (request.module) arguments_.module = request.module;
    if (request.recipe) arguments_.recipe = request.recipe;
    params = {
      ...params,
      CommandId: command,
      RepeatMode: 'Once',
      'InstanceId.1': config.instanceId,
      ClientToken: request.requestId,
      Parameters: JSON.stringify(arguments_),
    };
  }
  const data = await callAliyun(action, params, config, { env, transport, now, nonce });
  if (action === 'DescribeInstances') {
    const instances = data.Instances?.Instance;
    if (
      !Array.isArray(instances) ||
      instances.length !== 1 ||
      instances[0]?.InstanceId !== config.instanceId ||
      typeof instances[0].Status !== 'string' ||
      !/^[A-Za-z]{1,32}$/.test(instances[0].Status)
    )
      throw new Error('Invalid Alibaba Cloud instance response');
    return { state: 'succeeded', providerId: instances[0].Status };
  }
  if (typeof data.InvokeId !== 'string' || !/^t-[A-Za-z0-9-]{1,126}$/.test(data.InvokeId))
    throw new Error('Invalid Alibaba Cloud invocation response');
  return { state: 'submitted', providerId: data.InvokeId };
}

// Query an existing provider invocation only. Unknown or missing evidence is never success.
export async function refreshAliyun(
  receipt,
  config,
  { env = process.env, transport = requestHttps, now = () => new Date(), nonce = randomUUID } = {},
) {
  configCheck(config);
  if (
    !receipt ||
    !['host-test', 'host-build', 'deploy-dev'].includes(receipt.operation) ||
    !['submitted', 'running', 'unknown'].includes(receipt.state) ||
    typeof receipt.providerId !== 'string' ||
    !/^t-[A-Za-z0-9-]{1,126}$/.test(receipt.providerId)
  )
    throw new Error('Invalid Alibaba Cloud receipt');
  const command = config.commands[receipt.operation];
  if (!command) throw new Error('Alibaba Cloud command is not configured');
  const params = {
    RegionId: config.region,
    InvokeId: receipt.providerId,
    InstanceId: config.instanceId,
    CommandId: command,
  };
  const data = await callAliyun('DescribeInvocationResults', params, config, { env, transport, now, nonce });
  const entries = data.Invocation?.InvocationResults?.InvocationResult;
  if (
    !Array.isArray(entries) ||
    entries.length !== 1 ||
    (data.Invocation.TotalCount !== undefined && data.Invocation.TotalCount !== 1)
  )
    return { state: 'unknown' };
  const item = entries[0];
  if (
    !item ||
    item.InvokeId !== receipt.providerId ||
    item.InstanceId !== config.instanceId ||
    item.CommandId !== command
  )
    return { state: 'unknown' };
  if (item.InvocationStatus === 'Success') {
    if (item.ExitCode !== 0) return { state: 'unknown' };
    if (receipt.operation !== 'host-build') return { state: 'succeeded' };
    try {
      if (
        typeof receipt.requestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(receipt.requestId)
      )
        throw new Error();
      const encoded = item.Output;
      if (
        typeof encoded !== 'string' ||
        !encoded ||
        encoded.length > 8192 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)
      )
        throw new Error();
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.toString('base64') !== encoded) throw new Error();
      const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!payload || Object.keys(payload).sort().join(',') !== 'ok,result' || payload.ok !== true)
        throw new Error();
      const result = payload.result;
      if (
        !result ||
        Object.keys(result).sort().join(',') !==
          'artifactId,artifactSha256,buildMode,ok,operation,requestId' ||
        result.ok !== true ||
        result.operation !== 'host-build' ||
        result.requestId !== receipt.requestId ||
        !['synthetic', 'command'].includes(result.buildMode) ||
        typeof result.artifactId !== 'string' ||
        !/^artifact-[a-z0-9-]{1,100}$/.test(result.artifactId) ||
        !/^[a-f0-9]{64}$/.test(result.artifactSha256 || '')
      )
        throw new Error();
      return {
        state: 'succeeded',
        buildMode: result.buildMode,
        artifactId: result.artifactId,
        artifactSha256: result.artifactSha256,
      };
    } catch {
      return { state: 'unknown' };
    }
  }
  if (
    ['Invalid', 'Aborted', 'Failed', 'Error', 'Timeout', 'Cancelled', 'Terminated'].includes(
      item.InvocationStatus,
    )
  )
    return { state: 'failed' };
  if (['Pending', 'Running', 'Stopping'].includes(item.InvocationStatus)) return { state: 'running' };
  return { state: 'unknown' };
}
