// r25-google-ad-edits-mixed, item 2: one Google change creates and edits together. One atomic googleAds:mutate holds creates, updates and removals in any order
// (the pinned v25 text of GoogleAdsService.Mutate: "Mutate operations create, update, or remove resources", "atomic transactions with multiple types of
// resources"; a temporary name is created before it is used). The review is the union of the two reviews: each half is read, judged and acknowledged as its own
// review would, once, the impact names both, the verification reads both back, the execute's state check covers the edited resources and the parents of the
// creates, and the validate-only check at prepare is put to Google with the whole request. Mixing is never refused as such. Synthetic Google
// (tests/fixtures/google-edit-build.mjs); nothing reaches it.
import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Registry} from '../dist/src/catalog.js';
import {Compiler} from '../dist/src/compiler.js';
import {
  googleAtomicOutcome,
  googleBuildLookup,
  googleBuildResults,
  googleEditLookup,
} from '../dist/src/google-atomic-builds.js';
import {googleCreated} from '../dist/src/google-write-reconciliation.js';
import {
  adGroupName,
  adName,
  adResourceName,
  at,
  budgetName,
  campaignName,
  editCustomer,
  existing,
  existingAds,
  remove,
  update,
} from './fixtures/google-edit-build.mjs';

before(() => {
  process.env.AMCP_WRITE_RECONCILE_DELAY_MS = '0';
  process.env.AMCP_WRITE_RECONCILE_ROUND_MS = '0';
});
after(() => {
  delete process.env.AMCP_WRITE_RECONCILE_DELAY_MS;
  delete process.env.AMCP_WRITE_RECONCILE_ROUND_MS;
});

const rows = () => ({...existing(), ...existingAds()});
const urls = ['https://example.test/landing?utm_source=mixed'];
const adEdit = (i = 1, record = {final_urls: urls}) => update('ad_operation', adResourceName(i), record);
const tempBudget = at('campaignBudgets', -1),
  tempCampaign = at('campaigns', -2),
  tempAdGroup = at('adGroups', -3);
// The creates of a new Search tree, named by `tag` (a name is unique among live campaigns): every one starts PAUSED unless it is told otherwise.
const budgetOp = (tag, amount = '4000000') => ({
  campaign_budget_operation: {
    create: {
      resource_name: tempBudget,
      name: 'Mixed budget ' + tag,
      amount_micros: amount,
      delivery_method: 'STANDARD',
      explicitly_shared: false,
    },
  },
});
const campaignOp = (tag, status = 'PAUSED') => ({
  campaign_operation: {
    create: {
      resource_name: tempCampaign,
      name: 'Mixed campaign ' + tag,
      status,
      advertising_channel_type: 'SEARCH',
      campaign_budget: tempBudget,
      manual_cpc: {},
      network_settings: {target_google_search: true, target_search_network: false, target_content_network: false},
      contains_eu_political_advertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    },
  },
});
const adGroupOp = (tag, status = 'PAUSED') => ({
  ad_group_operation: {
    create: {
      resource_name: tempAdGroup,
      name: 'Mixed ad group ' + tag,
      campaign: tempCampaign,
      status,
      type: 'SEARCH_STANDARD',
      cpc_bid_micros: '1500000',
    },
  },
});
const adOp = (adGroup = tempAdGroup, status = 'PAUSED') => ({
  ad_group_ad_operation: {
    create: {
      ad_group: adGroup,
      status,
      ad: {
        responsive_search_ad: {
          headlines: [{text: 'Acme'}, {text: 'Acme widgets'}, {text: 'Buy Acme'}],
          descriptions: [{text: 'Widgets for all.'}, {text: 'Fast delivery.'}],
        },
        final_urls: ['https://example.test/new'],
      },
    },
  },
});
/** An ad group created under a campaign that exists (no temporary name): it serves at once when it starts ENABLED under a campaign that serves. */
const childOp = (tag, campaign, status = 'PAUSED') => ({
  ad_group_operation: {
    create: {name: 'Child ' + tag, campaign, status, type: 'SEARCH_STANDARD', cpc_bid_micros: '1500000'},
  },
});
const tree = (tag, {campaign = 'PAUSED', ad = 'PAUSED'} = {}) => [
  budgetOp(tag),
  campaignOp(tag, campaign),
  adGroupOp(tag),
  adOp(tempAdGroup, ad),
];
const keyOf = op => Object.keys(op)[0];
/** The plan of a request, as the compiler makes it without sending anything. */
const compile = operations =>
  new Compiler(new Registry()).compile(
    'google_ads_native_action',
    {
      action: 'google_ads_v23_google_ads_mutate',
      account_id: '123',
      dry_run: true,
      payload: {mutate_operations: operations},
    },
    {mode: 'strict', flags: {}},
  );
