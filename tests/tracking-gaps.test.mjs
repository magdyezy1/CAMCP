import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {metaPrefix} from '../dist/src/meta-version.js';
import {assertTiktokSmartPlusCampaign} from '../dist/src/tiktok-smart-plus-campaigns.js';
import {
  tiktokPixelEditable,
  tiktokPixelProbe,
  tiktokPixelVerified,
  tiktokRefuseEditedPixel,
} from '../dist/src/tiktok-smart-plus-pixels.js';
import {
  assertTiktokSmartPlusAdgroup,
  tiktokSmartPlusAdgroupImpact,
  tiktokSmartPlusAdgroupReads,
  tiktokSmartPlusAppFollowUps,
} from '../dist/src/tiktok-smart-plus-adgroups.js';
import {
  assertDeeplinks,
  assertCustomProductPages,
  tiktokSmartPlusAdFollowUps,
  tiktokSmartPlusAdPrerequisites,
  tiktokSmartPlusAdProjection,
} from '../dist/src/tiktok-smart-plus-ads.js';
import {tiktokPixelGroupKind} from '../dist/src/tiktok-smart-plus-pixels.js';
import {resolveTiktokAttached} from '../dist/src/tiktok-attached.js';
import {
  tiktokSmartPlusAdgroupUpdateCampaignRead,
  tiktokSmartPlusAdgroupUpdatePrerequisites,
} from '../dist/src/tiktok-smart-plus-adgroup-updates.js';
import {trackingGapsUnavailable} from '../dist/src/measurement-tracking-gaps.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {linkedinVersion} from '../dist/src/linkedin-version.js';

