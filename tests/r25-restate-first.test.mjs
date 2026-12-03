import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {editsFixture, config} from './fixtures/tiktok-smart-plus-edits.mjs';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {MirrorError} from '../dist/src/errors.js';
import {collectViolations, refuseViolations, impossibleRule} from '../dist/src/violation-set.js';

/**
 * r25-restate-first (owner 2026-12-02: the owner tried to attach a pixel to TikTok Smart+ ads and needed three refusals to learn it was impossible, none
 * saying where it could be done; "do not fix just the issue, everything needs to be fixed", for every provider the API allows).
 *   1. every rule of an edit is judged at once, the impossible ones first;
 *   2. each impossible rule says where it can be done instead (another AMCP route, the provider's page, or API limit);
 *   3. a read of rows whose real settings live elsewhere says where (read_note);
 *   4. a website ad's pixel whose ad group holds none is sent once as a declared probe, and the read-back decides.
 * Synthetic IDs only; no provider is contacted.
 */
const field = 'ad_configuration.tracking_info.tracking_pixel_id';
const utm = [{key: 'utm_source', value: 'tiktok'}];
const pixelEdit = (id, pixel, extra = {}) => ({
  smart_plus_ad_id: id,
  ad_configuration: config({tracking_info: {tracking_pixel_id: pixel}, utm_params: utm, ...extra}),
});
const kinds = r => r.error.details.violations.map(v => v.kind);
const fields = r => r.error.details.violations.map(v => v.field);

// ---- 1 and 2: all violations at once, impossibilities first, with alternatives ------------------------------------------------------------------

test('an edit that adds TRANSLATE_AND_DUB and names a pixel for a website conversion ad gets one refusal listing both, impossible first, each with its alternatives, and the fixable one last', async () => {
  const f = editsFixture();
  try {
    // 5101 is in a CONVERT ad group with a pixel of its own. (r25-restate-verbatim: product information is restated from the read, and a key the update
    // page does not list is not sent, so neither is one of the impossible rules any more.)
    // The edit also asks for OFF on an ad of posts (a rule that a change of the arguments meets).
    const r = await f.prepare({
      smart_plus_ad_id: '5101',
      ad_configuration: config({
        tracking_info: {tracking_pixel_id: '7002'},
        dark_post_status: 'OFF',
        creative_auto_enhancement_strategy_list: ['VIDEO_QUALITY', 'TRANSLATE_AND_DUB'],
      }),
    });
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.deepEqual(fields(r), [
      'ad_configuration.creative_auto_enhancement_strategy_list',
      field,
      'ad_configuration.dark_post_status',
    ]);
    assert.deepEqual(kinds(r), ['impossible', 'impossible', 'fixable']);
    assert.equal(r.error.details.violations_count, 3);
    assert.equal(r.error.details.impossible_count, 2);
    assert.equal(r.error.details.field, 'ad_configuration.creative_auto_enhancement_strategy_list');
    assert.match(r.error.message, /^Part of this request cannot be done through this call, whatever its arguments/);
    // Each impossible rule says where it can be done instead; the fixable one has no alternatives.
    const [info, pixel, restate] = r.error.details.violations;
    assert.ok(info.alternatives.length >= 1 && info.alternatives.every(a => a.kind && a.text));
    assert.ok(pixel.alternatives.some(a => a.kind === 'api_limit' && /API limit/.test(a.text)));
    const route = pixel.alternatives.find(a => a.kind === 'amcp_route');
    assert.equal(route.next_call.tool, 'amcp_write');
    assert.equal(route.next_call.arguments.arguments.action, 'tiktok_smart_plus_adgroup_create');
    assert.equal(restate.alternatives, undefined);
    // The remedy says what to do with an impossible rule (not "correct every rule").
    assert.match(r.error.next_action, /^Nothing was sent\. Part of what this request asks for cannot be done/);
  } finally {
    f.store.close();
  }
});

test('a pixel edit of an ad that holds a setting the update page does not list is prepared (the probe case): the setting is not sent and the review lists it', async () => {
  const f = editsFixture();
  try {
    // 5100 is in a CLICK ad group with no pixel (the probe case), and holds a key AMCP has no model of.
    f.ads[5100].ad_configuration.auto_add_rule = {enabled: true};
    const r = await f.prepare(pixelEdit('5100', '7001'));
    assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 400));
    assert.deepEqual(r.data.creative_impact.not_sent, {auto_add_rule: {enabled: true}});
    assert.equal(Object.hasOwn(r.data.request.body.ad_configuration, 'auto_add_rule'), false);
  } finally {
    f.store.close();
  }
});

