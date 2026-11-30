// R2.5 r25-fr-live-gaps: four gaps the friction release's Google live check found (the lead's rerun of 2026-11-28, a Google test account), rebuilt
// offline with synthetic IDs and a synthetic Google. g1: a missing bid names the caller's field. g2: a budget no campaign uses is no spend change
// and stops nothing. g3: "nothing to change" is no review. g4: a removed budget reads back as REMOVED, not as missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {account, at, google, shoppingCustomer, treeEdit} from './fixtures/google-shopping-build.mjs';

const copy = 'AMCP_COPY_LISTING_GROUPS',
  match = 'AMCP_MATCH_LISTING_GROUPS';
const ids = n => Array.from({length: n}, (_, i) => 'SKU-' + String(i + 1).padStart(5, '0'));
const group = id => at('adGroups', id);
/** Existing PAUSED Standard Shopping ad groups of one PAUSED Shopping campaign under `strategy`. */
const adGroups = (strategy, ...groupIds) => ({
  adGroups: Object.fromEntries(
    groupIds.map(g => [group(g), {status: 'PAUSED', type: 'SHOPPING_PRODUCT_ADS', campaign: at('campaigns', '40')}]),
  ),
  campaigns: {
    [at('campaigns', '40')]: {
      status: 'PAUSED',
      advertisingChannelType: 'SHOPPING',
      shoppingSetting: {merchantId: '555'},
      biddingStrategyType: strategy,
    },
  },
});
const node = (g, id, type, parent, caseValue, extra = {}) => ({
  resource_name: at('adGroupCriteria', g + '~' + (100000 + id)),
  ad_group: group(g),
  criterion_id: String(100000 + id),
  type: 'LISTING_GROUP',
  negative: false,
  status: 'ENABLED',
  listing_group: {
    type,
    ...(parent
      ? {parent_ad_group_criterion: at('adGroupCriteria', g + '~' + (100000 + parent)), case_value: caseValue}
      : {}),
  },
  ...extra,
});
const flatTree = (g, items, bid = '500000') => [
  node(g, 1, 'SUBDIVISION'),
  ...items.map((sku, i) => node(g, 2 + i, 'UNIT', 1, {product_item_id: {value: sku}}, {cpc_bid_micros: bid})),
  node(g, 2 + items.length, 'UNIT', 1, {product_item_id: {}}, {negative: true}),
];
const build = (x, action, payload) =>
  x.call('amcp_write', {action: 'prepare', gateway: google, arguments: {action, account_id: account, payload}});
const nothingSent = x => {
  assert.equal(x.mutates.length, 0, 'no mutate');
  assert.equal(x.validations.length, 0, 'no validate-only request');
};

