import assert from 'node:assert/strict';
import { reserve } from './service.mjs';
import { flagged, run } from '../shared/check.mjs';
await run(async () => {
  if (await flagged(new URL('./fail.flag', import.meta.url))) throw new Error('Injected stock failure');
  assert.deepEqual(reserve({ sku: 'book', quantity: 2 }, 3), { sku: 'book', reserved: 2, remaining: 1 });
  assert.throws(() => reserve({ sku: 'book', quantity: 2 }, 1), RangeError);
});
