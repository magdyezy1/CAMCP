import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {bindTiktokCatalog} from '../dist/src/tiktok-catalog-scope.js';
import {assertRefused} from './helpers/assert-refused.mjs';

// r25-smartplus-catalog, review S2-4: a catalog ad group and a catalog ad go through the real service (prepare and execute), so that the catalog family's own
// read, its scope check, its assignment re-read and its projection are all exercised. Every ID is synthetic.
const TIKTOK = '41414141-4141-4414-8414-414141414141',
  gateway = 'tiktok_native_action',
  account = '123',
  bc = '7200',
  catalog = '7100';
const actor = {tenantId: 'tiktok-catalog-service', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  key = Buffer.alloc(32, 82).toString('base64');
const connection = {
  id: TIKTOK,
  tenantId: actor.tenantId,
  gateway,
  accounts: [account],
  writeAccounts: [account],
  enabled: true,
  label: 'Synthetic TikTok',
  scopes: [],
};
const group = extra => ({
  request_id: '810200300777',
  campaign_id: '90',
  operation_status: 'DISABLE',
  adgroup_name: 'Synthetic catalog group',
  promotion_type: 'WEBSITE',
  optimization_goal: 'CLICK',
  bid_type: 'BID_TYPE_NO_BID',
  billing_event: 'CPC',
  catalog_id: catalog,
  catalog_authorized_bc_id: bc,
  targeting_optimization_mode: 'AUTOMATIC',
  targeting_spec: {location_ids: ['102358'], spc_audience_age: 'OVER_EIGHTEEN', languages: ['ar']},
  schedule_type: 'SCHEDULE_FROM_NOW',
  schedule_start_time: '2026-12-10 00:00:00',
  ...extra,
});
const adBody = (ac = {}, extra = {}) => ({
  adgroup_id: '9100',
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
function fixture({bind = 'administrator', sets = [{product_set_id: '81', product_set_name: 'Sale'}]} = {}) {
  const store = new Store(':memory:', key);
  store.putConnection(owner, connection, {accessToken: 'synthetic'});
  if (bind)
    bindTiktokCatalog(
      store,
      {userId: 'admin'},
      connection,
      {account_id: account, bc_id: bc, catalog_id: catalog},
      bind,
    );
  const state = {assigned: true, sets, catalogBc: bc},
    requests = [],
    writes = [],
    ads = new Map(),
    groups = new Map([
      [
        '9100',
        {
          adgroup_id: '9100',
          campaign_id: '90',
          promotion_type: 'WEBSITE',
          optimization_goal: 'CLICK',
          catalog_id: catalog,
          catalog_authorized_bc_id: bc,
          placement_type: 'PLACEMENT_TYPE_AUTOMATIC',
          operation_status: 'DISABLE',
        },
      ],
    ]);
  const campaignRow = {
    campaign_id: '90',
    operation_status: 'DISABLE',
    objective_type: 'WEB_CONVERSIONS',
    sales_destination: 'WEBSITE',
    catalog_enabled: true,
    catalog_type: 'ECOMMERCE',
    budget_optimize_on: true,
    budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
    budget: 100,
  };
  let n = 0;
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const page = list => ({list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const url = new URL(String(raw)),
      path = url.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET',
      q = k => url.searchParams.get(k);
    requests.push(method + ' ' + path);
    if (method === 'GET' && path === '/v1.3/advertiser/info/')
      return ok({
        list: [{advertiser_id: account, name: 'Synthetic advertiser', currency: 'SAR', timezone: 'Asia/Riyadh'}],
      });
    if (method === 'GET' && path === '/v1.3/smart_plus/campaign/get/') return ok(page([structuredClone(campaignRow)]));
    if (method === 'GET' && path === '/v1.3/smart_plus/adgroup/get/')
      return ok(
        page(
          JSON.parse(q('filtering'))
            .adgroup_ids.filter(id => groups.has(id))
            .map(id => structuredClone(groups.get(id))),
        ),
      );
    if (method === 'GET' && path === '/v1.3/smart_plus/ad/get/') {
      const ids = JSON.parse(q('filtering')).smart_plus_ad_ids;
      return ok(page(ids ? ids.filter(id => ads.has(id)).map(id => structuredClone(ads.get(id))) : []));
    }
    if (method === 'GET' && path === '/v1.3/catalog/get/') {
      if (q('catalog_id') !== catalog) return ok(page([]));
      return ok(
        page([
          {
            catalog_id: catalog,
            catalog_name: 'Synthetic catalog',
            catalog_type: state.catalogKind ?? 'ECOM',
            bc_info: {bc_id: state.catalogBc},
            catalog_conf: {is_multi_country: false},
          },
        ]),
      );
    }
    if (method === 'GET' && path === '/v1.3/catalog/set/get/') {
      (state.setQueries ??= []).push(q('product_set_id'));
      return ok(page(state.sets));
    }
    // r25-smartplus-catalog-rest: the catalog overview (get-the-overview-of-a-catalog, read 2026-12-05), asked for by every catalog ad review.
    if (method === 'GET' && path === '/v1.3/catalog/overview/')
      return state.overviewFails
        ? Response.json({code: 40001, message: 'synthetic failure', request_id: 'r' + ++n})
        : ok({approved: state.approved ?? 12, rejected: 0, processing: 1});
    if (method === 'GET' && path === '/v1.3/bc/asset/advertiser/assigned/')
      return ok({...page(state.assigned ? [{advertiser_id: account}] : [])});
    // r25-smartplus-catalog-3b: the advertiser's apps (an app promotion catalog ad group names one) and the library reads of an upload beside the carousel.
    if (method === 'GET' && path === '/v1.3/app/list/') {
      state.appReads = (state.appReads ?? 0) + 1;
      return ok(state.appsAnswer?.(state.appReads) ?? {apps: state.apps ?? []});
    }
    if (method === 'GET' && path === '/v1.3/file/video/ad/search/')
      return ok(page(JSON.parse(q('filtering')).video_ids.map(id => ({video_id: id, id}))));
    if (method === 'GET' && path === '/v1.3/file/image/ad/search/')
      return ok(page(JSON.parse(q('filtering')).image_ids.map(id => ({image_id: id, id, is_carousel_usable: true}))));
    if (method === 'GET' && path === '/v1.3/identity/info/')
      return ok({
        identity_info: {
          identity_id: q('identity_id'),
          identity_type: q('identity_type'),
          identity_authorized_bc_id: '7000',
          available_status: 'AVAILABLE',
          can_pull_video: true,
          can_push_video: q('identity_id') !== state.noPush,
          is_gpppa: false,
          ...(state.canManage !== undefined ? {can_manage_message: state.canManage} : {}),
        },
      });
    // r25-smartplus-catalog-3a: the end card image library, the welcome message, the app list and the ads an edit reads and updates.
    if (method === 'GET' && path === '/v1.3/file/image/ad/search/')
      return ok({
        list: JSON.parse(q('filtering')).image_ids.map(id => ({
          image_id: id,
          id,
          is_carousel_usable: state.imageUsable ?? true,
        })),
        page_info: {page: 1, page_size: 100, total_number: 1, total_page: 1},
      });
    if (method === 'GET' && path === '/v1.3/creative/auto_message/get/')
      return ok({list: [{auto_message_id: '55', audit_status: 'PASS'}], page_info: {page: 1, total_page: 1}});
    if (method === 'GET' && path === '/v1.3/app/list/')
      return ok({
        apps: [
          {app_id: '777', platform: 'ANDROID', is_attribution_flex_enable: false},
          {app_id: '888', platform: 'IOS', is_attribution_flex_enable: false},
        ],
      });
    if (method === 'POST' && path === '/v1.3/smart_plus/ad/update/') {
      const b = JSON.parse(init.body);
      writes.push({path, b});
      const row = ads.get(b.smart_plus_ad_id);
      if (row) Object.assign(row, {ad_configuration: {...row.ad_configuration, ...b.ad_configuration}});
      return ok({smart_plus_ad_id: b.smart_plus_ad_id});
    }
    // The published Instant Forms of the advertiser (a lead ad names one in page_list).
    if (method === 'GET' && path === '/v1.3/page/get/') {
      const list =
        q('status') === 'PUBLISHED' && q('business_type') === 'LEAD_GEN'
          ? [{page_id: '7700149', status: 'PUBLISHED'}]
          : [];
      return ok({list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}});
    }
    // The pixel a Website lead ad group names (r25-smartplus-catalog-rest, review S2-2), and the post of an ad of posts.
    if (method === 'GET' && path === '/v1.3/pixel/list/')
      return ok({
        pixels:
          q('pixel_id') === '7001'
            ? [
                {
                  pixel_id: '7001',
                  pixel_code: 'C7001',
                  pixel_name: 'Site pixel',
                  asset_ownership: {ownership_status: true},
                },
              ]
            : [],
        page_info: {page: 1, page_size: 10, total_number: 1, total_page: 1},
      });
    if (method === 'GET' && path === '/v1.3/identity/video/info/')
      return ok({
        video_details: JSON.parse(q('item_ids')).map(id => ({
          item_id: id,
          item_type: 'VIDEO',
          status: 'ITEM_STATUS_HESITATE_RECOMMEND',
        })),
      });
    if (method === 'GET' && path === '/v1.3/creative/portfolio/get/')
      return ok({
        creative_portfolio_id: q('creative_portfolio_id'),
        creative_portfolio_type: 'CTA',
        portfolio_content: [{asset_ids: ['201781'], asset_content: 'learn_more'}],
      });
    if (method === 'POST' && path === '/v1.3/smart_plus/adgroup/create/') {
      const b = JSON.parse(init.body);
      writes.push({path, b});
      const {advertiser_id, request_id, ...stored} = b;
      const read = {
        ...stored,
        adgroup_id: '9100000000000101',
        targeting_spec: {
          brand_safety_type: 'STANDARD_INVENTORY',
          spending_power: 'ALL',
          ...structuredClone(b.targeting_spec),
        },
        placement_type: 'PLACEMENT_TYPE_AUTOMATIC',
        placements: ['PLACEMENT_TIKTOK'],
        product_source: 'CATALOG',
      };
      groups.set(read.adgroup_id, read);
      return ok(structuredClone(read));
    }
    if (method === 'POST' && path === '/v1.3/smart_plus/ad/create/') {
      const b = JSON.parse(init.body);
      writes.push({path, b});
      return ok({smart_plus_ad_id: '5001', ...structuredClone(b)});
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const call = (tool, input) => service.call(tool, input, actor);
  const prepare = (payload, action) =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: TIKTOK,
      arguments: {action, account_id: account, payload},
    });
  const execute = id => call('amcp_write', {action: 'execute', review_id: id, idempotency_key: id, confirmed: true});
  const count = path => requests.filter(r => r === 'GET ' + path).length;
  return {store, state, requests, writes, groups, ads, campaignRow, prepare, execute, count};
}
const prepareGroup = (f, payload = group()) => f.prepare(payload, 'tiktok_smart_plus_adgroup_create');
const prepareAd = (f, payload = adBody()) => f.prepare(payload, 'tiktok_smart_plus_ad_create');

test('a catalog ad group: the bound catalog is read through the catalog family at prepare and again at execute, then created once', async () => {
  const f = fixture();
  try {
    const p = await prepareGroup(f);
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 600));
    assert.ok(
      p.data.state_reads.some(r => r.path === '/v1.3/catalog/get/'),
      JSON.stringify(p.data.state_reads),
    );
    assert.equal(p.data.creative_impact.adgroup.catalog.name, 'Synthetic catalog');
    assert.equal(f.count('/v1.3/catalog/get/'), 1);
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done).slice(0, 600));
    assert.equal(f.count('/v1.3/catalog/get/') >= 2, true, 'read again at execute');
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].b.catalog_id, catalog);
    assert.equal(f.writes[0].b.catalog_authorized_bc_id, bc);
  } finally {
    f.store.close();
  }
});
test('a catalog ad group of a catalog no binding or assignment admits is refused with nothing written', async () => {
  const f = fixture({bind: null});
  try {
    const p = await prepareGroup(f);
    assertRefused(p, 'RESOURCE_SCOPE_REQUIRED', {writes: () => f.writes.length});
    assert.equal(f.writes.length, 0);
    // another catalog of the same Business Center, or the bound catalog under another Business Center, is no binding either
    const g = fixture();
    try {
      const other = await prepareGroup(g, group({catalog_id: '7101'}));
      assertRefused(other, 'RESOURCE_SCOPE_REQUIRED', {writes: () => g.writes.length});
      const wrongBc = await prepareGroup(g, group({catalog_authorized_bc_id: '7201'}));
      assertRefused(wrongBc, 'RESOURCE_SCOPE_REQUIRED', {writes: () => g.writes.length});
      assert.equal(g.writes.length, 0);
    } finally {
      g.store.close();
    }
  } finally {
    f.store.close();
  }
});
test('a catalog TikTok assigns to the advertiser: the assignment is read at prepare and at execute, and a withdrawn one refuses with nothing written', async () => {
  const f = fixture({bind: 'provider_assignment'});
  try {
    const p = await prepareGroup(f);
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 600));
    assert.equal(f.count('/v1.3/bc/asset/advertiser/assigned/'), 1);
    f.state.assigned = false;
    const done = await f.execute(p.data.review_id);
    assertRefused(done, 'RESOURCE_SCOPE_REQUIRED', {writes: () => f.writes.length});
    assert.equal(f.count('/v1.3/bc/asset/advertiser/assigned/'), 2, 'read again at execute');
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
test('a catalog whose own record names another Business Center is refused (review S3-6) with nothing written', async () => {
  const f = fixture();
  try {
    f.state.catalogBc = '7999';
    const p = await prepareGroup(f);
    assertRefused(p, 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length});
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
test('a catalog ad: the catalog and the product set are read after the ad group, at prepare and at execute; an absent set is refused', async () => {
  const f = fixture();
  try {
    const p = await prepareAd(f, adBody({product_specific_type: 'PRODUCT_SET', product_set_id: '81'}));
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.equal(f.count('/v1.3/catalog/get/'), 1);
    assert.equal(f.count('/v1.3/catalog/set/get/'), 1);
    assert.equal(p.data.creative_impact.catalog_ad.catalog_name, 'Synthetic catalog');
    assert.equal(p.data.creative_impact.catalog_ad.products.present, true);
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done).slice(0, 700));
    assert.equal(
      f.count('/v1.3/catalog/get/') >= 2 && f.count('/v1.3/catalog/set/get/') >= 2,
      true,
      'both read again at execute',
    );
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].b.ad_configuration.product_set_id, '81');
    const missing = await prepareAd(f, adBody({product_specific_type: 'PRODUCT_SET', product_set_id: '99'}));
    assertRefused(missing, 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length - 1});
    assert.equal(f.writes.length, 1, 'nothing more was written');
  } finally {
    f.store.close();
  }
});
test('a catalog ad of an unbound catalog is refused with nothing written', async () => {
  const f = fixture({bind: null});
  try {
    assertRefused(await prepareAd(f), 'RESOURCE_SCOPE_REQUIRED', {writes: () => f.writes.length});
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
test('catalog settings on an ad of an ad group without a catalog are refused at prepare with nothing written', async () => {
  const f = fixture();
  try {
    f.groups.set('9200', {
      adgroup_id: '9200',
      campaign_id: '90',
      promotion_type: 'WEBSITE',
      optimization_goal: 'CLICK',
      placement_type: 'PLACEMENT_TYPE_AUTOMATIC',
      operation_status: 'DISABLE',
    });
    for (const [ac, field] of [
      [{}, 'ad_configuration.product_specific_type'],
      [{product_specific_type: undefined}, 'ad_configuration.catalog_creative_toggle'],
      [
        {product_specific_type: undefined, catalog_creative_toggle: undefined, product_info_enabled: 'CATALOG'},
        undefined,
      ],
    ]) {
      const r = await prepareAd(f, adBody(ac, {adgroup_id: '9200'}));
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
      if (field) assert.equal(r.error.details.field, field);
    }
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

// ---- r25-smartplus-catalog-rest (get-the-overview-of-a-catalog and get-product-sets, read 2026-12-05) ----
test('a catalog ad review shows the approved products read just now, and reads them again at execute', async () => {
  const f = fixture();
  try {
    f.state.approved = 12;
    const p = await prepareAd(f);
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.deepEqual(p.data.creative_impact.catalog_ad.approved_products, {approved: 12, rejected: 0, processing: 1});
    assert.equal(f.count('/v1.3/catalog/overview/'), 1);
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done).slice(0, 700));
    assert.equal(f.count('/v1.3/catalog/overview/') >= 2, true, 'read again at execute');
  } finally {
    f.store.close();
  }
});
test('COLLAGE_CAROUSEL needs eight approved products: fewer is refused with nothing written, a count TikTok does not give is no reason to refuse', async () => {
  const f = fixture();
  try {
    const collage = adBody({
      catalog_creative_info: {catalog_media_settings: ['IMAGE'], catalog_carousel_settings: ['COLLAGE_CAROUSEL']},
    });
    f.state.approved = 5;
    const few = await prepareAd(f, collage);
    assertRefused(few, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(few.error.details.field, 'ad_configuration.catalog_creative_info.catalog_carousel_settings');
    f.state.approved = 8;
    assert.equal((await prepareAd(f, collage)).success, true, 'eight approved products are enough');
    f.state.overviewFails = true;
    const unknown = await prepareAd(f, collage);
    assert.equal(unknown.success, true, JSON.stringify(unknown.error ?? unknown).slice(0, 700));
    assert.match(unknown.data.creative_impact.catalog_ad.approved_products, /not known/);
    assert.equal(f.writes.length, 0, 'a review writes nothing');
  } finally {
    f.store.close();
  }
});
// ---- review S1-1: the counts are shown and read by a rule, and never decide a changed state ----
test('a count that grows between prepare and execute is no changed state (review S1-1)', async () => {
  const f = fixture();
  try {
    f.state.approved = 12;
    const p = await prepareAd(f);
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    f.state.approved = 13;
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done).slice(0, 700));
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});
test('a count read that fails at execute is no changed state, and an unreadable count never refuses (review S1-1)', async () => {
  const f = fixture();
  try {
    const p = await prepareAd(f);
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    f.state.overviewFails = true;
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done).slice(0, 700));
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});
test('a COLLAGE_CAROUSEL ad prepared with nine approved is refused at execute when the count is five, with nothing written (review S1-1)', async () => {
  const f = fixture();
  try {
    const collage = adBody({
      catalog_creative_info: {catalog_media_settings: ['IMAGE'], catalog_carousel_settings: ['COLLAGE_CAROUSEL']},
    });
    f.state.approved = 9;
    const p = await prepareAd(f, collage);
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    f.state.approved = 5;
    const done = await f.execute(p.data.review_id);
    assertRefused(done, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
test('only ["COLLAGE_CAROUSEL"] is refused under eight approved: a mixed list prepares and the review says so (review S2-1)', async () => {
  const f = fixture();
  try {
    f.state.approved = 5;
    const mixed = await prepareAd(
      f,
      adBody({
        catalog_creative_info: {
          catalog_media_settings: ['IMAGE'],
          catalog_carousel_settings: ['IMAGE_CAROUSEL', 'COLLAGE_CAROUSEL'],
        },
      }),
    );
    assert.equal(mixed.success, true, JSON.stringify(mixed.error ?? mixed).slice(0, 700));
    assert.match(mixed.data.creative_impact.catalog_collage, /has 5/);
  } finally {
    f.store.close();
  }
});

// ---- review S2-4: the lead generic ad group, and the mini series ad, through the real service ----
const leadCatalogGroup = extra =>
  group({
    campaign_id: '90',
    promotion_type: 'LEAD_GENERATION',
    promotion_target_type: 'INSTANT_PAGE',
    optimization_goal: 'LEAD_GENERATION',
    bid_type: 'BID_TYPE_CUSTOM',
    conversion_bid_price: 12.5,
    billing_event: 'OCPM',
    placement_type: 'PLACEMENT_TYPE_NORMAL',
    placements: ['PLACEMENT_TIKTOK'],
    targeting_spec: {location_ids: ['102358'], spc_audience_age: 'OVER_EIGHTEEN'},
    ...extra,
  });
const asLeadGeneric = f => {
  Object.assign(f.campaignRow, {objective_type: 'LEAD_GENERATION', catalog_type: 'GENERIC'});
  delete f.campaignRow.sales_destination;
  f.state.catalogKind = 'GENERIC';
};
test('a lead generic Instant Form ad group is read against its campaign and a GENERIC catalog, and an unbound catalog is refused with nothing written (review S2-4)', async () => {
  const f = fixture();
  try {
    asLeadGeneric(f);
    const p = await prepareGroup(f, leadCatalogGroup());
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.equal(p.data.creative_impact.adgroup.catalog.catalog_type, 'GENERIC');
    assert.equal(f.count('/v1.3/catalog/get/'), 1);
    const unbound = await prepareGroup(f, leadCatalogGroup({catalog_id: '7101'}));
    assertRefused(unbound, 'RESOURCE_SCOPE_REQUIRED', {writes: () => f.writes.length});
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
// An ad of posts bound to the catalog (toggle false): the identity is in the creative, the ad configuration names none.
const postAd = (ac = {}) =>
  adBody(
    {
      catalog_creative_toggle: false,
      identity_type: undefined,
      identity_id: undefined,
      identity_authorized_bc_id: undefined,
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
const dmCatalogGroup = () =>
  leadCatalogGroup({
    promotion_type: 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE',
    promotion_target_type: undefined,
    optimization_goal: 'CLICK',
    bid_type: 'BID_TYPE_NO_BID',
    conversion_bid_price: undefined,
    billing_event: 'CPC',
  });
test('a lead generic Direct Message ad group with a catalog prepares, and the review says AMCP creates no catalog ads in it yet', async () => {
  const f = fixture();
  try {
    asLeadGeneric(f);
    const p = await prepareGroup(f, dmCatalogGroup());
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.equal(p.data.creative_impact.adgroup.catalog.catalog_ads, undefined);
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
test('a lead generic Website ad group with a catalog prepares and its pixel is read (its ads are built, r25-smartplus-catalog-3a)', async () => {
  const f = fixture();
  try {
    asLeadGeneric(f);
    const p = await prepareGroup(
      f,
      leadCatalogGroup({
        promotion_target_type: 'EXTERNAL_WEBSITE',
        optimization_goal: 'CONVERT',
        pixel_id: '7001',
        optimization_event: 'FORM',
      }),
    );
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.equal(p.data.creative_impact.adgroup.catalog.catalog_ads, undefined);
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
test('a lead generic Website ad group with a catalog takes the CLICK goal: CPC, no pixel read (review R1)', async () => {
  const f = fixture();
  try {
    asLeadGeneric(f);
    const p = await prepareGroup(
      f,
      leadCatalogGroup({
        promotion_target_type: 'EXTERNAL_WEBSITE',
        optimization_goal: 'CLICK',
        bid_type: 'BID_TYPE_NO_BID',
        conversion_bid_price: undefined,
        billing_event: 'CPC',
      }),
    );
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.equal(f.count('/v1.3/pixel/list/'), 0);
    assert.equal(p.data.creative_impact.adgroup.catalog.catalog_ads, undefined);
  } finally {
    f.store.close();
  }
});
test('a phone call lead ad group that names a catalog prepares with a warning, never a refusal (review R3)', async () => {
  const f = fixture();
  try {
    asLeadGeneric(f);
    const p = await prepareGroup(
      f,
      leadCatalogGroup({
        promotion_type: 'LEAD_GEN_CLICK_TO_CALL',
        promotion_target_type: undefined,
        optimization_goal: 'CLICK',
        bid_type: 'BID_TYPE_NO_BID',
        conversion_bid_price: undefined,
        billing_event: 'CPC',
      }),
    );
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.match(p.data.creative_impact.adgroup.catalog.catalog_warning, /TikTok decides/);
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
// ---- review R4: the lead generic Instant Form ad of posts, through the real service ----
const leadAd = (base = postAd({product_specific_type: 'ALL'})) => ({
  ...base,
  page_list: [{page_id: '7700149'}],
  landing_page_url_list: undefined,
});
const asInstantFormGroup = f =>
  Object.assign(f.groups.get('9100'), {
    promotion_type: 'LEAD_GENERATION',
    promotion_target_type: 'INSTANT_PAGE',
    optimization_goal: 'LEAD_GENERATION',
  });
test('a lead generic Instant Form ad of posts with ALL is prepared and executed once; toggle true is refused with nothing written (review R4)', async () => {
  const f = fixture();
  try {
    asLeadGeneric(f);
    asInstantFormGroup(f);
    const p = await prepareAd(f, leadAd());
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.equal(p.data.creative_impact.catalog_ad.products.product_specific_type, 'ALL');
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done).slice(0, 700));
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].b.ad_configuration.product_specific_type, 'ALL');
    const toggled = await prepareAd(f, leadAd(adBody()));
    assertRefused(toggled, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length - 1});
    // a sales-shaped catalog carousel (identity in ad_configuration) is not a lead generic one: refused as the wrong kind (r25-smartplus-catalog-3a)
    assert.equal(toggled.error.details.field, 'creative_list');
    assert.equal(f.writes.length, 1, 'nothing more was written');
  } finally {
    f.store.close();
  }
});
test('an ad of a lead generic Direct Message ad group with a catalog is judged as a Direct Message ad (no landing page: its welcome message and CTA), no longer refused as not built, with nothing written', async () => {
  const f = fixture();
  try {
    asLeadGeneric(f);
    Object.assign(f.groups.get('9100'), {
      promotion_type: 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE',
      optimization_goal: 'CLICK',
    });
    const r = await prepareAd(f, postAd());
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.doesNotMatch(r.error.message, /does not create lead generic catalog ads/);
    // the refusal is the Direct Message ad's own rule: a landing page is not its destination (review S3-8; postAd names one)
    assert.equal(r.error.details.field, 'landing_page_url_list');
    assert.match(r.error.message, /TikTok direct message ad group: its ads take no landing_page_url_list/);
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
test('a mini series catalog ad names one series: ALL is refused at prepare with nothing written (review S2-4)', async () => {
  const f = fixture();
  try {
    Object.assign(f.campaignRow, {catalog_type: 'MINI_SERIES'});
    f.state.catalogKind = 'MINI_SERIES';
    const all = await prepareAd(f, postAd({product_specific_type: 'ALL'}));
    assertRefused(all, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(all.error.details.field, 'ad_configuration.product_specific_type');
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
test('the product set of a catalog ad is read by its ID', async () => {
  const f = fixture();
  try {
    const p = await prepareAd(f, adBody({product_specific_type: 'PRODUCT_SET', product_set_id: '81'}));
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.deepEqual(f.state.setQueries, ['81'], 'the set read names the set it wants');
  } finally {
    f.store.close();
  }
});

// ---- r25-smartplus-catalog-3a, review S2-5: the new rules that read state, through the real service ----
const leadCarousel = extra => ({
  creative_info: {
    ad_format: 'CATALOG_CAROUSEL',
    identity_type: 'BC_AUTH_TT',
    identity_id: 'idn-1',
    identity_authorized_bc_id: '7000',
    image_info: [{web_uri: 'img-1'}],
    music_info: {music_id: 'music-1'},
    ...extra,
  },
});
const leadCreativeAd = (ac = {}, extra = {}) =>
  adBody(
    {
      identity_type: undefined,
      identity_id: undefined,
      identity_authorized_bc_id: undefined,
      product_info_enabled: 'CATALOG',
      product_info: {catalog_tag_list: ['GENERIC_RATING', 'GENERIC_PRICE']},
      product_display_field_list: ['DESCRIPTION', 'ADDRESS_CITY'],
      ...ac,
    },
    {creative_list: [leadCarousel()], ...extra},
  );
const asLeadWebsite = f => {
  asLeadGeneric(f);
  Object.assign(f.groups.get('9100'), {
    promotion_type: 'LEAD_GENERATION',
    promotion_target_type: 'EXTERNAL_WEBSITE',
    optimization_goal: 'CONVERT',
  });
};
const asLeadDirectMessage = f => {
  asLeadGeneric(f);
  Object.assign(f.groups.get('9100'), {
    promotion_type: 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE',
    optimization_goal: 'CLICK',
  });
};
const directMessageAd = (ac = {}) =>
  leadCreativeAd(
    {call_to_action_id: undefined, ...ac},
    {
      landing_page_url_list: undefined,
      auto_message_list: [{auto_message_id: '55'}],
      call_to_action_list: [{call_to_action: 'SEND_MESSAGE'}],
    },
  );
test('a lead generic Website ad with catalog creatives is prepared and executed once: the identity of the carousel and its end card image are read; an unusable image refuses with nothing written', async () => {
  const f = fixture();
  try {
    asLeadWebsite(f);
    const p = await prepareAd(f, leadCreativeAd());
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.ok(f.count('/v1.3/file/image/ad/search/') >= 1, 'the end card image is searched in the library');
    assert.equal(p.data.creative_impact.catalog_ad.creatives.identity.identity_id, 'idn-1');
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done).slice(0, 700));
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].b.creative_list[0].creative_info.identity_id, 'idn-1');
    f.state.imageUsable = false;
    const unusable = await prepareAd(f, leadCreativeAd());
    assertRefused(unusable, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length - 1});
    assert.equal(unusable.error.details.field, 'creative_list/image_info');
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});
test('a lead generic Direct Message ad with catalog creatives is prepared and executed once; an identity TikTok reads with can_manage_message false is refused with nothing written (review S2-1)', async () => {
  const f = fixture();
  try {
    asLeadDirectMessage(f);
    f.state.canManage = true;
    const p = await prepareAd(f, directMessageAd());
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done).slice(0, 700));
    assert.equal(f.writes.length, 1);
    f.state.canManage = false;
    const refused = await prepareAd(f, directMessageAd());
    assertRefused(refused, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length - 1});
    assert.equal(refused.error.details.field, 'creative_list/identity_id');
    assert.match(refused.error.message, /cannot manage messages/);
    assert.equal(f.writes.length, 1, 'nothing more was written');
  } finally {
    f.store.close();
  }
});
const asWebsiteAndApp = f => {
  Object.assign(f.campaignRow, {sales_destination: 'WEB_AND_APP'});
  Object.assign(f.groups.get('9100'), {optimization_goal: 'CONVERT'});
};
const websiteAndAppGroup = extra =>
  group({
    optimization_goal: 'CONVERT',
    optimization_event: 'ADD_BILLING',
    pixel_id: '7001',
    bid_type: 'BID_TYPE_NO_BID',
    billing_event: 'OCPM',
    app_config: [{app_id: '777'}, {app_id: '888'}],
    ...extra,
  });
test('a WEB_AND_APP ad group: the app list is read, each app of app_config must be listed (one of each platform), and the group is created once', async () => {
  const f = fixture();
  try {
    asWebsiteAndApp(f);
    const p = await prepareGroup(f, websiteAndAppGroup());
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.ok(f.count('/v1.3/app/list/') >= 1);
    assert.equal(p.data.creative_impact.adgroup.catalog.destination, 'WEB_AND_APP');
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done).slice(0, 700));
    assert.deepEqual(f.writes[0].b.app_config, [{app_id: '777'}, {app_id: '888'}]);
    const unlisted = await prepareGroup(f, websiteAndAppGroup({app_config: [{app_id: '999'}]}));
    assertRefused(unlisted, 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length - 1});
    // an ad group without its apps under a website and app campaign is refused for them
    const bare = await prepareGroup(f, group({optimization_goal: 'CLICK'}));
    assertRefused(bare, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP', {writes: () => f.writes.length - 1});
    assert.equal(bare.error.details.field, 'app_config');
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

// ---------- r25-smartplus-catalog-3b (docs read 2026-12-05; see tests/smartplus-catalog-3b.test.mjs) ----------
const asAppPromotion = (f, type = 'ONLINE_TO_OFFLINE') => {
  Object.assign(f.campaignRow, {
    objective_type: 'APP_PROMOTION',
    app_promotion_type: 'APP_INSTALL',
    catalog_type: type,
  });
  delete f.campaignRow.sales_destination;
  f.state.catalogKind = type === 'ONLINE_TO_OFFLINE' ? type : 'HOTEL';
  f.state.apps = [{app_id: '777', platform: 'ANDROID'}];
};
const appCatalogGroup = extra =>
  group({
    promotion_type: 'APP_ANDROID',
    app_id: '777',
    optimization_goal: 'IN_APP_EVENT',
    optimization_event: 'SHOPPING',
    billing_event: 'OCPM',
    product_source: 'CATALOG',
    targeting_spec: {location_ids: ['102358']},
    ...extra,
  });
test('an app online-to-offline ad group is read against its campaign and an ONLINE_TO_OFFLINE catalog, prepared and executed once; an omitted product_source is filled', async () => {
  const f = fixture();
  try {
    asAppPromotion(f);
    const p = await prepareGroup(f, appCatalogGroup());
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.equal(p.data.creative_impact.adgroup.catalog.destination, 'APP_PROMOTION');
    assert.equal(f.count('/v1.3/catalog/get/'), 1);
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done).slice(0, 700));
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].b.product_source, 'CATALOG');
    // Without product_source: the campaign row proves it, so it is filled and said, never asked for (the refusal is the review's when that read failed).
    const none = await prepareGroup(f, appCatalogGroup({product_source: undefined}));
    assert.equal(none.success, true, JSON.stringify(none.error ?? none).slice(0, 700));
    assert.equal(none.data.request.body.product_source, 'CATALOG');
    assert.match(JSON.stringify(none.data), /product_source CATALOG, set automatically/);
    // A catalog of another type: refused with nothing more written.
    f.state.catalogKind = 'ECOM';
    const kind = await prepareGroup(f, appCatalogGroup());
    assertRefused(kind, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP', {writes: () => f.writes.length - 1});
    assert.equal(kind.error.details.field, 'catalog_id');
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});
test('a WEB_AND_APP ad: a website ad of the campaign prepares, with the Spark identity in its carousel (review S2-4)', async () => {
  const f = fixture();
  try {
    asWebsiteAndApp(f);
    f.state.catalogKind = 'GENERIC';
    f.campaignRow.catalog_type = 'GENERIC';
    const p = await prepareAd(
      f,
      leadCreativeAd(
        {product_display_field_list: undefined},
        {creative_list: [leadCarousel({image_info: undefined})]},
      ),
    );
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 900));
    assert.equal(f.writes.length, 0);
    // its identity in ad_configuration (the sales shape) prepares as well
    const sales = await prepareAd(f, adBody());
    assert.equal(sales.success, true, JSON.stringify(sales.error ?? sales).slice(0, 700));
  } finally {
    f.store.close();
  }
});
test('the app list is read as TikTok answers it (data.apps); an answer without apps is a failed read with nothing written', async () => {
  const f = fixture();
  try {
    asAppPromotion(f);
    // The discovery reads the list twice before the review's own read: only the review's read answers without apps.
    f.state.appsAnswer = n => (n > 2 ? {list: []} : undefined);
    assertRefused(await prepareGroup(f, appCatalogGroup()), 'STATE_READ_FAILED', {writes: () => f.writes.length});
    assert.equal(f.state.appReads, 3);
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
test('an undocumented lead destination that names no catalog prepares with a warning, not a refusal (review S3)', async () => {
  const f = fixture();
  try {
    asLeadGeneric(f);
    const p = await prepareGroup(
      f,
      leadCatalogGroup({
        promotion_type: 'LEAD_GEN_CLICK_TO_CALL',
        promotion_target_type: undefined,
        optimization_goal: 'CLICK',
        bid_type: 'BID_TYPE_NO_BID',
        conversion_bid_price: undefined,
        billing_event: 'CPC',
        catalog_id: undefined,
        catalog_authorized_bc_id: undefined,
        phone_info: {phone_region_code: 'US', phone_region_calling_code: '+1', phone_number: '12638282'},
      }),
    );
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.match(p.data.creative_impact.adgroup.catalog.catalog_warning, /TikTok decides/);
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
// An ad whose read holds a catalog (posts bound to it) is edited: a product set change, and a type switch that does not carry the old type's key back.
const catalogAdRow = () => ({
  smart_plus_ad_id: '5001',
  adgroup_id: '9100',
  ad_name: 'Synthetic catalog ad',
  operation_status: 'DISABLE',
  creative_list: [
    {
      ad_material_id: 'm1',
      creative_info: {ad_format: 'SINGLE_VIDEO', tiktok_item_id: '9001', identity_type: 'TT_USER', identity_id: 'tt-1'},
    },
  ],
  landing_page_url_list: [{landing_page_url: 'https://shop.example.test/sale'}],
  ad_configuration: {
    call_to_action_id: '700',
    creative_auto_add_toggle: false,
    creative_auto_enhancement_strategy_list: [],
    dark_post_status: 'ON',
    product_specific_type: 'PRODUCT_SET',
    product_set_id: '81',
    product_info_enabled: 'UNSET',
  },
});
const prepareEdit = (f, ac) =>
  f.prepare({smart_plus_ad_id: '5001', ad_configuration: ac}, 'tiktok_smart_plus_ad_update');
test('an edit of a catalog ad: another product set is restated and sent, a switch to ALL does not carry product_set_id back, and the catalog creatives stay unchanged-only (r25-smartplus-catalog-3a)', async () => {
  const f = fixture();
  try {
    f.ads.set('5001', catalogAdRow());
    const p = await prepareEdit(f, {product_set_id: '82'});
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 900));
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done).slice(0, 900));
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].b.ad_configuration.product_set_id, '82');
    assert.equal(f.writes[0].b.ad_configuration.product_specific_type, 'PRODUCT_SET', 'the type is restated from the read');
    // PRODUCT_SET to ALL: the old type's key is left out of what is sent
    const all = await prepareEdit(f, {product_specific_type: 'ALL'});
    assert.equal(all.success, true, JSON.stringify(all.error ?? all).slice(0, 900));
    const sent = await f.execute(all.data.review_id);
    assert.equal(sent.success, true, JSON.stringify(sent.error ?? sent).slice(0, 900));
    assert.equal(f.writes[1].b.ad_configuration.product_specific_type, 'ALL');
    assert.equal(Object.hasOwn(f.writes[1].b.ad_configuration, 'product_set_id'), false);
    // a change of the catalog creatives is not qualified: refused with nothing more written
    const toggled = await prepareEdit(f, {catalog_creative_toggle: true});
    assertRefused(toggled, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length - 2});
    assert.equal(f.writes.length, 2);
  } finally {
    f.store.close();
  }
});
test('a Catalog Search ad group and its ad: an e-commerce catalog of a Search campaign prepares; another catalog type is refused with nothing written', async () => {
  const f = fixture();
  try {
    Object.assign(f.campaignRow, {
      is_search_campaign: true,
      budget_optimize_on: false,
      budget_mode: 'BUDGET_MODE_INFINITE',
    });
    delete f.campaignRow.budget;
    const search = group({
      targeting_optimization_mode: 'MANUAL',
      targeting_spec: {location_ids: ['102358']},
      placement_type: 'PLACEMENT_TYPE_NORMAL',
      placements: ['PLACEMENT_TIKTOK'],
      search_keywords: [{keyword: 'running shoes', match_type: 'PHRASE_WORD'}],
      budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
      budget: 50,
    });
    const g = await prepareGroup(f, search);
    assert.equal(g.success, true, JSON.stringify(g.error ?? g).slice(0, 700));
    const a = await prepareAd(f);
    assert.equal(a.success, true, JSON.stringify(a.error ?? a).slice(0, 700));
    Object.assign(f.campaignRow, {catalog_type: 'TRAVEL_ENTERTAINMENT'});
    f.state.catalogKind = 'HOTEL';
    const other = await prepareAd(f);
    assertRefused(other, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(other.error.details.field, 'adgroup_id');
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
test('an app travel ad: a destination catalog refuses customized products with nothing written; ALL prepares (review S2-4)', async () => {
  const f = fixture();
  try {
    asAppPromotion(f, 'TRAVEL_ENTERTAINMENT');
    f.state.catalogKind = 'DESTINATION';
    Object.assign(f.groups.get('9100'), {promotion_type: 'APP_ANDROID', optimization_goal: 'INSTALL'});
    const app = (ac = {}) => adBody(ac, {landing_page_url_list: undefined});
    const custom = await prepareAd(f, app({product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['p1']}));
    assertRefused(custom, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(custom.error.details.field, 'ad_configuration.product_specific_type');
    const all = await prepareAd(f, app());
    assert.equal(all.success, true, JSON.stringify(all.error ?? all).slice(0, 700));
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
test('a single video beside the carousel, with its own Spark identity, prepares; its identity and library are read (review S1-1)', async () => {
  const f = fixture();
  try {
    const video = {
      creative_info: {
        ad_format: 'SINGLE_VIDEO',
        video_info: {video_id: 'v-1'},
        image_info: [{web_uri: 'ad-site/cover-1.jpg'}],
        identity_type: 'BC_AUTH_TT',
        identity_id: 'idn-2',
        identity_authorized_bc_id: '7000',
      },
    };
    const body = adBody(
      {},
      {
        creative_list: [adBody().creative_list[0], video],
        ad_text_list: [{ad_text: 'Shop the sale'}],
      },
    );
    const p = await prepareAd(f, body);
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.equal(p.data.creative_impact.creatives[1].kind, 'video');
    assert.equal(p.data.creative_impact.creatives[1].identity_id, 'idn-2');
    assert.ok(f.requests.includes('GET /v1.3/file/video/ad/search/'));
    assert.ok(f.requests.includes('GET /v1.3/identity/info/'));
    // The video's own identity is proven as any Spark Ad's: one that cannot publish uploads is refused with nothing written.
    f.state.noPush = 'idn-2';
    const refused = await prepareAd(f, body);
    assertRefused(refused, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.match(refused.error.message, /idn-2 cannot publish uploads/);
  } finally {
    f.store.close();
  }
});
