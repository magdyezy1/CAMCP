import test from 'node:test';
import assert from 'node:assert/strict';
import {at, googleReconcileFixture} from './helpers/google-reconcile-fixture.mjs';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * r25-askmode-parity (owner friction F6, 2026-11-30): prepare names every flag execute will demand. For every execute path the set
 * of acknowledgement flags execute demands equals the set prepare marked true in execute_requirements, in every ask_mode, with the
 * owner's destructive switch on or off and a cap crossed or not. Execute with exactly those flags passes the approval check; without
 * any one of them it is refused with that flag's code. A floor that appears only after prepare (the owner turned the destructive
 * switch on, a cap was crossed meanwhile) is refused as a stale review that names the flag, never as a bare missing flag.
 * Synthetic Google Ads only.
 */
const gateway = 'google_ads_native_action',
  adGroupAction = 'google_ads_v23_ad_group_mutate_ad_groups',
  budgetAction = 'google_ads_v23_campaign_budget_mutate_campaign_budgets',
  campaign = at('campaigns', '10');
let tenants = 0;
const code = {
  confirmed: 'CONFIRMATION_REQUIRED',
  spend_change_confirmed: 'SPEND_CONFIRMATION_REQUIRED',
  cap_override_confirmed: 'CAP_CONFIRMATION_REQUIRED',
  destructive_confirmed: 'DESTRUCTIVE_CONFIRMATION_REQUIRED',
};
const flagsOf = need => Object.keys(code).filter(k => need[k] === true);
const groups = n => Array.from({length: n}, (_, i) => at('adGroups', String(21 + i))),
  budgets = n => Array.from({length: n}, (_, i) => at('campaignBudgets', String(1 + i)));

/** `n` ad groups and budgets; the owner prepares and executes (a cap crossing is the owner's alone, and a review is its preparer's). */
function fixture(policy, n) {
  const f = googleReconcileFixture({tenant: 'askmode-parity-' + ++tenants});
  f.row('campaign', {resource_name: campaign, name: 'Existing campaign', status: 'PAUSED'});
  for (const name of groups(n)) f.row('ad_group', {resource_name: name, name: 'Group', status: 'PAUSED', campaign});
  for (const name of budgets(n))
    f.row('campaign_budget', {resource_name: name, name: 'Budget', amount_micros: '30000000'});
  const owner = {...f.actor, userId: 'owner', role: 'admin'};
  saveSpendPolicy(f.store, owner, {gateway, account_id: '123', confirmed: true, policy});
  const prepare = ({action, payload}) =>
    f.call(
      'amcp_write',
      {action: 'prepare', gateway, connection_id: 'g', arguments: {action, account_id: '123', payload}},
      owner,
    );
  const execute = (id, flags = {}) =>
    f.call('amcp_write', {action: 'execute', review_id: id, idempotency_key: id, ...flags}, owner);
  return {
    ...f,
    owner,
    prepare,
    execute,
    policy: policy_ => saveSpendPolicy(f.store, owner, {gateway, account_id: '123', confirmed: true, policy: policy_}),
  };
}
const scenario = {
  spend: n => ({
    action: adGroupAction,
    payload: {
      operations: groups(n).map(resource_name => ({update: {resource_name, status: 'ENABLED'}, update_mask: 'status'})),
    },
  }),
  destructive: n => ({action: adGroupAction, payload: {operations: groups(n).map(remove => ({remove}))}}),
  cap: n => ({
    action: budgetAction,
    payload: {
      operations: budgets(n).map(resource_name => ({
        update: {resource_name, amount_micros: '90000000'},
        update_mask: 'amount_micros',
      })),
    },
  }),
};

/**
 * A floor that appears after prepare. The owner turns the destructive switch on, saves a stricter ask_mode, or another review uses up
 * the day's cap. Execute then demands a flag that prepare did not list: it refuses as a stale review naming the flag (and sends
 * nothing), the new review lists the flag, and a client that already sends the flag is not refused for sending it.
 */
