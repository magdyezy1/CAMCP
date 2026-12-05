import test from 'node:test';
import assert from 'node:assert/strict';
import {assertTiktokSmartPlusCampaign, tiktokSmartPlusCampaignImpact} from '../dist/src/tiktok-smart-plus-campaigns.js';
import {assertTiktokSmartPlusAdgroup, tiktokSmartPlusAdgroupImpact} from '../dist/src/tiktok-smart-plus-adgroups.js';
import {assertTiktokSmartPlusAd} from '../dist/src/tiktok-smart-plus-ads.js';
import {catalogAdImpact, catalogAdPrerequisites, catalogAdgroupCheck} from '../dist/src/tiktok-smart-plus-catalog.js';
import {tiktokCatalogReadSpecs} from '../dist/src/tiktok-catalog-sets.js';
import {resolveTiktokAttached} from '../dist/src/tiktok-attached.js';
import {assertRefused} from './helpers/assert-refused.mjs';

// r25-smartplus-catalog-rest: lead generic catalogs, the mini series ad, the approved counts of the catalog overview, the product set read by its ID and the
// violation sets of the catalog rules. Pages read 2026-12-05 (JSON endpoint): create-upgraded-smart-lead-generic-catalog-ads,
// create-upgraded-smart-mini-series-catalog-ads, get-the-overview-of-a-catalog, get-product-sets, create-an-upgraded-smart-campaign. Every ID is synthetic.
const tt = '7000000000000000003';
const plan = {gateway: 'tiktok_native_action', accountId: tt};
const fieldsOf = e =>
  Array.isArray(e.details?.violations) ? e.details.violations.map(v => v.field) : [e.details?.field];

// ---------- the reads ----------
test('the catalog reads of a catalog ad: the catalog, the product set by its ID, and the overview; the family’s own set read keeps its query', () => {
  const reads = tiktokCatalogReadSpecs('7200', '7100', '81', true);
  assert.deepEqual(
    reads.map(r => [r.path, r.kit.role]),
    [
      ['/v1.3/catalog/get/', 'smart_catalog'],
      ['/v1.3/catalog/set/get/', 'smart_set'],
      ['/v1.3/catalog/overview/', 'overview'],
    ],
  );
  assert.equal(reads[1].query.product_set_id, '81');
  assert.equal(reads[1].query.return_product_count, false);
  assert.deepEqual(reads[2].query, {bc_id: '7200', catalog_id: '7100'});
  assert.equal(reads[2].action, 'tiktok_catalog_overview_get');
  // without a product set and without the overview, only the catalog (an ad group's read)
  assert.deepEqual(
    tiktokCatalogReadSpecs('7200', '7100').map(r => r.kit.role),
    ['smart_catalog'],
  );
});

