import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../src/catalog.js';
import {Store} from '../src/store.js';
import {MirrorService} from '../src/service.js';
import {NativeTransport} from '../src/transport.js';
import {saveSpendPolicy} from '../src/spend-policy.js';
import type {JsonObject} from '../src/types.js';
const registry = new Registry(),
  actor = {tenantId: 'xtargeting', userId: 'u', role: 'operator' as const},
  admin = {...actor, role: 'admin' as const};
const gateway = 'x_ads_native_action',
  policy = {allowWrites: true, maxBudgetChange: 0, requireBeforeState: true};
const criterion = {
  line_item_id: 'xm3fw',
  targeting_type: 'LOCATION',
  targeting_value: '01bf5c1e56ac186d',
  operator_type: 'EQ',
};

function setup(lineItemStatus = 'PAUSED', lineItemExtra: JsonObject = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 72).toString('base64'));
  store.putConnection(
    admin,
    {
      id: 'x',
      tenantId: actor.tenantId,
      gateway,
      accounts: ['18ce55vrgri'],
      writeAccounts: ['18ce55vrgri'],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    {accessToken: 'synthetic', consumerKey: 'synthetic', consumerSecret: 'synthetic', tokenSecret: 'synthetic'},
  );
  let writes = 0,
    reads = 0;
  const calls: JsonObject[] = [];
  const service = new MirrorService(
    registry,
    store,
    new NativeTransport(async (url, init) => {
      const path = new URL(String(url)).pathname,
        method = init?.method ?? 'GET';
      calls.push({path, method});
      if (method === 'GET') {
        reads++;
        const id = path.split('/').at(-1)!;
        return Response.json({
          data: path.includes('/line_items/')
            ? {id, entity_status: lineItemStatus, campaign_id: 'p994w', ...lineItemExtra}
            : {id, line_item_id: 'xm3fw', targeting_type: 'LOCATION', targeting_value: '01bf5c1e56ac186d'},
        });
      }
      writes++;
      return Response.json({
        data: {
          id: '1evd48o',
          line_item_id: 'xm3fw',
          targeting_type: 'LOCATION',
          targeting_value: '01bf5c1e56ac186d',
          deleted: method === 'DELETE',
        },
      });
    }),
    undefined,
    policy,
  );
  const prepare = (args: JsonObject) =>
    service.call('amcp_write', {action: 'prepare', gateway, arguments: {account_id: '18ce55vrgri', ...args}}, actor);
  return {
    store,
    service,
    calls,
    writes: () => writes,
    reads: () => reads,
    prepare,
    setLineItemStatus: (status: string) => (lineItemStatus = status),
  };
}
const create = (payload: JsonObject = criterion) => ({
  action: 'x_accounts_account_id_targeting_criteria_post',
  payload,
});

test('X reviewed targeting create reads the parent line item, executes once and replays', async () => {
  const x = setup();
  try {
    const p = (await x.prepare(create())) as any;
    assert.equal(p.success, true, JSON.stringify(p));
    assert.equal(x.writes(), 0);
    assert.equal(x.reads(), 1);
    // The before-state read must resolve the PARENT line item, not the account.
    assert.match(String((x.calls[0] as any).path), /\/line_items\/xm3fw$/);
    const args = {
      action: 'execute',
      review_id: p.data.review_id,
      idempotency_key: p.data.idempotency_key,
      confirmed: true,
    };
    // A criterion carries no monetary field and its parent is required to be paused, so unlike
    // Google's bid-bearing criteria this is not a spend-affecting write.
    const result = (await x.service.call('amcp_write', args, actor)) as any;
    assert.equal(result.success, true, JSON.stringify(result));
    assert.equal(x.writes(), 1);
    assert.equal(((await x.service.call('amcp_write', args, actor)) as any).data.replayed, true);
    assert.equal(x.writes(), 1);
  } finally {
    x.store.close();
  }
});

