import test from 'node:test';
import assert from 'node:assert/strict';
import {assertTiktokSmartPlusCampaign, tiktokSmartPlusCampaignImpact} from '../dist/src/tiktok-smart-plus-campaigns.js';
import {assertTiktokSmartPlusAdgroup, tiktokSmartPlusAdgroupImpact} from '../dist/src/tiktok-smart-plus-adgroups.js';
import {
  assertTiktokSmartPlusAd,
  tiktokSmartPlusAdImpact,
  tiktokSmartPlusAdPrerequisites,
  tiktokSmartPlusAdVerification,
} from '../dist/src/tiktok-smart-plus-ads.js';
import {resolveTiktokAttached} from '../dist/src/tiktok-attached.js';
import {tiktokTargetingProjection} from '../dist/src/tiktok-targeting.js';
import {tiktokPixelGroupKind} from '../dist/src/tiktok-smart-plus-pixels.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {editsFixture, config} from './fixtures/tiktok-smart-plus-edits.mjs';

// r25-smartplus-catalog-3b: Catalog Search campaigns, app online-to-offline and app travel catalogs (and the iOS 14 dedicated online-to-offline one), the travel DESTINATION
// rule, shopping ads retargeting, a single video beside the catalog carousel and the catalog creatives of every catalog type. Docs (v1.3, read 2026-12-05):
// create-an-upgraded-smart-e-commerce-search-ads-campaign-for-web, create-upgraded-smart-non-dc-app-o2o-catalog-ads, create-upgraded-smart-dc-app-o2o-catalog-ads,
// create-upgraded-smart-app-travel-catalog-ads, create-upgraded-smart-e-commerce-catalog-ads, create-upgraded-smart-mini-series-catalog-ads;
// create-an-upgraded-smart-ad-group (read 2026-12-04) for shopping_ads_retargeting_*. Every ID is synthetic.
const tt = '7000000000000000003';
const plan = {gateway: 'tiktok_native_action', accountId: tt};
const fieldsOf = e =>
  Array.isArray(e.details?.violations) ? e.details.violations.map(v => v.field) : [e.details?.field];

// ---------- campaigns ----------
const campaign = extra => ({
  advertiser_id: tt,
  request_id: '1234567890123461',
  operation_status: 'DISABLE',
  campaign_name: 'Synthetic catalog campaign',
  budget_optimize_on: false,
  budget_mode: 'BUDGET_MODE_INFINITE',
  objective_type: 'WEB_CONVERSIONS',
  sales_destination: 'WEBSITE',
  catalog_enabled: true,
  catalog_type: 'ECOMMERCE',
  ...extra,
});
const appCampaign = extra =>
  campaign({
    objective_type: 'APP_PROMOTION',
    sales_destination: undefined,
    app_promotion_type: 'APP_INSTALL',
    catalog_type: 'ONLINE_TO_OFFLINE',
    ...extra,
  });
const campaignNo = (body, field) =>
  assert.throws(
    () => assertTiktokSmartPlusCampaign(plan, body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN') && fieldsOf(e).includes(field),
  );
const campaignOk = body => assert.doesNotThrow(() => assertTiktokSmartPlusCampaign(plan, body));
test('Catalog Search campaign: sales to a website with an e-commerce catalog only; no other catalog campaign is Search', () => {
  campaignOk(campaign({is_search_campaign: true}));
  campaignNo(campaign({is_search_campaign: true, catalog_type: 'TRAVEL_ENTERTAINMENT'}), 'is_search_campaign');
  campaignNo(campaign({is_search_campaign: true, catalog_type: 'GENERIC'}), 'is_search_campaign');
  campaignNo(campaign({is_search_campaign: true, sales_destination: 'APP'}), 'is_search_campaign');
  campaignNo(appCampaign({is_search_campaign: true}), 'is_search_campaign');
  campaignNo(
    campaign({
      objective_type: 'LEAD_GENERATION',
      sales_destination: undefined,
      catalog_type: 'GENERIC',
      is_search_campaign: true,
    }),
    'is_search_campaign',
  );
  // a Search campaign keeps its budget structure (campaign budget optimization off)
  campaignNo(
    campaign({is_search_campaign: true, budget_optimize_on: undefined, budget_mode: undefined}),
    'budget_optimize_on',
  );
  assert.match(
    tiktokSmartPlusCampaignImpact({...plan, body: campaign({is_search_campaign: true})}, []).effect,
    /website conversion catalog Search campaign/,
  );
  assert.match(
    tiktokSmartPlusCampaignImpact({...plan, body: campaign({is_search_campaign: true})}, []).catalog_campaign,
    /search_keywords/,
  );
});
test('app promotion catalog campaigns: online-to-offline and travel, app install or retargeting; the iOS 14 dedicated one for online-to-offline only', () => {
  for (const catalog_type of ['ONLINE_TO_OFFLINE', 'TRAVEL_ENTERTAINMENT'])
    for (const app_promotion_type of ['APP_INSTALL', 'APP_RETARGETING'])
      campaignOk(appCampaign({catalog_type, app_promotion_type}));
  // the app catalog types only, and no Growth Max catalog
  campaignNo(appCampaign({catalog_type: 'ECOMMERCE'}), 'catalog_type');
  campaignNo(appCampaign({catalog_type: 'GENERIC'}), 'catalog_type');
  campaignNo(appCampaign({catalog_type: undefined}), 'catalog_type');
  campaignNo(appCampaign({app_promotion_type: 'MINIS'}), 'app_promotion_type');
  // sales campaigns do not take the app types
  campaignNo(campaign({catalog_type: 'ONLINE_TO_OFFLINE'}), 'catalog_type');
  // iOS 14 dedicated: online-to-offline, with its app
  campaignOk(appCampaign({campaign_type: 'IOS14_CAMPAIGN', app_id: '778'}));
  campaignNo(
    appCampaign({campaign_type: 'IOS14_CAMPAIGN', app_id: '778', catalog_type: 'TRAVEL_ENTERTAINMENT'}),
    'campaign_type',
  );
  campaignNo(appCampaign({campaign_type: 'IOS14_CAMPAIGN', app_id: undefined}), 'app_id');
  const review = tiktokSmartPlusCampaignImpact({...plan, body: appCampaign({})}, []);
  assert.match(review.effect, /app promotion catalog campaign/);
  assert.match(review.catalog_campaign, /allowlist-only at TikTok/);
  assert.match(review.catalog_campaign, /never refuses on the allowlist/);
});

// ---------- ad groups ----------
const groupPlan = body => ({
  gateway: 'tiktok_native_action',
  accountId: tt,
  method: 'POST',
  path: '/v1.3/smart_plus/adgroup/create/',
  body,
});
const webGroup = extra => ({
  advertiser_id: tt,
  request_id: '1234567890123462',
  campaign_id: '55',
  operation_status: 'DISABLE',
  adgroup_name: 'Synthetic catalog group',
  promotion_type: 'WEBSITE',
  optimization_goal: 'CLICK',
  bid_type: 'BID_TYPE_NO_BID',
  billing_event: 'CPC',
  catalog_id: '7100',
  catalog_authorized_bc_id: '7200',
  targeting_spec: {location_ids: ['6252001']},
  schedule_type: 'SCHEDULE_FROM_NOW',
  schedule_start_time: '2026-12-10 00:00:00',
  ...extra,
});
const o2oGroup = extra =>
  webGroup({
    promotion_type: 'APP_ANDROID',
    app_id: '777',
    optimization_goal: 'IN_APP_EVENT',
    optimization_event: 'SHOPPING',
    billing_event: 'OCPM',
    product_source: 'CATALOG',
    targeting_spec: {location_ids: ['6252001']},
    ...extra,
  });
const groupNo = (body, field) =>
  assert.throws(
    () => assertTiktokSmartPlusAdgroup(groupPlan(body), body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') && fieldsOf(e).includes(field),
  );
const groupOk = body => assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(groupPlan(body), body));
test('app promotion catalog ad group: product_source CATALOG, no app_targeting_type needed; a Sales to an app group without it still needs one', () => {
  groupOk(o2oGroup({}));
  groupOk(o2oGroup({optimization_goal: 'INSTALL', optimization_event: undefined}));
  groupOk(o2oGroup({optimization_goal: 'CLICK', optimization_event: undefined, billing_event: 'CPC'}));
  // without product_source it is a Sales to an app group: the app targeting type is its own rule, as before
  groupNo(o2oGroup({product_source: undefined}), 'targeting_spec/app_targeting_type');
  groupOk(
    o2oGroup({product_source: undefined, targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'PROSPECT'}}),
  );
  // audience suggestions are an automatic-mode setting of the app promotion page; the Sales to an app refusal waits for the review
  groupOk(o2oGroup({suggestion_audience_enabled: true}));
  groupNo(
    o2oGroup({
      product_source: undefined,
      suggestion_audience_enabled: true,
      targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'PROSPECT'},
    }),
    'suggestion_audience_enabled',
  );
});