// ---------- lead generic campaigns ----------
const campaign = extra => ({
  advertiser_id: tt,
  request_id: '1234567890123461',
  operation_status: 'DISABLE',
  campaign_name: 'Synthetic lead catalog campaign',
  budget_optimize_on: false,
  budget_mode: 'BUDGET_MODE_INFINITE',
  objective_type: 'LEAD_GENERATION',
  catalog_enabled: true,
  catalog_type: 'GENERIC',
  ...extra,
});
const campaignNo = (body, field) =>
  assert.throws(
    () => assertTiktokSmartPlusCampaign(plan, body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN') && fieldsOf(e).includes(field),
  );
test('lead generic campaign: LEAD_GENERATION with catalog_type GENERIC, no other type, no Search, no iOS 14', () => {
  assert.doesNotThrow(() => assertTiktokSmartPlusCampaign(plan, campaign({})));
  campaignNo(campaign({catalog_type: 'ECOMMERCE'}), 'catalog_type');
  campaignNo(campaign({catalog_type: undefined}), 'catalog_type');
  campaignNo(campaign({is_search_campaign: true}), 'is_search_campaign');
  campaignNo(campaign({campaign_type: 'IOS14_CAMPAIGN', app_id: '778'}), 'campaign_type');
  // a lead campaign has no sales destination: it is not given one to carry a catalog
  campaignNo(campaign({sales_destination: 'WEBSITE'}), 'sales_destination');
  const review = tiktokSmartPlusCampaignImpact({...plan, body: campaign({})}, []);
  assert.match(review.effect, /lead generation catalog campaign/);
  assert.equal(review.campaign.catalog.catalog_type, 'GENERIC');
});
test('catalog campaign rules are a violation set: every broken rule, the dependent ones only when what they read held', () => {
  assert.throws(
    () =>
      assertTiktokSmartPlusCampaign(
        plan,
        campaign({catalog_type: 'ECOMMERCE', is_search_campaign: true, campaign_type: 'IOS14_CAMPAIGN', app_id: '778'}),
      ),
    e => {
      assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN');
      const fields = fieldsOf(e);
      for (const f of ['is_search_campaign', 'campaign_type', 'catalog_type']) assert.ok(fields.includes(f), f);
      return true;
    },
  );
  // catalog_enabled that is no boolean: the rules that read it do not run
  assert.throws(
    () => assertTiktokSmartPlusCampaign(plan, campaign({catalog_enabled: 'yes', catalog_type: 'ECOMMERCE'})),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN') && !fieldsOf(e).includes('catalog_type'),
  );
  // an objective that is no campaign objective: its catalog_type rule does not run (r25-smartplus-catalog-3b: APP_PROMOTION is a catalog objective now)
  assert.throws(
    () =>
      assertTiktokSmartPlusCampaign(
        plan,
        campaign({objective_type: 'NOT_AN_OBJECTIVE', app_promotion_type: 'APP_INSTALL', catalog_type: 'ECOMMERCE'}),
      ),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN') && !fieldsOf(e).includes('catalog_type'),
  );
});

// ---------- lead generic ad groups ----------
const groupPlan = body => ({
  gateway: 'tiktok_native_action',
  accountId: tt,
  method: 'POST',
  path: '/v1.3/smart_plus/adgroup/create/',
  body,
});
const leadGroup = extra => ({
  advertiser_id: tt,
  request_id: '820200300400',
  campaign_id: '85',
  operation_status: 'DISABLE',
  adgroup_name: 'Synthetic lead generic group',
  promotion_type: 'LEAD_GENERATION',
  promotion_target_type: 'INSTANT_PAGE',
  optimization_goal: 'LEAD_GENERATION',
  bid_type: 'BID_TYPE_CUSTOM',
  conversion_bid_price: 12.5,
  billing_event: 'OCPM',
  targeting_optimization_mode: 'AUTOMATIC',
  targeting_spec: {location_ids: ['1562822'], spc_audience_age: 'OVER_EIGHTEEN'},
  schedule_type: 'SCHEDULE_FROM_NOW',
  schedule_start_time: '2026-10-01 00:00:00',
  placement_type: 'PLACEMENT_TYPE_NORMAL',
  // the guide's own placement (review S3-6, 2026-12-05); another one is sent with a note (tests/smartplus-catalog-3a.test.mjs)
  placements: ['PLACEMENT_TIKTOK'],
  catalog_id: '7100',
  catalog_authorized_bc_id: '7200',
  ...extra,
});
const groupNo = (body, field) =>
  assert.throws(
    () => assertTiktokSmartPlusAdgroup(groupPlan(body), body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') && fieldsOf(e).includes(field),
  );
test('lead generic ad group: an Instant Form, Website or Direct Message ad group takes the catalog and its Business Center together', () => {
  assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(groupPlan(leadGroup({})), leadGroup({})));
  const plain = leadGroup({catalog_id: undefined, catalog_authorized_bc_id: undefined});
  assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(groupPlan(plain), plain));
  groupNo(leadGroup({catalog_authorized_bc_id: undefined}), 'catalog_authorized_bc_id');
  groupNo(leadGroup({catalog_id: undefined}), 'catalog_id');
  // the guide also documents a catalog for the Website and TikTok Direct Message ad groups: they are sent, never refused for the catalog (AMCP's gap is the ads)
  const website = leadGroup({
    promotion_target_type: 'EXTERNAL_WEBSITE',
    optimization_goal: 'CONVERT',
    pixel_id: '7001',
    optimization_event: 'FORM',
  });
  const dm = leadGroup({
    promotion_type: 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE',
    promotion_target_type: undefined,
    optimization_goal: 'CLICK',
    bid_type: 'BID_TYPE_NO_BID',
    conversion_bid_price: undefined,
    billing_event: 'CPC',
  });
  for (const body of [website, dm]) {
    assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(groupPlan(body), body), body.promotion_type);
    const check = catalogAdgroupCheck(body, leadRow(), [catalogState()], (field, message) => {
      throw new Error(field + ': ' + message);
    });
    // r25-smartplus-catalog-3a: the ads of these ad groups are built, so the review no longer says they are not
    assert.equal(check.catalog_ads, undefined);
  }
  assert.equal(
    catalogAdgroupCheck(leadGroup({}), leadRow(), [catalogState()], () => assert.fail('refused')).catalog_ads,
    undefined,
  );
});
const leadWebsite = extra =>
  leadGroup({
    promotion_target_type: 'EXTERNAL_WEBSITE',
    optimization_goal: 'CONVERT',
    pixel_id: '7001',
    optimization_event: 'FORM',
    ...extra,
  });