// r25-active-campaigns item 3 (owner 2026-12-02: "ads cant launch paused only active"): this test refused targeting on an ACTIVE line item
// (TARGETING_PARENT_NOT_PAUSED) and ran it once paused. Declared change: an ACTIVE line item is accepted with spend_change_confirmed (the next
// tests); the refusal, and the exit of it that tests/fixtures/refusal-exits.json pins, stay for a line item that is neither PAUSED nor ACTIVE,
// here DRAFT. The property kept: a criterion is never applied one at a time to a line item in a state the review does not accept.
test('X refuses targeting on a line item that is neither paused nor active, and runs once it is paused', async () => {
  const x = setup('DRAFT');
  try {
    const p = (await x.prepare(create())) as any;
    assert.equal(p.success, false);
    assert.equal(p.error.code, 'TARGETING_PARENT_NOT_PAUSED', JSON.stringify(p));
    assert.equal(p.error.details.entity_status, 'DRAFT');
    assert.equal(x.writes(), 0);
    // QA-02 exit: once the line item is paused (its own reviewed change), the same targeting change reviews and runs.
    x.setLineItemStatus('PAUSED');
    const paused = (await x.prepare(create())) as any;
    assert.equal(paused.success, true, JSON.stringify(paused));
    const run = (await x.service.call(
      'amcp_write',
      {
        action: 'execute',
        review_id: paused.data.review_id,
        idempotency_key: paused.data.idempotency_key,
        confirmed: true,
      },
      actor,
    )) as any;
    assert.equal(run.success, true, JSON.stringify(run));
    assert.equal(x.writes(), 1);
  } finally {
    x.store.close();
  }
});

test('X targeting on an ACTIVE line item prepares, asks for spend_change_confirmed, and is sent only with it', async () => {
  const x = setup('ACTIVE');
  try {
    // r25-approval-modes: the spending gate is asked under ask_mode 'spending'; the default is never.
    saveSpendPolicy(x.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
    const p = (await x.prepare(create())) as any;
    assert.equal(p.success, true, JSON.stringify(p));
    assert.equal(p.data.execute_requirements.spend_change_confirmed, true);
    const args = {
      action: 'execute',
      review_id: p.data.review_id,
      idempotency_key: p.data.idempotency_key,
      confirmed: true,
    };
    // Without the flag it is refused, the refusal names the flag, and nothing is sent.
    const refused = (await x.service.call('amcp_write', args, actor)) as any;
    assert.equal(refused.error?.code, 'SPEND_CONFIRMATION_REQUIRED', JSON.stringify(refused).slice(0, 500));
    assert.match(refused.error.message, /spend_change_confirmed=true/);
    assert.equal(x.writes(), 0);
    const run = (await x.service.call('amcp_write', {...args, spend_change_confirmed: true}, actor)) as any;
    assert.equal(run.success, true, JSON.stringify(run).slice(0, 500));
    assert.equal(x.writes(), 1);
  } finally {
    x.store.close();
  }
});

test('X targeting on a PAUSED line item still asks for no spend flag', async () => {
  const x = setup('PAUSED');
  try {
    saveSpendPolicy(x.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
    const p = (await x.prepare(create())) as any;
    assert.equal(p.success, true, JSON.stringify(p));
    assert.equal(p.data.execute_requirements.spend_change_confirmed, false);
  } finally {
    x.store.close();
  }
});

// r25-targetclear-global: removing a criterion widens who a line item reaches, so on an ACTIVE line item it asks for the flag as a create does.
const remove = {
  action: 'x_accounts_account_id_targeting_criteria_targeting_criterion_id_delete',
  params: {targeting_criterion_id: '1evd48o'},
};
test('X deleting a targeting criterion reads its line item and asks for spend_change_confirmed when that is ACTIVE', async () => {
  const x = setup('ACTIVE');
  try {
    saveSpendPolicy(x.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
    const p = (await x.prepare(remove)) as any;
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 400));
    assert.match(String((x.calls[0] as any).path), /\/targeting_criteria\/1evd48o$/);
    assert.match(String((x.calls[1] as any).path), /\/line_items\/xm3fw$/);
    assert.equal(p.data.execute_requirements.spend_change_confirmed, true);
    const args = {
      action: 'execute',
      review_id: p.data.review_id,
      idempotency_key: p.data.idempotency_key,
      confirmed: true,
    };
    const refused = (await x.service.call('amcp_write', args, actor)) as any;
    assert.equal(refused.error?.code, 'SPEND_CONFIRMATION_REQUIRED', JSON.stringify(refused).slice(0, 400));
    assert.equal(x.writes(), 0);
    const run = (await x.service.call('amcp_write', {...args, spend_change_confirmed: true}, actor)) as any;
    assert.equal(run.success, true, JSON.stringify(run).slice(0, 400));
    assert.equal(x.writes(), 1);
  } finally {
    x.store.close();
  }
});

// r25-gate49-findings B (gate 49 live check, 2026-12-06): the line item the delete reads is the criterion's parent, so it names no account;
// removing a criterion widens delivery, so it stops nothing; and a line item whose end_time has passed says it has ended.
const reviewText = (p: any) => JSON.stringify([p.data.summary, p.data.execute_requirements, p.data.effects]);
test('X criterion delete: the line item is not the account, the delete stops no delivery, and stays destructive and irreversible', async () => {
  const x = setup('ACTIVE', {name: '4654_Launch Phase_Synthetic', currency: 'USD', end_time: '2999-01-01T00:00:00Z'});
  try {
    saveSpendPolicy(x.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
    const p = (await x.prepare(remove)) as any;
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 400));
    assert.equal(p.data.summary.account?.name, undefined, JSON.stringify(p.data.summary));
    assert.doesNotMatch(String(p.data.summary.text), /Launch Phase/);
    assert.equal(p.data.effects?.stops_delivery, false);
    assert.doesNotMatch(reviewText(p), /"stops_delivery":true|stops delivery/i);
    assert.equal(p.data.effects?.destructive, true);
    assert.equal(p.data.effects?.irreversible, true);
    assert.equal(p.data.execute_requirements.confirmed, true);
    // A line item still running keeps the wording "served at once".
    assert.match(JSON.stringify(p.data.execute_requirements), /served at once/);
  } finally {
    x.store.close();
  }
});

