import assert from 'node:assert/strict';
import { makeCheckoutRequest } from './service.mjs';
import { flagged, run } from '../shared/check.mjs';
await run(async () => {
  if (await flagged(new URL('./slow.flag', import.meta.url)))
    await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.deepEqual(makeCheckoutRequest('book', 2), { line: { sku: 'book', quantity: 2 } });
  assert.throws(() => makeCheckoutRequest('book', -1), TypeError);
});
