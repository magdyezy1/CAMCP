// r25-google-ad-edits-mixed, item 1: an existing Google ad is edited in place (its final URL, for one), by the ad_operation of the atomic build and by the
// route AdService has (google_ads_v23_ad_mutate_ads), never by copying the ad and pausing the old one. The pinned v25 document gives AdService.MutateAds an
// AdOperation of `update` and `update_mask` and says "Updating ads is not supported for TextAd, ExpandedDynamicSearchAd, GmailAd and ImageAd"; it marks
// `AdGroupAd.ad` Immutable. A landing URL is no spend change: the review asks for no spend flag, and the execute's `confirmed` follows the account's ask
// mode as for any change. Synthetic Google (tests/fixtures/google-edit-build.mjs); nothing reaches it.
import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {assertRefused} from './helpers/assert-refused.mjs';
import {
  account,
  adName,
  adResourceName,
  budgetName,
  editCustomer,
  existing,
  existingAds,
  google,
  remove,
  update,
} from './fixtures/google-edit-build.mjs';

const rows = () => ({...existing(), ...existingAds()});
const urls = ['https://example.test/landing?utm_source=ads'];
const adEdit = (i = 1, record = {final_urls: urls}) => update('ad_operation', adResourceName(i), record);

before(() => {
  process.env.AMCP_WRITE_RECONCILE_DELAY_MS = '0';
  process.env.AMCP_WRITE_RECONCILE_ROUND_MS = '0';
});
after(() => {
  delete process.env.AMCP_WRITE_RECONCILE_DELAY_MS;
  delete process.env.AMCP_WRITE_RECONCILE_ROUND_MS;
});

test('an ad_operation edits an existing ad in place: its type is read, the impact shows the URL before and after, no spend flag is asked, and the read-back verifies it', async t => {
  const x = editCustomer({rows: rows(), policy: {providerCheckByDefault: true}});
  t.after(() => x.store.close());
  const review = await x.prepare([adEdit()]);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
  // The owner's rule: a landing URL is no spend change, so no spend flag, no destructive flag, no cap override and no creative-edit flag.
  const asked = review.data.execute_requirements;
  assert.equal(asked.spend_change_confirmed, false, JSON.stringify(asked));
  assert.equal(asked.cap_override_confirmed, false);
  assert.equal(asked.creative_edit_confirmed, false);
  assert.notEqual(asked.destructive_confirmed, true);
  const impact = review.data.creative_impact.build;
  assert.equal(impact.operations, 1);
  assert.deepEqual(impact.edits, {'update ad': 1});
  assert.deepEqual(impact.changes, [
    {
      operation: 0,
      ad: adResourceName(1),
      action: 'update',
      fields: [{field: 'final_urls', before: ['https://example.test/old-1'], after: urls}],
    },
  ]);
  // The state read names the ad's type (which says whether Google can update it) and never a status, which an ad does not have.
  const read = x.requests.search.find(q => / FROM ad WHERE ad\.resource_name IN/.test(q));
  assert.ok(read && /ad\.type/.test(read) && /ad\.final_urls/.test(read), x.requests.search.join(' | '));
  assert.ok(!x.requests.search.some(q => /ad\.status/.test(q)), 'an ad has no status of its own');
  assert.equal(x.requests.validate.length, 1, 'Google itself validated the request before it was sent');
  assert.equal(x.requests.mutate.length, 0, 'prepare writes nothing');
  const done = await x.execute(review);
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 1200));
  // The mask goes out as the FieldMask of Google's JSON (camelCase), as every edit kind's does.
  assert.deepEqual(x.requests.mutate[0].mutate_operations, [
    {ad_operation: {update: {resource_name: adResourceName(1), final_urls: urls}, update_mask: 'finalUrls'}},
  ]);
  assert.deepEqual(x.table.ad[adResourceName(1)].final_urls, urls);
  const verified = await x.verify(review);
  assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1500));
  assert.equal(verified.data.checks.length, 1);
  assert.deepEqual(verified.data.checks[0].changed_fields, []);
});

