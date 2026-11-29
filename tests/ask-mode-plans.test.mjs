import test from 'node:test';
import assert from 'node:assert/strict';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {admin, createPlan, fixture as snapchatPlan, squadPlan} from '../dist/tests/snapchat-plan-fixture.js';

/** r25-approval-modes: what ask_mode does to a campaign plan. Synthetic Snapchat plan: a campaign and three ad squads. */
const policy = (f, p) => saveSpendPolicy(f.store, admin, {scope: 'workspace', confirmed: true, policy: p});

test('never: a plan runs with no approve and no flag, and its approval is recorded as implicit and audited', async () => {
  const f = snapchatPlan();
  try {
    const id = (await createPlan(f, squadPlan(3))).data.id;
    const ran = await f.call('amcp_campaign', {action: 'run', id});
    assert.equal(ran.success, true, JSON.stringify(ran).slice(0, 800));
    assert.equal(ran.data.run.stopped, 'complete', JSON.stringify(ran.data.run));
    assert.ok(f.writes.length > 0, 'the plan sent its writes without an approve');
    assert.equal(f.store.document('snap-plan', 'campaign_run', id).approval.implicit, 'ask_mode_never');
    assert.ok(f.store.audit('snap-plan', 1000).some(r => JSON.parse(r.event).implicit === true));
  } finally {
    f.close();
  }
});

test('spending: a plan that spends still needs its own approve (negative: the gate refuses what it refused)', async () => {
  const f = snapchatPlan();
  try {
    policy(f, {ask_mode: 'spending'});
    const id = (await createPlan(f, squadPlan(3))).data.id;
    const ran = await f.call('amcp_campaign', {action: 'run', id});
    assert.equal(ran.error?.code, 'APPROVAL_REQUIRED', JSON.stringify(ran).slice(0, 600));
    assert.equal(f.writes.length, 0);
  } finally {
    f.close();
  }
});

test('every_change: approve does not cover the next step; each step stops for the person’s confirmed', async () => {
  const f = snapchatPlan();
  try {
    policy(f, {ask_mode: 'every_change'});
    const id = (await createPlan(f, squadPlan(3))).data.id;
    assert.equal((await f.call('amcp_campaign', {action: 'run', id})).error?.code, 'APPROVAL_REQUIRED');
    const summary = (await f.call('amcp_campaign', {action: 'approve', id})).data;
    await f.call('amcp_campaign', {...summary.next_call.arguments, ...summary.next_call.add_after_user_approval});
    const ran = await f.call('amcp_campaign', {action: 'run', id});
    assert.equal(ran.data.run.stopped, 'needs_attention', JSON.stringify(ran.data.run));
    assert.equal(f.writes.length, 0, 'nothing is sent before the first step is confirmed');
    const next = ran.data.run.next_call;
    assert.deepEqual(next.add_after_user_approval.confirmed, true);
    const first = await f.call('amcp_campaign', {...next.arguments, ...next.add_after_user_approval});
    assert.equal(first.success, true, JSON.stringify(first).slice(0, 600));
    assert.equal(f.writes.length, 1);
    const again = await f.call('amcp_campaign', {action: 'run', id});
    assert.equal(again.data.run.stopped, 'needs_attention', 'the next step needs its own confirmation');
    assert.equal(f.writes.length, 1);
  } finally {
    f.close();
  }
});
