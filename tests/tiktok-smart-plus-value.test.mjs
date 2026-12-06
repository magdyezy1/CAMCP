import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {assertTiktokSmartPlusAdgroup} from '../dist/src/tiktok-smart-plus-adgroups.js';
import {campaignRecipe} from '../dist/src/campaign-recipes.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {smartPlusWebBriefs} from './fixtures/tiktok-smart-plus-web.mjs';

/**
 * R2.5 M4b, package r25-m4b-smartvalue: value-based optimization (VBO) of an Upgraded Smart+ website ad group, TikTok's "Create an Upgraded
 * Smart+ Ad Group" and "Update an Upgraded Smart+ Ad Group" (API for Business v1.3, read 2026-12-06): optimization_goal VALUE with
 * deep_bid_type (DEFAULT, AEO, VO_MIN_ROAS, VO_HIGHEST_VALUE), roas_bid (VO_MIN_ROAS, 0.01 to 1,000, "must be the same across all ad groups
 * within the same campaign" under campaign budget optimization), vbo_window and value_rule_set_id. roas_bid is a bid of the ad group.
 */
const TIKTOK = '26262626-2626-4262-8262-262626262626',
  gateway = 'tiktok_native_action',
  account = '123',
  actor = {tenantId: 'tiktok-smart-plus-value', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  key = Buffer.alloc(32, 83).toString('base64');

// ---------- create: the shape of a website VALUE ad group ----------
const web = extra => ({
  advertiser_id: account,
  request_id: '1234567890123457',
  campaign_id: '90',
  operation_status: 'DISABLE',
  adgroup_name: 'Synthetic value group',
  promotion_type: 'WEBSITE',
  optimization_goal: 'VALUE',
  pixel_id: '9',
  optimization_event: 'SHOPPING',
  deep_bid_type: 'VO_HIGHEST_VALUE',
  bid_type: 'BID_TYPE_NO_BID',
  billing_event: 'OCPM',
  targeting_spec: {location_ids: ['6252001']},
  schedule_type: 'SCHEDULE_FROM_NOW',
  schedule_start_time: '2026-12-10 00:00:00',
  budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
  budget: 50,
  ...extra,
});
const plan = body => ({
  gateway,
  accountId: account,
  method: 'POST',
  path: '/v1.3/smart_plus/adgroup/create/',
  body,
});
const shapeOk = body => assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(plan(body), body));
const shapeNo = (body, field) =>
  assert.throws(
    () => assertTiktokSmartPlusAdgroup(plan(body), body),
    e => {
      assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP');
      assert.equal(e.details?.field, field);
      return true;
    },
  );

test('a website VALUE ad group: the goal, its pixel event, deep_bid_type, roas_bid and vbo_window follow the page', () => {
  shapeOk(web());
  shapeOk(web({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 2.5, vbo_window: 'SEVEN_DAYS', value_rule_set_id: '12'}));
  shapeOk(web({deep_bid_type: 'DEFAULT', vbo_window: 'ZERO_DAY'}));
  // roas_bid: 0.01 to 1,000, and only for VO_MIN_ROAS
  shapeOk(web({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 0.01}));
  shapeOk(web({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 1000}));
  shapeNo(web({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 0.009}), 'roas_bid');
  shapeNo(web({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 1000.01}), 'roas_bid');
  shapeNo(web({deep_bid_type: 'VO_MIN_ROAS'}), 'roas_bid');
  shapeNo(web({deep_bid_type: 'VO_MIN_ROAS', roas_bid: '2'}), 'roas_bid');
  shapeNo(web({roas_bid: 2}), 'roas_bid');
  // deep_bid_type is required and is one of the four values
  shapeNo(web({deep_bid_type: undefined}), 'deep_bid_type');
  shapeNo(web({deep_bid_type: 'VO_MAX'}), 'deep_bid_type');
  shapeNo(web({vbo_window: 'ONE_DAY'}), 'vbo_window');
  // the goal takes a pixel and its event, and no bid price
  shapeNo(web({pixel_id: undefined}), 'pixel_id');
  shapeNo(web({optimization_event: undefined}), 'optimization_event');
  shapeNo(web({bid_type: 'BID_TYPE_CUSTOM', conversion_bid_price: 2}), 'conversion_bid_price');
  shapeNo(web({value_rule_set_id: 'abc'}), 'value_rule_set_id');
  // the VBO fields belong to the VALUE goal alone
  const convert = extra => web({optimization_goal: 'CONVERT', deep_bid_type: undefined, ...extra});
  shapeOk(convert());
  for (const k of ['deep_bid_type', 'roas_bid', 'vbo_window'])
    shapeNo(convert({[k]: k === 'roas_bid' ? 2 : k === 'vbo_window' ? 'ZERO_DAY' : 'DEFAULT'}), k);
  shapeNo(
    web({
      optimization_goal: 'CLICK',
      billing_event: 'CPC',
      pixel_id: undefined,
      optimization_event: undefined,
      deep_bid_type: undefined,
      vbo_window: 'ZERO_DAY',
    }),
    'vbo_window',
  );
});