test('under the strictest ask mode an ad edit asks the execute’s confirmed and nothing else; under the default one it asks nothing at all', async () => {
  for (const [mode, confirmed] of [
    ['every_change', true],
    ['spending', false],
  ]) {
    const x = editCustomer({rows: rows(), ask_mode: mode});
    try {
      const review = await x.prepare([adEdit()]);
      assert.equal(review.success, true, JSON.stringify(review).slice(0, 900));
      const asked = review.data.execute_requirements;
      assert.equal(asked.confirmed, confirmed, mode + ': ' + JSON.stringify(asked));
      assert.equal(asked.spend_change_confirmed, false, mode);
      assert.equal(asked.creative_edit_confirmed, false, mode);
      assert.deepEqual(
        asked.reasons.filter(r => r.flag),
        [],
        mode + ': no acknowledgement is named for a final URL',
      );
      assert.equal((await x.execute(review)).success, true, mode);
    } finally {
      x.store.close();
    }
  }
});

test('an ad edit asks for no spend flag whatever it is beside; what the other operations ask is asked as it always was', async () => {
  for (const [what, operations, asks] of [
    ['the ad alone', [adEdit()], false],
    ['two ads', [adEdit(1), adEdit(2, {final_urls: ['https://example.test/other']})], false],
    ['beside a PAUSED ad group ad', [adEdit(), update('ad_group_ad_operation', adName(2), {status: 'PAUSED'})], false],
    [
      'beside an ad group ad enabled',
      [adEdit(), update('ad_group_ad_operation', adName(2), {status: 'ENABLED'})],
      true,
    ],
    [
      'beside a budget raised',
      [adEdit(), update('campaign_budget_operation', budgetName(1), {amount_micros: '20000000'})],
      true,
    ],
    [
      'beside a budget lowered',
      [adEdit(), update('campaign_budget_operation', budgetName(1), {amount_micros: '9000000'})],
      false,
    ],
  ]) {
    const x = editCustomer({rows: rows()});
    try {
      const review = await x.prepare(operations);
      assert.equal(review.success, true, what + ': ' + JSON.stringify(review).slice(0, 900));
      assert.equal(review.data.execute_requirements.spend_change_confirmed, asks, what);
      const without = await x.execute(review);
      if (asks) {
        assertRefused(without, 'SPEND_CONFIRMATION_REQUIRED', {writes: x.requests.mutate.length});
        assert.equal((await x.execute(review, {spend_change_confirmed: true})).success, true, what);
      } else assert.equal(without.success, true, what + ': ' + JSON.stringify(without).slice(0, 900));
    } finally {
      x.store.close();
    }
  }
});

test('an ad edit passes the owner’s switches: activation and deletion are not asked of a final URL, and ENABLED beside it is still refused where the owner forbids it', async t => {
  const x = editCustomer({rows: rows()});
  t.after(() => x.store.close());
  x.policySave({enforcement: 'block', allow_activation: false, allow_deletion: false});
  const fine = await x.prepare([adEdit(1), adEdit(2, {final_urls: ['https://example.test/other']})]);
  assert.equal((await x.execute(fine)).success, true, 'two ads edited under both switches off');
  const enabling = await x.prepare([adEdit(3), update('ad_group_ad_operation', adName(4), {status: 'ENABLED'})]);
  assertRefused(
    enabling.success ? await x.execute(enabling, {spend_change_confirmed: true}) : enabling,
    'POLICY_ACTIVATION_FORBIDDEN',
    {writes: () => x.requests.mutate.length - 1},
  );
  assert.deepEqual(
    x.table.ad[adResourceName(3)].final_urls,
    ['https://example.test/old-3'],
    'the ad beside it was not applied either',
  );
});

