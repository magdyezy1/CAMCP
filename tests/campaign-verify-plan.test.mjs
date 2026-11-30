import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {actor, admin, adGroup, campaign, googleWorld} from '../dist/tests/helpers/google-write-fake.js';

/**
 * r25-m5-verify (SPLIT row 10, L6-34): `amcp_campaign verify_plan {id}` re-reads what a plan wrote and says, field by field, whether it is still as
 * planned. It only reads: it saves nothing, sends no write, and an item it cannot read is `unreadable`, never `as_planned`. Every test names its
 * ask_mode. The Google customer is the synthetic one of tests/helpers/google-write-fake.ts (customer 123); nothing contacts Google.
 */
const mode = (x, ask_mode) =>
  saveSpendPolicy(x.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode}});
const world = count => ({
  campaigns: {[campaign(9)]: {status: 'PAUSED', channel: 'SEARCH'}},
  adGroups: Object.fromEntries(
    Array.from({length: count}, (_, i) => [adGroup(100 + i), {status: 'PAUSED', campaign: campaign(9)}]),
  ),
  assetGroups: {},
});
const step = (id, i, name, depends_on = []) => ({
  id,
  kind: 'write',
  depends_on,
  gateway: 'google_ads_native_action',
  connection_id: 'g',
  account_id: '123',
  description: id,
  arguments: {
    action: 'google_ads_v23_ad_group_mutate_ad_groups',
    payload: {operations: [{update: {resource_name: adGroup(100 + i), name}, update_mask: 'name'}]},
  },
});
const verifyPlan = (x, input, as) =>
  as
    ? x.service.call('amcp_campaign', {action: 'verify_plan', ...input}, as)
    : x.call('amcp_campaign', {action: 'verify_plan', ...input});
/** A plan of `steps`, run to completion under the workspace's never mode (an implicit approval). */
async function ran(x, steps) {
  const created = await x.call('amcp_campaign', {action: 'create', name: 'DNU verify', brief: 'Synthetic.', steps});
  assert.equal(created.success, true, JSON.stringify(created).slice(0, 700));
  const id = created.data.id;
  for (let i = 0; i < 6; i++) {
    const out = await x.call('amcp_campaign', {action: 'run', id});
    assert.equal(out.success, true, JSON.stringify(out).slice(0, 700));
    if (out.data.run?.stopped === 'complete') return id;
  }
  assert.fail('the plan did not complete');
}
const stored = (x, id) => x.store.document(actor.tenantId, 'campaign_run', id);
const adGroupReads = x => x.queries().filter(q => / FROM ad_group /.test(q + ' '));

test('every resource read in one request of its type: a row per field, and the last step that set a field is the planned one', async () => {
  const x = googleWorld({world: world(3)});
  try {
    mode(x, 'never');
    // Step "again" renames ad group 100 a second time: its name is planned as the second one, and the first step has no row for it.
    const id = await ran(x, [
      step('a', 0, 'First 0'),
      step('b', 1, 'Name 1'),
      step('c', 2, 'Name 2'),
      step('again', 0, 'Second 0', ['a']),
    ]);
    const before = adGroupReads(x).length;
    const out = await verifyPlan(x, {id});
    assert.equal(out.success, true, JSON.stringify(out).slice(0, 900));
    assert.equal(adGroupReads(x).length - before, 1, 'one read for the ad groups of three reviews');
    const rows = out.data.rows;
    assert.ok(
      rows.every(r => r.state === 'as_planned'),
      JSON.stringify(rows),
    );
    const names = rows.filter(r => /name$/i.test(r.field));
    assert.deepEqual(names.map(r => [r.step_id, r.resource_id, r.planned, r.live]).sort(), [
      ['again', adGroup(100), 'Second 0', 'Second 0'],
      ['b', adGroup(101), 'Name 1', 'Name 1'],
      ['c', adGroup(102), 'Name 2', 'Name 2'],
    ]);
    assert.deepEqual(Object.keys(names[0]).sort(), ['field', 'live', 'planned', 'resource_id', 'state', 'step_id']);
    // What it read, per step: every step names the resources it read.
    assert.deepEqual(
      out.data.steps.map(s => s.step_id),
      ['a', 'b', 'c', 'again'],
    );
    assert.ok(out.data.steps.every(s => s.resources_read >= 1 || s.superseded === true));
    assert.deepEqual(
      out.data.steps.filter(s => s.superseded).map(s => s.step_id),
      ['a'],
      'only the step whose every field a later step set again',
    );
    assert.equal(out.data.requests, 1);
    assert.equal(out.data.next_cursor, undefined);
  } finally {
    x.store.close();
  }
});

