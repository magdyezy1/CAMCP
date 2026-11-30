import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {readOnlyPolicy} from '../dist/src/preflight.js';
import {createHttpApp} from '../dist/server/http-app.js';
import {isTiktokCatalogBound} from '../dist/src/tiktok-catalog-scope.js';
import {listenForFetch} from '../dist/tests/http-listener.js';

/**
 * Stage A of r25-m4b-catalogs: an administrator binds the exact Business Center, or Business Center and catalog, to one
 * advertiser of a TikTok login on the website (QUESTIONS L5). Every ID is synthetic.
 */
const key = Buffer.alloc(32, 62).toString('base64'),
  origin = 'https://amcp.shop',
  password = 'synthetic-catalog-scope-owner',
  owner = {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
  login = '39393939-3939-4393-9393-393939393939',
  account = '123';

async function site() {
  const store = new Store(':memory:', key);
  const connection = {
    id: login,
    tenantId: 'local',
    gateway: 'tiktok_native_action',
    accounts: [account],
    enabled: true,
    label: 'Synthetic TikTok',
    scopes: [],
  };
  store.putConnection(owner, connection, {accessToken: 'synthetic'});
  const options = {
      origin,
      masterKey: key,
      adminPassword: password,
      fetcher: async () => assert.fail('no provider call'),
    },
    service = new MirrorService(new Registry(), store, undefined, undefined, readOnlyPolicy),
    listener = await listenForFetch(createHttpApp(service, store, {website: options})),
    base = 'http://127.0.0.1:' + listener.address().port;
  const request = async (path, method = 'GET', body, extra = {}) => {
    const r = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {Origin: origin, ...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...extra},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {status: r.status, json: await r.json().catch(() => ({}))};
  };
  const signed = await fetch(base + '/api/session', {
    method: 'POST',
    headers: {Origin: origin, 'Content-Type': 'application/json'},
    body: JSON.stringify({password}),
  });
  const session = {Cookie: signed.headers.get('set-cookie').split(';')[0], 'X-AMCP-CSRF': (await signed.json()).csrf};
  const audit = name =>
    store
      .audit('local', 1000)
      .map(r => JSON.parse(r.event))
      .filter(e => e.event === name);
  return {
    store,
    connection,
    request,
    session,
    audit,
    close: async () => {
      const end = new Promise(r => listener.close(() => r()));
      listener.closeAllConnections();
      await end;
      store.close();
    },
  };
}
const route = '/api/connections/' + login + '/resource-bindings';

test('an administrator binds a Business Center and a catalog, lists them, and removes one; each change is audited', async () => {
  const s = await site();
  try {
    assert.equal(isTiktokCatalogBound(s.store, s.connection, account, '9001'), false);
    const bc = await s.request(route, 'PUT', {account_id: account, bc_id: '9001'}, s.session);
    assert.equal(bc.status, 200, JSON.stringify(bc.json));
    assert.equal(bc.json.binding.origin, 'administrator');
    const cat = await s.request(route, 'PUT', {account_id: account, bc_id: '9001', catalog_id: '5001'}, s.session);
    assert.equal(cat.status, 200);
    assert.equal(isTiktokCatalogBound(s.store, s.connection, account, '9001'), true);
    assert.equal(isTiktokCatalogBound(s.store, s.connection, account, '9001', '5001'), true);
    assert.equal(isTiktokCatalogBound(s.store, s.connection, account, '9001', '5002'), false);
    assert.equal(isTiktokCatalogBound(s.store, s.connection, account, '9002'), false);
    const listed = await s.request(route, 'GET', undefined, s.session);
    assert.deepEqual(
      listed.json.bindings.map(b => [b.bc_id, b.catalog_id]),
      [
        ['9001', ''],
        ['9001', '5001'],
      ],
    );
    const gone = await s.request(route, 'DELETE', {account_id: account, bc_id: '9001', catalog_id: '5001'}, s.session);
    assert.equal(gone.json.removed, true);
    assert.equal(isTiktokCatalogBound(s.store, s.connection, account, '9001', '5001'), false);
    assert.equal(s.audit('tiktok_catalog_bound').length, 2);
    assert.equal(s.audit('tiktok_catalog_unbound').length, 1);
    assert.equal(s.audit('tiktok_catalog_bound')[0].bc_id, '9001');
  } finally {
    await s.close();
  }
});

test('refused: no session, no CSRF, another advertiser, a bad ID, and a login that is not TikTok’s', async () => {
  const s = await site();
  try {
    assert.equal((await s.request(route, 'PUT', {account_id: account, bc_id: '9001'})).status, 401);
    assert.equal(
      (await s.request(route, 'PUT', {account_id: account, bc_id: '9001'}, {Cookie: s.session.Cookie})).status,
      403,
    );
    // An advertiser outside the login: refused by the route's own scope check, before the binding is looked at (review S1-1).
    const outside = await s.request(route, 'PUT', {account_id: '999', bc_id: '9001'}, s.session);
    assert.equal(outside.status, 403);
    assert.equal(outside.json.error.code, 'ACCOUNT_SCOPE_MISMATCH');
    for (const body of [
      {account_id: account, bc_id: '../9001'},
      {account_id: account, bc_id: '9001', catalog_id: 'a b'},
      {account_id: account},
    ])
      assert.equal((await s.request(route, 'PUT', body, s.session)).status, 400, JSON.stringify(body));
    s.store.putConnection(
      owner,
      {...s.connection, id: '49393939-3939-4393-9393-393939393939', gateway: 'meta_native_action'},
      {accessToken: 'synthetic'},
    );
    const other = await s.request(
      '/api/connections/49393939-3939-4393-9393-393939393939/resource-bindings',
      'PUT',
      {account_id: account, bc_id: '9001'},
      s.session,
    );
    assert.equal(other.status, 400);
    assert.equal(s.audit('tiktok_catalog_bound').length, 0);
  } finally {
    await s.close();
  }
});

test('refused: a cross-origin change, and a login of no workspace of this session (review S3-10)', async () => {
  const s = await site();
  try {
    const body = {account_id: account, bc_id: '9001'};
    const cross = await s.request(route, 'PUT', body, {...s.session, Origin: 'https://evil.example'});
    assert.equal(cross.status, 403);
    const unknown = await s.request(
      '/api/connections/00000000-0000-4000-8000-000000000000/resource-bindings',
      'PUT',
      body,
      s.session,
    );
    assert.equal(unknown.status, 404);
    assert.equal(s.audit('tiktok_catalog_bound').length, 0);
  } finally {
    await s.close();
  }
});
