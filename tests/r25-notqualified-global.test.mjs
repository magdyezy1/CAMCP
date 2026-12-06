import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertDV360AdAsset} from '../dist/src/dv360-ad-assets.js';
import {
  assertGoogleUserListOperation,
  assertGoogleUserListRecord,
  googleUserListCanonical,
  googleUserListImpact,
} from '../dist/src/google-user-lists.js';
import {
  assertGoogleValueRuleRecord,
  googleValueRuleCanonical,
  googleValueRuleImpact,
} from '../dist/src/google-value-rules.js';
import {differing} from '../dist/src/verification-reads.js';
import {xCatalogIngestion} from '../dist/src/x-catalog-ingestion.js';
import {redditPublicUrl} from '../dist/src/reddit-post-creation.js';
import {assertRedditWrite} from '../dist/src/reddit-writes.js';
import {criteoCampaignImpact} from '../dist/src/criteo-campaign-writes.js';

// r25-notqualified-global: a refusal never says "not qualified" or "AMCP qualifies no change" where a route of AMCP exists now (stale), or where the
// limit is the platform's. A stale refusal names the working route as an amcp_route alternative; a platform limit is impossible with the route that works.
const caught = fn => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return assert.fail('expected a refusal');
};
/** The entries of a refusal: the listed violations, or the lone refusal itself. */
const entries = e =>
  e.details.violations ?? [
    {field: e.details.field, message: e.message, kind: e.details.kind, alternatives: e.details.alternatives},
  ];
const entry = (e, field) =>
  entries(e).find(v => v.field === field) ?? assert.fail(field + ' not in ' + JSON.stringify(entries(e)));
const route = (v, pattern) =>
  assert.ok(
    (v.alternatives ?? []).some(a => a.kind === 'amcp_route' && pattern.test(a.text)),
    JSON.stringify(v.alternatives),
  );
const noClaim = v => {
  assert.doesNotMatch(v.message, /not qualified|qualifies no/i, v.message);
  assert.ok(!(v.alternatives ?? []).some(a => a.kind === 'not_qualified'), JSON.stringify(v.alternatives));
};

test('DV360 image ad asset: adAssets.create takes video assets only (the platform), and amcp_media uploads the image', () => {
  const e = caught(() =>
    assertDV360AdAsset({
      gateway: 'dv360_native_action',
      method: 'POST',
      path: '/v4/advertisers/123/adAssets',
      accountId: '123',
      query: {},
      headers: {},
      body: {adAsset: {adAssetType: 'AD_ASSET_TYPE_IMAGE'}},
    }),
  );
  const v = entry(e, 'adAsset.adAssetType');
  assert.equal(v.kind, 'impossible');
  noClaim(v);
  route(v, /amcp_media/);
  route(v, /ad_asset/);
});

// r25-google-crm-lists: the two queued items are sent now (Google decides eligibility and the allowlist).
test('Google Customer Match list creation: sent, validated against v23 CrmBasedUserListInfo, reviewed as an empty list loaded by the Data Manager route', () => {
  assert.doesNotThrow(() => assertGoogleUserListOperation('userLists', {create: {crmBasedUserList: {}}}));
  const ok = (r, creating = true) => assertGoogleUserListRecord('userLists', r, creating);
  const base = {name: 'Customers', membershipStatus: 'OPEN'};
  assert.doesNotThrow(() => ok({...base, membershipLifeSpan: 540, crmBasedUserList: {uploadKeyType: 'CONTACT_INFO'}}));
  assert.doesNotThrow(() =>
    ok({...base, crmBasedUserList: {uploadKeyType: 'MOBILE_ADVERTISING_ID', appId: 'com.example.app'}}),
  );
  const bad = (r, pattern) => assert.match(caught(() => ok({...base, ...r})).message, pattern);
  bad({crmBasedUserList: {}}, /uploadKeyType is required/);
  bad({crmBasedUserList: {uploadKeyType: 'MOBILE_ADVERTISING_ID'}}, /appId is required/);
  bad({crmBasedUserList: {uploadKeyType: 'CRM_ID', appId: 'x'}}, /appId applies only/);
  bad({crmBasedUserList: {uploadKeyType: 'CRM_ID', dataSourceType: 'NOPE'}}, /dataSourceType/);
  bad({crmBasedUserList: {uploadKeyType: 'CRM_ID'}, membershipLifeSpan: 541}, /0 to 540/);
  bad({crmBasedUserList: {uploadKeyType: 'CRM_ID'}, ruleBasedUserList: {}}, /exactly one/);
  const impact = googleUserListImpact({
    operations: [{create: {...base, crmBasedUserList: {uploadKeyType: 'CONTACT_INFO'}}}],
  });
  const l = impact.lists[0];
  assert.equal(l.customer_match.data_source_type, 'FIRST_PARTY');
  assert.match(l.purpose, /starts empty/);
  assert.match(l.loaded_by, /DATA_MANAGER_INGEST_AUDIENCE_MEMBERS/);
  assert.match(l.google_decides, /terms accepted/);
  assert.equal(
    googleUserListCanonical({membershipLifeSpan: '30', crmBasedUserList: {uploadKeyType: 'CRM_ID'}}).membershipLifeSpan,
    30,
  );
});

