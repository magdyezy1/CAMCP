import test from 'node:test';
import assert from 'node:assert/strict';
import {operationOf, reviewSummary} from '../dist/src/review-summary.js';

/**
 * r25-ask-mode-hints (owner's live check 2026-11-30): a review's summary names what it creates in words, not as the raw collection of the
 * route ("Create 1 product_sets"). Synthetic requests only; ids are invented.
 */
const request = (gateway, action, path, body = {}, method = 'POST') => ({
  gateway,
  action,
  method,
  path,
  query: {},
  body,
  headers: {},
  accountId: '111',
});

test('a Meta product set create reads "product set", not the raw collection', () => {
  const create = request(
    'meta_native_action',
    'meta_product_catalog_id_product_sets_create',
    '/v26.0/222/product_sets',
    {
      name: 'Synthetic set',
      filter: '{"price":{"gt":"0"}}',
    },
  );
  const one = operationOf(create);
  assert.equal(one.operation, 'create');
  assert.equal(one.entity, 'product set');
  assert.match(reviewSummary(create, []).text, /^Create 1 product set in account 111/);
});

test('a raw snake_case or kebab-case collection is read as one object of it; a bare word stays as it was', () => {
  const entity = (path, action = 'x_create') => operationOf(request('some_native_action', action, path)).entity;
  assert.equal(entity('/v1/accounts/1/custom_audiences'), 'custom audience');
  assert.equal(entity('/v1/accounts/1/saved-searches'), 'saved search');
  // A segment with no separator cannot be told from a singular that ends in s ('status'): left as it is.
  assert.equal(entity('/v1/accounts/1/status'), 'status');
  assert.equal(entity('/v1/accounts/1/pixels'), 'pixels');
  // An identifier is no collection name either.
  assert.equal(entity('/rest/sourceTypes/VIDEO_ADS'), 'VIDEO_ADS');
  // A segment with a custom method is no collection name.
  assert.equal(entity('/v2/accounts/1/version_headers:latest'), 'version_headers:latest');
  // The verb-last route of an RPC create names its noun the same way.
  assert.equal(entity('/open_api/v1.3/custom_audiences/create/'), 'custom audience');
});
