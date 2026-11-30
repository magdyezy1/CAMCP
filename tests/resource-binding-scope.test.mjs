import test from 'node:test';
import assert from 'node:assert/strict';
import {resourceBindingRoutes} from '../dist/server/resource-binding-routes.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * SEC-08 on the Business Center and catalog bindings (r25-m4b-catalogs, review S1-1): a member limited to some advertisers of a
 * shared login sees, binds and unbinds only those. The route runs against a stub of the website's parts: the narrowing is the
 * `actorConnection` of the connection views, which the real one does from the member's client access set.
 */
const all = [
  {account_id: '123', bc_id: '9001', catalog_id: '', origin: 'administrator'},
  {account_id: '456', bc_id: '9002', catalog_id: '6001', origin: 'administrator'},
];
function site(accounts) {
  const calls = [],
    routes = {};
  const hooks = {
    list: () => all,
    bind: (_s, _a, _c, input) => (calls.push(['bind', input]), input),
    unbind: (_s, _a, _c, input) => (calls.push(['unbind', input]), true),
  };
  const router = Object.fromEntries(['get', 'put', 'delete'].map(m => [m, (path, ...fns) => (routes[m] = fns.at(-1))]));
  resourceBindingRoutes({
    router,
    store: {},
    web: {
      requireSession: () => ({actor: {tenantId: 't'}}),
      requireAdminMutation: () => ({actor: {tenantId: 't', userId: 'u'}}),
    },
    webAccounts: {fresh() {}},
    connections: {
      connection: (_t, id) => ({id, gateway: 'tiktok_native_action', accounts: ['123', '456']}),
      actorConnection: (_a, id) => ({id, gateway: 'tiktok_native_action', accounts}),
    },
  });
  const call = async (method, body) => {
    let out, failure;
    await routes[method]({params: {id: 'login-1'}, body}, {json: v => (out = v)}, e => (failure = e));
    if (failure) throw failure;
    return out;
  };
  return {call, calls};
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
  assert.deepEqual(s.calls, []);
  await s.call('put', {account_id: '123', bc_id: '9001'});
  await s.call('delete', {account_id: '123', bc_id: '9001'});
  assert.deepEqual(
    s.calls.map(c => c[0]),
    ['bind', 'unbind'],
  );
});