const campaignRow = extra => ({
  campaign_id: '55',
  objective_type: 'WEB_CONVERSIONS',
  sales_destination: 'WEBSITE',
  catalog_enabled: true,
  catalog_type: 'ECOMMERCE',
  budget_optimize_on: true,
  budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
  budget: 100,
  ...extra,
});
const appRow = extra =>
  campaignRow({
    objective_type: 'APP_PROMOTION',
    sales_destination: undefined,
    app_promotion_type: 'APP_INSTALL',
    catalog_type: 'ONLINE_TO_OFFLINE',
    ...extra,
  });
const catalogState = extra => ({catalog: {present: true, name: 'Synthetic catalog', catalog_type: 'ECOM', ...extra}});
const appsState = {data: {apps: [{app_id: '777', platform: 'ANDROID'}]}};
const reviewGroup = (body, row = campaignRow(), ...rest) =>
  tiktokSmartPlusAdgroupImpact(groupPlan(body), [{data: {list: [row]}}, ...rest]);
const reviewNo = (body, row, rest, code, field) =>
  assert.throws(
    () => reviewGroup(body, row, ...rest),
    e => assertRefused(e, code) && (field === undefined || e.details.field === field),
  );
const GROUP = 'INVALID_TIKTOK_SMART_PLUS_ADGROUP';
test('app promotion catalog ad group review: the campaign row decides; product_source is required; online-to-offline and travel catalogs by their types', () => {
  const o2o = catalogState({catalog_type: 'ONLINE_TO_OFFLINE'});
  const r = reviewGroup(o2oGroup({}), appRow(), appsState, o2o);
  assert.match(r.effect, /app promotion \(IN_APP_EVENT\) catalog ad group/);
  assert.equal(r.adgroup.catalog.destination, 'APP_PROMOTION');
  assert.match(r.adgroup.catalog.catalog_allowlist, /allowlist-only at TikTok/);
  // travel: the catalog is a hotel, flight, destination or entertainment one
  assert.ok(
    reviewGroup(
      o2oGroup({}),
      appRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}),
      appsState,
      catalogState({catalog_type: 'FLIGHT'}),
    ).adgroup.catalog,
  );
  reviewNo(o2oGroup({}), appRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}), [appsState, o2o], GROUP, 'catalog_id');
  reviewNo(o2oGroup({}), appRow(), [appsState, catalogState({catalog_type: 'ECOM'})], GROUP, 'catalog_id');
  // the ad group names product_source CATALOG, and no app_targeting_type
  reviewNo(o2oGroup({product_source: undefined}), appRow(), [appsState, o2o], GROUP, 'product_source');
  reviewNo(
    o2oGroup({product_source: undefined, targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'PROSPECT'}}),
    appRow(),
    [appsState, o2o],
    GROUP,
    'product_source',
  );
  reviewNo(
    o2oGroup({targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'PROSPECT'}}),
    appRow(),
    [appsState, o2o],
    GROUP,
    'targeting_spec/app_targeting_type',
  );
  // a web ad group, a sales campaign and a Search campaign are not an app promotion catalog campaign
  reviewNo(o2oGroup({}), campaignRow(), [appsState, o2o], GROUP, 'campaign_id');
  reviewNo(o2oGroup({}), appRow({is_search_campaign: true}), [appsState, o2o], GROUP, 'campaign_id');
  reviewNo(webGroup({}), appRow(), [o2o], GROUP, 'campaign_id');
  // an app ad group without a catalog in an app promotion catalog campaign is told to name one (not that its campaign is wrong)
  reviewNo(
    o2oGroup({catalog_id: undefined, catalog_authorized_bc_id: undefined}),
    appRow(),
    [appsState],
    GROUP,
    'catalog_id',
  );
  // an app campaign without a catalog is refused as before, and the app must be the advertiser's
  reviewNo(o2oGroup({}), appRow({catalog_enabled: false, catalog_type: undefined}), [appsState, o2o], GROUP);
  reviewNo(o2oGroup({app_id: '999'}), appRow(), [appsState, o2o], 'STATE_TARGET_MISMATCH');
});
test('app promotion catalog ad group review: retargeting takes IN_APP_EVENT or VALUE only; the iOS 14 dedicated campaign is iOS and its app', () => {
  const o2o = catalogState({catalog_type: 'ONLINE_TO_OFFLINE'});
  const retargeting = appRow({app_promotion_type: 'APP_RETARGETING'});
  assert.ok(reviewGroup(o2oGroup({}), retargeting, appsState, o2o));
  reviewNo(
    o2oGroup({optimization_goal: 'INSTALL', optimization_event: undefined}),
    retargeting,
    [appsState, o2o],
    GROUP,
    'optimization_goal',
  );
  reviewNo(
    o2oGroup({optimization_goal: 'CLICK', optimization_event: undefined, billing_event: 'CPC'}),
    retargeting,
    [appsState, o2o],
    GROUP,
    'optimization_goal',
  );
  const ios = appRow({campaign_type: 'IOS14_CAMPAIGN', app_id: '778'}),
    iosApps = {data: {apps: [{app_id: '778', platform: 'IOS'}]}};
  assert.ok(reviewGroup(o2oGroup({promotion_type: 'APP_IOS', app_id: '778'}), ios, iosApps, o2o));
  reviewNo(o2oGroup({}), ios, [iosApps, o2o], GROUP, 'promotion_type');
});
test('a Sales to an app group that sends product_source CATALOG is still judged as Sales to an app: its app targeting type is required, by the review', () => {
  const sales = campaignRow({sales_destination: 'APP'}),
    clicks = extra =>
      o2oGroup({optimization_goal: 'CLICK', optimization_event: undefined, billing_event: 'CPC', ...extra});
  reviewNo(clicks({}), sales, [appsState, catalogState()], GROUP, 'targeting_spec/app_targeting_type');
  assert.ok(
    reviewGroup(
      clicks({targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'PROSPECT'}}),
      sales,
      appsState,
      catalogState(),
    ),
  );
  reviewNo(
    clicks({
      targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'PROSPECT'},
      suggestion_audience_enabled: true,
    }),
    sales,
    [appsState, catalogState()],
    GROUP,
    'suggestion_audience_enabled',
  );
});