// r25-tracking-gaps: the read-only tracking_gaps action, per provider, against synthetic transports that serve only the account's list
// routes. Every provider fixture follows the field names the provider's own documentation or vendored contract gives (src/tracking-gaps-*.ts).
const registry = new Registry();
function fixture(t, gateway, account, scopes, respond, credentials = {accessToken: 'synthetic'}, extra = {}) {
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
      ...extra,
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
  const f = fixture(t, 'tiktok_native_action', tt, [], (request, ff) => {
    assert.equal(request.query.advertiser_id, tt);
    const route = request.path.replace(/^.*\/v1\.3\//, '');
    if (o.fail?.includes(route)) return new Response('{}', {status: 500});
    return o[route] ? o[route](request, ff) : ttPage([]);
  });
  return f;
}
// A reviewed account's finding 5: a website ad whose ad group carries the pixel shows "0" on the ad by design and is tracked; a
// Traffic ad whose ad group and ad hold none is the real gap.
const gapGroups = [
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
const gapAds = [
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
    'smart_plus/adgroup/get/': () => ttPage(gapGroups),
    'smart_plus/ad/get/': () => ttPage(gapAds),
  });
  const out = await gaps(f, 'tiktok_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  assert.ok(
    out.data.levels.every(l => l.state !== 'unknown'),
    JSON.stringify(out.data.levels),
  );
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
        ? ttPage([gapGroups[1]], {total_page: 2, total_number: 2})
        : new Response('{}', {status: 500}),
    'smart_plus/ad/get/': () => ttPage([gapAds[1]]),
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
test('TikTok: an ad of a Traffic ad group read from a capped list is unknown, never a gap', async t => {
  // The ad group list goes on past the page cap, so it is incomplete: its Traffic group is read, but whether the list holds every group is not.
  const f = tiktok(t, {
    'adgroup/get/': request =>
      ttPage(
        request.query.page === '1'
          ? [{adgroup_id: '41', operation_status: 'ENABLE', promotion_type: 'WEBSITE', optimization_goal: 'CLICK'}]
          : [],
        {
          page: Number(request.query.page),
          total_page: 99,
          total_number: 99,
        },
      ),
    'ad/get/': () => ttPage([{ad_id: '51', adgroup_id: '41', operation_status: 'ENABLE'}]),
  });
  const d = (await gaps(f, 'tiktok_native_action')).data,
    ad = by(d, 'classic_ad')[0];
  assert.equal(d.levels.find(l => l.level === 'classic_ad_group').reason, 'list_capped');
  assert.equal(ad.tracking, 'unknown');
  assert.equal(d.verdict, 'unknown');
});
test('TikTok: a page whose count does not match is refused as unknown, and no_gaps needs every level complete', async t => {
  const f = tiktok(t, {'adgroup/get/': () => ttPage([], {total_number: 5})});
  const d = (await gaps(f, 'tiktok_native_action')).data;
  assert.equal(d.levels.find(l => l.level === 'classic_ad_group').state, 'unknown');
  const clean = (await gaps(tiktok(t), 'tiktok_native_action')).data;
  assert.equal(clean.verdict, 'no_gaps');
  assert.equal(clean.complete, true);
});

// r25-gaps-dedupe (lead's live finding, 2026-12-03): the classic reads also list the ad groups and ads of Upgraded Smart+ campaigns, the ads as
// per-creative projections whose pixel stays "0". Synthetic IDs; the shape mirrors what the live read returned.
const row = (id, camp, goal, extra = {}) => ({
  adgroup_id: id,
  adgroup_name: 'g' + id,
  campaign_id: camp,
  operation_status: 'ENABLE',
  promotion_type: 'WEBSITE',
  optimization_goal: goal,
  ...extra,
});
const classicAd = (id, group, camp, extra = {}) => ({
  ad_id: id,
  ad_name: 'a' + id,
  adgroup_id: group,
  campaign_id: camp,
  operation_status: 'ENABLE',
  tracking_pixel_id: '0',
  ...extra,
});
const smartAd = (id, group, pixel) => ({
  smart_plus_ad_id: id,
  ad_name: 's' + id,
  adgroup_id: group,
  operation_status: 'ENABLE',
  ad_configuration: {tracking_info: {tracking_pixel_id: pixel}},
});
function upgradedAccount(t, {withField = false, campaigns} = {}) {
  const mark = (r, type) => (withField ? {...r, campaign_automation_type: type} : r),
    S = 'UPGRADED_SMART_PLUS';
  return tiktok(t, {
    'campaign/get/': () =>
      ttPage([
        {campaign_id: '101', campaign_automation_type: S},
        {campaign_id: '102', campaign_automation_type: S},
        {campaign_id: '103', campaign_automation_type: 'MANUAL'},
      ]),
    // The ad groups appear under both families, with the same IDs.
    'adgroup/get/': () =>
      ttPage([
        mark(row('1101', '101', 'CLICK'), S),
        mark(row('1102', '102', 'CONVERT', {pixel_id: '9001'}), S),
        mark(row('1103', '103', 'CLICK'), 'MANUAL'),
      ]),
    'smart_plus/adgroup/get/': () =>
      ttPage([row('1101', '101', 'CLICK'), row('1102', '102', 'CONVERT', {pixel_id: '9001'})]),
    'ad/get/': () =>
      ttPage([
        mark(classicAd('2101', '1101', '101'), S),
        mark(classicAd('2102', '1102', '102'), S),
        mark(classicAd('2103', '1103', '103'), 'MANUAL'),
      ]),
    'smart_plus/ad/get/': () => ttPage([smartAd('3101', '1101', '9002'), smartAd('3102', '1102', '0')]),
    ...campaigns,
  });
}
for (const withField of [false, true])
  test(`TikTok: an Upgraded Smart+ campaign is judged once, by the Smart+ levels (campaign type ${withField ? 'on the row' : 'from the campaign list'})`, async t => {
    const f = upgradedAccount(t, {withField}),
      out = await gaps(f, 'tiktok_native_action'),
      d = out.data;
    assert.equal(out.success, true, JSON.stringify(out.error));
    const ids = d.entities.map(e => e.id);
    assert.equal(new Set(ids).size, ids.length, 'no entity ID is counted in two levels: ' + ids);
    assert.deepEqual(
      d.entities.filter(e => e.tracking === 'missing').map(e => e.id),
      ['2103'],
      'only the real classic CLICK ad with no pixel is missing',
    );
    assert.deepEqual(
      by(d, 'classic_ad').map(e => e.id),
      ['2103'],
    );
    assert.equal(by(d, 'classic_ad_group').length, 0, 'the classic CLICK group has no pixel and is judged by its ad');
    assert.equal(
      by(d, 'smart_plus_ad').find(e => e.id === '3101').tracking,
      'present',
      'a Smart+ CLICK ad tracked at the ad',
    );
    assert.equal(by(d, 'smart_plus_ad').find(e => e.id === '3102').tracked_at, 'ad_group');
    assert.equal(by(d, 'smart_plus_ad_group')[0].id, '1102');
    assert.equal(d.summary.skipped_upgraded_smart_plus, 4, 'two ad groups and two ads');
    assert.match(d.summary.upgraded_smart_plus_note, /smart_plus levels judge them/);
    assert.equal(d.summary.missing, 1);
    assert.equal(d.verdict, 'gaps_found');
    assert.equal(
      f.requests.some(r => r.path.endsWith('/campaign/get/')),
      !withField,
      'the campaign list is read only when a row lacks the field',
    );
    assertReadOnly(f, out);
  });
test('TikTok: when the campaign list cannot be read, classic rows without the campaign type are unknown, never missing or dropped', async t => {
  const f = upgradedAccount(t, {campaigns: {'campaign/get/': () => new Response('{}', {status: 500})}}),
    d = (await gaps(f, 'tiktok_native_action')).data;
  assert.equal(d.summary.missing, 0, 'no classic row is called missing without the campaign type');
  assert.deepEqual(
    by(d, 'classic_ad')
      .map(e => [e.id, e.tracking])
      .sort(),
    [
      ['2101', 'unknown'],
      ['2102', 'unknown'],
      ['2103', 'unknown'],
    ],
  );
  assert.equal(by(d, 'classic_ad_group').filter(e => e.tracking === 'unknown').length, 3);
  assert.equal(d.verdict, 'unknown');
});
test('TikTok: an ad with a known classic type under an ad group of unknown type is listed unknown, not dropped', async t => {
  const f = tiktok(t, {
      'campaign/get/': () => new Response('{}', {status: 500}),
      'adgroup/get/': () => ttPage([row('1201', '103', 'CLICK')]),
      'ad/get/': () =>
        ttPage([
          classicAd('2201', '1201', '103', {campaign_automation_type: 'MANUAL'}),
          classicAd('2202', '1201', '103', {campaign_automation_type: 'UPGRADED_SMART_PLUS'}),
        ]),
    }),
    d = (await gaps(f, 'tiktok_native_action')).data;
  assert.deepEqual(
    by(d, 'classic_ad').map(e => [e.id, e.tracking]),
    [['2201', 'unknown']],
  );
  assert.equal(d.summary.skipped_upgraded_smart_plus, 1, 'the Smart+ ad is a counted outcome');
  assert.equal(d.summary.missing, 0);
});
test('TikTok: an ad row that names no campaign takes its ad group’s campaign', async t => {
  const f = tiktok(t, {
      'campaign/get/': () => ttPage([{campaign_id: '101', campaign_automation_type: 'UPGRADED_SMART_PLUS'}]),
      'adgroup/get/': () => ttPage([row('1301', '101', 'CLICK')]),
      'ad/get/': () =>
        ttPage([{ad_id: '2301', adgroup_id: '1301', operation_status: 'ENABLE', tracking_pixel_id: '0'}]),
    }),
    d = (await gaps(f, 'tiktok_native_action')).data;
  assert.equal(by(d, 'classic_ad').length, 0);
  assert.equal(d.summary.skipped_upgraded_smart_plus, 2);
  assert.equal(d.summary.missing, 0);
});
test('TikTok: a campaign the complete campaign list does not hold is unknown, never classic or missing', async t => {
  const f = tiktok(t, {
      'campaign/get/': () => ttPage([{campaign_id: '103', campaign_automation_type: 'MANUAL'}]),
      'adgroup/get/': () => ttPage([row('1401', '999', 'CLICK')]),
      'ad/get/': () => ttPage([classicAd('2401', '1401', '999')]),
    }),
    d = (await gaps(f, 'tiktok_native_action')).data;
  assert.deepEqual(
    d.entities.map(e => [e.level, e.tracking]),
    [
      ['classic_ad', 'unknown'],
      ['classic_ad_group', 'unknown'],
    ],
  );
  assert.equal(d.summary.missing, 0);
});
test('TikTok: a capped campaign list leaves the classic rows unknown too', async t => {
  const f = upgradedAccount(t, {
      campaigns: {
        'campaign/get/': request => ttPage([], {page: Number(request.query.page), total_page: 99, total_number: 99}),
      },
    }),
    d = (await gaps(f, 'tiktok_native_action')).data;
  assert.equal(d.summary.missing, 0);
  assert.equal(
    by(d, 'classic_ad').every(e => e.tracking === 'unknown'),
    true,
  );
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
  assert.ok(
    out.data.levels.every(l => l.state !== 'unknown'),
    JSON.stringify(out.data.levels),
  );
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
// Review S2-2 and S3-5.
test('Meta: app event, app value and omnichannel ad sets carry their tracking in application_id (or omnichannel_object); an ad of an unread ad set is unknown', async t => {
  const set = (id, goal, promoted_object) => ({
    id,
    name: 'set ' + id,
    campaign_id: 'c',
    effective_status: 'ACTIVE',
    optimization_goal: goal,
    promoted_object,
  });
  const f = metaFixture(t, {
    adsets: () => ({
      data: [
        set('1', 'OFFSITE_CONVERSIONS', {
          application_id: '7',
          object_store_url: 'https://x.test/a',
          custom_event_type: 'PURCHASE',
        }),
        set('2', 'VALUE', {application_id: '7', object_store_url: 'https://x.test/a', custom_event_type: 'PURCHASE'}),
        set('3', 'OFFSITE_CONVERSIONS', {
          omnichannel_object: {
            app: [{application_id: '7', custom_event_type: 'PURCHASE'}],
            pixel: [{pixel_id: '99', custom_event_type: 'PURCHASE'}],
          },
        }),
        set('4', 'OFFSITE_CONVERSIONS', {application_id: '7'}),
        set('5', 'OFFSITE_CONVERSIONS', {omnichannel_object: {app: [], pixel: []}}),
      ],
    }),
    ads: () => ({data: [{id: 'a9', adset_id: 'not-read', effective_status: 'ACTIVE'}]}),
  });
  const d = (await gaps(f, 'meta_native_action')).data,
    sets = Object.fromEntries(by(d, 'ad_set').map(e => [e.id, e.tracking]));
  assert.deepEqual(sets, {'1': 'present', '2': 'present', '3': 'present', '4': 'missing', '5': 'missing'});
  assert.equal(by(d, 'ad_set').find(e => e.id === '1').field, 'promoted_object.application_id');
  assert.equal(by(d, 'ad').find(e => e.id === 'a9').tracking, 'unknown');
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
        // Review S3-6: LANDING_PAGE_VIEW is a pixel signal in Snapchat's own table (spend_guidance, developers.snap.com, read 2026-12-03).
        squad('s5', {optimization_goal: 'LANDING_PAGE_VIEW'}),
      ],
    };
  });
  const out = await gaps(f, 'snapchat_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  assert.ok(
    out.data.levels.every(l => l.state !== 'unknown'),
    JSON.stringify(out.data.levels),
  );
  const d = out.data;
  assert.deepEqual(Object.fromEntries(by(d, 'ad_squad').map(e => [e.id, e.tracking])), {
    s1: 'present',
    s2: 'missing',
    s5: 'missing',
  });
  assert.equal(d.levels.find(l => l.level === 'ad').state, 'unavailable');
  assert.equal(d.verdict, 'gaps_found');
  assertReadOnly(f, out);
});

