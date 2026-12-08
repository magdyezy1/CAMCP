import test from 'node:test';
import assert from 'node:assert/strict';
import type {JsonObject} from '../src/types.js';
import {
  actor,
  admin,
  bytes,
  campaignStep,
  createPlan,
  fixture,
  livePlan,
  squadBody,
  squadPlan,
  squadStep,
} from './snapchat-plan-fixture.js';
import {approvalSpends, approvalStep, approvalSummary} from '../src/plan-approval.js';
import {savePlanPolicy} from '../src/campaign-inventory.js';
import {saveSpendPolicy} from '../src/spend-policy.js';

/**
 * The owner's item 5 (2026-09-29): a 19-step build needed 19 approvals. A plan can now be approved once: approve
 * shows what the approval covers, approve with confirmed records it for that exact plan, and run prepares and
 * executes every step under it, each still a frozen review with its own state check, idempotency key and read-back.
 */
// r25-approval-modes: the tests that call this are about the spending gate; the default is never.
const spendingGate = (f: ReturnType<typeof fixture>) =>
  saveSpendPolicy(f.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
const approveAndRun = async (f: ReturnType<typeof fixture>, id: string, spend = true) => {
  const summary = (await f.call('amcp_campaign', {action: 'approve', id})).data;
  const approved = await f.call('amcp_campaign', {
    ...summary.next_call.arguments,
    ...(spend ? summary.next_call.add_after_user_approval : {}),
  });
  assert.equal(approved.success, true, JSON.stringify(approved).slice(0, 600));
  return {summary, approved, ran: await f.call('amcp_campaign', {action: 'run', id})};
};

test('an 11-step plan is approved once and run in one call', async () => {
  const f = fixture();
  try {
    const id = (await createPlan(f, squadPlan(11))).data.id;
    const summary = (await f.call('amcp_campaign', {action: 'approve', id})).data;
    // What the approval covers: every step, with the money and status fields it sets.
    assert.equal(summary.approval.steps.length, 11);
    const squad = summary.approval.steps.find((s: JsonObject) => s.id === 'squad_1');
    assert.deepEqual(squad.spend, [
      {field: '/payload/adsquads/0/bid_strategy', value: 'AUTO_BID'},
      {field: '/payload/adsquads/0/daily_budget_micro', value: 179260000},
    ]);
    assert.deepEqual(squad.status, [{field: '/payload/adsquads/0/status', value: 'PAUSED'}]);
    assert.deepEqual(summary.next_call.add_after_user_approval, {spend_change_confirmed: true});
    assert.equal(f.writes.length, 0);
    const {ran} = await approveAndRun(f, id);
    assert.equal(ran.success, true, JSON.stringify(ran).slice(0, 800));
    assert.equal(ran.data.state, 'complete');
    assert.equal(ran.data.run.stopped, 'complete');
    assert.equal(ran.data.run.executed.length, 11);
    assert.equal(f.writes.length, 11);
    assert.ok(bytes(ran) <= 12 * 1024, String(bytes(ran)));
    const events = (
      f.store.db.prepare('SELECT event FROM audit WHERE tenant_id=?').all(actor.tenantId) as {event: string}[]
    ).map(r => JSON.parse(r.event));
    assert.ok(events.some(e => e.event === 'campaign_plan_approved' && e.steps === 11));
    // Running again sends nothing.
    const again = await f.call('amcp_campaign', {action: 'run', id});
    assert.equal(again.data.run.stopped, 'complete');
    assert.equal(f.writes.length, 11);
  } finally {
    f.close();
  }
});

test('run needs a current approval for this exact plan', async () => {
  const f = fixture({pixels: ['pixel-own']});
  try {
    spendingGate(f);
    const id = (await createPlan(f, squadPlan(3))).data.id;
    const unapproved = await f.call('amcp_campaign', {action: 'run', id});
    assert.equal(unapproved.error.code, 'APPROVAL_REQUIRED');
    // r25-field3-approvals (AMCP-07): the refusal sends the person to the read-only summary first.
    assert.equal(unapproved.error.details.next_call.arguments.action, 'approval_summary');
    const summary = (await f.call('amcp_campaign', {action: 'approve', id})).data;
    const stale = await f.call('amcp_campaign', {...summary.next_call.arguments, plan_hash: 'not-the-plan'});
    assert.equal(stale.error.code, 'PLAN_CHANGED');
    assert.equal(f.writes.length, 0);
  } finally {
    f.close();
  }
});

test('an approval without the spending acknowledgement stops at the first budget', async () => {
  const f = fixture();
  try {
    spendingGate(f);
    // The campaign is created ACTIVE: ad squads under a PAUSED campaign ask no flag (r25-live63-fixes, the next test).
    const id = (await createPlan(f, livePlan(3))).data.id;
    const {ran} = await approveAndRun(f, id, false);
    assert.equal(ran.data.run.stopped, 'needs_spend_change_confirmed');
    assert.equal(ran.data.step_id, 'campaign');
    assert.ok(ran.data.review, 'the review the user must see');
    assert.equal(f.writes.length, ran.data.run.executed.length);
    assert.ok(f.writes.length < 3, 'no step after the one that asks is sent');
  } finally {
    f.close();
  }
});

// r25-live63-fixes item 1: gate 63's live check found an ad set created PAUSED under a PAUSED campaign asking the flag for its budget. The same
// plan, approved without the acknowledgement, used to stop at squad_1 (the test above, before it moved to an ACTIVE campaign); it now runs through.
test('an approval without the spending acknowledgement runs a plan whose campaign is created PAUSED to the end', async () => {
  const f = fixture();
  try {
    spendingGate(f);
    const id = (await createPlan(f, squadPlan(3))).data.id;
    const {ran} = await approveAndRun(f, id, false);
    assert.equal(ran.data.run.stopped, 'complete', JSON.stringify(ran.data.run).slice(0, 600));
    assert.deepEqual(ran.data.run.executed, ['campaign', 'squad_1', 'squad_2']);
    assert.equal(f.writes.length, 3);
  } finally {
    f.close();
  }
});

test('amending a step voids the approval', async () => {
  const pixels = ['pixel-own', 'pixel-2'];
  const f = fixture({pixels});
  try {
    spendingGate(f);
    const id = (await createPlan(f, [campaignStep(), squadStep(1), squadStep(2, {}, {pixel_id: 'pixel-2'})])).data.id;
    const summary = (await f.call('amcp_campaign', {action: 'approve', id})).data;
    await f.call('amcp_campaign', {...summary.next_call.arguments, spend_change_confirmed: true});
    // The account stops owning squad_1's pixel before the run; preflight blocks it and the user amends it.
    pixels.splice(0, 1, 'pixel-new');
    assert.equal((await f.call('amcp_campaign', {action: 'preflight', id})).data.blocked, true);
    await f.call('amcp_campaign', {
      action: 'recover_step',
      id,
      step_id: 'squad_1',
      confirmed: true,
      patch: [{path: '/payload/adsquads/0/pixel_id', value: 'pixel-new'}],
    });
    const refused = await f.call('amcp_campaign', {action: 'run', id});
    assert.equal(refused.error.code, 'APPROVAL_REQUIRED', 'the amended plan is not the approved one');
    assert.equal(f.writes.length, 0);
  } finally {
    f.close();
  }
});

/**
 * WRT-05 Stage A: the summary used to stop after 12 money and status fields per step, so a step with 20 ad squads
 * showed 6 budgets and 6 statuses while the approval covered all 20. Every field is now counted; a large step is
 * aggregated (count, distinct values, smallest and largest amount) with the call that lists every field, and the
 * approval must name the summary it approved (summary_hash).
 */
test('a 20-ad-squad step is summarized whole, and approval needs the matching summary_hash', async () => {
  const f = fixture();
  try {
    const squads = Array.from({length: 20}, (_, i) => squadBody(i + 1, {daily_budget_micro: 1000000 * (i + 1)}));
    const step = squadStep(1, {}, {});
    step.arguments.payload = {adsquads: squads};
    const id = (await createPlan(f, [campaignStep(), step])).data.id;
    const preview = (await f.call('amcp_campaign', {action: 'approve', id})).data;
    const squad = preview.approval.steps.find((s: JsonObject) => s.id === 'squad_1');
    assert.equal(squad.fields_total, 60, 'bid strategy, daily budget and status of each of 20 squads');
    assert.equal(squad.truncated, true);
    const budgets = squad.aggregates.find((a: JsonObject) => a.field === '/payload/adsquads/*/daily_budget_micro');
    assert.deepEqual(
      {count: budgets.count, min: budgets.min, max: budgets.max, kind: budgets.kind},
      {count: 20, min: 1000000, max: 20000000, kind: 'spend'},
    );
    const statuses = squad.aggregates.find((a: JsonObject) => a.field === '/payload/adsquads/*/status');
    assert.deepEqual([statuses.count, statuses.values], [20, ['PAUSED']]);
    // r25-field3-approvals (AMCP-07): the full field list of an aggregated step is a read, so it names the read-only action.
    assert.deepEqual(squad.all_fields.arguments, {action: 'approval_summary', id, step_id: 'squad_1'});
    assert.equal(preview.approval.truncated, true);
    assert.equal(preview.next_call.arguments.summary_hash, preview.approval.summary_hash);
    assert.equal(preview.summary_hash, preview.approval.summary_hash);
    assert.ok(bytes(preview) <= 12 * 1024, String(bytes(preview)));
    // The complete list of the aggregated step.
    const all = (await f.call('amcp_campaign', {action: 'approve', id, step_id: 'squad_1'})).data;
    // The read-only action lists the same fields under the same hashes (r25-field3-approvals, AMCP-07).
    assert.deepEqual((await f.call('amcp_campaign', {action: 'approval_summary', id, step_id: 'squad_1'})).data, all);
    assert.equal(all.fields.length, 60);
    assert.equal(all.summary_hash, preview.approval.summary_hash);
    assert.deepEqual(
      all.fields.filter((x: JsonObject) => x.field.endsWith('/daily_budget_micro')).map((x: JsonObject) => x.value),
      squads.map(s => s.daily_budget_micro),
    );
    const {summary_hash: _hash, ...withoutSummary} = preview.next_call.arguments;
    const missing = await f.call('amcp_campaign', {...withoutSummary, spend_change_confirmed: true});
    assert.equal(missing.error.code, 'PLAN_CHANGED');
    assert.equal(missing.error.details.field, 'summary_hash');
    const wrong = await f.call('amcp_campaign', {
      ...preview.next_call.arguments,
      summary_hash: 'not-the-summary',
      spend_change_confirmed: true,
    });
    assert.equal(wrong.error.code, 'PLAN_CHANGED');
    assert.equal(f.writes.length, 0);
    const approved = await f.call('amcp_campaign', {...preview.next_call.arguments, spend_change_confirmed: true});
    assert.equal(approved.success, true, JSON.stringify(approved).slice(0, 600));
    const events = (
      f.store.db.prepare('SELECT event FROM audit WHERE tenant_id=?').all(actor.tenantId) as {event: string}[]
    ).map(r => JSON.parse(r.event));
    const audited = events.find(e => e.event === 'campaign_plan_approved');
    assert.equal(audited.summary_hash, preview.approval.summary_hash);
    assert.equal(audited.truncated_steps, 1);
  } finally {
    f.close();
  }
});

test('a 1,000-operation step is aggregated within the view budget with exact decimal extremes', () => {
  const operations = Array.from({length: 1000}, (_, i) => ({
    update: {
      resourceName: 'customers/1/adGroups/' + (i + 1),
      cpc_bid_micros: String(1000000 + i * 10),
      status: i % 2 ? 'PAUSED' : 'ENABLED',
    },
    updateMask: 'cpc_bid_micros,status',
  }));
  const run = {
    id: 'plan-1000',
    plan_hash: 'hash',
    steps: [
      {
        id: 'bids',
        kind: 'write',
        gateway: 'google_ads_native_action',
        account_id: '1',
        depends_on: [],
        arguments: {action: 'google_ads_v23_ad_group_mutate_ad_groups', payload: {operations}},
      },
    ],
  };
  const summary = approvalSummary(run);
  const step = summary.steps[0];
  assert.equal(step.fields_total, 2000);
  assert.equal(step.truncated, true);
  const bids = step.aggregates.find((a: JsonObject) => a.field === '/payload/operations/*/update/cpc_bid_micros');
  assert.deepEqual([bids.count, bids.distinct_count, bids.min, bids.max], [1000, 1000, '1000000', '1009990']);
  assert.equal(bids.values.length, 5);
  const status = step.aggregates.find((a: JsonObject) => a.field === '/payload/operations/*/update/status');
  assert.deepEqual([status.count, status.values], [1000, ['ENABLED', 'PAUSED']]);
  assert.equal(status.min, undefined, 'statuses have no range');
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) < 6 * 1024);
  assert.equal(approvalStep(run, 'bids')!.fields.length, 2000);
  // The hash changes with what is shown, and is stable for the same plan.
  assert.equal(approvalSummary(run).summary_hash, summary.summary_hash);
  operations[0]!.update.cpc_bid_micros = '999';
  assert.notEqual(approvalSummary(run).summary_hash, summary.summary_hash);
});

