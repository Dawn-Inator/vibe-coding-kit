import assert from 'node:assert/strict';
import { reserve } from './service.mjs';
import { run } from '../shared/check.mjs';
await run(() => {
  const result = reserve({ sku: 'book', quantity: 1 }, 2);
  assert.equal(result.sku, 'book');
  assert.equal(result.reserved, 1);
  assert.equal(result.remaining, 1);
  assert.throws(() => reserve({ sku: '', quantity: 1 }, 2), TypeError);
});