const stateReads = (x, resource) =>
  x.requests.search.filter(q =>
    new RegExp(' FROM ' + resource + ' WHERE ' + resource + '\\.resource_name IN ').test(q),
  );

test('one request that creates a PAUSED tree and edits existing resources is one review: one validate-only check, every read once, both halves in the impact, one write, a read-back of each operation', async t => {
  const x = editCustomer({rows: rows(), policy: {providerCheckByDefault: true}});
  t.after(() => x.store.close());
  // Grouped by resource type, as Google's latency note on GoogleAdsService.Mutate asks: budgets, campaigns, ad groups, ads.
  const operations = [
    budgetOp('A'), //                                                                      0 create
    update('campaign_budget_operation', budgetName(2), {amount_micros: '9000000'}), //  1 edit: lowered
    campaignOp('A'), //                                                                    2 create
    update('campaign_operation', campaignName(1), {name: 'Renamed'}), //                 3 edit
    adGroupOp('A'), //                                                                     4 create
    adOp(), //                                                                             5 create
    adEdit(1), //                                                                          6 edit: a final URL
  ];
  const review = await x.prepare(operations);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
  // Google itself was asked about the whole request, the creates and the edits together, before anything was sent.
  assert.equal(review.data.provider_check?.status, 'provider_validated', JSON.stringify(review.data.provider_check));
  assert.equal(x.requests.validate.length, 1);
  assert.equal(x.requests.validate[0].mutate_operations.length, 7);
  assert.equal(x.requests.mutate.length, 0, 'prepare writes nothing');
  // The union of the reads, each once: the customer, and the state of each type of edited resource.
  assert.equal(x.requests.search.filter(q => / FROM customer /.test(q + ' ')).length, 1, 'the customer is read once');
  for (const resource of ['ad', 'campaign', 'campaign_budget'])
    assert.equal(stateReads(x, resource).length, 1, resource + ' is read once: ' + x.requests.search.join(' | '));
  // Nothing spends more, nothing activates and nothing is removed: no acknowledgement is asked of either half.
  const asked = review.data.execute_requirements;
  assert.equal(asked.spend_change_confirmed, false, JSON.stringify(asked));
  assert.equal(asked.cap_override_confirmed, false);
  assert.equal(asked.creative_edit_confirmed, false);
  assert.notEqual(asked.destructive_confirmed, true);
  // The impact names both halves, and each edit by its index in the request.
  const build = review.data.creative_impact.build;
  assert.equal(build.operations, 7);
  assert.deepEqual(build.created, {campaign_budget: 1, campaign: 1, ad_group: 1, ad_group_ad: 1});
  assert.deepEqual(build.edits, {'update ad': 1, 'update campaign': 1, 'update campaign_budget': 1});
  assert.deepEqual(
    build.campaigns,
    [{name: 'Mixed campaign A', status: 'PAUSED'}],
    'the campaign the request creates is named',
  );
  assert.deepEqual(
    build.changes.map(c => [c.operation, c.action]),
    [
      [1, 'update'],
      [3, 'update'],
      [6, 'update'],
    ],
  );
  assert.deepEqual(build.changes[1].fields, [{field: 'name', before: 'Campaign 1', after: 'Renamed'}]);
  assert.deepEqual(build.changes[2].fields, [
    {field: 'final_urls', before: ['https://example.test/old-1'], after: urls},
  ]);
  // One request carries both halves, in the order they were given.
  const done = await x.execute(review);
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 1200));
  assert.equal(x.requests.mutate.length, 1);
  assert.deepEqual(x.requests.mutate[0].mutate_operations.map(keyOf), [
    'campaign_budget_operation',
    'campaign_budget_operation',
    'campaign_operation',
    'campaign_operation',
    'ad_group_operation',
    'ad_group_ad_operation',
    'ad_operation',
  ]);
  assert.equal(x.table.campaign[campaignName(1)].name, 'Renamed');
  assert.equal(x.table.campaign_budget[budgetName(2)].amount_micros, '9000000');
  assert.deepEqual(x.table.ad[adResourceName(1)].final_urls, urls);
  const made = Object.values(x.table.campaign).filter(r => r.name === 'Mixed campaign A');
  assert.equal(made.length, 1);
  assert.equal(
    Object.values(x.table.ad_group).find(r => r.name === 'Mixed ad group A').campaign,
    made[0].resource_name,
    'the ad group is under the campaign Google created',
  );
  // Both halves are read back: one check for each of the 7 operations, none of them different from what was sent.
  const verified = await x.verify(review);
  assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1500));
  assert.equal(verified.data.checks.length, 7);
  assert.ok(verified.data.checks.every(c => c.status === 'verified' && c.changed_fields.length === 0));
  // A replay sends nothing.
  assert.equal((await x.execute(review)).data.replayed, true);
  assert.equal(x.requests.mutate.length, 1);
});

