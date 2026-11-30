import test from 'node:test';
import assert from 'node:assert/strict';
import {assertWriteShape} from '../dist/src/write-shape.js';
import {metaPollEndAllVersions, validateMetaV26} from '../dist/src/meta-contracts.js';
import * as assets from '../dist/src/meta-creative-assets.js';

// r25-provider-deadlines: removals Meta applied on every version on 2026-10-27 (v26.0 changelog,
// https://developers.facebook.com/docs/graph-api/changelog/version26.0): the Messenger Stories placement and three
// Delivery Estimate fields. (Poll ads are pinned by tests/meta-v26-rules.test.mjs.)
const plan = (action, path, body, extra = {}) => ({
  gateway: 'meta_native_action',
  accountId: '123',
  action,
  method: 'POST',
  path,
  query: {},
  headers: {},
  body,
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  evidence: 'synthetic',
  warnings: [],
  ...extra,
});
const adSet = (targeting, version = 'v26.0') =>
  plan('meta_ad_account_id_adsets_create', '/' + version + '/act_123/adsets', {
    name: 'Set',
    campaign_id: '111',
    status: 'PAUSED',
    daily_budget: '1000',
    billing_event: 'IMPRESSIONS',
    optimization_goal: 'LINK_CLICKS',
    targeting,
  });
const refused = (p, code) =>
  assert.throws(
    () => assertWriteShape(p),
    e => e.code === code,
    p.path,
  );

test('the Messenger Stories placement is refused in ad sets and asset rules, naming Meta and 2026-10-27', () => {
  const story = {geo_locations: {countries: ['US']}, messenger_positions: ['messenger_home', 'story']};
  refused(adSet(story), 'META_PLACEMENT_UNAVAILABLE');
  refused(plan('meta_ad_set_id_update', '/v26.0/222', {targeting: story}), 'META_PLACEMENT_UNAVAILABLE');
  assert.throws(
    () => validateMetaV26(adSet(story, 'v25.0'), metaPollEndAllVersions),
    e =>
      e.code === 'META_PLACEMENT_UNAVAILABLE' &&
      /Meta removed/.test(e.message) &&
      /2026-10-27/.test(e.message) &&
      e.details.field === 'targeting.messenger_positions' &&
      /version26\.0/.test(e.details.source),
  );
  // Negative: the other Messenger positions, and the same positions before the removal at v25.0, still pass.
  assertWriteShape(adSet({geo_locations: {countries: ['US']}, messenger_positions: ['messenger_home']}));
  validateMetaV26(adSet(story, 'v25.0'), metaPollEndAllVersions - 1);
  // AMCP no longer lists it as an offered placement, and a rule naming it is refused with the same reason.
  assert.ok(!assets.metaPlacements.messenger.includes('story'));
  const feed = positions => ({
    images: [{hash: 'a1b2c3d4e5f6a7b8', adlabels: [{name: 'sq'}]}],
    bodies: [{text: 'Sale now'}],
    titles: [{text: 'Big sale'}],
    link_urls: [{website_url: 'https://example.test/sale'}],
    call_to_action_types: ['SHOP_NOW'],
    ad_formats: ['SINGLE_IMAGE'],
    optimization_type: 'PLACEMENT',
    asset_customization_rules: [
      {
        customization_spec: {publisher_platforms: ['messenger'], messenger_positions: positions},
        image_label: {name: 'sq'},
        priority: 1,
      },
      {
        customization_spec: {publisher_platforms: ['facebook'], facebook_positions: ['feed']},
        image_label: {name: 'sq'},
      },
    ],
  });
  assets.validateMetaAssetFeedSpec(feed(['messenger_home']));
  assert.throws(
    () => assets.validateMetaAssetFeedSpec(feed(['messenger_home', 'story'])),
    e => e.code === 'META_PLACEMENT_UNAVAILABLE' && /2026-10-27/.test(e.message),
  );
});

test('the three removed Delivery Estimate fields are refused in fields; other fields and earlier dates are not', () => {
  const read = fields =>
    plan('meta_ad_account_id_delivery_estimate_get', '/v26.0/act_123/delivery_estimate', undefined, {
      method: 'GET',
      readOnly: true,
      query: {fields, optimization_goal: 'REACH'},
    });
  for (const name of ['daily_outcomes_curve', 'budget_guardrail', 'estimate_dau'])
    assert.throws(
      () => validateMetaV26(read('estimate_ready,' + name), metaPollEndAllVersions),
      e => e.code === 'META_FIELD_UNAVAILABLE' && e.details.removed[0] === name && /2026-10-27/.test(e.message),
      name,
    );
  validateMetaV26(read('estimate_ready,estimate_mau_lower_bound'), metaPollEndAllVersions);
  validateMetaV26(read('estimate_dau'), metaPollEndAllVersions - 1);
});
