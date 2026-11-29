import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * r25-meta-catalog-writes (owner decision 2026-11-29: "every shared-in catalog: the widest coverage, with the risk above").
 * A catalog is in scope when its business is the ad account's business, or when the account business's
 * client_product_catalogs lists it (Meta's "Business Client Product Catalogs" reference). The proof is read at prepare and
 * again at execute; anything unproven is refused STATE_TARGET_MISMATCH with details.field, and nothing is sent.
 * Every ID below is synthetic: account 123, own business 900, catalog 555 owned, 556 shared in from business 901,
 * 557 of business 901 and listed nowhere.
 */
const gateway = 'meta_native_action',
  registry = new Registry(),
  actor = {tenantId: 'meta-shared-in', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'};
const shoe = {
  retailer_id: 'SKU-1',
  name: 'Trail shoe',
  price: 49900,
  currency: 'SAR',
  image_url: 'https://cdn.example.test/shoe.jpg',
  url: 'https://shop.example.test/shoe',
  availability: 'in stock',
};
const daily = {interval: 'DAILY', url: 'https://shop.example.test/feed.csv', hour: 22};
const denied = {error: {message: 'Permission denied', type: 'OAuthException', code: 10}};

function fixture(options = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 52).toString('base64'));
  store.putConnection(
    owner,
    {
      id: 'm',
      tenantId: actor.tenantId,
      gateway,
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic Meta',
      scopes: ['ads_management', 'catalog_management'],
    },
    {accessToken: 'synthetic'},
  );
  const state = {
    business: '900',
    // Pages of the account business's client_product_catalogs; each entry is the ids of one page.
    client: [['556']],
    clientRefusal: undefined,
    ...options,
  };
  const catalogs = new Map([
    ['555', {id: '555', name: 'Own shop', vertical: 'commerce', business: {id: '900'}}],
    ['556', {id: '556', name: 'Shared shop', vertical: 'commerce', business: {id: '901'}}],
    ['557', {id: '557', name: 'Unlisted shop', vertical: 'commerce', business: {id: '901'}}],
  ]);
  const feeds = new Map([['6100', {id: '6100', catalog: '556', name: 'Partner', deletion_enabled: false}]]);
  const calls = [];
  let writes = 0;
  const gone = () =>
    Response.json(
      {error: {message: 'Unsupported get request.', type: 'GraphMethodException', code: 100, error_subcode: 33}},
      {status: 400},
    );
  const transport = new NativeTransport(
    async (url, init) => {
      const u = new URL(String(url)),
        path = u.pathname,
        method = init.method,
        query = Object.fromEntries(u.searchParams);
      calls.push({method, path, query});
      if (method !== 'GET') {
        writes++;
        return Response.json(
          /\/(product_sets|products|product_feeds|owned_product_catalogs)$/.test(path) ? {id: '9001'} : {success: true},
        );
      }
      if (path === '/v26.0/act_123')
        return Response.json({id: 'act_123', business: state.business ? {id: state.business} : undefined});
      let m = /^\/v26\.0\/(\d+)\/client_product_catalogs$/.exec(path);
      if (m) {
        if (state.clientRefusal) return Response.json(state.clientRefusal, {status: 400});
        const index = query.after ? Number(query.after) : 0,
          page = state.client[index] ?? [];
        return Response.json({
          data: page.map(id => ({id})),
          ...(state.client[index + 1] || state.cursorless
            ? {
                paging: {
                  next: 'https://graph.example.test/next',
                  ...(state.cursorless ? {} : {cursors: {after: String(index + 1)}}),
                },
              }
            : {}),
        });
      }
      if (/^\/v26\.0\/(\d+)\/owned_product_catalogs$/.test(path)) return Response.json({data: [{id: '555'}]});
      m = /^\/v26\.0\/(\d+)\/product_feeds$/.exec(path);
      if (m) return Response.json({data: [...feeds.values()].filter(x => x.catalog === m[1])});
      if (/^\/v26\.0\/(\d+)\/(product_sets|adsets|adcreatives)$/.test(path) || /\/adsets$|\/adcreatives$/.test(path))
        return Response.json({data: []});
      m = /^\/v26\.0\/(\d+)\/products$/.exec(path);
      // The product set family's read of what its filter selects (fields=id, limit=1) finds a product: Meta refuses an empty
      // product set, so the review does too (r25-meta-catalog-answers). The product family's own reads find none.
      if (m) return Response.json({data: query.fields === 'id' && query.limit === '1' ? [{id: '1'}] : []});
      m = /^\/v26\.0\/(\d+)$/.exec(path);
      if (m && catalogs.has(m[1])) return Response.json(catalogs.get(m[1]));
      if (m && feeds.has(m[1])) return Response.json(feeds.get(m[1]));
      return gone();
    },
    async () => {},
    30000,
    8 * 1024 * 1024,
    100,
  );
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    maxBudgetChange: 0,
    requireBeforeState: true,
  });
  const prepare = (action, params, payload) =>
    service.call(
      'amcp_write',
      {action: 'prepare', gateway, arguments: {action, account_id: '123', params, ...(payload ? {payload} : {})}},
      actor,
    );
  const execute = p =>
    service.call(
      'amcp_write',
      {action: 'execute', review_id: p.data.review_id, idempotency_key: p.data.idempotency_key, confirmed: true},
      actor,
    );
  return {
    store,
    state,
    calls,
    execute,
    writes: () => writes,
    set: catalog =>
      prepare(
        'meta_product_catalog_id_product_sets_create',
        {product_catalog_id: catalog},
        {name: 'Running', filter: {}},
      ),
    product: catalog => prepare('meta_product_catalog_id_products_create', {product_catalog_id: catalog}, shoe),
    feed: catalog =>
      prepare(
        'meta_product_catalog_id_product_feeds_create',
        {product_catalog_id: catalog},
        {name: 'Prices', schedule: daily, deletion_enabled: false},
      ),
    feedUpdate: id => prepare('meta_product_feed_id_update', {product_feed_id: id}, {name: 'Renamed'}),
    rename: catalog => prepare('meta_product_catalog_id_update', {product_catalog_id: catalog}, {name: 'Renamed shop'}),
    remove: catalog => prepare('meta_product_catalog_id_delete', {product_catalog_id: catalog}),
    feedRemove: id => prepare('meta_product_feed_id_delete', {product_feed_id: id}),
    create: business =>
      prepare('meta_business_id_owned_product_catalogs_create', {business_id: business}, {name: 'New'}),
  };
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 1200));
  return r;
};
const families = [
  ['a product set create', 'set', 'product_catalog_id'],
  ['a catalog product change', 'product', 'product_catalog_id'],
  ['a product feed create', 'feed', 'product_catalog_id'],
  ['a catalog rename', 'rename', 'product_catalog_id'],
];

