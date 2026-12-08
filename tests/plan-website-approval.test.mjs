import test from 'node:test';
import assert from 'node:assert/strict';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {assertExecutionApproval, currentPlanSummaryHash} from '../dist/src/write-approval.js';
import {
  actor as operator,
  admin,
  createPlan,
  fixture as snapchatPlan,
  livePlan,
  squadPlan,
} from '../dist/tests/snapchat-plan-fixture.js';

/**
 * r25-m5-planapproval: one website approval for a whole plan (owner Q3). A website session (the actor carries `signedInAt`) approving a plan whose
 * accounts ask for approval of spending by a member (`ask_mode: spending` with `website_approval` or `distinct_approver`) also records
 * `website_approval`, which `modeApproval` reads for each step the plan holds. Synthetic Snapchat plan: a campaign (no spend) and ad squads (spend).
 */
const tenant = operator.tenantId;
const site = who => ({...who, signedInAt: Date.now(), recentSignIn: true});
const member = {tenantId: tenant, userId: 'member', role: 'operator'};
const door = {tenantId: tenant, userId: 'workspace-admin', role: 'admin'};
// The workspace owner on the website: an administrator with no person account above it (the fixture's admin shares the AI client's user id).
const owner = {tenantId: tenant, userId: 'owner-admin', role: 'admin'};
const addMember = f =>
  f.store.db
    .prepare('INSERT INTO workspace_memberships(tenant_id,user_id,role,created_at) VALUES(?,?,?,?)')
    .run(tenant, 'member', 'operator', Date.now());
const call = (f, who, input) => f.service.call('amcp_campaign', input, who);
const policy = (f, p) => saveSpendPolicy(f.store, admin, {scope: 'workspace', confirmed: true, policy: p});
const stored = (f, id) => f.store.document(tenant, 'campaign_run', id);
/** The approval as a client shows and records it: the summary, then its next call, with the spend flag the person gives. */
async function approveAs(f, who, id, {flag = true} = {}) {
  const preview = await call(f, who, {action: 'approve', id});
  assert.equal(preview.success, true, JSON.stringify(preview).slice(0, 600));
  const next = preview.data.next_call;
  return call(f, who, {...next.arguments, ...(flag ? next.add_after_user_approval : {})});
}
/**
 * A `live` plan goes live: the campaign is created ACTIVE, so it and every ad squad under it ask for the spend flag when their review is made. A squad
 * created under a PAUSED campaign asks none whatever its own status (the owner's rule, r25-live63-fixes item 1), so a plan of paused steps no longer
 * puts a spend step in front of the run-time approval checks below; those use the live plan, and the plan-level checks keep the paused one.
 */
const plan = async (f, count = 4, who = operator, {live = false} = {}) => {
  const made = await f.service.call(
    'amcp_campaign',
    {action: 'create', name: 'Go live', brief: 'Synthetic', steps: live ? livePlan(count) : squadPlan(count)},
    who,
  );
  assert.equal(made.success, true, JSON.stringify(made).slice(0, 600));
  return made.data.id;
};
const mode = (approval_mode, extra = {}) => ({ask_mode: 'spending', approval_mode, ...extra});

test('one website approval of the plan covers every spend step: run completes with no needs_website_approval stop', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('website_approval'));
    const id = await plan(f);
    // The client's own approval is kept; nothing is covered by it alone.
    assert.equal((await approveAs(f, operator, id)).success, true);
    const first = await call(f, operator, {action: 'run', id});
    assert.equal(first.data.run.stopped, 'needs_website_approval', JSON.stringify(first.data.run));
    assert.equal(
      first.data.run.website_path,
      '/campaigns?id=' + id,
      'the stop names the plan page, once, before the first spend step',
    );
    assert.equal(f.writes.length, 1, 'the campaign (no spend) ran; the first ad squad was not sent');
    // A person on the website approves the plan once.
    const done = await approveAs(f, site(owner), id);
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 600));
    const record = stored(f, id).website_approval;
    assert.equal(record.plan_hash, stored(f, id).plan_hash);
    assert.equal(typeof record.summary_hash, 'string');
    assert.deepEqual(record.spend_steps, ['squad_1', 'squad_2', 'squad_3']);
    assert.equal(stored(f, id).approval.by, 'operator', 'the AI client’s approval stays: its runner is still approved');
    const ran = await call(f, operator, {action: 'run', id});
    assert.equal(ran.data.run.stopped, 'complete', JSON.stringify(ran.data.run));
    assert.equal(f.writes.length, 4);
    assert.ok(f.store.audit(tenant, 1000).some(r => JSON.parse(r.event).event === 'campaign_plan_website_approved'));
  } finally {
    f.close();
  }
});

