// R2.5 M15 (r25-m15-merchant-reads): Google Merchant Center, read only. These tests drive AMCP's own gateway
// google_merchant_native_action against a synthetic Merchant API (no network): the website platform and its OAuth client, the
// discovery that lists accounts and sub-accounts for the person to select, every one of the 58 read actions sent once to its
// versioned route (the report query with its body), the account scope that refuses another account's resource before any
// request, the refusal of every write and generative action at every entry (MERCHANT_WRITES_NOT_ENABLED, never a request),
// the listing of the 136 actions, the v1alpha allow-list answer, and the personal data scrub of every read page.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Store} from '../src/store.js';
import {Registry} from '../src/catalog.js';
import {MirrorService} from '../src/service.js';
import {NativeTransport} from '../src/transport.js';
import {actionContracts} from '../src/action-contracts.js';
import {errorRemedy, MirrorError} from '../src/errors.js';
import {appClient} from '../src/app-credentials.js';
import {AssetDiscovery} from '../server/asset-discovery.js';
import {platforms} from '../server/platform-oauth.js';
import {
  checkMerchantMethods,
  merchantAction,
  merchantActions,
  merchantGateway,
  merchantMethod,
  merchantMethods,
  merchantOrigin,
  type MerchantMethod,
  type MerchantParameter,
} from '../src/google-merchant-actions.js';
import {merchantFilled, merchantShape} from '../src/google-merchant-native.js';
import {merchantReportExample} from '../src/google-merchant-adapter.js';
import {merchantReadPage} from '../src/google-merchant-read-page.js';
import {assertRefused} from './helpers/assert-refused.js';
import type {Actor, CompiledRequest, JsonObject} from '../src/types.js';

const gateway = merchantGateway,
  scope = 'https://www.googleapis.com/auth/content',
  key = Buffer.alloc(32, 15).toString('base64'),
  login = 'b7a6c1f0-5d1e-4a39-9f3c-2f6d4e8a1c57',
  admin: Actor = {tenantId: 'merchant', userId: 'admin', role: 'admin'},
  operator: Actor = {...admin, role: 'operator'},
  token = 'synthetic-merchant-token';

interface Sent {
  method: string;
  url: URL;
  body?: JsonObject;
  authorization: string | null;
}
type Reply = (sent: Sent, count: number) => Response | Promise<Response>;
const empty: Reply = () => Response.json({});

/**
 * A synthetic Merchant Center login bound to two accounts (123 and its sub-account 456; 789 was discovered and not
 * selected), the requests its provider received, and the calls a client makes: the gateway itself and amcp_write.
 */
function world(reply: Reply = empty, options: {allowWrites?: boolean; writeAccounts?: string[]} = {}) {
  const store = new Store(':memory:', key),
    requests: Sent[] = [];
  store.putConnection(
    admin,
    {
      id: login,
      tenantId: admin.tenantId,
      label: 'Synthetic Merchant',
      gateway,
      accounts: ['123', '456'],
      writeAccounts: options.writeAccounts ?? [],
      scopes: [scope],
      enabled: true,
    },
    {accessToken: token},
  );
  store.putDocument(admin.tenantId, 'website_assets', login, {
    groups: [
      {
        kind: 'merchant_accounts',
        assets: [
          {
            id: '123',
            kind: 'merchant_accounts',
            name: 'Synthetic aggregator',
            timezone: 'Africa/Cairo',
            source: 'vendor',
          },
          {id: '456', kind: 'merchant_accounts', name: 'Synthetic sub-account', parentId: '123', source: 'vendor'},
          {id: '789', kind: 'merchant_accounts', name: 'Synthetic unselected', parentId: '123', source: 'vendor'},
        ],
        complete: true,
        checkedAt: Date.now(),
      },
    ],
    selected: ['merchant_accounts:123', 'merchant_accounts:456'],
    lastSync: Date.now(),
  });
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (url, init) => {
      const sent: Sent = {
        method: String(init?.method ?? 'GET'),
        url: new URL(String(url)),
        ...(init?.body ? {body: JSON.parse(String(init.body)) as JsonObject} : {}),
        authorization: new Headers(init?.headers).get('authorization'),
      };
      requests.push(sent);
      return reply(sent, requests.length);
    }),
    undefined,
    {allowWrites: options.allowWrites === true, requireBeforeState: true},
  );
  return {
    store,
    service,
    requests,
    call: (input: JsonObject, actor: Actor = operator) => service.call(gateway, input, actor),
    write: (action: string, args: JsonObject) =>
      service.call('amcp_write', {action, gateway, arguments: args}, operator),
    workspace: (operation: string, args: JsonObject) =>
      service.call('amcp_platform_workspace', {operation, arguments: args}, operator),
  };
}
type World = ReturnType<typeof world>;
async function inWorld(body: (w: World) => Promise<void>, reply?: Reply, options?: Parameters<typeof world>[1]) {
  const w = world(reply, options);
  try {
    await body(w);
  } finally {
    w.store.close();
  }
}
/** A refusal with the code, no request sent, and the label of the case in the failure. */
function refusedAs(label: string, result: unknown, code: string, w: World) {
  try {
    assertRefused(result, code, {writes: () => w.requests.length});
  } catch (e) {
    throw new Error(label + ': ' + (e as Error).message, {cause: e});
  }
}

