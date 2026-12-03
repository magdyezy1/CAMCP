import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {metaPrefix} from '../dist/src/meta-version.js';
import {assertTiktokSmartPlusCampaign} from '../dist/src/tiktok-smart-plus-campaigns.js';
import {
  tiktokPixelProbe,
  tiktokRefuseEditedPixel,
  tiktokTrafficPixelProbe,
} from '../dist/src/tiktok-smart-plus-pixels.js';
import {assertRefused} from './helpers/assert-refused.mjs';

// r25-tracking-gaps: the read-only tracking_gaps action, per provider, against synthetic transports that serve only the account's list
// routes. Every provider fixture follows the field names the provider's own documentation or vendored contract gives (src/tracking-gaps-*.ts).
const registry = new Registry();
function fixture(t, gateway, account, scopes, respond, credentials = {accessToken: 'synthetic'}) {
  const store = new Store(':memory:', Buffer.alloc(32, 61).toString('base64'));
  t.after(() => store.close());
  const actor = {tenantId: 'synthetic-gaps-' + gateway, userId: 'operator', role: 'operator'},
    admin = {...actor, userId: 'admin', role: 'admin'},
    connection = {
      id: 'dddddddd-4444-4444-8444-000000000001',
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic ' + gateway,
      scopes,
    };
  store.putConnection(admin, connection, credentials);
  const f = {store, actor, admin, connection, account, requests: []};
  f.service = new MirrorService(
    registry,
    store,
    new NativeTransport(
      async (input, init) => {
        const url = new URL(String(input)),
          request = {
            method: init?.method ?? 'GET',
            path: url.pathname,
            query: Object.fromEntries(url.searchParams),
            body: init?.body ? JSON.parse(String(init.body)) : undefined,
          };
        f.requests.push(request);
        const value = await respond(request, f);
        return value instanceof Response ? value : Response.json(value);
      },
      async () => {},
    ),
    undefined,
    {allowWrites: false},
  );
  return f;
}
const gaps = (f, gateway, input = {}) =>
  f.service.call(
    'amcp_workspace',
    {action: 'tracking_gaps', gateway, connection_id: f.connection.id, account_id: f.account, ...input},
    f.actor,
  );
const documents = f =>
  f.store.db.prepare("SELECT COUNT(*) AS n FROM documents WHERE kind <> 'service_timings'").get().n;
const by = (d, level) => d.entities.filter(e => e.level === level);
function assertReadOnly(f, out, searchPosts = false) {
  for (const r of f.requests)
    assert.ok(r.method === 'GET' || (searchPosts && r.path.endsWith('/googleAds:search')), r.method + r.path);
  if (out?.success) {
    assert.equal(out.data.provider_mutations, 0);
    assert.equal(out.data.snapshot_saved, false);
    assert.equal(out.data.network_requests, f.requests.length, 'every request is counted');
  }
}

