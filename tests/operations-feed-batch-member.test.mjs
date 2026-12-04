import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {operationsFeedRows} from '../dist/src/operations-feed-repository.js';

/**
 * r25-review-window (review S3-2): a media review without a creation time is dated by its expiry minus the five minutes it used to last. A
 * prepare_batch member lasts fifteen minutes and carries its creation time, so it is dated by that, never by a moment in the future.
 */
const tenant = 'feed-batch';

test('a fifteen-minute batch member is dated by its creation, not ten minutes ahead', () => {
  const store = new Store(':memory:', Buffer.alloc(32, 72).toString('base64'));
  try {
    const now = Date.now(),
      plan = {platform: 'meta', account_id: '123', name: 'Batch'};
    store.putDocument(tenant, 'media_review', 'member', {
      user_id: 'operator',
      plan,
      created_at: now - 1000,
      expires_at: now - 1000 + 900000,
    });
    store.putDocument(tenant, 'media_review', 'old-shape', {user_id: 'operator', plan, expires_at: now + 200000});
    const rows = operationsFeedRows(store, tenant, now, null, null),
      at = id => rows.find(o => o.id === id)?.at;
    assert.equal(at('member'), now - 1000, 'the batch member is dated by its creation');
    assert.equal(at('old-shape'), now + 200000 - 300000, 'a review with no creation time keeps its old date');
  } finally {
    store.close();
  }
});