const lastValue = (values: readonly string[] | undefined) => values?.[values.length - 1];
/** A name that satisfies a path parameter's documented pattern, with the account where the name starts with accounts/. */
function sampleName(p: MerchantParameter, account: string): string {
  const shape = merchantShape(p.pattern);
  let n = 0;
  return shape.replace(/\{id\}/g, () => (n++ === 0 && shape.startsWith('accounts/') ? account : 'x' + n));
}
function sampleQuery(m: MerchantMethod, account: string): JsonObject {
  return Object.fromEntries(
    m.parameters
      .filter(p => p.location === 'query' && p.required)
      .map((p): [string, unknown] => [
        p.name,
        p.values
          ? lastValue(p.values)
          : p.name === 'targetAccount'
            ? account
            : p.type === 'integer'
              ? 1
              : p.type === 'boolean'
                ? true
                : 'x',
      ]),
  );
}
function samplePayload(m: MerchantMethod): JsonObject {
  return Object.fromEntries(
    (m.body?.fields ?? [])
      .filter(f => f.required)
      .map((f): [string, unknown] => [f.name, f.values ? lastValue(f.values) : f.type === 'integer' ? 1 : 'x']),
  );
}
/** A call of the action as a client makes it: account_id fills the account-only names; the other names are given. */
function callFor(m: MerchantMethod, account = '123'): JsonObject {
  const path = Object.fromEntries(
      m.parameters.filter(p => p.location === 'path' && !merchantFilled(p)).map(p => [p.name, sampleName(p, account)]),
    ),
    query = sampleQuery(m, account),
    payload = samplePayload(m);
  return {
    action: m.name,
    account_id: account,
    ...(Object.keys(path).length ? {path_params: path} : {}),
    ...(Object.keys(query).length ? {query} : {}),
    ...(Object.keys(payload).length ? {payload} : {}),
  };
}
/** The path the action must take, worked out from its template and the same names (not from AMCP's compiler). */
function routeOf(m: MerchantMethod, account = '123'): string {
  const values = Object.fromEntries(
    m.parameters.filter(p => p.location === 'path').map(p => [p.name, sampleName(p, account)]),
  );
  return m.template.replace(/\{\+?([^{}]+)\}/g, (_all, name: string) => values[name] as string);
}

const methods = merchantMethods(),
  reads = methods.filter(m => m.kind === 'read'),
  discovery = methods.filter(m => m.kind === 'discovery'),
  refusedWrites = methods.filter(m => m.kind === 'write' || m.kind === 'generative');

test('Google Merchant Center is a website platform on the shared Google client, with one scope, and reads only', () => {
  const p = platforms.find(x => x.id === 'google_merchant')!,
    gsc = platforms.find(x => x.id === 'gsc')!;
  assert.deepEqual(
    {
      name: p.name,
      kind: p.kind,
      logo: p.logo,
      gateway: p.gateway,
      env: p.env,
      pkce: p.pkce,
      assetKinds: p.assetKinds,
      selectionKind: p.selectionKind,
      reviewedWrites: p.reviewedWrites,
      scopes: p.scopes,
    },
    {
      name: 'Google Merchant Center',
      kind: 'Shopping product data',
      logo: '▤',
      gateway,
      env: 'MERCHANT',
      pkce: true,
      assetKinds: ['merchant_accounts'],
      selectionKind: 'merchant_accounts',
      reviewedWrites: false,
      scopes: [scope],
    },
  );
  // Google's one OAuth client and endpoints serve it, as they serve Search Console.
  assert.equal(p.authorize, gsc.authorize);
  assert.equal(p.token, gsc.token);
  const shared = {AMCP_GOOGLE_CLIENT_ID: 'shared-id', AMCP_GOOGLE_CLIENT_SECRET: 'shared-secret'};
  assert.deepEqual(appClient('MERCHANT', shared), {clientId: 'shared-id', clientSecret: 'shared-secret'});
  // The deployment may give it a client of its own, and no approval flag decides which one serves it (Business Profile has one).
  assert.deepEqual(
    appClient('MERCHANT', {...shared, AMCP_MERCHANT_CLIENT_ID: 'own-id', AMCP_MERCHANT_CLIENT_SECRET: 'own-secret'}),
    {clientId: 'own-id', clientSecret: 'own-secret'},
  );
  assert.deepEqual(appClient('GBP', shared), {clientId: undefined, clientSecret: undefined});
});

test('the 136 actions come from the 14 pinned documents: 58 reads, 3 discovery-only, 71 writes and 4 generative', () => {
  assert.equal(methods.length, 136);
  assert.deepEqual(
    ['read', 'discovery', 'write', 'generative'].map(kind => methods.filter(m => m.kind === kind).length),
    [58, 3, 71, 4],
  );
  const count = (method: string) => methods.filter(m => m.method === method).length;
  assert.deepEqual([count('GET'), count('POST'), count('PATCH'), count('DELETE')], [58, 47, 17, 14]);
  // 55 GET and 3 POST reads; no PATCH or DELETE reads anything.
  assert.deepEqual(
    reads
      .filter(m => m.method !== 'GET')
      .map(m => m.id)
      .sort(),
    ['accounts.reports.search', 'issueresolution.renderaccountissues', 'issueresolution.renderproductissues'],
  );
  assert.equal(reads.filter(m => m.method === 'GET').length, 55);
  assert.ok(methods.filter(m => m.method === 'PATCH' || m.method === 'DELETE').every(m => m.kind === 'write'));
  assert.deepEqual(discovery.map(m => m.id).sort(), [
    'accounts.developerRegistration.getAccountForGcpRegistration',
    'accounts.list',
    'accounts.listSubaccounts',
  ]);
  assert.ok(discovery.every(m => m.method === 'GET'));
  assert.ok(methods.filter(m => m.api === 'productstudio').every(m => m.kind === 'generative' && m.method === 'POST'));
  // 12 stable sub-APIs and the two alpha ones: 14 documents, each method under its own sub-API and version.
  assert.deepEqual([...new Set(methods.map(m => m.api + '/' + m.version))].sort(), [
    'accounts/v1',
    'conversions/v1',
    'datasources/v1',
    'inventories/v1',
    'issueresolution/v1',
    'lfp/v1',
    'notifications/v1',
    'ordertracking/v1',
    'products/v1',
    'productstudio/v1alpha',
    'promotions/v1',
    'quota/v1',
    'reports/v1',
    'reviews/v1alpha',
  ]);
  for (const m of methods) {
    assert.equal(m.name, m.id.replaceAll('.', '_'), m.id);
    assert.ok(m.template.startsWith('/' + m.api + '/' + m.version + '/'), m.id);
    const action = merchantAction(m);
    assert.equal(action.gateway, gateway);
    assert.equal(action.path, merchantOrigin + m.template);
    assert.equal(action.read_only, m.kind === 'read' || m.kind === 'discovery', m.id);
    assert.equal(action.raw.request, m.body?.schema, m.id);
    assert.equal(merchantMethod(m.name), m);
  }
  assert.equal(merchantActions().length, 136);
  assert.equal(merchantMethod('LIST_ACTIONS'), undefined);
  assert.equal(merchantMethod(undefined), undefined);
});