const stale = (r, flag) => {
  assertRefused(r, 'REVIEW_CHANGED');
  assert.equal(r.error.details.flag, flag);
  assert.equal(r.error.details.reason, 'approval_rules_changed');
  assert.equal(r.error.details.submission, 'not_sent');
  assert.equal(r.error.details.next_call?.arguments?.action, 'prepare', 'names the call that prepares again');
  assert.match(r.error.message, new RegExp(flag));
};
for (const size of [1, 30]) {
  const shape = size === 1 ? 'single review' : 'group of parts';
  test(`${shape}: the destructive switch turned on after prepare is a stale review naming destructive_confirmed`, async () => {
    const f = fixture(
      {allow_deletion: true, ask_mode: 'never', require_destructive_confirmation: false, max_budget_native: 40000000},
      size,
    );
    try {
      const old = await f.prepare(scenario.destructive(size));
      assert.equal(old.success, true, JSON.stringify(old).slice(0, 500));
      assert.equal(old.data.execute_requirements.destructive_confirmed, undefined);
      f.policy({
        allow_deletion: true,
        ask_mode: 'never',
        require_destructive_confirmation: true,
        max_budget_native: 40000000,
      });
      stale(await f.execute(old.data.review_id), 'destructive_confirmed');
      assert.equal(f.writes.length, 0, 'nothing was sent');
      // A review prepared now lists it, so the new call shape works.
      const fresh = await f.prepare(scenario.destructive(size));
      assert.equal(fresh.data.execute_requirements.destructive_confirmed, true);
      // A client that sends the flag anyway is let through the approval check, as before.
      assert.equal((await f.execute(old.data.review_id, {destructive_confirmed: true})).success, true);
    } finally {
      f.close();
    }
  });
  test(`${shape}: a stricter ask_mode saved after prepare is a stale review naming the flag it now needs`, async () => {
    for (const [mode, flag] of [
      ['spending', 'spend_change_confirmed'],
      ['every_change', 'confirmed'],
    ]) {
      const f = fixture({ask_mode: 'never', max_budget_native: 40000000}, size);
      try {
        const old = await f.prepare(scenario.spend(size));
        assert.notEqual(old.data.execute_requirements.spend_change_confirmed, true);
        f.policy({ask_mode: mode, max_budget_native: 40000000});
        stale(await f.execute(old.data.review_id), flag);
        assert.equal(f.writes.length, 0, 'nothing was sent');
        const fresh = await f.prepare(scenario.spend(size));
        assert.equal(fresh.data.execute_requirements[flag], true, 'the new review lists ' + flag);
      } finally {
        f.close();
      }
    }
  });
}
test('single review: a cap crossed after prepare by another review is a stale review naming cap_override_confirmed', async () => {
  // A daily cap of 10M micros: each review alone raises a budget by 6M, the second one after the first is reserved crosses it.
  const f = fixture({ask_mode: 'never', max_daily_increase_native: 10000000}, 2);
  try {
    const budget = (name, to) => ({
      action: budgetAction,
      payload: {operations: [{update: {resource_name: name, amount_micros: to}, update_mask: 'amount_micros'}]},
    });
    const [one, two] = budgets(2);
    const first = await f.prepare(budget(one, '36000000')),
      second = await f.prepare(budget(two, '36000000'));
    for (const r of [first, second])
      assert.equal(r.data.execute_requirements.cap_override_confirmed, false, JSON.stringify(r.data.spend_policy));
    assert.equal((await f.execute(first.data.review_id)).success, true);
    stale(await f.execute(second.data.review_id), 'cap_override_confirmed');
    assert.equal(f.writes.length, 1, 'only the first was sent');
    // The floor is intact: given the flag, the owner still executes it.
    assert.equal((await f.execute(second.data.review_id, {cap_override_confirmed: true})).success, true);
  } finally {
    f.close();
  }
});

for (const size of [1, 30])
  for (const askMode of ['never', 'spending', 'every_change'])
    for (const destructiveSwitch of [false, true])
      for (const name of Object.keys(scenario)) {
        const title = `${size === 1 ? 'single review' : 'group of parts'}: ${name}, ask_mode ${askMode}, destructive switch ${destructiveSwitch ? 'on' : 'off'}: execute demands what prepare listed`;
        test(title, async () => {
          const f = fixture(
            {
              allow_deletion: true,
              ask_mode: askMode,
              require_destructive_confirmation: destructiveSwitch,
              max_budget_native: 40000000,
            },
            size,
          );
          try {
            const prepared = await f.prepare(scenario[name](size));
            assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 600));
            // The request block says what the answer asks (H-LIVE-1, lead review S2-1): a single review's block, or every part's of a group.
            for (const request of prepared.data.request
              ? [prepared.data.request]
              : prepared.data.parts.map(p => p.request))
              assert.equal(
                request.requiresConfirmation,
                prepared.data.confirmation_required,
                'the request block follows the answer',
              );
            const need = prepared.data.execute_requirements,
              listed = flagsOf(need),
              given = Object.fromEntries(listed.map(k => [k, true]));
            // The announced flags are the whole of the demand: every one missing is refused with its own code ...
            for (const missing of listed)
              assertRefused(await f.execute(prepared.data.review_id, {...given, [missing]: undefined}), code[missing], {
                writes: () => f.writes.length,
              });
            // ... and exactly those flags let it through the approval check.
            const done = await f.execute(prepared.data.review_id, given);
            assert.equal(
              done.success,
              true,
              'executed with exactly ' + listed.join(',') + ': ' + JSON.stringify(done).slice(0, 700),
            );
          } finally {
            f.close();
          }
        });
      }
