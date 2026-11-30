import test from 'node:test';
import assert from 'node:assert/strict';
import {resourceBindingRoutes} from '../dist/server/resource-binding-routes.js';
import {Store} from '../dist/src/store.js';
import {bindTiktokCatalog, isTiktokCatalogBound} from '../dist/src/tiktok-catalog-scope.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * SEC-08 on the Business Center and catalog bindings (r25-m4b-catalogs, review S1-1): a member limited to some advertisers of a
 * shared login sees, binds and unbinds only those. The route runs against a stub of the website's parts: the narrowing is the
 * `actorConnection` of the connection views, which the real one does from the member's client access set.
 */
function site(accounts) {
  const store = new Store(':memory:', Buffer.alloc(32, 90).toString('base64')),
    owner = {tenantId: 't', userId: 'u', role: 'admin'},
    login = {
      id: 'login-1',
      tenantId: 't',
      gateway: 'tiktok_native_action',
      accounts: ['123', '456'],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    };
  store.putConnection(owner, login, {accessToken: 'synthetic'});
  bindTiktokCatalog(store, owner, login, {account_id: '123', bc_id: '9001'});
  bindTiktokCatalog(store, owner, login, {account_id: '456', bc_id: '9002', catalog_id: '6001'});
  const routes = {};
  const router = Object.fromEntries(['get', 'put', 'delete'].map(m => [m, (path, ...fns) => (routes[m] = fns.at(-1))]));
  resourceBindingRoutes({
    router,
    store,
    web: {requireSession: () => ({actor: owner}), requireAdminMutation: () => ({actor: owner})},
    webAccounts: {fresh() {}},
    connections: {
      connection: () => login,
      actorConnection: () => ({...login, accounts}),
    },
  });
  const call = async (method, body) => {
    let out, failure;
    await routes[method]({params: {id: 'login-1'}, body}, {json: v => (out = v)}, e => (failure = e));
    if (failure) throw failure;
    return out;
  };
  return {
    call,
    store,
    login,
    bound: (account, bc, catalog) => isTiktokCatalogBound(store, login, account, bc, catalog),
  };
}
test('a member limited to one advertiser sees only its bindings; an administrator with the whole login sees all', async () => {
  assert.deepEqual(
    (await site(['123']).call('get')).bindings.map(b => b.account_id),
    ['123'],
  );
  assert.deepEqual((await site(['789']).call('get')).bindings, []);
  assert.deepEqual(
    (await site(['123', '456']).call('get')).bindings.map(b => b.account_id),
    ['123', '456'],
  );
});

test('a limited member cannot bind or unbind for an advertiser outside the limit, and can inside it', async () => {
  const s = site(['123']);
  for (const method of ['put', 'delete'])
    await assert.rejects(s.call(method, {account_id: '456', bc_id: '9002'}), e =>
      assertRefused(e, 'ACCOUNT_SCOPE_MISMATCH', {status: 403}),
    );
  // Nothing outside the limit changed: the other advertiser's binding is still there.
  assert.equal(s.bound('456', '9002', '6001'), true);
  await s.call('put', {account_id: '123', bc_id: '9003'});
  assert.equal(s.bound('123', '9003'), true);
  assert.equal((await s.call('delete', {account_id: '123', bc_id: '9003'})).removed, true);
  assert.equal(s.bound('123', '9003'), false);
});