test('two actions of one name, or a classified id the documents lack, stop the load', () => {
  const first = methods[0]!;
  assert.doesNotThrow(() => checkMerchantMethods(methods));
  assert.throws(
    () => checkMerchantMethods([...methods, {...first, id: 'other.method'}]),
    new Error('Two Merchant methods are named ' + first.name + '.'),
  );
  assert.throws(
    () => checkMerchantMethods(methods.filter(m => m.id !== 'accounts.listSubaccounts')),
    new Error('No Merchant GET method accounts.listSubaccounts.'),
  );
  assert.throws(
    () => checkMerchantMethods(methods.filter(m => m.id !== 'accounts.reports.search')),
    new Error('No Merchant POST method accounts.reports.search.'),
  );
});

test('the contract ledger runs the 58 reads, blocks the 75 writes and generative actions, and leaves discovery unqualified', () => {
  const rows = actionContracts(new Registry()).filter(r => r.gateway === gateway),
    statusOf = (kind: string) => [
      ...new Set(rows.filter(r => merchantMethod(r.action)?.kind === kind).map(r => r.status)),
    ];
  assert.equal(rows.length, 136);
  assert.deepEqual(statusOf('read'), ['native_read']);
  assert.deepEqual(statusOf('write'), ['blocked_write']);
  assert.deepEqual(statusOf('generative'), ['blocked_write']);
  assert.deepEqual(statusOf('discovery'), ['unqualified_read']);
  assert.equal(rows.filter(r => r.status === 'native_read').length, 58);
  assert.equal(rows.filter(r => r.status === 'blocked_write').length, 75);
  assert.equal(rows.filter(r => r.status === 'unqualified_read').length, 3);
  assert.ok(rows.every(r => r.live_qualification === 'unverified' && r.origin === merchantOrigin));
  assert.ok(rows.find(r => r.action === 'accounts_reports_search')!.tests.includes('tests/google-merchant.test.ts'));
});

test('every read action is sent once to its own versioned route, with its query and its body', async () => {
  assert.equal(reads.length, 58);
  await inWorld(async w => {
    for (const m of reads) {
      const before = w.requests.length,
        result = await w.call(callFor(m));
      assert.equal(result.success, true, m.name + ': ' + JSON.stringify(result).slice(0, 400));
      assert.equal(w.requests.length, before + 1, m.name + ' sends one request');
      const sent = w.requests[before]!;
      assert.equal(sent.method, m.method, m.name);
      assert.equal(sent.url.origin, merchantOrigin, m.name);
      assert.equal(sent.url.pathname, routeOf(m), m.name);
      assert.ok(sent.url.pathname.startsWith('/' + m.api + '/' + m.version + '/'), m.name);
      assert.deepEqual(
        Object.fromEntries(sent.url.searchParams),
        Object.fromEntries(Object.entries(sampleQuery(m, '123')).map(([k, v]) => [k, String(v)])),
        m.name,
      );
      assert.deepEqual(sent.body, m.body ? samplePayload(m) : undefined, m.name);
      assert.equal(sent.authorization, 'Bearer ' + token, m.name);
    }
    assert.equal(w.requests.length, reads.length);
    // One read of each sub-API at least, the two alpha ones on their v1alpha routes.
    assert.deepEqual([...new Set(w.requests.map(r => r.url.pathname.split('/').slice(1, 3).join('/')))].sort(), [
      'accounts/v1',
      'conversions/v1',
      'datasources/v1',
      'inventories/v1',
      'issueresolution/v1',
      'lfp/v1',
      'notifications/v1',
      'products/v1',
      'promotions/v1',
      'quota/v1',
      'reports/v1',
      'reviews/v1alpha',
    ]);
  });
});

test('a read of a sub-account is made for that account, with its own number in the route', async () => {
  await inWorld(async w => {
    const result = await w.call({action: 'accounts_products_list', account_id: '456', query: {pageSize: 10}});
    assert.equal(result.success, true, JSON.stringify(result));
    assert.equal(w.requests[0]!.url.pathname, '/products/v1/accounts/456/products');
    assert.equal(w.requests[0]!.url.search, '?pageSize=10');
    // The global terms of service reads name no account: the route is their scope.
    const terms = await w.call({
      action: 'termsOfService_retrieveLatest',
      account_id: '123',
      query: {kind: 'MERCHANT_CENTER', regionCode: 'US'},
    });
    assert.equal(terms.success, true, JSON.stringify(terms));
    assert.equal(w.requests[1]!.url.pathname, '/accounts/v1/termsOfService:retrieveLatest');
  });
});

test('accounts_reports_search posts its query as the body, and refuses a body Google would not take', async () => {
  await inWorld(async w => {
    const refused = async (payload: unknown, label: string) =>
      refusedAs(
        label,
        await w.call({action: 'accounts_reports_search', account_id: '123', payload}),
        'INVALID_MERCHANT_REQUEST',
        w,
      );
    await refused({}, 'no query');
    await refused({query: ''}, 'empty query');
    await refused({query: 'x'.repeat(20001)}, 'a query over 20000 characters');
    await refused({query: 7}, 'a query that is no text');
    await refused({query: 'SELECT id FROM product_view', pageSize: 0}, 'a page size of 0');
    await refused({query: 'SELECT id FROM product_view', pageSize: '10'}, 'a page size that is text');
    await refused({query: 'SELECT id FROM product_view', extra: 1}, 'a field the request does not have');
    assert.equal(w.requests.length, 0);
    const result = await w.call({...structuredClone(merchantReportExample), account_id: '123'});
    assert.equal(result.success, true, JSON.stringify(result));
    const sent = w.requests[0]!;
    assert.deepEqual(
      [sent.method, sent.url.pathname, sent.url.search, sent.body],
      ['POST', '/reports/v1/accounts/123/reports:search', '', merchantReportExample.payload],
    );
  });
});

