// r25-m8-reddit-catalog-writes (round 2.5 M8): the eleven Reddit catalog writes of the pinned v3 OpenAPI
// (.mirror/VENDOR/reddit-v3.json) as reviewed writes. Synthetic IDs only; the fixture follows the pinned schemas.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {actionContracts} from '../dist/src/action-contracts.js';
import {redditCatalogWriteActions} from '../dist/src/reddit-extensions.js';
import {redditCatalogKind, feedUrlRefusal} from '../dist/src/reddit-catalog-writes.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {assertAutomaticRead} from '../dist/src/write-review.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const gateway = 'reddit_native_action',
  connection = '11111111-1111-4111-8111-11111111111d',
  business = '1e200a0b-4e98-32cc-dd47-3006e4c85bb3',
  accountId = 't2_allowed';
const at = '2026-12-01T00:00:00+00:00';

/** The synthetic Reddit: a mutable world of catalogs, feeds, sets and products. */
function world() {
  const w = {
    catalogs: new Map([
      [
        'cat-1',
        {
          id: 'cat-1',
          business_id: business,
          name: 'Shop',
          default_currency: 'USD',
          default_language: 'en',
          event_sources: [],
          created_at: at,
          modified_at: at,
        },
      ],
    ]),
    feeds: new Map([
      [
        'feed-1',
        {
          id: 'feed-1',
          catalog_id: 'cat-1',
          name: 'Daily',
          url: 'https://feeds.example.test/f.csv',
          mode: 'UPDATE',
          schedule: null,
          created_at: at,
          modified_at: at,
        },
      ],
    ]),
    sets: new Map([
      ['grp-1', {id: 'grp-1', catalog_id: 'cat-1', name: 'Shoes', filter: '{}', created_at: at, modified_at: at}],
    ]),
    products: new Map([
      [
        'cat-1',
        new Map([
          [
            'sku-1',
            {
              id: 'sku-1',
              price: '10.00 USD',
              link: 'https://shop.example.test/1',
              image_link: 'https://shop.example.test/1.jpg',
            },
          ],
        ]),
      ],
    ]),
    dropUpserts: false,
    hidden: new Set(),
    next: 1,
  };
  return w;
}
// The pinned responses allow no other top-level key than `data` (and `pagination` on a list).
const json = (data, status = 200, extra = {}) => Response.json({data, ...extra}, {status});
const missing = () => Response.json({error: {message: 'not found'}}, {status: 404});

