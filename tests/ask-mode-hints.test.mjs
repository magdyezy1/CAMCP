// always-run: replays the captured TikTok catalogue pages in .mirror/RAW against LIST_ACTIONS
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {mediaNext} from '../dist/src/media-routing.js';
import {Registry} from '../dist/src/catalog.js';
import {Introspection} from '../dist/src/introspection.js';
import {strictOptions} from '../dist/src/service.js';
import {googleBudgetFixture} from './fixtures/google-budget-writes.mjs';
import {admin, createPlan, fixture as snapchatPlan, squadPlan} from '../dist/tests/snapchat-plan-fixture.js';

/**
 * r25-ask-mode-hints (owner's live check 2026-11-30): the hints of a group, a plan step and a media review follow execute_requirements,
 * as a single review's do (tests/ask-mode.test.mjs). A hint carries an acknowledgement exactly when execute_requirements lists it as true.
 * Synthetic Google and Snapchat accounts only.
 */
const flags = [
  'confirmed',
  'spend_change_confirmed',
  'cap_override_confirmed',
  'creative_edit_confirmed',
  'destructive_confirmed',
];
/** What a client that follows a call sends: its arguments, and what it adds after the user approves. */
const sentBy = call => ({...call.arguments, ...call.add_after_user_approval});
/** Every flag of the call is one the requirements list as true, and every one they list is in the call. */
function assertFollows(call, need, where) {
  const given = sentBy(call);
  for (const k of flags) assert.equal(given[k] === true, need[k] === true, where + ': ' + k);
}

test('a group under never: no confirmed in confirmation_required, the workflow or its next call', async () => {
  const f = googleBudgetFixture();
  try {
    const r = await f.creates(30, 50000000);
    assert.equal(r.data.group, true, JSON.stringify(r).slice(0, 600));
    const need = r.data.execute_requirements;
    assert.equal(need.ask_mode, 'never');
    assert.equal(need.confirmed, false);
    assert.equal(r.data.confirmation_required, false);
    assert.deepEqual(r.meta.workflow.required_acknowledgements, []);
    assert.equal(r.meta.workflow.next_call.add_after_user_approval, undefined);
    assert.doesNotMatch(JSON.stringify(r.meta.workflow), /"confirmed"/);
    // A client that still sends the old shape is accepted.
    assert.equal((await f.execute(r.data.review_id)).success, true);
  } finally {
    f.close();
  }
});

test('a group under spending and every_change: confirmed and spend_change_confirmed stay in all three places', async () => {
  for (const mode of ['spending', 'every_change']) {
    const f = googleBudgetFixture();
    try {
      f.spendPolicy({ask_mode: mode});
      // A budget increase on 30 existing budgets: more than 25 records, so the review is a group.
      const names = Array.from({length: 30}, (_, i) => 'customers/123/campaignBudgets/' + (i + 10));
      for (const name of names) f.budgets.set(name, '90000000');
      const r = await f.write({
        action: 'prepare',
        gateway: 'google_ads_native_action',
        connection_id: 'g',
        arguments: {
          action: 'google_ads_v23_campaign_budget_mutate_campaign_budgets',
          account_id: '123',
          payload: {
            operations: names.map(resourceName => ({
              update: {resourceName, amountMicros: '95000000'},
              updateMask: 'amount_micros',
            })),
          },
        },
      });
      assert.equal(r.data.group, true, JSON.stringify(r).slice(0, 600));
      const need = r.data.execute_requirements;
      assert.equal(need.confirmed, true, mode);
      assert.equal(need.spend_change_confirmed, true, mode);
      assert.equal(r.data.confirmation_required, true);
      assert.deepEqual(r.meta.workflow.required_acknowledgements, ['confirmed', 'spend_change_confirmed']);
      assert.deepEqual(r.meta.workflow.next_call.add_after_user_approval, {
        confirmed: true,
        spend_change_confirmed: true,
      });
    } finally {
      f.close();
    }
  }
});

test('a group beyond a cap under never: only the cap acknowledgement is listed', async () => {
  const f = googleBudgetFixture();
  try {
    f.spendPolicy({max_daily_increase_native: 1400000000});
    const r = await f.creates(30, 50000000);
    assert.equal(r.data.execute_requirements.confirmed, false);
    assert.equal(r.data.execute_requirements.cap_override_confirmed, true);
    assert.equal(r.data.confirmation_required, true);
    assert.deepEqual(r.meta.workflow.required_acknowledgements, ['cap_override_confirmed']);
    assert.deepEqual(r.meta.workflow.next_call.add_after_user_approval, {cap_override_confirmed: true});
  } finally {
    f.close();
  }
});

const setMode = (f, ask_mode) =>
  saveSpendPolicy(f.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode}});
/** The first step of a plan, prepared: its answer's next_call. */
async function prepareFirst(f, mode) {
  if (mode !== 'never') setMode(f, mode);
  const id = (await createPlan(f, squadPlan(3))).data.id;
  if (mode !== 'never') {
    const summary = (await f.call('amcp_campaign', {action: 'approve', id})).data;
    await f.call('amcp_campaign', {...summary.next_call.arguments, ...summary.next_call.add_after_user_approval});
  }
  const prepared = await f.call('amcp_campaign', {action: 'prepare_next', id});
  assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 800));
  return {id, prepared};
}