test('an MCP approval records no website_approval, and the plan keeps stopping at each spend step’s own approval', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('website_approval'));
    const id = await plan(f, 3);
    assert.equal((await approveAs(f, owner, id)).success, true);
    assert.equal(stored(f, id).website_approval, undefined);
    const ran = await call(f, owner, {action: 'run', id});
    assert.equal(ran.data.run.stopped, 'needs_website_approval');
    assert.equal(ran.data.run.website_path, '/campaigns?id=' + id, 'the plan page asks once');
    assert.equal(f.writes.length, 1);
  } finally {
    f.close();
  }
});

test('never and a plan under no website approval: nothing is asked and nothing is recorded', async () => {
  const f = snapchatPlan();
  try {
    const id = await plan(f, 3);
    const ran = await call(f, site(owner), {action: 'run', id});
    assert.equal(ran.data.run.stopped, 'complete', JSON.stringify(ran.data.run));
    assert.equal(stored(f, id).website_approval, undefined);
    policy(f, {ask_mode: 'spending'});
    const other = await plan(f, 3);
    assert.equal((await approveAs(f, site(owner), other)).success, true);
    assert.equal(stored(f, other).website_approval, undefined, 'assistant_ack needs no website approval');
  } finally {
    f.close();
  }
});

test('distinct_approver: the preparer’s own website approval covers nothing; another member’s and the owner’s do', async () => {
  for (const [label, approver, covers] of [
    ['the preparer', site(operator), false],
    ['another member', site(member), true],
    ['the owner', site(owner), true],
  ]) {
    const f = snapchatPlan();
    try {
      policy(f, mode('distinct_approver'));
      addMember(f);
      const id = await plan(f, 3, operator, {live: true});
      assert.equal((await approveAs(f, operator, id)).success, true);
      // The approver is another member, named the plan's approver; the preparer approves its own plan as its owner.
      if (approver.userId === 'member')
        await call(f, operator, {action: 'assign', id, user_id: 'member', role: 'approver'});
      const done = await approveAs(f, approver, id);
      assert.equal(done.success, true, label + ': ' + JSON.stringify(done).slice(0, 300));
      const ran = await call(f, operator, {action: 'run', id});
      assert.equal(
        ran.data.run.stopped === 'complete',
        covers,
        label + ': ' + JSON.stringify(ran.data.run).slice(0, 300),
      );
      if (!covers) assert.equal(ran.data.run.stopped, 'needs_website_approval');
    } finally {
      f.close();
    }
  }
});

test('a door sign-in preparer: only the owner’s website approval of the plan covers', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('distinct_approver'));
    addMember(f);
    const id = (
      await f.service.call(
        'amcp_campaign',
        {action: 'create', name: 'Go live', brief: 'Synthetic', steps: livePlan(3)},
        door,
      )
    ).data.id;
    assert.equal((await approveAs(f, door, id)).success, true);
    // A member's website approval of the plan is recorded where it can be, and covers nothing for a preparer AMCP cannot tell apart.
    await call(f, door, {action: 'assign', id, user_id: 'member', role: 'approver'});
    assert.equal((await approveAs(f, site(member), id)).success, true);
    const stopped = await call(f, door, {action: 'run', id});
    assert.equal(stopped.data.run.stopped, 'needs_website_approval', JSON.stringify(stopped.data.run).slice(0, 400));
    assert.equal((await approveAs(f, site(door), id)).success, true);
    assert.equal(stored(f, id).website_approval.approver_is_owner, true);
    const ran = await call(f, door, {action: 'run', id});
    assert.equal(ran.data.run.stopped, 'complete', JSON.stringify(ran.data.run).slice(0, 400));
  } finally {
    f.close();
  }
});

