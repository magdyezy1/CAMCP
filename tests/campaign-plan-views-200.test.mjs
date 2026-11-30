import test from 'node:test';
import assert from 'node:assert/strict';
import {actor, fixture as snapchatPlan, createPlan, squadPlan} from '../dist/tests/snapchat-plan-fixture.js';

/** r25-m5-engine (SPLIT row 2): the views of a 200-step plan stay within the compact budget (11 KB, 12 KB with the envelope) at pending, mid-run and complete. */
const envelope = 12 * 1024;
const bytes = result => Buffer.byteLength(JSON.stringify(result));
const stateOf = (f, id, status) => {
  const plan = f.store.document(actor.tenantId, 'campaign_run', id);
  plan.steps.forEach((s, i) => {
    s.status = typeof status === 'function' ? status(i) : status;
    if (s.status === 'verified') s.result = {created_id: 'resource-' + i};
  });
  f.store.putDocument(actor.tenantId, 'campaign_run', id, plan);
};

for (const [name, status] of [
  ['pending', 'pending'],
  ['mid-run', i => (i < 120 ? 'verified' : 'pending')],
  ['complete', 'verified'],
]) {
  test(
    'a 200-step plan: the compact view and the approval summary view stay within the budget at ' + name,
    async () => {
      const f = snapchatPlan();
      try {
        const id = (await createPlan(f, squadPlan(200))).data.id;
        stateOf(f, id, status);
        const view = await f.call('amcp_campaign', {action: 'get', id});
        assert.equal(view.success, true, JSON.stringify(view).slice(0, 400));
        assert.ok(bytes(view) <= envelope, 'get: ' + bytes(view));
        const shown = await f.call('amcp_campaign', {action: 'approval_summary', id});
        assert.equal(shown.success, true, JSON.stringify(shown).slice(0, 400));
        assert.ok(bytes(shown) <= envelope, 'approval_summary: ' + bytes(shown));
        assert.match(shown.data.approval.summary_hash, /^[0-9a-f]{64}$/);
        // The summary names every step it covers: the spend steps are listed whole, and the rest is bound by the plan_hash.
        assert.equal(shown.data.approval.plan_hash, view.data.plan_hash);
      } finally {
        f.close();
      }
    },
  );
}

test('a view that does not fit lists the first rows, counts by status, and pages the rest with steps_cursor', async () => {
  const f = snapchatPlan();
  try {
    // Ids of the length a launch gives its steps (up to 51 characters): 200 rows of them do not fit the view.
    const plan = squadPlan(200).map((s, i) =>
        i ? {...s, id: 'squad_for_one_account_with_a_long_name_' + String(i).padStart(3, '0')} : s,
      ),
      id = (await createPlan(f, plan)).data.id;
    const view = (await f.call('amcp_campaign', {action: 'get', id})).data;
    assert.ok(view.steps_cursor, 'the cursor is offered');
    assert.deepEqual(view.steps_by_status, {pending: 200});
    assert.ok(view.steps.length < 200);
    const seen = view.steps.map(s => s.id);
    let cursor = view.steps_cursor;
    for (let i = 0; cursor && i < 10; i++) {
      const page = (await f.call('amcp_campaign', {action: 'get', id, cursor})).data;
      assert.equal(page.view, 'steps');
      assert.ok(bytes(page) <= envelope);
      seen.push(...page.rows.map(s => s.id));
      cursor = page.next_cursor;
    }
    assert.equal(new Set(seen).size, 200, 'every step is reachable once');
  } finally {
    f.close();
  }
});

test('a plan that fits today keeps its view: no cursor, every row listed', async () => {
  const f = snapchatPlan();
  try {
    const id = (await createPlan(f, squadPlan(40))).data.id;
    const view = (await f.call('amcp_campaign', {action: 'get', id})).data;
    assert.equal(view.steps_cursor, undefined);
    assert.equal(view.steps_by_status, undefined);
    assert.equal(view.steps.length, 40);
  } finally {
    f.close();
  }
});