const leadWebsiteClick = extra =>
  leadWebsite({
    optimization_goal: 'CLICK',
    pixel_id: undefined,
    optimization_event: undefined,
    bid_type: 'BID_TYPE_NO_BID',
    conversion_bid_price: undefined,
    billing_event: 'CPC',
    ...extra,
  });
const leadDm = extra =>
  leadGroup({
    promotion_type: 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE',
    promotion_target_type: undefined,
    optimization_goal: 'CLICK',
    bid_type: 'BID_TYPE_NO_BID',
    conversion_bid_price: undefined,
    billing_event: 'CPC',
    ...extra,
  });
test('a lead generic Website ad group with a catalog takes CLICK (CPC, no pixel, no event) as well as CONVERT; without a catalog CLICK stays refused (review R1)', () => {
  const ok = body =>
    assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(groupPlan(body), body), JSON.stringify(body));
  ok(leadWebsite({}));
  ok(leadWebsiteClick({}));
  groupNo(leadWebsiteClick({pixel_id: '7001'}), 'pixel_id');
  groupNo(leadWebsiteClick({optimization_event: 'FORM'}), 'optimization_event');
  groupNo(leadWebsiteClick({billing_event: 'OCPM'}), 'billing_event');
  groupNo(leadWebsiteClick({catalog_id: undefined, catalog_authorized_bc_id: undefined}), 'optimization_goal');
});
const leadRow = extra => ({
  campaign_id: '85',
  objective_type: 'LEAD_GENERATION',
  catalog_enabled: true,
  catalog_type: 'GENERIC',
  is_search_campaign: false,
  budget_optimize_on: true,
  budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
  budget: 300,
  ...extra,
});
const catalogState = extra => ({
  catalog: {present: true, name: 'Synthetic catalog', catalog_type: 'GENERIC', ...extra},
});
const reviewGroup = (body, row = leadRow(), ...rest) =>
  tiktokSmartPlusAdgroupImpact(groupPlan(body), [{data: {list: [row]}}, ...rest]);
const reviewNo = (body, row, rest, code, field) =>
  assert.throws(
    () => reviewGroup(body, row, ...rest),
    e => assertRefused(e, code) && (field === undefined || e.details.field === field),
  );
