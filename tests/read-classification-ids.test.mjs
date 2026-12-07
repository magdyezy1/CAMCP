// A read stays a read whatever words a caller's ID values hold (lead decision 2026-12-07, r25-m8-reddit-reads): the write-word
// check of src/execution-risk.ts reads the route's own path template, never argument values; a verb smuggled into a path
// (a `:mutate` suffix, a multi-segment `{+name}`) and a template that names a write are still refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import {independentlyReadOnly} from '../dist/src/execution-risk.js';

const plan = (gateway, path, pathTemplate, extra = {}) => ({
  gateway,
  action: 'op/ACTION',
  method: 'GET',
  path,
  ...(pathTemplate ? {pathTemplate} : {}),
  query: {},
  headers: {},
  readOnly: true,
  destructive: false,
  requiresConfirmation: false,
  evidence: 'test',
  warnings: [],
  ...extra,
});
const ids = 'upload-create-delete-update-0001';

test('IDs holding write words leave a read a read, on Reddit and on X Ads', () => {
  assert.equal(
    independentlyReadOnly(
      plan('reddit_native_action', '/api/v3/creative_assets/uploads/' + ids, '/api/v3/creative_assets/uploads/{id}'),
    ),
    true,
  );
  assert.equal(
    independentlyReadOnly(
      plan(
        'reddit_native_action',
        '/api/v3/profiles/' + ids + '/creative_assets',
        '/api/v3/profiles/{profile_id}/creative_assets',
      ),
    ),
    true,
  );
  assert.equal(
    independentlyReadOnly(
      plan('x_ads_native_action', '/12/accounts/' + ids + '/campaigns', '/12/accounts/{account_id}/campaigns'),
    ),
    true,
  );
});

test('a write is still a write: the template, a smuggled verb, a multi-segment value and a plan without a template', () => {
  // The route itself names a write.
  assert.equal(
    independentlyReadOnly(plan('reddit_native_action', '/api/v3/ads/1/update', '/api/v3/ads/{ad_id}/update')),
    false,
  );
  // A verb after a colon in a single-segment value (Google's RPC suffix).
  assert.equal(
    independentlyReadOnly(plan('reddit_native_action', '/api/v3/ads/1:mutate', '/api/v3/ads/{ad_id}')),
    false,
  );
  // A multi-segment placeholder can carry whole path segments.
  assert.equal(
    independentlyReadOnly(plan('reddit_native_action', '/api/v3/ads/1/delete', '/api/v3/ads/{+name}')),
    false,
  );
  // A path that is not an instance of its template, and a plan with no template, read every word of the path as before.
  assert.equal(
    independentlyReadOnly(plan('reddit_native_action', '/api/v3/ads/1/create', '/api/v3/ads/{ad_id}')),
    false,
  );
  assert.equal(independentlyReadOnly(plan('reddit_native_action', '/api/v3/creative_assets/uploads/' + ids)), false);
  // A catalogue write stays a write whatever its path.
  assert.equal(
    independentlyReadOnly(
      plan('reddit_native_action', '/api/v3/ads/1', '/api/v3/ads/{ad_id}', {method: 'PATCH', readOnly: false}),
    ),
    false,
  );
});