test('beyond a cap the plan’s website approval covers nothing: the owner decides per review (P5)', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('website_approval', {max_budget_native: 100000000}));
    const id = await plan(f, 3);
    assert.equal((await approveAs(f, operator, id)).success, true);
    assert.equal((await approveAs(f, site(owner), id)).success, true);
    const ran = await call(f, operator, {action: 'run', id});
    assert.equal(ran.data.run.stopped, 'needs_cap_override_confirmed', JSON.stringify(ran.data.run).slice(0, 500));
    assert.equal(f.writes.length, 1, 'only the campaign was sent');
  } finally {
    f.close();
  }
});

test('every_change: a website approval of the plan is neither recorded nor a cover', async () => {
  const f = snapchatPlan();
  try {
    policy(f, {ask_mode: 'every_change', approval_mode: 'website_approval'});
    const id = await plan(f, 3);
    assert.equal((await approveAs(f, site(owner), id)).success, true);
    assert.equal(stored(f, id).website_approval, undefined);
    const ran = await call(f, owner, {action: 'run', id});
    assert.notEqual(ran.data?.run?.stopped, 'complete');
    assert.equal(f.writes.length, 0, 'every step needs its own confirmation');
  } finally {
    f.close();
  }
});

test('an amendment voids it, and so does a day: the plan goes back to needs_website_approval', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('website_approval'));
    const id = await plan(f, 3);
    assert.equal((await approveAs(f, operator, id)).success, true);
    assert.equal((await approveAs(f, site(owner), id)).success, true);
    // A day and a millisecond old.
    const run = stored(f, id);
    f.store.putDocument(tenant, 'campaign_run', id, {
      ...run,
      website_approval: {...run.website_approval, approved_at: Date.now() - 86400000 - 1},
    });
    const old = await call(f, operator, {action: 'run', id});
    assert.equal(old.data.run.stopped, 'needs_website_approval', JSON.stringify(old.data.run).slice(0, 400));
    assert.equal(f.writes.length, 1);
    // A changed plan: its plan_hash is not the one approved.
    const fresh = stored(f, id);
    f.store.putDocument(tenant, 'campaign_run', id, {
      ...fresh,
      website_approval: {...fresh.website_approval, approved_at: Date.now(), plan_hash: 'another-plan'},
    });
    const changed = await call(f, operator, {action: 'run', id});
    assert.equal(changed.data.run.stopped, 'needs_website_approval');
    assert.equal(f.writes.length, 1, 'nothing more was sent under a stale approval');
  } finally {
    f.close();
  }
});

test('an approval given without the spend flag covers no spend step', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('website_approval'));
    const id = await plan(f, 3, operator, {live: true});
    assert.equal((await approveAs(f, operator, id)).success, true);
    assert.equal((await approveAs(f, site(owner), id, {flag: false})).success, true);
    assert.deepEqual(stored(f, id).website_approval.spend_steps, []);
    const ran = await call(f, operator, {action: 'run', id});
    assert.equal(ran.data.run.stopped, 'needs_website_approval', JSON.stringify(ran.data.run).slice(0, 400));
    assert.match(ran.data.run.website_path, /^\/operations\?approve=/, 'the step asks for its own approval');
  } finally {
    f.close();
  }
});