test('Meta budget sharing is a setting when false and a spending field when true, listed or aggregated', () => {
  // Regression of the WRT-05/CMP-01 merge: the moved approval summary collected only text and numbers, so the boolean
  // budget-sharing choice vanished from the approval and true no longer offered spend_change_confirmed.
  const campaign = (sharing: boolean, adSets = 0) => ({
    id: 'p',
    plan_hash: 'h',
    steps: [
      {
        id: 'campaign',
        kind: 'write',
        gateway: 'meta_native_action',
        account_id: '1',
        depends_on: [],
        arguments: {
          action: 'meta_campaign_create',
          payload: {name: 'C', status: 'PAUSED', is_adset_budget_sharing_enabled: sharing},
          extra: Array.from({length: adSets}, (_, i) => ({status: 'PAUSED', daily_budget: String(1000 + i)})),
        },
      },
    ],
  });
  const off = approvalSummary(campaign(false));
  assert.deepEqual(off.steps[0].settings, [{field: '/payload/is_adset_budget_sharing_enabled', value: false}]);
  assert.equal(off.steps[0].spend, undefined);
  assert.equal(approvalSpends(off), false);
  const on = approvalSummary(campaign(true));
  assert.deepEqual(on.steps[0].spend, [{field: '/payload/is_adset_budget_sharing_enabled', value: true}]);
  assert.equal(on.steps[0].settings, undefined);
  assert.equal(approvalSpends(on), true);
  assert.notEqual(on.summary_hash, off.summary_hash, 'the summary hash covers the choice');
  // A large step aggregates the boolean without a money range.
  const large = approvalSummary(campaign(true, 30)).steps[0];
  assert.equal(large.truncated, true);
  const sharing = large.aggregates.find((a: JsonObject) => a.field === '/payload/is_adset_budget_sharing_enabled');
  assert.deepEqual([sharing.kind, sharing.values, sharing.min], ['spend', [true], undefined]);
});