test('a plan step under never: execute_next names no confirmed', async () => {
  const f = snapchatPlan();
  try {
    const {prepared} = await prepareFirst(f, 'never');
    const need = prepared.data.execute_requirements;
    assert.equal(need.confirmed, false);
    assert.equal(prepared.data.next_call.arguments.action, 'execute_next');
    assert.doesNotMatch(JSON.stringify(prepared.data.next_call), /"confirmed"/);
    assertFollows(prepared.data.next_call, need, 'prepare_next');
    // The step is read again (get, run): the call it names follows the same requirements.
    const again = await f.call('amcp_campaign', {action: 'prepare_next', id: prepared.data.campaign_id});
    assert.doesNotMatch(JSON.stringify(again.data.next_call), /"confirmed"/);
    // Old shape: a client that still sends confirmed:true executes the step.
    const done = await f.call('amcp_campaign', {...prepared.data.next_call.arguments, confirmed: true});
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 600));
  } finally {
    f.close();
  }
});

test('a plan step under spending and every_change: the hint lists what the requirements list', async () => {
  for (const mode of ['spending', 'every_change']) {
    const f = snapchatPlan();
    try {
      const {prepared} = await prepareFirst(f, mode);
      const need = prepared.data.execute_requirements;
      assertFollows(prepared.data.next_call, need, mode);
      if (mode === 'every_change') {
        assert.equal(need.confirmed, true);
        assert.equal(sentBy(prepared.data.next_call).confirmed, true);
      }
    } finally {
      f.close();
    }
  }
});

/**
 * TikTok's LIST_ACTIONS (owner's live check 2026-11-30): its capture files the file, image, video and music actions under "Custom Conversions".
 * The capture stays as it is; AMCP's classification is by route (src/tiktok-adapter.ts tiktokCatalog).
 */
test('TikTok LIST_ACTIONS: upload actions are not Custom Conversions, and the custom conversion actions still are', () => {
  const introspection = new Introspection(new Registry()),
    list = input => introspection.list('tiktok_native_action', {action: 'LIST_ACTIONS', ...input}, strictOptions),
    every = input => {
      const actions = [];
      for (let page = list({...input, limit: 50}); ; page = list({...input, limit: 50, offset: actions.length})) {
        actions.push(...page.actions);
        if (!page.has_more) return actions;
      }
    },
    all = every({}),
    one = name => all.find(a => a.name === name);
  for (const name of [
    'tiktok_file_image_ad_upload',
    'tiktok_file_video_ad_upload',
    'tiktok_file_music_upload',
    'tiktok_image_upload',
    'tiktok_video_search',
  ])
    assert.notEqual(one(name)?.category, 'Custom Conversions', name);
  assert.equal(one('tiktok_file_image_ad_upload').category, 'Files');
  // Everything still listed under Custom Conversions is a custom conversion route, and the five conversion actions are all there.
  const conversions = every({category: 'Custom Conversions'});
  assert.ok(conversions.length >= 5);
  for (const a of conversions) assert.match(a.path, /^\/v1\.3\/custom_conversion\//, a.name);
  assert.ok(conversions.some(a => a.name === 'tiktok_custom_conversion_create'));
  assert.equal(
    every({category: 'Files'}).some(a => a.name === 'tiktok_file_image_ad_upload'),
    true,
  );
});

test('TikTok LIST_ACTIONS: the listing is the capture in every byte but the category of the records AMCP re-files, and only from Custom Conversions to Files', () => {
  const introspection = new Introspection(new Registry()),
    dir = '.mirror/RAW/tiktok_native_action/';
  let moved = 0;
  for (const name of fs.readdirSync(dir).filter(n => /^catalog-\d{4}\.json$/.test(n))) {
    const capture = JSON.parse(fs.readFileSync(dir + name, 'utf8')),
      observed = JSON.parse(capture.response.content[0].text).data,
      listed = introspection.list('tiktok_native_action', capture.request.args, strictOptions);
    assert.equal(listed.actions.length, observed.actions.length, name);
    listed.actions.forEach((a, i) => {
      const was = observed.actions[i];
      if (a.category !== was.category) {
        moved++;
        assert.deepEqual([was.category, a.category], ['Custom Conversions', 'Files'], a.name);
        assert.doesNotMatch(a.path, /\/custom_conversion\//, a.name);
      }
      assert.deepEqual({...a, category: 0}, {...was, category: 0}, a.name);
    });
    assert.deepEqual({...listed, actions: 0}, {...observed, actions: 0}, name);
  }
  assert.ok(moved >= 20, 'the capture holds about 22 such records, and ' + moved + ' were re-filed');
});

test('a media review names confirmed in its next call only when ask_mode asks for it', () => {
  const prepared = {review_id: 'r1', idempotency_key: 'r1', executed: false};
  const never = mediaNext({...prepared, confirmation_required: false});
  assert.equal(never.next_call.arguments.action, 'execute');
  assert.equal(never.next_call.arguments.confirmed, undefined);
  const asked = mediaNext({...prepared, confirmation_required: true});
  assert.equal(asked.next_call.arguments.confirmed, true);
  // Not a prepared review: left as it was.
  assert.equal(mediaNext({review_id: 'r1', executed: true, confirmation_required: true}).next_call, undefined);
});