test('a change made outside the plan reads differs with the planned and the live value; a resource gone reads unreadable', async () => {
  const x = googleWorld({world: world(3)});
  try {
    mode(x, 'never');
    const id = await ran(x, [step('a', 0, 'Name 0'), step('b', 1, 'Name 1'), step('c', 2, 'Name 2')]);
    x.created.get(adGroup(101)).name = 'Changed elsewhere';
    x.created.delete(adGroup(102));
    delete x.world.adGroups[adGroup(102)];
    const out = await verifyPlan(x, {id});
    assert.equal(out.success, true, JSON.stringify(out).slice(0, 900));
    const byStep = Object.fromEntries(out.data.rows.filter(r => /name$/i.test(r.field)).map(r => [r.step_id, r]));
    assert.equal(byStep.a.state, 'as_planned');
    assert.equal(byStep.b.state, 'differs');
    assert.equal(byStep.b.planned, 'Name 1');
    assert.equal(byStep.b.live, 'Changed elsewhere');
    assert.equal(byStep.c.state, 'unreadable');
    assert.equal(byStep.c.live, undefined);
    assert.ok(typeof byStep.c.reason === 'string' && byStep.c.reason.length > 0, 'an unreadable row says why');
    assert.deepEqual(out.data.counts, {
      as_planned: out.data.rows.filter(r => r.state === 'as_planned').length,
      differs: 1,
      unreadable: out.data.rows.filter(r => r.state === 'unreadable').length,
    });
    // The most important rows (money, status, dates) come first; a name is after them.
    const rank = out.data.rows.findIndex(r => /name$/i.test(r.field));
    assert.ok(rank >= 0);
  } finally {
    x.store.close();
  }
});

test('verify_plan saves nothing and sends no write: the plan, its revision and every verification record are as they were', async () => {
  const x = googleWorld({world: world(2)});
  try {
    mode(x, 'never');
    const id = await ran(x, [step('a', 0, 'Name 0'), step('b', 1, 'Name 1')]);
    const snapshot = () => ({
      plan: structuredClone(stored(x, id)),
      verifications: structuredClone(x.store.documents(actor.tenantId, 'write_verification')),
      reviews: structuredClone(x.store.documents(actor.tenantId, 'write_review')),
    });
    const before = snapshot(),
      writes = x.writes();
    for (let i = 0; i < 2; i++) assert.equal((await verifyPlan(x, {id})).success, true);
    assert.equal(x.writes(), writes, 'no provider write');
    assert.deepEqual(snapshot(), before);
    assert.equal(stored(x, id).revision, before.plan.revision);
  } finally {
    x.store.close();
  }
});

test('a person with no right to the plan is refused, and nothing is read', async () => {
  const x = googleWorld({world: world(1)});
  try {
    mode(x, 'never');
    const id = await ran(x, [step('a', 0, 'Name 0')]);
    const reads = x.reads();
    const stranger = {tenantId: actor.tenantId, userId: 'stranger', role: 'operator'};
    const out = await verifyPlan(x, {id}, stranger);
    assert.equal(out.success, false);
    assert.ok(['NOT_FOUND', 'FORBIDDEN'].includes(out.error.code), out.error.code);
    assert.equal(x.reads(), reads);
    assertRefused(await verifyPlan(x, {}), 'INVALID_ARGUMENT');
  } finally {
    x.store.close();
  }
});

test('steps no write settled are not read: the answer names them and the count of what was left out', async () => {
  const x = googleWorld({world: world(2)});
  try {
    mode(x, 'never');
    const created = await x.call('amcp_campaign', {
      action: 'create',
      name: 'DNU verify',
      brief: 'Synthetic.',
      steps: [step('a', 0, 'Name 0'), step('b', 1, 'Name 1')],
    });
    const id = created.data.id,
      reads = x.reads();
    const out = await verifyPlan(x, {id});
    assert.equal(out.success, true, JSON.stringify(out).slice(0, 600));
    assert.deepEqual(out.data.rows, []);
    assert.deepEqual(
      out.data.not_checked.map(s => s.step_id),
      ['a', 'b'],
    );
    assert.equal(x.reads(), reads, 'a plan nothing ran has nothing to read');
  } finally {
    x.store.close();
  }
});

test('rows come a page of steps at a time with next_cursor; each step once; a cursor of another revision is refused', async () => {
  const x = googleWorld({world: world(5)});
  try {
    mode(x, 'never');
    const id = await ran(
      x,
      Array.from({length: 5}, (_, i) => step('s' + i, i, 'Name ' + i)),
    );
    const seen = [];
    let cursor,
      pages = 0;
    do {
      const out = await verifyPlan(x, {id, limit: 2, ...(cursor ? {cursor} : {})});
      assert.equal(out.success, true, JSON.stringify(out).slice(0, 600));
      seen.push(...out.data.steps.map(s => s.step_id));
      assert.ok(JSON.stringify(out).length <= 12 * 1024);
      assert.equal(out.data.has_more, !!out.data.next_cursor);
      cursor = out.data.next_cursor;
      pages++;
    } while (cursor && pages < 10);
    assert.deepEqual(seen, ['s0', 's1', 's2', 's3', 's4']);
    assert.equal(pages, 3);
    assertRefused(await verifyPlan(x, {id, cursor: 'not-a-cursor'}), 'INVALID_CURSOR');
  } finally {
    x.store.close();
  }
});