test('g1: a match without cpc_bid_micros on a Manual CPC ad group is refused, before any request, naming payload.cpc_bid_micros and saying to add it', async t => {
  const x = shoppingCustomer({...adGroups('MANUAL_CPC', '55'), criteria: flatTree('55', ids(1))});
  t.after(() => x.store.close());
  const r = await build(x, match, {targets: [{ad_group_id: '55'}], list: {item_ids: ids(3)}});
  assertRefused(r, 'INVALID_SHOPPING_LISTING_GROUP', {message: /payload\.cpc_bid_micros/});
  assert.equal(r.error.details.field, 'payload.cpc_bid_micros');
  assert.doesNotMatch(r.error.message, /operations\[|cpcBidMicros/);
  assert.match(r.error.message, /add cpc_bid_micros/i);
  nothingSent(x);
  // The same call with a bid prepares: the refusal is the missing bid and nothing else.
  const ok = await build(x, match, {
    targets: [{ad_group_id: '55'}],
    list: {item_ids: ids(3)},
    cpc_bid_micros: '100000',
  });
  assert.equal(ok.success, true, JSON.stringify(ok).slice(0, 500));
});

test('g1: a copy whose source tree has a unit without a bid, onto a Manual CPC ad group, is refused naming the source (a copy takes no bid), before any request', async t => {
  const bare = [
    node('60', 1, 'SUBDIVISION'),
    node('60', 2, 'UNIT', 1, {product_item_id: {value: 'SKU-00001'}}),
    node('60', 3, 'UNIT', 1, {product_item_id: {}}, {negative: true}),
  ];
  const x = shoppingCustomer({...adGroups('MANUAL_CPC', '60', '61'), criteria: bare});
  t.after(() => x.store.close());
  const r = await build(x, copy, {source: {ad_group_id: '60'}, targets: [{ad_group_id: '61'}]});
  assertRefused(r, 'INVALID_SHOPPING_LISTING_GROUP', {message: /Manual CPC/});
  assert.equal(r.error.details.field, 'payload.source');
  assert.doesNotMatch(r.error.message, /operations\[|cpcBidMicros/);
  nothingSent(x);
});

test("g1 negative: a hand-written tree edit keeps today's message and field (the operation it is about), and a strategy that is not Manual CPC decides nothing", async t => {
  const x = shoppingCustomer({...adGroups('MANUAL_CPC', '55')});
  t.after(() => x.store.close());
  const bare = treeEdit({
    adGroup: '55',
    nodes: [
      {number: 0, name: at('adGroupCriteria', '55~-1'), type: 'SUBDIVISION'},
      {
        number: 1,
        name: at('adGroupCriteria', '55~-2'),
        type: 'UNIT',
        parent: at('adGroupCriteria', '55~-1'),
        caseValue: {product_item_id: {value: 'SKU-1'}},
      },
      {
        number: 2,
        name: at('adGroupCriteria', '55~-3'),
        type: 'UNIT',
        parent: at('adGroupCriteria', '55~-1'),
        caseValue: {product_item_id: {}},
        negative: true,
      },
    ],
  });
  const r = await x.prepareEdit(bare);
  assertRefused(r, 'INVALID_SHOPPING_LISTING_GROUP', {
    message: /^A unit that bids needs cpc_bid_micros while its campaign bids Manual CPC/,
  });
  assert.match(r.error.details.field, /^operations\[\d+\]\.create\.cpcBidMicros$/);
  nothingSent(x);
  const other = shoppingCustomer({...adGroups('TARGET_SPEND', '55'), criteria: flatTree('55', ids(1))});
  t.after(() => other.store.close());
  const ok = await build(other, match, {targets: [{ad_group_id: '55'}], list: {item_ids: ids(3)}});
  assert.equal(ok.success, true, JSON.stringify(ok).slice(0, 500));
});

// r25-fr-gleft L1: the remedy of the g1 refusal names the call the caller made, not the hand-written review it never sent.
test('gleft L1: the missing-bid remedy and next_action name AMCP_MATCH_LISTING_GROUPS, and a copy names AMCP_COPY_LISTING_GROUPS', async t => {
  const x = shoppingCustomer({...adGroups('MANUAL_CPC', '55'), criteria: flatTree('55', ids(1))});
  t.after(() => x.store.close());
  const m = await build(x, match, {targets: [{ad_group_id: '55'}], list: {item_ids: ids(3)}});
  assertRefused(m, 'INVALID_SHOPPING_LISTING_GROUP');
  for (const text of [m.error.remedy.action, m.error.next_action]) {
    assert.match(text, /AMCP_MATCH_LISTING_GROUPS/);
    assert.match(text, /cpc_bid_micros/);
    assert.doesNotMatch(text, /google_ads_v23_ad_group_criterion_mutate_ad_group_criteria/);
  }
  const bare = [
    node('60', 1, 'SUBDIVISION'),
    node('60', 2, 'UNIT', 1, {product_item_id: {value: 'SKU-00001'}}),
    node('60', 3, 'UNIT', 1, {product_item_id: {}}, {negative: true}),
  ];
  const y = shoppingCustomer({...adGroups('MANUAL_CPC', '60', '61'), criteria: bare});
  t.after(() => y.store.close());
  const c = await build(y, copy, {source: {ad_group_id: '60'}, targets: [{ad_group_id: '61'}]});
  assertRefused(c, 'INVALID_SHOPPING_LISTING_GROUP');
  for (const text of [c.error.remedy.action, c.error.next_action]) {
    assert.match(text, /AMCP_COPY_LISTING_GROUPS/);
    assert.doesNotMatch(text, /google_ads_v23_ad_group_criterion_mutate_ad_group_criteria/);
  }
  // Negative: a hand-written tree keeps the text that names its own review.
  const z = shoppingCustomer({...adGroups('MANUAL_CPC', '55')});
  t.after(() => z.store.close());
  const hand = await z.prepareEdit(
    treeEdit({
      adGroup: '55',
      nodes: [
        {number: 0, name: at('adGroupCriteria', '55~-1'), type: 'SUBDIVISION'},
        {
          number: 1,
          name: at('adGroupCriteria', '55~-2'),
          type: 'UNIT',
          parent: at('adGroupCriteria', '55~-1'),
          caseValue: {product_item_id: {value: 'SKU-1'}},
        },
        {
          number: 2,
          name: at('adGroupCriteria', '55~-3'),
          type: 'UNIT',
          parent: at('adGroupCriteria', '55~-1'),
          caseValue: {product_item_id: {}},
          negative: true,
        },
      ],
    }),
  );
  assertRefused(hand, 'INVALID_SHOPPING_LISTING_GROUP');
  for (const text of [hand.error.remedy.action, hand.error.next_action]) {
    assert.match(
      text,
      /call amcp_write with action prepare for google_ads_v23_ad_group_criterion_mutate_ad_group_criteria again/,
    );
    assert.doesNotMatch(text, /AMCP_(MATCH|COPY)_LISTING_GROUPS/);
  }
});

test('g3: a match or a copy whose targets already have the tree answers no_change with the terminal state "complete", no review and no next_call; a prepare that makes a review is still review_required', async t => {
  const x = shoppingCustomer({
    ...adGroups('MANUAL_CPC', '55', '60', '61'),
    criteria: [...flatTree('55', ids(3)), ...flatTree('60', ids(2)), ...flatTree('61', ids(2))],
  });
  t.after(() => x.store.close());
  const again = await build(x, match, {
    targets: [{ad_group_id: '55'}],
    list: {item_ids: ids(3)},
    cpc_bid_micros: '500000',
  });
  const copied = await build(x, copy, {source: {ad_group_id: '60'}, targets: [{ad_group_id: '61'}]});
  for (const r of [again, copied]) {
    assert.equal(r.data.no_change, true, JSON.stringify(r).slice(0, 400));
    assert.equal(r.meta.workflow.state, 'complete');
    assert.equal(r.meta.workflow.next_call, undefined);
    assert.equal(r.meta.workflow.review_id, undefined);
    assert.equal(r.data.review_id, undefined);
  }
  nothingSent(x);
  // Negative: the same match with one more id makes a review, which stays review_required.
  const more = await build(x, match, {
    targets: [{ad_group_id: '55'}],
    list: {item_ids: ids(4)},
    cpc_bid_micros: '500000',
  });
  assert.equal(more.success, true, JSON.stringify(more).slice(0, 400));
  assert.equal(more.data.no_change, undefined);
  assert.equal(more.meta.workflow.state, 'review_required');
});

// g2 and g4: a synthetic Google that answers the budget read as Google does.
const actor = {tenantId: 'live-gaps', userId: 'writer', role: 'operator'},
  admin = {...actor, role: 'admin'},
  budget = n => at('campaignBudgets', n),
  removal = names => ({
    action: 'google_ads_v23_campaign_budget_mutate_campaign_budgets',
    payload: {operations: names.map(n => ({remove: budget(n)}))},
  });
function budgets(rows, {afterRemoval} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 62).toString('base64'));
  store.putConnection(
    admin,
    {
      id: 'c',
      tenantId: actor.tenantId,
      gateway: google,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  store.rememberResource({id: 'c', tenantId: actor.tenantId, gateway: google}, account, '111');
  // r25-approval-modes: these tests are about the every_change gate (confirmed on a destructive write, the spend flag on a budget removal); the default is never.
  saveSpendPolicy(store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'every_change'}});
  const mutates = [],
    queries = [];
  let removed = false;
  const s = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (url, init = {}) => {
      const path = new URL(String(url)).pathname,
        body = JSON.parse(String(init.body ?? '{}'));
      if (!path.endsWith('/googleAds:search')) {
        mutates.push(body);
        removed = true;
        return Response.json({results: (body.operations ?? []).map(o => ({resourceName: o.remove}))});
      }
      queries.push(String(body.query));
      if (/FROM customer/.test(body.query))
        return Response.json({results: [{customer: {id: account, currencyCode: 'USD', timeZone: 'UTC'}}]});
      const wanted = [...String(body.query).matchAll(/'(customers\/[^']+)'/g)].map(m => m[1]),
        // After the removal Google reads the budget as REMOVED (the live read-back), with the fields the query names.
        pick = r => (removed ? {...r, ...(afterRemoval ?? {status: 'REMOVED'})} : r),
        listed = rows.filter(r => wanted.includes(r.resourceName)).map(r => ({campaignBudget: pick(r)}));
      // A field the query does not select is not in Google's row.
      const selected = new Set(
        [...String(body.query).matchAll(/campaign_budget\.([a-z_]+)/g)].map(m =>
          m[1].replace(/_([a-z])/g, (_, c) => c.toUpperCase()),
        ),
      );
      return Response.json({
        results: listed.map(row => ({
          campaignBudget: Object.fromEntries(Object.entries(row.campaignBudget).filter(([k]) => selected.has(k))),
        })),
      });
    }),
    undefined,
    {allowWrites: true, maxBudgetChange: 0, requireBeforeState: true},
  );
  const call = input => s.call('amcp_write', {gateway: google, connection_id: 'c', ...input}, actor);
  return {
    store,
    mutates,
    queries,
    prepare: names => call({action: 'prepare', arguments: {account_id: account, ...removal(names)}}),
    execute: (p, extra = {}) =>
      call({
        action: 'execute',
        review_id: p.data.review_id,
        confirmed: true,
        ...extra,
      }),
    verify: p => s.call('amcp_campaign', {action: 'verify', review_id: p.data.review_id}, actor),
  };
}
const row = (n, extra = {}) => ({
  resourceName: budget(n),
  name: 'Budget ' + n,
  amountMicros: '1000000',
  deliveryMethod: 'STANDARD',
  status: 'ENABLED',
  ...extra,
});
const flagged = p =>
  p.data.execute_requirements.reasons.some(x => x.flag === 'spend_change_confirmed') ||
  p.data.execute_requirements.spend_change_confirmed === true;