test('a spend step the approval did not list is not covered', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('website_approval'));
    const id = await plan(f, 4, operator, {live: true});
    assert.equal((await approveAs(f, operator, id)).success, true);
    assert.equal((await approveAs(f, site(owner), id)).success, true);
    const run = stored(f, id);
    f.store.putDocument(tenant, 'campaign_run', id, {
      ...run,
      website_approval: {...run.website_approval, spend_steps: ['campaign', 'squad_1', 'squad_2']},
    });
    const ran = await call(f, operator, {action: 'run', id});
    assert.equal(ran.data.run.stopped, 'needs_website_approval', JSON.stringify(ran.data.run).slice(0, 400));
    assert.equal(f.writes.length, 3, 'campaign, squad_1 and squad_2 ran; squad_3 waited for its own approval');
  } finally {
    f.close();
  }
});

test('the summary says what a website approval covers, and a plan that needs none keeps its summary_hash', async () => {
  const f = snapchatPlan();
  try {
    const none = await plan(f, 3);
    const before = (await call(f, operator, {action: 'approval_summary', id: none})).data;
    assert.equal(before.approval.website_approval, undefined);
    policy(f, mode('website_approval'));
    const needing = await plan(f, 3);
    const after = (await call(f, operator, {action: 'approval_summary', id: needing})).data;
    assert.deepEqual(after.approval.website_approval, {
      required: true,
      mode: 'website_approval',
      covers: {spend_steps: 2, destructive_steps: 0},
      not_covered: ['cap_override'],
    });
    assert.equal(after.approval.summary_hash, before.approval.summary_hash, 'the policy is no part of the hash');
  } finally {
    f.close();
  }
});

/**
 * The execute-time check itself, over a stored plan step and review: what a plan's website approval stands in for, by class. These run the real
 * `assertExecutionApproval`, so each class's own refusal is pinned where the flow tests above stop earlier (a cap is refused before it).
 */
// A plan step as the summary reads it (the unit tests store plans by hand): a write step that holds the named review.
const step = (review, extra = {}) => ({
  id: 's1',
  kind: 'write',
  gateway: 'snapchat_native_action',
  connection_id: 'c',
  account_id: 'acct1',
  description: '',
  depends_on: [],
  review_id: review,
  arguments: {action: 'snapchat_adsquad_update', payload: {}},
  ...extra,
});
// The plan's own summary hash, as the runner works it out now: what an approval of this plan binds.
const summaryOf = (f, doc) => {
  const hash = currentPlanSummaryHash(f.store, doc);
  assert.ok(hash && hash !== 'unknown', 'the stored plan can be summarised');
  return hash;
};
// The runner of the store registers its summary hash when the first plan call is made.
const warm = f => call(f, operator, {action: 'list'});
function replaceSteps(f, steps) {
  const doc = f.store.document(tenant, 'campaign_run', 'plan1');
  f.store.putDocument(tenant, 'campaign_run', 'plan1', {
    ...doc,
    steps,
    website_approval: {...doc.website_approval, summary_hash: summaryOf(f, {...doc, steps})},
  });
}
function covered(
  f,
  {
    acknowledgements,
    action = 'snapchat_adsquad_update',
    method = 'POST',
    destructive = false,
    website = {},
    approvalMode = 'website_approval',
    askMode = 'spending',
  },
) {
  policy(f, {ask_mode: askMode, approval_mode: approvalMode});
  const hash = 'plan-hash-1',
    review = {
      id: 'rv1',
      plan: {
        gateway: 'snapchat_native_action',
        accountId: 'acct1',
        action,
        method,
        path: '/v1/adsquads/x',
        query: {},
        headers: {},
        body: {},
        warnings: [],
        destructive,
      },
      state: [],
      required_acknowledgements: acknowledgements,
      principal: 'operator',
      user_id: 'operator',
      fingerprint: 'fp',
      expires_at: Date.now() + 300000,
    };
  f.store.putDocument(tenant, 'write_review', 'rv1', review);
  const base = {id: 'plan1', plan_hash: hash, steps: [step('rv1')]};
  f.store.putDocument(tenant, 'campaign_run', 'plan1', {
    ...base,
    website_approval: {
      plan_hash: hash,
      summary_hash: website.summary_hash ?? summaryOf(f, base),
      approver: 'member',
      approver_principal: 'member',
      approver_is_owner: false,
      approved_at: Date.now(),
      spend_steps: ['s1'],
      destructive_steps: ['s1'],
      ...website,
    },
  });
  return () => assertExecutionApproval(f.store, operator, review, 'rv1', {destructive_confirmed: true});
}
const refuses = run => assert.throws(run, e => e.code === 'HUMAN_APPROVAL_REQUIRED');

