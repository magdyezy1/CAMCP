import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {assertTextLimits, textUnits, textsOver} from '../dist/src/text-limits.js';
import {snapUpdateSpends} from '../dist/src/snapchat-nested-updates.js';
import {spendConfirmationError} from '../dist/src/preflight.js';
import {servingParents, servingChildImpact, validatePausedParents} from '../dist/src/paused-parents.js';
import {assertSnapCreativeText} from '../dist/src/snapchat-adapter.js';
import {assertRedditWrite} from '../dist/src/reddit-writes.js';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {
  assertXEntityBatch,
  xCampaignCreatePrerequisites,
  xCampaignCreateSnapshots,
  xEntityBatchPrerequisites,
} from '../dist/src/x-entity-batches.js';

// r25-snap-shapes (owner 2026-12-02): pausing or renaming asks for no spend confirmation, a child may start ACTIVE under serving parents
// with the flag, and creative text over a documented limit is refused before any request.
new Registry();
const plan = (gateway, method, path, body, extra = {}) => ({
  gateway,
  action: 'x',
  method,
  path,
  query: {},
  body,
  headers: {},
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  accountId: '1234567890123',
  evidence: '',
  warnings: [],
  ...extra,
});
const refused = (fn, code) => assert.throws(fn, e => e.code === code, code);

test('text counting: a 34-unit headline passes and a 35-unit one with an emoji is refused with the rule', () => {
  assert.equal(textUnits('\u{1F600}'), 2);
  const ok = {headline: 'a'.repeat(34)},
    over = {headline: 'a'.repeat(33) + '\u{1F600}'};
  assert.deepEqual(textsOver(ok, {headline: 34}), []);
  const found = textsOver(over, {headline: 34}, 'creatives[0].');
  assert.deepEqual(found, [{field: 'creatives[0].headline', limit: 34, count: 35}]);
  assert.throws(
    () => assertTextLimits(found, 'src'),
    e =>
      e.code === 'INVALID_ARGUMENT' &&
      /allows 34 characters and has 35/.test(e.message) &&
      /emoji counts as two/.test(e.message),
  );
});

test('snapchat creative text: POST rows, PUT rows and PATCH values are checked; every violation shows at once', () => {
  const path = '/v1/adaccounts/1234567890123/creatives';
  const row = {headline: 'h'.repeat(33) + '\u{1F600}', brand_name: 'b'.repeat(33), name: 'n'.repeat(375)};
  for (const method of ['POST', 'PUT'])
    assert.throws(
      () =>
        assertSnapCreativeText(plan('snapchat_native_action', method, path, {creatives: [row]}), {creatives: [row]}),
      e =>
        e.code === 'INVALID_ARGUMENT' &&
        /creatives\[0\]\.headline/.test(e.message) &&
        /creatives\[0\]\.brand_name/.test(e.message) &&
        !/\.name/.test(e.message),
    );
  const ok = {headline: 'h'.repeat(34), brand_name: 'b'.repeat(32), name: 'n'.repeat(375)};
  assertSnapCreativeText(plan('snapchat_native_action', 'POST', path, {creatives: [ok]}), {creatives: [ok]});
  const patch = plan('snapchat_native_action', 'PATCH', path + '/c-1', [
    {op: 'replace', path: '/headline', value: 'h'.repeat(35)},
  ]);
  refused(() => assertSnapCreativeText(patch, {}), 'INVALID_ARGUMENT');
  const chat = {
    chat_properties: {additional_messages: [{text: 'm'.repeat(500)}], default_responses: [{text: 'r'.repeat(501)}]},
  };
  assert.throws(
    () =>
      assertSnapCreativeText(plan('snapchat_native_action', 'POST', path, {creatives: [chat]}), {creatives: [chat]}),
    e =>
      /chat_properties\.default_responses\[0\]\.text allows 500/.test(e.message) &&
      !/additional_messages/.test(e.message),
  );
  // A different route is not a creative.
  assertSnapCreativeText(plan('snapchat_native_action', 'POST', '/v1/adaccounts/1/campaigns', {campaigns: [row]}), {
    campaigns: [row],
  });
});