const searchRow = extra =>
  campaignRow({is_search_campaign: true, budget_optimize_on: false, budget_mode: 'BUDGET_MODE_INFINITE', ...extra});
const searchGroup = extra =>
  webGroup({
    targeting_optimization_mode: 'MANUAL',
    placement_type: 'PLACEMENT_TYPE_NORMAL',
    placements: ['PLACEMENT_TIKTOK'],
    search_keywords: [{keyword: 'running shoes', match_type: 'PHRASE_WORD'}],
    budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
    budget: 50,
    ...extra,
  });
test('Catalog Search ad group: search keywords, custom targeting, the TikTok placement; CLICK, CONVERT or landing page views; the targeting list of the page', () => {
  groupOk(searchGroup({}));
  const r = reviewGroup(searchGroup({}), searchRow(), catalogState());
  assert.match(r.effect, /website click Search catalog ad group/);
  assert.match(r.adgroup.catalog.search, /catalog Search ad group/);
  // landing page views are a catalog Search goal (the page lists three), and still no Search goal of a campaign without a catalog
  const lpv = searchGroup({optimization_goal: 'TRAFFIC_LANDING_PAGE_VIEW', billing_event: 'OCPM'});
  assert.ok(reviewGroup(lpv, searchRow(), catalogState()));
  reviewNo(
    searchGroup({
      optimization_goal: 'VALUE',
      deep_bid_type: 'DEFAULT',
      pixel_id: '5',
      optimization_event: 'ON_WEB_ORDER',
      billing_event: 'OCPM',
    }),
    searchRow(),
    [catalogState()],
    GROUP,
    'optimization_goal',
  );
  // the rest of the Search rules still hold for it
  reviewNo(searchGroup({search_keywords: undefined}), searchRow(), [catalogState()], GROUP, 'search_keywords');
  reviewNo(
    searchGroup({targeting_optimization_mode: undefined}),
    searchRow(),
    [catalogState()],
    GROUP,
    'targeting_optimization_mode',
  );
  // a Search campaign of another catalog type is no Catalog Search campaign
  reviewNo(
    searchGroup({}),
    searchRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}),
    [catalogState({catalog_type: 'HOTEL'})],
    GROUP,
    'campaign_id',
  );
  // the targeting list: location_ids and/or zipcode_ids, spending power, household income, a saved audience, HFSS and LHF compliance
  const spec = extra => ({location_ids: ['6252001'], ...extra});
  groupOk(
    searchGroup({
      targeting_spec: spec({
        spending_power: 'HIGH',
        household_income: ['TOP5', 'TOP10'],
        saved_audience_id: '55',
        is_hfss: true,
        is_lhf_compliance: true,
      }),
    }),
  );
  groupOk(searchGroup({targeting_spec: {zipcode_ids: ['90210', '10001']}}));
  groupNo(searchGroup({targeting_spec: {}}), 'targeting_spec/location_ids');
  groupNo(searchGroup({targeting_spec: spec({spending_power: 'LOW'})}), 'targeting_spec/spending_power');
  groupNo(searchGroup({targeting_spec: spec({household_income: ['TOP5', 'TOP5']})}), 'targeting_spec/household_income');
  groupNo(searchGroup({targeting_spec: spec({household_income: ['TOP50']})}), 'targeting_spec/household_income');
  groupNo(searchGroup({targeting_spec: spec({saved_audience_id: 'my audience'})}), 'targeting_spec/saved_audience_id');
  groupNo(searchGroup({targeting_spec: spec({zipcode_ids: ['9 1']})}), 'targeting_spec/zipcode_ids');
  groupNo(searchGroup({targeting_spec: spec({is_hfss: 'yes'})}), 'targeting_spec/is_hfss');
  // an ad group without a catalog takes none of these (as before)
  groupNo(
    searchGroup({
      catalog_id: undefined,
      catalog_authorized_bc_id: undefined,
      targeting_spec: spec({spending_power: 'HIGH'}),
    }),
    'targeting_spec/spending_power',
  );
});

