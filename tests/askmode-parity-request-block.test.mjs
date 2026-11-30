import test from 'node:test';
import assert from 'node:assert/strict';
import {at, googleReconcileFixture} from './helpers/google-reconcile-fixture.mjs';
import {googleBudgetFixture} from './fixtures/google-budget-writes.mjs';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';

/**
 * R2.5 M5, H-LIVE-1 (the live check of production 5d308f74): under ask_mode `never` a prepared review's `request` block still said
 * `requiresConfirmation: true` (the compiled plan marks every change so), while confirmation_required, execute_requirements and next_call asked for
 * nothing. The prepare answer now says one thing everywhere. The frozen plan, its fingerprint and every acknowledgement floor are unchanged.
 */
const gateway = 'google_ads_native_action',
  adGroupAction = 'google_ads_v23_ad_group_mutate_ad_groups',
  campaign = at('campaigns', '10'),
  adGroup = at('adGroups', '21');
let tenants = 0;
const flagged = (value, path = 'data', found = []) => {
  if (Array.isArray(value)) value.forEach((v, i) => flagged(v, path + '[' + i + ']', found));
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      if (k === 'requiresConfirmation' && v === true) found.push(path + '.' + k);
      flagged(v, path + '.' + k, found);
    }
  return found;
};
function prepared(askMode, request) {
  const f = googleReconcileFixture({tenant: 'request-block-' + ++tenants});
  f.row('campaign', {resource_name: campaign, name: 'Existing campaign', status: 'PAUSED'});
  f.row('ad_group', {resource_name: adGroup, name: 'Group', status: 'PAUSED', campaign});
  const owner = {...f.actor, userId: 'owner', role: 'admin'};
  saveSpendPolicy(f.store, owner, {
    gateway,
    account_id: '123',
    confirmed: true,
    policy: {
      allow_deletion: true,
      ask_mode: askMode,
      require_destructive_confirmation: false,
      max_budget_native: 40000000,
    },
  });
  return {
    f,
    prepare: () =>
      f.call(
        'amcp_write',
        {
          action: 'prepare',
          gateway,
          connection_id: 'g',
          arguments: {action: adGroupAction, account_id: '123', payload: request},
        },
        owner,
      ),
  };
}
const change = {operations: [{update: {resource_name: adGroup, name: 'Renamed'}, update_mask: 'name'}]};

test('under never, a prepare answer carries no requiresConfirmation: true, and execute_requirements asks for nothing', async () => {
  const {f, prepare} = prepared('never', change);
  try {
    const answer = await prepare();
    assert.equal(answer.success, true, JSON.stringify(answer).slice(0, 500));
    assert.equal(answer.data.confirmation_required, false);
    assert.notEqual(answer.data.execute_requirements.confirmed, true);
    assert.deepEqual(flagged(answer), []);
    assert.equal(answer.data.request.requiresConfirmation, false, 'the block is still there, and says false');
  } finally {
    f.close?.();
  }
});
test('under every_change, the request block may say requiresConfirmation: true, as execute_requirements asks for confirmed', async () => {
  const {f, prepare} = prepared('every_change', change);
  try {
    const answer = await prepare();
    assert.equal(answer.success, true, JSON.stringify(answer).slice(0, 500));
    assert.equal(answer.data.execute_requirements.confirmed, true);
    assert.equal(answer.data.confirmation_required, true);
    assert.equal(answer.data.request.requiresConfirmation, true);
  } finally {
    f.close?.();
  }
});

// S2-2 (lead review): a group's parts say what the group asks. Two parts that each fit the daily cap alone, and together cross it, ask for
// cap_override_confirmed under `never`; a part's block must not say false while the group will ask.
test('under never, group parts show requiresConfirmation: true when the group asks for the cap acknowledgement', async () => {
  const f = googleBudgetFixture();
  try {
    f.spendPolicy({ask_mode: 'never', max_daily_increase_native: 1400000000});
    const review = await f.creates(30, 50000000);
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 600));
    assert.equal(review.data.execute_requirements.cap_override_confirmed, true);
    assert.equal(review.data.confirmation_required, true);
    assert.equal(review.data.parts.length, 2);
    for (const part of review.data.parts) assert.equal(part.request.requiresConfirmation, true);
  } finally {
    f.close();
  }
});
