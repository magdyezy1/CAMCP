import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tiktokAdgroupUnchangedFields,
  tiktokAdgroupUpdateImpact,
  tiktokAdgroupWithoutUnchanged,
} from '../src/tiktok-adgroup-updates.js';
import {namesSpendField, namesActiveStatus} from '../src/spend-effects.js';
import {differing} from '../src/verification-reads.js';
import {spendConfirmationError} from '../src/preflight.js';
import {providerHooks} from '../src/provider-hooks.js';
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
test('only the bid field of the ad groupâ€™s strategy is restated, per strategy', () => {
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

// r25-targetclear-global: a limit the update removes is seen, as the Smart+ edit shows it. The page (update-an-ad-group v1.3, read 2026-12-06) documents no
// limit for languages (empty), gender (GENDER_UNLIMITED) and age_groups ([]); the other lists are sent as given and shown, with no claim that they clear.
test('a classic update that removes a targeting limit shows before and "cleared (no limit)", widens, and needs the spend flag', () => {
  const state = read(row({gender: 'GENDER_MALE', age_groups: ['AGE_25_34']})),
    plan = update({languages: [], gender: 'GENDER_UNLIMITED', age_groups: []}),
    impact = tiktokAdgroupUpdateImpact(plan, state)!,
    shown = impact.targeting_changes as JsonObject;
  assert.deepEqual(shown.languages, {before: ['en'], after: 'cleared (no limit)'});
  assert.deepEqual(shown.gender, {before: 'GENDER_MALE', after: 'cleared (no limit)'});
  assert.deepEqual(shown.age_groups, {before: ['AGE_25_34'], after: 'cleared (no limit)'});
  assert.match(
    String(impact.widens_delivery),
    /removes the limit of languages, age_groups, gender|removes the limit of/,
  );
  // The values go to TikTok as given.
  assert.deepEqual((plan.body as JsonObject).languages, []);
  assert.equal((plan.body as JsonObject).gender, 'GENDER_UNLIMITED');
  // The edit asks for spend_change_confirmed, naming the changed fields (and not the ones restated at their read value).
  const asked = spendConfirmationError(plan, state);
  assert.equal(asked?.code, 'SPEND_CONFIRMATION_REQUIRED');
  assert.deepEqual((asked?.details as JsonObject).fields, ['age_groups', 'gender', 'languages']);
});

test('the read-back of a classic clear: a value TikTok still holds is a difference, an absent key is the clear applied', () => {
  assert.deepEqual(differing({languages: []}, {languages: ['en']}), ['/languages']);
  assert.deepEqual(differing({languages: []}, {}), []);
  assert.deepEqual(differing({gender: 'GENDER_UNLIMITED'}, {gender: 'GENDER_MALE'}), ['/gender']);
});

test('a classic update that empties a list the page is silent on shows it before and after without saying it clears', () => {
  const plan = update({interest_category_ids: [], audience_ids: ['a2']}),
    impact = tiktokAdgroupUpdateImpact(plan, read(row({interest_category_ids: ['i1'], audience_ids: ['a1']})))!,
    shown = impact.targeting_changes as JsonObject;
  assert.deepEqual(shown.interest_category_ids, {before: ['i1'], after: []});
  assert.deepEqual(shown.audience_ids, {before: ['a1'], after: ['a2']});
  assert.match(String(impact.widens_delivery), /does not say whether an empty list clears interest_category_ids/);
  assert.doesNotMatch(JSON.stringify(shown), /cleared/);
  // A change that removes no limit says nothing of widening, and an unchanged named field is not listed.
  const narrow = tiktokAdgroupUpdateImpact(
    update({audience_ids: ['a2'], languages: ['en']}),
    read(row({audience_ids: ['a1']})),
  )!;
  assert.equal(narrow.widens_delivery, undefined);
  assert.deepEqual(Object.keys(narrow.targeting_changes as JsonObject), ['audience_ids']);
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

// The read-back of a classic clear (r25-targetclear-global, coordinator review 2026-12-06): TikTok's get leaves the key out after an explicit [] (live 2026-12-06).
const clearReadBack = (body: JsonObject, live: JsonObject) => {
  const review = providerHooks('tiktok_native_action')!.review!,
    plan = update(body),
    item = review.verification!(
      plan,
      {data: {data: {adgroup_id: '9'}}} as never,
      (path, query) =>
        ({
          gateway: 'tiktok_native_action',
          method: 'GET',
          path,
          query,
          headers: {},
        }) as unknown as CompiledRequest,
      () => [],
    )[0]!,
    actual = review.observed!(item.read, {data: {list: [live]}} as never) as JsonObject;
  return {item, actual, changed: differing(item.expected, actual)};
};

test('classic clear read-back (a): the keys absent or null on the read are verified and the clear check says each reads back as no value', () => {
  for (const live of [{adgroup_id: '9'}, {adgroup_id: '9', age_groups: null, languages: []}]) {
    const {item, actual, changed} = clearReadBack({age_groups: [], languages: []}, live);
    assert.deepEqual(changed, [], 'nothing differs');
    const check = (item.observe!(actual) as JsonObject).clear_check;
    assert.deepEqual(check.applied, ['languages', 'age_groups']);
    assert.deepEqual(check.not_applied, {});
  }
});

test('classic clear read-back (b)/(c): a list the read still holds is not applied and its held value is shown, a silent list as well', () => {
  const {item, actual, changed} = clearReadBack(
    {age_groups: [], interest_category_ids: []},
    {adgroup_id: '9', age_groups: ['AGE_25_34'], interest_category_ids: ['1001']},
  );
  assert.deepEqual(changed.sort(), ['/age_groups', '/interest_category_ids']);
  const check = (item.observe!(actual) as JsonObject).clear_check;
  assert.deepEqual(check.not_applied, {age_groups: {read: ['AGE_25_34']}, interest_category_ids: {read: ['1001']}});
  assert.match(check.meaning, /not applied/);
  // A silent list that reads back with the key absent is the same rule: cleared.
  const ok = clearReadBack({interest_category_ids: []}, {adgroup_id: '9'});
  assert.deepEqual(ok.changed, []);
  assert.deepEqual((ok.item.observe!(ok.actual) as JsonObject).clear_check.applied, ['interest_category_ids']);
});