test('the worked report query selects fields the pinned ProductView has, filtered by a documented status', () => {
  const doc = JSON.parse(fs.readFileSync('.mirror/VENDOR/merchant-reports-v1.json', 'utf8')).document,
    view = doc.schemas.ProductView.properties as Record<string, {enum?: string[]}>,
    query = merchantReportExample.payload.query,
    parsed = /^SELECT (.+) FROM product_view WHERE (\w+) = '(\w+)'$/.exec(query),
    camel = (s: string) => s.replace(/_([a-z])/g, (_all, c: string) => c.toUpperCase());
  assert.ok(parsed, query);
  const selected = parsed[1]!.split(',').map(s => s.trim());
  for (const field of [...selected, parsed[2]!]) assert.ok(camel(field) in view, field + ' is not a ProductView field');
  assert.ok(selected.includes('id'), 'product_view requires id in its SELECT clause');
  assert.ok(view[camel(parsed[2]!)]!.enum?.includes(parsed[3]!), parsed[3] + ' is not a documented status');
  for (const field of Object.keys(merchantReportExample.payload))
    assert.ok(field in doc.schemas.SearchRequest.properties, field + ' is not a SearchRequest field');
  assert.equal(merchantReportExample.action, 'accounts_reports_search');
  // The placeholder account is no one's: it is never an ID a deployment could hold.
  assert.equal(merchantReportExample.account_id, '1234567890');
});

test('another account is refused before any request: its path, its target, a name inside a query, and an unbound account', async () => {
  await inWorld(async w => {
    const call = (input: JsonObject) => w.call({action: 'accounts_products_list', account_id: '123', ...input});
    // 456 is bound too, but as its own account: a call for 123 never reaches it.
    refusedAs('a bound sub-account', await call({path_params: {parent: 'accounts/456'}}), 'ACCOUNT_SCOPE_MISMATCH', w);
    refusedAs(
      'an unselected account',
      await call({path_params: {parent: 'accounts/789'}}),
      'ACCOUNT_SCOPE_MISMATCH',
      w,
    );
    refusedAs(
      'an account of no one here',
      await call({path_params: {parent: 'accounts/999'}}),
      'ACCOUNT_SCOPE_MISMATCH',
      w,
    );
    refusedAs(
      'a product of another account',
      await w.call({
        action: 'accounts_products_get',
        account_id: '123',
        path_params: {name: 'accounts/456/products/a'},
      }),
      'ACCOUNT_SCOPE_MISMATCH',
      w,
    );
    refusedAs(
      'the target account of an LFP store list',
      await w.call({action: 'accounts_lfpStores_list', account_id: '123', query: {targetAccount: '456'}}),
      'ACCOUNT_SCOPE_MISMATCH',
      w,
    );
    refusedAs(
      'another account named inside a report query',
      await w.call({
        action: 'accounts_reports_search',
        account_id: '123',
        payload: {query: "SELECT id FROM product_view WHERE id = 'accounts/456'"},
      }),
      'ACCOUNT_SCOPE_MISMATCH',
      w,
    );
    refusedAs('an account the login does not hold', await call({account_id: '999'}), 'CONNECTION_REQUIRED', w);
    refusedAs(
      'no account at all',
      await w.call({action: 'accounts_products_list', path_params: {parent: 'accounts/123'}}),
      'ACCOUNT_REQUIRED',
      w,
    );
    assert.equal(w.requests.length, 0);
    // The same calls for the account itself are the reads that pass.
    for (const [account, input] of [
      ['123', {action: 'accounts_products_list', path_params: {parent: 'accounts/123'}}],
      ['456', {action: 'accounts_products_list'}],
      ['123', {action: 'accounts_lfpStores_list', query: {targetAccount: '123'}}],
    ] as const)
      assert.equal((await w.call({...input, account_id: account})).success, true, JSON.stringify(input));
    assert.equal(w.requests.length, 3);
  });
});

test('a resource name that is not one of the documented shape, or holds a dot, an encoding or a query, is refused unsent', async () => {
  await inWorld(async w => {
    const product = (name: unknown) =>
      w.call({action: 'accounts_products_get', account_id: '123', path_params: {name}});
    for (const [label, name] of [
      ['a name of another shape', 'products/a'],
      ['a name with a segment too many', 'accounts/123/products/a/b'],
      ['a dot segment', 'accounts/123/products/..'],
      ['an encoded slash', 'accounts/123/products/a%2Fb'],
      ['a query mark', 'accounts/123/products/a?x=1'],
      ['a fragment mark', 'accounts/123/products/a#x'],
      ['a backslash', 'accounts/123/products/a\\b'],
      ['a control character', 'accounts/123/products/a\u0000b'],
      ['a name that is no text', 7],
      ['a name over 1024 characters', 'accounts/123/products/' + 'a'.repeat(1024)],
    ] as const)
      refusedAs(label, await product(name), 'INVALID_MERCHANT_REQUEST', w);
    refusedAs(
      'a missing name',
      await w.call({action: 'accounts_products_get', account_id: '123'}),
      'INVALID_MERCHANT_REQUEST',
      w,
    );
    refusedAs(
      'an unknown query parameter',
      await w.call({action: 'accounts_products_list', account_id: '123', query: {evil: 'x'}}),
      'INVALID_MERCHANT_REQUEST',
      w,
    );
    refusedAs(
      'a credential given as a parameter',
      await w.call({action: 'accounts_products_list', account_id: '123', query: {access_token: 'x'}}),
      'INVALID_MERCHANT_REQUEST',
      w,
    );
    refusedAs(
      'a page size that is text',
      await w.call({action: 'accounts_products_list', account_id: '123', query: {pageSize: '10'}}),
      'INVALID_MERCHANT_REQUEST',
      w,
    );
    refusedAs(
      'a payload on a read that takes none',
      await w.call({action: 'accounts_products_list', account_id: '123', payload: {a: 1}}),
      'INVALID_MERCHANT_REQUEST',
      w,
    );
    refusedAs(
      'a value outside a documented list',
      await w.call({
        action: 'termsOfService_retrieveLatest',
        account_id: '123',
        query: {kind: 'NOPE', regionCode: 'US'},
      }),
      'INVALID_MERCHANT_REQUEST',
      w,
    );
    refusedAs(
      'a required query parameter left out',
      await w.call({action: 'termsOfService_retrieveLatest', account_id: '123', query: {regionCode: 'US'}}),
      'INVALID_MERCHANT_REQUEST',
      w,
    );
    refusedAs(
      'a listing control on an action call',
      await w.call({action: 'accounts_products_list', account_id: '123', limit: 5}),
      'INVALID_MERCHANT_REQUEST',
      w,
    );
    refusedAs(
      'a dry run, which no read has',
      await w.call({action: 'accounts_products_list', account_id: '123', dry_run: true}),
      'INVALID_ARGUMENT',
      w,
    );
    refusedAs(
      'an account number that is no number',
      await w.call({action: 'accounts_products_list', account_id: '12x'}),
      'INVALID_ARGUMENT',
      w,
    );
    assert.equal(w.requests.length, 0);
  });
});

