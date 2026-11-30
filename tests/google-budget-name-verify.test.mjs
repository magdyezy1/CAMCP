// R2.5 M5 (r25-m5-google, row 20 of the split; the finding of the M3 live check F1, which builds already apply): Google names a campaign budget created
// with `explicitly_shared: false` after the campaign that uses it, so the one-service review of such a budget verifies it without comparing its `name`.
// A shared budget keeps its own name, which stays compared. Synthetic Google; nothing reaches it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {account, editCustomer, google} from './fixtures/google-edit-build.mjs';

const budget = (shared, name = 'Launch budget') => ({
  operations: [{create: {name, amount_micros: '5000000', delivery_method: 'STANDARD', explicitly_shared: shared}}],
});
/** Create the budget through its one-service review; Google's read-back then names it as `renamed` (the campaign's name). */
async function created(shared) {
  const x = editCustomer({
    rows: {campaign_budget: {}},
    tamper: (from, row) => (from === 'campaign_budget' ? {name: 'Campaign that uses it'} : {}),
  });
  const review = await x.call('amcp_write', {
    action: 'prepare',
    gateway: google,
    arguments: {
      action: 'google_ads_v23_campaign_budget_mutate_campaign_budgets',
      account_id: account,
      payload: budget(shared),
    },
  });
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 800));
  const done = await x.execute(review, {spend_change_confirmed: true});
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 800));
  return {x, verified: await x.verify(review)};
}

test('a budget created without sharing verifies although Google named it after its campaign', async t => {
  const {x, verified} = await created(false);
  t.after(() => x.store.close());
  assert.equal(verified.success, true, JSON.stringify(verified).slice(0, 800));
  assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1200));
  const [check] = verified.data.checks;
  assert.deepEqual(check.changed_fields, [], 'no field differs');
  assert.ok(!check.checked_fields.includes('name'), 'its name is not compared: ' + check.checked_fields);
  assert.ok(check.checked_fields.includes('amount_micros'), 'every other field is');
});

test('a shared budget still compares its name: Google naming it otherwise is a mismatch', async t => {
  const {x, verified} = await created(true);
  t.after(() => x.store.close());
  assert.notEqual(verified.data?.status, 'verified', JSON.stringify(verified).slice(0, 800));
  const [check] = verified.data.checks;
  assert.ok(check.checked_fields.includes('name'), 'the name is compared');
  assert.ok(
    check.changed_fields.some(f => /name/.test(f)),
    'the name differs: ' + JSON.stringify(check.changed_fields),
  );
});