test('a step of a few fields is still listed field by field', () => {
  const run = {
    id: 'p',
    plan_hash: 'h',
    steps: [
      {
        id: 'one',
        kind: 'write',
        gateway: 'google_ads_native_action',
        account_id: '1',
        depends_on: [],
        arguments: {
          action: 'google_ads_v23_campaign_budget_mutate_campaign_budgets',
          payload: {operations: [{remove: 'customers/1/campaignBudgets/2'}]},
        },
      },
    ],
  };
  const summary = approvalSummary(run);
  assert.equal(summary.steps[0].truncated, undefined);
  assert.equal(summary.truncated, undefined);
  assert.deepEqual(summary.effects, [{step_id: 'one', destructive: true, irreversible: true}]);
});

test('a mismatch stops the run for the user, with the acceptance as the next call', async () => {
  const f = fixture({readSquad: s => (s.id === 'squad1' ? {...s, name: String(s.name).trim()} : s)});
  try {
    const id = (
      await createPlan(f, [
        campaignStep(),
        squadStep(1, {}, {name: 'AMCP squad 1 '}),
        squadStep(2, {depends_on: ['campaign', 'squad_1']}),
      ])
    ).data.id;
    const {ran} = await approveAndRun(f, id);
    assert.notEqual(ran.data.state, 'complete');
    // Two rounds of reads settle the disagreement; run once more to reach the decision.
    const next = await f.call('amcp_campaign', {action: 'run', id});
    assert.equal(next.data.run.stopped, 'needs_attention', JSON.stringify(next.data.run));
    assert.equal(next.data.next_call.add_after_user_approval.accept_observed, true);
    assert.equal(f.writes.length, 2, 'the dependant waits');
  } finally {
    f.close();
  }
});

