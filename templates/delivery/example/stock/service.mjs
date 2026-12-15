import { validateLine } from '../shared/api.mjs';

export function reserve(line, available) {
  validateLine(line);
  if (!Number.isInteger(available) || available < 0) throw new TypeError('Invalid stock');
  if (available < line.quantity) throw new RangeError('Insufficient stock');
  return { sku: line.sku, reserved: line.quantity, remaining: available - line.quantity };
}