test('the order of the operations is the caller’s: a create may come before, between or after the edits, each answered at its own index', async () => {
  const orders = {
    'creates first': () => [
      budgetOp('O1'),
      campaignOp('O1'),
      adEdit(1),
      update('campaign_operation', campaignName(2), {name: 'Two'}),
    ],
    'edits first': () => [
      adEdit(1),
      update('campaign_operation', campaignName(2), {name: 'Two'}),
      budgetOp('O2'),
      campaignOp('O2'),
    ],
    'between': () => [
      budgetOp('O3'),
      adEdit(1),
      campaignOp('O3'),
      update('campaign_operation', campaignName(2), {name: 'Two'}),
    ],
  };
  for (const [what, make] of Object.entries(orders)) {
    const x = editCustomer({rows: rows()});
    try {
      const operations = make();
      const review = await x.prepare(operations);
      assert.equal(review.success, true, what + ': ' + JSON.stringify(review).slice(0, 900));
      const done = await x.execute(review);
      assert.equal(done.success, true, what + ': ' + JSON.stringify(done).slice(0, 900));
      assert.deepEqual(x.requests.mutate[0].mutate_operations.map(keyOf), operations.map(keyOf), what);
      assert.equal(x.table.campaign[campaignName(2)].name, 'Two', what);
      assert.deepEqual(x.table.ad[adResourceName(1)].final_urls, urls, what);
      const verified = await x.verify(review);
      assert.equal(verified.data.status, 'verified', what + ': ' + JSON.stringify(verified.data).slice(0, 1200));
      assert.equal(verified.data.checks.length, 4, what);
    } finally {
      x.store.close();
    }
  }
  // A temporary name is still created before it is used, whatever else the request holds.
  const x = editCustomer({rows: rows()});
  try {
    const reversed = await x.prepare([adEdit(1), campaignOp('O4'), budgetOp('O4')]);
    assertRefused(reversed, 'INVALID_GOOGLE_BUILD', {
      writes: x.requests.mutate.length,
      message: /no earlier operation of this build creates/,
    });
    assert.equal(reversed.error.details.operation, 1, 'the create, by its index in the request');
  } finally {
    x.store.close();
  }
});

/** Prepare the request, say whether the review asks for the spend flag, and prove it: refused without it (when asked) and applied with it. */
async function asks(operations, rowsOf = rows()) {
  const x = editCustomer({rows: rowsOf});
  try {
    const review = await x.prepare(operations);
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 900));
    const needed = review.data.execute_requirements.spend_change_confirmed === true;
    const without = await x.execute(review);
    if (needed) {
      assertRefused(without, 'SPEND_CONFIRMATION_REQUIRED', {writes: x.requests.mutate.length});
      const withFlag = await x.execute(review, {spend_change_confirmed: true});
      assert.equal(withFlag.success, true, JSON.stringify(withFlag).slice(0, 900));
    } else assert.equal(without.success, true, JSON.stringify(without).slice(0, 900));
    assert.equal(x.requests.mutate.length, 1);
    return needed;
  } finally {
    x.store.close();
  }
}