test('lead generic ad group review: the campaign and the catalog read just now must agree; the review names the catalog', () => {
  const r = reviewGroup(leadGroup({}), leadRow(), catalogState());
  assert.equal(r.adgroup.catalog.catalog_id, '7100');
  assert.equal(r.adgroup.catalog.destination, 'LEAD');
  assert.equal(r.adgroup.catalog.catalog_type, 'GENERIC');
  // the catalog is of the campaign's kind: an e-commerce catalog is not a generic one
  reviewNo(
    leadGroup({}),
    leadRow(),
    [catalogState({catalog_type: 'ECOM'})],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'catalog_id',
  );
  // a catalog campaign's ad group names its catalog; a campaign without one takes none
  reviewNo(
    leadGroup({catalog_id: undefined, catalog_authorized_bc_id: undefined}),
    leadRow(),
    [],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'catalog_id',
  );
  reviewNo(
    leadGroup({}),
    leadRow({catalog_enabled: false, catalog_type: undefined}),
    [catalogState()],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'catalog_id',
  );
  // a lead catalog campaign takes no other lead ad group, and no sales catalog type
  reviewNo(
    leadGroup({}),
    leadRow({catalog_type: 'ECOMMERCE'}),
    [catalogState({catalog_type: 'ECOM'})],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'campaign_id',
  );
  reviewNo(
    leadGroup({}),
    leadRow({is_search_campaign: true}),
    [catalogState()],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'campaign_id',
  );
  // the catalog was not read, or is another Business Center's
  reviewNo(leadGroup({}), leadRow(), [], 'STATE_READ_FAILED');
  reviewNo(leadGroup({}), leadRow(), [catalogState({present: false})], 'STATE_TARGET_MISMATCH');
});