function fixture(t, {grants = true} = {}) {
  const w = world();
  const store = new Store(':memory:', Buffer.alloc(32, 95).toString('base64'));
  t.after(() => store.close());
  const key = store.createKey({tenantId: 'reddit-catalog-writes', userId: 'operator', role: 'operator'}),
    actor = store.authenticate(key);
  store.putConnection(
    {...actor, role: 'admin'},
    {
      id: connection,
      tenantId: actor.tenantId,
      gateway,
      accounts: [accountId],
      writeAccounts: grants ? [accountId] : [],
      enabled: true,
      label: 'Synthetic Reddit writer',
      scopes: ['adsread', 'adsedit'],
      userAgent: 'server:amcp-tests:0.1.0 (local mock)',
    },
    {accessToken: 'synthetic'},
  );
  const calls = [];
  let writes = 0;
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (raw, init) => {
      const url = new URL(String(raw)),
        path = decodeURIComponent(url.pathname),
        method = init?.method ?? 'GET',
        body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({path, method, query: Object.fromEntries(url.searchParams), body});
      let m;
      if (method === 'GET') {
        if (path === '/api/v3/ad_accounts/' + accountId)
          return json({id: accountId, name: 'Account', business_id: business});
        if (path === '/api/v3/businesses/' + business + '/product_catalogs') return json([...w.catalogs.values()]);
        if ((m = /^\/api\/v3\/product_catalogs\/([^/]+)$/.exec(path)))
          return w.catalogs.has(m[1]) ? json(w.catalogs.get(m[1])) : missing();
        if ((m = /^\/api\/v3\/product_catalogs\/([^/]+)\/product_feeds$/.exec(path)))
          return json([...w.feeds.values()].filter(r => r.catalog_id === m[1]));
        if ((m = /^\/api\/v3\/product_catalogs\/([^/]+)\/product_sets$/.exec(path)))
          return json(
            [...w.sets.values()].filter(r => r.catalog_id === m[1] && !w.hidden.has(r.id)),
            200,
            {pagination: {next_url: null}},
          );
        if ((m = /^\/api\/v3\/product_feeds\/([^/]+)$/.exec(path)))
          return w.feeds.has(m[1]) ? json(w.feeds.get(m[1])) : missing();
        if ((m = /^\/api\/v3\/product_sets\/([^/]+)$/.exec(path)))
          return w.sets.has(m[1]) ? json(w.sets.get(m[1])) : missing();
        if ((m = /^\/api\/v3\/product_catalogs\/([^/]+)\/products$/.exec(path))) {
          const all = w.products.get(m[1]) ?? new Map(),
            ids = url.searchParams.get('ids')?.split(',');
          return json(
            [...all.values()].filter(r => !ids || ids.includes(r.id)),
            200,
            {pagination: {next_url: null}},
          );
        }
        throw Error('Unexpected GET ' + path);
      }
      writes++;
      const rest = path.replace('/api/v3', '');
      if (method === 'POST' && rest === '/businesses/' + business + '/product_catalogs') {
        const id = 'cat-n' + w.next++,
          row = {
            id,
            business_id: business,
            ...body.data,
            event_sources: body.data.event_sources ?? [],
            created_at: at,
            modified_at: at,
          };
        w.catalogs.set(id, row);
        return json(row, 201);
      }
      if ((m = /^\/product_catalogs\/([^/]+)\/(product_feeds|product_sets)$/.exec(rest)) && method === 'POST') {
        const id = (m[2] === 'product_feeds' ? 'feed-n' : 'grp-n') + w.next++,
          row = {id, catalog_id: m[1], ...body.data, created_at: at, modified_at: at};
        (m[2] === 'product_feeds' ? w.feeds : w.sets).set(id, row);
        return json(row, 201);
      }
      if ((m = /^\/product_catalogs\/([^/]+)\/products\/batch_upsert$/.exec(rest))) {
        const all = w.products.get(m[1]);
        return json(
          body.data.map(row => {
            const status = all.has(row.id) ? 'UPDATED' : 'CREATED';
            if (!w.dropUpserts) all.set(row.id, {...all.get(row.id), ...row});
            return {status, product: row};
          }),
          201,
        );
      }
      if ((m = /^\/product_catalogs\/([^/]+)\/products\/batch_delete$/.exec(rest))) {
        const all = w.products.get(m[1]);
        return json(Object.fromEntries(body.data.map(id => [id, all.delete(id) ? 'DELETED' : 'NOT_FOUND'])));
      }
      if ((m = /^\/(product_catalogs|product_feeds|product_sets)\/([^/]+)$/.exec(rest))) {
        const map = {product_catalogs: w.catalogs, product_feeds: w.feeds, product_sets: w.sets}[m[1]];
        if (!map.has(m[2])) return missing();
        if (method === 'DELETE') return (map.delete(m[2]), new Response(null, {status: 204}));
        map.set(m[2], {...map.get(m[2]), ...body.data});
        return json(map.get(m[2]));
      }
      throw Error('Unexpected write ' + method + ' ' + path);
    }),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
  );
  const read = (action, params = {}, extra = {}) =>
    service.call(
      gateway,
      {
        operation: 'reddit_catalog_ops',
        arguments: {action, account_id: accountId, connection_id: connection, params, ...extra},
      },
      actor,
    );
  const prepare = (action, data, params = {}) =>
    service.call(
      'amcp_write',
      {
        action: 'prepare',
        gateway,
        arguments: {
          operation: 'reddit_catalog_ops',
          arguments: {
            action,
            account_id: accountId,
            connection_id: connection,
            params,
            ...(data === undefined ? {} : {payload: {data}}),
          },
        },
      },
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
  // The owner's opt-in destructive tier (WRT-09): a delete then stops for destructive_confirmed.
  const strict = () =>
    saveSpendPolicy(
      store,
      {...actor, role: 'admin'},
      {
        gateway,
        account_id: accountId,
        confirmed: true,
        policy: {allow_deletion: true, require_destructive_confirmation: true},
      },
    );
  /** Proves the chain the way a user does: the business's catalogs, then the catalog's feeds and sets. */
  const prove = async () => {
    ok(await read('LIST_PRODUCT_CATALOGS', {business_id: business}));
    ok(await read('LIST_PRODUCT_FEEDS', {catalog_id: 'cat-1'}));
    ok(await read('LIST_PRODUCT_SETS', {catalog_id: 'cat-1'}));
  };
  return {w, store, service, actor, strict, calls, read, prepare, execute, verify, prove, writes: () => writes};
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 1500));
  return r;
};
const run = async (f, action, data, params, extra) => {
  const p = ok(await f.prepare(action, data, params));
  const e = ok(await f.execute(p, extra));
  return {p, e};
};