test('a mixed request asks what either half asks, and nothing the other half would not: the spend flag follows the creates that serve at once and the edits that raise or enable', async () => {
  const serving = rows();
  serving.campaign[campaignName(1)].status = 'ENABLED';
  for (const [what, operations, expected, rowsOf] of [
    ['a PAUSED tree and an ad URL edit', [...tree('M1'), adEdit()], false],
    [
      'a PAUSED tree and a budget lowered',
      [...tree('M2'), update('campaign_budget_operation', budgetName(1), {amount_micros: '9000000'})],
      false,
    ],
    [
      'a PAUSED tree and a budget raised',
      [...tree('M3'), update('campaign_budget_operation', budgetName(1), {amount_micros: '11000000'})],
      true,
    ],
    [
      'a PAUSED tree and an ad group enabled',
      [...tree('M4'), update('ad_group_operation', adGroupName(1), {status: 'ENABLED'})],
      true,
    ],
    ['a campaign created ENABLED and an ad URL edit', [budgetOp('M5'), campaignOp('M5', 'ENABLED'), adEdit()], true],
    [
      'an ad group created ENABLED under a campaign that serves, and an ad URL edit',
      [childOp('M6', campaignName(1), 'ENABLED'), adEdit()],
      true,
      serving,
    ],
    [
      'an ad group created ENABLED under a campaign that is PAUSED, and an ad URL edit',
      [childOp('M7', campaignName(1), 'ENABLED'), adEdit()],
      false,
    ],
  ])
    assert.equal(await asks(operations, rowsOf), expected, what);
});

test('a removal beside creates keeps the deletion rules of the owner: the destructive tier asks destructive_confirmed, and allow_deletion false refuses the whole request', async t => {
  const x = editCustomer({rows: rows()});
  t.after(() => x.store.close());
  x.policySave({
    enforcement: 'block',
    allow_activation: true,
    allow_deletion: true,
    require_destructive_confirmation: true,
  });
  const review = await x.prepare([...tree('D1'), remove('ad_group_ad_operation', adName(2)), adEdit(1)]);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
  assert.equal(review.data.execute_requirements.destructive_confirmed, true, 'the removal is destructive');
  assert.equal(review.data.creative_impact.build.removes, 1);
  assertRefused(await x.execute(review), 'DESTRUCTIVE_CONFIRMATION_REQUIRED', {writes: x.requests.mutate.length});
  const done = await x.execute(review, {destructive_confirmed: true});
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 1200));
  assert.equal(x.table.ad_group_ad[adName(2)].status, 'REMOVED');
  assert.equal(Object.values(x.table.campaign).filter(r => r.name === 'Mixed campaign D1').length, 1);
  const verified = await x.verify(review);
  assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1500));
  assert.equal(verified.data.checks.length, 6, 'the four creates, the removal and the ad edit');
  // The owner's deletion switch off: the same request is refused as a removal alone is, and none of its creates is made.
  x.policySave({enforcement: 'block', allow_activation: true, allow_deletion: false});
  const forbidden = await x.prepare([...tree('D2'), remove('ad_group_ad_operation', adName(3))]);
  assertRefused(
    forbidden.success ? await x.execute(forbidden, {destructive_confirmed: true}) : forbidden,
    'POLICY_DELETION_FORBIDDEN',
    {writes: () => x.requests.mutate.length - 1},
  );
  assert.equal(Object.values(x.table.campaign).filter(r => r.name === 'Mixed campaign D2').length, 0);
});

test('the owner’s activation switch judges both halves: PAUSED creates and a URL edit pass, an ENABLED create or an ENABLED edit is refused, and nothing is sent', async t => {
  const x = editCustomer({rows: rows()});
  t.after(() => x.store.close());
  x.policySave({enforcement: 'block', allow_activation: false, allow_deletion: true});
  const fine = await x.prepare([...tree('A1'), adEdit(1)]);
  assert.equal((await x.execute(fine)).success, true, 'nothing in it activates');
  for (const [what, operations] of [
    ['an ad created ENABLED', [...tree('A2', {ad: 'ENABLED'}), adEdit(2)]],
    [
      'an ad group enabled by the edit half',
      [...tree('A3'), update('ad_group_operation', adGroupName(1), {status: 'ENABLED'})],
    ],
  ]) {
    const review = await x.prepare(operations);
    assertRefused(
      review.success ? await x.execute(review, {spend_change_confirmed: true}) : review,
      'POLICY_ACTIVATION_FORBIDDEN',
      {writes: () => x.requests.mutate.length - 1},
    );
    assert.ok(
      !Object.values(x.table.campaign).some(r => /Mixed campaign A[23]/.test(r.name)),
      what + ': nothing created',
    );
  }
  assert.deepEqual(
    x.table.ad[adResourceName(2)].final_urls,
    ['https://example.test/old-2'],
    'the ad edit beside was not applied either',
  );
});

