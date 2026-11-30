import test from 'node:test';
import assert from 'node:assert/strict';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {
  admin,
  actor,
  fixture as snapchatPlan,
  createPlan,
  squadPlan,
  SNAP,
  gateway,
} from '../dist/tests/snapchat-plan-fixture.js';

/** r25-m5-planapproval (lead review MC3): an update is not judged at preflight, and a budget cut is never named as a cap crossing. */
test('an update step, even one that sets a budget above the cap, is left to its own review: the preflight neither blocks nor names it', async () => {
  const f = snapchatPlan();
  try {
    saveSpendPolicy(f.store, admin, {
      scope: 'workspace',
      confirmed: true,
      policy: {
        ask_mode: 'spending',
        enforcement: 'block',
        max_budget_native: 100000000,
        max_daily_increase_native: 100000000,
      },
    });
    f.squads.set('squad-existing', {id: 'squad-existing', campaign_id: 'camp1', daily_budget_micro: 900000000});
    const update = {
      id: 'cut',
      kind: 'write',
      gateway,
      connection_id: SNAP,
      account_id: 'acct1',
      expected_currency: 'USD',
      arguments: {
        action: 'snapchat_adsquad_update',
        path_params: {campaign_id: 'camp1', ad_squad_id: 'squad-existing'},
        payload: [{op: 'replace', path: '/daily_budget_micro', value: 500000000}],
      },
    };
    const id = (await createPlan(f, [update])).data.id;
    await f.call('amcp_campaign', {action: 'preflight', id});
    const preflight = f.store.document(actor.tenantId, 'campaign_run', id).preflight;
    assert.equal(preflight.owner_required_steps, undefined, 'a cut is never named as a cap crossing');
    assert.ok(
      !preflight.checks.some(c => c.status === 'blocked' && /^POLICY_/.test(c.error?.code ?? '')),
      JSON.stringify(preflight.checks).slice(0, 400),
    );
  } finally {
    f.close();
  }
});