test('an action that is not one of the 136 is refused with the names nearest to it', async () => {
  await inWorld(async w => {
    const result = await w.call({action: 'accounts_products_delete', account_id: '123'});
    assertRefused(result, 'UNKNOWN_ACTION', {writes: () => w.requests.length});
    const details = (result as {error: {details: JsonObject}}).error.details;
    assert.equal(details.gateway, gateway);
    assert.equal(details.list_call.tool, gateway);
    assert.equal(details.list_call.arguments.action, 'LIST_ACTIONS');
  });
});

test('every write and generative action is refused with MERCHANT_WRITES_NOT_ENABLED at every entry, and nothing is sent', async () => {
  assert.equal(refusedWrites.length, 75);
  // A deployment that allows writes, and a login that holds write access to both accounts, change nothing: the gateway refuses.
  for (const options of [{}, {allowWrites: true, writeAccounts: ['123', '456']}])
    await inWorld(
      async w => {
        for (const m of refusedWrites) {
          const call = callFor(m);
          refusedAs(m.name + ' (direct)', await w.call(call), 'MERCHANT_WRITES_NOT_ENABLED', w);
          refusedAs(m.name + ' (inspect)', await w.write('inspect', call), 'MERCHANT_WRITES_NOT_ENABLED', w);
          // A deployment that permits reads only answers prepare with its own switch first.
          refusedAs(
            m.name + ' (prepare)',
            await w.write('prepare', call),
            options.allowWrites ? 'MERCHANT_WRITES_NOT_ENABLED' : 'LIVE_WRITES_DISABLED',
            w,
          );
        }
        assert.equal(w.requests.length, 0);
      },
      undefined,
      options,
    );
});

test('the refusal of a write names its class and the way to read the same data, and is never retried', async () => {
  await inWorld(async w => {
    const result = await w.call(callFor(merchantMethod('accounts_productInputs_delete')!));
    assertRefused(result, 'MERCHANT_WRITES_NOT_ENABLED', {writes: () => w.requests.length});
    const error = (result as {error: {details: JsonObject; retryable: boolean; category: string; remedy: JsonObject}})
      .error;
    assert.deepEqual(error.details, {
      gateway,
      action: 'accounts_productInputs_delete',
      method: 'DELETE',
      class: 'write',
    });
    assert.equal(error.retryable, false);
    assert.equal(error.category, 'contract');
    const generative = await w.call(callFor(merchantMethod('accounts_generatedImages_upscaleProductImage')!));
    assertRefused(generative, 'MERCHANT_WRITES_NOT_ENABLED', {writes: () => w.requests.length});
    assert.equal((generative as {error: {details: JsonObject}}).error.details.class, 'generative');
  });
});

test('the three discovery actions are refused as discovery only, and the website lists the accounts', async () => {
  await inWorld(
    async w => {
      for (const m of discovery) {
        const call = callFor(m);
        refusedAs(m.name + ' (direct)', await w.call(call), 'MERCHANT_DISCOVERY_ONLY', w);
        refusedAs(m.name + ' (inspect)', await w.write('inspect', call), 'MERCHANT_DISCOVERY_ONLY', w);
      }
      assert.equal(w.requests.length, 0);
    },
    undefined,
    {allowWrites: true},
  );
});

