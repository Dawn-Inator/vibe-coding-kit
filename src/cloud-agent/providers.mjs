import { validateRequest, routes } from './contract.mjs';
import { aliyun } from './aliyun.mjs';
import { github } from './github.mjs';

export async function dispatch(request, config) {
  validateRequest(request);
  if (
    !config ||
    config.project !== request.project ||
    !Array.isArray(config.operations) ||
    !config.operations.includes(request.operation)
  )
    throw new Error('Operation not authorized for project');
  const provider = routes[request.operation];
  if (provider === 'github') return github(request, config.github);
  if (provider === 'openapi' || provider === 'assistant') return aliyun(request, config.aliyun);
  throw new Error('Unsupported provider');
}

export async function refresh(receipt, config) {
  if (
    !receipt ||
    !config ||
    receipt.project !== config.project ||
    !Array.isArray(config.operations) ||
    !config.operations.includes(receipt.operation) ||
    !Object.hasOwn(routes, receipt.operation) ||
    !['submitted', 'running'].includes(receipt.state) ||
    typeof receipt.providerId !== 'string' ||
    !receipt.providerId
  )
    throw new Error('Invalid receipt or unauthorized operation');
  const route = routes[receipt.operation];
  if (route === 'github') {
    const { refreshGithub } = await import('./github.mjs');
    return refreshGithub(receipt, config.github);
  }
  const { refreshAliyun } = await import('./aliyun.mjs');
  return refreshAliyun(receipt, config.aliyun);
}
