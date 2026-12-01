import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * r25-auto-linkedin (owner 2026-12-01): the share-authorization diagnostics. The company half of the tuple is proved by the
 * ad account's own record when the company is the organization it names; the member half is not (AMCP's login has no read
 * of the signed-in member: GET /v2/me needs r_liteprofile, r_basicprofile or r_compliance, which it does not request), so an
 * administrator's binding of the exact tuple is still the way in, and the refusal says which half LinkedIn lacks.
 */
const registry = new Registry(),
  gateway = 'linkedin_native_action',
  action =
    'linkedin_rest_organizational_entity_create_share_authorizations_organizational_entity_create_share_authorization_id_get',
  reader = {tenantId: 'li-auto-diagnostics', userId: 'reader', role: 'reader'},
  admin = {...reader, role: 'admin'};
const key = owner => 'owner=' + owner + '&loggedInMember=urn:li:person:member&agent=urn:li:sponsoredAccount:123';
const attachment = (account, id) => ({
  id: account + '~' + id,
  kind: 'organizations',
  name: 'Organization ' + id,
  parentId: account,
  providerId: id,
  proof: 'GET /rest/adAccounts/{id} reference',
  proofReadAt: Date.now(),
  source: 'vendor',
});
function fixture({groups, bindings = []} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 79).toString('base64')),
    calls = [];
  store.putConnection(
    admin,
    {
      id: 'connection',
      tenantId: reader.tenantId,
      gateway,
      accounts: ['123'],
      enabled: true,
      label: 'Synthetic',
      scopes: ['rw_ads'],
      resourceBindings: bindings,
    },
    {accessToken: 'synthetic'},
  );
  store.putDocument(reader.tenantId, 'website_assets', 'connection', {
    groups: groups ?? [
      {kind: 'organizations', complete: true, checkedAt: Date.now(), assets: [attachment('123', '500')]},
    ],
    selected: [],
    lastSync: Date.now(),
  });
  const service = new MirrorService(
    registry,
    store,
    new NativeTransport(async (url, init) => {
      calls.push({url: String(url), method: init.method});
      return Response.json({status: {'com.linkedin.sharingauth.Denied': {}}});
    }),
    undefined,
    {allowWrites: false, requireBeforeState: true, maxBudgetChange: 0},
  );
  return {
    store,
    calls,
    read: owner =>
      service.call(
        gateway,
        {
          action,
          account_id: '123',
          params: {organizational_entity_create_share_authorization_id: key(owner)},
          dry_run: false,
        },
        reader,
      ),
  };
}

test('the account’s own company needs no binding of its own, but the member half is still an administrator’s binding, and the refusal says so', async () => {
  for (const owner of ['urn:li:organization:500', 'urn:li:company:500']) {
    const f = fixture();
    try {
      const r = await f.read(owner);
      assertRefused(r, 'RESOURCE_SCOPE_REQUIRED');
      assert.match(r.error.message, /names this company, so the company needs no binding/);
      assert.match(r.error.message, /cannot read which LinkedIn member this login signs in as/);
      assert.match(r.error.message, /is the override/);
      assert.doesNotMatch(r.error.message, /An administrator must bind/);
      assert.equal(f.calls.length, 0, 'nothing was sent');
    } finally {
      f.store.close();
    }
  }
});

test('another company is refused saying which organization the record names, never another account’s or the member’s other ones', async () => {
  const f = fixture({
    groups: [
      {
        kind: 'organizations',
        complete: true,
        checkedAt: Date.now(),
        assets: [attachment('123', '500'), attachment('999', '700')],
      },
    ],
  });
  try {
    const r = await f.read('urn:li:organization:501');
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED');
    assert.match(r.error.message, /names organization 500, not this company/);
    assert.match(r.error.message, /never reads the other organizations of the member/);
    assert.doesNotMatch(r.error.message, /999|700/);
    assert.equal(f.calls.length, 0);
  } finally {
    f.store.close();
  }
  // An account that has no organization of its own: the record was read and names none.
  const none = fixture({
    groups: [{kind: 'organizations', complete: true, checkedAt: Date.now(), assets: [attachment('999', '700')]}],
  });
  try {
    const r = await none.read('urn:li:organization:700');
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED');
    assert.match(r.error.message, /names no organization/);
    assert.doesNotMatch(r.error.message, /999|700/);
  } finally {
    none.store.close();
  }
  // The record was never read: the refusal says to sync, it does not ask for a binding AMCP could find.
  const unsynced = fixture({groups: []});
  try {
    const r = await unsynced.read('urn:li:organization:500');
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED');
    assert.match(r.error.message, /Sync this LinkedIn login/);
  } finally {
    unsynced.store.close();
  }
});

test('an administrator’s binding of the exact tuple still reads it, whatever the account’s record names', async () => {
  for (const owner of ['urn:li:organization:500', 'urn:li:organization:501']) {
    const f = fixture({
      bindings: [
        {accountId: '123', pathPrefix: '/rest/organizationalEntityCreateShareAuthorizations/' + key(owner)},
      ],
    });
    try {
      const r = await f.read(owner);
      assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
      assert.equal(f.calls.length, 1);
      assert.ok(r.data.data.status['com.linkedin.sharingauth.Denied']);
    } finally {
      f.store.close();
    }
  }
});
