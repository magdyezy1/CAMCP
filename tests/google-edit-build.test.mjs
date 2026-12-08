// R2.5 M5 (r25-m5-google, L2-10): the atomic edit build. One all-or-nothing googleAds:mutate carries the updates and removals of one account; each
// operation is checked as its own service's one-service review would check it, and the state of each resource type is read once. A go-live of 36
// updates in 3 resource types is one review and 3 + 3T = 12 provider requests (T = 3), from about 38 one-service requests. A synthetic Google
// answers (tests/fixtures/google-edit-build.mjs); nothing reaches Google.
import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Registry} from '../dist/src/catalog.js';
import {Compiler} from '../dist/src/compiler.js';
import {googleAtomicOutcome} from '../dist/src/google-atomic-builds.js';
import {
  adGroupName,
  adName,
  at,
  budgetName,
  campaignName,
  editCustomer,
  existing,
  remove,
  update,
} from './fixtures/google-edit-build.mjs';

const requestCount = x => x.requests.search.length + x.requests.mutate.length + x.requests.validate.length;
/** 12 campaigns renamed, their 12 budgets lowered and 12 ad group bids lowered: 36 updates in 3 resource types, none of which can spend more. */
const goLive = () => [
  ...Array.from({length: 12}, (_, i) => update('campaign_operation', campaignName(i + 1), {name: 'Launch ' + (i + 1)})),
  ...Array.from({length: 12}, (_, i) =>
    update('campaign_budget_operation', budgetName(i + 1), {amount_micros: '9000000'}),
  ),
  ...Array.from({length: 12}, (_, i) => update('ad_group_operation', adGroupName(i + 1), {cpc_bid_micros: '900000'})),
];

test('36 updates in 3 resource types are one review: 12 provider requests (13 in production, where the default validate-only runs at prepare), every field read back, one receipt per operation', async t => {
  const x = editCustomer({rows: existing()});
  t.after(() => x.store.close());
  const review = await x.prepare(goLive());
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
  // Nothing spends more and nothing is removed: no flag is asked for, whatever the mode (spending).
  assert.equal(
    review.data.execute_requirements.spend_change_confirmed,
    false,
    JSON.stringify(review.data.execute_requirements),
  );
  assert.equal(x.requests.mutate.length, 0, 'prepare writes nothing');
  assert.equal(
    review.data.impact?.build?.operations ?? JSON.stringify(review.data).match(/"operations":(\d+)/)?.[1] * 1,
    36,
  );
  const done = await x.execute(review);
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 1200));
  assert.equal(x.requests.mutate.length, 1, 'one request carries all 36');
  assert.equal(x.requests.mutate[0].mutate_operations.length, 36);
  const verified = await x.verify(review);
  assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1500));
  assert.equal(verified.data.checks.length, 36, 'one check per operation');
  assert.ok(verified.data.checks.every(c => c.status === 'verified' && c.changed_fields.length === 0));
  // 3 + 3T with T = 3: prepare 1 + 3 reads, execute 1 + 3 reads and 1 write, read-back 3 reads.
  assert.equal(requestCount(x), 12, 'requests: ' + x.requests.search.join(' | '));
  assert.equal(x.table.campaign_budget[budgetName(5)].amount_micros, '9000000', 'Google applied them');
  // A replay sends nothing.
  const replay = await x.execute(review);
  assert.equal(replay.data.replayed, true);
  assert.equal(x.requests.mutate.length, 1);
});

