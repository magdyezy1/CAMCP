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
  // S2-3: ON is the caller's own legal attestation: accepted only when the caller sends it, never set by AMCP (see the discovery and review tests).
  assert.doesNotThrow(() => assertTiktokSmartPlusCampaign(plan, ios14({gaming_ad_compliance_agreement: 'ON'})));
  // S2-2: a number is not an app ID, and is never coerced.
  refuse(ios14({app_id: 778}));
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
  const body = ios14({disable_skan_campaign: true, gaming_ad_compliance_agreement: 'OFF', rta_id: '5001'});
  const impact = tiktokSmartPlusCampaignImpact({...plan, body}, []);
  assert.equal(impact.campaign.ios14_dedicated.app_id, '778');
  // (1) nothing sent: nothing disclosed, nothing set; (2) OFF: nothing disclosed; (3) ON sent by the caller: disclosed as the caller's own attestation
  assert.equal(impact.agreement, undefined);
  assert.equal(tiktokSmartPlusCampaignImpact({...plan, body: ios14({})}, []).agreement, undefined);
  const attested = tiktokSmartPlusCampaignImpact({...plan, body: ios14({gaming_ad_compliance_agreement: 'ON'})}, []);
  assert.match(attested.agreement, /the caller’s own legal attestation.*AMCP never sets it/);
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
  // S2-3: the fill sets nothing but the app: the attestation is never set by AMCP
  assert.equal(one.p.body.gaming_ad_compliance_agreement, undefined);
  assert.deepEqual(
    Object.keys(one.p.body).sort(),
    Object.keys({...body, app_id: '778'})
      .filter(k => body[k] !== undefined || k === 'app_id')
      .sort(),
  );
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
  // S2-2: a typed app_id of any type is never replaced (a number is refused by the shape rule later, not overwritten)
  const numeric = await run([{app_id: '778', platform: 'IOS'}], ios14({app_id: 900}));
  assert.equal(numeric.p.body.app_id, 900);
  assert.equal(numeric.said, undefined);
  // S3-3: the shape check comes first: a campaign the shape rules refuse sends no read
  const reads = [];
  const quiet = fillStage({});
  const half = createPlan(
    '/v1.3/smart_plus/campaign/create/',
    ios14({app_id: undefined, postback_window_mode: 'MODE9'}),
  );
  assert.equal(
    await resolveTiktokAttached(half, {
      ...quiet,
      open: () => async read => {
        reads.push(read.path);
        return quiet.open()(read);
      },
    }),
    undefined,
  );
  assert.deepEqual(reads, []);
  const regular = await run([{app_id: '778', platform: 'IOS'}], campaign({}));
  assert.equal(regular.said, undefined);
});

// F2 (Opus last look, r25-request-id-fill): the key is filled BEFORE the app lookup. Discovery's shape check refuses a body with no request_id, so
// a fill after `fillApp` would skip the lookup and prepare would ask the caller to type app_id.
test('iOS 14 campaign fill with no request_id: the key is filled first, so the app is still found and nothing is typed', async () => {
  const p = createPlan('/v1.3/smart_plus/campaign/create/', ios14({app_id: undefined, request_id: undefined}));
  const said = await resolveTiktokAttached(p, {
    ...fillStage({'/v1.3/app/list/': {apps: [{app_id: '778', platform: 'IOS'}]}}),
    reviewId: 'review-for-the-order-pin',
  });
  assert.equal(p.body.app_id, '778');
  assert.match(p.body.request_id, /^[1-9][0-9]{0,18}$/);
  assert.equal(said.request_id.value, p.body.request_id);
  assert.match(said.message, /request_id \d+, filled by AMCP/);
  assert.match(said.message, /TikTok app 778, found automatically/);
});