test('under the distinct-approver policy a plan step review is not executed directly through amcp_write (regression)', async () => {
  // Before: the plan owner could prepare_next (edit rights) and then call amcp_write execute on the step's review,
  // sending a spend-bearing step without the second person's approval that execute_next and run require (CMP-05).
  const f = fixture();
  try {
    // A plan whose ad squad sets a daily budget: it changes spending, so the policy governs it.
    const id = (await createPlan(f, squadPlan(2))).data.id;
    savePlanPolicy(f.store, admin, {require_distinct_approver: true, confirmed: true});
    const prepared = await f.call('amcp_campaign', {action: 'prepare_next', id});
    assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 600));
    const reviewId = prepared.data.review.review_id;
    const direct = await f.call('amcp_write', {
      action: 'execute',
      review_id: reviewId,
      confirmed: true,
      spend_change_confirmed: true,
    });
    assert.equal(direct.success, false);
    assert.equal(direct.error.code, 'DISTINCT_APPROVER_REQUIRED');
    assert.equal(direct.error.details.plan_id, id);
    assert.equal(f.writes.length, 0, 'nothing was sent');
    // The plan's own path still refuses without another person's approval.
    const next = await f.call('amcp_campaign', {
      action: 'execute_next',
      id,
      review_id: reviewId,
      idempotency_key: reviewId,
      confirmed: true,
      spend_change_confirmed: true,
    });
    assert.equal(next.error?.code, 'DISTINCT_APPROVER_REQUIRED', JSON.stringify(next).slice(0, 800));
    assert.equal(f.writes.length, 0);
  } finally {
    f.close();
  }
});