for (const [label, method] of families)
  test(label + ' in a shared-in catalog is reviewed with the owning business named, then executed', async () => {
    const f = fixture();
    try {
      const p = ok(await f[method]('556'));
      const impact = p.data.creative_impact;
      assert.equal(impact.shared_in?.owner_business, '901', JSON.stringify(impact).slice(0, 600));
      assert.match(impact.shared_in.note, /shared in.*901/);
      assert.equal(f.writes(), 0);
      ok(await f.execute(p));
      assert.equal(f.writes(), 1);
    } finally {
      f.store.close();
    }
  });

test('a change to a feed of a shared-in catalog finds the feed there and names the owning business', async () => {
  const f = fixture();
  try {
    const p = ok(await f.feedUpdate('6100'));
    assert.equal(p.data.creative_impact.shared_in?.owner_business, '901');
    ok(await f.execute(p));
    assert.equal(f.writes(), 1);
  } finally {
    f.store.close();
  }
});

test('an owned catalog reads no shared-in list and says nothing of sharing', async () => {
  for (const [, method] of families) {
    const f = fixture();
    try {
      const p = ok(await f[method]('555'));
      assert.equal(p.data.creative_impact.shared_in, undefined);
      assert.ok(!f.calls.some(c => c.path.endsWith('/client_product_catalogs')), method);
    } finally {
      f.store.close();
    }
  }
});