// ---------- Reddit ----------
const reddit = 'a2_synthetic';
test('Reddit: an ad group needs a pixel of its own or, when budget-optimized, its campaign’s', async t => {
  const f = fixture(
    t,
    'reddit_native_action',
    reddit,
    [],
    request => {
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
          // Review S3-4: no goal of its own and a campaign the read never listed: its goal nobody saw, so unknown (not skipped).
          {id: 'g6', campaign_id: 'c9', configured_status: 'ACTIVE'},
        ],
        pagination: {next_url: null},
      };
    },
    {accessToken: 'synthetic'},
    {userAgent: 'synthetic-agent'},
  );
  const out = await gaps(f, 'reddit_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  assert.ok(
    out.data.levels.every(l => l.state !== 'unknown'),
    JSON.stringify(out.data.levels),
  );
  const g = Object.fromEntries(by(out.data, 'ad_group').map(e => [e.id, e]));
  assert.equal(g.g1.tracked_at, 'ad_group');
  assert.equal(g.g2.tracked_at, 'campaign');
  assert.equal(g.g3.tracking, 'missing');
  assert.equal(g.g4, undefined);
  assert.equal(g.g5, undefined);
  assert.equal(g.g6.tracking, 'unknown');
  assert.notEqual(out.data.verdict, 'no_gaps');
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
  assert.ok(
    out.data.levels.every(l => l.state !== 'unknown'),
    JSON.stringify(out.data.levels),
  );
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
  assert.ok(
    out.data.levels.every(l => l.state !== 'unknown'),
    JSON.stringify(out.data.levels),
  );
  assert.deepEqual(Object.fromEntries(by(out.data, 'campaign').map(e => [e.id, e.tracking])), {
    '1': 'present',
    '3': 'missing',
  });
  assertReadOnly(f, out);
  // Review S3-3: the wire format of the two LinkedIn reads is pinned (a wrong encoding would only ever read as unknown).
  const conversions = f.requests.find(r => r.path.endsWith('/campaignConversions'));
  assert.equal(conversions.query.q, 'campaigns');
  assert.equal(conversions.query.campaigns, 'List(urn:li:sponsoredCampaign:1,urn:li:sponsoredCampaign:3)');
  const campaignsList = f.requests.find(r => r.path.endsWith('/adCampaigns'));
  assert.equal(campaignsList.query.q, 'search');
  assert.match(campaignsList.query.search, /^\(status:\(values:List\(ACTIVE\)\)\)$/);
});
// Review S3-2: the scope rule for the conversions read is the exact shape of the internal conversion read, not a pattern over the query.
test('LinkedIn: the conversions-by-campaigns read is allowed only for 1 to 25 exact campaign URNs the account listed, and no other key', async t => {
  const f = fixture(t, 'linkedin_native_action', li, ['r_ads'], request =>
    request.path.endsWith('/adCampaigns')
      ? {
          elements: [
            {
              id: 1,
              name: 'C1',
              status: 'ACTIVE',
              objectiveType: 'WEBSITE_CONVERSION',
              account: 'urn:li:sponsoredAccount:' + li,
            },
          ],
          metadata: {},
        }
      : {elements: [], paging: {count: 100, start: 0, links: []}},
  );
  assert.equal((await gaps(f, 'linkedin_native_action')).success, true);
  const read = query =>
    f.service.call(
      'linkedin_native_action',
      {
        action: 'linkedin_rest_campaign_conversions_get',
        account_id: li,
        connection_id: f.connection.id,
        api_version: linkedinVersion(),
        aggregate_pages: false,
        dry_run: false,
        query,
      },
      f.actor,
    );
  const urn = id => 'urn:li:sponsoredCampaign:' + id;
  assert.equal((await read({q: 'campaigns', campaigns: [urn(1)]})).success, true);
  const before = f.requests.length;
  for (const query of [
    {q: 'campaigns', campaigns: [urn(1), urn(2)]}, // 2 was never listed by this account
    {q: 'campaigns', campaigns: [urn(1), 'urn:li:sponsoredCampaignGroup:1']},
    {q: 'campaigns', campaigns: [urn(1) + '/extra']},
    {q: 'campaigns', campaigns: [urn(1)], search: 'x'},
    {q: 'campaigns', campaigns: Array.from({length: 26}, () => urn(1))},
    {q: 'campaigns', campaigns: []},
  ])
    assertRefused(await read(query), 'RESOURCE_SCOPE_REQUIRED');
  assert.equal(f.requests.length, before, 'a refused read sends nothing');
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
        // Review S2-3: YouTube & Partners conversion bidding counts conversions through Floodlight too.
        li('4', {
          bidStrategy: {youtubeAndPartnersBid: {type: 'YOUTUBE_AND_PARTNERS_BIDDING_STRATEGY_TYPE_TARGET_CPA'}},
          conversionCounting: {floodlightActivityConfigs: [{floodlightActivityId: '88'}]},
        }),
        li('5', {
          bidStrategy: {
            youtubeAndPartnersBid: {type: 'YOUTUBE_AND_PARTNERS_BIDDING_STRATEGY_TYPE_MAXIMIZE_CONVERSION_VALUE'},
          },
        }),
        li('6', {
          bidStrategy: {youtubeAndPartnersBid: {type: 'YOUTUBE_AND_PARTNERS_BIDDING_STRATEGY_TYPE_MANUAL_CPV'}},
        }),
      ],
    };
  });
  const out = await gaps(f, 'dv360_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  assert.ok(
    out.data.levels.every(l => l.state !== 'unknown'),
    JSON.stringify(out.data.levels),
  );
  assert.deepEqual(Object.fromEntries(by(out.data, 'line_item').map(e => [e.id, e.tracking])), {
    '1': 'present',
    '2': 'missing',
    '4': 'present',
    '5': 'missing',
  });
  assertReadOnly(f, out);
});

// ---------- providers whose API names no field, and refusals ----------
test('a provider with no tracking field is listed unavailable with its reason, and one with no such concept not_applicable; nothing is requested', async t => {
  // Criteo and Amazon are parked in this deployment: the call is refused before any read, as for every parked provider; the reasons are a constant.
  assert.match(trackingGapsUnavailable.criteo_native_action, /vendored API contract/);
  assert.match(trackingGapsUnavailable.amazon_native_action, /No action catalog/);
  const f = fixture(t, 'criteo_native_action', 'cacct', [], () => assert.fail('no request'));
  assertRefused(await gaps(f, 'criteo_native_action'), 'GATEWAY_NOT_OFFERED');
  const g = fixture(t, 'apple_ads_native_action', 'aacct', [], () => assert.fail('no request'));
  const apple = await gaps(g, 'apple_ads_native_action');
  assert.equal(apple.success, true, JSON.stringify(apple.error));
  assert.equal(apple.data.verdict, 'not_applicable');
  assert.equal(apple.data.levels[0].state, 'not_applicable');
  assert.match(apple.data.levels[0].detail, /AdServices/);
  assert.equal(g.requests.length, 0);
});
// ---------- X ----------
const xa = 'x18ab';
test('X: an active WEBSITE_CONVERSIONS line item needs a website tag the account still lists', async t => {
  const f = fixture(
    t,
    'x_ads_native_action',
    xa,
    [],
    request => {
      assert.ok(request.path.includes('/accounts/' + xa + '/'), request.path);
      if (request.path.endsWith('/website_tags'))
        return {
          data: [
            {id: 'tag1', deleted: false},
            {id: 'tag2', deleted: true},
          ],
          next_cursor: null,
        };
      const li = (id, extra) => ({
        id,
        name: 'L' + id,
        campaign_id: 'c1',
        entity_status: 'ACTIVE',
        objective: 'WEBSITE_CONVERSIONS',
        ...extra,
      });
      return {
        data: [
          li('a1', {primary_web_event_tag: 'tag1'}),
          li('a2'),
          li('a3', {primary_web_event_tag: 'tag2'}),
          li('a4', {primary_web_event_tag: 'gone'}),
          li('a5', {objective: 'WEBSITE_CLICKS'}),
          li('a6', {entity_status: 'PAUSED'}),
        ],
        next_cursor: null,
      };
    },
    {consumerKey: 'k', consumerSecret: 's', accessToken: 'synthetic', tokenSecret: 'synthetic'},
  );
  const out = await gaps(f, 'x_ads_native_action');
  assert.equal(out.success, true, JSON.stringify(out.error));
  assert.ok(
    out.data.levels.every(l => l.state !== 'unknown'),
    JSON.stringify(out.data.levels),
  );
  const l = Object.fromEntries(by(out.data, 'line_item').map(e => [e.id, e]));
  assert.deepEqual(Object.fromEntries(Object.entries(l).map(([k, v]) => [k, v.tracking])), {
    a1: 'present',
    a2: 'missing',
    a3: 'missing',
    a4: 'missing',
  });
  assert.match(l.a3.reason, /marked deleted/);
  assert.match(l.a4.reason, /no longer lists/);
  assert.equal(out.data.summary.skipped_not_on_a_tracked_goal, 1);
  assertReadOnly(f, out);
});
test('X: a line item that names a tag is unknown, not missing, when the tag list cannot be read', async t => {
  const f = fixture(
    t,
    'x_ads_native_action',
    xa,
    [],
    request =>
      request.path.endsWith('/website_tags')
        ? new Response('{}', {status: 500})
        : {
            data: [
              {id: 'a1', entity_status: 'ACTIVE', objective: 'WEBSITE_CONVERSIONS', primary_web_event_tag: 'tag1'},
            ],
            next_cursor: null,
          },
    {consumerKey: 'k', consumerSecret: 's', accessToken: 'synthetic', tokenSecret: 'synthetic'},
  );
  const d = (await gaps(f, 'x_ads_native_action')).data;
  assert.equal(by(d, 'line_item')[0].tracking, 'unknown');
  assert.equal(d.verdict, 'unknown');
});