test('a positive keyword that names no status, added to an ad group that serves, is an activation beside an edit as it is alone: the owner’s switch refuses it, and a PAUSED ad group does not', async t => {
  const serving = rows();
  serving.campaign[campaignName(5)].status = 'ENABLED';
  serving.ad_group[adGroupName(5)].status = 'ENABLED';
  const x = editCustomer({rows: serving});
  t.after(() => x.store.close());
  x.policySave({enforcement: 'block', allow_activation: false, allow_deletion: true});
  // Nothing in it says ENABLED: Google starts a criterion left without a status as enabled, so no scan of the request's words finds it, only the state read.
  const keyword = adGroup => ({
    ad_group_criterion_operation: {create: {ad_group: adGroup, keyword: {text: 'acme widgets', match_type: 'EXACT'}}},
  });
  for (const [what, operations] of [
    ['alone', [keyword(adGroupName(5))]],
    ['before an ad edit', [keyword(adGroupName(5)), adEdit(2)]],
    ['after an ad edit', [adEdit(2), keyword(adGroupName(5))]],
  ]) {
    const review = await x.prepare(operations);
    assertRefused(
      review.success ? await x.execute(review, {spend_change_confirmed: true}) : review,
      'POLICY_ACTIVATION_FORBIDDEN',
      {writes: x.requests.mutate.length},
    );
    assert.equal(x.requests.mutate.length, 0, what);
  }
  // Under an ad group and a campaign that read PAUSED it starts nothing.
  const paused = await x.prepare([keyword(adGroupName(6)), adEdit(2)]);
  assert.equal(paused.success, true, JSON.stringify(paused).slice(0, 900));
  assert.equal((await x.execute(paused)).success, true);
  assert.deepEqual(x.table.ad[adResourceName(2)].final_urls, urls);
});

test('the owner’s budget caps judge each half as they judge it alone: a created budget above the cap and a raise above it are refused, a cut is allowed', async t => {
  const x = editCustomer({rows: rows()});
  t.after(() => x.store.close());
  x.policySave({
    enforcement: 'block',
    allow_activation: true,
    allow_deletion: true,
    max_budget_native: 5000000,
    currency: 'USD',
  });
  // The cap is in Google's native unit, micros: 5 USD. Every existing budget reads 10 USD, above the cap: a cut to 9 is allowed beside a new budget of 4,
  // a raise to 11 is not, and neither is a new budget of 6.
  const cut = await x.prepare([
    ...tree('C1'),
    update('campaign_budget_operation', budgetName(1), {amount_micros: '9000000'}),
  ]);
  const cutDone = cut.success ? await x.execute(cut, {spend_change_confirmed: true}) : cut;
  assert.equal(cutDone.success, true, JSON.stringify(cutDone).slice(0, 900));
  assert.equal(x.table.campaign_budget[budgetName(1)].amount_micros, '9000000');
  for (const [what, operations] of [
    ['a new budget above the cap', [budgetOp('C2', '6000000'), campaignOp('C2')]],
    [
      'a raise above the cap beside a new budget',
      [...tree('C3'), update('campaign_budget_operation', budgetName(2), {amount_micros: '11000000'})],
    ],
  ]) {
    const review = await x.prepare(operations);
    assertRefused(
      review.success ? await x.execute(review, {spend_change_confirmed: true}) : review,
      'POLICY_BUDGET_LIMIT',
      {writes: () => x.requests.mutate.length - 1},
    );
    assert.ok(
      !Object.values(x.table.campaign).some(r => /Mixed campaign C[23]/.test(r.name)),
      what + ': nothing created',
    );
  }
  assert.equal(x.table.campaign_budget[budgetName(2)].amount_micros, '10000000');
});

