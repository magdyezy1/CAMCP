import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertTiktokSmartPlusCampaign,
  tiktokSmartPlusCampaignImpact,
  tiktokSmartPlusCampaignVerification,
} from '../dist/src/tiktok-smart-plus-campaigns.js';
import {
  assertTiktokSmartPlusAdgroup,
  tiktokSmartPlusAdgroupImpact,
  tiktokSmartPlusAdgroupReads,
  tiktokSmartPlusAdgroupVerification,
} from '../dist/src/tiktok-smart-plus-adgroups.js';
import {
  assertTiktokSmartPlusAd,
  tiktokSmartPlusAdDefaults,
  tiktokSmartPlusAdFollowUps,
  tiktokSmartPlusAdImpact,
  tiktokSmartPlusAdPrerequisites,
  tiktokSmartPlusAdReads,
  tiktokSmartPlusAdVerification,
} from '../dist/src/tiktok-smart-plus-ads.js';
import {changedKeyViolations, restateConfiguration} from '../dist/src/tiktok-smart-plus-restate.js';
import {resolveTiktokAttached} from '../dist/src/tiktok-attached.js';
import {assertRefused} from './helpers/assert-refused.mjs';

// r25-smartplus-catalog: Upgraded Smart+ catalog campaigns (Sales with a website or an app destination), catalog ad groups, catalog ads, product information
// modes and deeplinks. Docs: slugs create-an-upgraded-smart-campaign, create-an-upgraded-smart-ad-group, create-an-upgraded-smart-ad,
// create-upgraded-smart-e-commerce-catalog-ads, create-upgraded-smart-catalog-ads-for-app and
// available-product-information-settings-in-upgraded-smart-campaigns (v1.3, read 2026-12-04). Every ID is synthetic.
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
const campaignNo = (body, field) =>
  assert.throws(
    () => assertTiktokSmartPlusCampaign(plan, body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN') && (field === undefined || e.details.field === field),
  );
test('catalog campaign: Sales to a website takes the four catalog types, Sales to an app takes e-commerce and travel', () => {
  for (const catalog_type of ['ECOMMERCE', 'TRAVEL_ENTERTAINMENT', 'MINI_SERIES', 'GENERIC'])
    assert.doesNotThrow(() => assertTiktokSmartPlusCampaign(plan, campaign({catalog_type})), catalog_type);
  for (const catalog_type of ['ECOMMERCE', 'TRAVEL_ENTERTAINMENT'])
    assert.doesNotThrow(() => assertTiktokSmartPlusCampaign(plan, campaign({sales_destination: 'APP', catalog_type})));
  // a campaign without a catalog is as it was: catalog_enabled false and no type
  assert.doesNotThrow(() =>
    assertTiktokSmartPlusCampaign(plan, campaign({catalog_enabled: false, catalog_type: undefined})),
  );
  campaignNo(campaign({sales_destination: 'APP', catalog_type: 'GENERIC'}), 'catalog_type');
  campaignNo(campaign({sales_destination: 'APP', catalog_type: 'MINI_SERIES'}), 'catalog_type');
  campaignNo(campaign({catalog_type: 'ONLINE_TO_OFFLINE'}), 'catalog_type');
  campaignNo(campaign({catalog_type: undefined}), 'catalog_type');
  campaignNo(campaign({catalog_enabled: false}), 'catalog_type');
  campaignNo(campaign({catalog_enabled: 'yes'}), 'catalog_enabled');
});
test('catalog campaign: an app destination needs a catalog; website and app, other objectives, Search and iOS 14 are refused', () => {
  campaignNo(
    campaign({sales_destination: 'APP', catalog_enabled: false, catalog_type: undefined}),
    'sales_destination',
  );
  // r25-smartplus-catalog-4: a website and app destination is also built without a catalog (create-upgraded-smart-non-catalog-ads-with-website-and-app-optimization,
  // read 2026-12-06); no sales_destination at all is refused (create-an-upgraded-smart-campaign: "Required when objective_type is WEB_CONVERSIONS").
  assert.doesNotThrow(() => {
    const body = campaign({sales_destination: 'WEB_AND_APP', catalog_enabled: false, catalog_type: undefined});
    assertTiktokSmartPlusCampaign({...plan, body}, body);
  });
  campaignNo(
    campaign({sales_destination: undefined, catalog_enabled: false, catalog_type: undefined}),
    'sales_destination',
  );
  // r25-smartplus-catalog-rest: lead generation takes the GENERIC catalog (tested in smartplus-catalog-rest.test.mjs), no other type.
  campaignNo(
    campaign({objective_type: 'LEAD_GENERATION', sales_destination: undefined, catalog_type: 'ECOMMERCE'}),
    'catalog_type',
  );
  // r25-smartplus-catalog-3b: app promotion takes the app catalog types (ONLINE_TO_OFFLINE, TRAVEL_ENTERTAINMENT: smartplus-catalog-3b.test.mjs), so an e-commerce one is refused by its type.
  campaignNo(
    campaign({objective_type: 'APP_PROMOTION', sales_destination: undefined, app_promotion_type: 'APP_INSTALL'}),
    'catalog_type',
  );
  // r25-smartplus-catalog-3b: only an e-commerce catalog of a sales to a website campaign may be a Search campaign (the Catalog Search page).
  campaignNo(campaign({is_search_campaign: true, catalog_type: 'TRAVEL_ENTERTAINMENT'}), 'is_search_campaign');
  campaignNo(campaign({sales_destination: 'APP', campaign_type: 'IOS14_CAMPAIGN', app_id: '778'}), 'campaign_type');
});
test('catalog campaign: the review names the catalog and the Mini series allowlist; the read-back compares both fields', () => {
  const review = body => tiktokSmartPlusCampaignImpact({...plan, body}, []);
  const web = review(campaign({}));
  assert.equal(web.campaign.catalog.catalog_type, 'ECOMMERCE');
  assert.match(web.effect, /website conversion catalog campaign/);
  assert.match(web.catalog_campaign, /catalog_id and catalog_authorized_bc_id/);
  assert.doesNotMatch(web.catalog_campaign, /allowlist/);
  assert.match(review(campaign({catalog_type: 'MINI_SERIES'})).catalog_campaign, /allowlist-only/);
  const app = review(campaign({sales_destination: 'APP'}));
  assert.match(app.effect, /Sales to an app catalog campaign/);
  assert.match(app.catalog_campaign, /app_id from the advertiser’s app list/);
  // no catalog: nothing about one
  const plain = review(campaign({catalog_enabled: undefined, catalog_type: undefined}));
  assert.equal(plain.catalog_campaign, undefined);
  assert.equal(plain.campaign.catalog, undefined);
  // (a receipt is TikTok's envelope: its `data` holds the new ID)
  const [v] = tiktokSmartPlusCampaignVerification({...plan, body: campaign({})}, {data: {data: {campaign_id: '66'}}});
  assert.equal(v.expected.catalog_enabled, true);
  assert.equal(v.expected.catalog_type, 'ECOMMERCE');
  const [none] = tiktokSmartPlusCampaignVerification(
    {...plan, body: campaign({catalog_enabled: undefined, catalog_type: undefined})},
    {data: {data: {campaign_id: '66'}}},
  );
  assert.equal(Object.hasOwn(none.expected, 'catalog_enabled'), false);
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
const appGroup = extra =>
  webGroup({
    promotion_type: 'APP_ANDROID',
    app_id: '777',
    targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'PROSPECT'},
    ...extra,
  });
const groupNo = (body, field) =>
  assert.throws(
    () => assertTiktokSmartPlusAdgroup(groupPlan(body), body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') && (field === undefined || e.details.field === field),
  );
const groupOk = body => assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(groupPlan(body), body));
test('catalog ad group: the catalog and its Business Center go together; product_source is CATALOG', () => {
  groupOk(webGroup({}));
  groupOk(webGroup({product_source: 'CATALOG'}));
  groupNo(webGroup({catalog_authorized_bc_id: undefined}), 'catalog_authorized_bc_id');
  groupNo(webGroup({catalog_id: undefined}), 'catalog_id');
  groupNo(webGroup({catalog_id: 7100}), 'catalog_id');
  groupNo(webGroup({catalog_authorized_bc_id: 'a b'}), 'catalog_authorized_bc_id');
  groupNo(webGroup({product_source: 'FEED'}), 'product_source');
  // F3 (live finding, 2026-12-05): a product_source with no catalog named is no shape error, since discovery may fill the catalog; the review refuses it
  // for a campaign that is no catalog campaign (tests/smartplus-catalog-3a.test.mjs).
  groupOk(webGroup({catalog_id: undefined, catalog_authorized_bc_id: undefined, product_source: 'CATALOG'}));
  // an ad group without a catalog is as it was
  groupOk(webGroup({catalog_id: undefined, catalog_authorized_bc_id: undefined}));
  // a Growth Max ad group takes no catalog
  groupNo(
    {
      ...webGroup({}),
      promotion_type: 'MINI_GAME',
      minis_id: '31',
      optimization_goal: 'VALUE',
      optimization_event: 'AD_REVENUE_VALUE',
      deep_bid_type: 'VO_HIGHEST_VALUE',
      billing_event: 'OCPM',
      placement_type: 'PLACEMENT_TYPE_NORMAL',
      placements: ['PLACEMENT_TIKTOK'],
    },
    'catalog_id',
  );
});
test('Sales to an app ad group: CLICK too, and the app targeting type that its goals need; no audience suggestions', () => {
  groupOk(appGroup({}));
  groupOk(
    appGroup({
      optimization_goal: 'IN_APP_EVENT',
      optimization_event: 'SHOPPING',
      targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'RETARGETING'},
      conversion_bid_price: undefined,
      billing_event: 'OCPM',
    }),
  );
  // INSTALL names no app targeting type, CLICK, IN_APP_EVENT and VALUE need one
  groupOk(
    appGroup({
      optimization_goal: 'INSTALL',
      billing_event: 'OCPM',
      targeting_spec: {location_ids: ['6252001']},
    }),
  );
  groupNo(appGroup({optimization_goal: 'INSTALL', billing_event: 'OCPM'}), 'targeting_spec/app_targeting_type');
  groupNo(appGroup({targeting_spec: {location_ids: ['6252001']}}), 'targeting_spec/app_targeting_type');
  groupNo(
    appGroup({targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'EVERYONE'}}),
    'targeting_spec/app_targeting_type',
  );
  groupNo(appGroup({suggestion_audience_enabled: true}), 'suggestion_audience_enabled');
  // CLICK on an app ad group stays a catalog goal; the app targeting type belongs to catalog app ad groups only
  groupNo(appGroup({catalog_id: undefined, catalog_authorized_bc_id: undefined}), 'optimization_goal');
  groupNo(
    appGroup({
      catalog_id: undefined,
      catalog_authorized_bc_id: undefined,
      optimization_goal: 'INSTALL',
      billing_event: 'OCPM',
    }),
    'targeting_spec/app_targeting_type',
  );
  groupNo(
    webGroup({targeting_spec: {location_ids: ['6252001'], app_targeting_type: 'PROSPECT'}}),
    'targeting_spec/app_targeting_type',
  );
  // a CLICK bid is bid_price, as for a website click ad group
  groupNo(appGroup({bid_type: 'BID_TYPE_CUSTOM', conversion_bid_price: 2}), 'conversion_bid_price');
  groupOk(appGroup({bid_type: 'BID_TYPE_CUSTOM', bid_price: 0.5}));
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
const catalogState = extra => ({catalog: {present: true, name: 'Synthetic catalog', catalog_type: 'ECOM', ...extra}});
const appsState = {data: {apps: [{app_id: '777', platform: 'ANDROID'}]}};
const reviewGroup = (body, row = campaignRow(), ...rest) =>
  tiktokSmartPlusAdgroupImpact(groupPlan(body), [{data: {list: [row]}}, ...rest]);
const reviewNo = (body, row, rest, code, field) =>
  assert.throws(
    () => reviewGroup(body, row, ...rest),
    e => assertRefused(e, code) && (field === undefined || e.details.field === field),
  );
test('catalog ad group review: the campaign and the catalog read just now must agree; the review names the catalog', () => {
  const r = reviewGroup(webGroup({}), campaignRow(), catalogState());
  assert.match(r.effect, /website click catalog ad group/);
  assert.equal(r.adgroup.catalog.catalog_id, '7100');
  assert.equal(r.adgroup.catalog.name, 'Synthetic catalog');
  assert.match(r.adgroup.catalog.proof, /read just now/);
  // a catalog campaign's ad group needs its catalog; a catalog on a campaign without one is refused
  reviewNo(
    webGroup({catalog_id: undefined, catalog_authorized_bc_id: undefined}),
    campaignRow(),
    [],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'catalog_id',
  );
  reviewNo(
    webGroup({}),
    campaignRow({catalog_enabled: false, catalog_type: undefined}),
    [catalogState()],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'catalog_id',
  );
  // the catalog is the campaign's kind: ECOMMERCE takes ECOM, TRAVEL_ENTERTAINMENT takes HOTEL
  reviewNo(
    webGroup({}),
    campaignRow(),
    [catalogState({catalog_type: 'HOTEL'})],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'catalog_id',
  );
  assert.ok(
    reviewGroup(
      webGroup({}),
      campaignRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}),
      catalogState({catalog_type: 'HOTEL'}),
    ).adgroup.catalog,
  );
  // MINI_SERIES names no catalog type of its own: TikTok decides
  assert.ok(
    reviewGroup(webGroup({}), campaignRow({catalog_type: 'MINI_SERIES'}), catalogState({catalog_type: 'MINI_SERIES'})),
  );
  // a catalog the Business Center does not hold, or none read at all
  reviewNo(webGroup({}), campaignRow(), [catalogState({present: false})], 'STATE_TARGET_MISMATCH');
  reviewNo(webGroup({}), campaignRow(), [], 'STATE_READ_FAILED');
  // a Search campaign, another objective, or the wrong destination
  // (r25-smartplus-catalog-3b: a Search campaign with an e-commerce catalog is the Catalog Search one; another catalog type is still no Search campaign.)
  reviewNo(
    webGroup({}),
    campaignRow({is_search_campaign: true, catalog_type: 'TRAVEL_ENTERTAINMENT'}),
    [catalogState({catalog_type: 'HOTEL'})],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'campaign_id',
  );
  reviewNo(
    webGroup({}),
    campaignRow({sales_destination: 'APP'}),
    [catalogState()],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
  );
});
test('Sales to an app ad group review: a catalog campaign with an app destination, the app listed, the catalog read', () => {
  const app = campaignRow({sales_destination: 'APP'});
  const r = reviewGroup(appGroup({}), app, appsState, catalogState());
  assert.match(r.effect, /app promotion \(CLICK\) catalog ad group/);
  assert.equal(r.adgroup.optimization, 'clicks (CPC)');
  assert.equal(r.adgroup.catalog.destination, 'APP');
  reviewNo(
    appGroup({}),
    campaignRow(),
    [appsState, catalogState()],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'campaign_id',
  );
  reviewNo(appGroup({}), app, [appsState], 'STATE_READ_FAILED');
  reviewNo(appGroup({app_id: '999'}), app, [appsState, catalogState()], 'STATE_TARGET_MISMATCH');
});
test('catalog ad group: the catalog is read by the catalog family’s own read, at prepare and at execute; a plain ad group reads none', () => {
  const withCatalog = tiktokSmartPlusAdgroupReads({...groupPlan(webGroup({}))});
  const read = withCatalog.find(r => r.kit);
  assert.equal(read.path, '/v1.3/catalog/get/');
  assert.deepEqual(read.query, {bc_id: '7200', catalog_id: '7100', page: 1, page_size: 10});
  assert.equal(read.kit.family, 'tiktok_catalog_sets');
  assert.equal(read.kit.role, 'smart_catalog');
  assert.equal(withCatalog.filter(r => r.kit).length, 1);
  const plain = tiktokSmartPlusAdgroupReads({
    ...groupPlan(webGroup({catalog_id: undefined, catalog_authorized_bc_id: undefined})),
  });
  assert.equal(plain.filter(r => r.kit).length, 0);
  // the read-back compares what was sent, and TikTok's product_source is not asked of a body that sent none
  const [v] = tiktokSmartPlusAdgroupVerification(
    {...groupPlan(webGroup({})), accountId: tt},
    {data: {data: {adgroup_id: '88'}}},
  );
  assert.equal(v.expected.catalog_id, '7100');
  assert.equal(v.expected.catalog_authorized_bc_id, '7200');
  assert.equal(Object.hasOwn(v.expected, 'product_source'), false);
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
// A stage whose provider answers by path (and, for a catalog, by its ID), and whose attached catalogs are `catalogs`.
const stageOf = ({
  catalogs = [],
  state = 'read',
  row = campaignRow(),
  types = {},
  sets = [],
  group,
  setPages,
  fail = [],
}) => {
  const reads = [];
  return {
    reads,
    stage: {
      open: () => async read => {
        const path = read.path.replace(/^\/open_api/, '');
        reads.push(path);
        if (path === '/v1.3/catalog/get/' && fail.includes(read.query.catalog_id))
          return {status: 200, headers: {}, data: {code: 40001, message: 'synthetic failure'}};
        const data =
          path === '/v1.3/smart_plus/campaign/get/'
            ? {list: [row]}
            : path === '/v1.3/smart_plus/adgroup/get/'
              ? {list: [group]}
              : path === '/v1.3/catalog/get/'
                ? {
                    list: Object.hasOwn(types, read.query.catalog_id)
                      ? [
                          {
                            catalog_id: read.query.catalog_id,
                            ...(types[read.query.catalog_id] !== undefined
                              ? {catalog_type: types[read.query.catalog_id]}
                              : {}),
                            catalog_name: 'x',
                          },
                        ]
                      : [],
                  }
                : path === '/v1.3/catalog/set/get/'
                  ? {list: sets, page_info: {total_page: setPages ?? 1}}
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
        state,
      }),
      learn: () => {},
    },
  };
};
const attachedCatalog = (id, container, name) => ({id, container, name, proof: '/v1.3/bc/asset/get/'});
const noCatalogIds = {catalog_id: undefined, catalog_authorized_bc_id: undefined};
const fill = async (body, options) => {
  const s = stageOf(options),
    p = createPlan('/v1.3/smart_plus/adgroup/create/', body);
  return {p, s, said: await resolveTiktokAttached(p, s.stage)};
};
test('catalog ad group fill: the one catalog of the campaign’s kind is filled, several are a choice, none is said, a typed one is untouched', async () => {
  const one = await fill(webGroup(noCatalogIds), {
    catalogs: [attachedCatalog('7100', '7200', 'Shop')],
    types: {7100: 'ECOM'},
  });
  assert.equal(one.p.body.catalog_id, '7100');
  assert.equal(one.p.body.catalog_authorized_bc_id, '7200');
  assert.match(one.said.message, /TikTok catalog 7100, found automatically/);
  // the type is the campaign's kind: a hotel catalog is no candidate for an e-commerce campaign
  const typed = await fill(webGroup(noCatalogIds), {
    catalogs: [attachedCatalog('7100', '7200', 'Shop'), attachedCatalog('7101', '7200', 'Hotels')],
    types: {7100: 'ECOM', 7101: 'HOTEL'},
  });
  assert.equal(typed.p.body.catalog_id, '7100');
  // several of the kind: a choice of only those, each with the call that sends both IDs
  const several = {
    catalogs: [
      attachedCatalog('7100', '7200', 'Shop'),
      attachedCatalog('7102', '7201', 'Outlet'),
      attachedCatalog('7101', '7200', 'Hotels'),
    ],
    types: {7100: 'ECOM', 7101: 'HOTEL', 7102: 'ECOM'},
  };
  const e = await fill(webGroup(noCatalogIds), several).then(
    () => assert.fail('a choice was expected'),
    x => x,
  );
  assertRefused(e, 'TIKTOK_CATALOG_CHOICE_REQUIRED');
  assert.deepEqual(e.details.candidates.map(c => c.id).sort(), ['7100', '7102']);
  assert.equal(e.details.field, 'catalog_id');
  const call = e.details.candidates.find(c => c.id === '7102').next_call;
  assert.equal(call.arguments.payload.catalog_id, '7102');
  assert.equal(call.arguments.payload.catalog_authorized_bc_id, '7201');
  // a typed Business Center only narrows the candidates
  const narrowed = await fill(webGroup({...noCatalogIds, catalog_authorized_bc_id: '7201'}), several);
  assert.equal(narrowed.p.body.catalog_id, '7102');
  // none of the kind
  await assert.rejects(
    fill(webGroup(noCatalogIds), {catalogs: [attachedCatalog('7101', '7200', 'Hotels')], types: {7101: 'HOTEL'}}),
    x => assertRefused(x, 'RESOURCE_SCOPE_REQUIRED') && /ECOMMERCE/.test(x.message),
  );
  // a catalog that TikTok's read no longer lists is no candidate
  await assert.rejects(
    fill(webGroup(noCatalogIds), {catalogs: [attachedCatalog('7100', '7200', 'Shop')], types: {}}),
    x => assertRefused(x, 'RESOURCE_SCOPE_REQUIRED'),
  );
  // a list that was not read to its end proves nothing: the one catalog is not filled, but it is named (a choice of one, F2 review S1-1)
  await assert.rejects(
    fill(webGroup(noCatalogIds), {
      catalogs: [attachedCatalog('7100', '7200', 'Shop')],
      types: {7100: 'ECOM'},
      state: 'incomplete',
    }),
    x => assertRefused(x, 'TIKTOK_CATALOG_CHOICE_REQUIRED') && x.details.candidates.map(c => c.id).join() === '7100',
  );
  // a typed catalog_id is the caller's: untouched, and no catalog is read
  // (the typed Business Center is the one that holds an attached catalog, so only the typed catalog_id keeps it from being replaced)
  const given = webGroup({catalog_id: '9000', catalog_authorized_bc_id: '7200'});
  const kept = await fill(given, {catalogs: [attachedCatalog('7100', '7200', 'Shop')], types: {7100: 'ECOM'}});
  assert.equal(kept.said, undefined);
  assert.deepEqual(kept.p.body, given);
  assert.ok(!kept.s.reads.includes('/v1.3/catalog/get/'));
});
test('catalog ad group fill: an advertiser with no catalog hears what TikTok lists (F2, 2026-12-05); no catalog is read for a campaign without one, or a body the shape rules refuse', async () => {
  // a catalog campaign's ad group and no catalog attached: the refusal says what discovery found and how to create one (it no longer promises a fill)
  await assert.rejects(
    fill(webGroup(noCatalogIds), {catalogs: []}),
    x =>
      x.code === 'RESOURCE_SCOPE_REQUIRED' &&
      x.details.field === 'catalog_id' &&
      /need catalog_id and catalog_authorized_bc_id/.test(x.message) &&
      /TikTok lists no catalog of that kind for this advertiser/.test(x.message) &&
      /Create a catalog of type ECOM in TikTok Business Center/.test(x.message) &&
      !/fills them in/.test(x.message),
  );
  const plain = await fill(webGroup(noCatalogIds), {
    catalogs: [attachedCatalog('7100', '7200', 'Shop')],
    row: campaignRow({catalog_enabled: false, catalog_type: undefined}),
    types: {7100: 'ECOM'},
  });
  assert.equal(plain.said, undefined);
  assert.equal(plain.p.body.catalog_id, undefined);
  assert.ok(!plain.s.reads.includes('/v1.3/catalog/get/'));
  const bad = await fill(webGroup({...noCatalogIds, schedule_type: 'WHENEVER'}), {
    catalogs: [attachedCatalog('7100', '7200', 'Shop')],
    types: {7100: 'ECOM'},
  });
  assert.equal(bad.said, undefined);
  assert.deepEqual(bad.s.reads, []);
});
test('Sales to an app ad group fill: the catalog is found beside the app, an app campaign without a catalog is untouched', async () => {
  const stage = (options = {}) => {
    const s = stageOf({row: campaignRow({sales_destination: 'APP'}), ...options}),
      open = s.stage.open;
    s.stage.open = () => async read =>
      read.path.replace(/^\/open_api/, '') === '/v1.3/app/list/'
        ? {
            status: 200,
            headers: {},
            data: {code: 0, message: 'OK', data: {apps: [{app_id: '777', platform: 'ANDROID'}]}},
          }
        : open()(read);
    return s;
  };
  const s = stage({catalogs: [attachedCatalog('7100', '7200', 'Shop')], types: {7100: 'ECOM'}});
  const p = createPlan('/v1.3/smart_plus/adgroup/create/', appGroup({...noCatalogIds, app_id: undefined}));
  const said = await resolveTiktokAttached(p, s.stage);
  assert.equal(p.body.catalog_id, '7100');
  assert.equal(p.body.app_id, '777');
  assert.match(said.message, /TikTok catalog 7100, found automatically/);
  assert.match(said.message, /TikTok app 777, found automatically/);
});

const adPlan = body => createPlan('/v1.3/smart_plus/ad/create/', body);
test('catalog ad fill: the one product set of the ad group’s catalog is filled, several are a choice, none is said, a typed set is untouched', async () => {
  const group = {adgroup_id: '88', catalog_id: '7100', catalog_authorized_bc_id: '7200', promotion_type: 'WEBSITE'};
  const run = (ac, options) => {
    const s = stageOf({group, ...options}),
      p = adPlan(catalogAd(ac));
    return resolveTiktokAttached(p, s.stage).then(said => ({p, s, said}));
  };
  const one = await run(
    {product_specific_type: 'PRODUCT_SET'},
    {sets: [{product_set_id: '81', product_set_name: 'Sale'}]},
  );
  assert.equal(one.p.body.ad_configuration.product_set_id, '81');
  assert.match(one.said.message, /Product set 81, found automatically/);
  assert.equal(one.p.body.ad_configuration.product_specific_type, 'PRODUCT_SET');
  const e = await run(
    {product_specific_type: 'PRODUCT_SET'},
    {
      sets: [
        {product_set_id: '81', product_set_name: 'Sale'},
        {product_set_id: '82', product_set_name: 'New'},
      ],
    },
  ).then(
    () => assert.fail('a choice was expected'),
    x => x,
  );
  assertRefused(e, 'TIKTOK_PRODUCT_SET_CHOICE_REQUIRED');
  assert.deepEqual(
    e.details.candidates.map(c => c.id),
    ['81', '82'],
  );
  assert.equal(e.details.candidates[1].next_call.arguments.payload.ad_configuration.product_set_id, '82');
  await assert.rejects(run({product_specific_type: 'PRODUCT_SET'}, {sets: []}), x =>
    assertRefused(x, 'RESOURCE_SCOPE_REQUIRED'),
  );
  await assert.rejects(
    run({product_specific_type: 'PRODUCT_SET'}, {sets: [{product_set_id: '81'}], setPages: 3}),
    x => assertRefused(x, 'RESOURCE_SCOPE_REQUIRED') && /more product sets/.test(x.message),
  );
  // a typed set, ALL and CUSTOMIZED_PRODUCTS are never filled, and nothing is read for them
  for (const ac of [
    {product_specific_type: 'PRODUCT_SET', product_set_id: '99'},
    {product_specific_type: 'ALL'},
    {product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['p1']},
  ]) {
    const r = await run(ac, {sets: [{product_set_id: '81'}]});
    assert.equal(r.said, undefined, JSON.stringify(ac));
    assert.deepEqual(r.s.reads, []);
  }
  // an ad group without a catalog: nothing to fill
  const plain = await resolveTiktokAttached(
    adPlan(catalogAd({product_specific_type: 'PRODUCT_SET'})),
    stageOf({group: {adgroup_id: '88'}}).stage,
  );
  assert.equal(plain, undefined);
});

// ---------- ads ----------
const catalogAd = (ac = {}, extra = {}) => ({
  advertiser_id: tt,
  adgroup_id: '88',
  ad_name: 'Synthetic catalog ad',
  operation_status: 'DISABLE',
  creative_list: [{creative_info: {ad_format: 'CATALOG_CAROUSEL', music_info: {music_id: 'music-1'}}}],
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
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_AD') && (field === undefined || fieldsOf(e).includes(field)),
  );
const adOk = body => assert.doesNotThrow(() => assertTiktokSmartPlusAd(adCall(body), body));
test('catalog ad: the products are all of them, a product set, or up to 20 customized products', () => {
  adOk(catalogAd({}));
  adOk(catalogAd({product_specific_type: 'PRODUCT_SET', product_set_id: '81'}));
  adOk(catalogAd({product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['p1', 'p2']}));
  adOk(catalogAd({product_specific_type: 'CUSTOMIZED_PRODUCTS', sku_ids: ['s1']}));
  adNo(catalogAd({product_specific_type: 'PRODUCT_SET'}), 'ad_configuration.product_set_id');
  adNo(catalogAd({product_specific_type: 'ALL', product_set_id: '81'}), 'ad_configuration.product_set_id');
  adNo(catalogAd({product_specific_type: 'CUSTOMIZED_PRODUCTS'}), 'ad_configuration.product_ids');
  adNo(
    catalogAd({product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['p1'], sku_ids: ['s1']}),
    'ad_configuration.product_ids',
  );
  adNo(
    catalogAd({
      product_specific_type: 'CUSTOMIZED_PRODUCTS',
      product_ids: Array.from({length: 21}, (_, i) => 'p' + i),
    }),
    'ad_configuration.product_ids',
  );
  adNo(catalogAd({product_specific_type: 'ALL', product_ids: ['p1']}), 'ad_configuration.product_ids');
  adNo(catalogAd({product_specific_type: 'EVERYTHING'}), 'ad_configuration.product_specific_type');
});
test('catalog ad: catalog creatives are one catalog carousel with music, run as a Spark Ad; catalog_creative_info is checked', () => {
  adOk(
    catalogAd({
      catalog_creative_info: {catalog_media_settings: ['IMAGE', 'TEMPLATE_VIDEO'], catalog_template_video_id: 'tpl-1'},
    }),
  );
  adOk(
    catalogAd({
      catalog_creative_info: {
        catalog_media_settings: ['IMAGE'],
        catalog_carousel_settings: ['IMAGE_CAROUSEL', 'COLLAGE_CAROUSEL'],
      },
    }),
  );
  adOk(catalogAd({identity_type: 'TT_USER', identity_authorized_bc_id: undefined}));
  adNo(catalogAd({}, {creative_list: []}), 'creative_list');
  adNo(
    catalogAd(
      {},
      {
        creative_list: [
          {creative_info: {ad_format: 'CATALOG_CAROUSEL', music_info: {music_id: 'm'}}},
          {creative_info: {ad_format: 'CATALOG_CAROUSEL', music_info: {music_id: 'm2'}}},
        ],
      },
    ),
    'creative_list',
  );
  adNo(catalogAd({}, {creative_list: [{creative_info: {ad_format: 'CATALOG_CAROUSEL'}}]}), 'creative_list');
  adNo(
    catalogAd(
      {},
      {
        creative_list: [
          {creative_info: {ad_format: 'CATALOG_CAROUSEL', music_info: {music_id: 'm'}, identity_id: 'x'}},
        ],
      },
    ),
    'creative_list',
  );
  // r25-smartplus-catalog-4: CUSTOMIZED_USER is the website and app guide's identity (no Business Center with it)
  adOk(catalogAd({identity_type: 'CUSTOMIZED_USER', identity_authorized_bc_id: undefined}));
  adNo(catalogAd({identity_type: 'CUSTOMIZED_USER'}), 'ad_configuration.identity_authorized_bc_id');
  adNo(catalogAd({identity_type: 'NOT_A_TYPE'}), 'ad_configuration.identity_type');
  adNo(catalogAd({identity_type: undefined}), 'ad_configuration.identity_type');
  adNo(catalogAd({identity_authorized_bc_id: undefined}), 'ad_configuration.identity_authorized_bc_id');
  adNo(
    catalogAd({catalog_creative_info: {catalog_media_settings: ['AUDIO']}}),
    'ad_configuration.catalog_creative_info.catalog_media_settings',
  );
  adNo(
    catalogAd({catalog_creative_info: {catalog_media_settings: ['IMAGE'], catalog_template_video_id: 'tpl-1'}}),
    'ad_configuration.catalog_creative_info.catalog_template_video_id',
  );
  adNo(
    catalogAd({
      catalog_creative_info: {catalog_media_settings: ['VIDEO'], catalog_carousel_settings: ['SINGLE_IMAGE']},
    }),
    'ad_configuration.catalog_creative_info.catalog_carousel_settings',
  );
  adNo(catalogAd({catalog_creative_info: {catalog_tag_list: ['PRICE']}}), 'ad_configuration.catalog_creative_info');
  // identity and catalog_creative_info belong to catalog creatives only (a Spark Ad of posts names its identity in its creatives)
  adNo(
    catalogAd(
      {catalog_creative_toggle: false, catalog_creative_info: {catalog_media_settings: ['IMAGE']}},
      {
        creative_list: [
          {
            creative_info: {
              ad_format: 'SINGLE_VIDEO',
              tiktok_item_id: '9001',
              identity_type: 'TT_USER',
              identity_id: 'tt-1',
            },
          },
        ],
      },
    ),
    'ad_configuration.catalog_creative_info',
  );
  adNo(
    catalogAd(
      {catalog_creative_toggle: false},
      {
        creative_list: [
          {
            creative_info: {
              ad_format: 'SINGLE_VIDEO',
              tiktok_item_id: '9001',
              identity_type: 'TT_USER',
              identity_id: 'tt-1',
            },
          },
        ],
      },
    ),
    'ad_configuration.identity_id',
  );
  // posts bound to a catalog (toggle false) are the earlier Spark Ads, with their own identity
  adOk(
    catalogAd(
      {
        catalog_creative_toggle: false,
        identity_type: undefined,
        identity_id: undefined,
        identity_authorized_bc_id: undefined,
      },
      {
        creative_list: [
          {
            creative_info: {
              ad_format: 'SINGLE_VIDEO',
              tiktok_item_id: '9001',
              identity_type: 'TT_USER',
              identity_id: 'tt-1',
            },
          },
        ],
      },
    ),
  );
  // a catalog carousel is no upload: AMCP adds no dark_post_status for it
  const body = catalogAd({});
  tiktokSmartPlusAdDefaults('/v1.3/smart_plus/ad/create/', body);
  assert.equal(body.ad_configuration.dark_post_status, undefined);
});
test('catalog ad: product information CATALOG takes catalog tags and card types; the deeplink parameters are a list of pairs', () => {
  adOk(
    catalogAd({
      product_info_enabled: 'CATALOG',
      product_info: {catalog_tag_list: ['PRICE', 'DISCOUNT'], product_card_type: ['PRODUCT_CARD']},
    }),
  );
  adOk(catalogAd({product_info_enabled: 'CATALOG'}));
  adNo(
    catalogAd({product_info_enabled: 'CATALOG', product_info: {selling_points: ['Fast']}}),
    'ad_configuration.product_info.selling_points',
  );
  adNo(
    catalogAd({product_info_enabled: 'CATALOG', product_info: {catalog_tag_list: ['PRICE', 'PRICE']}}),
    'ad_configuration.product_info.catalog_tag_list',
  );
  // r25-smartplus-catalog-4 (review S1-2): the kind of tags is the campaign's catalog_type, judged by the state; the shape takes either
  const genericTags = catalogAd({product_info_enabled: 'CATALOG', product_info: {catalog_tag_list: ['GENERIC_PRICE']}});
  adOk(genericTags);
  prerequisitesNo(
    genericTags,
    stateOf(),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.product_info.catalog_tag_list',
  );
  // the old first refusal of an e-commerce ad with a bad tag list (3b86d0f0): the e-commerce message, and the tags judged before the cards
  for (const tags of [['PRICE', 'BOGUS'], []])
    assert.throws(
      () => {
        const body = catalogAd({
          product_info_enabled: 'CATALOG',
          product_info: {catalog_tag_list: tags, product_card_type: ['PRODUCT_CARD', 'PRODUCT_CARD']},
        });
        assertTiktokSmartPlusAd(adCall(body), body);
      },
      e => {
        const v = e.details.violations ?? [e.details];
        return (
          v[0].field === 'ad_configuration.product_info.catalog_tag_list' &&
          /up to four of PRICE/.test(v[0].message ?? e.message)
        );
      },
    );
  adNo(catalogAd({product_info_enabled: 'LOTS'}), 'ad_configuration.product_info_enabled');
  adOk(catalogAd({deeplink_utm_params: [{key: 'utm_source', value: 'tiktok'}]}));
  adNo(catalogAd({deeplink_utm_params: []}), 'ad_configuration.deeplink_utm_params');
  adNo(catalogAd({deeplink_utm_params: [{key: 'k'}]}), 'ad_configuration.deeplink_utm_params');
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
const stateOf = ({group = adgroupRow(), row = campaignRow(), catalog = catalogState(), set, who = identity()} = {}) => [
  {data: {list: [group]}},
  {data: {list: [row]}},
  ...(catalog ? [catalog] : []),
  ...(set ? [set] : []),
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
test('catalog ad review: the ad group’s catalog and the campaign decide; a product set must be present; the identity is read', () => {
  prerequisitesOk(catalogAd({}), stateOf());
  prerequisitesOk(
    catalogAd({product_specific_type: 'PRODUCT_SET', product_set_id: '81'}),
    stateOf({set: {set: {present: true}}}),
  );
  prerequisitesNo(
    catalogAd({product_specific_type: 'PRODUCT_SET', product_set_id: '81'}),
    stateOf({set: {set: {present: false}}}),
    'STATE_TARGET_MISMATCH',
  );
  prerequisitesNo(
    catalogAd({product_specific_type: 'PRODUCT_SET', product_set_id: '81'}),
    stateOf(),
    'STATE_READ_FAILED',
  );
  // the products are chosen: an ad group with a catalog needs product_specific_type
  prerequisitesNo(
    catalogAd({product_specific_type: undefined}),
    stateOf(),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.product_specific_type',
  );
  prerequisitesNo(
    catalogAd({product_specific_type: 'UNSET'}),
    stateOf(),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.product_specific_type',
  );
  // a catalog that was not read, or that the Business Center does not hold
  prerequisitesNo(catalogAd({}), stateOf({catalog: null}), 'STATE_READ_FAILED');
  prerequisitesNo(catalogAd({}), stateOf({catalog: catalogState({present: false})}), 'STATE_TARGET_MISMATCH');
  prerequisitesNo(catalogAd({}), stateOf({row: null}), 'STATE_READ_FAILED');
  prerequisitesNo(
    catalogAd({}),
    stateOf({group: adgroupRow({catalog_authorized_bc_id: undefined})}),
    'STATE_READ_FAILED',
  );
  // a campaign that is no sales catalog campaign of the ad group's destination
  prerequisitesNo(
    catalogAd({}),
    stateOf({row: campaignRow({catalog_enabled: false})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'adgroup_id',
  );
  prerequisitesNo(
    catalogAd({}),
    // (r25-smartplus-catalog-3b: only an e-commerce catalog of a sales to a website campaign may be a Search campaign.)
    stateOf({
      row: campaignRow({is_search_campaign: true, catalog_type: 'TRAVEL_ENTERTAINMENT'}),
      catalog: catalogState({catalog_type: 'HOTEL'}),
    }),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'adgroup_id',
  );
  // the identity of the catalog creatives: read, available, in the stated Business Center, not a political account
  prerequisitesNo(catalogAd({}), stateOf({who: null}), 'STATE_TARGET_MISMATCH');
  prerequisitesNo(
    catalogAd({}),
    stateOf({who: identity({available_status: 'BANNED'})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.identity_id',
  );
  prerequisitesNo(
    catalogAd({}),
    stateOf({who: identity({identity_authorized_bc_id: '7001'})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.identity_authorized_bc_id',
  );
  prerequisitesNo(
    catalogAd({}),
    stateOf({who: identity({is_gpppa: true})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.identity_id',
  );
});
test('catalog ad review: the catalog kinds, catalog settings and product information the campaign allows', () => {
  const travel = campaignRow({catalog_type: 'TRAVEL_ENTERTAINMENT'}),
    generic = campaignRow({catalog_type: 'GENERIC'}),
    travelState = group => stateOf({row: travel, catalog: catalogState({catalog_type: 'HOTEL'}), group});
  // r25-smartplus-catalog-3b: the catalog creatives of a travel catalog are sent (the app travel guide describes them; TikTok decides, live check), not refused
  prerequisitesOk(catalogAd({}), travelState());
  // e-commerce only: the carousel settings and the CATALOG version of product information
  prerequisitesNo(
    catalogAd({
      catalog_creative_info: {catalog_media_settings: ['IMAGE'], catalog_carousel_settings: ['IMAGE_CAROUSEL']},
      creative_auto_enhancement_strategy_list: [],
    }),
    stateOf({row: generic, catalog: catalogState({catalog_type: 'GENERIC'})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.catalog_creative_info.catalog_carousel_settings',
  );
  prerequisitesNo(
    catalogAd({product_info_enabled: 'CATALOG'}),
    stateOf({row: generic, catalog: catalogState({catalog_type: 'GENERIC'})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.product_info_enabled',
  );
  // a generic catalog ad with media settings needs the enhancements switched off
  const media = {catalog_creative_info: {catalog_media_settings: ['VIDEO']}};
  prerequisitesNo(
    catalogAd({...media, creative_auto_enhancement_strategy_list: ['VIDEO_QUALITY']}),
    stateOf({row: generic, catalog: catalogState({catalog_type: 'GENERIC'})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.creative_auto_enhancement_strategy_list',
  );
  prerequisitesOk(catalogAd(media), stateOf({row: generic, catalog: catalogState({catalog_type: 'GENERIC'})}));
  // product information: CATALOG for e-commerce, never NON_CATALOG on a catalog ad, never without the mode
  prerequisitesOk(catalogAd({product_info_enabled: 'CATALOG', product_info: {catalog_tag_list: ['PRICE']}}), stateOf());
  prerequisitesNo(
    catalogAd({product_info_enabled: 'NON_CATALOG'}),
    stateOf(),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.product_info_enabled',
  );
  prerequisitesNo(
    catalogAd({product_info: {catalog_tag_list: ['PRICE']}}),
    stateOf(),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.product_info_enabled',
  );
});
test('an ad of an ad group without a catalog takes none of the catalog settings (the earlier rules, now the state’s)', () => {
  const plain = {
    group: adgroupRow({catalog_id: undefined, catalog_authorized_bc_id: undefined}),
    row: campaignRow({catalog_enabled: false}),
    catalog: null,
    who: null,
  };
  const spark = ac =>
    catalogAd(
      {
        catalog_creative_toggle: false,
        identity_type: undefined,
        identity_id: undefined,
        identity_authorized_bc_id: undefined,
        product_specific_type: undefined,
        ...ac,
      },
      {
        creative_list: [
          {
            creative_info: {
              ad_format: 'SINGLE_VIDEO',
              tiktok_item_id: '9001',
              identity_type: 'TT_USER',
              identity_id: 'tt-1',
            },
          },
        ],
      },
    );
  for (const [ac, field] of [
    [{product_specific_type: 'ALL'}, 'ad_configuration.product_specific_type'],
    [
      {catalog_creative_toggle: true, product_specific_type: undefined, identity_type: 'TT_USER', identity_id: 'tt-1'},
      'ad_configuration.catalog_creative_toggle',
    ],
    [{product_info_enabled: 'CATALOG'}, 'ad_configuration.product_info_enabled'],
    [{deeplink_utm_params: [{key: 'k', value: 'v'}]}, 'ad_configuration.deeplink_utm_params'],
  ]) {
    const body = ac.catalog_creative_toggle ? catalogAd(ac) : spark(ac);
    prerequisitesNo(body, stateOf(plain), 'INVALID_TIKTOK_SMART_PLUS_AD', field);
  }
});
test('Sales to an app ad: no landing page, a deferred deeplink with its parameters (allowlist-only, said in the review)', () => {
  const group = adgroupRow({promotion_type: 'APP_ANDROID', optimization_goal: 'CLICK'}),
    row = campaignRow({sales_destination: 'APP'}),
    state = () => stateOf({group, row}),
    app = (ac, extra = {}) =>
      catalogAd(ac, {
        landing_page_url_list: undefined,
        deeplink_list: [{deeplink: 'myapp://item?id=1', deeplink_type: 'DEFERRED_DEEPLINK'}],
        ...extra,
      });
  prerequisitesOk(app({}), state());
  prerequisitesOk(app({deeplink_utm_params: [{key: 'id', value: '1'}]}), state());
  // a deeplink that carries parameters is matched exactly
  prerequisitesNo(
    app({deeplink_utm_params: [{key: 'id', value: '2'}]}),
    state(),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.deeplink_utm_params',
  );
  prerequisitesNo(
    app({}, {deeplink_list: [{deeplink: 'myapp://item?id=1', deeplink_type: 'NORMAL'}]}),
    state(),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'deeplink_list/deeplink_type',
  );
  prerequisitesNo(
    app({deeplink_utm_params: [{key: 'a', value: 'b'}]}, {deeplink_list: undefined}),
    state(),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.deeplink_utm_params',
  );
  prerequisitesNo(
    app({}, {landing_page_url_list: [{landing_page_url: 'https://shop.example.test/'}]}),
    state(),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'landing_page_url_list',
  );
  // a website ad group takes no deeplink, and its campaign says WEBSITE
  prerequisitesNo(app({}), stateOf(), 'INVALID_TIKTOK_SMART_PLUS_AD', 'deeplink_list');
  const review = tiktokSmartPlusAdImpact(adCall(app({deeplink_utm_params: [{key: 'id', value: '1'}]})), state());
  assert.match(review.deeplink_allowlist, /allowlist-only/);
  assert.equal(review.catalog_ad.catalog_id, '7100');
  assert.deepEqual(review.catalog_ad.creatives.identity, {identity_type: 'BC_AUTH_TT', identity_id: 'idn-1'});
  assert.deepEqual(review.creatives, [{kind: 'catalog_carousel', ad_format: 'CATALOG_CAROUSEL', music_id: 'music-1'}]);
});
test('catalog ad review: the catalog, products, creatives and allowlist-only settings are named', () => {
  const review = ac => tiktokSmartPlusAdImpact(adCall(catalogAd(ac)), stateOf({set: {set: {present: true}}}));
  const r = review({product_specific_type: 'PRODUCT_SET', product_set_id: '81'});
  assert.match(r.effect, /the catalog’s own creatives/);
  assert.equal(r.catalog_ad.catalog_name, 'Synthetic catalog');
  assert.deepEqual(r.catalog_ad.products, {product_specific_type: 'PRODUCT_SET', product_set_id: '81', present: true});
  assert.equal(r.catalog_single_image, undefined);
  assert.match(
    review({catalog_creative_info: {catalog_media_settings: ['IMAGE'], catalog_carousel_settings: ['SINGLE_IMAGE']}})
      .catalog_single_image,
    /allowlist-only/,
  );
  assert.match(
    review({
      catalog_creative_info: {catalog_media_settings: ['IMAGE'], catalog_carousel_settings: ['COLLAGE_CAROUSEL']},
    }).catalog_collage,
    /eight approved products/,
  );
  // an ad without a catalog says nothing of one
  const plain = tiktokSmartPlusAdImpact(
    adCall(
      catalogAd(
        {catalog_creative_toggle: false, product_specific_type: 'UNSET'},
        {
          creative_list: [
            {
              creative_info: {
                ad_format: 'SINGLE_VIDEO',
                tiktok_item_id: '9001',
                identity_type: 'TT_USER',
                identity_id: 'tt-1',
              },
            },
          ],
        },
      ),
    ),
    stateOf({group: adgroupRow({catalog_id: undefined})}),
  );
  assert.equal(plain.catalog_ad, undefined);
});
test('catalog ad: the reads are the identity of the creatives, and after the ad group the campaign, the catalog and the product set', () => {
  const body = catalogAd({product_specific_type: 'PRODUCT_SET', product_set_id: '81'});
  const reads = tiktokSmartPlusAdReads(adCall(body));
  assert.ok(
    reads.some(
      r =>
        r.path === '/v1.3/identity/info/' &&
        r.query.identity_id === 'idn-1' &&
        r.query.identity_authorized_bc_id === '7000',
    ),
  );
  assert.ok(!reads.some(r => r.path === '/v1.3/identity/video/info/'));
  const groupRead = {
    ...adCall(body),
    path: '/v1.3/smart_plus/adgroup/get/',
    action: 'tiktok_smart_plus_adgroup_get',
    stateRole: 'parent',
    readOnly: true,
    method: 'GET',
  };
  const more = tiktokSmartPlusAdFollowUps(adCall(body), groupRead, {data: {list: [adgroupRow()]}});
  assert.deepEqual(
    more.map(r => r.path),
    // r25-smartplus-catalog-rest: the set is read by its ID (role smart_set), and the catalog overview follows.
    ['/v1.3/smart_plus/campaign/get/', '/v1.3/catalog/get/', '/v1.3/catalog/set/get/', '/v1.3/catalog/overview/'],
  );
  const catalogReads = more.filter(r => r.tiktokCatalogKit);
  assert.deepEqual(
    catalogReads.map(r => [r.tiktokCatalogKit.family, r.tiktokCatalogKit.role]),
    [
      ['tiktok_catalog_sets', 'smart_catalog'],
      ['tiktok_catalog_sets', 'smart_set'],
      ['tiktok_catalog_sets', 'overview'],
    ],
  );
  assert.equal(catalogReads[1].query.product_set_id, '81');
  assert.deepEqual(catalogReads[0].query, {bc_id: '7200', catalog_id: '7100', page: 1, page_size: 10});
  // the catalog reads are no parent of the ad: only the ad group's own read is
  assert.ok(catalogReads.every(r => r.stateRole === undefined));
  // an ad group without a catalog reads neither, and an ALL ad reads no product set
  assert.deepEqual(
    tiktokSmartPlusAdFollowUps(adCall(body), groupRead, {data: {list: [adgroupRow({catalog_id: undefined})]}}),
    [],
  );
  assert.deepEqual(
    tiktokSmartPlusAdFollowUps(adCall(catalogAd({})), groupRead, {data: {list: [adgroupRow()]}}).map(r => r.path),
    ['/v1.3/smart_plus/campaign/get/', '/v1.3/catalog/get/', '/v1.3/catalog/overview/'],
  );
});
test('catalog ad: the read-back compares the creatives with the identity of ad_configuration, and the lists as sets', () => {
  const body = catalogAd({
    product_specific_type: 'CUSTOMIZED_PRODUCTS',
    product_ids: ['p2', 'p1'],
    catalog_creative_info: {catalog_media_settings: ['VIDEO', 'IMAGE'], catalog_carousel_settings: ['IMAGE_CAROUSEL']},
  });
  const [v] = tiktokSmartPlusAdVerification({accountId: tt, body}, {data: {data: {smart_plus_ad_id: '99'}}});
  assert.equal(v.expected.creative_list[0].identity_id, 'idn-1');
  assert.equal(v.expected.creative_list[0].identity_authorized_bc_id, '7000');
  assert.equal(v.expected.creative_list[0].music_id, 'music-1');
  assert.deepEqual(v.expected.ad_configuration.product_ids, ['p1', 'p2']);
  assert.deepEqual(v.expected.ad_configuration.catalog_creative_info.catalog_media_settings, ['IMAGE', 'VIDEO']);
  assert.equal(v.expected.ad_configuration.catalog_creative_toggle, true);
});
test('restating a catalog ad’s configuration unchanged is no change; a catalog ad’s catalog keys are changed by the update page’s own limits, any other ad keeps the refusal (r25-smartplus-catalog-3a)', () => {
  const current = {
    product_specific_type: 'PRODUCT_SET',
    product_set_id: '81',
    product_info_enabled: 'CATALOG',
    catalog_creative_toggle: true,
    call_to_action_id: '700',
  };
  assert.deepEqual(changedKeyViolations(current, {...current}), []);
  // the type changes: the old type's key is not restated (S2-2), so the edit is whole and TikTok decides
  const toAll = restateConfiguration(current, {product_specific_type: 'ALL'}, {ad: '1', push: false});
  assert.equal(toAll.config.product_set_id, undefined);
  assert.deepEqual(changedKeyViolations(current, toAll.config), []);
  // the new type's own key is the page's requirement
  const all = {product_specific_type: 'ALL', call_to_action_id: '700'};
  assert.ok(changedKeyViolations(all, {...all, product_specific_type: 'PRODUCT_SET'}).length > 0);
  // another product set of the catalog is a qualified change
  assert.deepEqual(changedKeyViolations(current, {...current, product_set_id: '82'}), []);
  // an ad without a catalog (UNSET) keeps the earlier refusals
  const plain = {product_specific_type: 'UNSET', call_to_action_id: '700'};
  assert.ok(changedKeyViolations(plain, {...plain, product_specific_type: 'ALL'}).length > 0);
});

// ---------- r25-smartplus-catalog-4 (review S1-2): the generic WEB_AND_APP ad of the guide ----------
test('S1-2: a generic WEB_AND_APP ad (CUSTOMIZED_USER in ad_configuration, CATALOG, GENERIC_* tags, product cards) is judged by catalog_type, wherever the identity sits', () => {
  const row = campaignRow({sales_destination: 'WEB_AND_APP', catalog_type: 'GENERIC'});
  const who = identity({identity_type: 'CUSTOMIZED_USER', identity_authorized_bc_id: undefined});
  const generic = catalogAd({
    identity_type: 'CUSTOMIZED_USER',
    identity_authorized_bc_id: undefined,
    product_info_enabled: 'CATALOG',
    product_info: {catalog_tag_list: ['GENERIC_PRICE'], product_card_type: ['PRODUCT_CARD', 'CAROUSEL_LABEL']},
  });
  adOk(generic);
  prerequisitesOk(generic, stateOf({row, who, catalog: catalogState({catalog_type: 'GENERIC'})}));
  // an e-commerce tag on a generic catalog, and a card list the guide does not list, are refused at the product information
  const ecomTag = catalogAd({
    identity_type: 'CUSTOMIZED_USER',
    identity_authorized_bc_id: undefined,
    product_info_enabled: 'CATALOG',
    product_info: {catalog_tag_list: ['PRICE']},
  });
  adOk(ecomTag);
  prerequisitesNo(
    ecomTag,
    stateOf({row, who, catalog: catalogState({catalog_type: 'GENERIC'})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.product_info.catalog_tag_list',
  );
  const cards = catalogAd({
    identity_type: 'CUSTOMIZED_USER',
    identity_authorized_bc_id: undefined,
    product_info_enabled: 'CATALOG',
    product_info: {catalog_tag_list: ['GENERIC_PRICE'], product_card_type: ['CAROUSEL_LABEL']},
  });
  prerequisitesNo(
    cards,
    stateOf({row, who, catalog: catalogState({catalog_type: 'GENERIC'})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.product_info.product_card_type',
  );
  // r25-m4b-smartcreative (S2-2): available_status is "only valid for TT_USER and BC_AUTH_TT" (get-info-about-an-identity, read 2026-12-06), so a CUSTOMIZED_USER
  // identity is accepted whatever status its read names, and one without a status as before; TikTok decides.
  prerequisitesOk(
    generic,
    stateOf({
      row,
      who: identity({
        identity_type: 'CUSTOMIZED_USER',
        identity_authorized_bc_id: undefined,
        available_status: 'NOT_AVAILABLE',
      }),
      catalog: catalogState({catalog_type: 'GENERIC'}),
    }),
  );
  prerequisitesOk(
    generic,
    stateOf({
      row,
      who: identity({
        identity_type: 'CUSTOMIZED_USER',
        identity_authorized_bc_id: undefined,
        available_status: undefined,
      }),
      catalog: catalogState({catalog_type: 'GENERIC'}),
    }),
  );
});

// ---------- review fixes (OPUS-REVIEW of cd8043bc) ----------
import {tiktokPixelGroupKind} from '../dist/src/tiktok-smart-plus-pixels.js';
test('S2-2: a Sales to an app catalog ad group admits no ad-level pixel (create-an-upgraded-smart-ad: tracking_pixel_id is valid for app promotion and lead ads only)', () => {
  assert.equal(
    tiktokPixelGroupKind(adgroupRow({promotion_type: 'APP_ANDROID', optimization_goal: 'IN_APP_EVENT'})),
    'other',
  );
  assert.equal(
    tiktokPixelGroupKind({promotion_type: 'APP_ANDROID', optimization_goal: 'IN_APP_EVENT'}),
    'instant_form',
    'an app promotion ad group without a catalog still admits it',
  );
  const group = adgroupRow({promotion_type: 'APP_ANDROID', optimization_goal: 'CLICK'}),
    row = campaignRow({sales_destination: 'APP'}),
    body = catalogAd(
      {tracking_info: {tracking_pixel_id: '9001'}},
      {landing_page_url_list: undefined, deeplink_list: undefined},
    );
  assert.throws(
    () => tiktokSmartPlusAdPrerequisites(adCall(body), stateOf({group, row})),
    e => e.code === 'INVALID_TIKTOK_SMART_PLUS_AD' || e.code === 'STATE_TARGET_MISMATCH',
  );
});
test('S2-3: a candidate whose proof read failed is unknown: nothing is filled, the choice names it too', async () => {
  const failing = {
    catalogs: [attachedCatalog('7100', '7200', 'Shop'), attachedCatalog('7102', '7201', 'Outlet')],
    types: {7100: 'ECOM', 7102: 'ECOM'},
    fail: ['7102'],
  };
  const e = await fill(webGroup(noCatalogIds), failing).then(
    () => assert.fail('a refusal was expected'),
    x => x,
  );
  assertRefused(e, 'TIKTOK_CATALOG_CHOICE_REQUIRED');
  assert.deepEqual(e.details.candidates.map(c => c.id).sort(), ['7100', '7102']);
  // one candidate whose read failed: not filled, and the refusal says the list is incomplete
  await assert.rejects(
    fill(webGroup(noCatalogIds), {
      catalogs: [attachedCatalog('7102', '7201', 'Outlet')],
      types: {7102: 'ECOM'},
      fail: ['7102'],
    }),
    x => assertRefused(x, 'RESOURCE_SCOPE_REQUIRED') && /did not return a record AMCP can use/.test(x.message),
  );
  // a row with no catalog_type cannot be judged against the campaign's kind
  await assert.rejects(
    fill(webGroup(noCatalogIds), {catalogs: [attachedCatalog('7100', '7200', 'Shop')], types: {7100: undefined}}),
    x => assertRefused(x, 'RESOURCE_SCOPE_REQUIRED'),
  );
});
test('S3-1: a MINI_SERIES campaign takes a MINI_SERIES catalog only, and no catalog is found for a campaign that is not a sales catalog one; RTA narrows the app kinds', async () => {
  const mini = campaignRow({catalog_type: 'MINI_SERIES'});
  await assert.rejects(
    fill(webGroup(noCatalogIds), {
      catalogs: [attachedCatalog('7100', '7200', 'Shop')],
      types: {7100: 'ECOM'},
      row: mini,
    }),
    x => assertRefused(x, 'RESOURCE_SCOPE_REQUIRED'),
    'an ECOM catalog is no candidate for a MINI_SERIES campaign',
  );
  const ok = await fill(webGroup(noCatalogIds), {
    catalogs: [attachedCatalog('7103', '7200', 'Series')],
    types: {7103: 'MINI_SERIES'},
    row: mini,
  }).catch(x => x);
  assert.equal(ok.p?.body.catalog_id, '7103');
  reviewNo(
    webGroup({}),
    mini,
    [catalogState({catalog_type: 'ECOM'})],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'catalog_id',
  );
  const other = await fill(webGroup(noCatalogIds), {
    catalogs: [attachedCatalog('7100', '7200', 'Shop')],
    types: {7100: 'ECOM'},
    row: campaignRow({
      objective_type: 'APP_PROMOTION',
      sales_destination: undefined,
      app_promotion_type: 'APP_INSTALL',
    }),
  });
  assert.equal(other.p.body.catalog_id, undefined);
  const app = campaignRow({sales_destination: 'APP', catalog_type: 'TRAVEL_ENTERTAINMENT', rta_id: '5001'});
  reviewNo(
    appGroup({}),
    app,
    [appsState, catalogState({catalog_type: 'HOTEL'})],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'catalog_id',
  );
});
test('S3-2: a catalog shape error and a targeting error are reported together', () => {
  const body = webGroup({
    catalog_authorized_bc_id: undefined,
    targeting_spec: {location_ids: ['6252001'], interest_category_ids: ['1']},
    targeting_optimization_mode: 'AUTOMATIC',
  });
  assert.throws(
    () => assertTiktokSmartPlusAdgroup(groupPlan(body), body),
    e =>
      assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') &&
      fieldsOf(e).includes('catalog_authorized_bc_id') &&
      fieldsOf(e).includes('targeting_spec/interest_category_ids'),
  );
});
test('S3-3: a Sales to an app ad group in automatic mode takes the page’s list: audiences and gender, no operating systems', () => {
  const spec = extra => ({location_ids: ['6252001'], app_targeting_type: 'PROSPECT', ...extra});
  groupOk(
    appGroup({
      targeting_spec: spec({
        gender: 'GENDER_FEMALE',
        excluded_audience_ids: ['5'],
        audience_ids: ['6'],
        languages: ['en'],
        spc_audience_age: 'OVER_EIGHTEEN',
      }),
    }),
  );
  groupNo(appGroup({targeting_spec: spec({operating_systems: ['ANDROID']})}), 'targeting_spec/operating_systems');
});
test('S3-4: product_ids or sku_ids follow the catalog’s is_multi_country; S3-6: the catalog’s own Business Center must be the ad group’s', () => {
  const sku = catalogAd({product_specific_type: 'CUSTOMIZED_PRODUCTS', sku_ids: ['s1']}),
    ids = catalogAd({product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['p1']});
  const multi = catalogState({is_multi_country: true}),
    single = catalogState({is_multi_country: false});
  prerequisitesOk(sku, stateOf({catalog: multi}));
  prerequisitesOk(ids, stateOf({catalog: single}));
  prerequisitesNo(ids, stateOf({catalog: multi}), 'INVALID_TIKTOK_SMART_PLUS_AD', 'ad_configuration.product_ids');
  prerequisitesNo(sku, stateOf({catalog: single}), 'INVALID_TIKTOK_SMART_PLUS_AD', 'ad_configuration.sku_ids');
  prerequisitesOk(sku, stateOf({catalog: catalogState({})}));
  prerequisitesNo(catalogAd({}), stateOf({catalog: catalogState({bc_id: '7999'})}), 'STATE_TARGET_MISMATCH');
  reviewNo(webGroup({}), campaignRow(), [catalogState({bc_id: '7999'})], 'STATE_TARGET_MISMATCH');
  assert.ok(reviewGroup(webGroup({}), campaignRow(), catalogState({bc_id: '7200'})));
});
test('S3-5: CAROUSEL_LABEL cards, INSTALL with the ACTIVE event on a catalog app ad group; the generic message says not built', () => {
  adOk(catalogAd({product_info_enabled: 'CATALOG', product_info: {product_card_type: ['CAROUSEL_LABEL']}}));
  groupOk(
    appGroup({
      optimization_goal: 'INSTALL',
      optimization_event: 'ACTIVE',
      billing_event: 'OCPM',
      targeting_spec: {location_ids: ['6252001']},
    }),
  );
  groupNo(
    appGroup({
      optimization_goal: 'INSTALL',
      optimization_event: 'PURCHASE',
      billing_event: 'OCPM',
      targeting_spec: {location_ids: ['6252001']},
    }),
    'optimization_event',
  );
  groupNo(
    appGroup({
      catalog_id: undefined,
      catalog_authorized_bc_id: undefined,
      optimization_goal: 'INSTALL',
      optimization_event: 'ACTIVE',
      billing_event: 'OCPM',
      targeting_spec: {location_ids: ['6252001']},
    }),
    'optimization_event',
  );
  assert.throws(
    () =>
      tiktokSmartPlusAdPrerequisites(
        adCall(catalogAd({product_info_enabled: 'CATALOG'})),
        stateOf({row: campaignRow({catalog_type: 'GENERIC'}), catalog: catalogState({catalog_type: 'GENERIC'})}),
      ),
    e => /not built/.test(e.message),
  );
});
test('S4: a deeplink’s parameters are compared as written (an encoded value is no mismatch)', () => {
  const group = adgroupRow({promotion_type: 'APP_ANDROID', optimization_goal: 'CLICK'}),
    row = campaignRow({sales_destination: 'APP'}),
    app = ac =>
      catalogAd(ac, {
        landing_page_url_list: undefined,
        deeplink_list: [{deeplink: 'myapp://item?q=a%20b&id=1', deeplink_type: 'DEFERRED_DEEPLINK'}],
      });
  prerequisitesOk(
    app({
      deeplink_utm_params: [
        {key: 'q', value: 'a%20b'},
        {key: 'id', value: '1'},
      ],
    }),
    stateOf({group, row}),
  );
});
