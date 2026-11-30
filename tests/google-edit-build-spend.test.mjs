// R2.5 M5 (r25-m5-google, L2-10): what an edit build asks for and what the owner's policy decides. Every test runs under ask_mode `spending`, never the
// default: the flag is asked when an operation enables something or raises money against the value the review read, and a genuine decrease is always
// allowed (the owner, 2026-11-25). Caps are judged per operation, removals need the owner's deletion switch, and the activation switch refuses ENABLED.
// Synthetic Google (tests/fixtures/google-edit-build.mjs); nothing reaches it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {
  adGroupName,
  budgetName,
  campaignName,
  editCustomer,
  existing,
  remove,
  update,
} from './fixtures/google-edit-build.mjs';

/** Prepare the edit, say whether the review asks for the flag, and prove it: refused without it (when asked) and applied with it. */
async function asks(operations, rows = existing()) {
  const x = editCustomer({rows});
  try {
    const review = await x.prepare(operations);
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 900));
    const needed = review.data.execute_requirements.spend_change_confirmed === true;
    const without = await x.execute(review);
    if (needed) {
      assertRefused(without, 'SPEND_CONFIRMATION_REQUIRED', {writes: x.requests.mutate.length});
      const withFlag = await x.execute(review, {spend_change_confirmed: true});
      assert.equal(withFlag.success, true, JSON.stringify(withFlag).slice(0, 900));
    } else assert.equal(without.success, true, JSON.stringify(without).slice(0, 900));
    assert.equal(x.requests.mutate.length, 1);
    return needed;
  } finally {
    x.store.close();
  }
}

test('spend flag: a name, a PAUSED status, and a budget or a bid at most the value read ask nothing', async () => {
  for (const [what, operations] of [
    ['a rename', [update('campaign_operation', campaignName(1), {name: 'Renamed'})]],
    ['a PAUSED status restated', [update('campaign_operation', campaignName(1), {status: 'PAUSED'})]],
    ['a budget lowered', [update('campaign_budget_operation', budgetName(1), {amount_micros: '9000000'})]],
    ['a budget restated unchanged', [update('campaign_budget_operation', budgetName(1), {amount_micros: '10000000'})]],
    ['a bid lowered', [update('ad_group_operation', adGroupName(1), {cpc_bid_micros: '900000'})]],
    ['a campaign removed', [remove('campaign_operation', campaignName(2))]],
    [
      '36 changes that cannot spend more',
      Array.from({length: 12}, (_, i) => [
        update('campaign_operation', campaignName(i + 1), {name: 'N' + i}),
        update('campaign_budget_operation', budgetName(i + 1), {amount_micros: '1'}),
        update('ad_group_operation', adGroupName(i + 1), {cpc_bid_micros: '1'}),
      ]).flat(),
    ],
  ])
    assert.equal(await asks(operations), false, what);
});

test('spend flag: ENABLED, a raise of a budget or a bid, and any field that decides delivery ask for it, and one is enough among many', async () => {
  for (const [what, operations] of [
    ['a campaign enabled', [update('campaign_operation', campaignName(1), {status: 'ENABLED'})]],
    ['an ad group enabled', [update('ad_group_operation', adGroupName(1), {status: 'ENABLED'})]],
    ['a budget raised', [update('campaign_budget_operation', budgetName(1), {amount_micros: '10000001'})]],
    ['a bid raised', [update('ad_group_operation', adGroupName(1), {cpc_bid_micros: '1000001'})]],
    [
      'a field that decides delivery',
      [update('campaign_operation', campaignName(1), {network_settings: {target_search_network: true}})],
    ],
    ['a budget a campaign uses, removed', [remove('campaign_budget_operation', budgetName(1))]],
    [
      'one raise among 11 decreases',
      [
        ...Array.from({length: 11}, (_, i) =>
          update('campaign_budget_operation', budgetName(i + 1), {amount_micros: '1'}),
        ),
        update('campaign_budget_operation', budgetName(12), {amount_micros: '20000000'}),
      ],
    ],
  ])
    assert.equal(await asks(operations), true, what);
});

test('spend flag: a budget no campaign uses is removed without it; a money value the review could not read is never a decrease', async () => {
  const unused = existing();
  unused.campaign_budget[budgetName(3)].reference_count = '0';
  assert.equal(await asks([remove('campaign_budget_operation', budgetName(3))], unused), false, 'an unused budget');
  const unread = existing();
  delete unread.campaign_budget[budgetName(1)].amount_micros;
  assert.equal(
    await asks([update('campaign_budget_operation', budgetName(1), {amount_micros: '1'})], unread),
    true,
    'no amount read: asks',
  );
});

test('caps are judged per operation of the build: a raise above the cap is refused, a decrease above it is allowed, and nothing is sent', async t => {
  const x = editCustomer({rows: existing()});
  t.after(() => x.store.close());
  x.policySave({
    enforcement: 'block',
    allow_activation: true,
    allow_deletion: true,
    max_budget_native: 5,
    currency: 'USD',
  });
  // Every budget reads 10 USD, already above the cap of 5: a cut to 9 is allowed, a raise to 11 is not.
  const cut = await x.prepare([update('campaign_budget_operation', budgetName(1), {amount_micros: '9000000'})]);
  const cutDone = cut.success ? await x.execute(cut, {spend_change_confirmed: true}) : cut;
  assert.equal(cutDone.success, true, JSON.stringify(cutDone).slice(0, 700));
  assert.equal(x.requests.mutate.length, 1);
  const raise = await x.prepare([
    update('campaign_budget_operation', budgetName(2), {amount_micros: '9000000'}),
    update('campaign_budget_operation', budgetName(3), {amount_micros: '11000000'}),
  ]);
  const refused = raise.success ? await x.execute(raise, {spend_change_confirmed: true}) : raise;
  assertRefused(refused, 'POLICY_BUDGET_LIMIT', {writes: () => x.requests.mutate.length - 1});
  assert.equal(
    x.table.campaign_budget[budgetName(2)].amount_micros,
    '10000000',
    'the cut beside the raise was not applied either',
  );
});

test('removals need the owner’s deletion switch, and ENABLED the activation switch: each refused with its code and nothing sent', async t => {
  const x = editCustomer({rows: existing()});
  t.after(() => x.store.close());
  x.policySave({enforcement: 'block', allow_activation: false, allow_deletion: false});
  const removal = await x.prepare([remove('ad_group_operation', adGroupName(1))]);
  assertRefused(
    removal.success ? await x.execute(removal, {spend_change_confirmed: true}) : removal,
    'POLICY_DELETION_FORBIDDEN',
    {writes: x.requests.mutate.length},
  );
  const enable = await x.prepare([update('ad_group_operation', adGroupName(1), {status: 'ENABLED'})]);
  assertRefused(
    enable.success ? await x.execute(enable, {spend_change_confirmed: true}) : enable,
    'POLICY_ACTIVATION_FORBIDDEN',
    {writes: x.requests.mutate.length},
  );
  // What stays allowed under both switches: a rename, and a PAUSED status.
  const fine = await x.prepare([
    update('ad_group_operation', adGroupName(1), {name: 'Renamed'}),
    update('campaign_operation', campaignName(1), {status: 'PAUSED'}),
  ]);
  assert.equal((await x.execute(fine)).success, true);
  // The ad group the refused removal named is still there, as the refusal left it.
  assert.equal(x.table.ad_group[adGroupName(1)].status, 'PAUSED');
});
