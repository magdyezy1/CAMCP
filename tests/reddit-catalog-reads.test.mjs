// r25-m8-reddit-reads-b (round 2.5 M8, wave 2): Get Me, the two business Query reads and the ten catalog reads of the pinned
// Reddit v3 OpenAPI (.mirror/VENDOR/reddit-v3.json). Synthetic IDs only; every fixture follows the pinned schemas, never the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {actionContracts} from '../dist/src/action-contracts.js';
import {redditMoreReadActions, redditReadPage} from '../dist/src/reddit-extensions.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const gateway = 'reddit_native_action',
  connection = '11111111-1111-4111-8111-11111111111c',
  business = '1e200a0b-4e98-32cc-dd47-3006e4c85bb3';
const none = {next_url: null, previous_url: null};
const at = '2026-11-06T00:00:00+00:00';
// What must never reach a caller, an audit row or a log line.
const secrets = {
  email: 'someone@example.test',
  first: 'Firstname-0001',
  last: 'Lastname-0001',
  phone: '+10005550100',
  future: 'future-field-value-0001',
  member: 't2_memberperson',
  card: '4111-1111-1111-1111',
  feedLogin: 'feed-login-0001',
  feedPassword: 'feed-password-0001',
  feedToken: 'feed-token-0001',
  signed: 'signed-link-value-0001',
};
const catalog = {
  id: 'cat-0001',
  business_id: business,
  name: 'Synthetic catalog',
  default_currency: 'USD',
  default_language: 'en',
  event_sources: [],
  data_sources: ['MANUAL'],
  summary: {products_count: 2, approved_products_count: 1, rejected_products_count: 1, invalid_products_count: 0},
  created_at: at,
  modified_at: at,
};
const feed = {
  id: 'feed-0001',
  catalog_id: 'cat-0001',
  name: 'Daily feed',
  url: 'https://feeds.example.test/f.csv?token=' + secrets.feedToken,
  username: secrets.feedLogin,
  password: secrets.feedPassword,
  mode: 'REPLACE',
  schedule: null,
  created_at: at,
  modified_at: at,
};
const productSet = {
  id: 'group-0001',
  catalog_id: 'cat-0001',
  name: 'Synthetic product set',
  filter: '{}',
  summary: {products_count: 1, approved_products_count: 1, rejected_products_count: 0, invalid_products_count: 0},
  created_at: at,
  modified_at: at,
};
const run = {
  id: 'run-0001',
  catalog_id: 'cat-0001',
  feed_id: 'feed-0001',
  filename: 'f.csv',
  status: 'COMPLETED',
  summary: null,
  created_at: at,
  modified_at: at,
};
const product = {
  id: 'sku-1',
  price: '10.00 USD',
  link: 'https://shop.example.test/p',
  image_link: 'https://shop.example.test/p.jpg',
};
const adAccount = id => ({
  id,
  name: 'Account ' + id,
  business_id: business,
  currency: 'USD',
  type: 'SELF_SERVE',
  admin_approval: 'VALID',
  created_at: at,
  modified_at: at,
  primary_contact_member_id: secrets.member,
  future_field: secrets.future,
});
const funding = (id, extra = {}) => ({
  id,
  name: 'Funding ' + id,
  currency: 'USD',
  credit_limit: 1000,
  billable_amount: 10,
  is_servable: true,
  reasons_not_servable: [],
  ...extra,
});
/** What the fixture's Reddit answers, by path. */
const answers = {
  '/api/v3/me': {
    data: {
      type: 'MEMBER',
      id: 'user-0001',
      reddit_user_id: 't2_userone',
      reddit_username: 'synthetic_user',
      email: secrets.email,
      firstname: secrets.first,
      lastname: secrets.last,
      phone: secrets.phone,
      future_field: secrets.future,
    },
  },
  // r25-g58-live-fixes: the ad account's own record names its business (pinned v3 Ad Account, business_id); the business reads prove it from here.
  '/api/v3/ad_accounts/t2_allowed': {
    data: {id: 't2_allowed', name: 'Account t2_allowed', business_id: business, currency: 'USD', type: 'SELF_SERVE'},
  },
  '/api/v3/ad_accounts/t2_allowed/profiles': {
    data: [{id: 't2_profile1', name: 'Profile', business_id: business}],
    pagination: none,
  },
  '/api/v3/ad_accounts/t2_allowed/funding_instruments': {data: [funding('fi-0001')], pagination: none},
  ['/api/v3/businesses/' + business + '/ad_accounts/query']: {
    data: [adAccount('t2_allowed'), adAccount('t2_other'), adAccount('a2_third')],
    pagination: none,
  },
  ['/api/v3/businesses/' + business + '/funding_instruments/query']: {
    data: [funding('fi-0001', {card_number: secrets.card}), funding('fi-0002', {card_number: secrets.card})],
    pagination: none,
  },
  ['/api/v3/businesses/' + business + '/product_catalogs']: {
    data: [catalog, {...catalog, id: 'cat-0002', business_id: '2f300b1c-5fa9-43dd-ee58-4117f5d96cc3'}],
  },
  '/api/v3/product_catalogs/cat-0001': {data: catalog},
  '/api/v3/product_catalogs/cat-0001/product_feeds': {
    data: [feed, {...feed, id: 'feed-0002', catalog_id: 'cat-9999'}],
  },
  '/api/v3/product_feeds/feed-0001': {data: feed},
  '/api/v3/product_catalogs/cat-0001/product_sets': {data: [productSet], pagination: none},
  '/api/v3/product_sets/group-0001': {data: productSet},
  '/api/v3/product_catalogs/cat-0001/catalog_imports': {data: [run], pagination: none},
  '/api/v3/catalog_imports/run-0001/issues': {
    data: [
      {
        id: 'issue-1',
        import_id: 'run-0001',
        severity: 'WARNING',
        code: 'MISSING_TITLE',
        message: 'Title is missing',
        line: 3,
        field: null,
        product_id: null,
        created_at: at,
      },
    ],
    pagination: none,
  },
  '/api/v3/catalog_imports/run-0001/report': {
    data: {url: 'https://reports.example.test/r.csv?sig=' + secrets.signed, expires_at: at},
  },
  '/api/v3/product_catalogs/cat-0001/products': {data: [product], pagination: none},
  '/api/v3/product_sets/group-0001/products': {data: [product], pagination: none},
};
function fixture(t, accounts = ['t2_allowed']) {
  const store = new Store(':memory:', Buffer.alloc(32, 94).toString('base64'));
  t.after(() => store.close());
  const key = store.createKey({tenantId: 'reddit-catalog', userId: 'reader', role: 'reader'}),
    actor = store.authenticate(key);
  store.putConnection(
    {...actor, role: 'admin'},
    {
      id: connection,
      tenantId: actor.tenantId,
      gateway,
      accounts,
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic Reddit reader',
      scopes: ['adsread'],
      userAgent: 'server:amcp-mirror-test:0.1.0 (local mock)',
    },
    {accessToken: 'synthetic'},
  );
  const requests = [];
  let respond = url => {
    const answer = answers[decodeURIComponent(url.pathname)];
    if (!answer) throw Error('Unexpected ' + url.pathname);
    return answer;
  };
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (raw, init) => {
      const url = new URL(String(raw));
      requests.push({url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : null});
      return Response.json(respond(url));
    }),
    undefined,
    {allowWrites: false},
  );
  const read = (action, args = {}, outer = {}) =>
    service.call(
      gateway,
      {operation: 'reddit_account_ops', arguments: {action, connection_id: connection, ...args}, ...outer},
      actor,
    );
  const catalogRead = (action, args = {}) => read(action, args, {operation: 'reddit_catalog_ops'});
  return {store, requests, read, catalogRead, respond: fn => (respond = fn)};
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r));
  return r;
};
const account = {account_id: 't2_allowed'};
/** Runs a body while every console and stream write is captured, so a leak into a log line is seen. */
async function logged(body) {
  const lines = [],
    {log, error, warn, info} = console,
    write = process.stdout.write.bind(process.stdout),
    writeError = process.stderr.write.bind(process.stderr);
  for (const name of ['log', 'error', 'warn', 'info']) console[name] = (...a) => lines.push(a.join(' '));
  process.stdout.write = chunk => (lines.push(String(chunk)), true);
  process.stderr.write = chunk => (lines.push(String(chunk)), true);
  try {
    return {result: await body(), lines};
  } finally {
    Object.assign(console, {log, error, warn, info});
    process.stdout.write = write;
    process.stderr.write = writeError;
  }
}
/** The caller's answer, the audit rows and the log lines must hold none of the given values. */
function assertNever(f, answer, lines, values) {
  const audit = JSON.stringify(f.store.db.prepare('SELECT * FROM audit').all());
  for (const [where, text] of [
    ['answer', JSON.stringify(answer)],
    ['audit', audit],
    ['log', lines.join('\n')],
  ])
    for (const value of values) assert.equal(text.includes(value), false, value + ' reached the ' + where);
  assert.ok(audit.includes('request_completed'), 'the read was audited');
}