// ---------- the discovery of the catalog of a lead generic ad group ----------
const attachedCatalog = (id, container, name) => ({id, container, name, proof: '/v1.3/bc/asset/get/'});
const stageOf = ({catalogs = [], row = leadRow(), types = {}}) => ({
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
          : {};
    return {status: 200, headers: {}, data: {code: 0, message: 'OK', data}};
  },
  callWith: (field, value) => ({field, value, tool: 'tiktok_native_action', arguments: {payload: {[field]: value}}}),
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
const createPlan = body => ({
  gateway: 'tiktok_native_action',
  accountId: tt,
  action: 'tiktok_smart_plus_create',
  method: 'POST',
  path: '/v1.3/smart_plus/adgroup/create/',
  query: {},
  body,
  headers: {},
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  evidence: 'synthetic',
  warnings: [],
});
test('lead generic ad group fill: the one GENERIC catalog is filled, several are a choice, a typed catalog is untouched', async () => {
  const none = {catalog_id: undefined, catalog_authorized_bc_id: undefined};
  const one = createPlan(leadGroup(none));
  const said = await resolveTiktokAttached(
    one,
    stageOf({catalogs: [attachedCatalog('7100', '7200', 'Leads')], types: {7100: 'GENERIC'}}),
  );
  assert.equal(one.body.catalog_id, '7100');
  assert.equal(one.body.catalog_authorized_bc_id, '7200');
  assert.match(said.message, /TikTok catalog 7100, found automatically/);
  // an e-commerce catalog is no candidate of a lead generic campaign
  await assert.rejects(
    resolveTiktokAttached(
      createPlan(leadGroup(none)),
      stageOf({catalogs: [attachedCatalog('7101', '7200', 'Shop')], types: {7101: 'ECOM'}}),
    ),
    e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
  );
  await assert.rejects(
    resolveTiktokAttached(
      createPlan(leadGroup(none)),
      stageOf({
        catalogs: [attachedCatalog('7100', '7200', 'Leads'), attachedCatalog('7102', '7201', 'More leads')],
        types: {7100: 'GENERIC', 7102: 'GENERIC'},
      }),
    ),
    e => assertRefused(e, 'TIKTOK_CATALOG_CHOICE_REQUIRED'),
  );
  // a typed catalog is never replaced; a lead ad group of a campaign without a catalog is left alone
  const typed = createPlan(leadGroup({}));
  assert.equal(
    await resolveTiktokAttached(
      typed,
      stageOf({catalogs: [attachedCatalog('7102', '7201', 'More leads')], types: {7102: 'GENERIC'}}),
    ),
    undefined,
  );
  assert.equal(typed.body.catalog_id, '7100');
  const plainRow = leadRow({catalog_enabled: false, catalog_type: undefined});
  const plain = createPlan(leadGroup(none));
  assert.equal(
    await resolveTiktokAttached(
      plain,
      stageOf({catalogs: [attachedCatalog('7100', '7200', 'Leads')], types: {7100: 'GENERIC'}, row: plainRow}),
    ),
    undefined,
  );
  assert.equal(plain.body.catalog_id, undefined);
});

test('the catalog of a lead generic Website and Direct Message ad group is found as for Instant Form: one is filled, several are a choice, a typed one is untouched, an e-commerce catalog is no candidate (review R2)', async () => {
  const none = {catalog_id: undefined, catalog_authorized_bc_id: undefined};
  const generic = {catalogs: [attachedCatalog('7100', '7200', 'Leads')], types: {7100: 'GENERIC'}};
  for (const [name, make] of [
    ['website', leadWebsite],
    ['website click', leadWebsiteClick],
    ['direct message', leadDm],
  ]) {
    const one = createPlan(make(none));
    const said = await resolveTiktokAttached(one, stageOf(generic));
    assert.equal(one.body.catalog_id, '7100', name);
    assert.equal(one.body.catalog_authorized_bc_id, '7200', name);
    assert.match(said.message, /TikTok catalog 7100, found automatically/, name);
    await assert.rejects(
      resolveTiktokAttached(
        createPlan(make(none)),
        stageOf({
          catalogs: [attachedCatalog('7100', '7200', 'Leads'), attachedCatalog('7102', '7201', 'More leads')],
          types: {7100: 'GENERIC', 7102: 'GENERIC'},
        }),
      ),
      e => assertRefused(e, 'TIKTOK_CATALOG_CHOICE_REQUIRED'),
      name,
    );
    const typed = createPlan(make({}));
    assert.equal(await resolveTiktokAttached(typed, stageOf(generic)), undefined, name);
    assert.equal(typed.body.catalog_id, '7100', name);
    // an e-commerce catalog is no candidate, as for Instant Form (the failed-read case is the shared fill's, tested above)
    await assert.rejects(
      resolveTiktokAttached(
        createPlan(make(none)),
        stageOf({catalogs: [attachedCatalog('7101', '7200', 'Shop')], types: {7101: 'ECOM'}}),
      ),
      e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
      name,
    );
  }
});
test('a catalog on a phone, instant messaging or multi destination lead ad group is sent with a warning, never refused, and its catalog is not found for it (review R3)', async () => {
  const body = extra =>
    leadGroup({
      promotion_target_type: undefined,
      optimization_goal: 'CLICK',
      bid_type: 'BID_TYPE_NO_BID',
      conversion_bid_price: undefined,
      billing_event: 'CPC',
      ...extra,
    });
  const phone = body({promotion_type: 'LEAD_GEN_CLICK_TO_CALL'});
  assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(groupPlan(phone), phone));
  const check = catalogAdgroupCheck(phone, leadRow(), [catalogState()], () => assert.fail('refused'));
  assert.match(check.catalog_warning, /documents a catalog only for Instant Form, Website and TikTok Direct Message/);
  assert.equal(check.catalog_ads, undefined);
  for (const documented of [leadGroup({}), leadWebsite({}), leadDm({})])
    assert.equal(
      catalogAdgroupCheck(documented, leadRow(), [catalogState()], () => assert.fail('refused')).catalog_warning,
      undefined,
    );
  // not found for it, and, since r25-smartplus-catalog-3a (review S3, owner: never refuse what the platform accepts), sent with the same warning instead of refused
  const without = body({
    promotion_type: 'LEAD_GEN_CLICK_TO_CALL',
    catalog_id: undefined,
    catalog_authorized_bc_id: undefined,
  });
  const unnamed = catalogAdgroupCheck(without, leadRow(), [], () => assert.fail('refused'));
  assert.match(unnamed.catalog_warning, /documents a catalog only for Instant Form, Website and TikTok Direct Message/);
  assert.match(unnamed.catalog_warning, /does not find one for this destination/);
  const plan = createPlan(without);
  assert.equal(
    await resolveTiktokAttached(
      plan,
      stageOf({catalogs: [attachedCatalog('7100', '7200', 'Leads')], types: {7100: 'GENERIC'}}),
    ),
    undefined,
  );
  assert.equal(plan.body.catalog_id, undefined);
});