test('g2: removing budgets that no campaign uses (reference_count 0) is destructive and irreversible but no spend change and stops no delivery; execute needs only confirmed', async t => {
  for (const zero of ['0', 0]) {
    const x = budgets([row('9', {referenceCount: zero}), row('10', {referenceCount: zero})]);
    t.after(() => x.store.close());
    const p = await x.prepare(['9', '10']);
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    assert.match(
      x.queries.find(q => /FROM campaign_budget/.test(q)),
      /campaign_budget\.reference_count/,
    );
    assert.deepEqual(p.data.effects, {
      destructive: true,
      irreversible: true,
      publishes_live: false,
      stops_delivery: false,
    });
    assert.equal(flagged(p), false, JSON.stringify(p.data.execute_requirements).slice(0, 600));
    assert.equal(p.data.execute_requirements.confirmed, true);
    assert.ok(p.data.execute_requirements.reasons.some(r => r.effect === 'destructive'));
    assert.ok(!p.data.execute_requirements.reasons.some(r => r.effect === 'stops_delivery'));
    assert.deepEqual(p.meta.workflow.required_acknowledgements, ['confirmed']);
    assert.deepEqual(p.meta.workflow.next_call.add_after_user_approval, {confirmed: true});
    // Execute without the spend flag is accepted; without confirmed it is still refused.
    assertRefused(await x.execute(p, {confirmed: false}), 'CONFIRMATION_REQUIRED', {writes: x.mutates.length});
    const e = await x.execute(p);
    assert.equal(e.success, true, JSON.stringify(e).slice(0, 600));
    assert.equal(x.mutates.length, 1);
  }
});

