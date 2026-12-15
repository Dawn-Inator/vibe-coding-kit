import { validateLine } from '../shared/api.mjs';

export function makeCheckoutRequest(sku, quantity) {
  return { line: { ...validateLine({ sku, quantity }) } };
}
