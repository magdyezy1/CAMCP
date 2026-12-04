import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {reviewWindowMs, duringGroupPart, groupOwnershipFloorMs} from '../dist/src/review-window.js';

/**
 * r25-review-window (friction 3): one function says how long a review lasts, and the ownership a group part observes outlives it.
 */
const tenantId = 'review-window',
  owner = {tenantId, userId: 'owner', role: 'admin'},
  connection = {
    id: '11111111-1111-4111-8111-111111111111',
    tenantId,
    gateway: 'snapchat_native_action',
    accounts: ['a1'],
    writeAccounts: ['a1'],
    enabled: true,
    label: 'Synthetic',
    scopes: [],
  },
  minute = 60_000;

test('a single review is five minutes and a part of a group fifteen', () => {
  assert.equal(reviewWindowMs(undefined, false), 5 * minute);
  assert.equal(reviewWindowMs(undefined, true), 15 * minute);
});

test('ownership observed inside a group part outlives the group window; outside it keeps five minutes; longer lives are never cut', t => {
  const store = new Store(':memory:', Buffer.alloc(32, 77).toString('base64'));
  t.after(() => store.close());
  store.putConnection(owner, connection, {accessToken: 'synthetic'});
  const expiry = id =>
    store.db.prepare('SELECT expires_at FROM resource_ownership WHERE resource=?').get(id).expires_at;
  assert.equal(groupOwnershipFloorMs(), 0);
  store.rememberResource(connection, 'a1', 'creatives/1');
  assert.ok(expiry('creatives/1') - Date.now() <= 5 * minute, 'single review: five minutes');
  duringGroupPart(() => {
    store.rememberResource(connection, 'a1', 'creatives/2');
    store.rememberResource(connection, 'a1', 'campaigns/3', 6 * 60 * minute);
  });
  assert.ok(expiry('creatives/2') - Date.now() > 15 * minute, 'group part: longer than the window');
  assert.ok(expiry('campaigns/3') - Date.now() > 5.9 * 60 * minute, 'six hours stays six hours');
  // The floor holds across awaits inside the part.
  return duringGroupPart(async () => {
    await new Promise(r => setTimeout(r, 5));
    assert.ok(groupOwnershipFloorMs() > 15 * minute);
  });
});
