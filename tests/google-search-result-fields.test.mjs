// R2.5 M5 (r25-m5-google, owner friction F7a, 2026-11-30): a Google Ads SEARCH takes result_fields, the GAQL field paths of the query (`asset_group_asset.field_type`),
// projected per row in the camelCase Google answers with, and max_items caps the rows. A path the query does not select is refused by name, with what it selects,
// instead of projecting every row to nothing; the projection only removes fields. Synthetic Google; nothing reaches it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {withContractProfile} from '../dist/src/contract-profile.js';
import {responseControls} from '../dist/src/projection.js';

const actor = {tenantId: 'search', userId: 'operator', role: 'operator'};
const rows = Array.from({length: 4}, (_, i) => ({
  campaign: {id: String(1000 + i), name: 'Campaign ' + i, status: 'PAUSED'},
  assetGroupAsset: {
    resourceName: 'customers/123/assetGroupAssets/1~' + i + '~HEADLINE',
    fieldType: 'HEADLINE',
    status: 'ENABLED',
  },
  asset: {resourceName: 'customers/123/assets/' + i, type: 'TEXT', textAsset: {text: 'Headline ' + i}},
}));
const gaql = 'SELECT asset_group_asset.field_type, asset.text_asset.text FROM asset_group_asset';
function setup() {
  const store = new Store(':memory:', Buffer.alloc(32, 6).toString('base64'));
  store.putConnection(
    {...actor, role: 'admin'},
    {
      id: 'g',
      tenantId: actor.tenantId,
      gateway: 'google_ads_native_action',
      accounts: ['123'],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic',
      scopes: ['https://www.googleapis.com/auth/adwords'],
    },
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  const sent = [];
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(
      async (_url, init) => {
        sent.push(String(init?.body));
        return Response.json({results: rows});
      },
      undefined,
      undefined,
      undefined,
      10000,
    ),
    undefined,
    {allowWrites: false, requireBeforeState: true, maxBudgetChange: 0},
  );
  // The client's call in a profile: legacy is the default, v2 names the arguments of the call as its own (as the MCP layer does).
  const search = (extra, profile = 'legacy') => {
    const args = {action: 'SEARCH', account_id: '123', payload: {query: gaql}, ...extra};
    return profile === 'v2'
      ? withContractProfile(profile, () => service.call('google_ads_native_action', args, actor), args)
      : service.call('google_ads_native_action', args, actor);
  };
  return {store, sent, search};
}

for (const profile of ['legacy', 'v2']) {
  test(
    'result_fields as GAQL paths keeps only those fields of each row, and the full result is larger (' + profile + ')',
    async t => {
      const x = setup();
      t.after(() => x.store.close());
      const full = await x.search({}, profile);
      const some = await x.search({result_fields: ['asset_group_asset.field_type', 'asset.text_asset.text']}, profile);
      assert.equal(some.success, true, JSON.stringify(some).slice(0, 600));
      assert.deepEqual(some.data.data.results[1], {
        assetGroupAsset: {fieldType: 'HEADLINE'},
        asset: {textAsset: {text: 'Headline 1'}},
      });
      assert.ok(JSON.stringify(some).length < JSON.stringify(full).length, 'a projection is never larger');
      assert.equal(full.data.data.results.length, 4, 'without result_fields the whole result is returned, as before');
      // A part of a selected field and the camelCase spelling Google answers with are accepted too.
      const camel = await x.search({result_fields: ['assetGroupAsset.fieldType']}, profile);
      assert.deepEqual(camel.data.data.results[0], {assetGroupAsset: {fieldType: 'HEADLINE'}});
      const parent = await x.search({result_fields: ['asset.text_asset']}, profile);
      assert.deepEqual(parent.data.data.results[0], {asset: {textAsset: {text: 'Headline 0'}}});
    },
  );

  test('max_items caps the rows, with result_fields (' + profile + ')', async t => {
    const x = setup();
    t.after(() => x.store.close());
    const r = await x.search({result_fields: ['asset_group_asset.field_type'], max_items: 2}, profile);
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 600));
    assert.equal(r.data.data.results.length, 2);
    assert.deepEqual(r.data.data.results[0], {assetGroupAsset: {fieldType: 'HEADLINE'}});
  });

  test(
    'a path the query does not select is refused by name, with what the query selects, and nothing is sent (' +
      profile +
      ')',
    async t => {
      const x = setup();
      t.after(() => x.store.close());
      const r = await x.search({result_fields: ['asset_group_asset.field_type', 'campaign.name']}, profile);
      assertRefused(r, 'INVALID_PARAMETER', {
        message: /result_fields names campaign\.name.*selects: asset_group_asset\.field_type, asset\.text_asset\.text/,
      });
      assert.equal(r.error.details.path, 'campaign.name');
      assert.equal(x.sent.length, 0);
    },
  );
}
test('the owner’s case in the default profile: campaign.name is kept, and a client value typed as text is refused by name', async t => {
  const x = setup();
  t.after(() => x.store.close());
  const ok = await x.search({payload: {query: 'SELECT campaign.name FROM campaign'}, result_fields: ['campaign.name']});
  assert.equal(ok.success, true, JSON.stringify(ok).slice(0, 500));
  assert.deepEqual(ok.data.data.results[0], {campaign: {name: 'Campaign 0'}});
  const text = await x.search({payload: {query: 'SELECT campaign.name FROM campaign'}, result_fields: 'campaign.name'});
  assertRefused(text, 'INVALID_ARGUMENT', {message: /schema/});
  assert.equal(text.error.details.field, 'result_fields');
  assert.equal(x.sent.length, 1, 'the refused call sent nothing');
});