// ---------- the ads: lead generic, mini series, approved counts ----------
const group = extra => ({
  adgroup_id: '88',
  campaign_id: '85',
  promotion_type: 'LEAD_GENERATION',
  promotion_target_type: 'INSTANT_PAGE',
  optimization_goal: 'LEAD_GENERATION',
  catalog_id: '7100',
  catalog_authorized_bc_id: '7200',
  ...extra,
});
const webGroup = extra =>
  group({promotion_type: 'WEBSITE', promotion_target_type: undefined, optimization_goal: 'CLICK', ...extra});
const invalid = (field, message) => {
  throw Object.assign(new Error(message), {field});
};
const prereq = ({ac = {}, g = group(), row = leadRow(), state = [catalogState()], extra = {}}) =>
  catalogAdPrerequisites({adgroup_id: '88', ad_configuration: ac, ...extra}, g, row, state, [], invalid);
const prereqNo = (args, field) =>
  assert.throws(
    () => prereq(args),
    e => e.field === field,
    JSON.stringify(args.ac),
  );
test('lead generic ad: posts or uploads bound to the catalog; catalog creatives name their identity in the carousel (r25-smartplus-catalog-3a)', () => {
  assert.doesNotThrow(() => prereq({ac: {product_specific_type: 'ALL', catalog_creative_toggle: false}}));
  assert.doesNotThrow(() => prereq({ac: {product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['p1', 'p2']}}));
  // toggle true with a sales-shaped creative list (no identity in the carousel) is not a lead generic creative: refused as the wrong kind
  prereqNo({ac: {product_specific_type: 'ALL', catalog_creative_toggle: true}}, 'creative_list');
  prereqNo({ac: {}}, 'ad_configuration.product_specific_type');
  // the campaign must be a lead generic one: a sales campaign's lead group, or a Search one, is not
  prereqNo({ac: {product_specific_type: 'ALL'}, row: leadRow({catalog_type: 'ECOMMERCE'})}, 'adgroup_id');
  prereqNo({ac: {product_specific_type: 'ALL'}, row: leadRow({is_search_campaign: true})}, 'adgroup_id');
  prereqNo({ac: {product_specific_type: 'ALL'}, row: leadRow({objective_type: 'WEB_CONVERSIONS'})}, 'adgroup_id');
  // a lead ad has no deeplink
  prereqNo(
    {ac: {product_specific_type: 'ALL'}, extra: {deeplink_list: [{deeplink_type: 'NORMAL', deeplink: 'app://x'}]}},
    'deeplink_list',
  );
});
const miniRow = extra =>
  leadRow({
    objective_type: 'WEB_CONVERSIONS',
    sales_destination: 'WEBSITE',
    catalog_type: 'MINI_SERIES',
    ...extra,
  });
