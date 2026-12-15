import assert from 'node:assert/strict';
import { createOrder } from './service.mjs';
import { run } from '../shared/check.mjs';
await run(() => {
  assert.deepEqual(createOrder({ sku: 'book', quantity: 2 }), {
    id: 'order:book',
    line: { sku: 'book', quantity: 2 },
    status: 'created',
  });
  assert.throws(() => createOrder({ sku: 'book', quantity: 0 }), TypeError);
});