test('shopping ads retargeting: LAB1 and LAB2 with their days, LAB3 with its actions, the relation with audiences; custom targeting of a catalog ad group only', () => {
  const manual = extra =>
    webGroup({targeting_optimization_mode: 'MANUAL', targeting_spec: {location_ids: ['6252001'], ...extra}});
  groupOk(manual({shopping_ads_retargeting_type: 'LAB1', shopping_ads_retargeting_actions_days: 7}));
  groupOk(manual({shopping_ads_retargeting_type: 'LAB2', shopping_ads_retargeting_actions_days: 180}));
  groupOk(manual({shopping_ads_retargeting_type: 'OFF'}));
  groupOk(
    manual({
      shopping_ads_retargeting_type: 'LAB3',
      included_custom_actions: [{code: 'VIEW_PRODUCT', days: 30}],
      excluded_custom_actions: [{code: 'PURCHASE', days: 14}],
    }),
  );
  groupOk(
    manual({
      shopping_ads_retargeting_type: 'LAB1',
      shopping_ads_retargeting_actions_days: 3,
      audience_ids: ['5'],
      shopping_ads_retargeting_custom_audience_relation: 'AND',
    }),
  );
  const t = 'targeting_spec/';
  groupNo(manual({shopping_ads_retargeting_type: 'LAB1'}), t + 'shopping_ads_retargeting_actions_days');
  groupNo(
    manual({shopping_ads_retargeting_type: 'LAB1', shopping_ads_retargeting_actions_days: 5}),
    t + 'shopping_ads_retargeting_actions_days',
  );
  groupNo(manual({shopping_ads_retargeting_type: 'LAB3'}), t + 'included_custom_actions');
  groupNo(
    manual({shopping_ads_retargeting_type: 'LAB3', included_custom_actions: [{code: 'BUY', days: 3}]}),
    t + 'included_custom_actions',
  );
  groupNo(
    manual({shopping_ads_retargeting_type: 'LAB3', excluded_custom_actions: [{code: 'PURCHASE', days: 181}]}),
    t + 'excluded_custom_actions',
  );
  // what no page sentence refuses is sent: days or actions beside another type, more than three actions, a repeated code, a missing type (TikTok decides)
  groupOk(manual({shopping_ads_retargeting_actions_days: 7}));
  groupOk(
    manual({
      shopping_ads_retargeting_type: 'LAB3',
      included_custom_actions: [{code: 'PURCHASE', days: 7}],
      shopping_ads_retargeting_actions_days: 7,
    }),
  );
  groupOk(
    manual({
      shopping_ads_retargeting_type: 'LAB1',
      shopping_ads_retargeting_actions_days: 7,
      included_custom_actions: [{code: 'PURCHASE', days: 7}],
    }),
  );
  groupOk(
    manual({
      shopping_ads_retargeting_type: 'LAB3',
      included_custom_actions: [
        {code: 'PURCHASE', days: 7},
        {code: 'PURCHASE', days: 8},
        {code: 'ADD_TO_CART', days: 7},
        {code: 'VIEW_PRODUCT', days: 7},
      ],
    }),
  );
  groupNo(manual({shopping_ads_retargeting_type: 'LAB9'}), t + 'shopping_ads_retargeting_type');
  groupNo(manual({shopping_ads_retargeting_actions_days: 8}), t + 'shopping_ads_retargeting_actions_days');
  groupNo(
    manual({
      shopping_ads_retargeting_type: 'LAB1',
      shopping_ads_retargeting_actions_days: 7,
      shopping_ads_retargeting_custom_audience_relation: 'OR',
    }),
    t + 'shopping_ads_retargeting_custom_audience_relation',
  );
  // automatic targeting would ignore it; an ad group without a catalog takes none
  groupNo(
    webGroup({targeting_spec: {location_ids: ['6252001'], shopping_ads_retargeting_type: 'OFF'}}),
    t + 'shopping_ads_retargeting_type',
  );
  groupNo(
    webGroup({
      catalog_id: undefined,
      catalog_authorized_bc_id: undefined,
      targeting_optimization_mode: 'MANUAL',
      targeting_spec: {location_ids: ['6252001'], shopping_ads_retargeting_type: 'OFF'},
    }),
    t + 'shopping_ads_retargeting_type',
  );
  // the campaign half, in the review: an e-commerce catalog of a sales campaign
  const ok = manual({shopping_ads_retargeting_type: 'LAB1', shopping_ads_retargeting_actions_days: 7});
  assert.ok(reviewGroup(ok, campaignRow(), catalogState()));
  reviewNo(
    ok,
    campaignRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}),
    [catalogState({catalog_type: 'HOTEL'})],
    GROUP,
    t + 'shopping_ads_retargeting_type',
  );
  const purchase = manual({
    shopping_ads_retargeting_type: 'LAB3',
    included_custom_actions: [{code: 'PURCHASE', days: 7}],
  });
  assert.ok(reviewGroup(purchase, campaignRow(), catalogState()));
  reviewNo(
    purchase,
    campaignRow({customer_lifecycle_strategy: 'ACQUIRE_NEW_CUSTOMERS'}),
    [catalogState()],
    GROUP,
    t + 'included_custom_actions',
  );
  // the read-back compares the actions as sets
  assert.deepEqual(
    tiktokTargetingProjection(
      {
        included_custom_actions: [
          {code: 'PURCHASE', days: 7, extra: 1},
          {code: 'ADD_TO_CART', days: 3},
        ],
        household_income: ['TOP5', 'TOP10'],
        zipcode_ids: ['900002', '900001'],
      },
      ['included_custom_actions', 'household_income', 'zipcode_ids'],
    ),
    {
      included_custom_actions: [
        {code: 'ADD_TO_CART', days: 3},
        {code: 'PURCHASE', days: 7},
      ],
      household_income: ['TOP10', 'TOP5'],
      zipcode_ids: ['900001', '900002'],
    },
  );
});

