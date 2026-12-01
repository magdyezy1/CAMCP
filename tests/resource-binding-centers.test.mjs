import test from 'node:test';
import assert from 'node:assert/strict';
import {resourceBindingRoutes} from '../dist/server/resource-binding-routes.js';
import {Store} from '../dist/src/store.js';
import {tiktokCatalogBindingHooks} from '../dist/src/tiktok-catalog-scope.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * r25-catalog-live-fixes, finding 7: the administrator picks the login's Business Center from the list TikTok shows that login
 * (GET /v1.3/bc/get/) instead of typing its ID. The route is read-only, an administrator's, and binds nothing.
 */
function site(role) {
  const store = new Store(':memory:', Buffer.alloc(32, 91).toString('base64')),
    actor = {tenantId: 't', userId: 'u', role},
    login = {
      id: 'login-1',
      tenantId: 't',
      gateway: 'tiktok_native_action',
      accounts: ['123'],
      enabled: true,
      label: 'S',
      scopes: [],
    };
  store.putConnection({...actor, role: 'admin'}, login, {accessToken: 'synthetic'});
  const calls = [],
    routes = {};
  const router = {
    get: (path, ...fns) => (routes['get ' + path] = fns.at(-1)),
    put() {},
    delete() {},
  };
  resourceBindingRoutes({
    router,
    store,
    web: {requireSession: () => ({actor}), requireAdminMutation: () => ({actor})},
    webAccounts: {fresh() {}},
    connections: {connection: () => login, actorConnection: () => login},
    service: {
      call: async (tool, args) => {
        calls.push({tool, args});
        return {
          success: true,
          data: {code: 0, data: {list: [{bc_info: {bc_id: '9001', name: 'Shop BC'}}, {bc_info: {bc_id: 'x'}}]}},
        };
      },
    },
  });
  const centers = async () => {
    let out, failure;
    await routes['get /api/connections/:id/resource-bindings/centers'](
      {params: {id: 'login-1'}},
      {json: v => (out = v), setHeader() {}},
      e => (failure = e),
    );
    if (failure) throw failure;
    return out;
  };
  return {centers, calls, store};
}

test('an administrator lists the login’s Business Centers with a read of the login itself; nothing is bound', async () => {
  const s = site('admin');
  assert.deepEqual(await s.centers(), {centers: [{id: '9001', name: 'Shop BC'}]});
  assert.deepEqual(s.calls, [
    {tool: 'tiktok_native_action', args: {action: 'tiktok_bc_get', connection_id: 'login-1'}},
  ]);
  assert.deepEqual(tiktokCatalogBindingHooks.list(s.store, {id: 'login-1', tenantId: 't'}), []);
});

test('anyone but an administrator is refused and nothing is read', async () => {
  const s = site('operator');
  await assert.rejects(s.centers(), e => assertRefused(e, 'FORBIDDEN', {status: 403}));
  assert.equal(s.calls.length, 0);
});
