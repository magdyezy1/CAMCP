import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertTiktokSmartPlusCampaign,
  tiktokSmartPlusCampaignImpact,
  tiktokIos14AppCheck,
} from '../dist/src/tiktok-smart-plus-campaigns.js';
import {assertTiktokSmartPlusAdgroup, tiktokSmartPlusAdgroupImpact} from '../dist/src/tiktok-smart-plus-adgroups.js';
import {tiktokSmartPlusAdPrerequisites} from '../dist/src/tiktok-smart-plus-ads.js';
import {resolveTiktokAttached} from '../dist/src/tiktok-attached.js';
import {tiktokAttributionWindowActions, tiktokValidWindows} from '../dist/src/tiktok-attribution-window.js';
import {tiktokHooks} from '../dist/src/tiktok-adapter.js';
import {assertRefused} from './helpers/assert-refused.mjs';

// r25-smartplus-app-rest: iOS 14 dedicated campaigns, MINIS (Growth Max), RTA fields and the attribution-window read. Docs: slugs
// create-an-upgraded-smart-campaign, create-an-upgraded-smart-ad-group, create-an-upgraded-smart-mini-games-campaign,
// get-available-attribution-windows-and-event-count-by-different-settings (v1.3, read 2026-12-04). Every ID is synthetic.
const tt = '7000000000000000002';
const plan = {gateway: 'tiktok_native_action', accountId: tt};
const campaign = extra => ({
  advertiser_id: tt,
  request_id: '1234567890123456',
  operation_status: 'DISABLE',
  campaign_name: 'Synthetic',
  budget_optimize_on: false,
  budget_mode: 'BUDGET_MODE_INFINITE',
  objective_type: 'APP_PROMOTION',
  app_promotion_type: 'APP_INSTALL',
  ...extra,
});
const ios14 = extra => campaign({campaign_type: 'IOS14_CAMPAIGN', app_id: '778', ...extra});
const refuse = body =>
  assert.throws(
    () => assertTiktokSmartPlusCampaign(plan, body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN'),
  );

test('campaign: an iOS 14 dedicated app install campaign names its app; the SKAN, gaming and postback fields belong to it only', () => {
  assert.doesNotThrow(() => assertTiktokSmartPlusCampaign(plan, ios14({})));
  assert.doesNotThrow(() =>
    assertTiktokSmartPlusCampaign(
      plan,
      ios14({
        disable_skan_campaign: true,
        gaming_ad_compliance_agreement: 'OFF',
        postback_window_mode: 'POSTBACK_WINDOW_MODE1',
      }),
    ),
  );
  refuse(ios14({app_id: undefined}));
  refuse(ios14({app_promotion_type: 'APP_RETARGETING'}));
  refuse(ios14({objective_type: 'LEAD_GENERATION', app_promotion_type: undefined, app_id: undefined}));
  refuse(ios14({postback_window_mode: 'POSTBACK_WINDOW_MODE1', operation_status: 'ENABLE'}));
  refuse(ios14({postback_window_mode: 'MODE9'}));
  refuse(ios14({gaming_ad_compliance_agreement: 'YES'}));
  refuse(ios14({disable_skan_campaign: 'yes'}));
  refuse(campaign({campaign_type: 'REGULAR_CAMPAIGN', disable_skan_campaign: true}));
  refuse(campaign({gaming_ad_compliance_agreement: 'ON'}));
  refuse(campaign({app_id: '778'}));
  refuse(campaign({campaign_type: 'OTHER'}));
});

test('campaign: MINIS is a regular campaign with no app, no Search; RTA bid needs retargeting and an rta_id', () => {
  assert.doesNotThrow(() => assertTiktokSmartPlusCampaign(plan, campaign({app_promotion_type: 'MINIS'})));
  refuse(campaign({app_promotion_type: 'MINIS', app_id: '778'}));
  refuse(campaign({app_promotion_type: 'MINIS', campaign_type: 'IOS14_CAMPAIGN', app_id: '778'}));
  refuse(campaign({app_promotion_type: 'MINIS', is_search_campaign: true, budget_optimize_on: false}));
  assert.doesNotThrow(() => assertTiktokSmartPlusCampaign(plan, campaign({rta_id: '5001'})));
  assert.doesNotThrow(() =>
    assertTiktokSmartPlusCampaign(
      plan,
      campaign({app_promotion_type: 'APP_RETARGETING', rta_id: '5001', rta_bid_enabled: true}),
    ),
  );
  refuse(campaign({app_promotion_type: 'APP_RETARGETING', rta_bid_enabled: true}));
  refuse(campaign({rta_id: '5001', rta_bid_enabled: true}));
  refuse(campaign({rta_id: 'abc'}));
});

test('campaign: the review states the iOS app, the agreement and the RTA allowlist; the app must be a listed iOS app', () => {
  const body = ios14({disable_skan_campaign: true, gaming_ad_compliance_agreement: 'ON', rta_id: '5001'});
  const impact = tiktokSmartPlusCampaignImpact({...plan, body}, []);
  assert.equal(impact.campaign.ios14_dedicated.app_id, '778');
  assert.match(impact.agreement, /Compliance Assurance Policy/);
  assert.match(impact.rta_notice, /allowlist-only/);
  const apps = list => ({data: {apps: list}});
  assert.doesNotThrow(() =>
    tiktokIos14AppCheck(body, [apps([{app_id: '778', platform: 'IOS', advanced_dedicated_campaign_allowed: true}])]),
  );
  assert.throws(
    () =>
      tiktokIos14AppCheck(body, [apps([{app_id: '778', platform: 'IOS', advanced_dedicated_campaign_allowed: false}])]),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN') && e.details.field === 'disable_skan_campaign',
  );
  assert.throws(
    () => tiktokIos14AppCheck(body, [apps([{app_id: '778', platform: 'ANDROID'}])]),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN') && e.details.field === 'app_id',
  );
  assert.throws(
    () => tiktokIos14AppCheck(body, [apps([{app_id: '999', platform: 'IOS'}])]),
    e => assertRefused(e, 'STATE_TARGET_MISMATCH'),
  );
  // SKAN left enabled needs no eligibility.
  assert.doesNotThrow(() =>
    tiktokIos14AppCheck(ios14({}), [
      apps([{app_id: '778', platform: 'IOS', advanced_dedicated_campaign_allowed: false}]),
    ]),
  );
});

// ---------- discovery (fake stage that answers each read with a canned envelope) ----------
const fillStage = answers => ({
  open: () => async read => ({
    status: 200,
    headers: {},
    data: {code: 0, message: 'OK', data: answers[read.path.replace(/^\/open_api/, '')]},
  }),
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

test('iOS 14 campaign fill: the one iOS app is filled, several are a choice, none is said, a typed app is untouched', async () => {
  const run = async (apps, body) => {
    const p = createPlan('/v1.3/smart_plus/campaign/create/', body);
    return {p, said: await resolveTiktokAttached(p, fillStage({'/v1.3/app/list/': {apps}}))};
  };
  const body = ios14({app_id: undefined});
  const one = await run(
    [
      {app_id: '777', platform: 'ANDROID'},
      {app_id: '778', platform: 'IOS'},
    ],
    body,
  );
  assert.equal(one.p.body.app_id, '778');
  assert.match(one.said.message, /TikTok app 778, found automatically/);
  await assert.rejects(
    run(
      [
        {app_id: '778', platform: 'IOS'},
        {app_id: '779', platform: 'IOS'},
      ],
      body,
    ),
    e => assertRefused(e, 'TIKTOK_APP_CHOICE_REQUIRED'),
  );
  await assert.rejects(run([{app_id: '777', platform: 'ANDROID'}], body), e =>
    assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
  );
  const typed = await run([{app_id: '778', platform: 'IOS'}], ios14({app_id: '900'}));
  assert.equal(typed.p.body.app_id, '900');
  assert.equal(typed.said, undefined);
  const regular = await run([{app_id: '778', platform: 'IOS'}], campaign({}));
  assert.equal(regular.said, undefined);
});

const minisBody = extra => ({campaign_id: '55', promotion_type: 'MINI_GAME', optimization_goal: 'VALUE', ...extra});
test('MINIS ad group: the Mini is never guessed (fails closed on an unverified row shape), a typed Mini is untouched', async () => {
  const run = async (minis, body) => {
    const p = createPlan('/v1.3/smart_plus/adgroup/create/', body);
    return {p, said: await resolveTiktokAttached(p, fillStage({'/v1.3/minis/get/': {list: minis}}))};
  };
  const game = (id, extra = {}) => ({
    minis_id: id,
    minis_name: 'Game ' + id,
    minis_status: 'ACTIVE',
    minis_type: 'MINI_GAME',
    ...extra,
  });
  // Fails closed (lead, 2026-12-04): the row shape of /minis/get/ is unverified, so nothing is ever filled, not even a lone Mini, and no other field is read.
  for (const rows of [[game('31')], [game('31'), game('34')], [game('31', {minis_status: 'INACTIVE'})]]) {
    const e = await run(rows, minisBody()).then(
      () => assert.fail('a choice was expected'),
      x => x,
    );
    assertRefused(e, 'TIKTOK_MINIS_CHOICE_REQUIRED');
    assert.deepEqual(
      e.details.candidates.map(c => c.id),
      rows.map(r => r.minis_id),
    );
    assert.match(e.message, /does not choose a TikTok Mini/);
    for (const c of e.details.candidates)
      assert.deepEqual(
        Object.keys(c).filter(k => /status|type/.test(k)),
        [],
      );
  }
  // no row with a minis_id, an unknown shape and an unreadable answer: a plain message, nothing filled
  for (const answer of [[], [{id: '31'}], [{minis_id: 'abc'}]])
    await assert.rejects(run(answer, minisBody()), e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'));
  await assert.rejects(
    resolveTiktokAttached(createPlan('/v1.3/smart_plus/adgroup/create/', minisBody()), fillStage({})),
    e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
  );
  const typed = await run([game('31'), game('34')], minisBody({minis_id: '34'}));
  assert.equal(typed.p.body.minis_id, '34');
  assert.equal(typed.said, undefined);
});

const w = (click, view, engaged) => ({
  click_attribution_window: click,
  view_attribution_window: view,
  engaged_view_attribution_window: engaged,
});
// A Growth Max ad group whose shape is whole (minisGroup, below), so that the shape check passes and the window read is the only question.
const windowStage = (valid, defaults) => {
  const reads = [];
  const answers = {
    '/v1.3/smart_plus/campaign/get/': {
      list: [{campaign_id: '55', objective_type: 'APP_PROMOTION', app_promotion_type: 'MINIS'}],
    },
    '/v1.3/tool/attribution_window/': {valid_attribution_windows: valid, default_attribution_settings: defaults},
  };
  const stage = fillStage(answers);
  return {
    reads,
    stage: {
      ...stage,
      open: () => async read => {
        reads.push(read.path.replace(/^\/open_api/, ''));
        return stage.open()(read);
      },
    },
  };
};
test('attribution windows: (a) a half-typed pair is refused before any request, (b) windows left out are filled from TikTok’s read, (c) a whole pair is untouched', async () => {
  const defaults = w('SEVEN_DAYS', 'ONE_DAY', 'SEVEN_DAYS');
  const valid = [w('ONE_DAY', 'OFF', 'ONE_DAY'), defaults];
  const run = body => {
    const s = windowStage(valid, defaults),
      p = createPlan('/v1.3/smart_plus/adgroup/create/', body);
    return resolveTiktokAttached(p, s.stage).then(said => ({p, said, reads: s.reads}));
  };
  // (a) a half-typed pair, or any other shape error: no read at all, the body untouched, and the shape rule then refuses it
  for (const body of [
    minisGroup({click_attribution_window: 'SEVEN_DAYS'}),
    minisGroup({view_attribution_window: 'ONE_DAY'}),
    minisGroup({budget: undefined}),
  ]) {
    const r = await run(body);
    assert.deepEqual(r.reads, []);
    assert.equal(r.said, undefined);
    assert.deepEqual(r.p.body, body);
  }
  const half = minisGroup({click_attribution_window: 'SEVEN_DAYS'});
  assert.throws(
    () => assertTiktokSmartPlusAdgroup(groupPlan(half), half),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') && e.details.field === 'click_attribution_window',
  );
  // (b) none typed: TikTok's default, which its list must hold, is filled and said
  const filled = await run(minisGroup({}));
  assert.deepEqual(
    [
      filled.p.body.click_attribution_window,
      filled.p.body.view_attribution_window,
      filled.p.body.engaged_view_attribution_window,
    ],
    ['SEVEN_DAYS', 'ONE_DAY', 'SEVEN_DAYS'],
  );
  assert.match(filled.said.message, /Attribution windows .* found automatically/);
  assert.ok(filled.reads.includes('/v1.3/tool/attribution_window/'));
  // a default that its own list does not hold, or a list that is not there, fills nothing
  const unlisted = windowStage([w('ONE_DAY', 'OFF', 'ONE_DAY')], defaults),
    p1 = createPlan('/v1.3/smart_plus/adgroup/create/', minisGroup({}));
  assert.equal(await resolveTiktokAttached(p1, unlisted.stage), undefined);
  assert.equal(p1.body.click_attribution_window, undefined);
  // (c) a whole pair is the caller's: untouched, and no read of the list is made
  const whole = minisGroup({click_attribution_window: 'ONE_DAY', view_attribution_window: 'OFF'});
  const kept = await run(whole);
  assert.equal(kept.said, undefined);
  assert.deepEqual(kept.p.body, whole);
  assert.deepEqual(kept.reads, []);
});

test('the attribution-window read is a documented read-only catalog action, wired as supplemental and listed', () => {
  const [a] = tiktokAttributionWindowActions;
  assert.equal(a.name, 'tiktok_attribution_window_get');
  assert.equal(a.method, 'GET');
  assert.equal(a.path, '/v1.3/tool/attribution_window/');
  assert.equal(a.read_only, true);
  assert.equal(a.destructive, false);
  assert.deepEqual(tiktokHooks.catalog.supplemental.actions, tiktokAttributionWindowActions);
  assert.deepEqual(tiktokHooks.listing.extra, tiktokAttributionWindowActions);
  assert.deepEqual(
    tiktokValidWindows({valid_attribution_windows: [w('ONE_DAY', 'OFF'), {click_attribution_window: 'X'}, 4]}),
    [{click_attribution_window: 'ONE_DAY', view_attribution_window: 'OFF'}],
  );
});

// ---------- MINIS ad group and ad ----------
const minisGroup = extra => ({
  advertiser_id: tt,
  request_id: '1234567890123457',
  campaign_id: '55',
  operation_status: 'DISABLE',
  adgroup_name: 'Synthetic mini group',
  promotion_type: 'MINI_GAME',
  minis_id: '31',
  optimization_goal: 'VALUE',
  optimization_event: 'AD_REVENUE_VALUE',
  deep_bid_type: 'VO_HIGHEST_VALUE',
  vbo_window: 'SEVEN_DAYS',
  bid_type: 'BID_TYPE_NO_BID',
  billing_event: 'OCPM',
  placement_type: 'PLACEMENT_TYPE_NORMAL',
  placements: ['PLACEMENT_TIKTOK'],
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
const shapeNo = (body, field) =>
  assert.throws(
    () => assertTiktokSmartPlusAdgroup(groupPlan(body), body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') && (field === undefined || e.details.field === field),
  );
test('MINIS ad group: a value goal on a Mini, TikTok placement only; the keys of other kinds are refused', () => {
  const ok = body => assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(groupPlan(body), body));
  ok(minisGroup({}));
  ok(minisGroup({promotion_type: 'MINI_APP', optimization_event: 'ACTIVE_PAY'}));
  shapeNo(minisGroup({minis_id: undefined}), 'minis_id');
  shapeNo(minisGroup({optimization_goal: 'INSTALL'}), 'optimization_goal');
  shapeNo(minisGroup({optimization_event: 'PURCHASE'}), 'optimization_event');
  shapeNo(minisGroup({app_id: '777'}), 'app_id');
  shapeNo(minisGroup({placement_type: 'PLACEMENT_TYPE_AUTOMATIC', placements: undefined}), 'placements');
  shapeNo(minisGroup({placements: ['PLACEMENT_TIKTOK', 'PLACEMENT_PANGLE']}), 'placements');
  // minis_id on a website ad group
  shapeNo(
    {
      ...minisGroup({}),
      promotion_type: 'WEBSITE',
      optimization_goal: 'CONVERT',
      optimization_event: 'SHOPPING',
      pixel_id: '9001',
      deep_bid_type: undefined,
      vbo_window: undefined,
    },
    'minis_id',
  );
});
test('MINIS ad group review: the campaign must be a MINIS one; RTA campaigns take no audiences', () => {
  const row = extra => ({
    data: {
      list: [
        {
          campaign_id: '55',
          objective_type: 'APP_PROMOTION',
          app_promotion_type: 'MINIS',
          budget_optimize_on: false,
          budget_mode: 'BUDGET_MODE_INFINITE',
          ...extra,
        },
      ],
    },
  });
  const p = groupPlan(minisGroup({}));
  assert.match(tiktokSmartPlusAdgroupImpact(p, [row({})]).effect, /Growth Max \(MINI_GAME, TikTok Mini 31\)/);
  assert.throws(
    () => tiktokSmartPlusAdgroupImpact(p, [row({app_promotion_type: 'APP_INSTALL'})]),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') && e.details.field === 'campaign_id',
  );
  assert.throws(
    () => tiktokSmartPlusAdgroupImpact(p, [row({is_search_campaign: true})]),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP'),
  );
  const audience = groupPlan(minisGroup({targeting_spec: {location_ids: ['6252001'], excluded_audience_ids: ['5']}}));
  assert.throws(
    () => tiktokSmartPlusAdgroupImpact(audience, [row({rta_id: '5001'})]),
    e =>
      assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') &&
      e.details.field === 'targeting_spec/excluded_audience_ids',
  );
  assert.throws(
    () => tiktokSmartPlusAdgroupImpact(audience, [row({})]),
    e => e.code !== 'INVALID_TIKTOK_SMART_PLUS_ADGROUP' || e.details.field !== 'targeting_spec/excluded_audience_ids',
  );
});
test('MINIS ad: it needs the TikTok Minis URL and no Instant Form', () => {
  const ad = extra => ({
    gateway: 'tiktok_native_action',
    accountId: tt,
    method: 'POST',
    path: '/v1.3/smart_plus/ad/create/',
    body: {adgroup_id: '88', ad_configuration: {}, ...extra},
  });
  const state = [
    {data: {list: [{adgroup_id: '88', campaign_id: '55', promotion_type: 'MINI_GAME', optimization_goal: 'VALUE'}]}},
  ];
  const landing = {landing_page_url_list: [{landing_page_url: 'https://example.com/mini'}]};
  const no = (p, field) =>
    assert.throws(
      () => tiktokSmartPlusAdPrerequisites(p, state),
      e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_AD') && e.details.field === field,
    );
  no(ad({}), 'landing_page_url_list');
  no(ad({...landing, page_list: [{page_id: '1'}]}), 'page_list');
  // Past the Minis rules the review goes on to the ads read this synthetic state does not hold: that refusal is the pass.
  assert.throws(
    () => tiktokSmartPlusAdPrerequisites(ad(landing), state),
    e => /ads of ad group 88 were not read/.test(e.message),
  );
});
