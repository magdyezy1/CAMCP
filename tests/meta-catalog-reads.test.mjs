import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {ScopeGuard} from '../dist/src/scope.js';
import {metaPrefix} from '../dist/src/meta-version.js';
import {assertRefused} from './helpers/assert-refused.mjs';

// r25-meta-catalog-reads (the owner's rule of full coverage, 2026-11-29): a product set or catalog read was refused
// RESOURCE_SCOPE_REQUIRED with no way in. The account's own reads now prove the business, its catalogs (owned and, by the owner's
// decision of 2026-11-29, shared in) and their product sets, under namespaced keys that open only the exact read routes.
// Synthetic IDs: ad account 123, business 1001, another business 2002, catalogs 5001 (owned), 5002 (another business's, owned
// list), 5003 (shared in), 5999 (in neither list), sets 6001 (of 5001), 6002 (of 5003), 6999 (of an unlearned catalog).

const registry = new Registry(),
  tenant = 'meta-catalog-reads',
  actor = {tenantId: tenant, userId: 'operator', role: 'operator'},
  loginId = 'cccccccc-7777-4777-8777-00000000000a';
const p = suffix => metaPrefix + suffix;
const readPlan = (action, path, query = {}) => ({
  gateway: 'meta_native_action',
  accountId: '123',
  action,
  method: 'GET',
  path: p(path),
  query,
  headers: {},
  readOnly: true,
  destructive: false,
  requiresConfirmation: false,
  evidence: 'synthetic',
  warnings: [],
});
const writePlan = (action, path, body = {name: 'x'}) => ({
  ...readPlan(action, path),
  method: action.endsWith('_delete') ? 'DELETE' : 'POST',
  readOnly: false,
  destructive: action.endsWith('_delete'),
  body,
});
const accountRead = () => readPlan('meta_ad_account_id_get', 'act_123', {fields: 'id,business{id}'});
const owned = () => readPlan('meta_business_id_owned_product_catalogs_get', '1001/owned_product_catalogs');
const shared = () => readPlan('meta_business_id_client_product_catalogs_get', '1001/client_product_catalogs');
const sets = id => readPlan('meta_product_catalog_id_product_sets_get', id + '/product_sets');
const catalogRead = (id, edge) => readPlan('meta_product_catalog_id_' + edge + '_get', id + '/' + edge);
const setRead = (id, edge) => readPlan('meta_product_set_id_' + edge + '_get', id + '/' + edge);

function fixture(t) {
  const store = new Store(':memory:', Buffer.alloc(32, 65).toString('base64')),
    admin = {...actor, userId: 'admin', role: 'admin'};
  t.after(() => store.close());
  store.putConnection(
    admin,
    {
      id: loginId,
      tenantId: tenant,
      gateway: 'meta_native_action',
      accounts: ['123'],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic Meta',
      scopes: ['ads_management', 'catalog_management'],
    },
    {accessToken: 'synthetic'},
  );
  const guard = new ScopeGuard(registry, store),
    connection = () => store.connectionsFor(actor).find(c => c.id === loginId);
  const authorize = plan => guard.authorize(plan, connection());
  const observe = (plan, data) => guard.observe(plan, connection(), data);
  // The chain as a caller runs it, each read authorized, then observed.
  const learnBusiness = (business = '1001') => observe(accountRead(), {id: 'act_123', business: {id: business}});
  const learnLists = () => {
    learnBusiness();
    observe(owned(), {
      data: [
        {id: '5001', business: {id: '1001'}},
        {id: '5002', business: {id: '2002'}},
      ],
    });
    observe(shared(), {data: [{id: '5003', business: {id: '2002'}}]});
    observe(sets('5001'), {data: [{id: '6001'}]});
    observe(sets('5003'), {data: [{id: '6002'}]});
  };
  return {store, guard, connection, authorize, observe, learnBusiness, learnLists};
}
const refused = (f, plan) =>
  assert.throws(
    () => f.authorize(plan),
    e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
  );

