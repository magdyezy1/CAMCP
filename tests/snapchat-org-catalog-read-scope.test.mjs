import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {ScopeGuard} from '../dist/src/scope.js';

/**
 * r25-catalog-live-fixes, finding 6 (lead's live run of 2026-11-30): the native read of the organization's catalogs
 * (snapchat_organizations_organization_id_catalogs_get) was refused with RESOURCE_SCOPE_REQUIRED right after the account's
 * own read named the organization. The organization's pixel list already passes on that proof; the catalog list passes on
 * the same one, and any other organization stays refused.
 */
const actor = {tenantId: 'snap-org-catalog-scope', userId: 'owner', role: 'admin'},
  account = 'acct1',
  gateway = 'snapchat_native_action';
const request = (action, path) => ({
  gateway,
  accountId: account,
  action,
  method: 'GET',
  path,
  query: {},
  headers: {},
  readOnly: true,
  destructive: false,
  requiresConfirmation: false,
  evidence: 'Synthetic',
  warnings: [],
});
function fixture() {
  const store = new Store(':memory:', Buffer.alloc(32, 122).toString('base64'));
  const connection = {
    id: '77777777-7777-4777-8777-777777777777',
    tenantId: actor.tenantId,
    gateway,
    accounts: [account],
    enabled: true,
    label: 'Synthetic',
    scopes: [],
  };
  store.putConnection(actor, connection, {accessToken: 'synthetic'});
  const guard = new ScopeGuard(new Registry(), store);
  const own = () =>
    guard.observe(request('snapchat_account_get', '/v1/adaccounts/' + account), connection, {
      request_status: 'SUCCESS',
      adaccounts: [{sub_request_status: 'SUCCESS', adaccount: {id: account, organization_id: 'org-1'}}],
    });
  const catalogs = org =>
    request('snapchat_organizations_organization_id_catalogs_get', '/v1/organizations/' + org + '/catalogs');
  return {store, connection, guard, own, catalogs};
}

test("the organization's catalogs are readable once the account's own read named that organization", () => {
  const f = fixture();
  try {
    f.own();
    assert.doesNotThrow(() => f.guard.authorize(f.catalogs('org-1'), f.connection));
  } finally {
    f.store.close();
  }
});

test('another organization, and an organization nobody read, stay refused', () => {
  const f = fixture();
  try {
    assert.throws(() => f.guard.authorize(f.catalogs('org-1'), f.connection), {code: 'RESOURCE_SCOPE_REQUIRED'});
    f.own();
    assert.throws(() => f.guard.authorize(f.catalogs('org-2'), f.connection), {code: 'RESOURCE_SCOPE_REQUIRED'});
  } finally {
    f.store.close();
  }
});
