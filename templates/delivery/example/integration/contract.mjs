import assert from 'node:assert/strict';
import { makeCheckoutRequest } from '../client/service.mjs';
import { reserve } from '../stock/service.mjs';
import { run } from '../shared/check.mjs';
await run(() => {
  const { line } = makeCheckoutRequest('book', 2);
  assert.deepEqual(reserve(line, 3), { sku: 'book', reserved: 2, remaining: 1 });
  assert.throws(() => reserve(line, 1), RangeError);
});
