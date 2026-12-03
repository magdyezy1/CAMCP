import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tiktokAdgroupUnchangedFields,
  tiktokAdgroupUpdateImpact,
  tiktokAdgroupWithoutUnchanged,
} from '../src/tiktok-adgroup-updates.js';
import {namesSpendField, namesActiveStatus} from '../src/spend-effects.js';
import {assertRefused} from './helpers/assert-refused.js';
import type {CompiledRequest, JsonObject} from '../src/types.js';

// TikTok's "Update an ad group" (slug update-an-ad-group, v1.3, read 2026-12-03): "This update mode of this endpoint is full replacement, not
// incremental update." A body that names only what it changes used to be sent as given; the review now restates the rest from the ad group's read.
const update = (body: JsonObject): CompiledRequest =>
  ({
    gateway: 'tiktok_native_action',
    action: 'tiktok_adgroup_update',
    method: 'POST',
    path: '/v1.3/adgroup/update/',
    query: {},
    headers: {},
    body: {advertiser_id: '1', adgroup_id: '9', ...body},
  }) as unknown as CompiledRequest;
const row = (over: JsonObject = {}): JsonObject => ({
  adgroup_id: '9',
  adgroup_name: 'Old name',
  budget: 50,
  bid_type: 'BID_TYPE_CUSTOM',
  billing_event: 'CPC',
  bid_price: 2,
  conversion_bid_price: null,
  location_ids: ['6252001'],
  languages: ['en'],
  share_disabled: true,
  zipcode_ids: ['z1'],
  schedule_type: 'SCHEDULE_START_END',
  schedule_start_time: '2020-01-01 00:00:00',
  schedule_end_time: '2999-01-01 00:00:00',
  ios14_targeting: 'IOS14_PLUS',
  min_ios_version: '15.0',
  campaign_id: 'not on the update page',
  ...over,
});
const read = (r: JsonObject) => [{data: {list: [r]}}];

test('a partial classic ad group update is sent whole: every listed field the read holds is restated verbatim and shown as restated_unchanged', () => {
  const plan = update({adgroup_name: 'New name'}),
    impact = tiktokAdgroupUpdateImpact(plan, read(row()))!,
    body = plan.body as JsonObject;
  assert.equal(body.adgroup_name, 'New name');
  // Restated at the read's value, verbatim.
  assert.equal(body.budget, 50);
  assert.equal(body.bid_price, 2);
  assert.deepEqual(body.location_ids, ['6252001']);
  assert.deepEqual(body.languages, ['en']);
  assert.equal(body.schedule_end_time, '2999-01-01 00:00:00');
  // What the page marks incremental, what it cannot update once set, what has started and what is not on the update page are never restated.
  for (const left of [
    'share_disabled',
    'zipcode_ids',
    'ios14_targeting',
    'min_ios_version',
    'schedule_start_time',
    'schedule_type',
    'campaign_id',
  ])
    assert.equal(Object.hasOwn(body, left), false, left);
  // A field the read holds empty is never invented.
  assert.equal(Object.hasOwn(body, 'conversion_bid_price'), false);
  const shown = (impact.restated_unchanged as JsonObject[])[0]!;
  assert.equal(shown.adgroup_id, '9');
  assert.equal(shown.fields.budget, 50);
  assert.equal(Object.hasOwn(shown.fields, 'adgroup_name'), false);
  // At execute the body is whole already and nothing more is filled.
  assert.equal(tiktokAdgroupUpdateImpact(plan, read(row())), undefined);
});

test('the partner of a field the caller names is not restated beside it', () => {
  const plan = update({bid_price: 3});
  tiktokAdgroupUpdateImpact(plan, read(row({conversion_bid_price: 1})));
  assert.equal((plan.body as JsonObject).bid_price, 3);
  assert.equal(Object.hasOwn(plan.body as JsonObject, 'conversion_bid_price'), false);
});