test('mini series catalog ad: one series, product_specific_type CUSTOMIZED_PRODUCTS with exactly one product in product_ids', () => {
  const state = [catalogState({catalog_type: 'MINI_SERIES', is_multi_country: false})];
  const ok = ac => assert.doesNotThrow(() => prereq({ac, g: webGroup(), row: miniRow(), state}), JSON.stringify(ac));
  const no = ac => prereqNo({ac, g: webGroup(), row: miniRow(), state}, 'ad_configuration.product_specific_type');
  ok({product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['s1']});
  no({product_specific_type: 'ALL'});
  no({product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['s1', 's2']});
  // sku_ids are the multi-country catalogs' (mini series use product_ids): with no is_multi_country read, the one-series rule refuses them
  prereqNo(
    {
      ac: {product_specific_type: 'CUSTOMIZED_PRODUCTS', sku_ids: ['s1']},
      g: webGroup(),
      row: miniRow(),
      state: [catalogState({catalog_type: 'MINI_SERIES'})],
    },
    'ad_configuration.product_specific_type',
  );
  // a multi-country mini series catalog uses product_ids too
  assert.throws(
    () =>
      prereq({
        ac: {product_specific_type: 'CUSTOMIZED_PRODUCTS', sku_ids: ['s1']},
        g: webGroup(),
        row: miniRow(),
        state: [catalogState({catalog_type: 'MINI_SERIES', is_multi_country: true})],
      }),
    e => e.field === 'ad_configuration.sku_ids',
  );
  // an e-commerce catalog ad is as it was
  assert.doesNotThrow(() =>
    prereq({
      ac: {product_specific_type: 'ALL'},
      g: webGroup(),
      row: leadRow({objective_type: 'WEB_CONVERSIONS', sales_destination: 'WEBSITE', catalog_type: 'ECOMMERCE'}),
      state: [catalogState({catalog_type: 'ECOM'})],
    }),
  );
});
const ecommerceRow = leadRow({
  objective_type: 'WEB_CONVERSIONS',
  sales_destination: 'WEBSITE',
  catalog_type: 'ECOMMERCE',
});
const overview = approved => ({
  catalog_counts_read_now: {known: approved !== undefined, approved: approved ?? null, rejected: 0, processing: 2},
});
const identity = {
  identity_info: {
    identity_id: 'idn-1',
    identity_type: 'BC_AUTH_TT',
    identity_authorized_bc_id: '7000',
    available_status: 'AVAILABLE',
  },
};
const collage = {
  catalog_creative_toggle: true,
  product_specific_type: 'ALL',
  identity_type: 'BC_AUTH_TT',
  identity_id: 'idn-1',
  identity_authorized_bc_id: '7000',
  catalog_creative_info: {catalog_media_settings: ['IMAGE'], catalog_carousel_settings: ['COLLAGE_CAROUSEL']},
};
const withCounts = approved => [catalogState({catalog_type: 'ECOM'}), overview(approved)];
const collageCall = approved =>
  catalogAdPrerequisites(
    {adgroup_id: '88', ad_configuration: collage},
    webGroup(),
    ecommerceRow,
    withCounts(approved),
    [identity],
    invalid,
  );
test('approved products: COLLAGE_CAROUSEL needs eight, shown before the ad is created; a count TikTok does not give refuses nothing', () => {
  assert.throws(
    () => collageCall(7),
    e => e.field === 'ad_configuration.catalog_creative_info.catalog_carousel_settings' && /has 7/.test(e.message),
  );
  assert.doesNotThrow(() => collageCall(8));
  assert.doesNotThrow(() => collageCall(undefined), 'no count, no refusal');
  // only the one-element list is the documented error: a mixed list with fewer than eight is not refused (review S2-1)
  const mixed = {
    ...collage,
    catalog_creative_info: {
      catalog_media_settings: ['IMAGE'],
      catalog_carousel_settings: ['IMAGE_CAROUSEL', 'COLLAGE_CAROUSEL'],
    },
  };
  assert.doesNotThrow(() =>
    catalogAdPrerequisites(
      {adgroup_id: '88', ad_configuration: mixed},
      webGroup(),
      ecommerceRow,
      withCounts(5),
      [identity],
      invalid,
    ),
  );
  // the review
  const review = approved =>
    catalogAdImpact({ad_configuration: collage}, webGroup(), withCounts(approved)).catalog_ad.approved_products;
  assert.deepEqual(review(12), {approved: 12, rejected: 0, processing: 2});
  assert.match(review(undefined), /not known/);
  const collageNote = approved =>
    catalogAdImpact({ad_configuration: collage}, webGroup(), withCounts(approved)).catalog_collage;
  assert.match(collageNote(12), /has 12/);
  assert.match(collageNote(undefined), /no count/);
  // the carousel's two products: said, not refused
  const carousel = {...collage, catalog_creative_info: {catalog_media_settings: ['IMAGE']}};
  assert.match(
    catalogAdImpact({ad_configuration: carousel}, webGroup(), withCounts(1)).catalog_carousel_count,
    /at least two approved products.*has 1|this catalog has 1/,
  );
  assert.equal(
    catalogAdImpact({ad_configuration: carousel}, webGroup(), withCounts(2)).catalog_carousel_count,
    undefined,
  );
});