test('by class: a spend step is covered where listed, and not where it is not', async () => {
  const f = snapchatPlan();
  await warm(f);
  try {
    assert.equal(covered(f, {acknowledgements: ['spend_change_confirmed']})().approver, 'member');
    refuses(covered(f, {acknowledgements: ['spend_change_confirmed'], website: {spend_steps: []}}));
  } finally {
    f.close();
  }
});

test('by class: a destructive step is covered only where the approval lists it as destructive', async () => {
  const f = snapchatPlan();
  await warm(f);
  try {
    const args = {acknowledgements: [], action: 'snapchat_adsquad_delete', method: 'DELETE', destructive: true};
    assert.equal(covered(f, args)().approver, 'member');
    refuses(covered(f, {...args, website: {destructive_steps: []}}));
  } finally {
    f.close();
  }
});

test('by class: a change beyond a cap is never covered, and neither is any step under every_change', async () => {
  const f = snapchatPlan();
  await warm(f);
  try {
    refuses(covered(f, {acknowledgements: ['spend_change_confirmed', 'cap_override_confirmed']}));
    refuses(covered(f, {acknowledgements: ['spend_change_confirmed'], askMode: 'every_change'}));
  } finally {
    f.close();
  }
});

test('a review the step went on from (no longer the step’s own) is not covered', async () => {
  const f = snapchatPlan();
  await warm(f);
  try {
    const run = covered(f, {acknowledgements: ['spend_change_confirmed']});
    replaceSteps(f, [step('rv2', {previous_attempts: [{review_id: 'rv1'}]})]);
    refuses(run);
  } finally {
    f.close();
  }
});

test('a review that no plan step holds is not covered by any plan’s approval', async () => {
  const f = snapchatPlan();
  await warm(f);
  try {
    const run = covered(f, {acknowledgements: ['spend_change_confirmed']});
    replaceSteps(f, [step('another-review')]);
    refuses(run);
  } finally {
    f.close();
  }
});

test('a stale sign-in: the plan’s website approval is refused with REAUTH_REQUIRED and records nothing; a fresh one records it', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('website_approval'));
    const id = await plan(f, 3);
    assert.equal((await approveAs(f, operator, id)).success, true);
    const before = stored(f, id);
    const stale = await approveAs(f, {...site(owner), recentSignIn: false}, id);
    assert.equal(stale.success, false);
    assert.equal(stale.error.code, 'REAUTH_REQUIRED', JSON.stringify(stale).slice(0, 300));
    assert.equal(stored(f, id).website_approval, undefined);
    assert.equal(stored(f, id).revision, before.revision, 'nothing was saved');
    assert.ok(
      !f.store.audit(tenant, 1000).some(r => JSON.parse(r.event).event === 'campaign_plan_website_approved'),
      'a refused approval leaves no audit row of an approval',
    );
    assert.equal((await approveAs(f, site(owner), id)).success, true);
    assert.ok(stored(f, id).website_approval);
  } finally {
    f.close();
  }
});

test('a changed summary_hash voids the website approval: a preflight that runs again with a new owner step makes run ask for the approval again', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('website_approval'));
    const id = await plan(f, 4);
    assert.equal((await approveAs(f, operator, id)).success, true);
    assert.equal((await approveAs(f, site(owner), id)).success, true);
    const approved = stored(f, id).website_approval;
    // The summary changes with the plan_hash unchanged: the owner's cap now names a step.
    policy(f, mode('website_approval', {max_daily_increase_native: 300000000}));
    assert.equal((await call(f, operator, {action: 'preflight', id})).success, true);
    assert.deepEqual(stored(f, id).preflight.owner_required_steps, ['squad_2', 'squad_3']);
    const ran = await call(f, operator, {action: 'run', id});
    assert.equal(ran.data.run.stopped, 'needs_website_approval', JSON.stringify(ran.data.run).slice(0, 400));
    assert.equal(ran.data.run.next_call.arguments.action, 'approval_summary');
    assert.equal(stored(f, id).website_approval, undefined, 'the approval of the old summary is gone');
    assert.equal(f.writes.length, 1, 'only the campaign was sent');
    assert.ok(approved.summary_hash);
    assert.ok(
      f.store.audit(tenant, 1000).some(r => JSON.parse(r.event).event === 'campaign_plan_website_approval_voided'),
    );
  } finally {
    f.close();
  }
});

