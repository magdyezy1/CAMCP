// r25-auto-fresh (owner 2026-12-01; inventory rows 34 and 36): a selected Google Ads or Microsoft account whose login records no
// route for it (a manager, a parent customer) is given the one the login's stored discovery names, and keeps it, so the
// call no longer asks for a Sync it does not need. No provider read is made for it. Where the stored data lacks the route or
// the parent, the provider's refusal stands, as before. Synthetic IDs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {microsoftScope} from '../dist/src/microsoft-native.js';
import {providerLogin} from '../dist/src/provider-logins.js';
import {loadConfig} from '../dist/server/config.js';
import {createRuntime} from '../dist/server/runtime.js';
import {routeHeal} from '../dist/server/route-heal.js';
import {removeTestDirectory} from '../dist/tests/temp.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const key = Buffer.alloc(32, 75).toString('base64'),
  tenantId = 'route-heal',
  admin = {tenantId, userId: 'owner', role: 'admin'},
  operator = {tenantId, userId: 'operator', role: 'operator'},
  google = 'google_ads_native_action',
  microsoft = 'microsoft_ads_native_action',
  adwords = 'https://www.googleapis.com/auth/adwords';

function fixture({heal = true} = {}) {
  const store = new Store(':memory:', key),
    sent = [];
  if (heal) store.routeHeal = routeHeal(store);
  const transport = new NativeTransport(
    async (input, init) => {
      const url = new URL(String(input)),
        headers = new Headers(init?.headers),
        customer = /\/customers\/(\d+)\/googleAds:search$/.exec(url.pathname);
      sent.push({
        path: url.pathname,
        login: headers.get('login-customer-id'),
        customer: headers.get('CustomerId'),
        account: headers.get('CustomerAccountId'),
      });
      if (customer)
        return Response.json({results: [{customer: {id: customer[1], currencyCode: 'USD', timeZone: 'UTC'}}]});
      // Microsoft's account read names the account it was asked for.
      const asked = JSON.parse(String(init?.body ?? '{}')).AccountId;
      return Response.json({Account: {Id: Number(asked ?? 123), CurrencyCode: 'USD', TimeZone: 'UTC'}});
    },
    async () => {},
  );
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: false,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const login = (id, gateway, accounts, extra = {}) =>
    store.putConnection(
      admin,
      {id, tenantId, gateway, accounts, enabled: true, label: id, scopes: [adwords, microsoftScope], ...extra},
      {accessToken: 'synthetic-' + id, developerToken: 'synthetic-developer'},
    );
  /** The accounts the login's discovery listed, as the website stores them. */
  const discovered = (id, assets) =>
    store.putDocument(tenantId, 'website_assets', id, {
      groups: [
        {
          kind: 'ad_accounts',
          complete: true,
          checkedAt: Date.now(),
          assets: assets.map(a => ({kind: 'ad_accounts', name: 'Account ' + a.id, source: 'vendor', ...a})),
        },
      ],
      selected: [],
      lastSync: Date.now(),
    });
  const stored = id => store.listConnections(tenantId).find(c => c.id === id);
  const readiness = async (id, account) => {
    const r = await service.call(
      'amcp_workspace',
      {action: 'check', connection_id: id, account_id: account, live: true},
      admin,
    );
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 800));
    return r.data.checks.find(c => c.key === 'provider_read');
  };
  const audited = () =>
    store
      .audit(tenantId, 1000)
      .map(r => JSON.parse(r.event))
      .filter(e => e.event === 'connection_route_healed');
  return {store, sent, service, login, discovered, stored, readiness, audited, close: () => store.close()};
}