test('a removal is read back as REMOVED, per ID, in the same request as the updates of its type, and asks the destructive tier of the owner', async t => {
  const x = editCustomer({rows: existing()});
  t.after(() => x.store.close());
  // The owner turned the destructive tier on: a review that deletes needs destructive_confirmed (P5), whichever way the build names it.
  x.policySave({
    enforcement: 'block',
    allow_activation: true,
    allow_deletion: true,
    require_destructive_confirmation: true,
  });
  const review = await x.prepare([
    update('ad_group_operation', adGroupName(1), {name: 'Renamed'}),
    remove('ad_group_operation', adGroupName(2)),
  ]);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
  assert.equal(review.data.execute_requirements.destructive_confirmed, true, 'a removal is destructive');
  const refused = await x.execute(review);
  assertRefused(refused, 'DESTRUCTIVE_CONFIRMATION_REQUIRED', {writes: x.requests.mutate.length});
  assert.equal(x.requests.mutate.length, 0);
  const done = await x.execute(review, {destructive_confirmed: true});
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 1200));
  const before = x.requests.search.length,
    verified = await x.verify(review);
  assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1500));
  assert.equal(x.requests.search.length - before, 1, 'both ad group checks share one request');
  assert.equal(x.table.ad_group[adGroupName(2)].status, 'REMOVED');
});
// r25-google-ad-edits-mixed (the owner's friction of 2026-12-08) changed this test, which was 'a build that mixes creates with edits is refused, naming
// both routes, before any request' (drafter's call 4 of the M5 split): a request that creates and edits is one review and one request now
// (tests/google-mixed-build.test.mjs holds the rest of it).
test('a build that mixes creates with edits is one review and one request: both halves are applied together, and nothing is refused for mixing', async t => {
  const x = editCustomer({rows: existing()});
  t.after(() => x.store.close());
  const r = await x.prepare([
    update('campaign_operation', campaignName(1), {name: 'Renamed'}),
    {campaign_budget_operation: {create: {name: 'New', amount_micros: '1000000', delivery_method: 'STANDARD'}}},
  ]);
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 900));
  assert.equal(x.requests.mutate.length, 0, 'prepare writes nothing');
  const done = await x.execute(r);
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 900));
  assert.equal(x.requests.mutate.length, 1);
  assert.equal(x.requests.mutate[0].mutate_operations.length, 2);
  assert.equal(x.table.campaign[campaignName(1)].name, 'Renamed');
  assert.ok(Object.values(x.table.campaign_budget).some(b => b.name === 'New'));
});

test('the refusals of an edit build: each is named by its operation, and nothing is sent', async t => {
  const x = editCustomer({rows: existing()});
  t.after(() => x.store.close());
  const good = update('campaign_operation', campaignName(1), {name: 'Renamed'});
  const cases = [
    ['a temporary name', [update('campaign_operation', at('campaigns', '-2'), {name: 'A'})], /temporary name/, 0],
    [
      'no update_mask',
      [{campaign_operation: {update: {resource_name: campaignName(1), name: 'A'}}}],
      /update_mask|mask is required/,
      0,
    ],
    [
      'a mask that names a field the update does not set',
      [good, {campaign_operation: {update: {resource_name: campaignName(2), name: 'A'}, update_mask: 'name,status'}}],
      /update_mask must equal the fields/,
      1,
    ],
    [
      'a field set that the mask does not name',
      [
        {
          campaign_operation: {
            update: {resource_name: campaignName(2), name: 'A', status: 'PAUSED'},
            update_mask: 'name',
          },
        },
      ],
      /update_mask must equal the fields/,
      0,
    ],
    [
      'a resource of another customer',
      [update('campaign_operation', 'customers/999/campaigns/2001', {name: 'A'})],
      /another customer/,
      0,
    ],
    [
      'a field that names another customer',
      [update('ad_group_operation', adGroupName(1), {campaign: 'customers/999/campaigns/2001'})],
      /another customer/,
      0,
    ],
    [
      'the same resource twice',
      [good, update('campaign_operation', campaignName(1), {status: 'PAUSED'})],
      /edited once per build/,
      1,
    ],
    [
      'a campaign moved to another budget',
      [update('campaign_operation', campaignName(1), {campaign_budget: budgetName(2)})],
      /another budget/,
      0,
    ],
    [
      'a listing group',
      [{asset_group_listing_group_filter_operation: {remove: at('assetGroupListingGroupFilters', '9~3')}}],
      /google_ads_v23_asset_group_listing_group_filter_mutate_asset_group_listing_group_filters/,
      0,
    ],
    [
      'a type with no edit build',
      [{ad_group_criterion_operation: {remove: at('adGroupCriteria', '3001~5')}}],
      /google_ads_v23_ad_group_criterion_mutate_ad_group_criteria/,
      0,
    ],
  ];
  for (const [what, operations, message, operation] of cases) {
    const r = await x.prepare(operations);
    assertRefused(r, 'INVALID_GOOGLE_BUILD', {writes: x.requests.mutate.length, message});
    assert.equal(r.error.details.operation, operation, what);
    assert.match(r.error.details.field, /^mutate_operations/, what);
  }
  const many = await x.prepare(
    Array.from({length: 1001}, (_, i) => update('campaign_operation', at('campaigns', 5000 + i), {name: 'N' + i})),
  );
  assertRefused(many, 'INVALID_GOOGLE_BUILD', {writes: x.requests.mutate.length, message: /1–1000 operations/});
  assert.equal(requestCount(x), 0, 'not one request for any of them');
});