test('Customer Match membershipLifeSpan: 0-540 only (v23 UserList; infinite membership ended 2025-04-07), so 541, 9999 and 10000 fail', () => {
  const base = {name: 'Customers', membershipStatus: 'OPEN', crmBasedUserList: {uploadKeyType: 'CRM_ID'}};
  for (const n of [0, 540])
    assert.doesNotThrow(() => assertGoogleUserListRecord('userLists', {...base, membershipLifeSpan: n}, true));
  for (const n of [541, 9999, 10000])
    assert.throws(() => assertGoogleUserListRecord('userLists', {...base, membershipLifeSpan: n}, true), /0 to 540/);
});

test('Google itinerary read-back: proto3 defaults (false, 0) left out of a JSON read do not make a false mismatch', () => {
  const canon = v => googleValueRuleCanonical('conversion_value_rule', v);
  const expected = {
    itineraryCondition: {
      travelStartDay: {monday: true, tuesday: false},
      advanceBookingWindow: {minDays: 0, maxDays: 30},
      travelLength: {minNights: 0},
    },
  };
  const read = {
    itineraryCondition: {travelStartDay: {monday: true}, advanceBookingWindow: {maxDays: 30}},
  };
  assert.deepEqual(differing(canon(expected), canon(read)), []);
  const wrong = structuredClone(read);
  wrong.itineraryCondition.travelStartDay.monday = false;
  assert.notDeepEqual(differing(canon(expected), canon(wrong)), []);
});

test('Google value rules: itinerary conditions and SET actions are sent (Google’s allowlist decides), with the itinerary fields checked', () => {
  const rec = r =>
    assertGoogleValueRuleRecord('conversionValueRules', {action: {operation: 'ADD', value: 1}, ...r}, true, '123');
  assert.doesNotThrow(() =>
    rec({
      itineraryCondition: {
        advanceBookingWindow: {minDays: 1, maxDays: 30},
        travelLength: {minNights: 2},
        travelStartDay: {friday: true, saturday: true},
      },
    }),
  );
  assert.throws(() => rec({itineraryCondition: {}}), /at least one of advanceBookingWindow/);
  assert.throws(
    () => rec({itineraryCondition: {travelStartDay: {funday: true}}}),
    /outside the conversion value rule contract/,
  );
  assert.throws(() => rec({itineraryCondition: {advanceBookingWindow: {minDays: 9, maxDays: 1}}}), /must not exceed/);
  assert.throws(
    () =>
      rec({
        itineraryCondition: {travelLength: {minNights: 1}},
        deviceCondition: {deviceTypes: ['MOBILE']},
        geoLocationCondition: {geoTargetConstants: ['geoTargetConstants/1'], geoMatchType: 'ANY'},
      }),
    /at most two/,
  );
  const impact = googleValueRuleImpact('conversionValueRules', {
    operations: [{create: {action: {operation: 'ADD', value: 1}, itineraryCondition: {travelLength: {minNights: 1}}}}],
  });
  assert.match(impact.itinerary_allowlist_note, /allowlisted accounts only/);
  assert.deepEqual(impact.items[0].conditions, ['itineraryCondition']);
  assert.doesNotThrow(() =>
    assertGoogleValueRuleRecord('conversionValueRules', {action: {operation: 'SET', value: 1}}, true, '123'),
  );
});

test('X catalog import: X has no create-only import, so the refusal states X’s upsert and not an AMCP gap', () => {
  const e = caught(() => xCatalogIngestion({catalog_id: 'bad', products: []}));
  const v = entry(e, 'allow_upsert');
  assert.match(v.message, /no create-only/);
  assert.doesNotMatch(v.message, /not qualified/);
});

test('Reddit: a Drive page is a web page, not a media file; an ad names the post route', () => {
  const drive = caught(() => redditPublicUrl('https://drive.google.com/file/d/abc/view', true));
  assert.match(drive.message, /web pages, not media files/);
  assert.doesNotMatch(drive.message, /not qualified/);
  const ad = caught(() =>
    assertRedditWrite({
      gateway: 'reddit_native_action',
      accountId: 'a1',
      method: 'POST',
      path: '/api/v3/ad_accounts/a1/ads',
      query: {},
      headers: {},
      body: {data: {name: 'x', configured_status: 'PAUSED'}},
    }),
  );
  const v = entry(ad, 'data.ad_group_id');
  assert.doesNotMatch(v.message, /unqualified/);
  // The concrete calls: CREATE_POST (POST /api/v3/profiles/{profile_id}/posts) or CREATE_STRUCTURED_POST_JOB, of reddit_post_ops.
  route(v, /reddit_post_ops/);
  route(v, /CREATE_POST/);
  route(v, /CREATE_STRUCTURED_POST_JOB/);
  route(v, /\/api\/v3\/profiles\/\{profile_id\}\/posts/);
});

test('Criteo campaign write: budget overrides are their own family', () => {
  assert.match(criteoCampaignImpact.workflow, /criteo_budget_overrides/);
  assert.doesNotMatch(criteoCampaignImpact.workflow, /Budget overrides, automatic/);
});