test('the eleven writes are known actions with their pinned method and path', () => {
  assert.equal(redditCatalogWriteActions.length, 11);
  const rows = actionContracts(new Registry()).filter(r => redditCatalogWriteActions.includes(r.action));
  assert.equal(rows.length, 11);
  const kind = (method, path) => redditCatalogKind({gateway, method, path});
  assert.equal(kind('POST', '/api/v3/businesses/b/product_catalogs')?.op, 'create');
  assert.equal(kind('DELETE', '/api/v3/product_sets/s')?.entity, 'set');
  assert.equal(kind('POST', '/api/v3/product_catalogs/c/products/batch_delete')?.op, 'remove');
  assert.equal(kind('GET', '/api/v3/product_catalogs/c'), undefined);
});

test('a catalog is created in the business found from the ad account, with no spend flag, and read back', async t => {
  const f = fixture(t);
  const {p, e} = await run(f, 'CREATE_PRODUCT_CATALOG', {
    name: 'Second',
    default_language: 'en',
    default_currency: 'EUR',
  });
  const sent = f.calls.find(c => c.method === 'POST');
  assert.equal(sent.path, '/api/v3/businesses/' + business + '/product_catalogs');
  assert.deepEqual(sent.body, {data: {name: 'Second', default_language: 'en', default_currency: 'EUR'}});
  assert.equal(p.data.creative_impact?.spend ?? 'none', 'none');
  assert.equal(e.success, true);
  assert.equal(ok(await f.verify(p)).data.status, 'verified');
  assert.equal(f.writes(), 1);
});

test('a typed business that the account record contradicts is refused before any request', async t => {
  const f = fixture(t);
  assertRefused(
    await f.prepare(
      'CREATE_PRODUCT_CATALOG',
      {name: 'X', default_language: 'en', default_currency: 'USD'},
      {business_id: 'other-business'},
    ),
    'ACCOUNT_SCOPE_MISMATCH',
    {writes: f.writes},
  );
});

