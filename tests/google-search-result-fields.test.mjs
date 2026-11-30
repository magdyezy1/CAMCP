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

const actor = {tenantId: 'search', userId: 'operator', role: 'operator'};
const rows = Array.from({length: 4}, (_, i) => ({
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
  // As the MCP layer makes a client's call: in the v2 profile, naming the arguments of the call as its own (legacy keeps its selection).
  const search = (extra, profile = 'v2') => {
    const args = {action: 'SEARCH', account_id: '123', payload: {query: gaql}, ...extra};
    return withContractProfile(profile, () => service.call('google_ads_native_action', args, actor), args);
  };
  return {store, sent, search};
}

test('result_fields as GAQL paths keeps only those fields of each row, and the full result is larger', async t => {
  const x = setup();
  t.after(() => x.store.close());
  const full = await x.search({});
  const some = await x.search({result_fields: ['asset_group_asset.field_type', 'asset.text_asset.text']});
  assert.equal(some.success, true, JSON.stringify(some).slice(0, 600));
  assert.deepEqual(some.data.data.results[1], {
    assetGroupAsset: {fieldType: 'HEADLINE'},
    asset: {textAsset: {text: 'Headline 1'}},
  });
  assert.ok(JSON.stringify(some).length < JSON.stringify(full).length, 'a projection is never larger');
  assert.equal(full.data.data.results.length, 4, 'without result_fields the whole result is returned, as before');
  // A part of a selected field and the camelCase spelling Google answers with are accepted too.
  const camel = await x.search({result_fields: ['assetGroupAsset.fieldType']});
  assert.deepEqual(camel.data.data.results[0], {assetGroupAsset: {fieldType: 'HEADLINE'}});
  const parent = await x.search({result_fields: ['asset.text_asset']});
  assert.deepEqual(parent.data.data.results[0], {asset: {textAsset: {text: 'Headline 0'}}});
});

test('max_items caps the rows, with result_fields', async t => {
  const x = setup();
  t.after(() => x.store.close());
  const r = await x.search({result_fields: ['asset_group_asset.field_type'], max_items: 2});
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 600));
  assert.equal(r.data.data.results.length, 2);
  assert.deepEqual(r.data.data.results[0], {assetGroupAsset: {fieldType: 'HEADLINE'}});
});

test('a path the query does not select is refused by name, with what the query selects, and nothing is sent', async t => {
  const x = setup();
  t.after(() => x.store.close());
  const r = await x.search({result_fields: ['asset_group_asset.field_type', 'campaign.name']});
  assertRefused(r, 'INVALID_PARAMETER', {
    message: /result_fields names campaign\.name.*selects: asset_group_asset\.field_type, asset\.text_asset\.text/,
  });
  assert.equal(r.error.details.path, 'campaign.name');
  assert.equal(x.sent.length, 0);
});