test('Google Ads: a selected account with no recorded manager route is given the one its login’s discovery names, and the call goes through', async () => {
  const f = fixture();
  try {
    f.login('g', google, ['101', '201', '301'], {accountLoginCustomers: {101: '100'}});
    f.discovered('g', [
      {id: '101', loginCustomerId: '100'},
      {id: '201', loginCustomerId: '200'},
      {id: '301', loginCustomerId: '300'},
    ]);
    // What the login has observed of its accounts (the ownership a write is proved by) before the heal.
    f.store.rememberResource(f.stored('g'), '101', 'campaigns/9');
    assert.equal(f.store.ownsResource(f.stored('g'), '101', 'campaigns/9'), true);
    const read = await f.readiness('g', '201');
    assert.equal(read.status, 'passed', JSON.stringify(read));
    // One request, the account's own read, sent through the manager the discovery recorded: nothing was read to find it.
    assert.deepEqual(
      f.sent.map(s => [s.path.match(/customers\/(\d+)/)[1], s.login]),
      [['201', '200']],
    );
    // The heal writes the login as a selection does: the observations are read again, once (the safe direction).
    assert.equal(f.store.ownsResource(f.stored('g'), '101', 'campaigns/9'), false);
    // Kept, for that account only; the route the login had stays, and the selection is exactly what it was.
    assert.deepEqual(f.stored('g').accountLoginCustomers, {101: '100', 201: '200'});
    assert.equal(f.stored('g').enabled, true);
    assert.deepEqual(f.stored('g').accounts, ['101', '201', '301']);
    assert.equal(f.audited().length, 1);
    assert.equal(f.audited()[0].account_id, '201');
    // Another account heals on its own call; one already healed needs no second write and no second audit.
    await f.readiness('g', '301');
    assert.equal(f.sent.at(-1).login, '300');
    assert.deepEqual(f.stored('g').accountLoginCustomers, {101: '100', 201: '200', 301: '300'});
    assert.equal(f.audited().length, 2);
    // A call that heals nothing leaves what was observed after the heal standing.
    f.store.rememberResource(f.stored('g'), '101', 'campaigns/9');
    await f.readiness('g', '301');
    await f.readiness('g', '201');
    assert.equal(f.audited().length, 2);
    assert.equal(f.store.ownsResource(f.stored('g'), '101', 'campaigns/9'), true);
  } finally {
    f.close();
  }
});

test('Google Ads: the same call is still refused, with nothing sent, where the stored discovery names no manager for the account', async () => {
  const f = fixture();
  try {
    f.login('g', google, ['101', '201'], {accountLoginCustomers: {101: '100'}});
    // 201 is in the list, but its row names no manager; the stored row of a hand-configured account is no discovery either.
    f.discovered('g', [{id: '101', loginCustomerId: '100'}, {id: '201'}]);
    const read = await f.readiness('g', '201');
    assert.equal(read.status, 'blocked');
    assert.equal(read.code, 'GOOGLE_LOGIN_CUSTOMER_UNMAPPED');
    assert.equal(f.sent.length, 0);
    assert.deepEqual(f.stored('g').accountLoginCustomers, {101: '100'});
    f.discovered('g', [
      {id: '101', loginCustomerId: '100'},
      {id: '201', loginCustomerId: '200', source: 'configured_binding'},
    ]);
    assert.equal((await f.readiness('g', '201')).code, 'GOOGLE_LOGIN_CUSTOMER_UNMAPPED');
    // No stored discovery at all: the same refusal.
    f.store.deleteDocument(tenantId, 'website_assets', 'g');
    assert.equal((await f.readiness('g', '201')).code, 'GOOGLE_LOGIN_CUSTOMER_UNMAPPED');
    assert.equal(f.sent.length, 0);
    assert.equal(f.audited().length, 0);
  } finally {
    f.close();
  }
});