test('X criterion delete on a line item whose end_time has passed says it has ended and still asks for the spend flag', async () => {
  const x = setup('ACTIVE', {name: 'Old', currency: 'USD', end_time: '2024-03-14T00:00:00Z'});
  try {
    saveSpendPolicy(x.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
    const p = (await x.prepare(remove)) as any;
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 400));
    assert.equal(p.data.execute_requirements.spend_change_confirmed, true);
    const reasons = JSON.stringify(p.data.execute_requirements);
    assert.match(reasons, /has ended/);
    assert.match(reasons, /only if (?:it is|its end_time is) extended/);
    assert.doesNotMatch(reasons, /served at once/);
  } finally {
    x.store.close();
  }
});

test('X deleting a targeting criterion of a PAUSED line item asks for no spend flag', async () => {
  const x = setup('PAUSED');
  try {
    saveSpendPolicy(x.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
    const p = (await x.prepare(remove)) as any;
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 400));
    assert.equal(p.data.execute_requirements.spend_change_confirmed, false);
  } finally {
    x.store.close();
  }
});

test('X targeting bodies are validated before any provider read', async () => {
  const x = setup();
  try {
    const bad: JsonObject[] = [
      {...criterion, line_item_id: 'XM3FW'}, // not a native lowercase id
      {...criterion, targeting_type: 'location'}, // not a native type token
      {...criterion, targeting_value: '   '}, // empty after trim
      {...criterion, operator_type: 'LIKE'}, // unsupported operator
      {...criterion, negative: true}, // unqualified field
    ];
    for (const payload of bad) {
      const p = (await x.prepare(create(payload))) as any;
      assert.equal(p.success, false, JSON.stringify(payload));
      assert.equal(p.error.code, 'INVALID_TARGETING_MUTATION', JSON.stringify(p));
    }
    assert.equal(x.reads(), 0);
    assert.equal(x.writes(), 0);
  } finally {
    x.store.close();
  }
});

test('X targeting deletes are reviewed against the exact criterion, and PUT remains refused', async () => {
  const x = setup();
  try {
    const p = (await x.prepare({
      action: 'x_accounts_account_id_targeting_criteria_targeting_criterion_id_delete',
      params: {targeting_criterion_id: '1evd48o'},
    })) as any;
    assert.equal(p.success, true, JSON.stringify(p));
    assert.match(String((x.calls[0] as any).path), /\/targeting_criteria\/1evd48o$/);
    // Identity changes must go through delete plus create, matching the Google contract.
    const put = (await x.prepare({
      action: 'x_accounts_account_id_targeting_criteria_targeting_criterion_id_put',
      params: {targeting_criterion_id: '1evd48o'},
      payload: {targeting_value: 'other'},
    })) as any;
    assert.equal(put.error.code, 'WRITE_CONTRACT_UNAVAILABLE', JSON.stringify(put));
    // Batch input now reaches its separate closed contract.
    const batch = (await x.prepare({
      action: 'x_batch_accounts_account_id_targeting_criteria_post',
      payload: [{operation_type: 'Update', params: criterion}],
    })) as any;
    assert.equal(batch.error.code, 'INVALID_X_TARGETING_BATCH', JSON.stringify(batch));
  } finally {
    x.store.close();
  }
});