test('a resource that is both the parent of a create and the target of an edit is read twice and judged as one record: the edit sees its before value, the create sees its parent', async t => {
  // Each read answers the fields it selects, as Google does: the parent read of the create carries no name, the target read of the edit no channel.
  const x = editCustomer({rows: rows(), project: true});
  t.after(() => x.store.close());
  const review = await x.prepare([
    childOp('P1', campaignName(1)),
    update('campaign_operation', campaignName(1), {name: 'Renamed parent'}),
  ]);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
  assert.equal(
    stateReads(x, 'campaign').filter(q => q.includes(campaignName(1))).length,
    2,
    'the parent read of the create and the target read of the edit differ, so both are sent: ' +
      x.requests.search.join(' | '),
  );
  assert.deepEqual(review.data.creative_impact.build.changes[0].fields, [
    {field: 'name', before: 'Campaign 1', after: 'Renamed parent'},
  ]);
  assert.equal((await x.execute(review)).success, true);
  assert.equal(x.table.campaign[campaignName(1)].name, 'Renamed parent');
  const child = Object.values(x.table.ad_group).find(r => r.name === 'Child P1');
  assert.equal(child.campaign, campaignName(1));
  const verified = await x.verify(review);
  assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1200));
  assert.equal(verified.data.checks.length, 2);
});

test('the state check of execute covers both halves: an edited resource, or the parent of a create, changed since prepare refuses the whole request with nothing sent', async () => {
  for (const [what, operations, change] of [
    [
      'the ad a request edits',
      [...tree('S1'), adEdit(1)],
      x => (x.table.ad[adResourceName(1)].final_urls = ['https://example.test/changed-by-someone-else']),
    ],
    [
      'the campaign a create goes under',
      [childOp('S2', campaignName(2)), update('campaign_budget_operation', budgetName(3), {amount_micros: '9000000'})],
      x => (x.table.campaign[campaignName(2)].status = 'ENABLED'),
    ],
  ]) {
    const x = editCustomer({rows: rows()});
    try {
      const review = await x.prepare(operations);
      assert.equal(review.success, true, what + ': ' + JSON.stringify(review).slice(0, 900));
      change(x);
      assertRefused(await x.execute(review, {spend_change_confirmed: true}), 'STATE_CHANGED', {
        writes: x.requests.mutate.length,
      });
      assert.equal(x.requests.mutate.length, 0, what);
      assert.ok(
        !Object.values(x.table.campaign).some(r => /Mixed campaign S1/.test(r.name)),
        what + ': nothing created',
      );
    } finally {
      x.store.close();
    }
  }
});

test('a refusal in a mixed request names the operation by its index in the request, whichever half it is in, and nothing is sent', async t => {
  // A campaign that is REMOVED, and an ad of a type AdService does not update, for the edits the review reads before it refuses.
  const seeded = rows();
  seeded.campaign[campaignName(3)].status = 'REMOVED';
  seeded.ad[adResourceName(4)].type = 'TEXT_AD';
  const x = editCustomer({rows: seeded});
  t.after(() => x.store.close());
  const cases = [
    [
      'an edit the one-service review refuses',
      [...tree('R1'), adEdit(1, {name: 'Renamed'})],
      'INVALID_GOOGLE_BUILD',
      /Immutable or Output only on an ad/,
      4,
    ],
    [
      'a create that names a temporary name nothing creates',
      [adEdit(1), adGroupOp('R2')],
      'INVALID_GOOGLE_BUILD',
      /no earlier operation of this build creates/,
      1,
    ],
    [
      'an edit that names a temporary name of the request',
      [...tree('R3'), update('campaign_operation', campaignName(1), {campaign_budget: tempBudget})],
      'INVALID_GOOGLE_BUILD',
      /an edit takes no temporary name/,
      4,
    ],
    [
      'an edit of a campaign that does not exist',
      [update('campaign_operation', at('campaigns', 777), {name: 'A'}), ...tree('R4')],
      'STATE_NOT_FOUND',
      /no target rows/,
    ],
    [
      'an edit of a campaign that is REMOVED, beside a tree',
      [...tree('R5'), update('campaign_operation', campaignName(3), {name: 'Gone'})],
      'INVALID_GOOGLE_BUILD',
      /is REMOVED, so it cannot be edited/,
      4,
    ],
    [
      'an edit of an ad of a type AdService does not update, beside a tree',
      [...tree('R6'), adEdit(4)],
      'INVALID_GOOGLE_BUILD',
      /TEXT_AD ad, and Google documents that AdService does not update that type/,
      4,
    ],
    [
      'a created budget that is not whole cents, beside an ad edit that comes first',
      [adEdit(1), budgetOp('R7', '4005000'), campaignOp('R7')],
      'BUDGET_PRECISION_INVALID',
      /not a multiple of the smallest unit/,
      1,
    ],
  ];
  for (const [what, operations, code, message, operation] of cases) {
    const r = await x.prepare(operations);
    assertRefused(r, code, {writes: x.requests.mutate.length, message});
    if (operation !== undefined) assert.equal(r.error.details.operation, operation, what);
  }
  // The limit of 1,000 operations is one for the request, whatever it holds: 1,000 edits and a create make 1,001.
  const many = await x.prepare([
    ...Array.from({length: 1000}, (_, i) => update('campaign_operation', at('campaigns', 5000 + i), {name: 'N' + i})),
    adOp(adGroupName(1)),
  ]);
  assertRefused(many, 'INVALID_GOOGLE_BUILD', {writes: x.requests.mutate.length, message: /1–1000 operations/});
  assert.equal(x.requests.mutate.length, 0);
});

