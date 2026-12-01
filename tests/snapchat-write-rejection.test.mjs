import test from 'node:test';
import assert from 'node:assert/strict';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {snapchatRejectionIsNonApplied} from '../dist/src/snapchat-write-rejection.js';

/**
 * r25-catalog-live-fixes, finding 2 and review fixes S1, S2: Snapchat reports a refusal as HTTP 200, request_status ERROR, and one
 * sub-request for each record sent, each ERROR with its reason (`sub_request_error_reason`, the field this code base reads; the
 * lead's live run of 2026-11-30 carried CAT_VALIDATION_ERROR_CANNOT_SWITCH_CATALOG_SOURCE). Only a refusal of the request itself,
 * for every record sent, is a proof that nothing was applied. Anything that leaves a doubt stays uncertain.
 */
const write = {
  gateway: 'snapchat_native_action',
  readOnly: false,
  method: 'PUT',
  path: '/v1/campaigns/c1/adsquads',
  body: {adsquads: [{id: 'a'}]},
};
const sent = n => ({...write, body: {adsquads: Array.from({length: n}, (_, i) => ({id: 'a' + i}))}});
const row = (status, reason) => ({sub_request_status: status, ...(reason ? {sub_request_error_reason: reason} : {})});
const answer = (rows, key = 'adsquads') => ({request_status: 'ERROR', [key]: rows});
const live =
  'Error code: CAT_VALIDATION_ERROR_CANNOT_SWITCH_CATALOG_SOURCE, message: Catalog source cannot be switched.';

test('the adapter declares the proof', () => {
  assert.equal(providerHooks('snapchat_native_action').writes.rejectionIsNonApplied, snapchatRejectionIsNonApplied);
});

test('every record sent, refused with a validation reason, is a definitive refusal', () => {
  assert.equal(snapchatRejectionIsNonApplied(write, 200, answer([row('ERROR', live)])), true);
  assert.equal(
    snapchatRejectionIsNonApplied(sent(2), 200, answer([row('ERROR', 'Name is required'), row('ERROR', live)])),
    true,
  );
  // A word that merely contains "rate" does not make a validation refusal transient (review note on the RATE match).
  assert.equal(
    snapchatRejectionIsNonApplied(write, 200, answer([row('ERROR', 'Cannot use a separate event source')])),
    true,
  );
  const del = {gateway: 'snapchat_native_action', readOnly: false, method: 'DELETE', path: '/v1/catalogs/c1'};
  assert.equal(snapchatRejectionIsNonApplied(del, 200, answer([row('ERROR', 'Catalog not found')], 'catalogs')), true);
});

test('anything that leaves a doubt is not a proof', () => {
  const doubts = [
    ['3 records sent and 1 answered', sent(3), 200, answer([row('ERROR', live)])],
    ['1 record sent and 2 answered', write, 200, answer([row('ERROR', live), row('ERROR', live)])],
    ['an internal error', write, 200, answer([row('ERROR', 'Internal server error')])],
    ['a timeout', write, 200, answer([row('ERROR', 'Timeout')])],
    [
      'a reason that names a validation and a timeout',
      write,
      200,
      answer([row('ERROR', 'Invalid request: timed out')]),
    ],
    ['a rate limit', write, 200, answer([row('ERROR', 'Rate limit exceeded')])],
    ['a validation word beside a rate limit', write, 200, answer([row('ERROR', 'Invalid request: rate_limit hit')])],
    ['a try-again reason', write, 200, answer([row('ERROR', 'Please try again later')])],
    ['an empty reason', write, 200, answer([row('ERROR', '')])],
    ['no reason', write, 200, answer([row('ERROR')])],
    ['a reason in a field nothing documents', write, 200, answer([{sub_request_status: 'ERROR', reason: live}])],
    ['a reason that is not recognised', write, 200, answer([row('ERROR', 'Something went wrong')])],
    ['a refused record beside an applied one', sent(2), 200, answer([row('ERROR', live), row('SUCCESS')])],
    ['a SUCCESS request', write, 200, {request_status: 'SUCCESS', adsquads: [row('ERROR', live)]}],
    ['the wrong list', write, 200, answer([row('ERROR', live)], 'campaigns')],
    ['no records at all', write, 200, {request_status: 'ERROR'}],
    ['an empty list', write, 200, answer([])],
    ['a server failure', write, 500, answer([row('ERROR', live)])],
    ['a rate limit', write, 429, answer([row('ERROR', live)])],
  ];
  for (const [name, plan, status, body] of doubts)
    assert.equal(snapchatRejectionIsNonApplied(plan, status, body), false, name);
  assert.equal(snapchatRejectionIsNonApplied({...write, readOnly: true}, 200, answer([row('ERROR', live)])), false);
  assert.equal(
    snapchatRejectionIsNonApplied({...write, gateway: 'meta_native_action'}, 200, answer([row('ERROR', live)])),
    false,
  );
});