// ---------- ads ----------
const carousel = {creative_info: {ad_format: 'CATALOG_CAROUSEL', music_info: {music_id: 'music-1'}}};
const singleVideo = extra => ({
  creative_info: {
    ad_format: 'SINGLE_VIDEO',
    video_info: {video_id: 'v-1'},
    image_info: [{web_uri: 'ad-site/cover-1.jpg'}],
    ...extra,
  },
});
const catalogAd = (ac = {}, extra = {}) => ({
  advertiser_id: tt,
  adgroup_id: '88',
  ad_name: 'Synthetic catalog ad',
  operation_status: 'DISABLE',
  creative_list: [carousel],
  landing_page_url_list: [{landing_page_url: 'https://shop.example.test/sale'}],
  ad_configuration: {
    call_to_action_id: '700',
    creative_auto_add_toggle: false,
    creative_auto_enhancement_strategy_list: [],
    identity_type: 'BC_AUTH_TT',
    identity_id: 'idn-1',
    identity_authorized_bc_id: '7000',
    catalog_creative_toggle: true,
    product_specific_type: 'ALL',
    ...ac,
  },
  ...extra,
});
const adCall = body => ({
  gateway: 'tiktok_native_action',
  accountId: tt,
  method: 'POST',
  path: '/v1.3/smart_plus/ad/create/',
  body,
});
const adNo = (body, field) =>
  assert.throws(
    () => assertTiktokSmartPlusAd(adCall(body), body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_AD') && fieldsOf(e).includes(field),
  );
const adOk = body => assert.doesNotThrow(() => assertTiktokSmartPlusAd(adCall(body), body));
test('catalog creatives: single videos beside the catalog carousel, with ad texts; still exactly one carousel', () => {
  const texts = [{ad_text: 'Shop the sale'}];
  adOk(catalogAd({}, {creative_list: [carousel, singleVideo()], ad_text_list: texts}));
  adOk(
    catalogAd(
      {},
      {creative_list: [singleVideo(), carousel, singleVideo({video_info: {video_id: 'v-2'}})], ad_text_list: texts},
    ),
  );
  adNo(catalogAd({}, {creative_list: [carousel, singleVideo()]}), 'ad_text_list');
  adNo(catalogAd({}, {creative_list: [carousel, singleVideo()], ad_text_list: []}), 'ad_text_list');
  adNo(catalogAd({}, {creative_list: [singleVideo()], ad_text_list: texts}), 'creative_list');
  adNo(catalogAd({}, {creative_list: [carousel, carousel], ad_text_list: texts}), 'creative_list');
  adNo(
    catalogAd(
      {},
      {
        creative_list: [carousel, singleVideo({image_info: [{web_uri: 'a.jpg'}, {web_uri: 'b.jpg'}]})],
        ad_text_list: texts,
      },
    ),
    'creative_list',
  );
  adNo(catalogAd({}, {creative_list: [carousel, singleVideo({video_info: {}})], ad_text_list: texts}), 'creative_list');
  // the guides' own examples: the Spark identity inside the creative, and a video post (which needs no ad texts)
  const who = {identity_type: 'BC_AUTH_TT', identity_id: 'idn-2', identity_authorized_bc_id: '7000'};
  adOk(catalogAd({}, {creative_list: [carousel, singleVideo(who)], ad_text_list: texts}));
  adOk(
    catalogAd(
      {},
      {creative_list: [carousel, singleVideo({identity_type: 'TT_USER', identity_id: 'tt-2'})], ad_text_list: texts},
    ),
  );
  const post = extra => ({creative_info: {ad_format: 'SINGLE_VIDEO', tiktok_item_id: '9001', ...who, ...extra}});
  adOk(catalogAd({}, {creative_list: [carousel, post()]}));
  adOk(
    catalogAd(
      {},
      {creative_list: [carousel, post({identity_type: 'AUTH_CODE', identity_authorized_bc_id: undefined})]},
    ),
  );
  adNo(
    catalogAd(
      {},
      {
        creative_list: [
          carousel,
          post({identity_type: undefined, identity_id: undefined, identity_authorized_bc_id: undefined}),
        ],
      },
    ),
    'creative_list',
  );
  adNo(catalogAd({}, {creative_list: [carousel, post({video_info: {video_id: 'v-1'}})]}), 'creative_list');
  adNo(
    catalogAd({}, {creative_list: [carousel, singleVideo({identity_id: 'x'})], ad_text_list: texts}),
    'creative_list',
  );
  adNo(
    catalogAd(
      {},
      {
        creative_list: [carousel, singleVideo({identity_type: 'CUSTOMIZED_USER', identity_id: 'x'})],
        ad_text_list: texts,
      },
    ),
    'creative_list',
  );
  // "a total of 1 to 50" single videos: the carousel is not counted
  const fifty = Array.from({length: 50}, (_, i) => singleVideo({video_info: {video_id: 'v-' + i}}));
  adOk(catalogAd({}, {creative_list: [carousel, ...fifty], ad_text_list: texts}));
  adNo(catalogAd({}, {creative_list: [carousel, ...fifty, singleVideo()], ad_text_list: texts}), 'creative_list');
  // a carousel alone needs no texts (as before)
  adOk(catalogAd({}));
});

const cta = {
  data: {
    creative_portfolio_id: '700',
    creative_portfolio_type: 'CTA',
    portfolio_content: [{asset_content: 'Shop now', asset_ids: ['1']}],
  },
};
const identity = extra => ({
  data: {
    identity_info: {
      identity_id: 'idn-1',
      identity_type: 'BC_AUTH_TT',
      identity_authorized_bc_id: '7000',
      available_status: 'AVAILABLE',
      ...extra,
    },
  },
});
const adgroupRow = extra => ({
  adgroup_id: '88',
  campaign_id: '55',
  promotion_type: 'WEBSITE',
  optimization_goal: 'CLICK',
  catalog_id: '7100',
  catalog_authorized_bc_id: '7200',
  placement_type: 'PLACEMENT_TYPE_AUTOMATIC',
  operation_status: 'DISABLE',
  ...extra,
});
const stateOf = ({group = adgroupRow(), row = campaignRow(), catalog = catalogState(), who = identity()} = {}) => [
  {data: {list: [group]}},
  {data: {list: [row]}},
  ...(catalog ? [catalog] : []),
  ...(who ? [who] : []),
  cta,
  {data: {adgroup_ads: {adgroup_id: '88', at_limit: false}}},
];
const prerequisitesNo = (body, state, code, field) =>
  assert.throws(
    () => tiktokSmartPlusAdPrerequisites(adCall(body), state),
    e => assertRefused(e, code) && (field === undefined || e.details.field === field),
  );
const prerequisitesOk = (body, state) => assert.doesNotThrow(() => tiktokSmartPlusAdPrerequisites(adCall(body), state));
const AD = 'INVALID_TIKTOK_SMART_PLUS_AD';
const appAdgroup = extra => adgroupRow({promotion_type: 'APP_ANDROID', optimization_goal: 'INSTALL', ...extra});
const appAd = (ac, extra) => catalogAd(ac, {landing_page_url_list: undefined, ...extra});
test('catalog ads: a Catalog Search ad, and the ads of app online-to-offline and app travel ad groups', () => {
  // a Search campaign's ad of an e-commerce catalog; another catalog type is still no Search campaign
  prerequisitesOk(catalogAd({}), stateOf({row: campaignRow({is_search_campaign: true})}));
  prerequisitesNo(
    catalogAd({}),
    stateOf({
      row: campaignRow({is_search_campaign: true, catalog_type: 'TRAVEL_ENTERTAINMENT'}),
      catalog: catalogState({catalog_type: 'HOTEL'}),
    }),
    AD,
    'adgroup_id',
  );
  // an app promotion catalog campaign
  const o2o = catalogState({catalog_type: 'ONLINE_TO_OFFLINE'});
  prerequisitesOk(appAd({}), stateOf({group: appAdgroup(), row: appRow(), catalog: o2o}));
  prerequisitesOk(
    appAd({}),
    stateOf({
      group: appAdgroup(),
      row: appRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}),
      catalog: catalogState({catalog_type: 'HOTEL'}),
    }),
  );
  prerequisitesNo(
    appAd({}),
    stateOf({group: appAdgroup(), row: appRow({is_search_campaign: true}), catalog: o2o}),
    AD,
    'adgroup_id',
  );
  prerequisitesNo(
    appAd({}),
    stateOf({group: appAdgroup(), row: appRow({catalog_type: 'ECOMMERCE'}), catalog: o2o}),
    AD,
    'adgroup_id',
  );
  // deeplink URL parameters are Sales to an app only
  const deeplink = {deeplink_list: [{deeplink: 'myapp://item', deeplink_type: 'DEFERRED_DEEPLINK'}]};
  const utm = {deeplink_utm_params: [{key: 'id', value: '1'}]};
  prerequisitesOk(appAd(utm, deeplink), stateOf({group: appAdgroup(), row: campaignRow({sales_destination: 'APP'})}));
  prerequisitesNo(
    appAd(utm, deeplink),
    stateOf({group: appAdgroup(), row: appRow(), catalog: o2o}),
    AD,
    'ad_configuration.deeplink_utm_params',
  );
});
test('app travel ads: a destination catalog takes ALL or a product set, never customized products; the web travel guides keep their sku_ids', () => {
  const travel = appRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}),
    destination = catalogState({catalog_type: 'DESTINATION'}),
    hotel = catalogState({catalog_type: 'HOTEL'});
  const state = catalog => stateOf({group: appAdgroup(), row: travel, catalog});
  prerequisitesOk(appAd({product_specific_type: 'ALL'}), state(destination));
  prerequisitesOk(appAd({product_specific_type: 'PRODUCT_SET', product_set_id: '81'}), [
    ...state(destination),
    {set: {present: true}},
  ]);
  prerequisitesNo(
    appAd({product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['p1']}),
    state(destination),
    AD,
    'ad_configuration.product_specific_type',
  );
  // hotel and flight catalogs take customized products
  prerequisitesOk(appAd({product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['p1']}), state(hotel));
  // the web guide lists sku_ids for multi-country destination catalogs: no refusal for a sales campaign
  prerequisitesOk(
    catalogAd({product_specific_type: 'CUSTOMIZED_PRODUCTS', sku_ids: ['s1']}),
    stateOf({row: campaignRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}), catalog: destination}),
  );
});
test('catalog creatives of travel, online-to-offline and mini series catalogs are sent, with a note; e-commerce and generic have none', () => {
  const travelRow = campaignRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}),
    mini = campaignRow({catalog_type: 'MINI_SERIES'});
  prerequisitesOk(catalogAd({}), stateOf({row: travelRow, catalog: catalogState({catalog_type: 'HOTEL'})}));
  prerequisitesOk(
    catalogAd({product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['s1']}),
    stateOf({row: mini, catalog: catalogState({catalog_type: 'MINI_SERIES'})}),
  );
  prerequisitesOk(
    appAd({catalog_creative_info: {catalog_media_settings: ['IMAGE', 'TEMPLATE_VIDEO']}}),
    stateOf({group: appAdgroup(), row: appRow(), catalog: catalogState({catalog_type: 'ONLINE_TO_OFFLINE'})}),
  );
  const note = (row, catalog) =>
    tiktokSmartPlusAdImpact(adCall(catalogAd({})), stateOf({row, catalog})).catalog_creative_type_note;
  assert.match(note(mini, catalogState({catalog_type: 'MINI_SERIES'})), /MINI_SERIES catalog campaign/);
  assert.match(note(travelRow, catalogState({catalog_type: 'HOTEL'})), /TRAVEL_ENTERTAINMENT catalog campaign/);
  assert.equal(note(campaignRow(), catalogState()), undefined);
  assert.equal(note(campaignRow({catalog_type: 'GENERIC'}), catalogState({catalog_type: 'GENERIC'})), undefined);
  // mini series keeps its one-series rule
  prerequisitesNo(
    catalogAd({product_specific_type: 'ALL'}),
    stateOf({row: mini, catalog: catalogState({catalog_type: 'MINI_SERIES'})}),
    AD,
    'ad_configuration.product_specific_type',
  );
});
test('catalog ad review: single videos are shown beside the carousel, with their ad texts', () => {
  const body = catalogAd({}, {creative_list: [carousel, singleVideo()], ad_text_list: [{ad_text: 'Shop the sale'}]});
  const r = tiktokSmartPlusAdImpact(adCall(body), stateOf());
  assert.deepEqual(r.creatives, [
    {kind: 'catalog_carousel', ad_format: 'CATALOG_CAROUSEL', music_id: 'music-1'},
    {kind: 'video', ad_format: 'SINGLE_VIDEO', video_id: 'v-1', cover_image_id: 'ad-site/cover-1.jpg'},
  ]);
  assert.deepEqual(r.ad_texts, ['Shop the sale']);
});
test('catalog ad read-back: the carousel takes the identity of ad_configuration, a single video keeps its own Spark identity (review S1-1)', () => {
  const own = {identity_type: 'BC_AUTH_TT', identity_id: 'idn-2', identity_authorized_bc_id: '7002'};
  const body = catalogAd({}, {creative_list: [carousel, singleVideo(own)], ad_text_list: [{ad_text: 'Shop the sale'}]});
  const [v] = tiktokSmartPlusAdVerification({accountId: tt, body}, {data: {data: {smart_plus_ad_id: '99'}}});
  const byFormat = f => v.expected.creative_list.find(c => c.ad_format === f);
  assert.equal(byFormat('CATALOG_CAROUSEL').identity_id, 'idn-1');
  assert.equal(byFormat('SINGLE_VIDEO').identity_id, 'idn-2');
  assert.equal(byFormat('SINGLE_VIDEO').identity_authorized_bc_id, '7002');
});