// ---------- Microsoft Advertising (account level, with the API limit said) ----------
function microsoftFixture(t, goals) {
  const f = fixture(
    t,
    'microsoft_ads_native_action',
    '1500001',
    ['https://ads.microsoft.com/msads.manage'],
    request =>
      /Campaigns\/QueryByAccountId$/.test(request.path)
        ? {
            Campaigns: [
              {Id: '1', Status: 'Active'},
              {Id: '2', Status: 'Paused'},
            ],
          }
        : {},
    {accessToken: 'synthetic', developerToken: 'synthetic'},
    {accountCustomers: {'1500001': '456'}},
  );
  // The login's inventory of its last Sync (conversion goals, read to their end).
  f.store.putDocument(f.actor.tenantId, 'website_assets', f.connection.id, {
    id: f.connection.id,
    groups: [
      {
        kind: 'conversion_goals',
        complete: true,
        checkedAt: Date.now(),
        assets: goals.map(([id, status]) => ({
          id,
          name: 'Goal ' + id,
          status,
          proof: 'POST /CampaignManagement/v13/ConversionGoals/QueryByIds',
          parentId: '1500001',
        })),
      },
    ],
  });
  return f;
}
test('Microsoft: active campaigns need an active conversion goal at the account, and the campaign-level limit is said', async t => {
  const none = await gaps(microsoftFixture(t, [['10', 'Paused']]), 'microsoft_ads_native_action');
  assert.equal(none.success, true, JSON.stringify(none.error));
  assert.equal(none.data.entities[0].level, 'account');
  assert.equal(none.data.entities[0].tracking, 'missing');
  assert.match(none.data.entities[0].reason, /cannot be read through the API/);
  assert.match(none.data.entities[0].reason, /last Sync/);
  // Review S3-1: only the goal's Status is read, so the field says so and the reason says tag health is not read.
  assert.equal(none.data.entities[0].field, 'ConversionGoals (Status)');
  assert.match(none.data.entities[0].reason, /UET tag health \(TrackingStatus\) is not read/);
  const some = await gaps(microsoftFixture(t, [['9', 'Active']]), 'microsoft_ads_native_action');
  assert.equal(some.data.entities[0].tracking, 'present');
  assert.equal(some.data.entities[0].tracked_at, 'account');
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
    'smart_plus/adgroup/get/': () => ttPage(gapGroups),
    'smart_plus/ad/get/': () => ttPage(gapAds),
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
test('Smart+ pixel edit: CONVERT and VALUE website ads are never sent; a CLICK ad is a supported write (verified live 2026-12-03); only a landing page view ad is probed', () => {
  const base = {promotion_type: 'WEBSITE'},
    kinds = g => [tiktokPixelEditable(g), tiktokPixelVerified(g), tiktokPixelProbe(g)];
  // A WEB_CONVERSIONS ad's pixel is its ad group's (LV-20 (b) kept "0"): refused before sending, never probed, never supported.
  for (const goal of ['CONVERT', 'VALUE']) {
    assert.deepEqual(kinds({...base, optimization_goal: goal}), [false, false, false], goal);
    assert.deepEqual(kinds({...base, optimization_goal: goal, pixel_id: '5'}), [false, false, false], goal);
  }
  // Traffic, click goal: TikTok kept the ad-level pixel live on 2026-12-03 (a test ad and three Traffic ads): a supported write, not a probe.
  assert.deepEqual(kinds({...base, optimization_goal: 'CLICK'}), [true, true, false]);
  // Landing page views are unproven: the declared probe stays for that goal only.
  assert.deepEqual(kinds({...base, optimization_goal: 'TRAFFIC_LANDING_PAGE_VIEW'}), [true, false, true]);
  // A group that holds a pixel, or a catalog group, takes neither.
  assert.deepEqual(kinds({...base, optimization_goal: 'CLICK', pixel_id: '5'}), [false, false, false]);
  assert.deepEqual(kinds({...base, optimization_goal: 'CLICK', catalog_id: '8'}), [false, false, false]);
});
test('Smart+ ad read-back: TikTok drops catalog_creative_toggle false after an update, so absent and false are one value', () => {
  const sent = tiktokSmartPlusAdProjection({
      ad_configuration: {catalog_creative_toggle: false, call_to_action_id: '7'},
    }),
    read = tiktokSmartPlusAdProjection({ad_configuration: {call_to_action_id: '7'}});
  assert.deepEqual(sent, read);
  assert.deepEqual(
    tiktokSmartPlusAdProjection({ad_configuration: {catalog_creative_toggle: true}}).ad_configuration,
    {catalog_creative_toggle: true},
    'a true toggle is still compared',
  );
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

// ---------- item 4: Smart+ app promotion, ad group and ad ----------
const appGroup = extra => ({
  advertiser_id: tt,
  request_id: '1234567890123457',
  campaign_id: '55',
  operation_status: 'DISABLE',
  adgroup_name: 'Synthetic app group',
  promotion_type: 'APP_ANDROID',
  optimization_goal: 'INSTALL',
  app_id: '777',
  bid_type: 'BID_TYPE_NO_BID',
  billing_event: 'OCPM',
  targeting_spec: {location_ids: ['6252001']},
  schedule_type: 'SCHEDULE_FROM_NOW',
  schedule_start_time: '2026-12-10 00:00:00',
  budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
  budget: 50,
  ...extra,
});
const groupPlan = body => ({
  gateway: 'tiktok_native_action',
  accountId: tt,
  method: 'POST',
  path: '/v1.3/smart_plus/adgroup/create/',
  body,
});
const shapeOk = body => assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(groupPlan(body), body));
const shapeNo = body =>
  assert.throws(
    () => assertTiktokSmartPlusAdgroup(groupPlan(body), body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP'),
  );
test('Smart+ app ad group: INSTALL, IN_APP_EVENT and VALUE shapes pass; the rules TikTok documents are kept', () => {
  shapeOk(appGroup());
  shapeOk(appGroup({promotion_type: 'APP_IOS', app_attribution_source: 'SAN', app_data_source: 'EVENT_SDK'}));
  shapeOk(
    appGroup({
      optimization_goal: 'IN_APP_EVENT',
      optimization_event: 'ACTIVE_PAY',
      bid_type: 'BID_TYPE_CUSTOM',
      conversion_bid_price: 4,
    }),
  );
  shapeOk(appGroup({optimization_goal: 'IN_APP_EVENT', optimization_event: 'ACTIVE_PAY', custom_conversion_id: '31'}));
  // The attribution windows are the caller's values and pass the shape (the review says so).
  shapeOk(appGroup({click_attribution_window: 'SEVEN_DAYS', view_attribution_window: 'ONE_DAY'}));
  shapeNo(appGroup({click_attribution_window: 'SEVEN_DAYS'}));
  shapeNo(appGroup({optimization_event: 'ACTIVE_PAY'}));
  shapeNo(appGroup({optimization_goal: 'IN_APP_EVENT'}));
  shapeNo(appGroup({optimization_goal: 'CLICK'}));
  shapeNo(appGroup({pixel_id: '5'}));
  shapeNo(appGroup({custom_conversion_id: '31'}));
  shapeNo(appGroup({app_id: undefined}));
  shapeNo(appGroup({app_attribution_source: 'MMP'}));
  shapeNo(appGroup({app_attribution_source: 'MMP', app_data_source: 'NOPE'}));
  shapeNo(appGroup({app_id: '777', promotion_type: 'WEBSITE', optimization_goal: 'CLICK', billing_event: 'CPC'}));
});
test('the VALUE goal, website and app: deep_bid_type decides the bid; roas_bid, vbo_window and the rule set follow their rules', () => {
  const value = extra =>
    appGroup({optimization_goal: 'VALUE', optimization_event: 'ACTIVE_PAY', deep_bid_type: 'DEFAULT', ...extra});
  shapeOk(value());
  shapeOk(value({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 2.5, vbo_window: 'ZERO_DAY', value_rule_set_id: '12'}));
  shapeNo(value({deep_bid_type: undefined}));
  shapeNo(value({deep_bid_type: 'VO_MIN_ROAS'}));
  shapeNo(value({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 5000}));
  shapeNo(value({roas_bid: 2}));
  shapeNo(value({vbo_window: 'ONE_DAY'}));
  shapeNo(value({bid_type: 'BID_TYPE_CUSTOM', conversion_bid_price: 3}));
  shapeNo(value({conversion_bid_price: 3}));
  shapeNo(appGroup({deep_bid_type: 'DEFAULT'}));
  const web = extra =>
    appGroup({
      promotion_type: 'WEBSITE',
      app_id: undefined,
      optimization_goal: 'VALUE',
      pixel_id: '9',
      optimization_event: 'SHOPPING',
      deep_bid_type: 'AEO',
      ...extra,
    });
  shapeOk(web());
  shapeNo(web({deep_bid_type: undefined}));
  shapeNo(web({bid_type: 'BID_TYPE_CUSTOM', conversion_bid_price: 2}));
});
// Review S2-4: TikTok documents App Search (slug create-an-upgraded-smart-non-dc-app-search-ads-campaign, v1.3; the campaign page allows
// is_search_campaign for APP_PROMOTION), so it is qualified through the ad group: INSTALL or IN_APP_EVENT, keywords, custom targeting, the TikTok placement.
test('Smart+ App Search ad group: INSTALL and IN_APP_EVENT with keywords, custom targeting and the TikTok placement; VALUE is not documented for Search', () => {
  const search = {
      search_keywords: [{keyword: 'game', match_type: 'PHRASE_WORD'}],
      targeting_optimization_mode: 'MANUAL',
      placement_type: 'PLACEMENT_TYPE_NORMAL',
      placements: ['PLACEMENT_TIKTOK'],
    },
    campaign = extra => ({
      data: {
        list: [
          {
            campaign_id: '55',
            objective_type: 'APP_PROMOTION',
            app_promotion_type: 'APP_INSTALL',
            is_search_campaign: true,
            budget_optimize_on: false,
            budget_mode: 'BUDGET_MODE_INFINITE',
            ...extra,
          },
        ],
      },
    }),
    apps = {data: {apps: [{app_id: '777', platform: 'ANDROID', is_attribution_flex_enable: true}]}},
    attr = {
      data: {
        available_attribution_source_list: [
          {available_attribution_source: 'SAN', available_data_source: ['EVENT_SDK']},
        ],
      },
    },
    group = extra => groupPlan(appGroup({app_attribution_source: 'SAN', app_data_source: 'EVENT_SDK', ...extra}));
  assert.ok(tiktokSmartPlusAdgroupImpact(group(search), [campaign(), apps, attr]).adgroup.app);
  const refused = (p, c) =>
    assert.throws(
      () => tiktokSmartPlusAdgroupImpact(p, [c, apps, attr]),
      e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP'),
    );
  refused(
    group({...search, optimization_goal: 'VALUE', optimization_event: 'ACTIVE_PAY', deep_bid_type: 'DEFAULT'}),
    campaign(),
  );
  refused(group({...search, search_keywords: undefined}), campaign());
  refused(group({...search, placements: ['PLACEMENT_PANGLE']}), campaign());
  assert.ok(
    tiktokSmartPlusAdgroupImpact(
      group({...search, optimization_goal: 'IN_APP_EVENT', optimization_event: 'ACTIVE_PAY'}),
      [campaign({app_promotion_type: 'APP_RETARGETING'}), apps, attr],
    ).adgroup.app,
  );
});
// Review S3-7: an ad group update that sets a value rule set reads the campaign, and a campaign with special ad categories refuses it, as the create does.
test('Smart+ ad group update: value_rule_set_id reads the campaign and is refused under special ad categories', () => {
  const plan = {
      gateway: 'tiktok_native_action',
      accountId: tt,
      method: 'POST',
      path: '/v1.3/smart_plus/adgroup/update/',
      body: {advertiser_id: tt, adgroup_id: '900', value_rule_set_id: '12'},
    },
    group = {
      data: {list: [{adgroup_id: '900', campaign_id: '55', optimization_goal: 'VALUE', deep_bid_type: 'VO_MIN_ROAS'}]},
    },
    sets = {data: {value_rule_sets: [{value_rule_set_id: '12'}]}},
    campaign = extra => ({data: {list: [{campaign_id: '55', objective_type: 'APP_PROMOTION', ...extra}]}}),
    reads = [
      {path: '/v1.3/smart_plus/adgroup/get/'},
      {path: '/v1.3/smart_plus/value_rule_set/get/'},
      {path: '/v1.3/smart_plus/campaign/get/'},
    ];
  const read = tiktokSmartPlusAdgroupUpdateCampaignRead(
    plan,
    {path: '/v1.3/smart_plus/adgroup/get/', query: {filtering: {adgroup_ids: ['900']}}},
    group,
  );
  assert.equal(read?.path, '/v1.3/smart_plus/campaign/get/');
  assert.doesNotThrow(() => tiktokSmartPlusAdgroupUpdatePrerequisites(plan, [group, sets, campaign({})], reads));
  assert.throws(
    () =>
      tiktokSmartPlusAdgroupUpdatePrerequisites(plan, [group, sets, campaign({special_industries: ['CREDIT']})], reads),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE'),
  );
  assert.throws(
    () => tiktokSmartPlusAdgroupUpdatePrerequisites(plan, [group, sets], reads.slice(0, 2)),
    e => assertRefused(e, 'STATE_READ_FAILED'),
  );
});
test('Smart+ app ad group review: the campaign type, the advertiser’s app list, the app’s eligibility and the VALUE rules decide', () => {
  const body = appGroup({app_attribution_source: 'SAN', app_data_source: 'EVENT_SDK'}),
    plan = groupPlan(body);
  const campaign = extra => ({
    data: {
      list: [
        {
          campaign_id: '55',
          objective_type: 'APP_PROMOTION',
          app_promotion_type: 'APP_INSTALL',
          budget_optimize_on: false,
          budget_mode: 'BUDGET_MODE_INFINITE',
          ...extra,
        },
      ],
    },
  });
  const apps = row => ({
    data: {apps: [{app_id: '777', platform: 'ANDROID', is_attribution_flex_enable: true, ...row}]},
  });
  // Review S3-8: the pair a group names must be one TikTok lists for the app (the read /tool/available/attribution_source/).
  const attribution = {
    data: {
      available_attribution_source_list: [{available_attribution_source: 'SAN', available_data_source: ['EVENT_SDK']}],
    },
  };
  const impact = (p, ...state) => tiktokSmartPlusAdgroupImpact(p, [...state, attribution]);
  const out = impact(plan, campaign(), apps());
  assert.throws(
    () => tiktokSmartPlusAdgroupImpact(plan, [campaign(), apps()]),
    e => assertRefused(e, 'STATE_READ_FAILED'),
  );
  assert.throws(
    () => impact(groupPlan(appGroup({app_attribution_source: 'SAN', app_data_source: 'MMP'})), campaign(), apps()),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP'),
  );
  assert.throws(
    () =>
      impact(groupPlan(appGroup({app_attribution_source: 'MMP', app_data_source: 'EVENT_SDK'})), campaign(), apps()),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP'),
  );
  assert.ok(
    tiktokSmartPlusAdgroupReads(plan).some(r => r.path === '/v1.3/tool/available/attribution_source/'),
    'the review reads the list',
  );
  assert.equal(out.adgroup.app.app_id, '777');
  assert.match(out.effect, /app promotion \(INSTALL\)/);
  const refused = (p, c, a, code = 'INVALID_TIKTOK_SMART_PLUS_ADGROUP', ...more) =>
    assert.throws(
      () => impact(p, c, a, ...more),
      e => assertRefused(e, code),
    );
  refused(plan, campaign({objective_type: 'WEB_CONVERSIONS'}), apps());
  refused(plan, campaign({app_promotion_type: 'MINIS'}), apps());
  refused(plan, campaign(), apps({platform: 'IOS'}));
  refused(plan, campaign(), apps({is_attribution_flex_enable: false}));
  refused(plan, campaign(), {data: {apps: [{app_id: '999'}]}}, 'STATE_TARGET_MISMATCH');
  // Retargeting re-engages existing users: INSTALL is refused there, IN_APP_EVENT is not.
  refused(plan, campaign({app_promotion_type: 'APP_RETARGETING'}), apps());
  const event = groupPlan(
    appGroup({
      optimization_goal: 'IN_APP_EVENT',
      optimization_event: 'ACTIVE_PAY',
      app_attribution_source: 'SAN',
      app_data_source: 'EVENT_SDK',
    }),
  );
  assert.ok(impact(event, campaign({app_promotion_type: 'APP_RETARGETING'}), apps()).adgroup.app);
  // An eligible app asks for the attribution settings.
  refused(groupPlan(appGroup()), campaign(), apps());
  // VALUE: no App Install value ad group under a campaign without campaign budget optimization; VO_MIN_ROAS needs a dynamic daily budget; a rule set is listed.
  const value = extra =>
    groupPlan(
      appGroup({
        optimization_goal: 'VALUE',
        optimization_event: 'ACTIVE_PAY',
        deep_bid_type: 'DEFAULT',
        app_attribution_source: 'SAN',
        app_data_source: 'EVENT_SDK',
        budget_mode: undefined,
        budget: undefined,
        ...extra,
      }),
    );
  refused(value({budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET', budget: 50}), campaign(), apps());
  assert.ok(
    impact(value(), campaign({budget_optimize_on: true, budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET'}), apps())
      .adgroup,
  );
  const cbo = campaign({budget_optimize_on: true, budget_mode: 'BUDGET_MODE_TOTAL'});
  refused(
    value({
      deep_bid_type: 'VO_MIN_ROAS',
      roas_bid: 2,
      budget_mode: undefined,
      budget: undefined,
      schedule_type: 'SCHEDULE_START_END',
      schedule_end_time: '2027-01-10 00:00:00',
    }),
    cbo,
    apps(),
  );
  const sets = {data: {value_rule_sets: [{value_rule_set_id: '12'}]}};
  assert.ok(
    impact(
      value({value_rule_set_id: '12'}),
      campaign({budget_optimize_on: true, budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET'}),
      apps(),
      sets,
    ).adgroup,
  );
  refused(
    value({value_rule_set_id: '13'}),
    campaign({budget_optimize_on: true, budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET'}),
    apps(),
    'STATE_TARGET_MISMATCH',
    sets,
  );
  refused(
    value({value_rule_set_id: '12'}),
    campaign({
      budget_optimize_on: true,
      budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
      special_industries: ['CREDIT'],
    }),
    apps(),
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    sets,
  );
});
test('Smart+ app custom conversion: read with the app platform ID, its event and activity decide', () => {
  const body = appGroup({
      optimization_goal: 'IN_APP_EVENT',
      optimization_event: 'ACTIVE_PAY',
      custom_conversion_id: '31',
      app_attribution_source: 'SAN',
      app_data_source: 'EVENT_SDK',
      budget_mode: undefined,
      budget: undefined,
    }),
    plan = groupPlan(body);
  const campaign = {
    data: {
      list: [
        {
          campaign_id: '55',
          objective_type: 'APP_PROMOTION',
          app_promotion_type: 'APP_INSTALL',
          budget_optimize_on: true,
          budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
        },
      ],
    },
  };
  const apps = {
    data: {apps: [{app_id: '777', app_platform_id: '4001', platform: 'ANDROID', is_attribution_flex_enable: true}]},
  };
  const attr = {
    data: {
      available_attribution_source_list: [{available_attribution_source: 'SAN', available_data_source: ['EVENT_SDK']}],
    },
  };
  const conversion = extra => ({
    data: {
      custom_conversion_id: '31',
      event_source_id: '4001',
      optimization_event: 'ACTIVE_PAY',
      eligible: true,
      ...extra,
    },
  });
  assert.ok(tiktokSmartPlusAdgroupImpact(plan, [campaign, apps, conversion(), attr]).adgroup);
  for (const [bad, code] of [
    [conversion({event_source_id: '4999'}), 'INVALID_TIKTOK_SMART_PLUS_ADGROUP'],
    [conversion({optimization_event: 'SHOPPING'}), 'INVALID_TIKTOK_SMART_PLUS_ADGROUP'],
    [conversion({eligible: false}), 'INVALID_TIKTOK_SMART_PLUS_ADGROUP'],
  ])
    assert.throws(
      () => tiktokSmartPlusAdgroupImpact(plan, [campaign, apps, bad, attr]),
      e => assertRefused(e, code),
    );
  assert.throws(
    () => tiktokSmartPlusAdgroupImpact(plan, [campaign, apps, attr]),
    e => assertRefused(e, 'STATE_TARGET_MISMATCH'),
  );
  // The follow-up read is built from the app list row, with the platform ID as the event source.
  const read = {path: '/v1.3/app/list/', query: {advertiser_id: tt}, action: 'tiktok_app_list_get'};
  const [next] = tiktokSmartPlusAppFollowUps({...plan, body}, read, apps);
  assert.deepEqual(next.query, {
    advertiser_id: tt,
    custom_conversion_id: '31',
    event_source_type: 'APP',
    event_source_id: '4001',
  });
  assert.deepEqual(tiktokSmartPlusAppFollowUps({...plan, body: appGroup()}, read, apps), []);
});
test('Smart+ app ad group reads the app list and a value rule set, and not the pixel conversion read', () => {
  const reads = body => tiktokSmartPlusAdgroupReads(groupPlan(body)).map(r => r.path);
  assert.ok(reads(appGroup()).includes('/v1.3/app/list/'));
  assert.ok(
    reads(appGroup({optimization_goal: 'VALUE', value_rule_set_id: '12'})).includes(
      '/v1.3/smart_plus/value_rule_set/get/',
    ),
  );
  assert.ok(!reads({...appGroup(), promotion_type: 'WEBSITE', optimization_goal: 'CLICK'}).includes('/v1.3/app/list/'));
  assert.ok(
    !reads(
      appGroup({optimization_goal: 'IN_APP_EVENT', optimization_event: 'X1', custom_conversion_id: '31'}),
    ).includes('/v1.3/custom_conversion/get/'),
  );
});
test('Smart+ pixel kind: an app promotion ad group admits an ad-level pixel as the Instant Form does; a website one does not', () => {
  assert.equal(tiktokPixelGroupKind({promotion_type: 'APP_ANDROID', optimization_goal: 'INSTALL'}), 'instant_form');
  assert.equal(tiktokPixelGroupKind({promotion_type: 'APP_IOS', optimization_goal: 'IN_APP_EVENT'}), 'instant_form');
  assert.equal(tiktokPixelGroupKind({promotion_type: 'APP_ANDROID', optimization_goal: 'VALUE'}), 'instant_form');
  assert.equal(tiktokPixelProbe({promotion_type: 'WEBSITE', optimization_goal: 'VALUE'}), false);
  assert.equal(tiktokPixelGroupKind({promotion_type: 'WEBSITE', optimization_goal: 'CONVERT'}), 'website');
});

// The deeplink and the custom product page of an ad (shape; the campaign and iOS rule of a custom product page is the state's).
test('Smart+ ad deeplink and custom product page shapes', () => {
  const refuses = fn => assert.throws(fn, e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_AD'));
  assert.doesNotThrow(() => assertDeeplinks([{deeplink: 'shop://item/1', deeplink_type: 'NORMAL'}]));
  assert.doesNotThrow(() =>
    assertDeeplinks([{deeplink: 'https://example.test/app', deeplink_type: 'DEFERRED_DEEPLINK'}]),
  );
  for (const bad of [
    [],
    'x',
    [{deeplink: 'a b', deeplink_type: 'NORMAL'}],
    [{deeplink: 'shop://x'}],
    [{deeplink: 'shop://x', deeplink_type: 'OTHER'}],
    [{deeplink: 'shop://x', deeplink_type: 'NORMAL', deeplink_utm_params: []}],
  ])
    refuses(() => assertDeeplinks(bad));
  const cpp = 'https://apps.apple.com/us/app/shop/id835599320?ppid=12345a6b-c789-12d3-e4f5-0123456789ab';
  assert.doesNotThrow(() => assertCustomProductPages([{custom_product_page_url: cpp}]));
  for (const bad of [
    [],
    [{custom_product_page_url: 'http://apps.apple.com/us/app/x/id1?ppid=1'}],
    [{custom_product_page_url: 'https://apps.apple.com/us/app/x/id1'}],
    [{custom_product_page_url: 'https://example.test/?ppid=1'}],
    [{custom_product_page_url: cpp, extra: 1}],
  ])
    refuses(() => assertCustomProductPages(bad));
});
test('Smart+ ad: the campaign read follows the ad group read when a custom product page is named', () => {
  const plan = {
    gateway: 'tiktok_native_action',
    accountId: tt,
    method: 'POST',
    path: '/v1.3/smart_plus/ad/create/',
    body: {adgroup_id: '88', custom_product_page_list: [{custom_product_page_url: 'x'}]},
  };
  const read = {
    path: '/v1.3/smart_plus/adgroup/get/',
    query: {advertiser_id: tt},
    action: 'tiktok_smart_plus_adgroup_get',
  };
  const [next] = tiktokSmartPlusAdFollowUps(plan, read, {
    data: {list: [{adgroup_id: '88', campaign_id: '55', promotion_type: 'APP_IOS'}]},
  });
  assert.equal(next.path, '/v1.3/smart_plus/campaign/get/');
  assert.deepEqual(next.query.filtering, {campaign_ids: ['55']});
  assert.deepEqual(tiktokSmartPlusAdFollowUps({...plan, body: {adgroup_id: '88'}}, read, {}), []);
});

// Review S2-5 (b) and (c): App Search ads (create-an-upgraded-smart-non-dc-app-search-ads-campaign, read 2026-12-03): no landing page for an install
// campaign or an iOS app, and the deeplink type is NORMAL only.
test('Smart+ App Search ads: no landing page for install or iOS ads, deeplinks NORMAL only; a non-Search campaign keeps both', () => {
  const landing = [{landing_page_url: 'https://example.test/x'}],
    ad = extra => ({
      gateway: 'tiktok_native_action',
      accountId: tt,
      method: 'POST',
      path: '/v1.3/smart_plus/ad/create/',
      body: {adgroup_id: '88', ad_configuration: {}, ...extra},
    }),
    state = (promotion_type, app_promotion_type, search) => [
      {
        data: {
          list: [{adgroup_id: '88', campaign_id: '55', promotion_type, optimization_goal: 'IN_APP_EVENT'}],
        },
      },
      {
        data: {
          list: [{campaign_id: '55', objective_type: 'APP_PROMOTION', app_promotion_type, is_search_campaign: search}],
        },
      },
    ];
  // Past the Search rules, the review goes on to the ads read this synthetic state does not hold: that refusal is the pass.
  const ok = (p, s) =>
    assert.throws(
      () => tiktokSmartPlusAdPrerequisites(p, s),
      e => /ads of ad group 88 were not read/.test(e.message),
    );
  const no = (p, s, field) =>
    assert.throws(
      () => tiktokSmartPlusAdPrerequisites(p, s),
      e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_AD') && e.details.field === field,
    );
  no(ad({landing_page_url_list: landing}), state('APP_ANDROID', 'APP_INSTALL', true), 'landing_page_url_list');
  no(ad({landing_page_url_list: landing}), state('APP_IOS', 'APP_RETARGETING', true), 'landing_page_url_list');
  ok(ad({landing_page_url_list: landing}), state('APP_ANDROID', 'APP_RETARGETING', true));
  ok(ad({landing_page_url_list: landing}), state('APP_ANDROID', 'APP_INSTALL', false));
  const deeplink = type => ({deeplink_list: [{deeplink: 'app://x', deeplink_type: type}]});
  ok(ad(deeplink('NORMAL')), state('APP_ANDROID', 'APP_INSTALL', true));
  no(ad(deeplink('DEFERRED_DEEPLINK')), state('APP_ANDROID', 'APP_INSTALL', true), 'deeplink_list/deeplink_type');
  ok(ad(deeplink('DEFERRED_DEEPLINK')), state('APP_ANDROID', 'APP_INSTALL', false));
  // The campaign is read for an app ad that names either.
  const read = {
    path: '/v1.3/smart_plus/adgroup/get/',
    query: {advertiser_id: tt},
    action: 'tiktok_smart_plus_adgroup_get',
  };
  const data = {data: {list: [{adgroup_id: '88', campaign_id: '55', promotion_type: 'APP_ANDROID'}]}};
  assert.equal(tiktokSmartPlusAdFollowUps(ad(deeplink('NORMAL')), read, data).length, 1);
  assert.equal(tiktokSmartPlusAdFollowUps(ad({}), read, data).length, 0);
});
// Review S2-5 (a): App Search targeting has no interests and no actions.
test('Smart+ App Search ad group: interests and actions are refused, the documented targeting is allowed', () => {
  const campaign = type => ({
      data: {
        list: [
          {
            campaign_id: '55',
            objective_type: 'APP_PROMOTION',
            app_promotion_type: type,
            is_search_campaign: true,
            budget_optimize_on: false,
            budget_mode: 'BUDGET_MODE_INFINITE',
          },
        ],
      },
    }),
    apps = {data: {apps: [{app_id: '777', platform: 'ANDROID', is_attribution_flex_enable: false}]}},
    group = (spec, extra = {}) =>
      groupPlan(
        appGroup({
          app_attribution_source: undefined,
          app_data_source: undefined,
          search_keywords: [{keyword: 'game', match_type: 'PHRASE_WORD'}],
          targeting_optimization_mode: 'MANUAL',
          placement_type: 'PLACEMENT_TYPE_NORMAL',
          placements: ['PLACEMENT_TIKTOK'],
          targeting_spec: {location_ids: ['1'], ...spec},
          ...extra,
        }),
      ),
    run = (p, type) => tiktokSmartPlusAdgroupImpact(p, [campaign(type), apps]);
  assert.ok(run(group({age_groups: ['AGE_25_34']}), 'APP_INSTALL').adgroup.app);
  for (const key of ['interest_category_ids', 'interest_keyword_ids', 'actions'])
    assert.throws(
      () => run(group({[key]: key === 'actions' ? [{}] : ['1']}), 'APP_INSTALL'),
      e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') && e.details.field === 'targeting_spec/' + key,
    );
  // An included audience is not in the install table, and is in the retargeting one.
  assert.throws(
    () => run(group({audience_ids: ['7']}), 'APP_INSTALL'),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP'),
  );
  // Retargeting is not refused by this rule: the audience itself is then the state's to prove (a different refusal).
  assert.throws(
    () =>
      run(
        group({audience_ids: ['7']}, {optimization_goal: 'IN_APP_EVENT', optimization_event: 'ACTIVE_PAY'}),
        'APP_RETARGETING',
      ),
    e => assertRefused(e, 'STATE_TARGET_MISMATCH'),
  );
});

// What the app ad group fill finds from TikTok's own answers (a fake stage that answers each read with a canned envelope).
const fillStage = answers => ({
  open: () => async read => {
    const hit = answers[read.path.replace(/^\/open_api/, '')];
    return {status: 200, headers: {}, data: {code: 0, message: 'OK', data: hit}};
  },
  callWith: (field, value) => ({
    field,
    value,
    tool: 'tiktok_native_action',
    arguments: {payload: {[field.replace('payload.', '')]: value}},
  }),
  visible: () => [tt],
  attached: () => ({candidates: [], state: 'unread'}),
  learn: () => {},
});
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
test('Smart+ app fill: the ad group takes the advertiser’s one app of its platform, several are a choice, none is said; a given app is untouched', async () => {
  const run = async (apps, body) => {
    const plan = createPlan('/v1.3/smart_plus/adgroup/create/', body);
    return {plan, said: await resolveTiktokAttached(plan, fillStage({'/v1.3/app/list/': {apps}}))};
  };
  const base = {campaign_id: '55', promotion_type: 'APP_ANDROID', optimization_goal: 'INSTALL'};
  const one = await run(
    [
      {app_id: '777', app_name: 'Shop', platform: 'ANDROID'},
      {app_id: '778', platform: 'IOS'},
    ],
    base,
  );
  assert.equal(one.plan.body.app_id, '777');
  assert.match(one.said.message, /TikTok app 777, found automatically/);
  const given = await run(
    [
      {app_id: '777', platform: 'ANDROID'},
      {app_id: '888', platform: 'ANDROID'},
    ],
    {...base, app_id: '888'},
  );
  assert.equal(given.plan.body.app_id, '888');
  await assert.rejects(
    run(
      [
        {app_id: '777', platform: 'ANDROID'},
        {app_id: '888', platform: 'ANDROID'},
      ],
      base,
    ),
    e => assertRefused(e, 'TIKTOK_APP_CHOICE_REQUIRED'),
  );
  await assert.rejects(run([{app_id: '778', platform: 'IOS'}], base), e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'));
  const web = await run([{app_id: '777'}], {
    campaign_id: '55',
    promotion_type: 'WEBSITE',
    optimization_goal: 'CONVERT',
  });
  assert.equal(web.said, undefined);
});
test('Smart+ app fill: the one attribution pair an eligible app offers, a choice for several, typed values untouched', async () => {
  const body = {campaign_id: '55', promotion_type: 'APP_ANDROID', optimization_goal: 'INSTALL', app_id: '777'};
  const answers = options => ({
    '/v1.3/app/list/': {apps: [{app_id: '777', is_attribution_flex_enable: true}]},
    '/v1.3/tool/available/attribution_source/': {available_attribution_source_list: options},
  });
  const plan = createPlan('/v1.3/smart_plus/adgroup/create/', body);
  const said = await resolveTiktokAttached(
    plan,
    fillStage(answers([{available_attribution_source: 'SAN', available_data_source: ['EVENT_SDK']}])),
  );
  assert.deepEqual([plan.body.app_attribution_source, plan.body.app_data_source], ['SAN', 'EVENT_SDK']);
  assert.match(said.message, /found automatically/);
  await assert.rejects(
    resolveTiktokAttached(
      createPlan('/v1.3/smart_plus/adgroup/create/', body),
      fillStage(
        answers([
          {available_attribution_source: 'SAN', available_data_source: ['EVENT_SDK']},
          {available_attribution_source: 'MMP', available_data_source: ['MMP']},
        ]),
      ),
    ),
    e => assertRefused(e, 'TIKTOK_APP_ATTRIBUTION_CHOICE_REQUIRED'),
  );
  const typed = createPlan('/v1.3/smart_plus/adgroup/create/', {
    ...body,
    app_attribution_source: 'MMP',
    app_data_source: 'MMP',
  });
  assert.equal(await resolveTiktokAttached(typed, fillStage(answers([]))), undefined);
  assert.equal(typed.body.app_attribution_source, 'MMP');
});
// Review S2-1: a choice's next_call replayed (as the caller would) must leave the pair whole, never one half ("set together" refusal).
test('Smart+ app fill: every attribution candidate next_call, replayed, leaves the whole pair', async () => {
  const body = {campaign_id: '55', promotion_type: 'APP_ANDROID', optimization_goal: 'INSTALL', app_id: '777'};
  const stage = answers => ({
    ...fillStage(answers),
    callWith: (field, value) => ({
      tool: 'tiktok_native_action',
      arguments: {payload: {...body, [field.replace('payload.', '')]: value}},
    }),
  });
  const answers = options => ({
    '/v1.3/app/list/': {apps: [{app_id: '777', is_attribution_flex_enable: true}]},
    '/v1.3/tool/available/attribution_source/': {available_attribution_source_list: options},
  });
  const replay = async options => {
    const e = await resolveTiktokAttached(
      createPlan('/v1.3/smart_plus/adgroup/create/', body),
      stage(answers(options)),
    ).then(
      () => assert.fail('a choice was expected'),
      x => x,
    );
    assert.ok(e.details.candidates.length > 1);
    for (const c of e.details.candidates) {
      const again = createPlan('/v1.3/smart_plus/adgroup/create/', c.next_call.arguments.payload);
      await resolveTiktokAttached(again, stage(answers(options)));
      assert.ok(again.body.app_attribution_source !== undefined, 'source set for ' + c.id);
      assert.ok(again.body.app_data_source !== undefined, 'data source set for ' + c.id);
    }
  };
  // several sources (one of them with one data source, one with two): each candidate is a whole pair or fills the rest on the next pass
  await replay([
    {available_attribution_source: 'SAN', available_data_source: ['EVENT_SDK']},
    {available_attribution_source: 'MMP', available_data_source: ['MMP']},
  ]);
  // one source with several data sources: a choice of the data source, and the pair is whole in the next_call
  await replay([{available_attribution_source: 'MMP', available_data_source: ['MMP', 'EVENT_SDK']}]);
  // a typed source alone is narrowed by the read and the data source filled
  const half = createPlan('/v1.3/smart_plus/adgroup/create/', {...body, app_attribution_source: 'SAN'});
  await resolveTiktokAttached(
    half,
    stage(
      answers([
        {available_attribution_source: 'SAN', available_data_source: ['EVENT_SDK']},
        {available_attribution_source: 'MMP', available_data_source: ['MMP']},
      ]),
    ),
  );
  assert.deepEqual([half.body.app_attribution_source, half.body.app_data_source], ['SAN', 'EVENT_SDK']);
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
test('Smart+ campaign: TRAFFIC is an API limit with the Ads Manager path; APP_PROMOTION takes APP_INSTALL or APP_RETARGETING and no campaign app', () => {
  assert.throws(
    () => assertTiktokSmartPlusCampaign(plan, campaign({objective_type: 'TRAFFIC'})),
    e =>
      e.details.kind === 'impossible' &&
      e.details.alternatives.some(a => a.kind === 'api_limit') &&
      /Ads Manager/.test(e.message),
  );
  for (const type of ['APP_INSTALL', 'APP_RETARGETING'])
    assert.doesNotThrow(() =>
      assertTiktokSmartPlusCampaign(plan, campaign({objective_type: 'APP_PROMOTION', app_promotion_type: type})),
    );
  for (const bad of [
    campaign({objective_type: 'APP_PROMOTION'}),
    // r25-smartplus-app-rest: MINIS is qualified now (tests/smartplus-app-rest.test.mjs); a MINIS campaign with an app stays refused.
    campaign({objective_type: 'APP_PROMOTION', app_promotion_type: 'MINIS', app_id: '777'}),
    campaign({objective_type: 'APP_PROMOTION', app_promotion_type: 'APP_INSTALL', app_id: '777'}),
    campaign({objective_type: 'APP_PROMOTION', app_promotion_type: 'APP_INSTALL', sales_destination: 'WEBSITE'}),
    campaign({objective_type: 'WEB_CONVERSIONS', sales_destination: 'WEBSITE', app_promotion_type: 'APP_INSTALL'}),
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