test('g2 negative: a budget a campaign still uses, a read without the count, a count that is no number, and a batch with one budget in use are each flagged as before and refused without the spend flag', async t => {
  const cases = {
    'used by a campaign': [[row('9', {referenceCount: '1'})], ['9']],
    'used by many': [[row('9', {referenceCount: '12'})], ['9']],
    'no count read': [[row('9')], ['9']],
    'count is null': [[row('9', {referenceCount: null})], ['9']],
    'count is text': [[row('9', {referenceCount: 'none'})], ['9']],
    'count is negative': [[row('9', {referenceCount: '-1'})], ['9']],
    'count is fractional': [[row('9', {referenceCount: '0.0'})], ['9']],
    'count is empty': [[row('9', {referenceCount: ''})], ['9']],
    'count is a list': [[row('9', {referenceCount: ['0']})], ['9']],
    'a batch with one in use': [
      [row('9', {referenceCount: '0'}), row('10', {referenceCount: '2'})],
      ['9', '10'],
    ],
    'a batch with one unread': [
      [row('9', {referenceCount: '0'}), row('10', {referenceCount: undefined})],
      ['9', '10'],
    ],
  };
  for (const [name, [rows, names]] of Object.entries(cases)) {
    const x = budgets(rows);
    t.after(() => x.store.close());
    const p = await x.prepare(names);
    assert.equal(p.success, true, name + ': ' + JSON.stringify(p).slice(0, 400));
    assert.equal(p.data.effects.stops_delivery, true, name);
    assert.equal(flagged(p), true, name);
    assert.ok(p.meta.workflow.required_acknowledgements.includes('spend_change_confirmed'), name);
    assert.equal(p.data.effects.destructive, true, name);
    assertRefused(await x.execute(p), 'SPEND_CONFIRMATION_REQUIRED', {writes: x.mutates.length});
    assert.equal((await x.execute(p, {spend_change_confirmed: true})).success, true, name);
  }
});

