import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {receiptRows} from '../dist/src/campaign-view.js';
import {actor, fixture as snapchatPlan, createPlan, squadPlan} from '../dist/tests/snapchat-plan-fixture.js';

/** r25-m5-engine (SPLIT row 5): `get {id, topic: "receipts"}` lists one row per operation of every settled or uncertain write step; nothing new is stored. */
const receipts = (f, input) => f.call('amcp_campaign', {action: 'get', topic: 'receipts', ...input});

test('a 40-step plan lists 40 receipt rows, one per operation, with step, account, gateway and resource', async () => {
  const f = snapchatPlan();
  try {
    const id = (await createPlan(f, squadPlan(40))).data.id;
    for (let i = 0; i < 6; i++) {
      const ran = await f.call('amcp_campaign', {action: 'run', id});
      assert.equal(ran.success, true, JSON.stringify(ran).slice(0, 500));
      if (ran.data.run.stopped === 'complete') break;
    }
    const out = await receipts(f, {id});
    assert.equal(out.success, true, JSON.stringify(out).slice(0, 500));
    assert.equal(out.data.rows.length, 40);
    assert.equal(out.data.next_cursor, undefined);
    const first = out.data.rows[0];
    assert.deepEqual(Object.keys(first).sort(), ['account_id', 'gateway', 'index', 'resource_id', 'status', 'step_id']);
    assert.equal(first.step_id, 'campaign');
    assert.equal(first.status, 'verified');
    assert.equal(new Set(out.data.rows.map(r => r.resource_id)).size, 40, 'each operation names its own resource');
    assert.ok(JSON.stringify(out).length <= 12 * 1024);
  } finally {
    f.close();
  }
});

test('a plan nothing ran lists no rows and says so', async () => {
  const f = snapchatPlan();
  try {
    const id = (await createPlan(f, squadPlan(3))).data.id;
    assert.deepEqual((await receipts(f, {id})).data.rows, []);
  } finally {
    f.close();
  }
});

test('Google rows carry operation_index where the reply is in operation order; an uncertain step has one row without a resource', () => {
  const plan = {
    steps: [
      {
        id: 'build',
        kind: 'write',
        gateway: 'google_ads_native_action',
        account_id: '1',
        status: 'verified',
        result: {
          data: {
            mutateOperationResponses: [
              {campaignBudgetResult: {resourceName: 'customers/1/campaignBudgets/9'}},
              {campaignResult: {resourceName: 'customers/1/campaigns/10'}},
            ],
          },
        },
        verification: {
          checks: [{resource_id: 'customers/1/campaigns/10'}, {resource_id: 'customers/1/campaignBudgets/9'}],
        },
      },
      {id: 'maybe', kind: 'write', gateway: 'snapchat_native_action', account_id: 'a', status: 'uncertain'},
      {id: 'later', kind: 'write', gateway: 'snapchat_native_action', account_id: 'a', status: 'pending'},
    ],
  };
  const rows = receiptRows(plan);
  assert.deepEqual(
    rows.map(r => [r.step_id, r.index, r.resource_id, r.operation_index, r.status]),
    [
      ['build', 0, 'customers/1/campaigns/10', 1, 'verified'],
      ['build', 1, 'customers/1/campaignBudgets/9', 0, 'verified'],
      ['maybe', 0, null, undefined, 'uncertain'],
    ],
  );
});

test('rows come in pages of at most 100 within the view budget, each row once, continued only by next_cursor', async () => {
  const f = snapchatPlan();
  try {
    const id = (await createPlan(f, squadPlan(150))).data.id,
      plan = f.store.document(actor.tenantId, 'campaign_run', id);
    plan.steps.forEach((s, i) => {
      s.status = 'verified';
      s.result = {created_id: 'resource-' + String(i).padStart(4, '0') + '-' + 'x'.repeat(24)};
    });
    f.store.putDocument(actor.tenantId, 'campaign_run', id, plan);
    const seen = [];
    let cursor,
      pages = 0;
    do {
      const page = await receipts(f, {id, ...(cursor ? {cursor} : {})});
      assert.equal(page.success, true, JSON.stringify(page).slice(0, 400));
      assert.ok(page.data.rows.length <= 100);
      assert.ok(JSON.stringify(page).length <= 12 * 1024, 'a page stays within the view budget');
      seen.push(...page.data.rows.map(r => r.resource_id));
      cursor = page.data.next_cursor;
      pages++;
    } while (cursor && pages < 10);
    assert.equal(seen.length, 150);
    assert.equal(new Set(seen).size, 150);
    assert.ok(pages >= 2);
    assertRefused(await receipts(f, {id, cursor: 'not-a-cursor'}), 'INVALID_CURSOR');
  } finally {
    f.close();
  }
});