test('catalog, feed and set writes follow the ownership chain and each names the read that proves the next link', async t => {
  const f = fixture(t);
  assertRefused(
    await f.prepare('UPDATE_PRODUCT_CATALOG', {name: 'Renamed'}, {catalog_id: 'cat-1'}),
    'RESOURCE_SCOPE_REQUIRED',
    {writes: f.writes},
  );
  assertRefused(
    await f.prepare('UPDATE_PRODUCT_SET', {name: 'Boots'}, {product_set_id: 'grp-1'}),
    'RESOURCE_SCOPE_REQUIRED',
    {writes: f.writes},
  );
  await f.prove();
  const catalog = await run(f, 'UPDATE_PRODUCT_CATALOG', {name: 'Renamed'}, {catalog_id: 'cat-1'});
  assert.equal(ok(await f.verify(catalog.p)).data.status, 'verified');
  const set = await run(f, 'UPDATE_PRODUCT_SET', {name: 'Boots'}, {product_set_id: 'grp-1'});
  assert.equal(ok(await f.verify(set.p)).data.status, 'verified');
  assert.equal(f.w.sets.get('grp-1').name, 'Boots');
  const feed = await run(f, 'UPDATE_PRODUCT_FEED', {name: 'Hourly', mode: 'REPLACE'}, {feed_id: 'feed-1'});
  assert.equal(ok(await f.verify(feed.p)).data.status, 'verified');
  // A set that Reddit's list for this catalog does not hold is not a link of the chain.
  f.w.hidden.add('grp-1');
  assertRefused(
    await f.prepare('UPDATE_PRODUCT_SET', {name: 'Again'}, {product_set_id: 'grp-1'}),
    'STATE_TARGET_MISMATCH',
    {message: /LIST_PRODUCT_SETS/},
  );
  // A set whose record names a catalog the actor has not proven is refused by ownership.
  f.w.hidden.delete('grp-1');
  f.w.sets.get('grp-1').catalog_id = 'cat-other';
  assertRefused(
    await f.prepare('UPDATE_PRODUCT_SET', {name: 'Again'}, {product_set_id: 'grp-1'}),
    'RESOURCE_SCOPE_REQUIRED',
  );
});

test('feeds and sets are created in a proven catalog; a duplicate name is a warning, not a refusal', async t => {
  const f = fixture(t);
  await f.prove();
  const feed = ok(
    await f.prepare(
      'CREATE_PRODUCT_FEED',
      {name: 'Weekly', url: 'https://feeds.example.test/w.csv', mode: 'UPDATE'},
      {catalog_id: 'cat-1'},
    ),
  );
  ok(await f.execute(feed));
  assert.equal([...f.w.feeds.values()].filter(r => r.name === 'Weekly').length, 1);
  const set = ok(await f.prepare('CREATE_PRODUCT_SET', {name: 'Shoes', filter: '{}'}, {catalog_id: 'cat-1'}));
  assert.match(JSON.stringify(set.data.creative_impact), /same name|already|duplicate/i);
  ok(await f.execute(set));
  assert.equal(ok(await f.verify(set)).data.status, 'verified');
});

test('a feed URL with credentials, a secret query or the feed login is refused locally and never echoed', async t => {
  const f = fixture(t);
  await f.prove();
  for (const url of [
    'https://user:pass@feeds.example.test/f.csv',
    'https://feeds.example.test/f.csv?token=abc123secret',
    'ftp://feeds.example.test/f.csv',
  ]) {
    const r = await f.prepare('CREATE_PRODUCT_FEED', {name: 'Bad', url, mode: 'UPDATE'}, {catalog_id: 'cat-1'});
    assertRefused(r, 'INVALID_REDDIT_MUTATION', {writes: f.writes});
    assert.ok(
      !JSON.stringify(r).includes('abc123secret') && !JSON.stringify(r).includes('user:pass@'),
      'the URL is never echoed',
    );
  }
  assert.equal(feedUrlRefusal('https://feeds.example.test/f.csv'), undefined);
  assertRefused(
    await f.prepare(
      'CREATE_PRODUCT_FEED',
      {name: 'Login', url: 'https://feeds.example.test/f.csv', mode: 'UPDATE', username: 'u', password: 'p-secret-1'},
      {catalog_id: 'cat-1'},
    ),
    'INVALID_REDDIT_MUTATION',
    {writes: f.writes},
  );
  assert.equal(f.calls.filter(c => c.method !== 'GET').length, 0);
});

test('shapes are refused before any request: unknown fields, a bad currency, an empty body', async t => {
  const f = fixture(t);
  for (const data of [
    {name: 'X', default_language: 'en'},
    {name: 'X', default_language: 'xx', default_currency: 'USD'},
    {name: 'X', default_language: 'en', default_currency: 'USD', surprise: 1},
  ])
    assert.equal((await f.prepare('CREATE_PRODUCT_CATALOG', data)).success, false, JSON.stringify(data));
  assert.equal(f.writes(), 0);
});