test('1: the account read, the lists and the sets list open each group of reads, one group at a time', t => {
  const f = fixture(t);
  // Before anything is read, nothing is open.
  refused(f, owned());
  refused(f, catalogRead('5001', 'products'));
  refused(f, setRead('6001', 'products'));
  f.learnBusiness();
  assert.equal(f.authorize(owned()), '123');
  assert.equal(f.authorize(shared()), '123');
  refused(f, catalogRead('5001', 'products'));
  f.observe(owned(), {data: [{id: '5001', business: {id: '1001'}}]});
  for (const edge of [
    'products',
    'diagnostics',
    'event_stats',
    'categories',
    'da_checks',
    'check_batch_request_status',
    'product_sets_batch',
  ])
    assert.equal(f.authorize(catalogRead('5001', edge)), '123', edge);
  refused(f, setRead('6001', 'products'));
  f.observe(sets('5001'), {data: [{id: '6001'}]});
  for (const edge of ['products', 'vehicles', 'hotels', 'flights'])
    assert.equal(f.authorize(setRead('6001', edge)), '123', edge);
});

test('2: a set or catalog of another business, or of no list, is refused', t => {
  const f = fixture(t);
  f.learnLists();
  // 5999 is in neither list; 6999 belongs to a catalog nobody learned; 5002 is listed owned but names another business.
  refused(f, catalogRead('5999', 'products'));
  refused(f, setRead('6999', 'products'));
  refused(f, catalogRead('5002', 'products'));
  // The sets of a catalog nobody learned teach nothing.
  assert.throws(
    () => f.observe(sets('5999'), {data: [{id: '6999'}]}),
    e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
  );
  refused(f, setRead('6999', 'products'));
  // The business of another ad account's read is not this one's: only the account's own read names the business.
  refused(f, readPlan('meta_business_id_owned_product_catalogs_get', '2002/owned_product_catalogs'));
});

test('3: an unreadable link learns nothing', t => {
  for (const [name, body] of [
    ['an error body', {error: {message: 'denied', code: 200}}],
    ['a non-list body', {id: '5001'}],
    ['non-numeric IDs', {data: [{id: 'abc'}, {id: '5001; drop'}, {id: 5001}, {}]}],
  ]) {
    const f = fixture(t);
    f.learnBusiness();
    f.observe(owned(), body);
    refused(f, catalogRead('5001', 'products'));
    // A set list read of an unlearned catalog is refused, so a later set read stays refused too.
    refused(f, sets('5001'));
    refused(f, setRead('6001', 'products'));
    assert.ok(name);
  }
  // An account read without a numeric business learns no business.
  const g = fixture(t);
  for (const body of [{id: 'act_123'}, {id: 'act_123', business: {id: 'x'}}, {id: 'act_123', business: '1001'}])
    g.observe(accountRead(), body);
  refused(g, owned());
});

test('4: a catalog shared in from the businessâ€™s client list is readable, and so are its sets', t => {
  const f = fixture(t);
  f.learnBusiness();
  refused(f, catalogRead('5003', 'products'));
  f.observe(shared(), {data: [{id: '5003', business: {id: '2002'}}, {id: 'zz'}]});
  assert.equal(f.authorize(catalogRead('5003', 'products')), '123');
  assert.equal(f.authorize(sets('5003')), '123');
  f.observe(sets('5003'), {data: [{id: '6002'}]});
  assert.equal(f.authorize(setRead('6002', 'products')), '123');
  // Still refused: a catalog in neither list, and the set of an unlearned catalog.
  refused(f, catalogRead('5999', 'products'));
  refused(f, setRead('6999', 'products'));
});

test('5: the people, permission, other-business, pixel and undocumented edges stay refused on a learned catalog', t => {
  const f = fixture(t);
  f.learnLists();
  for (const edge of [
    'assigned_users',
    'user_tasks',
    'connected_businesses',
    'collaborative_ads_share_settings',
    'dpa_eligible_ad_accounts',
    'check_marketplace_partner_sellers_status',
    'data_sources',
    'external_event_sources',
    'smart_pixel_settings',
    'facets',
  ]) {
    refused(f, catalogRead('5001', edge));
    refused(f, catalogRead('5003', edge));
  }
  // A businessâ€™s people and other edges, and an unlisted set edge.
  for (const edge of ['business_users', 'agencies', 'owned_ad_accounts', 'system_users', 'clients'])
    refused(f, readPlan('meta_business_id_' + edge + '_get', '1001/' + edge));
  refused(f, readPlan('meta_product_set_id_assigned_users_get', '6001/assigned_users'));
  // Another action on a covered path is not claimed either.
  refused(f, readPlan('meta_product_catalog_id_products_get', '5001/assigned_users'));
});