test('what the build refuses of an ad edit, each naming the operation and sending nothing: a field Google marks Immutable or Output only, a name that is no ad, no mask, a type AdService does not update', async t => {
  const documented = rows();
  documented.ad[adResourceName(5)].type = 'IMAGE_AD';
  documented.ad[adResourceName(6)].type = 'TEXT_AD';
  documented.ad[adResourceName(7)].type = 'IMAGE_AD';
  const x = editCustomer({rows: documented});
  t.after(() => x.store.close());
  const cases = [
    [
      'a field Google marks Immutable (name)',
      [adEdit(1, {name: 'Renamed'})],
      /Immutable or Output only on an ad/,
      {fields: ['name']},
    ],
    [
      'a field Google marks Immutable (text_ad)',
      [adEdit(1, {text_ad: {headline: 'A'}})],
      /Immutable or Output only on an ad/,
      {fields: ['text_ad.headline']},
    ],
    [
      'a field Google marks Output only (type)',
      [adEdit(1, {type: 'RESPONSIVE_SEARCH_AD'})],
      /Immutable or Output only on an ad/,
      {fields: ['type']},
    ],
    [
      'no update_mask',
      [{ad_operation: {update: {resource_name: adResourceName(1), final_urls: urls}}}],
      /the mask is required/,
      {},
    ],
    [
      'the ad group ad’s name',
      [update('ad_operation', adName(1), {final_urls: urls})],
      /must name an ad that exists in this customer \(customers\/123\/ads\/<id>\)/,
      {},
    ],
    [
      'an image ad, which AdService does not update',
      [adEdit(5)],
      /IMAGE_AD ad, and Google documents that AdService does not update that type/,
      {ad_type: 'IMAGE_AD'},
    ],
    [
      'a text ad, which AdService does not update',
      [adEdit(6)],
      /TEXT_AD ad, and Google documents/,
      {ad_type: 'TEXT_AD'},
    ],
  ];
  for (const [what, operations, message, details] of cases) {
    const r = await x.prepare(operations);
    assertRefused(r, 'INVALID_GOOGLE_BUILD', {writes: x.requests.mutate.length, message});
    assert.equal(r.error.details.operation, 0, what);
    assert.match(r.error.details.field, /^mutate_operations\[0\]\.ad_operation/, what);
    for (const [k, v] of Object.entries(details)) assert.deepEqual(r.error.details[k], v, what + ': details.' + k);
  }
  // What Google documents of an image ad that it does update: its synthetic content info, which the method's sentence does not mention.
  const synthetic = await x.prepare([
    adEdit(7, {
      synthetic_content_info: {advertiser_attestation: {status: 'NOT_SYNTHETIC', source: 'ADVERTISER_ATTESTED'}},
    }),
  ]);
  assert.equal(synthetic.success, true, JSON.stringify(synthetic).slice(0, 700));
  const gone = await x.prepare([adEdit(99)]);
  assertRefused(gone, 'STATE_NOT_FOUND', {writes: x.requests.mutate.length});
  assert.equal(x.requests.mutate.length, 0, 'nothing was sent for any of them');
});