const ad = (id, state, extra = {}) => ({
  ...{
    id,
    ad_squad_id: 'sq-1',
    creative_id: 'cr-1',
    type: 'SNAP_AD',
    render_type: 'STATIC',
    paying_advertiser_name: 'P',
  },
  ...{name: 'Ad', status: 'ACTIVE', start_time: '2030-01-01T00:00:00.000Z'},
  ...state,
  ...extra,
});
const adPatch = (...ops) => plan('snapchat_native_action', 'PATCH', '/v1/adsquads/sq-1/ads/ad-1', ops, {query: {}});
const before = [{targets: {'ad-1': ad('ad-1', {})}}];
const op = (path, value, kind = 'replace') => ({op: kind, path, value});

test('pausing or renaming a Snapchat ad needs no spend confirmation; enabling, other fields and a missing state still do', () => {
  assert.equal(snapUpdateSpends(adPatch(op('/status', 'PAUSED')), before), false);
  assert.equal(snapUpdateSpends(adPatch(op('/name', 'New name')), before), false);
  assert.equal(snapUpdateSpends(adPatch(op('/status', 'PAUSED'), op('/name', 'N')), before), false);
  // Negative: each of these keeps asking.
  assert.equal(snapUpdateSpends(adPatch(op('/status', 'PAUSED')), undefined), true, 'no state fails closed');
  assert.equal(snapUpdateSpends(adPatch(op('/status', 'PAUSED')), []), true);
  const paused = [{targets: {'ad-1': ad('ad-1', {status: 'PAUSED'})}}];
  assert.equal(snapUpdateSpends(adPatch(op('/status', 'ACTIVE')), paused), true, 'enabling asks');
  assert.equal(
    snapUpdateSpends(
      adPatch(
        op('/status', 'PAUSED'),
        op('/third_party_paid_impression_tracking_urls', ['https://example.com/t'], 'add'),
      ),
      before,
    ),
    true,
    'a pause with a tracking change still asks',
  );
  assert.equal(snapUpdateSpends(adPatch(op('/start_time', '2031-01-01T00:00:00.000Z')), before), true, 'dates ask');
});

const squad = (state = {}) => ({
  id: 'sq-1',
  campaign_id: 'camp-1',
  type: 'SNAP_ADS',
  billing_event: 'IMPRESSION',
  optimization_goal: 'IMPRESSIONS',
  placement: 'SNAP_ADS',
  ad_account_id: 'acc',
  name: 'Squad',
  status: 'ACTIVE',
  bid_strategy: 'AUTO_BID',
  daily_budget_micro: 10000000,
  pacing_type: 'STANDARD',
  start_time: '2030-01-01T00:00:00.000Z',
  ...state,
});
const squadPatch = (...ops) => plan('snapchat_native_action', 'PATCH', '/v1/campaigns/camp-1/adsquads/sq-1', ops);
test('a pause with a budget change on a Snapchat ad squad still asks; a plain pause does not', () => {
  const state = [{targets: {'sq-1': squad()}}];
  assert.equal(snapUpdateSpends(squadPatch(op('/status', 'PAUSED')), state), false);
  assert.equal(snapUpdateSpends(squadPatch(op('/status', 'PAUSED'), op('/daily_budget_micro', 20000000)), state), true);
  assert.equal(snapUpdateSpends(squadPatch(op('/targeting', {geos: []})), state), true, 'targeting asks');
});

test('the shared rule: a nested Snapchat pause asks nothing, enabling asks, and no state asks', () => {
  const pause = adPatch(op('/status', 'PAUSED')),
    enable = adPatch(op('/status', 'ACTIVE'));
  assert.equal(spendConfirmationError(pause, before), undefined);
  assert.equal(spendConfirmationError(pause)?.code, 'SPEND_CONFIRMATION_REQUIRED');
  assert.equal(
    spendConfirmationError(enable, [{targets: {'ad-1': ad('ad-1', {status: 'PAUSED'})}}])?.code,
    'SPEND_CONFIRMATION_REQUIRED',
  );
});