for (const [label, method, field] of families) {
  const refusals = [
    ['a catalog in neither list', {}, '557'],
    ['an unreadable client_product_catalogs', {clientRefusal: denied}, '556'],
    ['a list truncated before the catalog (no cursor)', {client: [['999']], cursorless: true}, '556'],
    [
      'a list that runs past the pages one review reads',
      {client: [['1'], ['2'], ['3'], ['4'], ['5'], ['6'], ['7'], ['8'], ['9'], ['10'], ['11'], ['556']]},
      '556',
    ],
    ['an account without a readable business', {business: undefined}, '556'],
  ];
  for (const [why, over, catalog] of refusals)
    test(label + ' is refused for ' + why + ', nothing sent', async () => {
      const f = fixture(over);
      try {
        const r = await f[method](catalog);
        assertRefused(r, 'STATE_TARGET_MISMATCH', {writes: () => f.writes()});
        assert.equal(r.error.details.field, field);
        assert.equal(f.writes(), 0);
      } finally {
        f.store.close();
      }
    });
  test(label + ' in a catalog shared in at prepare but gone at execute stops the write', async () => {
    const f = fixture();
    try {
      const p = ok(await f[method]('556'));
      f.state.client = [[]];
      assertRefused(await f.execute(p), ['STATE_CHANGED', 'STATE_TARGET_MISMATCH'], {writes: () => f.writes()});
    } finally {
      f.store.close();
    }
  });
}

test('a feed in a catalog of neither list is refused as before, and an unreadable shared-in list adds no catalog', async () => {
  for (const over of [{client: [[]]}, {clientRefusal: denied}]) {
    const f = fixture(over);
    try {
      assertRefused(await f.feedUpdate('6100'), 'STATE_TARGET_MISMATCH', {writes: () => f.writes()});
    } finally {
      f.store.close();
    }
  }
});

test('deleting a shared-in catalog follows the same proof and lists its feeds; one in neither list is refused', async () => {
  const f = fixture();
  try {
    const p = ok(await f.remove('556'));
    assert.equal(p.data.creative_impact.shared_in?.owner_business, '901');
    assert.deepEqual(
      p.data.creative_impact.feeds.map(x => x.id),
      ['6100'],
    );
    assertRefused(await f.remove('557'), 'STATE_TARGET_MISMATCH', {writes: () => f.writes()});
  } finally {
    f.store.close();
  }
});

// r25-meta-catalog-answers: "shared" is the catalog's shared-in proof, not the status of what is deleted.
for (const [label, method, id, name] of [
  ['a shared-in catalog', 'remove', '556', 'Shared shop'],
  ['a feed of a shared-in catalog', 'feedRemove', '6100', 'Partner'],
]) {
  test('the delete reason of ' + label + ' names the target and no "current status"', async () => {
    const f = fixture();
    try {
      const p = ok(await f[method](id));
      const reasons = p.data.execute_requirements.reasons.map(r => r.reason).join(' ');
      assert.ok(reasons.length > 0);
      assert.doesNotMatch(reasons, /current status/i);
      assert.ok(reasons.includes('"' + name + '" (' + id + ')'), reasons);
    } finally {
      f.store.close();
    }
  });
}

test('catalog creation stays under the account business: another business is refused even when it shares catalogs in', async () => {
  const f = fixture();
  try {
    assertRefused(await f.create('901'), 'STATE_TARGET_MISMATCH', {writes: () => f.writes()});
    ok(await f.create('900'));
  } finally {
    f.store.close();
  }
});
