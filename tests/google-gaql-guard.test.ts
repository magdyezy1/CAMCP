import test from 'node:test';
import assert from 'node:assert/strict';
import {gaqlRefusal, refused} from './helpers/google-gaql-guard.js';

// The shared guard of the Google search fakes (r25-google-rmf-fixes, 2026-12-10). Its own file: a refusal it remembers fails the
// file it is remembered in, so the test that makes one on purpose forgets it when it is done.
test('a query with a field v25 lacks is answered as Google answers it and remembered', async t => {
  t.after(() => {
    refused.length = 0;
  });
  const answer = gaqlRefusal('SELECT campaign.id, campaign.start_date, campaign.end_date FROM campaign');
  assert.ok(answer);
  assert.equal(answer.status, 400);
  const body = await answer.json();
  assert.equal(body.error.status, 'INVALID_ARGUMENT');
  const errors = body.error.details[0].errors;
  assert.deepEqual(
    errors.map((e: {errorCode: {queryError: string}}) => e.errorCode.queryError),
    ['UNRECOGNIZED_FIELD', 'UNRECOGNIZED_FIELD'],
  );
  assert.match(errors[0].message, /campaign\.start_date/);
  assert.match(errors[1].message, /campaign\.end_date/);
  assert.equal(refused.length, 1);
});

// r25-google-rmf-fixes-3 (RMF M.98 again, 2026-12-10): the state read of `update_mask: maximize_conversions` selected two campaign fields Google does not list as
// selectable on campaign, the live prepare was answered HTTP 400 QUERY_ERROR PROHIBITED_FIELD_IN_SELECT_CLAUSE, and every fake answered the same read. The guard now
// refuses such a field as Google did, so that a read that names one is red in a test before it is red on an account.
test('a campaign field Google does not list as selectable on campaign is answered as Google answered the field report, and remembered', async t => {
  t.after(() => {
    refused.length = 0;
  });
  const answer = gaqlRefusal(
    "SELECT campaign.resource_name, campaign.name, campaign.maximize_conversions.cpc_bid_ceiling_micros, campaign.maximize_conversions.cpc_bid_floor_micros, campaign.maximize_conversions.target_cpa_micros, campaign.bidding_strategy_type FROM campaign WHERE campaign.resource_name IN ('customers/123/campaigns/1')",
  );
  assert.ok(answer);
  assert.equal(answer.status, 400);
  const body = await answer.json();
  assert.equal(body.error.status, 'INVALID_ARGUMENT');
  const errors = body.error.details[0].errors;
  assert.deepEqual(
    errors.map((e: {errorCode: {queryError: string}}) => e.errorCode.queryError),
    ['PROHIBITED_FIELD_IN_SELECT_CLAUSE', 'PROHIBITED_FIELD_IN_SELECT_CLAUSE'],
  );
  assert.match(errors[0].message, /campaign\.maximize_conversions\.cpc_bid_ceiling_micros/);
  assert.match(errors[1].message, /campaign\.maximize_conversions\.cpc_bid_floor_micros/);
  assert.equal(refused.length, 1);
});

test('the fields Google lists as selectable on campaign, and the same fields of bidding_strategy, are left alone', () => {
  assert.equal(
    gaqlRefusal(
      'SELECT campaign.resource_name, campaign.name, campaign.maximize_conversions.target_cpa_micros, campaign.bidding_strategy_type FROM campaign',
    ),
    undefined,
  );
  assert.equal(
    gaqlRefusal(
      'SELECT bidding_strategy.maximize_conversions.cpc_bid_ceiling_micros, bidding_strategy.maximize_conversion_value.cpc_bid_floor_micros FROM bidding_strategy',
    ),
    undefined,
  );
  assert.deepEqual(refused, []);
});

test('a query the pinned table agrees with, and a body without a query, are left alone', () => {
  assert.equal(
    gaqlRefusal('SELECT campaign.id, campaign.start_date_time, campaign.end_date_time FROM campaign'),
    undefined,
  );
  assert.equal(gaqlRefusal(undefined), undefined);
  assert.equal(gaqlRefusal(42), undefined);
  assert.deepEqual(refused, []);
});
