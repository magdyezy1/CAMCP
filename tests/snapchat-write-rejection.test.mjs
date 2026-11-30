import test from 'node:test';
import assert from 'node:assert/strict';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {snapchatRejectionIsNonApplied} from '../dist/src/snapchat-write-rejection.js';

/**
 * r25-catalog-live-fixes, finding 2: Snapchat reports a refusal as HTTP 200, request_status ERROR, and a sub_request_status
 * ERROR with a reason for each record (the lead's live run of 2026-11-30). Every record refused with its reason is a definitive
 * refusal: nothing was applied. Anything that leaves a doubt stays uncertain.
 */
const write = {gateway: 'snapchat_native_action', readOnly: false, method: 'PUT', path: '/v1/campaigns/c1/adsquads'};
const row = (status, reason) => ({sub_request_status: status, ...(reason ? {reason} : {})});
const answer = (rows, key = 'adsquads') => ({request_status: 'ERROR', [key]: rows});

test('the adapter declares the proof', () => {
  assert.equal(providerHooks('snapchat_native_action').writes.rejectionIsNonApplied, snapchatRejectionIsNonApplied);
});

test('every record refused with a reason is a definitive refusal, in any list a Snapchat write answers with', () => {
  assert.equal(snapchatRejectionIsNonApplied(write, 200, answer([row('ERROR', 'Name is taken')])), true);
  assert.equal(
    snapchatRejectionIsNonApplied(write, 200, answer([row('ERROR', 'a'), row('ERROR', 'b')], 'campaigns')),
    true,
  );
});

test('anything that leaves a doubt is not a proof', () => {
  const doubts = [
    ['a record without a reason', 200, answer([row('ERROR')])],
    ['a refused record beside an applied one', 200, answer([row('ERROR', 'x'), row('SUCCESS')])],
    ['a SUCCESS request', 200, {request_status: 'SUCCESS', adsquads: [row('ERROR', 'x')]}],
    ['no records at all', 200, {request_status: 'ERROR'}],
    ['an empty list', 200, answer([])],
    ['a server failure', 500, answer([row('ERROR', 'x')])],
    ['a rate limit', 429, answer([row('ERROR', 'x')])],
  ];
  for (const [name, status, body] of doubts)
    assert.equal(snapchatRejectionIsNonApplied(write, status, body), false, name);
  assert.equal(snapchatRejectionIsNonApplied({...write, readOnly: true}, 200, answer([row('ERROR', 'x')])), false);
  assert.equal(
    snapchatRejectionIsNonApplied({...write, gateway: 'meta_native_action'}, 200, answer([row('ERROR', 'x')])),
    false,
  );
});