const reddit = body => plan('reddit_native_action', 'PATCH', '/api/v3/campaigns/c1', body);
test('Reddit: a pause or rename asks nothing; every other write keeps asking', () => {
  assert.equal(spendConfirmationError(reddit({data: {configured_status: 'PAUSED'}})), undefined);
  assert.equal(spendConfirmationError(reddit({data: {name: 'New', configured_status: 'PAUSED'}})), undefined);
  assert.equal(spendConfirmationError(reddit({data: {name: 'New'}})), undefined);
  for (const body of [
    {data: {configured_status: 'ACTIVE'}},
    {data: {configured_status: 'PAUSED', goal_value: 5}},
    {data: {targeting: {}}},
    {data: {configured_status: 'ARCHIVED'}},
    {data: {}},
  ])
    assert.equal(spendConfirmationError(reddit(body))?.code, 'SPEND_CONFIRMATION_REQUIRED', JSON.stringify(body));
  assert.equal(
    spendConfirmationError(
      plan('reddit_native_action', 'POST', '/api/v3/ad_accounts/a/campaigns', {
        data: {name: 'N', configured_status: 'PAUSED'},
      }),
    )?.code,
    'SPEND_CONFIRMATION_REQUIRED',
    'a create keeps asking',
  );
});

test('Reddit text limits: ad supplementary_text 100 and campaign invoice_label 80, from the pinned schema', () => {
  const ads = text => plan('reddit_native_action', 'PATCH', '/api/v3/ads/a1', {data: {supplementary_text: text}});
  assertRedditWrite(ads('s'.repeat(100)));
  refused(() => assertRedditWrite(ads('s'.repeat(101))), 'INVALID_ARGUMENT');
  const label = text => plan('reddit_native_action', 'PATCH', '/api/v3/campaigns/c1', {data: {invoice_label: text}});
  assertRedditWrite(label('l'.repeat(80)));
  refused(() => assertRedditWrite(label('l'.repeat(81))), 'INVALID_ARGUMENT');
});

// Item 4: the parents of an ACTIVE child, as the review's state reads them.
const adCreate = status =>
  plan('snapchat_native_action', 'POST', '/v1/adsquads/sq-1/ads', {ads: [{status, ad_squad_id: 'sq-1'}]});
const states = (squadStatus, campaignStatus) => [
  {adsquads: [{adsquad: {id: 'sq-1', campaign_id: 'camp-1', ...(squadStatus ? {status: squadStatus} : {})}}]},
  {campaigns: [{campaign: {id: 'camp-1', ...(campaignStatus ? {status: campaignStatus} : {})}}]},
];
test('snapchat: an ACTIVE ad under serving parents is covered by the flag; an unread parent still refuses', () => {
  const create = adCreate('ACTIVE');
  assert.deepEqual(servingParents(create, states('ACTIVE', 'ACTIVE')), {
    parent: 'ad squad',
    parent_status: 'ACTIVE',
    campaign_status: 'ACTIVE',
  });
  validatePausedParents(create, states('ACTIVE', 'ACTIVE'));
  assert.equal(
    providerHooks('snapchat_native_action').writes.activatesUnderServingParent(create, states('ACTIVE', 'ACTIVE')),
    true,
  );
  assert.equal(spendConfirmationError(create, states('ACTIVE', 'ACTIVE'))?.code, 'SPEND_CONFIRMATION_REQUIRED');
  assert.equal(servingChildImpact('snapchat', create, states('ACTIVE', 'ACTIVE')).may_affect_serving, true);
  // Negatives: the campaign unread, the ad squad unread, and a status that is neither value refuse; a paused parent covers it.
  for (const s of [states('ACTIVE', undefined), states(undefined, 'ACTIVE'), states('ACTIVE', 'ARCHIVED')])
    refused(() => validatePausedParents(create, s), 'PARENT_SERVING');
  validatePausedParents(create, states('PAUSED', 'ACTIVE'));
  assert.equal(servingParents(create, states('PAUSED', 'ACTIVE')), undefined);
  assert.equal(servingParents(adCreate('PAUSED'), states('ACTIVE', 'ACTIVE')), undefined);
});

test('meta: an ACTIVE ad set under a serving campaign is covered by the flag; an unread campaign still refuses', () => {
  const create = plan('meta_native_action', 'POST', '/v25.0/act_1234567890123/adsets', {
    status: 'ACTIVE',
    campaign_id: '77',
  });
  const st = status => [{id: '77', ...(status ? {status} : {})}];
  assert.equal(servingParents(create, st('ACTIVE'))?.parent, 'campaign');
  validatePausedParents(create, st('ACTIVE'));
  refused(() => validatePausedParents(create, st(undefined)), 'PARENT_SERVING');
  validatePausedParents(create, st('PAUSED'));
});