test('LIST_ACTIONS lists the 136 actions with their class, and DESCRIBE_ACTION says what each takes or why it is refused', async () => {
  await inWorld(async w => {
    const listed = await w.call({action: 'LIST_ACTIONS', limit: 100}),
      page2 = await w.call({action: 'LIST_ACTIONS', limit: 100, offset: 100});
    assert.equal(listed.success, true, JSON.stringify(listed));
    assert.equal(listed.data.total_actions, 136);
    assert.equal(listed.data.has_more, true);
    const rows = [...listed.data.actions, ...page2.data.actions] as {
      name: string;
      class: string;
      runs: boolean;
      read_only: boolean;
    }[];
    assert.equal(rows.length, 136);
    assert.equal(new Set(rows.map(r => r.name)).size, 136);
    assert.deepEqual(
      rows.map(r => r.name),
      methods.map(m => m.name),
    );
    for (const kind of ['read', 'discovery', 'write', 'generative'])
      assert.equal(rows.filter(r => r.class === kind).length, methods.filter(m => m.kind === kind).length, kind);
    // runs tells the actions AMCP runs from the ones it lists: exactly the 58 reads.
    assert.equal(rows.filter(r => r.runs).length, 58);
    assert.ok(rows.filter(r => r.runs).every(r => r.class === 'read' && r.read_only));
    const readOnly = await w.call({action: 'LIST_ACTIONS', read_only: true, limit: 100});
    assert.equal(readOnly.data.total_actions, 61, 'the 58 reads and the 3 discovery GETs, which runs tells apart');
    assert.deepEqual(
      (await w.call({action: 'LIST_ACTIONS', search: 'reports'})).data.actions.map((a: JsonObject) => a.name),
      ['accounts_reports_search'],
    );

    const describe = (target_action: string) => w.call({action: 'DESCRIBE_ACTION', target_action});
    const report = (await describe('accounts_reports_search')).data;
    assert.deepEqual(report.example, merchantReportExample);
    assert.deepEqual(report.path_params, [
      {name: 'parent', required: true, shape: 'accounts/{id}', filled_from_account_id: true},
    ]);
    assert.deepEqual(
      report.payload.fields.map((f: JsonObject) => [f.name, f.required]),
      [
        ['query', true],
        ['pageSize', false],
        ['pageToken', false],
      ],
    );
    assert.ok(report.notes.some((n: string) => /has not been run against a live account/.test(n)));
    const list = (await describe('accounts_products_list')).data;
    assert.equal(list.class, 'read');
    // account_id fills a name that holds nothing but the account, so the example gives no parent.
    assert.deepEqual(list.example, {
      action: 'accounts_products_list',
      account_id: '1234567890',
      query: {pageSize: 100},
    });
    const get = (await describe('accounts_products_get')).data;
    assert.deepEqual(get.example.path_params, {name: 'accounts/1234567890/products/<id>'});
    const write = (await describe('accounts_productInputs_delete')).data;
    assert.deepEqual([write.class, write.runs, write.refused.code], ['write', false, 'MERCHANT_WRITES_NOT_ENABLED']);
    assert.equal(write.example, undefined);
    assert.equal(write.amcp_execution.status, 'blocked_write');
    const found = (await describe('accounts_list')).data;
    assert.deepEqual([found.class, found.runs, found.refused.code], ['discovery', false, 'MERCHANT_DISCOVERY_ONLY']);
    assertRefused(await describe('accounts_products_remove'), 'UNKNOWN_ACTION');
    assert.equal(w.requests.length, 0);
  });
});

test('every action DESCRIBE_ACTION answers has its class, its route and one of its two outcomes', async () => {
  await inWorld(async w => {
    for (const m of methods) {
      const d = (await w.call({action: 'DESCRIBE_ACTION', target_action: m.name})).data;
      assert.deepEqual(
        [d.name, d.method, d.path, d.api, d.api_version, d.class],
        [m.name, m.method, m.template, m.api, m.version, m.kind],
        m.name,
      );
      assert.equal(d.runs, m.kind === 'read', m.name);
      assert.equal(!!d.refused, m.kind !== 'read', m.name);
      assert.equal(!!d.example, m.kind === 'read', m.name);
      assert.deepEqual(
        d.path_params.map((p: JsonObject) => p.name),
        m.parameters.filter(p => p.location === 'path').map(p => p.name),
        m.name,
      );
    }
  });
});

test('Google refusing a v1alpha method to the project is its own code, never retried, and no other 403 is mistaken for it', async () => {
  const forbidden = (method: string, service = 'merchantapi.googleapis.com', status = 403) =>
    Response.json(
      {
        error: {
          code: status,
          status: 'PERMISSION_DENIED',
          message: 'The caller does not have permission',
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
              reason: 'METHOD_DISABLED',
              domain: 'googleapis.com',
              metadata: {service, method},
            },
          ],
        },
      },
      {status},
    );
  const alpha = 'google.shopping.merchant.reviews.v1alpha.ProductReviewsService.ListProductReviews',
    stable = 'google.shopping.merchant.products.v1.ProductsService.ListProducts',
    review = {action: 'accounts_productReviews_list', account_id: '123'};
  await inWorld(
    async w => {
      const result = await w.call(review);
      assertRefused(result, 'MERCHANT_ALPHA_NOT_ALLOWLISTED');
      const error = (result as {error: {retryable: boolean; category: string; remedy: {owner: string}}}).error;
      assert.deepEqual(
        [error.retryable, error.category, error.remedy.owner],
        [false, 'deployment', 'deployment_operator'],
      );
      assert.equal(w.requests.length, 1, 'sent once, never retried');
      assert.equal(w.requests[0]!.url.pathname, '/reviews/v1alpha/accounts/123/productReviews');
    },
    () => forbidden(alpha),
  );
  // A 403 of a v1 method, of another service, with no detail or with another status, is an ordinary refusal.
  const ordinary: [string, Reply][] = [
    ['a v1 method', () => forbidden(stable)],
    ['another service', () => forbidden(alpha, 'other.googleapis.com')],
    ['no detail', () => Response.json({error: {code: 403, status: 'PERMISSION_DENIED', message: 'x'}}, {status: 403})],
    ['another status', () => forbidden(alpha, 'merchantapi.googleapis.com', 404)],
  ];
  for (const [label, reply] of ordinary)
    await inWorld(async w => {
      const result = (await w.call(review)) as {success: boolean; error?: {code: string}};
      assert.equal(result.success, false, label);
      assert.notEqual(result.error?.code, 'MERCHANT_ALPHA_NOT_ALLOWLISTED', label);
    }, reply);
});