test('Google Ads: without the heal the same account is refused (the heal is what changed it), and a route already recorded is never replaced', async () => {
  const plain = fixture({heal: false});
  try {
    plain.login('g', google, ['101', '201'], {accountLoginCustomers: {101: '100'}});
    plain.discovered('g', [
      {id: '101', loginCustomerId: '100'},
      {id: '201', loginCustomerId: '200'},
    ]);
    assert.equal((await plain.readiness('g', '201')).code, 'GOOGLE_LOGIN_CUSTOMER_UNMAPPED');
  } finally {
    plain.close();
  }
  const f = fixture();
  try {
    f.login('g', google, ['101', '201'], {accountLoginCustomers: {101: '100'}});
    // The stored discovery now says another manager for 101: its recorded route is a selection's, and stays.
    f.discovered('g', [
      {id: '101', loginCustomerId: '999'},
      {id: '201', loginCustomerId: '200'},
    ]);
    await f.readiness('g', '101');
    assert.equal(f.sent.at(-1).login, '100');
    assert.deepEqual(f.stored('g').accountLoginCustomers, {101: '100'});
    assert.equal(f.audited().length, 0);
  } finally {
    f.close();
  }
});

test('Google Ads: a member limited to one account has it healed on the login as the workspace stores it, which keeps every account', async () => {
  const f = fixture();
  try {
    f.login('g', google, ['101', '201'], {accountLoginCustomers: {}});
    f.discovered('g', [
      {id: '101', loginCustomerId: '100'},
      {id: '201', loginCustomerId: '200'},
    ]);
    const set = saveAccessSet(f.store, admin, {
      name: 'Client 201',
      bindings: [{gateway: google, connection_id: 'g', account_id: '201'}],
    });
    const member = {tenantId, userId: 'member', role: 'operator', accessSetId: set.id};
    const r = await f.service.call(
      'amcp_workspace',
      {action: 'check', connection_id: 'g', account_id: '201', live: true},
      member,
    );
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 800));
    assert.equal(r.data.checks.find(c => c.key === 'provider_read').status, 'passed');
    assert.equal(f.sent.at(-1).login, '200');
    // The login as the workspace stores it keeps both accounts (the narrowed view was never saved back); only 201 got its route.
    assert.deepEqual(f.stored('g').accounts, ['101', '201']);
    assert.deepEqual(f.stored('g').accountLoginCustomers, {201: '200'});
    // What the member got back names their account only.
    const seen = f.store.resolveConnection(member, google, '201', 'g');
    assert.deepEqual(seen.accounts, ['201']);
    assert.deepEqual(seen.accountLoginCustomers, {201: '200'});
  } finally {
    f.close();
  }
});

test('Microsoft: a selected account with no recorded parent customer gets the one its discovery named, and the request carries it', async () => {
  const f = fixture();
  try {
    f.login('ms', microsoft, ['123', '456'], {accountCustomers: {}});
    f.discovered('ms', [
      {id: '123', parentId: '900'},
      {id: '456', parentId: '901'},
    ]);
    await f.service.call(microsoft, {action: 'GetAccount', account_id: '123'}, operator);
    assert.equal(f.sent.length, 1);
    assert.deepEqual([f.sent[0].customer, f.sent[0].account], ['900', '123']);
    assert.deepEqual(f.stored('ms').accountCustomers, {123: '900'});
    assert.equal(f.audited().length, 1);
    // A login that never recorded any (an older one) is healed the same way.
    f.login('old', microsoft, ['123']);
    f.discovered('old', [{id: '123', parentId: '902'}]);
    assert.equal(f.stored('old').accountCustomers, undefined);
    await f.service.call(microsoft, {action: 'GetAccount', account_id: '123', connection_id: 'old'}, operator);
    assert.equal(f.sent.at(-1).customer, '902');
    assert.deepEqual(f.stored('old').accountCustomers, {123: '902'});
  } finally {
    f.close();
  }
});