test('6: write routes get no help from the learned keys: the guard decides each exactly as before anything was learned', t => {
  // The reviewed families authorize their own prepared writes (their state reads and the review stand behind them); what must hold is
  // that learning the chain changes no write's outcome.
  const outcome = (f, plan) => {
    try {
      return f.authorize(plan);
    } catch (e) {
      return e.code;
    }
  };
  const writes = [
    writePlan('meta_product_catalog_id_update', '5001'),
    writePlan('meta_product_catalog_id_delete', '5001'),
    writePlan('meta_product_catalog_id_products_create', '5001/products'),
    writePlan('meta_product_catalog_id_product_sets_create', '5001/product_sets'),
    writePlan('meta_product_catalog_id_update', '5003'),
    writePlan('meta_product_set_id_update', '6001'),
    {...catalogRead('5001', 'products'), body: {a: 1}},
    {...catalogRead('5001', 'products'), method: 'POST', readOnly: false},
  ];
  const before = fixture(t),
    after = fixture(t);
  after.learnLists();
  for (const plan of writes) assert.equal(outcome(after, plan), outcome(before, plan), plan.action + ' ' + plan.method);
  // The two plain-read variants, a body or a POST, are refused outright.
  refused(after, writes[6]);
  refused(after, writes[7]);
});
test('7: no bare ID is ever stored, so the ID opens nothing outside the exact routes', t => {
  const f = fixture(t);
  f.learnLists();
  for (const id of ['1001', '5001', '5002', '5003', '6001', '6002'])
    assert.equal(f.store.ownsResource(f.connection(), '123', id), false, id);
  refused(f, readPlan('meta_product_catalog_id_assigned_users_get', '5001/assigned_users'));
  refused(f, readPlan('meta_business_id_business_users_get', '1001/business_users'));
});

test('8: the five-minute window ends the reads', t => {
  const f = fixture(t),
    now = Date.now();
  t.mock.method(Date, 'now', () => now);
  f.learnLists();
  assert.equal(f.authorize(setRead('6001', 'products')), '123');
  t.mock.method(Date, 'now', () => now + 5 * 60 * 1000 + 1);
  refused(f, catalogRead('5001', 'products'));
  refused(f, setRead('6001', 'products'));
  refused(f, owned());
});

test('9: the refusal names the field, and the first read that settles the way in', async t => {
  const store = new Store(':memory:', Buffer.alloc(32, 66).toString('base64')),
    requests = [],
    admin = {...actor, userId: 'admin', role: 'admin'};
  t.after(() => store.close());
  store.putConnection(
    admin,
    {
      id: loginId,
      tenantId: tenant,
      gateway: 'meta_native_action',
      accounts: ['123'],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic Meta',
      scopes: ['ads_management', 'catalog_management'],
    },
    {accessToken: 'synthetic'},
  );
  const service = new MirrorService(
    registry,
    store,
    new NativeTransport(
      async input => {
        requests.push(new URL(String(input)).pathname);
        return Response.json({id: 'act_123', business: {id: '1001'}});
      },
      async () => {},
    ),
    undefined,
    {allowWrites: false},
  );
  const call = (action, path_params) =>
    service.call('meta_native_action', {action, account_id: '123', connection_id: loginId, path_params}, actor);
  const account = {
    tool: 'meta_native_action',
    arguments: {
      action: 'meta_ad_account_id_get',
      account_id: '123',
      connection_id: loginId,
      query: {fields: 'id,business{id}'},
    },
  };
  for (const [action, params, field] of [
    ['meta_business_id_owned_product_catalogs_get', {business_id: '1001'}, 'business_id'],
    ['meta_product_catalog_id_products_get', {product_catalog_id: '5001'}, 'product_catalog_id'],
    ['meta_product_set_id_products_get', {product_set_id: '6001'}, 'product_set_id'],
  ]) {
    const out = await call(action, params);
    assertRefused(out, 'RESOURCE_SCOPE_REQUIRED');
    assert.equal(out.error.details.field, field, action);
    assert.deepEqual(out.error.details.ownership_reads, [account], action);
    assert.match(out.error.message, /owned or shared in|own business/, action);
    assert.doesNotMatch(out.error.message, /not readable/, action);
    assert.doesNotMatch(JSON.stringify(out.error.details), /meta_campaign_list/, action);
  }
  assert.deepEqual(requests, [], 'nothing was sent');
  // The same refusal of a path outside the covered routes keeps its candidate lists and carries no field.
  const other = await call('meta_campaign_id_get', {campaign_id: '777'});
  assertRefused(other, 'RESOURCE_SCOPE_REQUIRED');
  assert.equal(other.error.details.field, undefined);
});