test('a list is paged by its page token in the query, a report by its page token in the body, and each page is one request', async () => {
  await inWorld(
    async w => {
      const result = await w.call({
        action: 'accounts_products_list',
        account_id: '123',
        aggregate_pages: true,
        query: {pageSize: 1},
      });
      assert.equal(result.success, true, JSON.stringify(result));
      assert.deepEqual(result.data.data.products, [
        {name: 'accounts/123/products/a'},
        {name: 'accounts/123/products/b'},
      ]);
      assert.deepEqual([result.data.pages, result.data.truncated], [2, false]);
      assert.deepEqual(
        w.requests.map(r => r.url.search),
        ['?pageSize=1', '?pageSize=1&pageToken=tok2'],
      );
    },
    (_sent, count) =>
      count === 1
        ? Response.json({products: [{name: 'accounts/123/products/a'}], nextPageToken: 'tok2'})
        : Response.json({products: [{name: 'accounts/123/products/b'}]}),
  );
  await inWorld(
    async w => {
      const result = await w.call({
        action: 'accounts_reports_search',
        account_id: '123',
        aggregate_pages: true,
        payload: {query: 'SELECT id FROM product_view', pageSize: 1},
      });
      assert.equal(result.success, true, JSON.stringify(result));
      assert.deepEqual(result.data.data.results, [{productView: {id: 'a'}}, {productView: {id: 'b'}}]);
      assert.deepEqual(
        w.requests.map(r => [r.method, r.url.search, r.body]),
        [
          ['POST', '', {query: 'SELECT id FROM product_view', pageSize: 1}],
          ['POST', '', {query: 'SELECT id FROM product_view', pageSize: 1, pageToken: 'tok2'}],
        ],
      );
    },
    (_sent, count) =>
      count === 1
        ? Response.json({results: [{productView: {id: 'a'}}], nextPageToken: 'tok2'})
        : Response.json({results: [{productView: {id: 'b'}}]}),
  );
  // max_pages stops the walk and says so.
  await inWorld(
    async w => {
      const result = await w.call({
        action: 'accounts_products_list',
        account_id: '123',
        aggregate_pages: true,
        max_pages: 1,
      });
      assert.deepEqual([result.data.pages, result.data.truncated, w.requests.length], [1, true, 1]);
    },
    () => Response.json({products: [{name: 'accounts/123/products/a'}], nextPageToken: 'tok2'}),
  );
});

test('a read page loses e-mail addresses, phone numbers, user names, secrets and link logins, and says what it removed', async () => {
  const plan = {gateway} as CompiledRequest,
    page = {
      users: [
        {
          name: 'accounts/123/users/someone@example.test',
          state: 'VERIFIED',
          accessRights: ['ADMIN'],
          emailAddress: 'someone@example.test',
        },
      ],
      customerService: {email: 'help@example.test', phone: {value: '+10000000000'}},
      dataSources: [
        {
          fileInput: {
            fetchSettings: {fetchUri: 'https://login:secret@example.test/feed.xml', username: 'u', password: 'p'},
          },
        },
      ],
      nextPageToken: 'tok',
    },
    scrubbed = merchantReadPage(plan, structuredClone(page))!;
  assert.deepEqual(scrubbed.data, {
    users: [{name: 'accounts/123/users/e-mail removed', state: 'VERIFIED', accessRights: ['ADMIN']}],
    customerService: {},
    dataSources: [{fileInput: {fetchSettings: {fetchUri: 'https://example.test/feed.xml'}}}],
    nextPageToken: 'tok',
    personal_data: {
      removed_fields: ['email', 'emailAddress', 'password', 'phone', 'username'],
      removed_count: 5,
      email_addresses_replaced: 1,
      link_logins_removed: 1,
    },
  });
  assert.equal(merchantReadPage(plan, {products: [{name: 'accounts/123/products/a', title: 'Synthetic'}]}), undefined);
  assert.equal(
    merchantReadPage({gateway: 'google_ads_native_action'} as CompiledRequest, structuredClone(page)),
    undefined,
  );
  // The same scrub runs on every page a client reads, before anything keeps or returns it: the rows of both pages are clean
  // (the note of what was removed describes the last page, as everything that is not a row collection does).
  await inWorld(
    async w => {
      const result = await w.call({action: 'accounts_users_list', account_id: '123', aggregate_pages: true});
      assert.equal(result.success, true, JSON.stringify(result));
      assert.ok(!JSON.stringify(result).includes('example.test'), 'no address survives: ' + JSON.stringify(result));
      assert.deepEqual(
        result.data.data.users.map((u: JsonObject) => u.name),
        ['accounts/123/users/e-mail removed', 'accounts/123/users/e-mail removed'],
      );
      assert.equal(result.data.data.personal_data.email_addresses_replaced, 1);
      assert.equal(w.requests.length, 2);
    },
    (_sent, count) =>
      count === 1
        ? Response.json({
            users: [{name: 'accounts/123/users/first@example.test', state: 'VERIFIED'}],
            nextPageToken: 'tok2',
          })
        : Response.json({users: [{name: 'accounts/123/users/second@example.test', state: 'PENDING'}]}),
  );
});

test('the gateway has no dry run, and amcp_write inspects a read without sending anything', async () => {
  assert.equal(new Registry().tools.get(gateway)!.inputSchema.properties?.dry_run, undefined);
  await inWorld(
    async w => {
      const inspected = await w.write('inspect', {action: 'accounts_products_list', account_id: '123'});
      assert.equal(inspected.success, true, JSON.stringify(inspected));
      assert.deepEqual([inspected.data.executed, inspected.data.network_requests], [false, 0]);
      assert.equal(inspected.data.request.path, '/products/v1/accounts/123/products');
      assert.equal(w.requests.length, 0);
    },
    undefined,
    {allowWrites: true},
  );
});