test('Microsoft: still refused, nothing sent, where the stored discovery names no parent for the account, or one that is not an identifier', async () => {
  const f = fixture();
  try {
    f.login('ms', microsoft, ['123', '456', '789', '654'], {accountCustomers: {}});
    f.discovered('ms', [
      // 456 is not in the stored list at all; 789's parent is no customer ID; 654 was configured by hand.
      {id: '123', parentId: '900'},
      {id: '789', parentId: 'not-a-customer'},
      {id: '654', parentId: '903', source: 'configured_binding'},
    ]);
    for (const account of ['456', '789', '654'])
      assertRefused(
        await f.service.call(microsoft, {action: 'GetAccount', account_id: account}, operator),
        'MICROSOFT_CUSTOMER_REQUIRED',
      );
    assert.equal(f.sent.length, 0);
    assert.deepEqual(f.stored('ms').accountCustomers, {});
    // A good account of the same login is healed on its own call; the bad ones stay refused after it.
    await f.service.call(microsoft, {action: 'GetAccount', account_id: '123'}, operator);
    assert.deepEqual(f.stored('ms').accountCustomers, {123: '900'});
    assertRefused(
      await f.service.call(microsoft, {action: 'GetAccount', account_id: '789'}, operator),
      'MICROSOFT_CUSTOMER_REQUIRED',
    );
    assert.equal(f.sent.length, 1);
  } finally {
    f.close();
  }
});

test('Microsoft: a readiness check authorizes the login the store resolves, so an unrouted account is healed there, and still refused where nothing is stored', async () => {
  const f = fixture();
  try {
    f.login('ms', microsoft, ['123', '456'], {accountCustomers: {}});
    f.discovered('ms', [{id: '123', parentId: '900'}]);
    const read = await f.readiness('ms', '123');
    assert.equal(read.status, 'passed', JSON.stringify(read));
    assert.deepEqual([f.sent.at(-1).customer, f.sent.at(-1).account], ['900', '123']);
    assert.deepEqual(f.stored('ms').accountCustomers, {123: '900'});
    // Nothing is stored for 456: the same refusal as before, with nothing sent.
    const sent = f.sent.length,
      refused = await f.readiness('ms', '456');
    assert.equal(refused.status, 'blocked');
    assert.equal(refused.code, 'MICROSOFT_CUSTOMER_REQUIRED');
    assert.equal(f.sent.length, sent);
  } finally {
    f.close();
  }
});

test('the heal reads each route with the provider’s own login step, and every entry point installs it', () => {
  // The heal is the function a selection and a sync use, so the three can never disagree about what a route is.
  const assets = [
    {id: '1', kind: 'ad_accounts', name: 'a', loginCustomerId: '10', parentId: '20', source: 'vendor'},
    {id: '2', kind: 'ad_accounts', name: 'b', source: 'vendor'},
  ];
  assert.deepEqual(providerLogin(google).routes(assets, ['1', '2']), {1: '10'});
  assert.deepEqual(providerLogin(microsoft).routes(assets, ['1']), {1: '20'});
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'amcp-route-heal-'));
  let runtime;
  try {
    runtime = createRuntime(
      loadConfig({MIRROR_MASTER_KEY: key, MIRROR_DB: path.join(directory, 'm.sqlite')}, 'stdio'),
      {
        log: () => {},
      },
    );
    assert.equal(typeof runtime.store.routeHeal, 'function');
    runtime.store.putConnection(
      admin,
      {id: 'ms', tenantId, gateway: microsoft, accounts: ['123'], enabled: true, label: 'ms', scopes: [microsoftScope]},
      {accessToken: 'synthetic', developerToken: 'synthetic'},
    );
    runtime.store.putDocument(tenantId, 'website_assets', 'ms', {
      groups: [
        {
          kind: 'ad_accounts',
          complete: true,
          checkedAt: 1,
          assets: [{id: '123', kind: 'ad_accounts', name: 'a', parentId: '900', source: 'vendor'}],
        },
      ],
      selected: [],
      lastSync: 1,
    });
    assert.deepEqual(runtime.store.resolveConnection(operator, microsoft, '123').accountCustomers, {123: '900'});
  } finally {
    runtime?.store.close();
    removeTestDirectory(directory, 'amcp-route-heal-');
  }
});