test('no combination is refused as such: a create under what the same request removes reaches Google’s validate-only check with the whole request, and Google decides', async t => {
  const x = editCustomer({rows: rows(), policy: {providerCheckByDefault: true}});
  t.after(() => x.store.close());
  const review = await x.prepare([remove('ad_group_operation', adGroupName(1)), adOp(adGroupName(1))]);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
  assert.equal(x.requests.validate.length, 1, 'the whole request was put to Google');
  assert.deepEqual(x.requests.validate[0].mutate_operations.map(keyOf), [
    'ad_group_operation',
    'ad_group_ad_operation',
  ]);
  assert.equal(review.data.creative_impact.build.removes, 1);
  assert.deepEqual(review.data.creative_impact.build.created, {ad_group_ad: 1});
});

test('Google refusing a mixed build applies nothing of either half, and the step is recorded as not applied', async t => {
  const x = editCustomer({rows: rows(), reject: true});
  t.after(() => x.store.close());
  const review = await x.prepare([...tree('G1'), adEdit(1)]);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 900));
  const done = await x.execute(review);
  assertRefused(done, 'UPSTREAM_ERROR');
  assert.equal(x.requests.mutate.length, 1);
  assert.deepEqual(
    x.table.ad[adResourceName(1)].final_urls,
    ['https://example.test/old-1'],
    'the edit was not applied',
  );
  assert.ok(!Object.values(x.table.campaign).some(r => r.name === 'Mixed campaign G1'), 'the creates were not made');
  assert.equal(done.error.details.submission, 'rejected', JSON.stringify(done.error.details));
  assert.equal(done.error.details.key_retired, true);
});

for (const [what, lose, classification, applied] of [
  ['applied', true, 'appears_applied', true],
  ['never received', 'dropped', 'appears_not_applied', false],
]) {
  test(
    'a lost answer to a mixed build (' +
      what +
      '): nothing is resent, and reconcile settles it as ' +
      classification +
      ', by what the build named when it names a campaign, ad group or asset group, and by its edits when it names none',
    async () => {
      for (const [how, operations, tag] of [
        ['named creates', () => [...tree('L1'), adEdit(1)], 'L1'],
        ['unnamed creates', () => [adOp(adGroupName(2)), adEdit(1)], undefined],
      ]) {
        const x = editCustomer({rows: rows(), lose});
        try {
          const review = await x.prepare(operations());
          assertRefused(await x.execute(review), 'WRITE_OUTCOME_UNCERTAIN');
          assert.equal(x.requests.mutate.length, 1, how + ': never sent again under its key');
          const settled = await x.call('amcp_write', {action: 'reconcile', review_id: review.data.review_id});
          assert.equal(settled.success, true, how + ': ' + JSON.stringify(settled).slice(0, 700));
          assert.equal(settled.data.classification, classification, how + ': ' + JSON.stringify(settled.data));
          assert.equal(settled.data.mutation_requests, 0, how + ': reconcile sends nothing');
          assert.equal(x.requests.mutate.length, 1);
          assert.deepEqual(
            x.table.ad[adResourceName(1)].final_urls,
            applied ? urls : ['https://example.test/old-1'],
            how,
          );
          if (tag)
            assert.equal(
              Object.values(x.table.campaign).filter(r => r.name === 'Mixed campaign ' + tag).length,
              applied ? 1 : 0,
              how,
            );
        } finally {
          x.store.close();
        }
      }
    },
  );
}