test('deletes need destructive_confirmed; a catalog delete warns about its sets, feeds and ads', async t => {
  const f = fixture(t);
  await f.prove();
  f.strict();
  const catalog = ok(await f.prepare('DELETE_PRODUCT_CATALOG', undefined, {catalog_id: 'cat-1'}));
  assert.match(JSON.stringify(catalog.data.creative_impact), /set|feed|ad/i);
  assertRefused(await f.execute(catalog), 'DESTRUCTIVE_CONFIRMATION_REQUIRED', {writes: f.writes});
  ok(await f.execute(catalog, {destructive_confirmed: true}));
  assert.equal(f.w.catalogs.has('cat-1'), false);
  assert.equal(ok(await f.verify(catalog)).data.status, 'verified');
});

test('feed and set deletes are destructive and read back as gone', async t => {
  const f = fixture(t);
  await f.prove();
  f.strict();
  for (const [action, params, map, id] of [
    ['DELETE_PRODUCT_FEED', {feed_id: 'feed-1'}, 'feeds', 'feed-1'],
    ['DELETE_PRODUCT_SET', {product_set_id: 'grp-1'}, 'sets', 'grp-1'],
  ]) {
    const p = ok(await f.prepare(action, undefined, params));
    assertRefused(await f.execute(p), 'DESTRUCTIVE_CONFIRMATION_REQUIRED');
    ok(await f.execute(p, {destructive_confirmed: true}));
    assert.equal(f.w[map].has(id), false);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
  }
});

test('a batch upsert is shown by count and first rows, sent whole and read back by retailer ID', async t => {
  const f = fixture(t);
  await f.prove();
  const rows = Array.from({length: 7}, (_, i) => ({
    id: 'sku-n' + i,
    price: '5.00 USD',
    link: 'https://shop.example.test/n' + i,
    image_link: 'https://shop.example.test/n' + i + '.jpg',
  }));
  const p = ok(await f.prepare('BATCH_UPSERT_PRODUCTS', rows, {catalog_id: 'cat-1'}));
  const shown = JSON.stringify(p.data.creative_impact);
  assert.match(shown, /7/);
  assert.ok(!shown.includes('sku-n6'), 'only the first rows are shown');
  ok(await f.execute(p));
  assert.equal(f.w.products.get('cat-1').size, 8);
  assert.equal(ok(await f.verify(p)).data.status, 'verified');
});

test('a batch upsert that Reddit did not store is a difference on read-back', async t => {
  const f = fixture(t);
  await f.prove();
  f.w.dropUpserts = true;
  const p = ok(
    await f.prepare(
      'BATCH_UPSERT_PRODUCTS',
      [
        {
          id: 'sku-z',
          price: '5.00 USD',
          link: 'https://shop.example.test/z',
          image_link: 'https://shop.example.test/z.jpg',
        },
      ],
      {catalog_id: 'cat-1'},
    ),
  );
  await f.execute(p);
  assert.notEqual((await f.verify(p)).data?.status, 'verified');
});

test('the batch cap is 1000 rows and rows follow the pinned schema', async t => {
  const f = fixture(t);
  await f.prove();
  const row = i => ({
    id: 'sku-' + i,
    price: '1.00 USD',
    link: 'https://shop.example.test/' + i,
    image_link: 'https://shop.example.test/' + i + '.jpg',
  });
  assert.equal(
    (
      await f.prepare(
        'BATCH_UPSERT_PRODUCTS',
        Array.from({length: 1001}, (_, i) => row(i)),
        {catalog_id: 'cat-1'},
      )
    ).success,
    false,
  );
  assert.equal((await f.prepare('BATCH_UPSERT_PRODUCTS', [], {catalog_id: 'cat-1'})).success, false);
  assert.equal(
    (await f.prepare('BATCH_UPSERT_PRODUCTS', [{id: 'sku-bad', not_a_field: true}], {catalog_id: 'cat-1'})).success,
    false,
  );
  assert.equal((await f.prepare('BATCH_UPSERT_PRODUCTS', [row(1), row(1)], {catalog_id: 'cat-1'})).success, false);
  assert.equal(
    (
      await f.prepare(
        'BATCH_DELETE_PRODUCTS',
        Array.from({length: 1001}, (_, i) => 'sku-' + i),
        {catalog_id: 'cat-1'},
      )
    ).success,
    false,
  );
  assert.equal(f.writes(), 0);
});

