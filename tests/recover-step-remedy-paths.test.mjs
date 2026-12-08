import test from 'node:test';
import assert from 'node:assert/strict';
import {providerRemedies} from '../dist/src/provider-remedies.js';
import {
  SNAP,
  actor,
  campaignStep,
  createPlan,
  fixture,
  gateway,
  squadBody,
  squadStep,
} from '../dist/tests/snapchat-plan-fixture.js';

/*
 * r25-live63-fixes (item 4), gate 63's live check of 2026-12-08: Snapchat's refusal of a pixel the ad account does not own told the caller of a direct
 * amcp_write prepare to "amend the step with amcp_campaign recover_step, as the refusal's next_call shows", and to run preflight: a plan's tools, and a
 * direct refusal carries no next_call. A remedy that names recover_step now also says how a direct prepare is corrected, as Reddit's pixel remedy does
 * (src/reddit-remedies.ts), and the saved plan keeps its own way. Every remedy table is held to it, so the next one cannot name one path only.
 */
const direct = /prepare a new review/i,
  saved = /in a saved plan[^.;]*recover_step|saved plan[^.;]*amcp_campaign recover_step/i;

test('every provider remedy that names recover_step also names the direct prepare, and keeps the saved plan’s own way', () => {
  const named = providerRemedies.filter(rule => /recover_step/.test(rule.remedy.action));
  // Reddit’s pixel, Meta’s budget sharing and Snapchat’s pixel today; a provider that adds another is held to the same rule.
  assert.ok(named.length >= 3, 'remedies that name recover_step: ' + named.length);
  for (const rule of named) {
    assert.match(rule.remedy.action, direct, rule.codes.join(', ') + ' names no direct prepare');
    assert.match(rule.remedy.action, saved, rule.codes.join(', ') + ' names no saved plan path');
  }
});

const login = {
  id: SNAP,
  tenantId: actor.tenantId,
  gateway,
  accounts: ['acct1'],
  writeAccounts: ['acct1'],
  enabled: true,
  label: 'Snapchat login',
  scopes: ['snapchat-marketing-api'],
};
function world() {
  const f = fixture({pixels: ['pixel-own']});
  f.campaigns.set('camp1', {
    id: 'camp1',
    ad_account_id: 'acct1',
    name: 'Parent',
    status: 'PAUSED',
    start_time: '2026-10-01T00:00:00.000Z',
    buy_model: 'AUCTION',
    objective_v2_properties: {objective_v2_type: 'LEADS'},
  });
  f.store.rememberResource(login, 'acct1', 'campaigns/camp1');
  return f;
}

test('Snapchat’s pixel refusal at an amcp_write prepare says to prepare a new review with an owned pixel, not to follow a next_call it does not carry', async () => {
  const f = world();
  try {
    const refused = await f.call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: SNAP,
      arguments: {
        action: 'snapchat_adsquad_create',
        account_id: 'acct1',
        path_params: {campaign_id: 'camp1'},
        payload: {adsquads: [{...squadBody(1), campaign_id: 'camp1', pixel_id: 'pixel-foreign'}]},
      },
    });
    assert.equal(refused.error?.code, 'SNAPCHAT_PIXEL_NOT_OWNED', JSON.stringify(refused).slice(0, 600));
    // The premise of the defect: a direct refusal has no next_call to follow.
    assert.equal(refused.error.next_call, undefined);
    assert.equal(f.writes.length, 0, 'nothing was sent');
    for (const text of [refused.error.remedy.action, refused.error.next_action]) {
      assert.match(text, /details\.owned_pixel_ids/);
      assert.match(text, /prepare a new review with that pixel_id/);
      assert.match(text, /in a saved plan, amend the step with amcp_campaign recover_step/);
      assert.match(text, /then prepare again \(in a saved plan, run preflight\)/);
    }
  } finally {
    f.close();
  }
});

test('Snapchat’s pixel refusal in a saved plan still names recover_step and the next_call that carries the patch', async () => {
  const f = world();
  try {
    const plan = await createPlan(f, [campaignStep(), squadStep(1, {}, {pixel_id: 'pixel-foreign'})]);
    const blocked = await f.call('amcp_campaign', {action: 'preflight', id: plan.data.id}),
      step = blocked.data.missing_requirements.find(r => r.step === 'squad_1');
    assert.equal(step.error.code, 'SNAPCHAT_PIXEL_NOT_OWNED');
    assert.match(
      step.error.remedy.action,
      /in a saved plan, amend the step with amcp_campaign recover_step, as the refusal’s next_call shows/,
    );
    assert.match(step.error.remedy.action, direct);
    assert.equal(step.next_call.arguments.action, 'recover_step');
    assert.deepEqual(step.next_call.choose[0].allowed_values, ['pixel-own']);
    assert.equal(f.writes.length, 0, 'nothing was sent');
  } finally {
    f.close();
  }
});
