import test from 'node:test';
import assert from 'node:assert/strict';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {actor, admin, createPlan, fixture as snapchatPlan, squadPlan} from '../dist/tests/snapchat-plan-fixture.js';

/**
 * r25-m5-planapproval (SPLIT row 37): the owner's caps judged for the whole plan at preflight. Each ad squad of the synthetic plan sets a daily budget
 * of 179,260,000 micro-units; a daily cap of 300,000,000 holds one, not two. Only creates are judged here: an update's increase needs the budget it
 * replaces, which a preflight does not read.
 */
const policy = (f, p) =>
  saveSpendPolicy(f.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending', ...p}});
const daily = 300000000;

test('block: two creates, each under the daily cap and together over it, block the plan before anything is sent', async () => {
  const f = snapchatPlan();
  try {
    policy(f, {max_daily_increase_native: daily, enforcement: 'block'});
    const id = (await createPlan(f, squadPlan(3))).data.id;
    const ran = await f.call('amcp_campaign', {action: 'run', id});
    assert.equal(f.writes.length, 0, 'not even the paused campaign was created');
    const stored = f.store.document(actor.tenantId, 'campaign_run', id);
    assert.equal(stored.preflight.status, 'blocked', JSON.stringify(ran).slice(0, 600));
    const blocked = stored.preflight.checks.filter(c => c.status === 'blocked');
    assert.deepEqual(
      blocked.map(c => c.step),
      ['squad_2'],
      'the second squad is the one that crosses; the first holds alone',
    );
    assert.equal(blocked[0].error.code, 'POLICY_DAILY_INCREASE_LIMIT');
  } finally {
    f.close();
  }
});

test('confirm: the summary names the step that needs the owner, and the run stops there with nothing sent for it', async () => {
  const f = snapchatPlan();
  try {
    policy(f, {max_daily_increase_native: daily});
    const id = (await createPlan(f, squadPlan(3))).data.id;
    const shown = (await f.call('amcp_campaign', {action: 'approve', id})).data;
    assert.deepEqual(shown.approval.owner_required_steps, ['squad_2']);
    await f.call('amcp_campaign', {...shown.next_call.arguments, ...shown.next_call.add_after_user_approval});
    const ran = await f.call('amcp_campaign', {action: 'run', id});
    assert.equal(ran.data.run.stopped, 'needs_cap_override_confirmed', JSON.stringify(ran.data.run).slice(0, 500));
    assert.equal(f.writes.length, 2, 'the campaign and the first squad; nothing for the second');
  } finally {
    f.close();
  }
});

test('a plan within every cap keeps its summary_hash, and names no owner step', async () => {
  const f = snapchatPlan();
  try {
    const bare = (await createPlan(f, squadPlan(3))).data.id;
    const before = (await f.call('amcp_campaign', {action: 'approve', id: bare})).data.approval;
    policy(f, {max_daily_increase_native: 1000000000});
    const id = (await createPlan(f, squadPlan(3))).data.id;
    const after = (await f.call('amcp_campaign', {action: 'approve', id})).data.approval;
    assert.equal(after.owner_required_steps, undefined);
    assert.equal(after.summary_hash, before.summary_hash);
  } finally {
    f.close();
  }
});

test('the day’s earlier increases count: a squad that fits alone is named when the store already holds the day’s allowance', async () => {
  const f = snapchatPlan();
  try {
    policy(f, {max_daily_increase_native: daily});
    const first = (await createPlan(f, squadPlan(2))).data.id;
    const shown = (await f.call('amcp_campaign', {action: 'approve', id: first})).data;
    assert.equal(shown.approval.owner_required_steps, undefined, 'one squad fits under the cap');
    await f.call('amcp_campaign', {...shown.next_call.arguments, ...shown.next_call.add_after_user_approval});
    assert.equal((await f.call('amcp_campaign', {action: 'run', id: first})).data.run.stopped, 'complete');
    const later = (await createPlan(f, squadPlan(2))).data.id;
    const again = (await f.call('amcp_campaign', {action: 'approve', id: later})).data;
    assert.deepEqual(again.approval.owner_required_steps, ['squad_1'], 'the day already holds one squad’s increase');
  } finally {
    f.close();
  }
});