test('a conversion-goal ad keeps its refusal for a pixel, with the alternatives, and nothing is sent', async () => {
  const f = editsFixture();
  try {
    const r = await f.prepare(pixelEdit('5101', '7002'));
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(r.error.details.field, field);
    assert.equal(r.error.details.kind, 'impossible');
    assert.match(
      r.error.message,
      /^TikTok applies an ad-level pixel only to Instant Form lead ads and app promotion ads/,
    );
    assert.deepEqual(r.error.details.alternatives.map(a => a.kind).sort(), ['amcp_route', 'api_limit', 'provider_ui']);
    // r25-tracking-gaps item 3: the refusal also names TikTok Ads Manager (the ad, Tracking settings, Website events).
    assert.match(r.error.next_action, /^Nothing was sent\./);
    assert.equal(f.writes.length, 0);
    // A catalog ad group's ad is refused as another kind of group, with its own alternative.
    const catalog = await f.prepare(pixelEdit('5305', '7001'));
    assertRefused(catalog, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(catalog.error.details.kind, 'impossible');
    assert.deepEqual(
      catalog.error.details.alternatives.map(a => a.kind),
      ['api_limit'],
    );
  } finally {
    f.store.close();
  }
});

test('an ad group edit breaks several rules and hears of them once: the fields it does not take first, each with where it is changed, then the fixable one', async () => {
  const f = editsFixture();
  try {
    const r = await f.prepareGroup({adgroup_id: '320', pixel_id: '7001', budget: 5, adgroup_name: ''});
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE', {writes: () => f.writes.length});
    assert.deepEqual(fields(r), ['pixel_id', 'budget', 'adgroup_name']);
    assert.deepEqual(kinds(r), ['impossible', 'impossible', 'fixable']);
    const [pixel, budget] = r.error.details.violations;
    assert.deepEqual(
      pixel.alternatives.map(a => a.kind),
      ['api_limit'],
    );
    assert.match(pixel.alternatives[0].text, /pixel of an existing ad group cannot be changed/);
    assert.equal(budget.alternatives[0].kind, 'amcp_route');
    assert.equal(
      budget.alternatives[0].next_call.arguments.arguments.action,
      'tiktok_smart_plus_adgroup_budget_update',
    );
    assert.match(r.error.next_action, /^Nothing was sent\. Part of what this request asks for cannot be done/);
    // One rule alone is still raised as itself, with its alternatives.
    const one = await f.prepareGroup({adgroup_id: '320', pixel_id: '7001'});
    assertRefused(one, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE');
    assert.equal(one.error.details.field, 'pixel_id');
    assert.equal(one.error.details.kind, 'impossible', JSON.stringify(one.error).slice(0, 600));
    assert.equal(one.error.details.violations, undefined);
    // Negative: an edit the contract takes is still prepared, and a name alone is refused by its own rule only.
    assert.equal((await f.prepareGroup({adgroup_id: '320', adgroup_name: 'Renamed'})).success, true);
    const bad = await f.prepareGroup({adgroup_id: '320', adgroup_name: ''});
    assert.equal(bad.error.details.kind, undefined, 'a fixable rule alone has no kind, as it never had');
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('a campaign edit hears of the field it does not take and of a fixable rule together', async () => {
  const f = editsFixture();
  try {
    const r = await f.prepare(
      {campaign_id: '81', operation_status: 'ENABLE', budget: -1},
      {},
      'tiktok_smart_plus_campaign_update',
    );
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN_UPDATE', {writes: () => f.writes.length});
    assert.deepEqual(fields(r), ['operation_status', 'budget']);
    assert.deepEqual(kinds(r), ['impossible', 'fixable']);
    assert.equal(
      r.error.details.violations[0].alternatives[0].next_call.arguments.arguments.action,
      'tiktok_smart_plus_campaign_status_update',
    );
  } finally {
    f.store.close();
  }
});

test('the shared helper: impossible first in the order found, one violation raised alone, a family that sets no kind answers as before, and a state failure stands alone', () => {
  const code = 'INVALID_SYNTHETIC';
  const rule = (found, field, message, how) =>
    collectViolations(code, found, () => {
      if (how === 'impossible')
        impossibleRule(code, field, message, [{kind: 'api_limit', text: 'API limit: synthetic'}]);
      throw new MirrorError(code, message, {field});
    });
  const found = [];
  rule(found, 'a', 'A is fixable', 'fixable');
  rule(found, 'b', 'B is impossible', 'impossible');
  rule(found, 'c', 'C is fixable', 'fixable');
  rule(found, 'd', 'D is impossible', 'impossible');
  assert.deepEqual(
    found.map(v => v.kind),
    [undefined, 'impossible', undefined, 'impossible'],
  );
  assert.throws(
    () => refuseViolations(code, found),
    e => {
      assert.deepEqual(
        e.details.violations.map(v => v.field),
        ['b', 'd', 'a', 'c'],
      );
      assert.deepEqual(
        e.details.violations.map(v => v.kind),
        ['impossible', 'impossible', 'fixable', 'fixable'],
      );
      assert.equal(e.details.impossible_count, 2);
      assert.match(e.message, /^Part of this request cannot be done through this call.*B is impossible$/);
      return true;
    },
  );
  // No kind anywhere: the answer is the one of before (the message is the first sentence, each violation is its field and its sentence).
  const plain = [];
  rule(plain, 'x', 'X', 'fixable');
  rule(plain, 'y', 'Y', 'fixable');
  assert.throws(
    () => refuseViolations(code, plain),
    e => {
      assert.equal(e.message, 'X');
      assert.deepEqual(e.details.violations, [
        {field: 'x', message: 'X'},
        {field: 'y', message: 'Y'},
      ]);
      assert.equal(e.details.impossible_count, undefined);
      return true;
    },
  );
  // A refusal of another code is no rule of the contract: it stands, and nothing after it is judged.
  assert.throws(
    () =>
      collectViolations(code, [], () => {
        throw new MirrorError('STATE_TARGET_MISMATCH', 'not read', {});
      }),
    {code: 'STATE_TARGET_MISMATCH'},
  );
  // More than the cap are counted and the rest named.
  const many = [];
  for (let i = 0; i < 23; i++) rule(many, 'f' + i, 'F' + i, 'fixable');
  assert.throws(
    () => refuseViolations(code, many),
    e => e.details.violations.length === 20 && e.details.violations_count === 23 && e.details.violations_omitted === 3,
  );
});

// ---- 4: the website-ad pixel probe -----------------------------------------------------------------------------------------------------------

test('a website ad whose ad group holds no pixel is sent once as a declared probe, read back, and a pixel TikTok kept is verified', async () => {
  const f = editsFixture();
  try {
    // 5100 is in ad group 304, which reads no pixel; r25-tracking-gaps item 3: the click goal is proven live (below), so the probe is a landing page view group.
    f.groups[304].optimization_goal = 'TRAFFIC_LANDING_PAGE_VIEW';
    const p = await f.prepared(pixelEdit('5100', '7001'));
    const pixel = p.data.creative_impact.tracking_pixel;
    assert.equal(pixel.probe, true);
    assert.match(pixel.meaning, /name no scenario/);
    assert.match(pixel.meaning, /sent once as an experiment/);
    assert.equal(f.writes.length, 0, 'the review sends nothing');
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.equal(f.writes.length, 1, 'sent once');
    // r25-restate-verbatim: the ad's other tracking settings (the partner its read holds) go back beside the pixel the edit names.
    assert.deepEqual(f.writes[0].ad_configuration.tracking_info, {
      brand_safety_postbid_partner: 'UNSET',
      tracking_pixel_id: '7001',
    });
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
    assert.equal(v.data.checks[0].pixel_probe.applied, true);
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('a probe whose pixel TikTok keeps as "0" is reported plainly as an API limit with the Ads Manager alternative, is never a success, and is never retried', async () => {
  const f = editsFixture();
  try {
    f.groups[304].optimization_goal = 'TRAFFIC_LANDING_PAGE_VIEW';
    f.behaviour.pixel = 'dropped';
    const p = await f.prepared(pixelEdit('5100', '7001'));
    assert.equal((await f.execute(p.data.review_id)).success, true);
    for (let i = 0; i < 2; i++) {
      const v = await f.verify(p.data.review_id);
      assert.notEqual(v.data.status, 'verified', JSON.stringify(v.data.checks));
      assert.deepEqual(v.data.checks[0].changed_fields, ['/ad_configuration/tracking_info/tracking_pixel_id']);
      const probe = v.data.checks[0].pixel_probe;
      assert.equal(probe.applied, false);
      assert.equal(probe.read_back, '0');
      assert.match(probe.meaning, /^API limit: TikTok accepted the pixel and did not apply it/);
      assert.ok(
        probe.alternatives.some(a => a.kind === 'provider_ui' && /Tracking settings.*Website events/.test(a.text)),
      );
      assert.ok(probe.alternatives.some(a => a.kind === 'api_limit'));
    }
    assert.equal(f.writes.length, 1, 'nothing was sent again');
  } finally {
    f.store.close();
  }
});

test('a click (Traffic) ad group that holds no pixel takes the ad-level pixel as a supported write, verified live on 2026-12-03: no probe, the read-back still decides', async () => {
  const f = editsFixture();
  try {
    // 5100 is in the CLICK ad group 304. TikTok kept the ad-level pixel on a test ad and on three Traffic ads (lead, production f2dac425).
    const p = await f.prepared(pixelEdit('5100', '7001'));
    const pixel = p.data.creative_impact.tracking_pixel;
    assert.equal(pixel.probe, undefined);
    assert.equal(pixel.verified_live, '2026-12-03');
    assert.match(pixel.meaning, /verified live on 2026-12-03/);
    assert.doesNotMatch(pixel.meaning, /experiment/);
    assert.equal((await f.execute(p.data.review_id)).success, true);
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
    assert.equal(v.data.checks[0].pixel_probe, undefined);
  } finally {
    f.store.close();
  }
  // The same edit of a landing page view ad group is still the probe, and a conversion ad group's is still refused (fresh ad: this one now holds the pixel).
  const g = editsFixture();
  try {
    g.groups[304].optimization_goal = 'TRAFFIC_LANDING_PAGE_VIEW';
    assert.equal((await g.prepared(pixelEdit('5100', '7001'))).data.creative_impact.tracking_pixel.probe, true);
    g.groups[304].optimization_goal = 'CONVERT';
    assertRefused(await g.prepare(pixelEdit('5100', '7001')), 'INVALID_TIKTOK_SMART_PLUS_AD', {
      writes: () => g.writes.length,
    });
  } finally {
    g.store.close();
  }
});
test('the probe is judged by the pixel list like any pixel: one TikTok does not return is refused, an unbound one is refused, and the probe never covers an ad group that holds a pixel', async () => {
  const f = editsFixture();
  try {
    assertRefused(await f.prepare(pixelEdit('5100', '7009')), 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length});
    const unbound = await f.prepare(pixelEdit('5100', '7006'));
    assertRefused(unbound, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.match(unbound.error.message, /unbound/);
    // Ad group 304 now holds a pixel: the same edit is no probe, it is refused.
    f.groups[304].optimization_goal = 'TRAFFIC_LANDING_PAGE_VIEW';
    f.groups[304].pixel_id = '7001';
    const held = await f.prepare(pixelEdit('5100', '7001'));
    assertRefused(held, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(held.error.details.kind, 'impossible');
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

// ---- 3: read steering ---------------------------------------------------------------------------------------------------------------------------

const operator = {tenantId: 'r25-restate-first', userId: 'operator', role: 'operator'},
  admin = {...operator, role: 'admin'};
// A read note appears only for its own rows and its call adds no request: the tests below read each answer and, where a call is named, follow it.
/** A service over a synthetic advertiser: `answer(url)` returns the JSON of one request, and the requests are kept. */
function readFixture(gateway, account, answer) {
  const store = new Store(':memory:', Buffer.alloc(32, 77).toString('base64')),
    requests = [];
  store.putConnection(
    admin,
    {id: 'c', tenantId: operator.tenantId, gateway, accounts: [account], enabled: true, label: 'Synthetic', scopes: []},
    {accessToken: 'synthetic'},
  );
  const transport = new NativeTransport(async (url, init) => {
    const u = new URL(String(url));
    requests.push({path: u.pathname, method: init?.method ?? 'GET', body: init?.body ? String(init.body) : undefined});
    return Response.json(answer(u, init));
  });
  const real = new MirrorService(new Registry(), store, transport),
    // The read answer holds the note under `data` (the outcome of the read); the tests read it as `result.read_note`.
    service = {
      call: async (tool, input, actor) => {
        const r = await real.call(tool, input, actor);
        return r.success && r.data?.read_note ? {...r, read_note: r.data.read_note} : r;
      },
    };
  return {store, requests, service};
}
const page = list => ({
  code: 0,
  message: 'OK',
  request_id: 'r',
  data: {list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}},
});
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

test('TikTok: the classic ad group and ad reads name the Smart+ read, for the rows of an Upgraded Smart+ campaign only, with a call built from the returned IDs', async () => {
  const smart = {campaign_automation_type: 'UPGRADED_SMART_PLUS'},
    manual = {campaign_automation_type: 'MANUAL'};
  const f = readFixture('tiktok_native_action', '123', u =>
    u.pathname.endsWith('/adgroup/get/')
      ? page([
          {adgroup_id: '9101', campaign_id: '81', ...smart},
          {adgroup_id: '9102', campaign_id: '82', ...manual},
          {adgroup_id: '9103', campaign_id: '81', ...smart},
        ])
      : u.pathname.endsWith('/ad/get/')
        ? page([
            {ad_id: '8101', adgroup_id: '9101', ...smart},
            {ad_id: '8102', adgroup_id: '9102', ...manual},
          ])
        : page([]),
  );
  try {
    const groups = await f.service.call(
      'tiktok_native_action',
      {action: 'tiktok_adgroup_get', account_id: '123'},
      operator,
    );
    assert.equal(groups.success, true, JSON.stringify(groups.error ?? groups).slice(0, 400));
    assert.match(groups.read_note.text, /Upgraded Smart\+ campaign.*tiktok_smart_plus_adgroup_get/);
    assert.equal(groups.read_note.next_call.arguments.action, 'tiktok_smart_plus_adgroup_get');
    assert.deepEqual(groups.read_note.next_call.arguments.filtering, {adgroup_ids: ['9101', '9103']});
    // The note adds no request, and its call is an ordinary read that passes the same checks.
    assert.equal(f.requests.length, 1);
    const followed = await f.service.call(
      groups.read_note.next_call.tool,
      groups.read_note.next_call.arguments,
      operator,
    );
    assert.equal(followed.success, true, JSON.stringify(followed.error ?? followed).slice(0, 400));
    assert.ok(f.requests.at(-1).path.endsWith('/smart_plus/adgroup/get/'));
    const ads = await f.service.call('tiktok_native_action', {action: 'tiktok_ad_get', account_id: '123'}, operator);
    assert.equal(ads.success, true, JSON.stringify(ads.error ?? ads).slice(0, 400));
    assert.equal(ads.read_note.next_call.arguments.action, 'tiktok_smart_plus_ad_get');
    assert.deepEqual(ads.read_note.next_call.arguments.filtering, {adgroup_ids: ['9101']});
    // A read of classic rows has no note.
    const g = readFixture('tiktok_native_action', '123', () =>
      page([{adgroup_id: '9102', ...manual}, {adgroup_id: '9104'}]),
    );
    try {
      const plain = await g.service.call(
        'tiktok_native_action',
        {action: 'tiktok_adgroup_get', account_id: '123'},
        operator,
      );
      assert.equal(plain.success, true);
      assert.equal(plain.read_note, undefined);
    } finally {
      g.store.close();
    }
  } finally {
    f.store.close();
  }
});

test('Snapchat: an ad squad read without return_placement_v2 names the read that returns it, once, and a read that holds placement_v2 has no note', async () => {
  const squad = (id, extra = {}) => ({
    sub_request_status: 'SUCCESS',
    adsquad: {id, name: 'S' + id, status: 'PAUSED', ...extra},
  });
  let withPlacement = false;
  const f = readFixture('snapchat_native_action', uuid(1), u =>
    u.pathname.includes('/adsquads')
      ? {
          request_status: 'SUCCESS',
          adsquads: [
            squad(uuid(11), withPlacement ? {placement_v2: {config: 'AUTOMATIC'}} : {}),
            ...(withPlacement ? [] : [squad(uuid(12))]),
          ],
        }
      : {request_status: 'SUCCESS'},
  );
  try {
    const r = await f.service.call(
      'snapchat_native_action',
      {action: 'snapchat_adsquad_list', account_id: uuid(1)},
      operator,
    );
    assert.equal(r.success, true, JSON.stringify(r.error ?? r).slice(0, 400));
    assert.match(r.read_note.text, /return_placement_v2=true/);
    assert.equal(r.read_note.next_call.arguments.action, 'snapchat_adsquad_get');
    assert.equal(r.read_note.next_call.arguments.ad_squad_id, uuid(11));
    assert.notEqual(r.read_note.next_call, null, 'the call compiles: no null fallback hides a broken shape');
    assert.deepEqual(r.read_note.next_call.arguments.params, {return_placement_v2: true});
    assert.equal(f.requests.length, 1);
    const followed = await f.service.call(r.read_note.next_call.tool, r.read_note.next_call.arguments, operator);
    assert.equal(followed.success, true, JSON.stringify(followed.error ?? followed).slice(0, 400));
    assert.equal(new URL('http://x' + f.requests.at(-1).path).pathname, '/v1/adsquads/' + uuid(11));
    // The read that asked, and rows that carry placement_v2, have no note.
    withPlacement = true;
    const again = await f.service.call(
      'snapchat_native_action',
      {action: 'snapchat_adsquad_list', account_id: uuid(1)},
      operator,
    );
    assert.equal(again.success, true);
    assert.equal(again.read_note, undefined);
    // A read that asked for it has no note, even when the answer lacks the field.
    withPlacement = false;
    const asked = await f.service.call(
      'snapchat_native_action',
      {action: 'snapchat_adsquad_list', account_id: uuid(1), params: {return_placement_v2: true}},
      operator,
    );
    assert.equal(asked.success, true, JSON.stringify(asked.error ?? asked).slice(0, 400));
    assert.equal(asked.read_note, undefined);
  } finally {
    f.store.close();
  }
});

test('Google Ads: a query of ad_group_ad that names Performance Max, or returns a row of one, points to asset_group; any other query has no note', async () => {
  const f = readFixture('google_ads_native_action', '123', () => ({results: []}));
  const search = query =>
    f.service.call(
      'google_ads_native_action',
      {action: 'google_ads_v23_google_ads_search', customer_id: '123', payload: {query}},
      operator,
    );
  try {
    const named = await search(
      "SELECT ad_group_ad.ad.id, campaign.id FROM ad_group_ad WHERE campaign.advertising_channel_type = 'PERFORMANCE_MAX'",
    );
    assert.equal(named.success, true, JSON.stringify(named.error ?? named).slice(0, 400));
    assert.match(named.read_note.text, /Performance Max campaign has no ads in its ad groups/);
    assert.match(
      named.read_note.next_call.arguments.payload.query,
      /FROM asset_group WHERE campaign\.advertising_channel_type = 'PERFORMANCE_MAX'/,
    );
    assert.equal(f.requests.length, 1, 'the note adds no request');
    const followed = await f.service.call(
      named.read_note.next_call.tool,
      named.read_note.next_call.arguments,
      operator,
    );
    assert.equal(followed.success, true, JSON.stringify(followed.error ?? followed).slice(0, 400));
    for (const query of [
      'SELECT campaign.id FROM campaign',
      "SELECT ad_group_ad.ad.id FROM ad_group_ad WHERE campaign.advertising_channel_type = 'SEARCH'",
      "SELECT asset_group.id FROM asset_group WHERE campaign.advertising_channel_type = 'PERFORMANCE_MAX'",
    ])
      assert.equal((await search(query)).read_note, undefined, query);
  } finally {
    f.store.close();
  }
  // A row of a Performance Max campaign in the answer is enough, and its campaign is the one the next call asks for.
  const g = readFixture('google_ads_native_action', '123', () => ({
    results: [
      {campaign: {id: '4001', advertisingChannelType: 'PERFORMANCE_MAX'}},
      {campaign: {id: '4002', advertisingChannelType: 'SEARCH'}},
    ],
  }));
  try {
    const r = await g.service.call(
      'google_ads_native_action',
      {
        action: 'google_ads_v23_google_ads_search',
        customer_id: '123',
        payload: {query: 'SELECT campaign.id, campaign.advertising_channel_type FROM ad_group'},
      },
      operator,
    );
    assert.equal(r.success, true, JSON.stringify(r.error ?? r).slice(0, 400));
    assert.match(r.read_note.next_call.arguments.payload.query, /WHERE campaign\.id IN \(4001\)/);
  } finally {
    g.store.close();
  }
});