// ---------- edit: roas_bid is a bid of the campaign's ad groups ----------
const group = (id, campaign, extra = {}) => ({
  adgroup_id: id,
  campaign_id: campaign,
  adgroup_name: 'Group ' + id,
  operation_status: 'ENABLE',
  promotion_type: 'WEBSITE',
  optimization_goal: 'VALUE',
  pixel_id: '9',
  optimization_event: 'SHOPPING',
  deep_bid_type: 'VO_MIN_ROAS',
  roas_bid: 2,
  bid_type: 'BID_TYPE_NO_BID',
  budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
  budget: 100,
  schedule_type: 'SCHEDULE_FROM_NOW',
  schedule_start_time: '2026-09-01 00:00:00',
  dayparting: '1'.repeat(336),
  comment_disabled: false,
  share_disabled: false,
  targeting_spec: {location_ids: ['6252001']},
  placement_type: 'PLACEMENT_TYPE_AUTOMATIC',
  ...extra,
});
function fixture() {
  const store = new Store(':memory:', key);
  store.putConnection(
    owner,
    {
      id: TIKTOK,
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
  const groups = {
    400: group('400', '90'),
    401: group('401', '90', {adgroup_name: 'Sibling', roas_bid: 4}),
    402: group('402', '91', {deep_bid_type: 'VO_HIGHEST_VALUE', roas_bid: undefined}),
    403: group('403', '92', {operation_status: 'DISABLE'}),
  };
  const requests = [],
    writes = [];
  let n = 0;
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const u = new URL(String(raw)),
      path = u.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET';
    requests.push(
      method + ' ' + path + (u.searchParams.get('filtering')?.includes('campaign_ids') ? ' (campaign)' : ''),
    );
    if (method === 'GET' && path === '/v1.3/smart_plus/adgroup/get/') {
      const f = JSON.parse(u.searchParams.get('filtering')),
        rows = Object.values(groups)
          .filter(g => (f.adgroup_ids ? f.adgroup_ids.includes(g.adgroup_id) : f.campaign_ids.includes(g.campaign_id)))
          .map(g => structuredClone(g));
      return ok({list: rows, page_info: {page: 1, page_size: 100, total_number: rows.length, total_page: 1}});
    }
    if (method === 'POST' && path === '/v1.3/smart_plus/adgroup/update/') {
      const b = JSON.parse(init.body);
      writes.push(b);
      const {advertiser_id, adgroup_id, ...changes} = b,
        g = groups[adgroup_id];
      Object.assign(g, changes);
      // The page: a campaign with budget optimization keeps roas_bid the same across its ad groups.
      if (changes.roas_bid !== undefined)
        for (const other of Object.values(groups))
          if (other.campaign_id === g.campaign_id) other.roas_bid = changes.roas_bid;
      return ok(structuredClone(g));
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const call = (tool, input) => service.call(tool, input, actor);
  const prepare = payload =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: TIKTOK,
      arguments: {action: 'tiktok_smart_plus_adgroup_update', account_id: account, payload},
    });
  const execute = (id, extra = {}) =>
    call('amcp_write', {action: 'execute', review_id: id, idempotency_key: id, confirmed: true, ...extra});
  const verify = id => call('amcp_campaign', {action: 'verify', review_id: id});
  return {store, groups, requests, writes, prepare, execute, verify};
}

test('a roas_bid edit reads the campaign ad groups, shows each roas_bid it meets before and after and needs spending confirmation', async () => {
  const f = fixture();
  try {
    const p = await f.prepare({adgroup_id: '400', roas_bid: 3});
    assert.equal(p.success, true, JSON.stringify(p));
    assert.deepEqual(p.data.creative_impact.changes.roas_bid, {before: 2, after: 3});
    assert.ok(f.requests.includes('GET /v1.3/smart_plus/adgroup/get/ (campaign)'), 'campaign ad groups read');
    assert.deepEqual(p.data.creative_impact.campaign_bid_changes, [
      {adgroup_id: '401', adgroup_name: 'Sibling', roas_bid: {before: 4, after: 3}},
    ]);
    assert.equal(p.data.creative_impact.may_affect_serving, true);
    assert.match(p.data.creative_impact.effect, /target ROAS/);
    assert.equal((await f.execute(p.data.review_id)).error?.code, 'SPEND_CONFIRMATION_REQUIRED');
    assert.equal(f.writes.length, 0);
    assert.equal((await f.execute(p.data.review_id, {spend_change_confirmed: true})).success, true);
    assert.equal(f.groups[401].roas_bid, 3, 'the sibling moved with it');
    assert.equal(f.groups[402].roas_bid, undefined, 'another campaign is left alone');
    assert.equal((await f.verify(p.data.review_id)).data.status, 'verified');
  } finally {
    f.store.close();
  }
});

test('the roas_bid edit rules stay: VO_MIN_ROAS groups only, 0.01 to 1,000, one number', async () => {
  const f = fixture();
  try {
    const refused = {
      'another strategy': [{adgroup_id: '402', roas_bid: 3}, 'roas_bid'],
      'below the page': [{adgroup_id: '400', roas_bid: 0.001}, 'roas_bid'],
      'above the page': [{adgroup_id: '400', roas_bid: 1001}, 'roas_bid'],
      'text': [{adgroup_id: '400', roas_bid: '3'}, 'roas_bid'],
    };
    for (const [name, [payload, field]] of Object.entries(refused)) {
      const r = await f.prepare(payload);
      assert.equal(
        r.error?.code,
        'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE',
        name + ': ' + JSON.stringify(r.error ?? r.data).slice(0, 300),
      );
      assert.equal(r.error.details?.field, field, name);
    }
    // The update page (update-an-upgraded-smart-ad-group/v1.3, read 2026-12-06) takes neither deep_bid_type nor vbo_window, and the create page
    // says a vbo_window cannot be updated once set: both are refused before any read.
    for (const field of ['deep_bid_type', 'vbo_window']) {
      const r = await f.prepare({
        adgroup_id: '400',
        roas_bid: 3,
        [field]: field === 'vbo_window' ? 'ZERO_DAY' : 'DEFAULT',
      });
      assert.ok(r.error, field + ' is refused');
      assert.match(JSON.stringify(r.error), new RegExp(field), field + ' is named');
    }
    assert.equal(f.writes.length, 0);
    // like every bid edit of this family, a paused ad group's too asks for the flag (the family's rule), though it does not serve now
    const paused = await f.prepare({adgroup_id: '403', roas_bid: 3});
    assert.equal(paused.success, true, JSON.stringify(paused.error ?? paused.data).slice(0, 400));
    assert.equal(paused.data.creative_impact.may_affect_serving, false);
    assert.equal((await f.execute(paused.data.review_id)).error?.code, 'SPEND_CONFIRMATION_REQUIRED');
    assert.equal((await f.execute(paused.data.review_id, {spend_change_confirmed: true})).success, true);
  } finally {
    f.store.close();
  }
});

// ---------- the pack: the purchases pack gains the VALUE goal ----------
const conversions = 'tiktok_smart_plus_website_conversions';
const {conversions: conversionBrief} = smartPlusWebBriefs('18181818-1818-4181-8181-181818181818');
const value = extra => ({...conversionBrief, optimization_goal: 'VALUE', deep_bid_type: 'VO_HIGHEST_VALUE', ...extra});
const refusedBrief = (brief, field) =>
  assert.throws(
    () => campaignRecipe(conversions, brief),
    e => {
      assertRefused(e, 'RECIPE_INPUT_INVALID');
      assert.equal(e.details?.field, field);
      return true;
    },
  );

test('the Smart+ purchases pack optimizes VALUE with deep_bid_type, roas_bid and vbo_window; its CONVERT default is unchanged', () => {
  const [c, g] = campaignRecipe(conversions, value()).steps.map(s => s.arguments.payload);
  assert.equal(c.operation_status, 'DISABLE');
  assert.equal(g.optimization_goal, 'VALUE');
  assert.equal(g.deep_bid_type, 'VO_HIGHEST_VALUE');
  assert.equal(g.bid_type, 'BID_TYPE_NO_BID');
  assert.equal(g.billing_event, 'OCPM');
  assert.equal(g.pixel_id, conversionBrief.pixel_id);
  assert.equal(g.optimization_event, conversionBrief.optimization_event);
  assert.equal(g.roas_bid, undefined);
  const min = campaignRecipe(conversions, value({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 2.5, vbo_window: 'ZERO_DAY'}));
  assert.equal(min.steps[1].arguments.payload.roas_bid, 2.5);
  assert.equal(min.steps[1].arguments.payload.vbo_window, 'ZERO_DAY');
  assert.equal(min.recipe.optimization_goal, 'VALUE');
  const convert = campaignRecipe(conversions, conversionBrief).steps[1].arguments.payload;
  assert.equal(convert.optimization_goal, 'CONVERT');
  for (const k of ['deep_bid_type', 'roas_bid', 'vbo_window']) assert.equal(convert[k], undefined, k);
  assert.equal(
    campaignRecipe(conversions, {...conversionBrief, optimization_goal: 'CONVERT'}).steps[1].arguments.payload
      .optimization_goal,
    'CONVERT',
  );
});

test('the Smart+ purchases pack reads deep_bid_type and vbo_window as every choice is read: a folded value sends the listed one', () => {
  const g = campaignRecipe(
    conversions,
    value({optimization_goal: 'value', deep_bid_type: 'vo_min_roas', roas_bid: 2, vbo_window: 'zero_day'}),
  ).steps[1].arguments.payload;
  assert.equal(g.optimization_goal, 'VALUE');
  assert.equal(g.deep_bid_type, 'VO_MIN_ROAS');
  assert.equal(g.vbo_window, 'ZERO_DAY');
});

test('the Smart+ purchases pack refuses a VALUE brief that TikTok would refuse, and VBO fields on CONVERT', () => {
  refusedBrief(value({deep_bid_type: undefined}), 'deep_bid_type');
  refusedBrief(value({deep_bid_type: 'VO_MAX'}), 'deep_bid_type');
  refusedBrief(value({deep_bid_type: 'VO_MIN_ROAS'}), 'roas_bid');
  refusedBrief(value({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 0}), 'roas_bid');
  refusedBrief(value({deep_bid_type: 'VO_MIN_ROAS', roas_bid: 1001}), 'roas_bid');
  refusedBrief(value({roas_bid: 2}), 'roas_bid');
  refusedBrief(value({vbo_window: 'ONE_DAY'}), 'vbo_window');
  refusedBrief({...conversionBrief, optimization_goal: 'CLICK'}, 'optimization_goal');
  for (const [k, v] of [
    ['deep_bid_type', 'DEFAULT'],
    ['roas_bid', 2],
    ['vbo_window', 'ZERO_DAY'],
  ])
    refusedBrief({...conversionBrief, [k]: v}, k);
});
