import { request as httpsRequest } from 'node:https';
import { CLIENT_TIMEOUT_MS } from './timing.mjs';
import { validateRequest, digestRequest, routes } from './contract.mjs';

const uuid = (x) =>
  typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const project = (x) => typeof x === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(x);
const digest = (x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const limit = 65536,
  timeoutMs = CLIENT_TIMEOUT_MS;
function config(env) {
  let u;
  try {
    u = new URL(env.KIT_CLOUD_AGENT_URL);
  } catch {
    throw new Error('Invalid cloud agent configuration');
  }
  const token = env.KIT_CLOUD_AGENT_TOKEN;
  if (
    typeof env.KIT_CLOUD_AGENT_URL !== 'string' ||
    !/^https:\/\/[^/?#]+\/?$/.test(env.KIT_CLOUD_AGENT_URL) ||
    u.protocol !== 'https:' ||
    !u.hostname ||
    u.username ||
    u.password ||
    (u.port && u.port !== '443') ||
    u.pathname !== '/' ||
    u.search ||
    u.hash ||
    typeof token !== 'string' ||
    !/^[A-Za-z0-9._~+\/-]{32,}={0,2}$/.test(token)
  )
    throw new Error('Invalid cloud agent configuration');
  return { origin: u.origin, token };
}
function receipt(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw new Error('Invalid cloud agent receipt');
  const fields = ['version', 'project', 'requestId', 'operation', 'digest', 'state'];
  const allowed = new Set([
    ...fields,
    'providerId',
    'buildMode',
    'artifactId',
    'artifactSha256',
    'fresh',
    'observedAt',
    'lastRefreshAt',
    'refreshError',
    'replayed',
  ]);
  if (
    Object.getOwnPropertySymbols(value).length ||
    Object.getOwnPropertyNames(value).length !== Object.keys(value).length ||
    Object.keys(value).some(
      (k) => !allowed.has(k) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, k), 'value'),
    ) ||
    !fields.every((k) => Object.hasOwn(value, k)) ||
    value.version !== 1 ||
    !project(value.project) ||
    !uuid(value.requestId) ||
    !Object.hasOwn(routes, value.operation) ||
    !digest(value.digest) ||
    !['submitted', 'running', 'succeeded', 'failed', 'unknown'].includes(value.state) ||
    (Object.hasOwn(value, 'buildMode') &&
      (value.operation !== 'host-build' || !['synthetic', 'command'].includes(value.buildMode))) ||
    (Object.hasOwn(value, 'artifactId') &&
      (value.operation !== 'host-build' ||
        typeof value.artifactId !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.artifactId))) ||
    (Object.hasOwn(value, 'artifactSha256') &&
      (value.operation !== 'host-build' || !digest(value.artifactSha256))) ||
    (Object.hasOwn(value, 'replayed') && typeof value.replayed !== 'boolean') ||
    (Object.hasOwn(value, 'fresh') && typeof value.fresh !== 'boolean') ||
    ['observedAt', 'lastRefreshAt'].some(
      (k) =>
        Object.hasOwn(value, k) && value[k] !== null && (!Number.isSafeInteger(value[k]) || value[k] < 0),
    ) ||
    (Object.hasOwn(value, 'refreshError') &&
      ![
        null,
        'not-refreshed',
        'unknown-result',
        'config-changed',
        'refresh-failed',
        'provider-id-unavailable',
      ].includes(value.refreshError)) ||
    (Object.hasOwn(value, 'providerId') &&
      (typeof value.providerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.providerId)))
  )
    throw new Error('Invalid cloud agent receipt');
  return Object.fromEntries(Object.keys(value).map((k) => [k, value[k]]));
}
function transport({ url, method, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { method, headers, signal, rejectUnauthorized: true }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          res.destroy();
          reject(new Error('response too large'));
        } else chunks.push(chunk);
      });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
export function createClient({ env = process.env, transport: sendTransport = transport } = {}) {
  function inspectClient() {
    config(env);
    return { configured: true, protocol: 'https' };
  }
  async function call(method, path, payload) {
    const { origin, token } = config(env);
    const controller = new AbortController();
    let timer;
    try {
      const body = payload === undefined ? undefined : JSON.stringify(payload);
      const result = await Promise.race([
        sendTransport({
          url: origin + path,
          method,
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body,
          signal: controller.signal,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('timeout'));
          }, timeoutMs);
        }),
      ]);
      if (
        !result ||
        !Number.isInteger(result.status) ||
        result.status < 200 ||
        result.status >= 300 ||
        typeof result.body !== 'string' ||
        Buffer.byteLength(result.body) > limit
      )
        throw new Error('invalid response');
      return receipt(JSON.parse(result.body));
    } catch {
      throw new Error('Cloud agent request failed');
    } finally {
      clearTimeout(timer);
    }
  }
  async function send(request) {
    validateRequest(request);
    const expected = digestRequest(request);
    const r = await call('POST', '/v1/requests', request);
    if (
      r.project !== request.project ||
      r.requestId !== request.requestId ||
      r.operation !== request.operation ||
      r.digest !== expected
    )
      throw new Error('Cloud agent receipt mismatch');
    return r;
  }
  async function status(projectId, requestId) {
    if (!project(projectId) || !uuid(requestId)) throw new Error('Invalid cloud agent request identity');
    const r = await call('GET', `/v1/requests/${projectId}/${requestId}`);
    if (r.project !== projectId || r.requestId !== requestId) throw new Error('Cloud agent receipt mismatch');
    return r;
  }
  return { send, status, inspectClient };
}
export const send = (request) => createClient().send(request);
export const status = (projectId, requestId) => createClient().status(projectId, requestId);
export const inspectClient = () => createClient().inspectClient();