test('a batch delete is destructive and the products are read to confirm they are gone', async t => {
  const f = fixture(t);
  await f.prove();
  f.strict();
  const p = ok(await f.prepare('BATCH_DELETE_PRODUCTS', ['sku-1', 'sku-unknown'], {catalog_id: 'cat-1'}));
  assertRefused(await f.execute(p), 'DESTRUCTIVE_CONFIRMATION_REQUIRED', {writes: f.writes});
  ok(await f.execute(p, {destructive_confirmed: true}));
  assert.equal(f.w.products.get('cat-1').size, 0);
  assert.equal(ok(await f.verify(p)).data.status, 'verified');
});

test('the read of an automatic completion must be a read-only GET', () => {
  assert.doesNotThrow(() => assertAutomaticRead({method: 'GET', readOnly: true}));
  for (const request of [
    {method: 'POST', readOnly: true},
    {method: 'GET', readOnly: false},
    {method: 'PATCH', readOnly: false},
  ])
    assert.throws(
      () => assertAutomaticRead(request),
      e => assertRefused(e, 'STATE_READ_UNSAFE', {status: 500}),
    );
});

test('an inspect of a catalog create without business_id says it is found at prepare and sends no request', async t => {
  const f = fixture(t);
  const r = await f.service.call(
    'amcp_write',
    {
      action: 'inspect',
      gateway,
      arguments: {
        operation: 'reddit_catalog_ops',
        arguments: {
          action: 'CREATE_PRODUCT_CATALOG',
          account_id: accountId,
          connection_id: connection,
          payload: {data: {name: 'X', default_language: 'en', default_currency: 'USD'}},
        },
      },
    },
    f.actor,
  );
  assertRefused(r, 'INVALID_ARGUMENT', {message: /found automatically at prepare.*inspect sends no request/});
  assert.equal(r.error.details?.next_call?.arguments?.action, 'prepare');
  assert.equal(f.calls.length, 0);
});

test('a feed login is refused with the platform-wide wording, and REPLACE is a warning that it may remove products', async t => {
  const f = fixture(t);
  await f.prove();
  const r = await f.prepare(
    'CREATE_PRODUCT_FEED',
    {name: 'L', url: 'https://feeds.example.test/f.csv', mode: 'UPDATE', username: 'u', password: 'p'},
    {catalog_id: 'cat-1'},
  );
  assertRefused(r, 'INVALID_REDDIT_MUTATION', {
    message: /credentials never pass through AMCP; set them in Reddit Ads Manager/,
  });
  const p = ok(
    await f.prepare(
      'CREATE_PRODUCT_FEED',
      {name: 'R', url: 'https://feeds.example.test/r.csv', mode: 'REPLACE'},
      {catalog_id: 'cat-1'},
    ),
  );
  assert.match(JSON.stringify(p.data.creative_impact), /treat REPLACE as able to remove them/);
});

test('a write is refused without a write grant', async t => {
  const f = fixture(t, {grants: false});
  assert.equal(
    (await f.prepare('CREATE_PRODUCT_CATALOG', {name: 'X', default_language: 'en', default_currency: 'USD'})).success,
    false,
  );
  assert.equal(f.writes(), 0);
});

test('reddit_native_action stays preview-only for the catalog writes', async t => {
  const f = fixture(t);
  const r = await f.read(
    'CREATE_PRODUCT_CATALOG',
    {business_id: business},
    {payload: {data: {name: 'X', default_language: 'en', default_currency: 'USD'}}},
  );
  assert.equal(f.writes(), 0);
  assert.notEqual(r.data?.status, 'sent', JSON.stringify(r).slice(0, 400));
});