// The bid fields follow the bid strategy (update-an-ad-group, read 2026-12-03): bid_price "Valid only when bid_type is BID_TYPE_CUSTOM and billing_event is
// CPC, CPM, or CPV"; conversion_bid_price "Valid only when bid_type is BID_TYPE_CUSTOM and billing_event is OCPM"; roas_bid "Required when deep_bid_type is
// VO_MIN_ROAS"; budget "cannot be updated when Campaign Budget Optimization is on" (and is returned as 0.0 then). A zero bid is no price.
const filled = (r: JsonObject, body: JsonObject = {adgroup_name: 'New name'}) => {
  const plan = update(body);
  tiktokAdgroupUpdateImpact(plan, read(row(r)));
  return plan.body as JsonObject;
};
test('only the bid field of the ad group’s strategy is restated, per strategy', () => {
  // A custom cost-per-click bid: the price, never the conversion price beside it.
  let body = filled({bid_price: 2, conversion_bid_price: 3});
  assert.equal(body.bid_price, 2);
  assert.equal(Object.hasOwn(body, 'conversion_bid_price'), false);
  // A custom optimized bid: the conversion price, never the click price.
  body = filled({billing_event: 'OCPM', bid_price: 2, conversion_bid_price: 3});
  assert.equal(body.conversion_bid_price, 3);
  assert.equal(Object.hasOwn(body, 'bid_price'), false);
  // No bid set by hand: neither price.
  body = filled({bid_type: 'BID_TYPE_NO_BID', bid_price: 2, conversion_bid_price: 3});
  assert.equal(body.bid_type, 'BID_TYPE_NO_BID');
  assert.equal(Object.hasOwn(body, 'bid_price'), false);
  assert.equal(Object.hasOwn(body, 'conversion_bid_price'), false);
  // An in-app event strategy: the ROAS bid only for VO_MIN_ROAS, the cost bid for the others.
  body = filled({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 1.5, deep_cpa_bid: 4});
  assert.equal(body.roas_bid, 1.5);
  assert.equal(Object.hasOwn(body, 'deep_cpa_bid'), false);
  body = filled({deep_bid_type: 'VO_MIN', roas_bid: 1.5, deep_cpa_bid: 4});
  assert.equal(body.deep_cpa_bid, 4);
  assert.equal(Object.hasOwn(body, 'roas_bid'), false);
  // A strategy the caller names decides, not the ad group's own.
  body = filled({billing_event: 'CPC', bid_price: 2}, {bid_type: 'BID_TYPE_NO_BID'});
  assert.equal(Object.hasOwn(body, 'bid_price'), false);
  // A zero the read returns is no price and is not restated.
  body = filled({bid_price: 0});
  assert.equal(Object.hasOwn(body, 'bid_price'), false);
});

test('under Campaign Budget Optimization (the read returns a budget of 0) the budget, bid type and pacing are not restated', () => {
  const body = filled({budget: 0, pacing: 'PACING_MODE_SMOOTH'});
  for (const left of ['budget', 'bid_type', 'pacing']) assert.equal(Object.hasOwn(body, left), false, left);
  assert.equal(body.adgroup_name, 'New name');
});

test('a search keyword goes back without the output keys a read adds', () => {
  const body = filled({
    search_keywords: [
      {keyword: 'shoes', match_type: 'EXACT', keyword_bid_type: 'CUSTOM', keyword_bid: 1, reject_info: {x: 1}},
    ],
  });
  assert.deepEqual(body.search_keywords, [
    {keyword: 'shoes', match_type: 'EXACT', keyword_bid_type: 'CUSTOM', keyword_bid: 1},
  ]);
});

test('a named incremental field is disclosed as adding, and never restated', () => {
  const plan = update({zipcode_ids: ['z2']}),
    impact = tiktokAdgroupUpdateImpact(plan, read(row()))!;
  assert.match(String((impact.incremental_fields as JsonObject).zipcode_ids), /adds the value you name/);
  assert.deepEqual((plan.body as JsonObject).zipcode_ids, ['z2']);
});

test('an update whose ad group the read did not return is refused, and nothing is sent partial', () => {
  for (const state of [[], read(row({adgroup_id: '10'})), [{data: {list: []}}], [{}]])
    assert.throws(
      () => tiktokAdgroupUpdateImpact(update({adgroup_name: 'New name'}), state),
      e => assertRefused(e, 'INCOMPLETE_STATE'),
    );
});

test('the spend and activation rules still judge only what the caller changed', () => {
  // A rename restates the budget and the bid at their own values: those are no edit, so it asks for no spend confirmation.
  const state = read(row()),
    rename = update({adgroup_name: 'New name'});
  tiktokAdgroupUpdateImpact(rename, state);
  const same = tiktokAdgroupUnchangedFields(rename, state);
  assert.ok(same.includes('budget') && same.includes('bid_price') && same.includes('location_ids'));
  assert.equal(same.includes('adgroup_name'), false);
  const judged = tiktokAdgroupWithoutUnchanged(rename, state);
  assert.equal(namesSpendField(judged), false);
  assert.equal(namesActiveStatus(judged), false);
  assert.equal((judged.body as JsonObject).adgroup_id, '9');
  // A caller who changes the budget is judged as before: the changed field stays in what the rules read.
  const budget = update({budget: 60});
  tiktokAdgroupUpdateImpact(budget, state);
  assert.equal(tiktokAdgroupUnchangedFields(budget, state).includes('budget'), false);
  assert.equal(namesSpendField(tiktokAdgroupWithoutUnchanged(budget, state)), true);
});