test('an ad_operation takes an update and nothing else: Google’s contract has no create and no removal for an ad, and a record with no update says what an ad_operation is', async t => {
  const x = editCustomer({rows: rows()});
  t.after(() => x.store.close());
  for (const [what, operation, field] of [
    ['a create', {ad_operation: {create: {final_urls: urls}}}, '/mutateOperations/0/adOperation/create'],
    ['a removal', {ad_operation: {remove: adResourceName(1)}}, '/mutateOperations/0/adOperation/remove'],
  ]) {
    const r = await x.prepare([operation]);
    assertRefused(r, 'INVALID_VENDOR_BODY', {writes: x.requests.mutate.length, message: /Discovery contract/});
    assert.ok(
      r.error.details.errors.some(e => e.field === field && /absent from the pinned/.test(e.reason)),
      what + ': ' + JSON.stringify(r.error.details.errors),
    );
  }
  for (const [what, operation] of [
    ['an empty record', {ad_operation: {}}],
    ['a mask and no update', {ad_operation: {update_mask: 'final_urls'}}],
  ]) {
    const r = await x.prepare([{...adEdit(2)}, operation]);
    assertRefused(r, 'INVALID_GOOGLE_BUILD', {
      writes: x.requests.mutate.length,
      message: /updates an ad that exists with \{update: \{resource_name, \.\.\.fields\}, update_mask/,
    });
    assert.equal(r.error.details.operation, 1, what);
    assert.equal(r.error.details.field, 'mutate_operations[1].ad_operation', what);
    assert.equal(r.error.details.route, 'ad_group_ad_operation', what);
  }
  assert.equal(x.requests.mutate.length, 0);
});

test('a refusal of an ad edit names the operation by its index in the build, whatever else the build holds', async t => {
  const documented = rows();
  documented.ad[adResourceName(2)].type = 'IMAGE_AD';
  const x = editCustomer({rows: documented});
  t.after(() => x.store.close());
  const refused = await x.prepare([
    update('campaign_operation', 'customers/123/campaigns/2001', {name: 'Fine'}),
    adEdit(2),
  ]);
  assertRefused(refused, 'INVALID_GOOGLE_BUILD', {writes: x.requests.mutate.length, message: /IMAGE_AD/});
  assert.equal(refused.error.details.operation, 1);
  assert.equal(refused.error.details.field, 'mutate_operations[1].ad_operation.update.resource_name');
});

for (const [lose, classification, urlsAfter] of [
  [true, 'appears_applied', urls],
  ['dropped', 'appears_not_applied', ['https://example.test/old-1']],
]) {
  test(
    'a lost answer to an ad edit (' +
      (lose === true ? 'applied' : 'never received') +
      '): nothing is resent, and reconcile reads the ad back and settles it as ' +
      classification,
    async t => {
      const x = editCustomer({rows: rows(), lose});
      t.after(() => x.store.close());
      const review = await x.prepare([adEdit()]);
      assertRefused(await x.execute(review), 'WRITE_OUTCOME_UNCERTAIN');
      assert.equal(x.requests.mutate.length, 1, 'never sent again under its key');
      const settled = await x.call('amcp_write', {action: 'reconcile', review_id: review.data.review_id});
      assert.equal(settled.success, true, JSON.stringify(settled).slice(0, 700));
      assert.equal(settled.data.classification, classification, JSON.stringify(settled.data));
      assert.deepEqual(x.table.ad[adResourceName(1)].final_urls, urlsAfter);
      assert.equal(x.requests.mutate.length, 1, 'reconcile sends nothing');
      // Its lookup reads the ad as it is: the fields it sent and its resource name, never a status.
      assert.ok(x.requests.search.some(q => / FROM ad WHERE ad\.resource_name IN/.test(q) && !/ad\.status/.test(q)));
    },
  );
}

test('Refusal B: an update of an ad group ad that names the ad is refused with the call that changes the ad itself, and that call prepares and applies', async t => {
  const x = editCustomer({rows: rows()});
  t.after(() => x.store.close());
  const refused = await x.call('amcp_write', {
    action: 'prepare',
    gateway: google,
    arguments: {
      action: 'google_ads_v23_ad_group_ad_mutate_ad_group_ads',
      account_id: account,
      payload: {
        operations: [{update: {resource_name: adName(1), ad: {final_urls: urls}}, update_mask: 'ad.final_urls'}],
      },
    },
  });
  assertRefused(refused, 'INVALID_UPDATE_MASK', {
    writes: x.requests.mutate.length,
    message: /AdGroupAd\.ad as Immutable/,
  });
  assert.equal(refused.error.details.kind, 'impossible');
  const [alternative] = refused.error.details.alternatives;
  assert.equal(alternative.kind, 'amcp_route');
  const next = alternative.next_call;
  assert.equal(next.tool, 'amcp_write');
  assert.equal(next.arguments.action, 'prepare');
  assert.equal(next.arguments.gateway, google);
  const call = next.arguments.arguments,
    [operation] = call.payload.operations;
  assert.equal(call.action, 'google_ads_v23_ad_mutate_ads');
  assert.equal(call.account_id, account);
  assert.equal(operation.update.resource_name, adResourceName(1), 'the ad’s own resource name, from the ad group ad’s');
  assert.deepEqual(operation.update.final_urls ?? operation.update.finalUrls, urls);
  assert.match(operation.update_mask, /^final_?[Uu]rls$/, 'the mask moved from ad.final_urls to final_urls');
  // The call it names is a review of its own: no spend flag, applied, and the ad group ad it was refused on is untouched.
  const review = await x.call('amcp_write', next.arguments);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
  assert.equal(review.data.execute_requirements.spend_change_confirmed, false);
  const done = await x.execute(review);
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 1200));
  assert.deepEqual(x.table.ad[adResourceName(1)].final_urls, urls);
});