test('the thirteen new reads are native reads of their operation in the action ledger', () => {
  assert.equal(redditMoreReadActions.length, 13);
  assert.equal(new Set(redditMoreReadActions).size, 13);
  const rows = actionContracts(new Registry()).filter(
    r => r.gateway === gateway && redditMoreReadActions.includes(r.action),
  );
  assert.equal(rows.length, 13);
  for (const row of rows) assert.equal(row.status, 'native_read', JSON.stringify(row));
  assert.deepEqual(
    rows.filter(r => r.operation === 'reddit_catalog_ops').length,
    10,
    'the ten catalog reads are reddit_catalog_ops',
  );
});

test('Get Me returns the user’s id and username and nothing else, not even a field Reddit adds later', async t => {
  const f = fixture(t),
    {result, lines} = await logged(() => f.read('GET_ME', account));
  ok(result);
  assert.equal(f.requests[0].url.pathname, '/api/v3/me');
  assert.equal(f.requests[0].method, 'GET');
  assert.deepEqual(result.data.data.data, {id: 'user-0001', reddit_username: 'synthetic_user'});
  assert.deepEqual(result.data.data.personal_data, {account_holder_details: 'removed'});
  assertNever(f, result, lines, [
    secrets.email,
    secrets.first,
    secrets.last,
    secrets.phone,
    secrets.future,
    't2_userone',
  ]);
  // A foreign account selects no read at all.
  assertRefused(await f.read('GET_ME', {account_id: 't2_other'}), 'CONNECTION_REQUIRED');
  assert.equal(f.requests.length, 1);
});