test('g4: the removal read selects the budget status, so a removed budget verifies; a budget the read-back still shows ENABLED ends in a mismatch', async t => {
  const x = budgets([row('9', {referenceCount: '0'})]);
  t.after(() => x.store.close());
  const p = await x.prepare(['9']);
  assert.match(
    x.queries.find(q => /FROM campaign_budget/.test(q)),
    /campaign_budget\.status/,
  );
  assert.equal((await x.execute(p)).success, true);
  const v = await x.verify(p);
  assert.equal(v.data.status, 'verified', JSON.stringify(v.data).slice(0, 700));
  // Negative: Google still reads the budget as ENABLED after the removal call.
  const y = budgets([row('9', {referenceCount: '0'})], {afterRemoval: {status: 'ENABLED'}});
  t.after(() => y.store.close());
  const q = await y.prepare(['9']);
  assert.equal((await y.execute(q)).success, true);
  // A stable disagreement is a mismatch once a second round reads the same state (src/write-verification.ts settled); the first round is inconclusive.
  const first = await y.verify(q);
  assert.equal(first.data.status, 'inconclusive', JSON.stringify(first.data).slice(0, 700));
  const w = await y.verify(q);
  assert.equal(w.data.status, 'mismatch', JSON.stringify(w.data).slice(0, 700));
  assert.deepEqual(w.data.checks[0].changed_fields, ['/status']);
});