/** A plan under website_approval, approved by the AI client and the owner's website session, with squad_1 prepared and left ready (the campaign step done). */
async function readyForSquad(f) {
  policy(f, mode('website_approval'));
  const id = await plan(f, 3, operator, {live: true});
  assert.equal((await approveAs(f, operator, id)).success, true);
  assert.equal((await approveAs(f, site(owner), id)).success, true);
  const p1 = await call(f, operator, {action: 'prepare_next', id});
  await call(f, operator, {...p1.data.next_call.arguments, ...(p1.data.next_call.add_after_user_approval ?? {})});
  const next = (await call(f, operator, {action: 'prepare_next', id})).data.next_call;
  assert.equal(next.arguments.action, 'execute_next');
  return {id, next};
}
const direct = (f, next) =>
  f.service.call(
    'amcp_write',
    {
      action: 'execute',
      review_id: next.arguments.review_id,
      idempotency_key: next.arguments.idempotency_key,
      confirmed: true,
      spend_change_confirmed: true,
    },
    operator,
  );

test('S2-3: a preflight that runs again and changes the summary voids the approval (audited), and a direct amcp_write execute sends nothing under the old one', async () => {
  const f = snapchatPlan();
  try {
    const {id, next} = await readyForSquad(f);
    policy(f, mode('website_approval', {max_daily_increase_native: 300000000}));
    assert.equal((await call(f, operator, {action: 'preflight', id})).success, true);
    assert.equal(
      stored(f, id).website_approval,
      undefined,
      'the approval of the old summary is voided by the preflight',
    );
    assert.ok(
      f.store.audit(tenant, 1000).some(r => JSON.parse(r.event).event === 'campaign_plan_website_approval_voided'),
    );
    const before = f.writes.length;
    const out = await direct(f, next);
    assert.equal(f.writes.length, before, 'a spend step was sent under the approval of the old summary');
    assert.equal(out.error?.code, 'HUMAN_APPROVAL_REQUIRED', JSON.stringify(out).slice(0, 300));
  } finally {
    f.close();
  }
});

test('S2-3: with the record left standing (a build that composes the summary differently), a direct execute is refused, and execute_next voids it', async () => {
  for (const route of ['direct', 'execute_next']) {
    const f = snapchatPlan();
    try {
      const {id, next} = await readyForSquad(f);
      const run = stored(f, id);
      f.store.putDocument(tenant, 'campaign_run', id, {
        ...run,
        website_approval: {...run.website_approval, summary_hash: 'the-summary-of-an-older-build'},
      });
      const before = f.writes.length;
      const out =
        route === 'direct'
          ? await direct(f, next)
          : await call(f, operator, {...next.arguments, confirmed: true, spend_change_confirmed: true});
      assert.equal(f.writes.length, before, route + ': a spend step was sent under an approval of another summary');
      if (route === 'execute_next')
        assert.equal(stored(f, id).website_approval, undefined, 'execute_next voids the stale approval');
      else assert.equal(out.error?.code, 'HUMAN_APPROVAL_REQUIRED', JSON.stringify(out).slice(0, 300));
    } finally {
      f.close();
    }
  }
});

