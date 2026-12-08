import test from 'node:test';
import assert from 'node:assert/strict';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {admin, createPlan, fixture as snapchatPlan, livePlan} from '../dist/tests/snapchat-plan-fixture.js';

/**
 * r25-askmode-parity, lead review S1-1: an implicit approval recorded under `never` must not outlive the mode. The owner saves `spending`
 * after a step was prepared; the next `run` may not send the plan's spending steps on the strength of an approval that was implied under
 * the old mode: a person's approve is needed again, and nothing is written until it is given. Synthetic Snapchat plan (a campaign, ad squads).
 * The campaign is created ACTIVE: an ad squad under a PAUSED campaign asks no spend flag in any mode (r25-live63-fixes), so it would have no
 * spending step to approve.
 */
const mode = (f, ask_mode) =>
  saveSpendPolicy(f.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode}});
const call = (f, input) => f.call('amcp_campaign', input);

/** A plan under never whose implicit approval is recorded, whose first step ran and whose next step (squad_1) is prepared. */
async function readyAtSquad(f) {
  const id = (await createPlan(f, livePlan(2))).data.id;
  const queued = await call(f, {action: 'run_background', id});
  assert.equal(queued.success, true, JSON.stringify(queued).slice(0, 600));
  assert.equal(f.store.document('snap-plan', 'campaign_run', id).approval.implicit, 'ask_mode_never');
  const first = await call(f, {action: 'prepare_next', id});
  assert.equal(first.success, true, JSON.stringify(first).slice(0, 600));
  const done = await call(f, {...first.data.next_call.arguments});
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 600));
  const squad = await call(f, {action: 'prepare_next', id});
  assert.equal(squad.success, true, JSON.stringify(squad).slice(0, 900));
  return id;
}

test('S1-1 a plan approved implicitly under never, then spending is saved: one run writes nothing and asks for a person’s approve', async () => {
  const f = snapchatPlan();
  try {
    const id = await readyAtSquad(f);
    const before = f.writes.length;
    mode(f, 'spending');
    const ran = await call(f, {action: 'run', id});
    assert.equal(f.writes.length, before, 'no write after the mode change: ' + JSON.stringify(ran).slice(0, 700));
    assert.equal(ran.error?.code, 'APPROVAL_REQUIRED', JSON.stringify(ran).slice(0, 700));
    // A person approves under the new mode (summary, then approve with the flag it offers); then the plan goes on.
    const summary = (await call(f, {action: 'approve', id})).data;
    const approved = await call(f, {...summary.next_call.arguments, ...summary.next_call.add_after_user_approval});
    assert.equal(approved.success, true, JSON.stringify(approved).slice(0, 600));
    // The ready review for squad_1 did not list spend_change_confirmed (it was prepared under never): run stops at it instead of sending it,
    // the person sees the step prepared again, and the plan then goes on under the approval just given.
    const stopped = await call(f, {action: 'run', id});
    assert.equal(stopped.data.run.stopped, 'state_changed', JSON.stringify(stopped.data.run).slice(0, 600));
    assert.equal(f.writes.length, before, 'the stale review was not sent');
    const next = stopped.data.run.next_call;
    assert.ok(
      ['prepare_next', 'execute_next'].includes(next.arguments.action),
      'names the call that shows or sends the new review',
    );
    assert.equal((await call(f, {...next.arguments, ...next.add_after_user_approval})).success, true);
    const again = await call(f, {action: 'run', id});
    assert.equal(again.success, true, JSON.stringify(again).slice(0, 700));
    assert.ok(f.writes.length > before, 'after the approve and the new review the plan sends');
  } finally {
    f.close();
  }
});

test('S1-1 negative: the mode did not change, so the implicit approval still stands and the plan runs on', async () => {
  const f = snapchatPlan();
  try {
    const id = await readyAtSquad(f);
    const before = f.writes.length;
    const ran = await call(f, {action: 'run', id});
    assert.equal(ran.data.run.stopped, 'complete', JSON.stringify(ran.data.run).slice(0, 500));
    assert.ok(f.writes.length > before);
  } finally {
    f.close();
  }
});

test('S1-1 (b) a step sent back to pending as stale is not prepared and sent again by the same run', async () => {
  // The mode moves to every_change: the approval is not implied again (a person is needed for every step), and a ready review stales.
  const f = snapchatPlan();
  try {
    const id = await readyAtSquad(f);
    const before = f.writes.length;
    mode(f, 'every_change');
    const ran = await call(f, {action: 'run', id});
    assert.equal(f.writes.length, before, JSON.stringify(ran).slice(0, 700));
  } finally {
    f.close();
  }
});