test('Get Me with no recognised answer is refused, not passed on', async t => {
  const f = fixture(t);
  f.respond(() => ({data: [{email: secrets.email}]}));
  const {result, lines} = await logged(() => f.read('GET_ME', account));
  assertRefused(result, 'UPSTREAM_RESPONSE_INVALID');
  assert.equal(JSON.stringify(result).includes(secrets.email), false);
  assert.equal(lines.join('\n').includes(secrets.email), false);
});

test('Query Ad Accounts needs a business the account’s own record names (read at once, r25-g58-live-fixes), and returns only this actor’s ad accounts', async t => {
  const f = fixture(t),
    body = {data: {roles: ['ADMIN']}},
    args = {...account, params: {business_id: business, 'page.size': 50}, payload: body};
  const {result, lines} = await logged(() => f.read('QUERY_AD_ACCOUNTS_BY_BUSINESS', args));
  ok(result);
  assert.equal(f.requests[0].url.pathname, '/api/v3/ad_accounts/t2_allowed', 'the account record proves the business');
  const sent = f.requests.at(-1);
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url.pathname, '/api/v3/businesses/' + business + '/ad_accounts/query');
  assert.equal(sent.url.searchParams.get('page.size'), '50');
  assert.deepEqual(sent.body, body);
  const rows = result.data.data.data;
  assert.deepEqual(
    rows.map(r => r.id),
    ['t2_allowed'],
  );
  assert.equal(rows[0].name, 'Account t2_allowed');
  assert.equal(rows[0].primary_contact_member_id, undefined);
  assert.equal(result.data.data.withheld.ad_accounts, 2);
  assert.ok(result.meta.untrusted_provider_content);
  assertNever(f, result, lines, [secrets.member, secrets.future, 't2_other', 'a2_third']);
  // Another business is refused (the record names a different one), as is the schema-breaking body (the query itself is never sent): each
  // costs only the read of the account's own record.
  assertRefused(
    await f.read('QUERY_AD_ACCOUNTS_BY_BUSINESS', {...args, params: {business_id: 'another-business'}}),
    'ACCOUNT_SCOPE_MISMATCH',
  );
  assertRefused(
    await f.read('QUERY_AD_ACCOUNTS_BY_BUSINESS', {...args, payload: {data: {roles: ['NOT_A_ROLE']}}}),
    'INVALID_VENDOR_BODY',
  );
  assert.equal(f.requests.length, 4);
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 1);
});

