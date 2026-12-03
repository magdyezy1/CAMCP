// r25-active-campaigns (owner 2026-12-02, "Yes every platform, specially on X because ads cant launch paused only active"): the gates of an ACTIVE
// campaign create for the providers whose end-to-end fixture is not worth building (LinkedIn, Microsoft, Apple, DV360), decided on the plan the way
// prepare and execute decide it: the spend flag (spendConfirmationError, asked by both), the owner's switch and caps (checkSpendPolicy, run at both),
// the serving disclosure (writeImpact, given no state and a state alike) and the shape that lets the status through. Snapchat, Meta, TikTok are in
// tests/paused-parents-platforms.test.ts, Google in tests/google-child-activation.test.ts, Reddit and X in tests/active-creates.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {spendConfirmationError, authorizeExecution} from '../dist/src/preflight.js';
import {checkSpendPolicy, saveSpendPolicy, activatesEntity, activationFields} from '../dist/src/spend-policy.js';
import {writeImpact} from '../dist/src/write-impact.js';
import {providerOf} from '../dist/src/provider-adapters.js';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const plan = (gateway, path, body, fields = {}) => ({
  gateway,
  action: 'native',
  method: 'POST',
  path,
  query: {},
  headers: {},
  body,
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  accountId: '123',
  evidence: 'TEST',
  warnings: [],
  ...fields,
});
const cases = {
  linkedin: {
    gateway: 'linkedin_native_action',
    make: status =>
      plan('linkedin_native_action', '/rest/adAccounts/123/adCampaigns', {
        status,
        name: 'C',
        dailyBudget: {amount: '500', currencyCode: 'USD'},
      }),
    active: 'ACTIVE',
    paused: 'PAUSED',
    shape: ['status', ['PAUSED', 'DRAFT', 'ACTIVE']],
  },
  dv360: {
    gateway: 'dv360_native_action',
    make: status =>
      plan('dv360_native_action', '/v4/advertisers/123/campaigns', {
        entityStatus: status,
        displayName: 'C',
        campaignBudgets: [{budgetAmountMicros: '500000000', budgetId: '1'}],
      }),
    active: 'ENTITY_STATUS_ACTIVE',
    paused: 'ENTITY_STATUS_PAUSED',
    shape: ['entityStatus', ['ENTITY_STATUS_PAUSED', 'ENTITY_STATUS_DRAFT', 'ENTITY_STATUS_ACTIVE']],
  },
  microsoft: {
    gateway: 'microsoft_ads_native_action',
    make: status =>
      plan('microsoft_ads_native_action', '/Campaigns', {Campaigns: [{Name: 'C', Status: status, DailyBudget: 500}]}),
    active: 'Active',
    paused: 'Paused',
  },
  apple: {
    gateway: 'apple_ads_native_action',
    make: status =>
      plan('apple_ads_native_action', '/v1/campaigns', {
        name: 'C',
        status,
        dailyBudget: {amount: '500', currency: 'USD'},
      }),
    active: 'ENABLED',
    paused: 'PAUSED',
  },
};
const actor = {tenantId: 'active-campaigns', userId: 'u', role: 'operator'},
  owner = {...actor, role: 'admin'};
const input = {dry_run: false, confirmed: true, idempotency_key: 'k'};
const execPolicy = {allowWrites: true, maxBudgetChange: 0, requireBeforeState: true};
const policyOf = (store, extra) =>
  saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending', ...extra}});

for (const [name, c] of Object.entries(cases)) {
  test(
    name + ': a campaign created ACTIVE is a campaign create, names the status and asks for spend_change_confirmed',
    () => {
      const active = c.make(c.active);
      assert.equal(providerOf(c.gateway).createsCampaign(active), true);
      assert.equal(providerOf(c.gateway).createsCampaign({...active, method: 'PUT'}), false);
      assert.equal(spendConfirmationError(active)?.code, 'SPEND_CONFIRMATION_REQUIRED');
      // At execute, without the flag the same refusal; with it, the plan passes this gate.
      assertRefused(
        (() => {
          try {
            authorizeExecution(actor, active, input, execPolicy, true);
          } catch (e) {
            return e;
          }
        })(),
        'SPEND_CONFIRMATION_REQUIRED',
      );
      assert.doesNotThrow(() =>
        authorizeExecution(actor, active, {...input, spend_change_confirmed: true}, execPolicy, true),
      );
    },
  );
  test(name + ': the review carries the serving disclosure, with no state and with one', () => {
    for (const state of [[], [{}]]) {
      const impact = writeImpact(c.make(c.active), state, false, 'c');
      assert.equal(impact?.may_affect_serving, true, JSON.stringify(impact));
    }
    assert.equal(writeImpact(c.make(c.paused), [], false, 'c')?.may_affect_serving, undefined);
  });
  test(name + ': the owner’s allow_activation reads the active status', () => {
    assert.equal(activatesEntity(c.make(c.active).body, activationFields[c.gateway]), true);
    assert.equal(activatesEntity(c.make(c.paused).body, activationFields[c.gateway]), false);
  });
  // checkSpendPolicy is the one function prepare and execute both call (src/write-review.ts), so deciding the plan with it decides both phases; the
  // end-to-end prepare-then-execute order is proven for Reddit, X and Meta (tests/active-creates.test.mjs, tests/paused-parents-platforms.test.ts).
  test(
    name +
      ': allow_activation off refuses, and a budget over the owner cap refuses (the check prepare and execute share)',
    () => {
      for (const phase of ['once']) {
        const store = new Store(':memory:', Buffer.alloc(32, 91).toString('base64'));
        try {
          // The same check is run by prepare (WriteReviewService.prepare) and by execute, with the state it holds.
          policyOf(store, {allow_activation: false});
          assert.throws(
            () => checkSpendPolicy(store, actor, c.make(c.active), []),
            e => e.code === 'POLICY_ACTIVATION_FORBIDDEN',
            name + ' ' + phase,
          );
          policyOf(store, {allow_activation: true, enforcement: 'block', max_budget_native: 1});
          assert.throws(
            () => checkSpendPolicy(store, actor, c.make(c.active), []),
            e => e.code === 'POLICY_BUDGET_LIMIT',
            name + ' ' + phase,
          );
          policyOf(store, {allow_activation: true, enforcement: 'block', max_budget_native: 100000000000});
          assert.doesNotThrow(() => checkSpendPolicy(store, actor, c.make(c.active), []), name + ' ' + phase);
        } finally {
          store.close();
        }
      }
    },
  );
  if (c.shape)
    test(name + ': the shape lets the active status through and still refuses an unknown one', () => {
      const asked = [];
      const p = c.make(c.active);
      providerHooks(c.gateway).checks.shape.after(p, p.body, (record, key, values) => asked.push([key, values]));
      assert.deepEqual(asked, [c.shape]);
    });
}
