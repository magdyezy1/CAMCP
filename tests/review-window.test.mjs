import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewWindowMs, groupRenewer, duringGroupPart} from '../dist/src/review-window.js';

/**
 * r25-review-window (friction 3): one function says how long a review lasts. Ownership is renewed at execute, not lengthened
 * (tests/review-window-group.test.mjs).
 */
const minute = 60_000;

test('a single review is five minutes and a part of a group fifteen', () => {
  assert.equal(reviewWindowMs(undefined, false), 5 * minute);
  assert.equal(reviewWindowMs(undefined, true), 15 * minute);
});

test('the renewer is set only inside the calls a group makes for its parts, and holds across awaits', async () => {
  assert.equal(groupRenewer(), undefined);
  const renew = async () => true;
  await duringGroupPart(renew, async () => {
    await new Promise(r => setTimeout(r, 5));
    assert.equal(groupRenewer(), renew);
  });
  assert.equal(groupRenewer(), undefined);
});