test('Query Ad Accounts shows every ad account the login holds, however many, and withholds the rest', async t => {
  const f = fixture(t, ['t2_allowed', 'a2_third']);
  ok(await f.read('LIST_PROFILES_BY_AD_ACCOUNT', {params: {ad_account_id: 't2_allowed'}}));
  const r = ok(
    await f.read('QUERY_AD_ACCOUNTS_BY_BUSINESS', {
      ...account,
      params: {business_id: business},
      payload: {data: {}},
    }),
  );
  assert.deepEqual(
    r.data.data.data.map(x => x.id),
    ['t2_allowed', 'a2_third'],
  );
  assert.equal(r.data.data.withheld.ad_accounts, 1);
});

test('Query Funding Instruments returns only instruments an ad account’s own list showed, with metadata fields only', async t => {
  const f = fixture(t),
    args = {...account, params: {business_id: business}, payload: {data: {mode: 'ALL'}}};
  ok(await f.read('LIST_PROFILES_BY_AD_ACCOUNT', {params: {ad_account_id: 't2_allowed'}}));
  // Nothing of the business is shown until an account's funding list showed it, and the answer says how many were withheld.
  const none1 = ok(await f.read('QUERY_FUNDING_INSTRUMENTS_BY_BUSINESS', args));
  assert.deepEqual(none1.data.data.data, []);
  assert.equal(none1.data.data.withheld.funding_instruments, 2);
  ok(
    await f.read(
      'LIST_FUNDING_INSTRUMENTS',
      {params: {ad_account_id: 't2_allowed'}},
      {operation: 'reddit_billing_ops'},
    ),
  );
  const {result, lines} = await logged(() => f.read('QUERY_FUNDING_INSTRUMENTS_BY_BUSINESS', args));
  ok(result);
  const sent = f.requests.at(-1);
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url.pathname, '/api/v3/businesses/' + business + '/funding_instruments/query');
  assert.deepEqual(sent.body, {data: {mode: 'ALL'}});
  assert.deepEqual(result.data.data.data, [
    {
      id: 'fi-0001',
      name: 'Funding fi-0001',
      currency: 'USD',
      credit_limit: 1000,
      billable_amount: 10,
      is_servable: true,
      reasons_not_servable: [],
    },
  ]);
  assert.equal(result.data.data.withheld.funding_instruments, 1);
  assertNever(f, result, lines, [secrets.card]);
  assertRefused(
    await f.read('QUERY_FUNDING_INSTRUMENTS_BY_BUSINESS', {...args, params: {business_id: 'another-business'}}),
    'ACCOUNT_SCOPE_MISMATCH',
  );
});