test('an ad-level pixel is documented for app online-to-offline and app travel ads, and still not for Sales to an app ones (review S1-2)', () => {
  const group = appAdgroup();
  assert.equal(tiktokPixelGroupKind(group, appRow()), 'instant_form');
  assert.equal(tiktokPixelGroupKind(group, appRow({catalog_type: 'TRAVEL_ENTERTAINMENT'})), 'instant_form');
  assert.equal(tiktokPixelGroupKind(group, campaignRow({sales_destination: 'APP'})), 'other');
  assert.equal(tiktokPixelGroupKind(group), 'other');
});
test('the create of an app online-to-offline or travel catalog ad with an ad-level pixel prepares; a Sales to an app one stays refused (last look F3)', () => {
  const pixels = {data: {pixels: [{pixel_id: '7001', pixel_name: 'App pixel'}]}};
  const withPixel = appAd({tracking_info: {tracking_pixel_id: '7001'}});
  prerequisitesOk(withPixel, [
    ...stateOf({group: appAdgroup(), row: appRow(), catalog: catalogState({catalog_type: 'ONLINE_TO_OFFLINE'})}),
    pixels,
  ]);
  prerequisitesOk(withPixel, [
    ...stateOf({
      group: appAdgroup(),
      row: appRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}),
      catalog: catalogState({catalog_type: 'HOTEL'}),
    }),
    pixels,
  ]);
  prerequisitesNo(
    withPixel,
    [...stateOf({group: appAdgroup(), row: campaignRow({sales_destination: 'APP'})}), pixels],
    AD,
    'ad_configuration.tracking_info.tracking_pixel_id',
  );
});
test('editing the ad-level pixel of an app catalog ad reads its campaign (r25-smartplus-catalog-4 item 2): online-to-offline prepares, Sales to an app is refused, a missing campaign fails the state read', async () => {
  const run = async campaign => {
    const f = editsFixture();
    try {
      // Ad 5305's ad group becomes an app catalog one (online-to-offline or Sales to an app: only its campaign tells).
      Object.assign(f.groups['305'], {promotion_type: 'APP_ANDROID', optimization_goal: 'INSTALL', app_id: '777'});
      delete f.groups['305'].pixel_id;
      const id = f.groups['305'].campaign_id;
      if (campaign) f.campaigns[id] = {campaign_id: id, ...campaign};
      const r = await f.prepare({
        smart_plus_ad_id: '5305',
        ad_configuration: config({tracking_info: {tracking_pixel_id: '7001'}}),
      });
      return {r, writes: f.writes.length, requests: f.requests.slice()};
    } finally {
      f.store.close();
    }
  };
  const o2o = await run({objective_type: 'APP_PROMOTION', app_promotion_type: 'APP_INSTALL', catalog_enabled: true});
  assert.ok(
    o2o.requests.some(x => x.includes('/smart_plus/campaign/get/')),
    'the campaign is read',
  );
  assert.doesNotMatch(JSON.stringify(o2o.r.error ?? {}), /not yet in AMCP/);
  assert.equal(o2o.r.success, true, JSON.stringify(o2o.r.error ?? {}).slice(0, 300));
  assert.equal(o2o.writes, 0);
  const sales = await run({objective_type: 'WEB_CONVERSIONS', sales_destination: 'APP', catalog_enabled: true});
  assert.ok(sales.r.error, 'Sales to an app admits no ad-level pixel');
  assert.doesNotMatch(JSON.stringify(sales.r.error), /not yet in AMCP/);
  assert.equal(sales.writes, 0);
  const none = await run(undefined);
  // an empty campaign list is the generic read check's target mismatch; a row missing in the follow-up is STATE_READ_FAILED
  assert.ok(['STATE_READ_FAILED', 'STATE_TARGET_MISMATCH'].includes(none.r.error?.code), String(none.r.error?.code));
  assert.equal(none.writes, 0);
});
test('targeting TikTok ignores for this campaign type is said in the review, never refused (last look F2)', () => {
  const notes = r => r.adgroup.catalog.targeting_notes ?? [];
  const has = (r, field) => notes(r).some(n => n.startsWith(field + ':'));
  // purchase intention with suggestions off; none with suggestions on
  const intent = {location_ids: ['6252001'], purchase_intention_keyword_ids: ['5']};
  assert.ok(
    has(
      reviewGroup(webGroup({targeting_spec: intent}), campaignRow(), catalogState()),
      'purchase_intention_keyword_ids',
    ),
  );
  assert.ok(
    !has(
      reviewGroup(webGroup({suggestion_audience_enabled: true, targeting_spec: intent}), campaignRow(), catalogState()),
      'purchase_intention_keyword_ids',
    ),
  );
  assert.ok(
    !has(
      reviewGroup(
        webGroup({targeting_optimization_mode: 'MANUAL', targeting_spec: intent}),
        campaignRow(),
        catalogState(),
      ),
      'purchase_intention_keyword_ids',
    ),
  );
  // ISPs with ZIP codes alone (a Search group may locate by ZIP codes alone)
  const isp = reviewGroup(
    searchGroup({targeting_spec: {zipcode_ids: ['90210'], isp_ids: ['11']}}),
    searchRow(),
    catalogState(),
  );
  assert.ok(has(isp, 'isp_ids'));
  assert.ok(!has(isp, 'location_ids'));
  // operating systems of a Sales to an app group without suggestions; gender and audiences of an app promotion one
  const salesApp = o2oGroup({
    optimization_goal: 'INSTALL',
    optimization_event: undefined,
    targeting_spec: {location_ids: ['6252001'], operating_systems: ['ANDROID']},
  });
  assert.ok(
    has(reviewGroup(salesApp, campaignRow({sales_destination: 'APP'}), appsState, catalogState()), 'operating_systems'),
  );
  const promo = reviewGroup(
    o2oGroup({targeting_spec: {location_ids: ['6252001'], gender: 'GENDER_MALE', audience_ids: ['5']}}),
    appRow(),
    appsState,
    catalogState({catalog_type: 'ONLINE_TO_OFFLINE'}),
    {data: {list: [{audience_details: {audience_id: '5', is_creator: true, is_valid: true}}]}},
  );
  assert.ok(has(promo, 'gender') && has(promo, 'audience_ids'));
  assert.ok(!has(promo, 'operating_systems'));
  // ZIP codes alone outside travel and Search; a travel group is documented with them
  assert.ok(
    has(
      reviewGroup(webGroup({targeting_spec: {zipcode_ids: ['90210']}}), campaignRow(), catalogState()),
      'location_ids',
    ),
  );
  assert.ok(
    !has(
      reviewGroup(
        webGroup({targeting_spec: {zipcode_ids: ['90210']}}),
        campaignRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}),
        catalogState({catalog_type: 'HOTEL'}),
      ),
      'location_ids',
    ),
  );
  // a group with none of these has no notes
  assert.equal(reviewGroup(webGroup({}), campaignRow(), catalogState()).adgroup.catalog.targeting_notes, undefined);
});
test('targeting of catalog ad groups: ZIP codes up to 3,000 with the locations, ISPs, purchase intention; zip-only travel locations; the app list of the page for app promotion', () => {
  const zips = n => Array.from({length: n}, (_, i) => String(10000 + i));
  groupOk(searchGroup({targeting_spec: {zipcode_ids: zips(3000)}}));
  groupNo(searchGroup({targeting_spec: {zipcode_ids: zips(3001)}}), 'targeting_spec/zipcode_ids');
  groupNo(
    searchGroup({targeting_spec: {location_ids: ['6252001'], zipcode_ids: zips(3000)}}),
    'targeting_spec/zipcode_ids',
  );
  groupOk(
    searchGroup({
      targeting_spec: {location_ids: ['6252001'], isp_ids: ['11', '12'], purchase_intention_keyword_ids: ['5']},
    }),
  );
  groupNo(searchGroup({targeting_spec: {location_ids: ['6252001'], isp_ids: ['11', '11']}}), 'targeting_spec/isp_ids');
  // an automatic catalog ad group may name ZIP codes alone, as the travel guide says
  groupOk(webGroup({targeting_spec: {zipcode_ids: ['90210']}}));
  groupOk(
    webGroup({
      suggestion_audience_enabled: true,
      targeting_spec: {location_ids: ['6252001'], purchase_intention_keyword_ids: ['5']},
    }),
  );
  // an app ad group that may be an app promotion one takes the operating system of the page's app list
  groupOk(o2oGroup({targeting_spec: {location_ids: ['6252001'], operating_systems: ['ANDROID']}}));
  // with audience suggestions on, the suggestions list applies (the guides' suggestions); the review judges it against the campaign
  groupOk(
    o2oGroup({
      suggestion_audience_enabled: true,
      targeting_spec: {location_ids: ['6252001'], interest_category_ids: ['1001']},
    }),
  );
  groupNo(
    o2oGroup({
      product_source: undefined,
      targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'PROSPECT', operating_systems: ['ANDROID']},
    }),
    'targeting_spec/operating_systems',
  );
  // an ad group without a catalog is as it was
  groupNo(
    webGroup({catalog_id: undefined, catalog_authorized_bc_id: undefined, targeting_spec: {zipcode_ids: ['90210']}}),
    'targeting_spec/zipcode_ids',
  );
});