// A whole Growth Max ad group (the shape check passes), as discovery runs after it; the Mini is left out unless `extra` names it.
const minisBody = extra => minisGroup({minis_id: undefined, ...extra});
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
  // S3-3: no minis_id and a shape error (a half-typed window pair): no read at all
  const reads = [];
  const quiet = fillStage({'/v1.3/minis/get/': {list: [game('31')]}});
  const half = createPlan('/v1.3/smart_plus/adgroup/create/', minisBody({click_attribution_window: 'SEVEN_DAYS'}));
  assert.equal(
    await resolveTiktokAttached(half, {
      ...quiet,
      open: () => async read => {
        reads.push(read.path);
        return quiet.open()(read);
      },
    }),
    undefined,
  );
  assert.deepEqual(reads, []);
});

const w = (click, view, engaged) => ({
  click_attribution_window: click,
  view_attribution_window: view,
  engaged_view_attribution_window: engaged,
});
// A whole app ad group, so that the shape check passes and the window read is the only question.
const appBody = extra => ({
  advertiser_id: tt,
  request_id: '1234567890123458',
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
const ios14Campaign = extra => ({
  campaign_id: '55',
  objective_type: 'APP_PROMOTION',
  app_promotion_type: 'APP_INSTALL',
  campaign_type: 'IOS14_CAMPAIGN',
  app_id: '778',
  budget_optimize_on: false,
  budget_mode: 'BUDGET_MODE_INFINITE',
  ...extra,
});
const windowStage = (valid, defaults, campaignRow = {app_promotion_type: 'APP_INSTALL'}) => {
  const reads = [];
  const answers = {
    '/v1.3/smart_plus/campaign/get/': {list: [{campaign_id: '55', objective_type: 'APP_PROMOTION', ...campaignRow}]},
    '/v1.3/app/list/': {apps: [{app_id: '777', platform: 'ANDROID', self_attribution_enabled: false}]},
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
    appBody({click_attribution_window: 'SEVEN_DAYS'}),
    appBody({view_attribution_window: 'ONE_DAY'}),
    appBody({budget: undefined}),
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
  const filled = await run(appBody({}));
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
    p1 = createPlan('/v1.3/smart_plus/adgroup/create/', appBody({}));
  assert.equal(await resolveTiktokAttached(p1, unlisted.stage), undefined);
  assert.equal(p1.body.click_attribution_window, undefined);
  // (c) a whole pair is the caller's: untouched, and no read of the list is made
  const whole = appBody({click_attribution_window: 'ONE_DAY', view_attribution_window: 'OFF'});
  const kept = await run(whole);
  assert.equal(kept.said, undefined);
  assert.deepEqual(kept.p.body, whole);
  assert.ok(!kept.reads.includes('/v1.3/tool/attribution_window/'));
  // S3-2: no fill for a Growth Max ad group (the guides leave the windows to TikTok's own default), not even a read of the list
  const mini = windowStage(valid, defaults, {app_promotion_type: 'MINIS'}),
    pm = createPlan('/v1.3/smart_plus/adgroup/create/', minisGroup({}));
  assert.equal(await resolveTiktokAttached(pm, mini.stage), undefined);
  assert.deepEqual(pm.body, minisGroup({}));
  assert.ok(!mini.reads.includes('/v1.3/tool/attribution_window/'));
});

test('iOS 14 dedicated campaign: its ad group takes the campaign’s app with no choice; another app or Android under it is refused (S2-1)', async () => {
  const stage = (apps, row = ios14Campaign()) =>
    fillStage({
      '/v1.3/smart_plus/campaign/get/': {list: [row]},
      '/v1.3/app/list/': {apps},
    });
  const iosApps = [
    {app_id: '778', platform: 'IOS'},
    {app_id: '779', platform: 'IOS'},
  ];
  // two iOS apps listed, and no choice: the campaign names the app
  const p = createPlan('/v1.3/smart_plus/adgroup/create/', appBody({promotion_type: 'APP_IOS', app_id: undefined}));
  const said = await resolveTiktokAttached(p, stage(iosApps));
  assert.equal(p.body.app_id, '778');
  assert.match(said.message, /TikTok app 778, found automatically/);
  // a regular campaign with the same two apps is a choice, as before
  const regular = createPlan(
    '/v1.3/smart_plus/adgroup/create/',
    appBody({promotion_type: 'APP_IOS', app_id: undefined}),
  );
  await assert.rejects(
    resolveTiktokAttached(
      regular,
      stage(iosApps, ios14Campaign({campaign_type: 'REGULAR_CAMPAIGN', app_id: undefined})),
    ),
    e => assertRefused(e, 'TIKTOK_APP_CHOICE_REQUIRED'),
  );
  // a typed app is untouched
  const typed = createPlan('/v1.3/smart_plus/adgroup/create/', appBody({promotion_type: 'APP_IOS', app_id: '779'}));
  assert.equal(await resolveTiktokAttached(typed, stage(iosApps)), undefined);
  assert.equal(typed.body.app_id, '779');
  // the review: Android, or another app, under the campaign
  const review = body =>
    tiktokSmartPlusAdgroupImpact(groupPlan(body), [
      {data: {list: [ios14Campaign()]}},
      {data: {apps: [...iosApps, {app_id: '777', platform: 'ANDROID'}]}},
    ]);
  assert.ok(review(appBody({promotion_type: 'APP_IOS', app_id: '778'})).adgroup.app);
  assert.throws(
    () => review(appBody({promotion_type: 'APP_ANDROID', app_id: '777'})),
    e =>
      assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') &&
      e.details.field === 'promotion_type' &&
      /app 778/.test(e.message),
  );
  assert.throws(
    () => review(appBody({promotion_type: 'APP_IOS', app_id: '779'})),
    e =>
      assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') &&
      e.details.field === 'app_id' &&
      /app 778/.test(e.message),
  );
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
  // without RTA the same excluded audience is not refused by the RTA rule
  assert.doesNotThrow(() => {
    try {
      tiktokSmartPlusAdgroupImpact(audience, [row({})]);
    } catch (e) {
      assert.notEqual(e.details?.field, 'targeting_spec/excluded_audience_ids');
    }
  });
  // S3-5: a typed minis_id is one of the Minis list's IDs when that list shows any; a list that shows none cannot prove it and leaves it to TikTok
  const minis = ids => ({data: {list: ids.map(minis_id => ({minis_id}))}});
  assert.match(
    tiktokSmartPlusAdgroupImpact(p, [row({}), minis(['31', '32'])]).adgroup.minis.proof,
    /caller’s and TikTok decides/,
  );
  assert.throws(
    () => tiktokSmartPlusAdgroupImpact(p, [row({}), minis(['32', '33'])]),
    e => assertRefused(e, 'STATE_TARGET_MISMATCH') && e.details.minis_id === '31',
  );
  assert.ok(tiktokSmartPlusAdgroupImpact(p, [row({}), minis([])]).adgroup.minis);
});
test('MINIS ad group: only VO_MIN_ROAS or VO_HIGHEST_VALUE bids and automatic targeting, as the guides say (S3-1)', () => {
  const ok = body => assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(groupPlan(body), body));
  shapeNo(minisGroup({deep_bid_type: 'DEFAULT'}), 'deep_bid_type');
  shapeNo(minisGroup({deep_bid_type: 'AEO'}), 'deep_bid_type');
  ok(minisGroup({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 2}));
  shapeNo(minisGroup({targeting_optimization_mode: 'MANUAL'}), 'targeting_optimization_mode');
  shapeNo(minisGroup({suggestion_audience_enabled: true}), 'suggestion_audience_enabled');
  ok(minisGroup({targeting_optimization_mode: 'AUTOMATIC'}));
  // the guides list gender and zipcode_ids among the automatic settings of a Mini, which a website ad group does not take
  ok(minisGroup({targeting_spec: {location_ids: ['6252001'], gender: 'GENDER_FEMALE', zipcode_ids: ['1']}}));
  shapeNo(
    minisGroup({targeting_spec: {location_ids: ['6252001'], interest_category_ids: ['1']}}),
    'targeting_spec/interest_category_ids',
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
    e => assertRefused(e, 'STATE_READ_FAILED') && /ads of ad group 88 were not read/.test(e.message),
  );
});