test('the business gate did not move: its other reads stay refused, and a business no account record or profile names is read by nothing', async t => {
  const f = fixture(t);
  for (const action of ['GET_BUSINESS', 'LIST_AD_ACCOUNTS_BY_BUSINESS', 'LIST_PROFILES_BY_BUSINESS'])
    assertRefused(await f.read(action, {...account, params: {business_id: business}}), 'RESOURCE_SCOPE_REQUIRED');
  assert.equal(f.requests.length, 0);
  // r25-g58-live-fixes: when the account's record names no business, a typed one is left to the ownership rule as before.
  f.respond(url =>
    url.pathname === '/api/v3/ad_accounts/t2_allowed'
      ? {data: {id: 't2_allowed', name: 'Account', currency: 'USD', type: 'SELF_SERVE'}}
      : answers[url.pathname],
  );
  assertRefused(
    await f.catalogRead('LIST_PRODUCT_CATALOGS', {...account, params: {business_id: business}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  assert.equal(f.requests.length, 1);
});

test('catalogs open through the business a profile names, and each ID is readable only once the list above it showed it', async t => {
  const f = fixture(t),
    catalogArgs = id => ({...account, params: {catalog_id: id}});
  // Before anything is listed: refused, and the refusal names the read that proves the business.
  const first = await f.catalogRead('GET_PRODUCT_CATALOG', catalogArgs('cat-0001'));
  assertRefused(first, 'RESOURCE_SCOPE_REQUIRED');
  assert.equal(first.error.details.ownership_reads[0].arguments.arguments.action, 'LIST_PROFILES_BY_AD_ACCOUNT');
  assert.equal(f.requests.length, 0);
  ok(await f.read('LIST_PROFILES_BY_AD_ACCOUNT', {params: {ad_account_id: 't2_allowed'}}));
  // The business is proven, the catalog is not yet.
  assertRefused(await f.catalogRead('GET_PRODUCT_CATALOG', catalogArgs('cat-0001')), 'RESOURCE_SCOPE_REQUIRED');
  ok(await f.catalogRead('LIST_PRODUCT_CATALOGS', {...account, params: {business_id: business}}));
  const one = ok(await f.catalogRead('GET_PRODUCT_CATALOG', catalogArgs('cat-0001')));
  assert.equal(one.data.data.data.id, 'cat-0001');
  assert.equal(f.requests.at(-1).url.pathname, '/api/v3/product_catalogs/cat-0001');
  assert.ok(one.meta.untrusted_provider_content);
  // A catalog the list named for another business, and one it never showed, stay refused.
  assertRefused(await f.catalogRead('GET_PRODUCT_CATALOG', catalogArgs('cat-0002')), 'RESOURCE_SCOPE_REQUIRED');
  assertRefused(await f.catalogRead('GET_PRODUCT_CATALOG', catalogArgs('cat-7777')), 'RESOURCE_SCOPE_REQUIRED');
  assertRefused(await f.catalogRead('LIST_PRODUCT_FEEDS', catalogArgs('cat-7777')), 'RESOURCE_SCOPE_REQUIRED');
  // The profile list, the account record (r25-g58-live-fixes), the catalog list and the one catalog.
  assert.equal(f.requests.length, 4);
});

test('a refused catalog, feed or set read names the whole chain of lists and its own ID field; a business read keeps the one-step hint', async t => {
  const f = fixture(t);
  for (const [action, params, field, rest] of [
    ['GET_PRODUCT_CATALOG', {catalog_id: 'cat-0001'}, 'catalog_id'],
    ['GET_PRODUCT_FEED', {feed_id: 'feed-0001'}, 'feed_id', true],
    ['LIST_PRODUCTS_IN_PRODUCT_SET', {product_set_id: 'group-0001'}, 'product_set_id', true],
    ['GET_CATALOG_IMPORT_REPORT', {import_id: 'run-0001'}, 'import_id', true],
  ]) {
    const r = await f.catalogRead(action, {...account, params});
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED');
    assert.equal(r.error.details.field, field, action);
    assert.equal(r.error.details.ownership_reads[0].arguments.arguments.action, 'LIST_PROFILES_BY_AD_ACCOUNT');
    assert.ok(
      r.error.message.includes('LIST_PROFILES_BY_AD_ACCOUNT') && r.error.message.includes('LIST_PRODUCT_CATALOGS'),
      action,
    );
    assert.equal(r.error.message.includes('LIST_PRODUCT_FEEDS'), !!rest, action);
  }
  // A business the account's record does not name (r25-g58-live-fixes: the record is read first, so this is a record with none) keeps the one-step hint.
  f.respond(url =>
    url.pathname === '/api/v3/ad_accounts/t2_allowed'
      ? {data: {id: 't2_allowed', name: 'Account'}}
      : answers[url.pathname],
  );
  const pixels = await f.read('LIST_PIXELS_BY_BUSINESS', {...account, params: {business_id: business}});
  assertRefused(pixels, 'RESOURCE_SCOPE_REQUIRED');
  assert.equal(pixels.error.details.field, undefined);
  assert.ok(pixels.error.message.includes('its account collection'));
  assert.equal(f.requests.length, 1);
});

async function opened(t) {
  const f = fixture(t);
  ok(await f.read('LIST_PROFILES_BY_AD_ACCOUNT', {params: {ad_account_id: 't2_allowed'}}));
  ok(await f.catalogRead('LIST_PRODUCT_CATALOGS', {...account, params: {business_id: business}}));
  return f;
}

test('product feeds never return the feed’s login or the query of its address, and a feed is readable once its catalog listed it', async t => {
  const f = await opened(t),
    inCatalog = {...account, params: {catalog_id: 'cat-0001'}},
    byFeed = id => ({...account, params: {feed_id: id}});
  assertRefused(await f.catalogRead('GET_PRODUCT_FEED', byFeed('feed-0001')), 'RESOURCE_SCOPE_REQUIRED');
  const {result: list, lines} = await logged(() => f.catalogRead('LIST_PRODUCT_FEEDS', inCatalog));
  ok(list);
  assert.deepEqual(list.data.data.data, [
    {
      id: 'feed-0001',
      catalog_id: 'cat-0001',
      name: 'Daily feed',
      mode: 'REPLACE',
      schedule: null,
      created_at: at,
      modified_at: at,
      url: 'https://feeds.example.test/f.csv',
    },
    {
      id: 'feed-0002',
      catalog_id: 'cat-9999',
      name: 'Daily feed',
      mode: 'REPLACE',
      schedule: null,
      created_at: at,
      modified_at: at,
      url: 'https://feeds.example.test/f.csv',
    },
  ]);
  assert.deepEqual(list.data.data.secrets_removed, {feed_login: 'removed', feed_url_query: 'removed'});
  assertNever(f, list, lines, [secrets.feedLogin, secrets.feedPassword, secrets.feedToken]);
  // The listed feed reads by ID; the one the list put under another catalog does not.
  const {result: one, lines: oneLines} = await logged(() => f.catalogRead('GET_PRODUCT_FEED', byFeed('feed-0001')));
  ok(one);
  assert.equal(one.data.data.data.url, 'https://feeds.example.test/f.csv');
  assert.equal(one.data.data.data.password, undefined);
  assertNever(f, one, oneLines, [secrets.feedLogin, secrets.feedPassword, secrets.feedToken]);
  assertRefused(await f.catalogRead('GET_PRODUCT_FEED', byFeed('feed-0002')), 'RESOURCE_SCOPE_REQUIRED');
});

test('product sets, catalog imports, their issues and report, and products are reads of an owned catalog, set or import', async t => {
  const f = await opened(t),
    inCatalog = {...account, params: {catalog_id: 'cat-0001'}};
  // Sets.
  assertRefused(
    await f.catalogRead('GET_PRODUCT_SET', {...account, params: {product_set_id: 'group-0001'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  assertRefused(
    await f.catalogRead('LIST_PRODUCTS_IN_PRODUCT_SET', {...account, params: {product_set_id: 'group-0001'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  ok(await f.catalogRead('LIST_PRODUCT_SETS', {...inCatalog, params: {catalog_id: 'cat-0001', 'page.size': 10}}));
  assert.equal(f.requests.at(-1).url.searchParams.get('page.size'), '10');
  assert.equal(
    ok(await f.catalogRead('GET_PRODUCT_SET', {...account, params: {product_set_id: 'group-0001'}})).data.data.data.id,
    'group-0001',
  );
  ok(
    await f.catalogRead('LIST_PRODUCTS_IN_PRODUCT_SET', {
      ...account,
      params: {product_set_id: 'group-0001', ids: ['sku-1'], approval_decision: 'APPROVED'},
    }),
  );
  assert.equal(f.requests.at(-1).url.pathname, '/api/v3/product_sets/group-0001/products');
  assert.equal(f.requests.at(-1).url.searchParams.get('ids'), 'sku-1');
  assert.equal(f.requests.at(-1).url.searchParams.get('approval_decision'), 'APPROVED');
  // Products of the catalog.
  const products = ok(
    await f.catalogRead('LIST_PRODUCTS_IN_CATALOG', {...inCatalog, params: {catalog_id: 'cat-0001', search: 'shoes'}}),
  );
  assert.equal(products.data.data.data[0].id, 'sku-1');
  assert.equal(f.requests.at(-1).url.searchParams.get('search'), 'shoes');
  assert.ok(products.meta.untrusted_provider_content);
  assertRefused(
    await f.catalogRead('LIST_PRODUCTS_IN_CATALOG', {...account, params: {catalog_id: 'cat-0002'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  // Imports: the list shows the import, whose issues and report are then readable.
  const importArgs = {...account, params: {import_id: 'run-0001'}};
  assertRefused(await f.catalogRead('LIST_CATALOG_IMPORT_ISSUES', importArgs), 'RESOURCE_SCOPE_REQUIRED');
  assertRefused(await f.catalogRead('GET_CATALOG_IMPORT_REPORT', importArgs), 'RESOURCE_SCOPE_REQUIRED');
  ok(
    await f.catalogRead('LIST_CATALOG_IMPORTS', {
      ...account,
      params: {catalog_id: 'cat-0001', statuses: ['COMPLETED'], feed_ids: ['feed-0001']},
    }),
  );
  assert.equal(f.requests.at(-1).url.searchParams.get('statuses'), 'COMPLETED');
  const issues = ok(
    await f.catalogRead('LIST_CATALOG_IMPORT_ISSUES', {
      ...account,
      params: {import_id: 'run-0001', code: 'MISSING_TITLE'},
    }),
  );
  assert.equal(issues.data.data.data[0].code, 'MISSING_TITLE');
  assert.equal(f.requests.at(-1).url.searchParams.get('code'), 'MISSING_TITLE');
  assertRefused(
    await f.catalogRead('LIST_CATALOG_IMPORT_ISSUES', {...account, params: {import_id: 'run-9999'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
});

test('the page projection fails closed: no viewer shows no row, an unknown envelope is refused, other reads are left alone', () => {
  const plan = (method, path) => ({gateway, method, path});
  const rows = redditReadPage(plan('POST', '/api/v3/businesses/b1/ad_accounts/query'), {
    data: [adAccount('t2_allowed')],
  });
  assert.deepEqual(rows.data.data, []);
  assert.equal(rows.data.withheld.ad_accounts, 1);
  assert.throws(
    () => redditReadPage(plan('GET', '/api/v3/me'), {data: [{email: secrets.email}]}),
    e => e.code === 'UPSTREAM_RESPONSE_INVALID' && !JSON.stringify(e).includes(secrets.email),
  );
  assert.equal(redditReadPage(plan('GET', '/api/v3/product_catalogs/cat-0001'), {data: catalog}), undefined);
  assert.equal(redditReadPage({gateway: 'meta_native_action', method: 'GET', path: '/api/v3/me'}, {}), undefined);
});

test('a catalog import report never returns its signed download link, only when it expires', async t => {
  const f = await opened(t);
  ok(await f.catalogRead('LIST_CATALOG_IMPORTS', {...account, params: {catalog_id: 'cat-0001'}}));
  const {result, lines} = await logged(() =>
    f.catalogRead('GET_CATALOG_IMPORT_REPORT', {...account, params: {import_id: 'run-0001'}}),
  );
  ok(result);
  assert.deepEqual(result.data.data.data, {expires_at: at});
  assert.deepEqual(result.data.data.secrets_removed, {report_download_link: 'removed'});
  assertNever(f, result, lines, [secrets.signed]);
});
