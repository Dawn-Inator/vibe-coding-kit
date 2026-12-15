import assert from 'node:assert/strict';
import { makeCheckoutRequest } from '../client/service.mjs';
import { createOrder } from '../orders/service.mjs';
import { reserve } from '../stock/service.mjs';
import { flagged, run } from '../shared/check.mjs';
await run(async () => {
  if (await flagged(new URL('./e2e-fail.flag', import.meta.url))) throw new Error('Injected checkout failure');
  const { line } = makeCheckoutRequest('book', 2);
  const reservation = reserve(line, 3);
  const order = createOrder(line);
  assert.equal(order.status, 'created');
  assert.equal(order.line.sku, reservation.sku);
  assert.equal(order.line.quantity, reservation.reserved);
  assert.equal(reservation.remaining, 1);
  assert.throws(() => reserve(line, 1), RangeError);
});