test('a target the read finds REMOVED, or does not find, is refused at prepare, after the reads and before any write', async t => {
  const rows = existing();
  rows.campaign[campaignName(3)].status = 'REMOVED';
  const x = editCustomer({rows});
  t.after(() => x.store.close());
  const removed = await x.prepare([update('campaign_operation', campaignName(3), {name: 'A'})]);
  assertRefused(removed, 'INVALID_GOOGLE_BUILD', {writes: x.requests.mutate.length, message: /REMOVED/});
  assert.equal(removed.error.details.operation, 0);
  const gone = await x.prepare([update('campaign_operation', at('campaigns', 777), {name: 'A'})]);
  assertRefused(gone, 'STATE_NOT_FOUND', {writes: x.requests.mutate.length});
  assert.equal(x.requests.mutate.length, 0);
});

test('each operation is checked as its one-service review checks it: a field that review refuses is refused in the build, naming the operation', async t => {
  const x = editCustomer({rows: existing()});
  t.after(() => x.store.close());
  const bad = {not_a_google_field: 'x'};
  const one = await x.call('amcp_write', {
    action: 'prepare',
    gateway: 'google_ads_native_action',
    arguments: {
      action: 'google_ads_v23_ad_group_mutate_ad_groups',
      account_id: '123',
      payload: {operations: [{update: {resource_name: adGroupName(1), ...bad}, update_mask: 'not_a_google_field'}]},
    },
  });
  assertRefused(one, 'INVALID_VENDOR_BODY');
  const built = await x.prepare([
    update('ad_group_operation', adGroupName(2), {name: 'Fine'}),
    update('ad_group_operation', adGroupName(1), bad),
  ]);
  assertRefused(built, one.error.code, {writes: x.requests.mutate.length});
  // The refusal names the operation of the build that carries the field (the second), not the first.
  assert.match(JSON.stringify(built.error.details), /mutateOperations\/1\//);
  assert.equal(requestCount(x), 0, 'nothing was read or sent');
});
test('Google refusing the build applies nothing: the step is recorded as not applied and the rows are as they were', async t => {
  const x = editCustomer({rows: existing(), reject: true});
  t.after(() => x.store.close());
  const review = await x.prepare(goLive().slice(0, 4));
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 800));
  const done = await x.execute(review);
  assertRefused(done, 'UPSTREAM_ERROR');
  assert.equal(x.requests.mutate.length, 1);
  assert.equal(x.table.campaign[campaignName(1)].name, 'Campaign 1', 'nothing applied');
  // Recorded as rejected: Google's refusal of a build proves nothing of it was applied (googleRejectionIsNonApplied), so the key is retired.
  assert.equal(done.error.details.submission, 'rejected', JSON.stringify(done.error.details));
  assert.equal(done.error.details.key_retired, true);
});

// R2.5 M5, the lead review S3-5 (editOutcome) and S2-3 (an uncertain edit build is settled by reading it back).
before(() => {
  process.env.AMCP_WRITE_RECONCILE_DELAY_MS = '0';
  process.env.AMCP_WRITE_RECONCILE_ROUND_MS = '0';
});
after(() => {
  delete process.env.AMCP_WRITE_RECONCILE_DELAY_MS;
  delete process.env.AMCP_WRITE_RECONCILE_ROUND_MS;
});

test('an answer one result short is no confirmed outcome: the build is not reported as applied', async t => {
  const x = editCustomer({rows: existing(), short: true});
  t.after(() => x.store.close());
  const review = await x.prepare(goLive().slice(0, 3));
  const done = await x.execute(review);
  assert.notEqual(done.data?.outcome, 'succeeded', JSON.stringify(done).slice(0, 700));
  assert.equal(x.requests.mutate.length, 1);
});