// ---------- discovery ----------
const createPlan = (path, body) => ({
  gateway: 'tiktok_native_action',
  accountId: tt,
  action: 'tiktok_smart_plus_create',
  method: 'POST',
  path,
  query: {},
  body,
  headers: {},
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  evidence: 'synthetic',
  warnings: [],
});
const stageOf = ({catalogs = [], row = campaignRow(), types = {}}) => ({
  open: () => async read => {
    const path = read.path.replace(/^\/open_api/, '');
    const data =
      path === '/v1.3/smart_plus/campaign/get/'
        ? {list: [row]}
        : path === '/v1.3/catalog/get/'
          ? {
              list: Object.hasOwn(types, read.query.catalog_id)
                ? [{catalog_id: read.query.catalog_id, catalog_type: types[read.query.catalog_id], catalog_name: 'x'}]
                : [],
            }
          : path === '/v1.3/app/list/'
            ? {apps: [{app_id: '777', platform: 'ANDROID'}]}
            : {};
    return {status: 200, headers: {}, data: {code: 0, message: 'OK', data}};
  },
  callWith: (field, value) => ({
    field,
    value,
    tool: 'tiktok_native_action',
    arguments: {payload: {[field.replace('payload.', '')]: value}},
  }),
  visible: () => [tt],
  attached: (kind, options) => ({
    candidates:
      kind === 'catalogs'
        ? catalogs.filter(c => options?.container === undefined || c.container === options.container)
        : [],
    state: 'read',
  }),
  learn: () => {},
});
const attachedCatalog = (id, container, name) => ({id, container, name, proof: '/v1.3/bc/asset/get/'});
const noCatalogIds = {catalog_id: undefined, catalog_authorized_bc_id: undefined};
test('app promotion catalog ad group fill: the catalog and the app are found, product_source CATALOG is set; a typed catalog gets it too', async () => {
  const world = {
    row: appRow(),
    catalogs: [attachedCatalog('7100', '7200', 'Stores')],
    types: {7100: 'ONLINE_TO_OFFLINE'},
  };
  const p = createPlan(
    '/v1.3/smart_plus/adgroup/create/',
    o2oGroup({...noCatalogIds, app_id: undefined, product_source: undefined}),
  );
  const said = await resolveTiktokAttached(p, stageOf(world));
  assert.equal(p.body.catalog_id, '7100');
  assert.equal(p.body.catalog_authorized_bc_id, '7200');
  assert.equal(p.body.product_source, 'CATALOG');
  assert.equal(p.body.app_id, '777');
  assert.match(said.message, /TikTok catalog 7100, found automatically/);
  assert.match(said.message, /product_source CATALOG, set automatically/);
  // a typed catalog_id is untouched, and product_source is still the campaign's to say
  const typed = createPlan('/v1.3/smart_plus/adgroup/create/', o2oGroup({product_source: undefined}));
  await resolveTiktokAttached(typed, stageOf(world));
  assert.equal(typed.body.catalog_id, '7100');
  assert.equal(typed.body.product_source, 'CATALOG');
  // a typed product_source is never replaced
  const kept = createPlan('/v1.3/smart_plus/adgroup/create/', o2oGroup({}));
  await resolveTiktokAttached(kept, stageOf(world));
  assert.equal(kept.body.product_source, 'CATALOG');
  // a Sales to an app campaign gets no product_source, and an online-to-offline catalog is no candidate of a travel campaign
  const sales = createPlan(
    '/v1.3/smart_plus/adgroup/create/',
    o2oGroup({
      ...noCatalogIds,
      app_id: undefined,
      product_source: undefined,
      optimization_goal: 'CLICK',
      optimization_event: undefined,
      billing_event: 'CPC',
      targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'PROSPECT'},
    }),
  );
  await resolveTiktokAttached(
    sales,
    stageOf({row: campaignRow({sales_destination: 'APP'}), catalogs: world.catalogs, types: {7100: 'ECOM'}}),
  );
  assert.equal(sales.body.catalog_id, '7100');
  assert.equal(sales.body.product_source, undefined);
  const travel = createPlan(
    '/v1.3/smart_plus/adgroup/create/',
    o2oGroup({...noCatalogIds, app_id: undefined, product_source: undefined}),
  );
  await assert.rejects(
    resolveTiktokAttached(travel, stageOf({...world, row: appRow({catalog_type: 'TRAVEL_ENTERTAINMENT'})})),
    e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
  );
});