// ---------- TikTok ----------
const tt = '7000000000000000002';
const ttPage = (list, extra = {}) => ({
  code: 0,
  message: 'OK',
  request_id: 'synthetic',
  data: {list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1, ...extra}},
});
function tiktok(t, o = {}) {
  const f = fixture(t, 'tiktok_native_action', tt, [], request => {
    assert.equal(request.query.advertiser_id, tt);
    const route = request.path.replace(/^.*\/v1\.3\//, '');
    if (o.fail?.includes(route)) return new Response('{}', {status: 500});
    return o[route] ? o[route](request) : ttPage([]);
  });
  return f;
}
// The owner's Noir cinema review (finding 5): a website ad whose ad group carries the pixel shows "0" on the ad by design and is tracked; a
// Traffic ad whose ad group and ad hold none is the real gap.
const noirGroups = [
  {
    adgroup_id: '11',
    adgroup_name: 'Web',
    campaign_id: '1',
    operation_status: 'ENABLE',
    promotion_type: 'WEBSITE',
    optimization_goal: 'CONVERT',
    pixel_id: '9001',
  },
  {
    adgroup_id: '12',
    adgroup_name: 'Traffic',
    campaign_id: '2',
    operation_status: 'ENABLE',
    promotion_type: 'WEBSITE',
    optimization_goal: 'CLICK',
  },
  {
    adgroup_id: '13',
    adgroup_name: 'Off',
    campaign_id: '2',
    operation_status: 'DISABLE',
    promotion_type: 'WEBSITE',
    optimization_goal: 'CLICK',
  },
  {
    adgroup_id: '14',
    adgroup_name: 'Reach',
    campaign_id: '3',
    operation_status: 'ENABLE',
    promotion_type: 'WEBSITE',
    optimization_goal: 'REACH',
  },
];
const noirAds = [
  {
    smart_plus_ad_id: '21',
    ad_name: 'tracked by its group',
    adgroup_id: '11',
    operation_status: 'ENABLE',
    ad_configuration: {tracking_info: {tracking_pixel_id: '0'}},
  },
  {
    smart_plus_ad_id: '22',
    ad_name: 'the gap',
    adgroup_id: '12',
    operation_status: 'ENABLE',
    ad_configuration: {tracking_info: {tracking_pixel_id: '0'}},
  },
  {
    smart_plus_ad_id: '23',
    ad_name: 'own pixel',
    adgroup_id: '12',
    operation_status: 'ENABLE',
    ad_configuration: {tracking_info: {tracking_pixel_id: '9002'}},
  },
  {smart_plus_ad_id: '24', ad_name: 'paused', adgroup_id: '12', operation_status: 'DISABLE', ad_configuration: {}},
];
test('TikTok Smart+: a website ad whose ad group carries the pixel is tracked at the ad group; a Traffic ad with none is the gap', async t => {
  const f = tiktok(t, {
    'smart_plus/adgroup/get/': () => ttPage(noirGroups),
    'smart_plus/ad/get/': () => ttPage(noirAds),
  });
  const out = await gaps(f, 'tiktok_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  const d = out.data,
    ads = Object.fromEntries(by(d, 'smart_plus_ad').map(e => [e.id, e]));
  assert.equal(d.record_kind, 'tracking_gaps');
  assert.equal(ads['21'].tracking, 'present');
  assert.equal(ads['21'].tracked_at, 'ad_group');
  assert.equal(ads['22'].tracking, 'missing');
  assert.equal(ads['22'].tracked_at, null);
  assert.equal(ads['23'].tracking, 'present');
  assert.equal(ads['23'].tracked_at, 'ad');
  assert.equal(ads['24'], undefined, 'a paused ad is not live');
  assert.equal(
    by(d, 'smart_plus_ad_group').length,
    1,
    'only the conversion group is judged at the ad group; the traffic group is judged by its ads',
  );
  assert.equal(by(d, 'smart_plus_ad_group')[0].tracking, 'present');
  assert.equal(d.verdict, 'gaps_found');
  assert.equal(d.summary.missing, 1);
  assert.equal(d.entities[0].id, '22', 'gaps are listed first');
  assert.equal(d.summary.skipped_not_on_a_tracked_goal, 1, 'the reach group needs no pixel');
  assertReadOnly(f, out);
  assert.equal(documents(f), 0, 'nothing is saved');
});
test('TikTok: a conversion ad group with no pixel is missing, and a classic app group needs its app', async t => {
  const f = tiktok(t, {
    'adgroup/get/': () =>
      ttPage([
        {
          adgroup_id: '31',
          operation_status: 'ENABLE',
          promotion_type: 'WEBSITE',
          optimization_goal: 'CONVERT',
          pixel_id: '0',
        },
        {
          adgroup_id: '32',
          operation_status: 'ENABLE',
          promotion_type: 'APP_ANDROID',
          optimization_goal: 'INSTALL',
          app_id: '555',
        },
        {
          adgroup_id: '33',
          operation_status: 'ENABLE',
          promotion_type: 'APP_ANDROID',
          optimization_goal: 'IN_APP_EVENT',
          app_id: '555',
        },
      ]),
  });
  const d = (await gaps(f, 'tiktok_native_action')).data,
    g = Object.fromEntries(by(d, 'classic_ad_group').map(e => [e.id, e.tracking]));
  assert.deepEqual(g, {'31': 'missing', '32': 'present', '33': 'missing'});
});
test('TikTok: a partial or failed list is unknown, never "none"', async t => {
  // total_page 2 with the second page failing: the ad group level is unknown, and the ads of a group never read are never judged a gap.
  const f = tiktok(t, {
    'smart_plus/adgroup/get/': request =>
      request.query.page === '1'
        ? ttPage([noirGroups[1]], {total_page: 2, total_number: 2})
        : new Response('{}', {status: 500}),
    'smart_plus/ad/get/': () => ttPage([noirAds[1]]),
  });
  const d = (await gaps(f, 'tiktok_native_action')).data,
    level = d.levels.find(l => l.level === 'smart_plus_ad_group');
  assert.equal(level.state, 'unknown');
  assert.equal(level.reason, 'read_failed');
  assert.equal(by(d, 'smart_plus_ad')[0].tracking, 'unknown');
  assert.equal(d.verdict, 'unknown');
  assert.equal(d.complete, false);
  // A list that goes on past the page cap is incomplete too, and says list_capped.
  const g = tiktok(t, {
    'adgroup/get/': request => ttPage([], {page: Number(request.query.page), total_page: 99, total_number: 99}),
  });
  const capped = (await gaps(g, 'tiktok_native_action')).data;
  assert.equal(capped.levels.find(l => l.level === 'classic_ad_group').reason, 'list_capped');
  assert.notEqual(capped.verdict, 'no_gaps');
});
test('TikTok: a page whose count does not match is refused as unknown, and no_gaps needs every level complete', async t => {
  const f = tiktok(t, {'adgroup/get/': () => ttPage([], {total_number: 5})});
  const d = (await gaps(f, 'tiktok_native_action')).data;
  assert.equal(d.levels.find(l => l.level === 'classic_ad_group').state, 'unknown');
  const clean = (await gaps(tiktok(t), 'tiktok_native_action')).data;
  assert.equal(clean.verdict, 'no_gaps');
  assert.equal(clean.complete, true);
});

// ---------- Meta ----------
const meta = '123';
function metaFixture(t, o = {}) {
  return fixture(t, 'meta_native_action', meta, ['ads_read'], request => {
    assert.ok(request.path.startsWith(metaPrefix + 'act_' + meta + '/'), request.path);
    return request.path.endsWith('/adsets')
      ? (o.adsets ?? (() => ({data: []})))(request)
      : (o.ads ?? (() => ({data: []})))(request);
  });
}
test('Meta: conversion ad sets need their pixel and event, and a traffic ad is tracked only by its ad set or its tracking_specs', async t => {
  const f = metaFixture(t, {
    adsets: () => ({
      data: [
        {
          id: '1',
          name: 'conv ok',
          campaign_id: 'c',
          effective_status: 'ACTIVE',
          optimization_goal: 'OFFSITE_CONVERSIONS',
          promoted_object: {pixel_id: '99', custom_event_type: 'PURCHASE'},
        },
        {
          id: '2',
          name: 'conv no event',
          campaign_id: 'c',
          effective_status: 'ACTIVE',
          optimization_goal: 'OFFSITE_CONVERSIONS',
          promoted_object: {pixel_id: '99'},
        },
        {
          id: '3',
          name: 'traffic',
          campaign_id: 'c',
          effective_status: 'ACTIVE',
          optimization_goal: 'LINK_CLICKS',
          promoted_object: {},
        },
        {
          id: '4',
          name: 'traffic pixel',
          campaign_id: 'c',
          effective_status: 'ACTIVE',
          optimization_goal: 'LANDING_PAGE_VIEWS',
          promoted_object: {pixel_id: '99'},
        },
        {id: '5', name: 'reach', campaign_id: 'c', effective_status: 'ACTIVE', optimization_goal: 'REACH'},
      ],
    }),
    ads: () => ({
      data: [
        {
          id: 'a1',
          adset_id: '3',
          effective_status: 'ACTIVE',
          tracking_specs: [{'action.type': ['offsite_conversion'], fb_pixel: ['99']}],
        },
        {id: 'a2', adset_id: '3', effective_status: 'ACTIVE'},
        {id: 'a3', adset_id: '4', effective_status: 'ACTIVE'},
      ],
    }),
  });
  const out = await gaps(f, 'meta_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  const d = out.data,
    sets = Object.fromEntries(by(d, 'ad_set').map(e => [e.id, e.tracking])),
    ads = Object.fromEntries(by(d, 'ad').map(e => [e.id, e]));
  assert.deepEqual(sets, {'1': 'present', '2': 'missing', '4': 'present'});
  assert.equal(ads.a1.tracked_at, 'ad');
  assert.equal(ads.a2.tracking, 'missing');
  assert.equal(ads.a3.tracked_at, 'ad_set');
  assert.equal(d.verdict, 'gaps_found');
  assert.ok(f.requests.every(r => r.query.effective_status === '["ACTIVE"]'));
  assertReadOnly(f, out);
});
test('Meta: a page that announces more without a cursor leaves the level unknown', async t => {
  const f = metaFixture(t, {adsets: () => ({data: [], paging: {next: 'https://graph.example.test/next'}})});
  const d = (await gaps(f, 'meta_native_action')).data;
  assert.equal(d.levels.find(l => l.level === 'ad_set').state, 'unknown');
  assert.equal(d.verdict, 'unknown');
});
test('Meta: ads_read or ads_management is required', async t => {
  const f = fixture(t, 'meta_native_action', meta, ['pages_show_list'], () => ({data: []}));
  assertRefused(await gaps(f, 'meta_native_action'), 'INSUFFICIENT_SCOPE');
  assert.equal(f.requests.length, 0);
});

// ---------- Snapchat ----------
const snap = '8f1c4a52-0b6e-4d1f-9a27-3c5d7e9f1a20';
test('Snapchat: an ad squad on a pixel goal needs its pixel; the ad level is unavailable', async t => {
  const f = fixture(t, 'snapchat_native_action', snap, ['snapchat-marketing-api'], request => {
    assert.ok(request.path.endsWith('/adaccounts/' + snap + '/adsquads'), request.path);
    const squad = (id, extra) => ({
      sub_request_status: 'SUCCESS',
      adsquad: {id, name: 'S' + id, campaign_id: 'c', status: 'ACTIVE', ...extra},
    });
    return {
      request_status: 'SUCCESS',
      adsquads: [
        squad('s1', {optimization_goal: 'PIXEL_PURCHASE', pixel_id: 'px'}),
        squad('s2', {optimization_goal: 'PIXEL_SIGNUP'}),
        squad('s3', {optimization_goal: 'SWIPES'}),
        squad('s4', {optimization_goal: 'PIXEL_PURCHASE', status: 'PAUSED'}),
      ],
    };
  });
  const out = await gaps(f, 'snapchat_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  const d = out.data;
  assert.deepEqual(Object.fromEntries(by(d, 'ad_squad').map(e => [e.id, e.tracking])), {s1: 'present', s2: 'missing'});
  assert.equal(d.levels.find(l => l.level === 'ad').state, 'unavailable');
  assert.equal(d.verdict, 'gaps_found');
  assertReadOnly(f, out);
});

// ---------- Reddit ----------
const reddit = 'a2_synthetic';
test('Reddit: an ad group needs a pixel of its own or, when budget-optimized, its campaign’s', async t => {
  const f = fixture(t, 'reddit_native_action', reddit, [], request => {
    assert.ok(request.path.includes('/ad_accounts/' + reddit + '/'), request.path);
    if (request.path.endsWith('/campaigns'))
      return {
        data: [{id: 'c1', conversion_pixel_id: 'p1', optimization_goal: 'PURCHASE'}],
        pagination: {next_url: null},
      };
    return {
      data: [
        {
          id: 'g1',
          campaign_id: 'c1',
          configured_status: 'ACTIVE',
          optimization_goal: 'PURCHASE',
          conversion_pixel_id: 'p9',
        },
        {
          id: 'g2',
          campaign_id: 'c1',
          configured_status: 'ACTIVE',
          optimization_goal: null,
          is_campaign_budget_optimization: true,
        },
        {id: 'g3', campaign_id: 'c2', configured_status: 'ACTIVE', optimization_goal: 'CLICKS'},
        {id: 'g4', campaign_id: 'c2', configured_status: 'PAUSED', optimization_goal: 'CLICKS'},
        {id: 'g5', campaign_id: 'c2', configured_status: 'ACTIVE', optimization_goal: 'VIDEO_VIEW_6S'},
      ],
      pagination: {next_url: null},
    };
  });
  const out = await gaps(f, 'reddit_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  const g = Object.fromEntries(by(out.data, 'ad_group').map(e => [e.id, e]));
  assert.equal(g.g1.tracked_at, 'ad_group');
  assert.equal(g.g2.tracked_at, 'campaign');
  assert.equal(g.g3.tracking, 'missing');
  assert.equal(g.g4, undefined);
  assert.equal(g.g5, undefined);
  assertReadOnly(f, out);
});

// ---------- Google Ads ----------
const google = '1234567890';
test('Google Ads: a campaign bidding on conversions needs a biddable goal at the level it uses', async t => {
  const f = fixture(
    t,
    'google_ads_native_action',
    google,
    ['https://www.googleapis.com/auth/adwords'],
    request => {
      const q = request.body.query;
      const cid = n => 'customers/' + google + '/campaigns/' + n;
      if (q.includes('FROM campaign WHERE'))
        return {
          results: [
            {campaign: {id: '1', name: 'own list', status: 'ENABLED', biddingStrategyType: 'TARGET_CPA'}},
            {campaign: {id: '2', name: 'account list', status: 'ENABLED', biddingStrategyType: 'MAXIMIZE_CONVERSIONS'}},
            {
              campaign: {
                id: '3',
                name: 'own list empty',
                status: 'ENABLED',
                biddingStrategyType: 'MAXIMIZE_CONVERSION_VALUE',
              },
            },
            {campaign: {id: '4', name: 'manual', status: 'ENABLED', biddingStrategyType: 'MANUAL_CPC'}},
          ],
        };
      if (q.includes('FROM conversion_goal_campaign_config'))
        return {
          results: [
            {conversionGoalCampaignConfig: {campaign: cid('1'), goalConfigLevel: 'CAMPAIGN'}},
            {conversionGoalCampaignConfig: {campaign: cid('3'), goalConfigLevel: 'CAMPAIGN'}},
          ],
        };
      if (q.includes('FROM campaign_conversion_goal'))
        return {
          results: [
            {campaignConversionGoal: {campaign: cid('1'), biddable: true}},
            {campaignConversionGoal: {campaign: cid('3'), biddable: false}},
          ],
        };
      return {results: [{customerConversionGoal: {biddable: true}}]};
    },
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  const out = await gaps(f, 'google_ads_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  const c = Object.fromEntries(by(out.data, 'campaign').map(e => [e.id, e]));
  assert.equal(c['1'].tracked_at, 'campaign');
  assert.equal(c['2'].tracked_at, 'account');
  assert.equal(c['3'].tracking, 'missing');
  assert.equal(c['4'], undefined);
  assert.equal(out.data.summary.skipped_not_on_a_tracked_goal, 1);
  assertReadOnly(f, out, true);
});
test('Google Ads: one failed goals read leaves the campaign level unknown, so no campaign is called tracked or missing', async t => {
  const f = fixture(
    t,
    'google_ads_native_action',
    google,
    ['https://www.googleapis.com/auth/adwords'],
    request =>
      request.body.query.includes('FROM campaign WHERE')
        ? {results: [{campaign: {id: '1', status: 'ENABLED', biddingStrategyType: 'TARGET_CPA'}}]}
        : new Response('{}', {status: 500}),
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  const d = (await gaps(f, 'google_ads_native_action')).data;
  assert.equal(d.levels[0].state, 'unknown');
  assert.equal(d.entities.length, 0);
  assert.equal(d.verdict, 'unknown');
});

// ---------- LinkedIn ----------
const li = '508012345';
test('LinkedIn: a conversion-objective campaign needs an associated conversion', async t => {
  const f = fixture(t, 'linkedin_native_action', li, ['r_ads'], request => {
    if (request.path.endsWith('/adCampaigns')) {
      const row = (id, objectiveType) => ({
        id,
        name: 'C' + id,
        status: 'ACTIVE',
        objectiveType,
        account: 'urn:li:sponsoredAccount:' + li,
      });
      return {
        elements: [row(1, 'WEBSITE_CONVERSION'), row(2, 'LEAD_GENERATION'), row(3, 'WEBSITE_CONVERSION')],
        metadata: {},
      };
    }
    if (request.path.endsWith('/campaignConversions'))
      return {
        elements: [
          {campaign: 'urn:li:sponsoredCampaign:1', conversion: 'urn:lla:llaPartnerConversion:5', associatedAt: 1},
        ],
        paging: {count: 100, start: 0, links: []},
      };
    return {};
  });
  const out = await gaps(f, 'linkedin_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  assert.deepEqual(Object.fromEntries(by(out.data, 'campaign').map(e => [e.id, e.tracking])), {
    '1': 'present',
    '3': 'missing',
  });
  assertReadOnly(f, out);
});

// ---------- DV360 ----------
const dv = '5550001';
test('DV360: an active line item on a cost per action goal needs a Floodlight activity', async t => {
  const f = fixture(t, 'dv360_native_action', dv, ['https://www.googleapis.com/auth/display-video'], request => {
    assert.ok(request.path.endsWith('/advertisers/' + dv + '/lineItems'), request.path);
    const li = (id, extra) => ({
      lineItemId: id,
      displayName: 'L' + id,
      entityStatus: 'ENTITY_STATUS_ACTIVE',
      campaignId: '7',
      ...extra,
    });
    const cpa = {maximizeSpendAutoBid: {performanceGoalType: 'BIDDING_STRATEGY_PERFORMANCE_GOAL_TYPE_CPA'}};
    return {
      lineItems: [
        li('1', {bidStrategy: cpa, conversionCounting: {floodlightActivityConfigs: [{floodlightActivityId: '88'}]}}),
        li('2', {bidStrategy: cpa}),
        li('3', {bidStrategy: {fixedBid: {bidAmountMicros: '1'}}}),
      ],
    };
  });
  const out = await gaps(f, 'dv360_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  assert.deepEqual(Object.fromEntries(by(out.data, 'line_item').map(e => [e.id, e.tracking])), {
    '1': 'present',
    '2': 'missing',
  });
  assertReadOnly(f, out);
});

// ---------- providers whose API names no field, and refusals ----------
test('a provider with no tracking field is listed unavailable with its reason and nothing is requested', async t => {
  const f = fixture(t, 'x_ads_native_action', 'xacct', [], () => assert.fail('no request'));
  const out = await gaps(f, 'x_ads_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  assert.equal(out.data.verdict, 'unavailable');
  assert.match(out.data.levels[0].detail, /web event tag/);
  assert.equal(f.requests.length, 0);
});
test('an unqualified gateway and a stray requirement are refused', async t => {
  const f = fixture(t, 'klaviyo_native_action', 'k1', [], () => assert.fail('no request'));
  assertRefused(await gaps(f, 'klaviyo_native_action'), 'TRACKING_GAPS_UNQUALIFIED');
  const g = tiktok(t);
  assertRefused(await gaps(g, 'tiktok_native_action', {requirements: {pixel_id: '1'}}), 'INVALID_ARGUMENT');
  assert.equal(g.requests.length, 0);
});
test('a login change during the read refuses the whole read', async t => {
  const f = tiktok(t, {
    'smart_plus/adgroup/get/': (_r, ff) => {
      ff.store.putConnection(
        ff.admin,
        {...ff.connection, accounts: [tt, '7000000000000000003']},
        {accessToken: 'rotated'},
      );
      return ttPage([]);
    },
  });
  const out = await gaps(f, 'tiktok_native_action');
  assertRefused(out, ['STATE_CHANGED', 'CONNECTION_AUTHORITY_CHANGED']);
});

// ---------- check requirement ----------
test('check with tracking: true runs the read and does not pass while a gap or an unknown remains', async t => {
  const f = tiktok(t, {
    'smart_plus/adgroup/get/': () => ttPage(noirGroups),
    'smart_plus/ad/get/': () => ttPage(noirAds),
  });
  const run = (live = true) =>
    f.service.call(
      'amcp_workspace',
      {action: 'check', connection_id: f.connection.id, account_id: tt, live, requirements: {tracking: true}},
      f.actor,
    );
  const off = await run(false);
  assert.equal(off.data.checks.find(c => c.key === 'tracking').status, 'unknown');
  assert.equal(f.requests.length, 0, 'without live no request is made');
  const on = await run(true);
  assert.equal(on.data.checks.find(c => c.key === 'tracking').status, 'blocked');
  assert.equal(on.data.ready, false);
  assertRefused(
    await f.service.call(
      'amcp_workspace',
      {action: 'check', connection_id: f.connection.id, account_id: tt, requirements: {tracking: 'yes'}},
      f.actor,
    ),
    'INVALID_ARGUMENT',
  );
});

// ---------- item 3: a pixel AMCP cannot set is refused before sending ----------
test('Smart+ pixel edit: a WEB_CONVERSIONS (CONVERT) website ad is never probed, a Traffic one follows the switch', () => {
  const base = {promotion_type: 'WEBSITE'};
  assert.equal(tiktokPixelProbe({...base, optimization_goal: 'CONVERT'}), false);
  assert.equal(tiktokPixelProbe({...base, optimization_goal: 'CONVERT', pixel_id: '5'}), false);
  assert.equal(
    tiktokPixelProbe({...base, optimization_goal: 'CLICK', pixel_id: '5'}),
    false,
    'a group that holds a pixel is never a probe',
  );
  assert.equal(tiktokPixelProbe({...base, optimization_goal: 'CLICK'}), tiktokTrafficPixelProbe);
  assert.equal(tiktokPixelProbe({...base, optimization_goal: 'CLICK', catalog_id: '8'}), false);
});
test('Smart+ pixel edit refusal is an api_limit with the Ads Manager path, and says the ad group pixel already tracks the ad', () => {
  const refusal = group => {
    try {
      tiktokRefuseEditedPixel('website', {gateway: 'tiktok_native_action', accountId: tt}, group);
    } catch (e) {
      return e;
    }
    assert.fail('refused');
  };
  const held = refusal({pixel_id: '9001', optimization_goal: 'CONVERT', promotion_type: 'WEBSITE'});
  assert.equal(held.details.kind, 'impossible');
  assert.ok(held.details.alternatives.some(a => a.kind === 'api_limit'));
  assert.ok(
    held.details.alternatives.some(a => a.kind === 'provider_ui' && /Tracking settings.*Website events/.test(a.text)),
  );
  assert.match(held.message, /pixel 9001, and that pixel already tracks the ad/);
  assert.doesNotMatch(
    refusal({optimization_goal: 'CLICK', promotion_type: 'WEBSITE'}).message,
    /already tracks the ad/,
  );
});

// ---------- item 4: Smart+ campaign objectives ----------
const campaign = extra => ({
  advertiser_id: tt,
  request_id: '1234567890123456',
  operation_status: 'DISABLE',
  campaign_name: 'Synthetic',
  budget_optimize_on: false,
  budget_mode: 'BUDGET_MODE_INFINITE',
  ...extra,
});
const plan = {gateway: 'tiktok_native_action', accountId: tt};
test('Smart+ campaign: TRAFFIC is an API limit with the Ads Manager path; APP_PROMOTION takes an app and APP_INSTALL', () => {
  assert.throws(
    () => assertTiktokSmartPlusCampaign(plan, campaign({objective_type: 'TRAFFIC'})),
    e =>
      e.details.kind === 'impossible' &&
      e.details.alternatives.some(a => a.kind === 'api_limit') &&
      /Ads Manager/.test(e.message),
  );
  assert.doesNotThrow(() =>
    assertTiktokSmartPlusCampaign(
      plan,
      campaign({objective_type: 'APP_PROMOTION', app_id: '777', app_promotion_type: 'APP_INSTALL'}),
    ),
  );
  assert.doesNotThrow(() =>
    assertTiktokSmartPlusCampaign(plan, campaign({objective_type: 'APP_PROMOTION', app_id: '777'})),
  );
  for (const bad of [
    campaign({objective_type: 'APP_PROMOTION'}),
    campaign({objective_type: 'APP_PROMOTION', app_id: 'x'}),
    campaign({objective_type: 'APP_PROMOTION', app_id: '777', app_promotion_type: 'APP_RETARGETING'}),
    campaign({objective_type: 'APP_PROMOTION', app_id: '777', sales_destination: 'WEBSITE'}),
    campaign({objective_type: 'WEB_CONVERSIONS', sales_destination: 'WEBSITE', app_id: '777'}),
    campaign({objective_type: 'LEAD_GENERATION', app_promotion_type: 'APP_INSTALL'}),
    campaign({objective_type: 'CATALOG_SALES'}),
  ])
    assert.throws(
      () => assertTiktokSmartPlusCampaign(plan, bad),
      e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN'),
    );
  assert.doesNotThrow(() =>
    assertTiktokSmartPlusCampaign(plan, campaign({objective_type: 'WEB_CONVERSIONS', sales_destination: 'WEBSITE'})),
  );
});