test('a result_fields that is no array says so, by example, where the schema is not asked (a call that reaches the compiler)', () => {
  const action = new Registry().action('google_ads_native_action', 'google_ads_v23_google_ads_search');
  assert.throws(
    () => responseControls('google_ads_native_action', action, {result_fields: 'campaign.name'}),
    e =>
      assertRefused(e, 'INVALID_PARAMETER', {
        message: /must be an array of field paths, for example \["campaign\.name"\]/,
      }),
  );
  assert.throws(
    () => responseControls('google_ads_native_action', action, {result_fields: ['campaign..name']}),
    e => assertRefused(e, 'INVALID_PARAMETER', {message: /nonempty field paths/}),
  );
});

test('the common arguments of the native gateways are declared on Google’s too, so a client sends them typed: text in place of a number, a boolean or an array is refused naming the type', async t => {
  const x = setup();
  t.after(() => x.store.close());
  const refuse = async (extra, field, type) => {
    const r = await x.search(extra);
    assertRefused(r, 'INVALID_ARGUMENT', {message: /schema/});
    assert.equal(r.error.details.field, field);
    assert.ok(
      r.error.details.errors.some(e => e.message === 'must be ' + type),
      JSON.stringify(r.error.details.errors),
    );
  };
  // r25-result-projection item 8 (2026-11-30): text that parses to exactly the declared type is read for a client with a stale
  // tools/list (see stale-client-text-arguments.test.mjs), so the refusals below send text that does NOT parse to the type.
  await refuse({max_items: '2.5'}, 'max_items', 'integer');
  await refuse({compact: 'maybe'}, 'compact', 'boolean');
  await refuse({aggregate_pages: 'perhaps'}, 'aggregate_pages', 'boolean');
  await refuse({max_pages: 'three'}, 'max_pages', 'integer');
  await refuse({fields: 'campaign.name'}, 'fields', 'array');
  await refuse({connection_id: 7}, 'connection_id', 'string');
  assert.equal(x.sent.length, 0, 'none of them was sent');
  // The same values, typed, work.
  const ok = await x.search({
    payload: {query: 'SELECT campaign.name FROM campaign'},
    max_items: 2,
    compact: true,
    result_fields: ['campaign.name'],
  });
  assert.equal(ok.success, true, JSON.stringify(ok).slice(0, 400));
  assert.equal(ok.data.data.results.length, 2);
  const alias = await x.search({
    payload: {query: 'SELECT campaign.name FROM campaign'},
    fields: ['campaign.name'],
    max_items: 1,
  });
  assert.deepEqual(alias.data.data.results, [{campaign: {name: 'Campaign 0'}}]);
});

// Gate r25-frictions-batch (2026-11-30): F7a declared connection_id with format uuid, which refused every non-UUID connection ID Google accepted before.
test('a Google SEARCH with a non-UUID connection_id that names an existing connection reaches the transport', async t => {
  const x = setup();
  t.after(() => x.store.close());
  const r = await x.search({connection_id: 'g'});
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 400));
  assert.equal(x.sent.length, 1);
});
