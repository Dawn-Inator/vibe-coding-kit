import { createHash } from 'node:crypto';

export const routes = Object.freeze({
  'host-status': 'openapi',
  'host-test': 'assistant',
  'host-build': 'assistant',
  'deploy-dev': 'assistant',
  'module-test': 'github',
  'app-build': 'github',
});
const id = (v) => typeof v === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(v);
const uuid = (v) =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const sha = (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);
function plain(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.getOwnPropertySymbols(value).length
  )
    return false;
  const keys = Object.keys(value);
  return (
    Object.getOwnPropertyNames(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(Object.getOwnPropertyDescriptor(value, k), 'value'))
  );
}
function exact(value, keys) {
  return (
    plain(value) && Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k))
  );
}
function plainArray(value) {
  return (
    Array.isArray(value) &&
    Object.getPrototypeOf(value) === Array.prototype &&
    !Object.getOwnPropertySymbols(value).length &&
    Object.keys(value).length === value.length &&
    Object.getOwnPropertyNames(value).length === value.length + 1 &&
    Array.from(
      { length: value.length },
      (_, i) => Object.hasOwn(value, i) && Object.hasOwn(Object.getOwnPropertyDescriptor(value, i), 'value'),
    ).every(Boolean)
  );
}
export function validateProject(value) {
  if (
    !exact(value, ['version', 'project', 'operations']) ||
    value.version !== 1 ||
    !id(value.project) ||
    !plainArray(value.operations) ||
    !value.operations.length ||
    value.operations.some((op) => typeof op !== 'string' || !Object.hasOwn(routes, op)) ||
    new Set(value.operations).size !== value.operations.length
  )
    throw new TypeError('Invalid cloud agent project');
  return value;
}
export function validateRequest(value) {
  if (
    !plain(value) ||
    value.version !== 1 ||
    !id(value.project) ||
    typeof value.operation !== 'string' ||
    !Object.hasOwn(routes, value.operation) ||
    !uuid(value.requestId)
  )
    throw new TypeError('Invalid cloud agent request');
  const op = value.operation;
  const fields = ['version', 'project', 'operation', 'requestId'];
  if (op !== 'host-status') fields.push('revision');
  if (['host-test', 'module-test'].includes(op)) fields.push('module');
  if (['host-build', 'app-build'].includes(op)) fields.push('recipe');
  if (routes[op] === 'github') fields.push('runner');
  if (
    !exact(value, fields) ||
    (op !== 'host-status' && !sha(value.revision)) ||
    (fields.includes('module') && !id(value.module)) ||
    (fields.includes('recipe') && !id(value.recipe)) ||
    (fields.includes('runner') && !id(value.runner))
  )
    throw new TypeError('Invalid cloud agent request fields');
  return value;
}
export function digestRequest(request) {
  validateRequest(request);
  const sorted = Object.fromEntries(
    Object.keys(request)
      .sort()
      .map((key) => [key, request[key]]),
  );
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
}
export function validateGrant(value) {
  if (
    !exact(value, ['request', 'expiresAt']) ||
    typeof value.expiresAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.expiresAt)
  )
    throw new TypeError('Invalid grant');
  const time = new Date(value.expiresAt);
  if (!Number.isFinite(time.getTime()) || time.toISOString() !== value.expiresAt)
    throw new TypeError('Invalid grant expiry');
  validateRequest(value.request);
  return value;
}