for (const [lose, classification, name] of [
  [true, 'appears_applied', 'Renamed'],
  ['dropped', 'appears_not_applied', 'Campaign 1'],
]) {
  test(
    'a lost answer (' +
      (lose === true ? 'applied' : 'never received') +
      '): execute is uncertain, nothing is resent, and reconcile settles it as ' +
      classification,
    async t => {
      const x = editCustomer({rows: existing(), lose});
      t.after(() => x.store.close());
      const review = await x.prepare([
        update('campaign_operation', campaignName(1), {name: 'Renamed'}),
        update('campaign_budget_operation', budgetName(1), {amount_micros: '9000000'}),
      ]);
      assertRefused(await x.execute(review), 'WRITE_OUTCOME_UNCERTAIN');
      assertRefused(await x.execute(review), 'WRITE_OUTCOME_UNCERTAIN');
      assert.equal(x.requests.mutate.length, 1, 'never sent again under its key');
      const settled = await x.call('amcp_write', {action: 'reconcile', review_id: review.data.review_id});
      assert.equal(settled.success, true, JSON.stringify(settled).slice(0, 700));
      assert.equal(settled.data.classification, classification, JSON.stringify(settled.data));
      assert.equal(x.table.campaign[campaignName(1)].name, name);
      assert.equal(x.requests.mutate.length, 1, 'reconcile sends nothing');
      assert.equal(settled.data.mutation_requests, 0);
    },
  );
}

test('a lost answer and a state that is neither as sent nor as before settles nothing', async t => {
  const x = editCustomer({rows: existing(), lose: true});
  t.after(() => x.store.close());
  const review = await x.prepare([
    update('campaign_operation', campaignName(1), {name: 'Renamed'}),
    update('campaign_operation', campaignName(2), {name: 'Renamed too'}),
  ]);
  assertRefused(await x.execute(review), 'WRITE_OUTCOME_UNCERTAIN');
  // Someone else changed the second campaign afterwards: half as sent, half not.
  x.table.campaign[campaignName(2)].name = 'Changed by another person';
  const settled = await x.call('amcp_write', {action: 'reconcile', review_id: review.data.review_id});
  assert.equal(settled.data.classification, 'indeterminate', JSON.stringify(settled.data));
});

test('the state decides what the review refuses, as the one-service review reads it: an edit and a removal of a target the read finds REMOVED are refused, naming the operation', async t => {
  const rows = existing();
  rows.ad_group[adGroupName(2)].status = 'REMOVED';
  rows.ad_group_ad[adName(3)].status = 'REMOVED';
  const x = editCustomer({rows});
  t.after(() => x.store.close());
  for (const [operations, operation] of [
    [
      [
        update('ad_group_operation', adGroupName(1), {name: 'Fine'}),
        update('ad_group_operation', adGroupName(2), {cpc_bid_micros: '900000'}),
      ],
      1,
    ],
    [[remove('ad_group_operation', adGroupName(2))], 0],
    [[remove('ad_group_ad_operation', adName(3))], 0],
  ]) {
    const r = await x.prepare(operations);
    assertRefused(r, 'INVALID_GOOGLE_BUILD', {writes: x.requests.mutate.length, message: /REMOVED/});
    assert.equal(r.error.details.operation, operation);
  }
});

test('the outcome of an edit build confirms each operation by name: a short answer, another resource, a missing result and a wrong kind of result are no confirmation', () => {
  const plan = new Compiler(new Registry()).compile(
    'google_ads_native_action',
    {
      action: 'google_ads_v23_google_ads_mutate',
      account_id: '123',
      dry_run: true,
      payload: {
        mutate_operations: [
          update('campaign_operation', campaignName(1), {name: 'A'}),
          update('campaign_budget_operation', budgetName(1), {amount_micros: '9000000'}),
        ],
      },
    },
    {mode: 'strict', flags: {}},
  );
  const answer = results => ({status: 200, data: {mutateOperationResponses: results}});
  const good = [
    {campaignResult: {resourceName: campaignName(1)}},
    {campaignBudgetResult: {resourceName: budgetName(1)}},
  ];
  assert.equal(googleAtomicOutcome(plan, answer(good)), true);
  assert.equal(googleAtomicOutcome(plan, answer(good.slice(1))), false, 'one result short');
  assert.equal(googleAtomicOutcome(plan, answer([...good, ...good])), false, 'one result too many');
  assert.equal(
    googleAtomicOutcome(plan, answer([good[0], {campaignBudgetResult: {resourceName: budgetName(2)}}])),
    false,
    'another resource',
  );
  assert.equal(googleAtomicOutcome(plan, answer([good[0], {}])), false, 'a missing result');
  assert.equal(
    googleAtomicOutcome(plan, answer([good[0], {adGroupResult: {resourceName: budgetName(1)}}])),
    false,
    'a result of another kind',
  );
});