// Reddit and X (Q1(b), owner 2026-11-15, extended 2026-12-02): ad groups, ads and line items may be created ACTIVE; campaigns stay PAUSED.
const redditCreate = (kind, data) =>
  plan('reddit_native_action', 'POST', '/api/v3/ad_accounts/1234567890123/' + kind, {data});
const group = status =>
  redditCreate('ad_groups', {name: 'G', configured_status: status, campaign_id: 'c1', conversion_pixel_id: 'px1'});
const redditAd = status =>
  redditCreate('ads', {name: 'A', configured_status: status, ad_group_id: 'g1', post_id: 't3_1'});
const row = (id, status, extra = {}) => ({data: {id, configured_status: status, ...extra}});
test('reddit: an ACTIVE campaign, ad group or ad is accepted by the shape and asks for the flag; any other status is refused', () => {
  assertRedditWrite(redditCreate('campaigns', {name: 'C', configured_status: 'ACTIVE'}));
  assert.equal(
    spendConfirmationError(redditCreate('campaigns', {name: 'C', configured_status: 'ACTIVE'}))?.code,
    'SPEND_CONFIRMATION_REQUIRED',
  );
  assertRedditWrite(group('ACTIVE'));
  assertRedditWrite(redditAd('ACTIVE'));
  refused(
    () => assertRedditWrite(redditCreate('campaigns', {name: 'C', configured_status: 'ARCHIVED'})),
    'PAUSED_CREATION_REQUIRED',
  );
  refused(() => assertRedditWrite(redditCreate('campaigns', {name: 'C'})), 'PAUSED_CREATION_REQUIRED');
  refused(() => assertRedditWrite(group('ARCHIVED')), 'PAUSED_CREATION_REQUIRED');
});
test('reddit: ACTIVE under serving parents asks for the flag; an unread parent refuses; a paused parent covers', () => {
  const g = group('ACTIVE'),
    served = [row('c1', 'ACTIVE')];
  validatePausedParents(g, served);
  assert.equal(spendConfirmationError(g, served)?.code, 'SPEND_CONFIRMATION_REQUIRED');
  assert.equal(servingChildImpact('reddit', g, served).may_affect_serving, true);
  refused(() => validatePausedParents(g, [row('c1', undefined)]), 'PARENT_SERVING');
  refused(() => validatePausedParents(g, []), 'PARENT_SERVING');
  validatePausedParents(g, [row('c1', 'PAUSED')]);
  const a = redditAd('ACTIVE'),
    chain = (groupStatus, campaignStatus) => [row('g1', groupStatus, {campaign_id: 'c1'}), row('c1', campaignStatus)];
  validatePausedParents(a, chain('ACTIVE', 'ACTIVE'));
  refused(() => validatePausedParents(a, chain('ACTIVE', undefined)), 'PARENT_SERVING');
  refused(() => validatePausedParents(a, [row('g1', 'ACTIVE', {campaign_id: 'c1'})]), 'PARENT_SERVING');
  validatePausedParents(a, chain('PAUSED', 'ACTIVE'));
});

const xLine = status =>
  plan(
    'x_ads_native_action',
    'POST',
    '/12/batch/accounts/acct1/line_items',
    [
      {
        operation_type: 'Create',
        params: {
          campaign_id: 'c1',
          objective: 'ENGAGEMENTS',
          product_type: 'PROMOTED_TWEETS',
          placements: 'ALL_ON_TWITTER',
          bid_strategy: 'MAX',
          bid_amount_local_micro: 1500000,
          entity_status: status,
          name: 'L',
        },
      },
    ],
    {accountId: 'acct1'},
  );
