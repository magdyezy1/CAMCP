import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Store} from '../dist/src/store.js';
import {AssetDiscovery} from '../dist/server/asset-discovery.js';
import {verifyTiktokAssignment} from '../dist/src/tiktok-catalog-scope.js';
import {overCap, pageOf} from './helpers/tiktok-page-caps.mjs';

/** r25-tiktok-page-size: every list read of the TikTok login and the catalog guard stays within the caps in helpers/tiktok-page-caps.mjs. Synthetic IDs. */
const key = Buffer.alloc(32, 73).toString('base64'),
  owner = {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
  json = value => new Response(JSON.stringify(value), {status: 200, headers: {'Content-Type': 'application/json'}});
const query = u => Object.fromEntries(u.searchParams);

function fixture({pixels = [], catalogs = ['5001'], assigned = {5001: ['111']}, apps = {apps: []}} = {}) {
  const store = new Store(':memory:', key),
    connection = {
      id: 'tt-login',
      tenantId: 'local',
      gateway: 'tiktok_native_action',
      accounts: ['111'],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
      isDefault: true,
    },
    sent = [];
  store.putConnection(owner, connection, {accessToken: 'synthetic-access'});
  const discovery = new AssetDiscovery(store, async url => {
    const u = new URL(String(url)),
      path = u.pathname.replace('/open_api', ''),
      q = query(u);
    sent.push(path + ' ' + (q.page_size ?? ''));
    const refused = overCap(path, q);
    if (refused) return json(refused);
    if (path === '/v1.3/bc/get/') return json(pageOf([{bc_info: {bc_id: '9001', name: 'Synthetic BC'}}], q));
    if (path === '/v1.3/bc/asset/get/')
      return json(
        pageOf(
          catalogs.map(asset_id => ({asset_id, asset_type: 'CATALOG'})),
          q,
        ),
      );
    if (path === '/v1.3/bc/asset/advertiser/assigned/')
      return json(
        pageOf(
          (assigned[q.asset_id] ?? []).map(advertiser_id => ({advertiser_id})),
          q,
        ),
      );
    // The app list answered {code: 0, data: {apps: []}} live (2026-12-01); its row fields are UNVERIFIED (fixture follows the code).
    if (path === '/v1.3/app/list/') return json({code: 0, data: apps});
    if (path === '/v1.3/pixel/list/')
      return json(
        pageOf(
          pixels.map(pixel_id => ({pixel_id, pixel_name: 'Pixel ' + pixel_id})),
          q,
          'pixels',
        ),
      );
    throw Error('Unexpected synthetic route ' + path);
  });
  return {store, connection, discovery, sent};
}

test('the attach run reads the catalogs kind (bc/get, bc/asset/get CATALOG, assigned) within TikTok’s page caps', async () => {
  const f = fixture();
  try {
    const group = (await f.discovery.sync(f.connection, ['catalogs'], () => {}, {accounts: ['111']})).groups[0];
    assert.equal(group.complete, true, JSON.stringify(group.diagnostics));
    assert.deepEqual(
      group.assets.map(a => a.id + ' on ' + a.parentId),
      ['5001 on 111'],
    );
    assert.deepEqual(f.sent, ['/v1.3/bc/get/ 50', '/v1.3/bc/asset/get/ 50', '/v1.3/bc/asset/advertiser/assigned/ 20']);
  } finally {
    f.store.close();
  }
});

test('the pixels kind reads 25 pixels across 2 pages of 20 and attaches every one', async () => {
  const ids = Array.from({length: 25}, (_, i) => String(7000 + i)),
    f = fixture({pixels: ids});
  try {
    const group = (await f.discovery.sync(f.connection, ['pixels'], () => {}, {accounts: ['111']})).groups[0];
    assert.equal(group.complete, true, JSON.stringify(group.diagnostics));
    assert.deepEqual(
      group.assets.map(a => a.id),
      ids,
    );
    assert.deepEqual(f.sent, ['/v1.3/pixel/list/ 20', '/v1.3/pixel/list/ 20']);
  } finally {
    f.store.close();
  }
});

test('the apps kind reads the `apps` list: empty is complete, a row attaches to its advertiser, an unknown shape still fails', async () => {
  const sync = async apps => {
    const f = fixture({apps});
    try {
      return (await f.discovery.sync(f.connection, ['apps'], () => {}, {accounts: ['111']})).groups[0];
    } finally {
      f.store.close();
    }
  };
  const empty = await sync({apps: []});
  assert.equal(empty.complete, true, JSON.stringify(empty.diagnostics));
  assert.deepEqual(empty.assets, []);
  const one = await sync({apps: [{app_id: '3001', app_name: 'Synthetic app'}]});
  assert.equal(one.complete, true);
  assert.deepEqual(
    one.assets.map(a => [a.id, a.name, a.parentId]),
    [['3001', 'Synthetic app', '111']],
  );
  const bad = await sync({unexpected: true});
  assert.equal(bad.complete, false);
  assert.deepEqual(bad.assets, []);
});

test('a pixel list longer than ten pages is the advertiser’s diagnostic (ASSET_SYNC_LIMIT), and nothing is attached from it', async () => {
  const f = fixture({pixels: Array.from({length: 201}, (_, i) => String(8000 + i))});
  try {
    const group = (await f.discovery.sync(f.connection, ['pixels'], () => {}, {accounts: ['111']})).groups[0];
    assert.equal(group.complete, false);
    assert.deepEqual(group.assets, []);
    assert.equal(f.sent.length, 10);
    assert.ok(group.diagnostics.length >= 1);
  } finally {
    f.store.close();
  }
});

test('the item 9 membership re-read and the assignment re-read stay within their caps, and still refuse what they refused', async () => {
  const plan = {
    gateway: 'tiktok_native_action',
    action: 'AMCP_STATE_READ',
    method: 'GET',
    path: '/v1.3/catalog/get/',
    query: {bc_id: '9001', page: 1, page_size: 100},
    headers: {},
    readOnly: true,
    destructive: false,
    requiresConfirmation: false,
    accountId: '111',
    evidence: 'synthetic',
    warnings: [],
  };
  let advertisers = ['111'],
    assigned = ['111'];
  const asked = [],
    request = async p => {
      asked.push(p.path + ' ' + p.query.page_size);
      const refused = overCap(p.path, p.query);
      if (refused) return {status: 200, headers: {}, data: refused};
      const rows =
        p.path === '/v1.3/bc/get/'
          ? [{bc_info: {bc_id: '9001'}}]
          : p.path === '/v1.3/bc/asset/get/'
            ? advertisers.map(asset_id => ({asset_id, asset_type: 'ADVERTISER'}))
            : assigned.map(advertiser_id => ({advertiser_id}));
      return {status: 200, headers: {}, data: pageOf(rows, p.query)};
    },
    create = {...plan, tiktokBcMembership: {bc_id: '9001', review: true}},
    marked = {
      ...plan,
      path: '/v1.3/catalog/product/get/',
      query: {bc_id: '9001', catalog_id: '5001'},
      tiktokCatalogAssignment: {bc_id: '9001', catalog_id: '5001'},
    };
  await verifyTiktokAssignment(create, request);
  assert.deepEqual(asked, ['/v1.3/bc/get/ 50', '/v1.3/bc/asset/get/ 50']);
  asked.length = 0;
  await verifyTiktokAssignment(marked, request);
  assert.deepEqual(asked, ['/v1.3/bc/asset/advertiser/assigned/ 20']);
  // Negative: an advertiser the Business Center does not list, and one the catalog is not assigned to, are still refused.
  advertisers = ['333'];
  await assert.rejects(verifyTiktokAssignment(create, request), e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'));
  assigned = ['222'];
  await assert.rejects(verifyTiktokAssignment(marked, request), e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'));
});