test('Refusal B in a build, and with other fields beside the ad: the same refusal names its operation, keeps the rest on the ad group ad, and says an ad_operation does it in the build', async t => {
  const x = editCustomer({rows: rows()});
  t.after(() => x.store.close());
  const built = await x.prepare([
    update('ad_group_ad_operation', adName(2), {status: 'PAUSED'}),
    update('ad_group_ad_operation', adName(1), {ad: {final_urls: urls}}),
  ]);
  assertRefused(built, 'INVALID_UPDATE_MASK', {
    writes: x.requests.mutate.length,
    message: /^mutate_operations\[1\]: .*ad_operation update/s,
  });
  assert.equal(built.error.details.operation, 1);
  assert.equal(built.error.details.field, 'mutate_operations[1].ad_group_ad_operation.update_mask');
  assert.equal(
    built.error.details.alternatives[0].next_call.arguments.arguments.action,
    'google_ads_v23_ad_mutate_ads',
  );
  const together = await x.call('amcp_write', {
    action: 'prepare',
    gateway: google,
    arguments: {
      action: 'google_ads_v23_ad_group_ad_mutate_ad_group_ads',
      account_id: account,
      payload: {
        operations: [
          {
            update: {resource_name: adName(1), status: 'PAUSED', ad: {final_urls: urls}},
            update_mask: 'status,ad.final_urls',
          },
        ],
      },
    },
  });
  assertRefused(together, 'INVALID_UPDATE_MASK', {
    writes: x.requests.mutate.length,
    message: /status stays on the ad group ad/,
  });
  // The paired build the sentence names is accepted: the ad's own fields in an ad_operation, its status in the ad_group_ad_operation.
  const paired = await x.prepare([
    update('ad_operation', adResourceName(1), {final_urls: urls}),
    update('ad_group_ad_operation', adName(1), {status: 'PAUSED'}),
  ]);
  assert.equal(paired.success, true, JSON.stringify(paired).slice(0, 1200));
  assert.equal((await x.execute(paired)).success, true);
  assert.deepEqual(x.table.ad[adResourceName(1)].final_urls, urls);
});

test('removing an ad group ad beside an ad edit stays destructive, and what the ad edit changes is read back with it', async t => {
  const x = editCustomer({rows: rows()});
  t.after(() => x.store.close());
  x.policySave({
    enforcement: 'block',
    allow_activation: true,
    allow_deletion: true,
    require_destructive_confirmation: true,
  });
  const review = await x.prepare([adEdit(1), remove('ad_group_ad_operation', adName(2))]);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
  assert.equal(review.data.execute_requirements.destructive_confirmed, true);
  assertRefused(await x.execute(review), 'DESTRUCTIVE_CONFIRMATION_REQUIRED', {writes: x.requests.mutate.length});
  assert.equal((await x.execute(review, {destructive_confirmed: true})).success, true);
  const verified = await x.verify(review);
  assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1500));
  assert.equal(verified.data.checks.length, 2, 'the ad and the removed ad group ad');
});

test('the guide holds an inspect example of an ad edit and one of a request that creates and edits (every reviewed write has one; tests/guide-contract-examples.test.mjs inspects them all)', () => {
  const examples = JSON.parse(fs.readFileSync('Skills/amcp-campaign-builder/examples/contracts.json', 'utf8'));
  // Each build of the guide as the list of its operations: `<operation key>:<create|update|remove>`.
  const builds = examples.inspections
    .filter(x => x.arguments?.action === 'google_ads_v23_google_ads_mutate')
    .map(x =>
      x.arguments.payload.mutate_operations.flatMap(o =>
        Object.entries(o).map(
          ([key, v]) => key + ':' + Object.keys(v).find(m => ['create', 'update', 'remove'].includes(m)),
        ),
      ),
    );
  assert.ok(
    builds.some(ops => ops.join() === 'ad_operation:update'),
    'an ad edit alone: ' + JSON.stringify(builds),
  );
  assert.ok(
    builds.some(ops => ops.includes('ad_operation:update') && ops.some(o => o.endsWith(':create'))),
    'an ad edit beside a create: ' + JSON.stringify(builds),
  );
});
