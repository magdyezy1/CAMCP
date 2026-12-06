import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertDV360AdAsset} from '../dist/src/dv360-ad-assets.js';
import {assertGoogleUserListOperation} from '../dist/src/google-user-lists.js';
import {assertGoogleValueRuleOperation, assertGoogleValueRuleRecord} from '../dist/src/google-value-rules.js';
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

test('Google Customer Match list creation: an AMCP gap (Google accepts it), a plain refusal that names the route for an existing list', () => {
  const e = caught(() => assertGoogleUserListOperation('userLists', {create: {crmBasedUserList: {}}}));
  const v = entries(e)[0];
  assert.match(v.message, /not offered here/);
  assert.match(v.message, /DATA_MANAGER_INGEST_AUDIENCE_MEMBERS/);
  assert.doesNotMatch(v.message, /not qualified/);
  // Not impossible: the platform can do it, AMCP does not (yet). QUEUED: Customer Match list creation.
  assert.notEqual(v.kind, 'impossible');
  assert.notEqual(e.details.kind, 'impossible');
});

test('Google value rules: itinerary is AMCP’s own gap, stated as such, and a SET action is accepted (Google’s allowlist decides)', () => {
  const itinerary = caught(() =>
    assertGoogleValueRuleOperation('conversionValueRules', {create: {itineraryCondition: {}}}),
  );
  assert.match(itinerary.message, /AMCP does not send travel itinerary conditions yet/);
  assert.doesNotMatch(itinerary.message, /not qualified/);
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