const xState = campaignStatus => [
  {
    account: {id: 'acct1', deleted: false},
    entities: {},
    parents: {pc1: {present: true, id: 'c1', account_id: null, entity_status: campaignStatus}},
  },
];
test('x: an ACTIVE line item needs a campaign read ACTIVE or PAUSED; an ACTIVE campaign create is accepted and asks for the flag', () => {
  assertXEntityBatch(xLine('PAUSED'));
  assertXEntityBatch(xLine('ACTIVE'));
  refused(() => assertXEntityBatch(xLine('ARCHIVED')), 'INVALID_X_ENTITY_BATCH');
  xEntityBatchPrerequisites(xLine('ACTIVE'), xState('ACTIVE'));
  xEntityBatchPrerequisites(xLine('ACTIVE'), xState('PAUSED'));
  // The campaign's status is judged by the shared paused-parent rule (r25-m13-x-linkedin moved it from the batch's own prerequisite): ACTIVE and PAUSED are
  // read, anything else is unread. The same expectations as before, asked of the rule's owner.
  validatePausedParents(xLine('ACTIVE'), xState('ACTIVE'));
  validatePausedParents(xLine('ACTIVE'), xState('PAUSED'));
  refused(() => validatePausedParents(xLine('ACTIVE'), xState(null)), 'PARENT_SERVING');
  xEntityBatchPrerequisites(xLine('PAUSED'), xState(null));
  assert.equal(spendConfirmationError(xLine('ACTIVE'), xState('ACTIVE'))?.code, 'SPEND_CONFIRMATION_REQUIRED');
  const campaign = plan(
    'x_ads_native_action',
    'POST',
    '/12/batch/accounts/acct1/campaigns',
    [{operation_type: 'Create', params: {funding_instrument_id: 'fi1', name: 'C', entity_status: 'ACTIVE'}}],
    {accountId: 'acct1'},
  );
  assertXEntityBatch(campaign);
  assert.equal(
    spendConfirmationError(campaign, [{account: {id: 'acct1'}, entities: {}, parents: {}}])?.code,
    'SPEND_CONFIRMATION_REQUIRED',
  );
  refused(
    () =>
      assertXEntityBatch({
        ...campaign,
        body: [
          {operation_type: 'Create', params: {funding_instrument_id: 'fi1', name: 'C', entity_status: 'ARCHIVED'}},
        ],
      }),
    'INVALID_X_ENTITY_BATCH',
  );
});

const xSingleLine = (status, campaign = 'c1') =>
  plan(
    'x_ads_native_action',
    'POST',
    '/12/accounts/acct1/line_items',
    {campaign_id: campaign, objective: 'ENGAGEMENTS', entity_status: status},
    {accountId: 'acct1'},
  );
test('x: the single line item route reads its campaign when created ACTIVE, and refuses an unread one', () => {
  const base = path => ({path, query: {}});
  const reads = xCampaignCreateSnapshots(xSingleLine('ACTIVE'), base);
  assert.equal(reads.length, 2);
  assert.match(reads[1].path, /\/campaigns\/c1$/);
  // r25-live63-fixes (item 1; gate 63's live check of 2026-12-08, a moved pin): a line item created PAUSED reads its campaign too, since the paused-parent cover
  // answers for it as for an ACTIVE one. It is only read: a campaign that is not there refuses an ACTIVE create alone (xCampaignCreatePrerequisites below).
  const pausedReads = xCampaignCreateSnapshots(xSingleLine('PAUSED'), base);
  assert.equal(pausedReads.length, 2, 'a paused create reads its campaign too');
  assert.match(pausedReads[1].path, /\/campaigns\/c1$/);
  xCampaignCreatePrerequisites(xSingleLine('PAUSED'), xState(null));
  xCampaignCreatePrerequisites(xSingleLine('ACTIVE'), xState('ACTIVE'));
  xCampaignCreatePrerequisites(xSingleLine('ACTIVE'), xState('PAUSED'));
  // As above: the shared paused-parent rule judges the campaign's status (r25-m13-x-linkedin); a campaign that names no X ID is unread there.
  validatePausedParents(xSingleLine('ACTIVE'), xState('ACTIVE'));
  validatePausedParents(xSingleLine('ACTIVE'), xState('PAUSED'));
  refused(() => validatePausedParents(xSingleLine('ACTIVE'), xState(null)), 'PARENT_SERVING');
  refused(() => validatePausedParents(xSingleLine('ACTIVE', 'not an id!'), xState('ACTIVE')), 'PARENT_SERVING');
  assert.equal(spendConfirmationError(xSingleLine('ACTIVE'), xState('ACTIVE'))?.code, 'SPEND_CONFIRMATION_REQUIRED');
});
