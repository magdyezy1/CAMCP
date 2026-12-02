import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {bindTiktokCatalog, isTiktokCatalogBound} from '../dist/src/tiktok-catalog-scope.js';
import {tiktokCreated} from '../dist/src/tiktok-write-reconciliation.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * Creating, renaming and deleting TikTok catalogs (r25-m4b-catalogs, stage B). The fixtures follow TikTok's pages as read on
 * 2026-11-29: create-a-catalog, update-the-name-of-a-catalog, delete-a-catalog and get-catalogs (all v1.3), and the
 * product set, feed and product reads that a delete asks first. Every ID is synthetic.
 */
const TIKTOK = '39393939-3939-4393-9393-393939393939',
  gateway = 'tiktok_native_action',
  account = '123',
  bc = '9001',
  registry = new Registry();
const actor = {tenantId: 'tiktok-catalogs', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  key = Buffer.alloc(32, 98).toString('base64');
const createBody = {
  bc_id: bc,
  name: 'DNU test catalog',
  catalog_type: 'ECOM',
  catalog_conf: {region_code: 'US', currency: 'USD'},
};
function fixture(mode = '', {bound = true, policy = {}} = {}) {
  const store = new Store(':memory:', key);
  const connection = {
    id: TIKTOK,
    tenantId: actor.tenantId,
    gateway,
    accounts: [account],
    writeAccounts: [account],
    enabled: true,
    label: 'Synthetic TikTok',
    scopes: [],
  };
  store.putConnection(owner, connection, {accessToken: 'synthetic'});
  if (bound) bindTiktokCatalog(store, owner, connection, {account_id: account, bc_id: bc});
  saveSpendPolicy(store, owner, {
    gateway,
    account_id: account,
    connection_id: TIKTOK,
    confirmed: true,
    policy,
  });
  const catalogs = [{catalog_id: '5001', catalog_name: 'Existing catalog', catalog_type: 'ECOM', country: 'US'}];
  const held = {sets: 0, feeds: 0, products: 0};
  let next = 5100,
    writes = 0,
    n = 0;
  const requests = [],
    sent = [];
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const row = c => ({
    catalog_id: c.catalog_id,
    catalog_name: c.catalog_name,
    catalog_type: c.catalog_type,
    catalog_conf: {country: c.country, currency: 'USD'},
    create_time: c.create_time ?? '2026-01-01 00:00:00',
    bc_info: {bc_id: bc},
  });
  const transport = new NativeTransport(async (raw, init = {}) => {
    const u = new URL(String(raw)),
      path = u.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET',
      q = k => u.searchParams.get(k);
    requests.push(method + ' ' + path);
    // Item 9 (r25-auto-attach-tiktok-writes): a create in an unbound Business Center is admitted only when these two reads
    // show the Business Center is the login's and lists the advertiser; here it lists none, so the create is still refused.
    if (method === 'GET' && path === '/v1.3/bc/get/')
      return ok({list: [{bc_info: {bc_id: bc}}], page_info: {page: 1, total_page: 1}});
    if (method === 'GET' && path === '/v1.3/bc/asset/get/') return ok({list: [], page_info: {page: 1, total_page: 1}});
    // TikTok's two reference lists a create is checked against (r25-tiktok-catalog-regions): synthetic codes; only the regions take a bc_id.
    if (method === 'GET' && path === '/v1.3/catalog/location_currency/get/')
      return ok({list: [{location: 'US', currency: ['USD']}]});
    if (method === 'GET' && path === '/v1.3/catalog/available_country/get/') {
      assert.equal(q('bc_id'), bc);
      return ok({region_codes: ['US']});
    }
    if (method === 'GET') {
      assert.equal(q('bc_id'), bc);
      if (path === '/v1.3/catalog/get/') {
        const only = q('catalog_id'),
          list = catalogs.filter(c => !only || c.catalog_id === only);
        const page = Number(q('page') || 1),
          served = 2;
        return ok({
          list: list.slice((page - 1) * served, page * served).map(row),
          page_info: {
            page,
            page_size: served,
            total_number: list.length,
            total_page: mode === 'endless' ? 99 : Math.max(1, Math.ceil(list.length / served)),
          },
        });
      }
      if (path === '/v1.3/catalog/set/get/')
        return ok({list: Array.from({length: held.sets}, (_, i) => ({product_set_id: String(i + 1)}))});
      if (path === '/v1.3/catalog/feed/get/')
        return ok({feed_list: Array.from({length: held.feeds}, (_, i) => ({feed_id: String(i + 1)}))});
      if (path === '/v1.3/catalog/product/get/')
        return ok({list: [], page_info: {page: 1, page_size: 1, total_number: held.products, total_page: 1}});
      throw new Error('Unexpected TikTok read ' + path);
    }
    const b = JSON.parse(init.body);
    writes++;
    sent.push({path, body: b});
    if (mode === 'error')
      return Response.json({code: 40118, message: 'not on the allowlist', request_id: 'r' + ++n, data: {}});
    if (path === '/v1.3/catalog/create/') {
      const id = String(next++);
      if (mode !== 'ignore')
        catalogs.push({
          catalog_id: id,
          catalog_name: b.name,
          catalog_type: b.catalog_type,
          country: b.catalog_conf.region_code,
          create_time: new Date().toISOString().slice(0, 19).replace('T', ' '),
        });
      return ok(mode === 'noid' ? {} : {catalog_id: id});
    }
    if (path === '/v1.3/catalog/update/') {
      catalogs.find(c => c.catalog_id === b.catalog_id).catalog_name = b.name;
      return ok({catalog_id: b.catalog_id});
    }
    if (path === '/v1.3/catalog/delete/') {
      if (mode !== 'ignore')
        catalogs.splice(
          catalogs.findIndex(c => c.catalog_id === b.catalog_id),
          1,
        );
      return ok({catalog_id: b.catalog_id});
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const prepare = (action, payload) =>
    service.call(
      'amcp_write',
      {action: 'prepare', gateway, connection_id: TIKTOK, arguments: {action, account_id: account, payload}},
      actor,
    );
  const execute = (p, extra = {}) =>
    service.call(
      'amcp_write',
      {
        action: 'execute',
        review_id: p.data.review_id,
        idempotency_key: p.data.idempotency_key,
        confirmed: true,
        ...extra,
      },
      actor,
    );
  const verify = p => service.call('amcp_campaign', {action: 'verify', review_id: p.data.review_id}, actor);
  const read = (action, params) =>
    service.call('tiktok_native_action', {action, advertiser_id: account, connection_id: TIKTOK, params}, actor);
  return {
    store,
    connection,
    catalogs,
    held,
    requests,
    sent,
    prepare,
    execute,
    verify,
    read,
    writes: () => writes,
  };
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 900));
  return r;
};

test('a catalog is created in a bound Business Center, verifies by its new name, and the receipt binds it', async () => {
  {
    const f = fixture();
    try {
      const p = ok(await f.prepare('tiktok_catalog_create', createBody));
      assert.equal(p.data.creative_impact.scope, 'catalog');
      assert.equal(p.data.creative_impact.existing_catalogs, 1);
      ok(await f.execute(p));
      // r25-tiktok-catalog-country: the body also carries `country`, equal to the region (tests/tiktok-catalog-country.test.mjs).
      assert.deepEqual(f.sent, [
        {
          path: '/v1.3/catalog/create/',
          body: {...createBody, catalog_conf: {...createBody.catalog_conf, country: 'US'}},
        },
      ]);
      const made = f.catalogs.at(-1);
      assert.equal(isTiktokCatalogBound(f.store, f.connection, account, bc, made.catalog_id), true);
      assert.equal(isTiktokCatalogBound(f.store, f.connection, account, bc, '5001'), false);
      assert.equal(ok(await f.verify(p)).data.status, 'verified');
      assert.equal((await f.execute(p)).data.replayed, true);
      assert.equal(f.writes(), 1);
    } finally {
      f.store.close();
    }
  }
});

test('a catalog AMCP created is renamed and deleted by its receipt binding; a delete reads what it holds first', async () => {
  const f = fixture();
  try {
    ok(await f.execute(ok(await f.prepare('tiktok_catalog_create', createBody))));
    const id = f.catalogs.at(-1).catalog_id;
    const rename = ok(await f.prepare('tiktok_catalog_update', {bc_id: bc, catalog_id: id, name: 'DNU renamed'}));
    assert.equal(rename.data.creative_impact.new_name, 'DNU renamed');
    ok(await f.execute(rename));
    assert.equal(f.catalogs.at(-1).catalog_name, 'DNU renamed');
    assert.equal(ok(await f.verify(rename)).data.status, 'verified');
    f.requests.length = 0;
    const del = ok(await f.prepare('tiktok_catalog_delete', {bc_id: bc, catalog_id: id}));
    assert.deepEqual(
      f.requests.filter(r => r.startsWith('GET')),
      [
        'GET /v1.3/catalog/get/',
        'GET /v1.3/catalog/set/get/',
        'GET /v1.3/catalog/feed/get/',
        'GET /v1.3/catalog/product/get/',
      ],
    );
    assert.equal(del.data.creative_impact.products, 0);
    ok(await f.execute(del));
    assert.equal(
      f.catalogs.some(c => c.catalog_id === id),
      false,
    );
    assert.equal(ok(await f.verify(del)).data.status, 'verified');
  } finally {
    f.store.close();
  }
});

test('refused: an unbound Business Center or catalog, before any request', async () => {
  const f = fixture('', {bound: false});
  try {
    assertRefused(await f.prepare('tiktok_catalog_create', createBody), 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
    // Nothing of the catalog API was asked: only the Business Center membership reads (item 9), which listed no advertiser.
    assert.ok(
      f.requests.every(r => r.startsWith('GET /v1.3/bc/')),
      f.requests.join(', '),
    );
  } finally {
    f.store.close();
  }
  const g = fixture();
  try {
    // The Business Center is bound, the existing catalog is not: its rename and delete are refused, and so is its read.
    for (const [action, payload] of [
      ['tiktok_catalog_update', {bc_id: bc, catalog_id: '5001', name: 'Mine now'}],
      ['tiktok_catalog_delete', {bc_id: bc, catalog_id: '5001'}],
    ])
      assertRefused(await g.prepare(action, payload), 'RESOURCE_SCOPE_REQUIRED', {writes: g.writes});
    assertRefused(await g.prepare('tiktok_catalog_create', {...createBody, bc_id: '9002'}), 'RESOURCE_SCOPE_REQUIRED', {
      writes: 0,
    });
    // The two bound-catalog refusals read nothing; the create in another Business Center asked only the login's own list.
    assert.deepEqual(g.requests, ['GET /v1.3/bc/get/']);
  } finally {
    g.store.close();
  }
});

test('refused: fields the page leaves open, an unknown field, a bad type and name, before any request', async () => {
  const f = fixture();
  try {
    for (const [payload, field] of [
      // A top-level `channel` is refused as before; the page puts it inside catalog_conf (r25-tiktok-catalog-country admits that one).
      [{...createBody, channel: 'CLIENT'}, 'channel'],
      [{...createBody, additional_config_list: []}, 'additional_config_list'],
      [
        {...createBody, catalog_conf: {...createBody.catalog_conf, is_multi_country: true}},
        'catalog_conf.is_multi_country',
      ],
      [{...createBody, extra: 1}, 'extra'],
      [{...createBody, catalog_type: 'SHOES'}, 'catalog_type'],
      [{...createBody, name: 'x'.repeat(129)}, 'name'],
      // r25-tiktok-catalog-regions: a currency that is left out (no key) is no longer a shape refusal, it is looked up in TikTok's list of
      // locations and currencies when the review is prepared (tests/tiktok-catalog-regions.test.mjs). A currency that is given but is no
      // text is still refused before any request, as the row it replaces was.
      [{...createBody, catalog_conf: {region_code: 'US', currency: ''}}, 'catalog_conf.currency'],
      [{...createBody, catalog_conf: {region_code: 'US', currency: '  '}}, 'catalog_conf.currency'],
      [{...createBody, catalog_conf: {region_code: 'US', currency: null}}, 'catalog_conf.currency'],
      [{...createBody, catalog_conf: {currency: 'USD'}}, 'catalog_conf.region_code'],
    ]) {
      const r = await f.prepare('tiktok_catalog_create', payload);
      assertRefused(r, 'INVALID_TIKTOK_CATALOG', {writes: f.writes});
      assert.equal(r.error.details.field, field);
    }
    assert.equal(f.requests.length, 0);
  } finally {
    f.store.close();
  }
});

test('refused after reading: a taken name, a catalog that is not the Business Center’s, an unchanged name', async () => {
  const f = fixture();
  try {
    bindTiktokCatalog(f.store, owner, f.connection, {account_id: account, bc_id: bc, catalog_id: '5001'});
    bindTiktokCatalog(f.store, owner, f.connection, {account_id: account, bc_id: bc, catalog_id: '5999'});
    assertRefused(
      await f.prepare('tiktok_catalog_create', {...createBody, name: 'existing CATALOG'}),
      'CONFIGURATION_EXISTS',
      {writes: f.writes},
    );
    assertRefused(
      await f.prepare('tiktok_catalog_update', {bc_id: bc, catalog_id: '5999', name: 'Ghost'}),
      'STATE_NOT_FOUND',
      {writes: f.writes},
    );
    assertRefused(
      await f.prepare('tiktok_catalog_update', {bc_id: bc, catalog_id: '5001', name: 'Existing catalog'}),
      'INVALID_TIKTOK_CATALOG',
      {writes: f.writes},
    );
  } finally {
    f.store.close();
  }
});

test('a delete is refused while the catalog holds products, product sets or feeds, and nothing is sent', async () => {
  for (const held of ['sets', 'feeds', 'products']) {
    const f = fixture();
    try {
      bindTiktokCatalog(f.store, owner, f.connection, {account_id: account, bc_id: bc, catalog_id: '5001'});
      f.held[held] = 2;
      const r = await f.prepare('tiktok_catalog_delete', {bc_id: bc, catalog_id: '5001'});
      assertRefused(r, 'STATE_TARGET_MISMATCH', {writes: f.writes});
      assert.equal(r.error.details[held === 'sets' ? 'product_sets' : held], 2);
      assert.equal(r.error.details.next_calls.length, 3);
      assert.match(r.error.details.next_calls[0], /tiktok_catalog_product_delete/);
    } finally {
      f.store.close();
    }
  }
});

test('allow_deletion:false refuses the delete at prepare and a saved one at execute; a rename is not affected', async () => {
  const f = fixture();
  try {
    bindTiktokCatalog(f.store, owner, f.connection, {account_id: account, bc_id: bc, catalog_id: '5001'});
    const saved = ok(await f.prepare('tiktok_catalog_delete', {bc_id: bc, catalog_id: '5001'}));
    saveSpendPolicy(f.store, owner, {
      gateway,
      account_id: account,
      connection_id: TIKTOK,
      confirmed: true,
      policy: {allow_deletion: false},
    });
    assertRefused(
      await f.prepare('tiktok_catalog_delete', {bc_id: bc, catalog_id: '5001'}),
      'POLICY_DELETION_FORBIDDEN',
      {
        writes: 0,
      },
    );
    assertRefused(await f.execute(saved), 'POLICY_DELETION_FORBIDDEN', {writes: f.writes});
    ok(await f.prepare('tiktok_catalog_update', {bc_id: bc, catalog_id: '5001', name: 'Renamed'}));
  } finally {
    f.store.close();
  }
});

test('TikTok’s 40118 on an allowlisted catalog type is a rejected create with nothing recorded as made', async () => {
  const f = fixture('error');
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', {...createBody, catalog_type: 'MINI_SERIES'}));
    const r = await f.execute(p);
    assertRefused(r, 'PROVIDER_ACCESS_DENIED');
    assert.equal(f.catalogs.length, 1);
    assert.equal(
      f.store.repo('catalog_resource_binding', actor.tenantId).list().length,
      1,
      'only the administrator’s Business Center binding exists',
    );
  } finally {
    f.store.close();
  }
});

test('a lost create answer is reconciled by name from the Business Center’s catalog list', async () => {
  const f = fixture();
  try {
    const plan = {gateway, accountId: account, method: 'POST', path: '/v1.3/catalog/create/', body: createBody};
    const claimedAt = Date.now();
    const lookup = tiktokCreated(plan, (path, query) => ({gateway, method: 'GET', path, query, headers: {}}), {
      state: [],
      claimedAt,
    });
    assert.equal(lookup.reads[0].path, '/v1.3/catalog/get/');
    assert.equal(lookup.reads[0].query.bc_id, bc);
    const stamp = new Date(claimedAt + 1000).toISOString().slice(0, 19).replace('T', ' ');
    const answer = rows => ({
      data: {
        code: 0,
        data: {list: rows, page_info: {page: 1, page_size: 100, total_number: rows.length, total_page: 1}},
      },
    });
    const mine = {
      catalog_id: '5200',
      catalog_name: createBody.name,
      catalog_type: 'ECOM',
      catalog_conf: {country: 'US', currency: 'USD'},
      create_time: stamp,
    };
    const hit = lookup.match([answer([mine])]);
    assert.deepEqual(
      hit.found.map(x => x.id),
      ['5200'],
    );
    assert.equal(hit.complete, true);
    assert.equal(lookup.receipt(hit.found).data.catalog_id, '5200');
    // Another catalog of that name made long before is no match; an undated one is a doubt, never created.
    const old = lookup.match([answer([{...mine, create_time: '2020-01-01 00:00:00'}])]);
    assert.equal(old.found.length + old.undated.length, 0);
    const undated = lookup.match([answer([{...mine, create_time: undefined}])]);
    assert.equal(undated.found.length, 0);
    assert.equal(undated.undated.length, 1);
    // A same-name catalog of another type or currency is another object, a doubt.
    const other = lookup.match([answer([{...mine, catalog_type: 'HOTEL'}])]);
    assert.equal(other.found.length, 0);
    assert.equal(other.undated.length, 1);
  } finally {
    f.store.close();
  }
});

test('the two qualified set reads accept a bound catalog and still refuse an unbound one', async () => {
  const f = fixture();
  try {
    const params = {bc_id: bc, catalog_id: '5001'};
    assertRefused(await f.read('tiktok_catalog_set_get', params), 'RESOURCE_SCOPE_REQUIRED');
    bindTiktokCatalog(f.store, owner, f.connection, {account_id: account, bc_id: bc, catalog_id: '5001'});
    const r = await f.read('tiktok_catalog_set_get', params);
    assert.notEqual(r.error?.code, 'RESOURCE_SCOPE_REQUIRED', JSON.stringify(r).slice(0, 400));
  } finally {
    f.store.close();
  }
});

test('a created catalog that is not yet bound is bound by the read-back that finds it, as after an accepted reconciliation (review S3-1)', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', createBody));
    ok(await f.execute(p));
    const id = f.catalogs.at(-1).catalog_id;
    // A reconciled create never reached the receipt that binds: take that binding away to be in the same state.
    for (const row of f.store.repo('catalog_resource_binding', actor.tenantId).findBy('catalog_id', id))
      f.store.repo('catalog_resource_binding', actor.tenantId).delete(row.id);
    assert.equal(isTiktokCatalogBound(f.store, f.connection, account, bc, id), false);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    assert.equal(isTiktokCatalogBound(f.store, f.connection, account, bc, id), true);
  } finally {
    f.store.close();
  }
});

test('a read-back that does not find the created catalog binds nothing (review S3-1)', async () => {
  const f = fixture('ignore');
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', createBody));
    ok(await f.execute(p));
    // The receipt named a catalog the list never shows: drop the receipt binding, as for an accepted reconciliation.
    for (const row of f.store.repo('catalog_resource_binding', actor.tenantId).findBy('origin', 'receipt'))
      f.store.repo('catalog_resource_binding', actor.tenantId).delete(row.id);
    const v = await f.verify(p);
    assert.notEqual(v.data?.status, 'verified');
    assert.equal(f.store.repo('catalog_resource_binding', actor.tenantId).findBy('origin', 'receipt').length, 0);
  } finally {
    f.store.close();
  }
});