test('the outcome of a mixed build confirms each operation at its own index: creates by the kind of their result, edits by their name', () => {
  const plan = compile([budgetOp('U'), adEdit(1), campaignOp('U')]);
  const answer = results => ({status: 200, data: {mutateOperationResponses: results}});
  const good = [
    {campaignBudgetResult: {resourceName: at('campaignBudgets', 55)}},
    {adResult: {resourceName: adResourceName(1)}},
    {campaignResult: {resourceName: at('campaigns', 66)}},
  ];
  assert.equal(googleAtomicOutcome(plan, answer(good)), true);
  assert.equal(googleAtomicOutcome(plan, answer(good.slice(1))), false, 'one result short');
  assert.equal(googleAtomicOutcome(plan, answer([...good, ...good])), false, 'one result too many');
  assert.equal(
    googleAtomicOutcome(plan, answer([good[0], {adResult: {resourceName: adResourceName(2)}}, good[2]])),
    false,
    'the edit answers with another ad',
  );
  assert.equal(
    googleAtomicOutcome(plan, answer([good[0], good[1], {campaignResult: {resourceName: at('campaigns', -2)}}])),
    false,
    'a create answers with a temporary name',
  );
  assert.equal(googleAtomicOutcome(plan, answer([good[0], good[1], {}])), false, 'a create with no result');
  assert.equal(
    googleAtomicOutcome(plan, answer([good[0], {campaignResult: {resourceName: adResourceName(1)}}, good[2]])),
    false,
    'the edit answers with a result of another kind',
  );
  assert.equal(
    googleAtomicOutcome(plan, answer([good[1], good[0], good[2]])),
    false,
    'results in another order than the operations',
  );
  // What the lookup of an uncertain build sees: one slot for each operation, at its index; an edit's slot names the resource it edited.
  const lookup = googleBuildLookup(plan);
  assert.deepEqual(lookup.operations, [
    {result: 'campaignBudgetResult'},
    {result: 'adResult', name: adResourceName(1)},
    {result: 'campaignResult'},
  ]);
  assert.deepEqual(
    lookup.anchors.map(a => [a.op, a.resource, a.name]),
    [[2, 'campaign', 'Mixed campaign U']],
    'only a campaign, ad group or asset group (and a shared budget) the creates name is found by name',
  );
  // The result field an operation of each type answers with, from the table the build is checked with.
  assert.deepEqual(googleBuildResults.ad_operation, {kind: 'ads', result: 'adResult'});
  assert.deepEqual(googleBuildResults.campaign_operation, {kind: 'campaigns', result: 'campaignResult'});
});

test('the receipt of the lookup of an uncertain mixed build answers each edit at its own index in the request, and each create with what it was found as, or with nothing', () => {
  // Nothing is read here: the lookup is built from the plan, and its receipt from what it found. A read is any stand-in.
  const read = (path, query, body, method) => ({path, query, body, method}),
    context = {state: [], claimedAt: 0};
  const edit = {adResult: {resourceName: adResourceName(1)}};
  // Creates that name nothing Google keeps unique (an ad): the edits are the evidence, found at their positions among the edits, answered at their indexes.
  const unnamed = googleEditLookup(compile([adOp(adGroupName(2)), adEdit(1)]), read, context);
  assert.ok(unnamed, 'the edits are the evidence when no create names a campaign, ad group or asset group');
  assert.deepEqual(unnamed.receipt([{index: 0, id: adResourceName(1)}]), {mutateOperationResponses: [{}, edit]});
  assert.deepEqual(unnamed.receipt([]), {mutateOperationResponses: [{}, {}]}, 'nothing found: nothing answered');
  // Creates that do name a campaign and an ad group: they are found by name, and the edit answers beside them, at its index.
  const plan = compile([...tree('L2'), adEdit(1)]);
  assert.equal(googleEditLookup(plan, read, context), undefined, 'a build that names its campaign is found by it');
  const named = googleCreated(plan, read, context),
    campaign = at('campaigns', 7001),
    adGroup = at('adGroups', 7002);
  assert.ok(named, 'the named creates are looked up');
  assert.deepEqual(named.receipt([{id: campaign}, {id: adGroup}]), {
    mutateOperationResponses: [
      {},
      {campaignResult: {resourceName: campaign}},
      {adGroupResult: {resourceName: adGroup}},
      {},
      edit,
    ],
  });
});