test('10: a field that would return an excluded edge inline, or nest, is refused INVALID_ARGUMENT, even for an owned catalog, and teaches nothing', t => {
  const f = fixture(t);
  f.learnLists();
  const bad = [
    'id,assigned_users',
    'id,agencies',
    'id,agency_collaborative_ads_share_settings',
    'id,capabilities_disabled_by_user',
    'id,Creator_User',
    'id,ad_account_x',
    'id,access_token',
    'id,user_tasks',
    'ASSIGNED_USERS',
    'business{id,name}',
    'products.limit(1)',
    'id,products{id}',
    'id,,name',
    '',
    'id name',
  ];
  const withFields = (plan, fields) => ({...plan, query: {fields}});
  for (const fields of bad)
    for (const plan of [
      owned(),
      shared(),
      sets('5001'),
      catalogRead('5001', 'products'),
      setRead('6001', 'products'),
    ]) {
      assert.throws(
        () => f.authorize(withFields(plan, fields)),
        e => assertRefused(e, 'INVALID_ARGUMENT') && e.details.field === 'fields',
        fields + ' on ' + plan.action,
      );
      // The guard authorizes before it observes, so the refused read teaches nothing.
      assert.throws(
        () => f.observe(withFields(plan, fields), {data: [{id: '7777'}]}),
        e => assertRefused(e, 'INVALID_ARGUMENT'),
      );
    }
  for (const key of ['product_catalogs/7777', 'product_sets/7777', '7777'])
    assert.equal(f.store.ownsResource(f.connection(), '123', key), false, key);
  // An array is no field list either.
  assert.throws(
    () => f.authorize({...owned(), query: {fields: ['id']}}),
    e => assertRefused(e, 'INVALID_ARGUMENT'),
  );
  // Plain fields, the business among them, still read and learn.
  const g = fixture(t);
  g.learnBusiness();
  const listing = {...owned(), query: {fields: 'id,name,business'}};
  assert.equal(g.authorize(listing), '123');
  g.observe(listing, {data: [{id: '5001', name: 'Shop', business: {id: '1001'}}]});
  assert.equal(g.authorize({...catalogRead('5001', 'products'), query: {fields: 'id,name,price', limit: 10}}), '123');
});

test('11: fields sent as an array are joined by the compiler, so a plain array is read and an array naming an excluded edge is refused', async t => {
  const store = new Store(':memory:', Buffer.alloc(32, 67).toString('base64')),
    requests = [];
  t.after(() => store.close());
  store.putConnection(
    {...actor, userId: 'admin', role: 'admin'},
    {
      id: loginId,
      tenantId: tenant,
      gateway: 'meta_native_action',
      accounts: ['123'],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic Meta',
      scopes: ['ads_management', 'catalog_management'],
    },
    {accessToken: 'synthetic'},
  );
  const service = new MirrorService(
    registry,
    store,
    new NativeTransport(
      async input => {
        const url = new URL(String(input));
        requests.push({path: url.pathname, fields: url.searchParams.get('fields')});
        return Response.json(
          url.pathname === p('act_123')
            ? {id: 'act_123', business: {id: '1001'}}
            : {data: [{id: '5001', name: 'Shop'}]},
        );
      },
      async () => {},
    ),
    undefined,
    {allowWrites: false},
  );
  const call = (action, extra) =>
    service.call('meta_native_action', {action, account_id: '123', connection_id: loginId, ...extra}, actor);
  const account = await call('meta_ad_account_id_get', {fields: 'id,business{id}'});
  assert.equal(account.success, true, JSON.stringify(account.error));
  const owned = 'meta_business_id_owned_product_catalogs_get',
    business = {path_params: {business_id: '1001'}};
  const plain = await call(owned, {...business, fields: ['id', 'name']});
  assert.equal(plain.success, true, JSON.stringify(plain.error));
  assert.equal(requests.at(-1).fields, 'id,name', 'the compiled query.fields is the joined string');
  const sent = requests.length;
  for (const fields of [['id', 'assigned_users'], ['id', 'business{id,name}'], ['products.limit(1)']]) {
    const out = await call(owned, {...business, fields});
    assertRefused(out, 'INVALID_ARGUMENT');
    assert.equal(out.error.details.field, 'fields');
  }
  assert.equal(requests.length, sent, 'nothing was sent');
});