test('discovery lists the accounts and their sub-accounts for the person to select, each sub-account with its manager', async () => {
  const account = (id: string, name: string, extra: JsonObject = {}) => ({
    name: 'accounts/' + id,
    accountId: id,
    accountName: name,
    timeZone: {id: 'Africa/Cairo'},
    languageCode: 'en',
    ...extra,
  });
  const urls: URL[] = [],
    run = async (reply: (url: URL) => Response) => {
      urls.length = 0;
      const store = new Store(':memory:', key);
      store.putConnection(
        admin,
        {
          id: login,
          tenantId: admin.tenantId,
          label: 'Synthetic Merchant',
          gateway,
          accounts: ['123'],
          writeAccounts: [],
          scopes: [scope],
          enabled: true,
        },
        {accessToken: token},
      );
      try {
        const found = await new AssetDiscovery(store, async (url, init) => {
          assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + token);
          assert.equal(init?.method ?? 'GET', 'GET');
          urls.push(new URL(String(url)));
          return reply(new URL(String(url)));
        }).sync(store.listConnections(admin.tenantId)[0]!);
        assert.equal(found.groups.length, 1);
        return found.groups[0]!;
      } finally {
        store.close();
      }
    };
  const shape = (g: {
    assets: {id: string; name: string; parentId?: string; timezone?: string; testAccount?: boolean}[];
  }) =>
    g.assets
      .map(a => ({id: a.id, name: a.name, parentId: a.parentId, timezone: a.timezone, testAccount: a.testAccount}))
      .sort((a, b) => a.id.localeCompare(b.id));
  const path = (u: URL) => u.pathname + u.search;

  // The login lists 111 (an aggregator) and 333 on two pages and 444, which 111 also holds as a sub-account; 111 lists 222 and 444.
  const clean = await run(u => {
    if (u.pathname === '/accounts/v1/accounts')
      return u.searchParams.get('pageToken') === 'p2'
        ? Response.json({accounts: [account('444', 'Synthetic direct')]})
        : Response.json({
            accounts: [account('111', 'Synthetic aggregator'), account('333', 'Synthetic test', {testAccount: true})],
            nextPageToken: 'p2',
          });
    if (u.pathname === '/accounts/v1/accounts/111:listSubaccounts')
      return Response.json({accounts: [account('222', 'Synthetic sub A'), account('444', 'Synthetic direct')]});
    return Response.json({});
  });
  assert.equal(clean.kind, 'merchant_accounts');
  assert.equal(clean.complete, true);
  assert.deepEqual(shape(clean), [
    {id: '111', name: 'Synthetic aggregator', parentId: undefined, timezone: 'Africa/Cairo', testAccount: undefined},
    {id: '222', name: 'Synthetic sub A', parentId: '111', timezone: 'Africa/Cairo', testAccount: undefined},
    {id: '333', name: 'Synthetic test', parentId: undefined, timezone: 'Africa/Cairo', testAccount: true},
    {id: '444', name: 'Synthetic direct', parentId: '111', timezone: 'Africa/Cairo', testAccount: undefined},
  ]);
  assert.deepEqual(urls.map(path), [
    '/accounts/v1/accounts?pageSize=250',
    '/accounts/v1/accounts?pageSize=250&pageToken=p2',
    '/accounts/v1/accounts/111:listSubaccounts?pageSize=250',
    '/accounts/v1/accounts/333:listSubaccounts?pageSize=250',
    '/accounts/v1/accounts/444:listSubaccounts?pageSize=250',
  ]);
  assert.ok(urls.every(u => u.origin === merchantOrigin));

  // One account whose sub-accounts cannot be read leaves its own row and the others: the group says it is incomplete, and where.
  const partial = await run(u => {
    if (u.pathname === '/accounts/v1/accounts')
      return Response.json({accounts: [account('111', 'Synthetic aggregator'), account('333', 'Synthetic other')]});
    if (u.pathname === '/accounts/v1/accounts/333:listSubaccounts')
      return Response.json(
        {error: {code: 403, status: 'PERMISSION_DENIED', message: 'Synthetic refusal'}},
        {status: 403},
      );
    return Response.json({accounts: [account('222', 'Synthetic sub A')]});
  });
  assert.equal(partial.complete, false);
  assert.deepEqual(
    shape(partial).map(a => [a.id, a.parentId]),
    [
      ['111', undefined],
      ['222', '111'],
      ['333', undefined],
    ],
  );
  assert.equal(partial.diagnostics!.length, 1);
  assert.equal(partial.diagnostics![0]!.parent_id, '333');
  assert.ok(partial.error);

  // More than 100 accounts: the sub-accounts of the first 100 are read, and the group says it stopped there.
  const many = await run(u =>
    u.pathname === '/accounts/v1/accounts'
      ? Response.json({accounts: Array.from({length: 101}, (_x, i) => account(String(1000 + i), 'Synthetic ' + i))})
      : Response.json({}),
  );
  assert.equal(many.assets.length, 101);
  assert.equal(many.complete, false);
  assert.equal(many.diagnostics![0]!.code, 'ASSET_SYNC_LIMIT');
  assert.equal(urls.length, 1 + 100);

  // An account the provider names in no form AMCP takes is no asset: the group fails, and nothing is bound.
  const invalid = await run(() =>
    Response.json({accounts: [{name: 'accounts/not-a-number', accountName: 'Synthetic'}]}),
  );
  assert.equal(invalid.complete, false);
  assert.deepEqual(invalid.assets, []);
  assert.equal(invalid.diagnostics![0]!.code, 'ASSET_ID_INVALID');
});

test('the selected accounts are the accounts a client sees, as Merchant Center accounts, and the unselected one is not', async () => {
  await inWorld(async w => {
    const listed = await w.workspace('list_accounts', {platform: 'google_merchant'});
    assert.equal(listed.success, true, JSON.stringify(listed));
    const rows = listed.data as JsonObject[];
    assert.deepEqual(
      rows.map(r => [r.id, r.name, r.kind, r.timezone, r.write_enabled]),
      [
        ['123', 'Synthetic aggregator', 'merchant_account', 'Africa/Cairo', false],
        ['456', 'Synthetic sub-account', 'merchant_account', null, false],
      ],
    );
    assert.ok(rows.every(r => r.platform === gateway && r.connection_id === login));
  });
});

test('each Merchant refusal has a remedy of its own that says what was and was not done', () => {
  const remedy = (code: string) => errorRemedy(new MirrorError(code, 'Synthetic', {}, 403));
  assert.deepEqual(
    ['MERCHANT_WRITES_NOT_ENABLED', 'MERCHANT_DISCOVERY_ONLY', 'MERCHANT_ALPHA_NOT_ALLOWLISTED'].map(code => {
      const r = remedy(code);
      return [r.category, r.owner, r.mutation_retry_safe];
    }),
    [
      ['contract', 'amcp', false],
      ['request', 'operator', false],
      ['deployment', 'deployment_operator', false],
    ],
  );
  assert.match(remedy('MERCHANT_WRITES_NOT_ENABLED').action, /Nothing was sent or saved.*separate approval/);
  assert.match(remedy('MERCHANT_DISCOVERY_ONLY').action, /Connections.*account_id/);
  assert.match(remedy('MERCHANT_ALPHA_NOT_ALLOWLISTED').action, /allow-list.*Nothing was changed/);
});