// ---------- the ad's violation sets ----------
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
const adFields = body => {
  try {
    assertTiktokSmartPlusAd(adCall(body), body);
  } catch (e) {
    assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_AD');
    return fieldsOf(e);
  }
  return assert.fail('a refusal was expected');
};
test('the identity of catalog creatives: each field is a rule, the Business Center rule runs only when the identity type held', () => {
  // CUSTOMIZED_USER is the website and app guide's own identity (r25-smartplus-catalog-4), so the failing type here is one TikTok has no such value for
  const both = adFields(catalogAd({identity_type: 'NOT_A_TYPE', identity_id: 5}));
  assert.ok(both.includes('ad_configuration.identity_type'));
  assert.ok(both.includes('ad_configuration.identity_id'));
  assert.ok(!both.includes('ad_configuration.identity_authorized_bc_id'), 'reads the type that failed');
  // the type held: the Business Center rule runs beside the ID rule
  const all = adFields(catalogAd({identity_id: 5, identity_authorized_bc_id: 'x'}));
  assert.ok(all.includes('ad_configuration.identity_id'));
  assert.ok(all.includes('ad_configuration.identity_authorized_bc_id'));
  // the old first refusal is the type
  assert.equal(adFields(catalogAd({identity_type: 'NOT_A_TYPE', identity_id: 5}))[0], 'ad_configuration.identity_type');
});
test('catalog_creative_info: its rules are listed together; the template and carousel rules run only when the media settings held', () => {
  const media = adFields(
    catalogAd({
      catalog_creative_info: {
        catalog_media_settings: ['BAD'],
        catalog_template_video_id: 't1',
        catalog_carousel_settings: ['IMAGE_CAROUSEL'],
      },
    }),
  );
  assert.ok(media.includes('ad_configuration.catalog_creative_info.catalog_media_settings'));
  assert.ok(!media.includes('ad_configuration.catalog_creative_info.catalog_template_video_id'));
  assert.ok(!media.includes('ad_configuration.catalog_creative_info.catalog_carousel_settings'));
  const both = adFields(
    catalogAd({
      catalog_creative_info: {
        catalog_media_settings: ['VIDEO'],
        catalog_template_video_id: 't1',
        catalog_carousel_settings: ['IMAGE_CAROUSEL'],
      },
    }),
  );
  assert.ok(both.includes('ad_configuration.catalog_creative_info.catalog_template_video_id'));
  assert.ok(both.includes('ad_configuration.catalog_creative_info.catalog_carousel_settings'));
  // a catalog_creative_info that is no object: only the shape rule, and it is not a crash
  const shape = adFields(catalogAd({catalog_creative_info: 'x'}));
  assert.ok(shape.includes('ad_configuration.catalog_creative_info'));
  // the media settings of a generic catalog are verified against the guides: all three are accepted
  assert.doesNotThrow(() => {
    const body = catalogAd({catalog_creative_info: {catalog_media_settings: ['VIDEO', 'IMAGE', 'TEMPLATE_VIDEO']}});
    assertTiktokSmartPlusAd(adCall(body), body);
  });
});