test('a skipped two-step is not silent: the approval is refused with MFA_STEP_REQUIRED and records nothing; a verified one records', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('website_approval'));
    const id = await plan(f, 3);
    assert.equal((await approveAs(f, operator, id)).success, true);
    const refused = await approveAs(f, {...site(owner), mfaPolicy: true}, id);
    assert.equal(refused.error?.code, 'MFA_STEP_REQUIRED', JSON.stringify(refused).slice(0, 300));
    assert.equal(stored(f, id).website_approval, undefined);
    assert.equal((await approveAs(f, {...site(owner), mfaPolicy: true, mfaVerified: true}, id)).success, true);
    assert.ok(stored(f, id).website_approval);
  } finally {
    f.close();
  }
});

test('a member’s later approval never replaces the owner’s: the owner’s record stands', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('website_approval'));
    addMember(f);
    const id = await plan(f, 3);
    await call(f, operator, {action: 'assign', id, user_id: 'member', role: 'approver'});
    assert.equal((await approveAs(f, operator, id)).success, true);
    assert.equal((await approveAs(f, site(owner), id)).success, true);
    assert.equal((await approveAs(f, site(member), id)).success, true);
    assert.equal(stored(f, id).website_approval.approver_is_owner, true);
    assert.equal(stored(f, id).website_approval.approver, 'owner-admin');
  } finally {
    f.close();
  }
});

test('a review whose own website approval is bound to another fingerprint is never covered by the plan’s', async () => {
  const f = snapchatPlan();
  await warm(f);
  try {
    const run = covered(f, {acknowledgements: ['spend_change_confirmed']});
    f.store.putDocument(tenant, 'write_approval', 'rv1', {
      review_id: 'rv1',
      fingerprint: 'the-fingerprint-of-an-earlier-review',
      approver: 'member',
      approver_principal: 'member',
      approver_is_owner: false,
      approved_at: Date.now(),
      expires_at: Date.now() + 300000,
      classes: ['spend_affecting'],
    });
    assert.throws(
      run,
      e => e.code === 'HUMAN_APPROVAL_REQUIRED' && e.details.reason === 'approval_fingerprint_mismatch',
    );
  } finally {
    f.close();
  }
});

test('S3-9: a service no amcp_campaign call has reached yet already refuses plan cover for a step whose approval is of another summary', () => {
  // A restart: the service is new and nothing has built a campaign runner in this process (no warm-up call).
  const f = snapchatPlan();
  try {
    const run = covered(f, {
      acknowledgements: ['spend_change_confirmed'],
      website: {summary_hash: 'composed-by-an-older-build'},
    });
    assert.throws(run, e => e.code === 'HUMAN_APPROVAL_REQUIRED');
  } finally {
    f.close();
  }
});

test('verify_plan is a read: it needs no plan approval, saves nothing, and neither voids nor bypasses a website approval', async () => {
  const f = snapchatPlan();
  try {
    policy(f, mode('website_approval'));
    const id = await plan(f, 3);
    // No approval of any kind: a read of the plan's settled writes (none yet) answers.
    const before = stored(f, id);
    const bare = await call(f, operator, {action: 'verify_plan', id});
    assert.equal(bare.success, true, JSON.stringify(bare).slice(0, 300));
    assert.equal(stored(f, id).revision, before.revision, 'nothing was saved');
    // A standing record of another summary is left as it is by the read (only a plan action voids it) ...
    assert.equal((await approveAs(f, operator, id)).success, true);
    assert.equal((await approveAs(f, site(owner), id)).success, true);
    const run = stored(f, id);
    f.store.putDocument(tenant, 'campaign_run', id, {
      ...run,
      website_approval: {...run.website_approval, summary_hash: 'the-summary-of-an-older-build'},
    });
    const revision = stored(f, id).revision;
    assert.equal((await call(f, operator, {action: 'verify_plan', id})).success, true);
    assert.equal(stored(f, id).revision, revision);
    assert.equal(stored(f, id).website_approval.summary_hash, 'the-summary-of-an-older-build');
    // ... and it sends nothing: the plan's steps still wait for their approval.
    assert.equal(f.writes.length, 0);
  } finally {
    f.close();
  }
});
