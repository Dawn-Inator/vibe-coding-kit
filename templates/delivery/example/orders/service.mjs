import { validateLine } from '../shared/api.mjs';

export function createOrder(line) {
  validateLine(line);
  return { id: `order:${line.sku}`, line: { ...line }, status: 'created' };
}
