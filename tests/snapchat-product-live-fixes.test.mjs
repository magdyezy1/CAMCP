import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * r25-catalog-live-fixes, findings 2 to 5 for the product feeds and product sets beside the catalogs (the lead's live run of
 * 2026-11-30 found them on catalogs; Snapchat's "Dynamic Product Ads" reference, read 2026-11-30, gives the same shapes): a lost
 * write is reconciled from the catalog's lists, a delete is read back from the list (a read of the one object answered
 * Snapchat's unsuccessful result), and the review names the object and not its route.
 */
before(() => {
  process.env.AMCP_WRITE_RECONCILE_DELAY_MS = '0';
  process.env.AMCP_WRITE_RECONCILE_ROUND_MS = '0';
});
after(() => {
  delete process.env.AMCP_WRITE_RECONCILE_DELAY_MS;
  delete process.env.AMCP_WRITE_RECONCILE_ROUND_MS;
});
const gateway = 'snapchat_native_action',
  account = 'acct1',
  actor = {tenantId: 'snap-product-live', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'};
const schedule = {url: 'https://shop.example/feed.csv', interval_type: 'DAILY', hour: 3, minute: 0},
  filter = {AVAILABILITY: {EQ: 'IN_STOCK'}};
const gone = () =>
  Response.json({
    request_status: 'ERROR',
    request_id: 'synthetic',
    feeds: [{sub_request_status: 'ERROR', sub_request_error_reason: 'Not found'}],
  });
function fixture(mode = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 69).toString('base64'));
  store.putConnection(
    owner,
    {
      id: '66666666-6666-4666-8666-666666666668',
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic Snap',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const stale = {seq: [], status: 'PAUSED'};
  const feeds = new Map([
      [
        'feed-1',
        {id: 'feed-1', catalog_id: 'cat-1', name: 'Feed', default_currency: 'USD', feed_type: 'PRIMARY', schedule},
      ],
    ]),
    sets = new Map([
      ['ps-d1', {id: 'ps-d1', catalog_id: 'cat-1', name: 'All products', filter: null}],
      ['ps-1', {id: 'ps-1', catalog_id: 'cat-1', name: 'In stock', filter}],
    ]);
  const ok = (key, row, rows) =>
    Response.json({request_status: 'SUCCESS', [key]: rows.map(x => ({sub_request_status: 'SUCCESS', [row]: x}))});
  const transport = new NativeTransport(
    async (url, init) => {
      const path = new URL(String(url)).pathname,
        method = init.method;
      if (method === 'GET') {
        if (path === '/v1/adaccounts/' + account)
          return ok('adaccounts', 'adaccount', [{id: account, organization_id: 'org-1'}]);
        if (path === '/v1/organizations/org-1/catalogs')
          return ok('catalogs', 'catalog', [
            {id: 'cat-1', name: 'Shop', organization_id: 'org-1', default_product_set_id: 'ps-d1'},
          ]);
        if (path === '/v1/catalogs/cat-1/product_feeds') {
          // A read marked in `stale.seq` answers as the feed was at prepare (a lagging replica): the review's re-read then sees no change.
          if (stale.seq.length && stale.seq.shift()) {
            return ok(
              'product_feeds',
              'product_feed',
              [...feeds.values()].map(x => ({...x, status: stale.status})),
            );
          }
          return ok('product_feeds', 'product_feed', [...feeds.values()]);
        }
        if (path === '/v1/catalogs/cat-1/product_sets') return ok('product_sets', 'product_set', [...sets.values()]);
        if (path === '/v1/adaccounts/' + account + '/adsquads') return ok('adsquads', 'adsquad', []);
        if (path === '/v1/adaccounts/' + account + '/creatives') return ok('creatives', 'creative', []);
        let m = /^\/v1\/product_feeds\/([\w-]+)$/.exec(path);
        if (m) return feeds.has(m[1]) ? ok('product_feeds', 'product_feed', [feeds.get(m[1])]) : gone();
        m = /^\/v1\/product_sets\/([\w-]+)$/.exec(path);
        if (m) return sets.has(m[1]) ? ok('product_sets', 'product_set', [sets.get(m[1])]) : gone();
        throw Error('Unexpected read ' + path);
      }
      const b = init.body ? JSON.parse(String(init.body)) : {};
      let answer;
      if (path === '/v1/catalogs/cat-1/product_feeds') {
        const f = {...b.product_feeds[0], id: method === 'POST' ? 'feed-new' : b.product_feeds[0].id};
        if (!mode.dropped) feeds.set(f.id, {...feeds.get(f.id), ...f});
        answer = ok('product_feeds', 'product_feed', [f]);
      } else if (path === '/v1/catalogs/cat-1/product_sets') {
        const made = b.product_sets.map((s, i) => ({
          ...s,
          catalog_id: 'cat-1',
          id: method === 'POST' ? 'ps-new' + i : s.id,
        }));
        if (!mode.dropped) for (const s of made) sets.set(s.id, {...sets.get(s.id), ...s});
        answer = ok('product_sets', 'product_set', made);
      } else {
        const m = /^\/v1\/(product_feeds|product_sets)\/([\w-]+)$/.exec(path);
        if (!m || method !== 'DELETE') throw Error('Unexpected write ' + method + ' ' + path);
        if (!mode.dropped) (m[1] === 'product_feeds' ? feeds : sets).delete(m[2]);
        answer = Response.json({request_status: 'SUCCESS', [m[1]]: []});
      }
      if (mode.lose) throw new TypeError('synthetic lost response');
      return answer;
    },
    async () => {},
    30000,
    8 * 1024 * 1024,
    100,
  );
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    maxBudgetChange: 0,
    requireBeforeState: true,
  });
  const call = (tool, args) => service.call(tool, args, actor);
  const prepare = (action, params, payload) =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      arguments: {action, account_id: account, params, ...(payload ? {payload} : {})},
    });
  const execute = p =>
    call('amcp_write', {
      action: 'execute',
      review_id: p.data.review_id,
      idempotency_key: p.data.idempotency_key,
      confirmed: true,
    });
  const catalog = {catalog_id: 'cat-1'};
  const feed = {catalog_id: 'cat-1', name: 'Feed', default_currency: 'USD', schedule};
  return {
    store,
    stale,
    feeds,
    sets,
    execute,
    reconcile: p => call('amcp_write', {action: 'reconcile', review_id: p.data.review_id}),
    verify: p => call('amcp_campaign', {action: 'verify', review_id: p.data.review_id}),
    feedCreate: f =>
      prepare('snapchat_catalogs_catalog_id_product_feeds_create', catalog, {product_feeds: [{...feed, ...f}]}),
    feedUpdate: f =>
      prepare('snapchat_catalogs_catalog_id_product_feeds_update', catalog, {
        product_feeds: [{...feed, id: 'feed-1', ...f}],
      }),
    feedRemove: id => prepare('snapchat_product_feeds_product_feed_id_delete', {product_feed_id: id}),
    setCreate: s => prepare('snapchat_catalogs_catalog_id_product_sets_create', catalog, {product_sets: [s]}),
    setUpdate: s => prepare('snapchat_catalogs_catalog_id_product_sets_update', catalog, {product_sets: [s]}),
    setRemove: id => prepare('snapchat_product_sets_product_set_id_delete', {product_set_id: id}),
  };
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 1200));
  return r;
};
const lost = async (f, p) => {
  assertRefused(await f.execute(p), 'WRITE_OUTCOME_UNCERTAIN');
  return (await f.reconcile(p)).data.classification;
};
const set = {id: 'ps-1', name: 'In stock now', filter};

for (const [name, mode, want] of [
  ['applied', {lose: true}, 'appears_applied'],
  ['not applied', {lose: true, dropped: true}, 'appears_not_applied'],
]) {
  test('3: a lost product feed create is reconciled (' + name + ')', async () => {
    const f = fixture(mode);
    try {
      f.feeds.delete('feed-1');
      assert.equal(await lost(f, ok(await f.feedCreate({name: 'New feed'}))), want);
    } finally {
      f.store.close();
    }
  });
  test('3: a lost product feed update is reconciled (' + name + ')', async () => {
    const f = fixture(mode);
    try {
      assert.equal(await lost(f, ok(await f.feedUpdate({name: 'Renamed feed'}))), want);
    } finally {
      f.store.close();
    }
  });
  test('3: a lost product feed delete is reconciled (' + name + ')', async () => {
    const f = fixture(mode);
    try {
      assert.equal(await lost(f, ok(await f.feedRemove('feed-1'))), want);
    } finally {
      f.store.close();
    }
  });
  test('3: a lost product set create is reconciled (' + name + ')', async () => {
    const f = fixture(mode);
    try {
      assert.equal(await lost(f, ok(await f.setCreate({name: 'Fresh set', filter}))), want);
    } finally {
      f.store.close();
    }
  });
  test('3: a lost product set update is reconciled (' + name + ')', async () => {
    const f = fixture(mode);
    try {
      assert.equal(await lost(f, ok(await f.setUpdate(set))), want);
    } finally {
      f.store.close();
    }
  });
  test('3: a lost product set delete is reconciled (' + name + ')', async () => {
    const f = fixture(mode);
    try {
      assert.equal(await lost(f, ok(await f.setRemove('ps-1'))), want);
    } finally {
      f.store.close();
    }
  });
}

// Review B1: every field a feed update may change is read back, so that an update that changed only that field is neither verified nor
// reconciled as applied when it was not. The feed starts PAUSED, EUR is not its currency, and its schedule is DAILY at 03:00.
for (const [field, change] of [
  ['status', {status: 'ACTIVE'}],
  ['name', {name: 'Renamed feed'}],
  ['default_currency', {default_currency: 'EUR'}],
  ['schedule', {schedule: {...schedule, hour: 4}}],
]) {
  test('B1: a feed update that changes only ' + field + ' is reconciled by that field', async () => {
    for (const [mode, want] of [
      [{lose: true, dropped: true}, 'appears_not_applied'],
      [{lose: true}, 'appears_applied'],
    ]) {
      const f = fixture(mode);
      try {
        f.feeds.get('feed-1').status = 'PAUSED';
        assert.equal(await lost(f, ok(await f.feedUpdate(change))), want, field + ' ' + JSON.stringify(mode));
      } finally {
        f.store.close();
      }
    }
  });
}

test('B1: a feed update that is not applied is not verified either when only its status differs', async () => {
  const f = fixture({dropped: true});
  try {
    f.feeds.get('feed-1').status = 'PAUSED';
    const p = ok(await f.feedUpdate({status: 'ACTIVE'}));
    ok(await f.execute(p));
    assert.notEqual((await f.verify(p)).data?.status, 'verified');
  } finally {
    f.store.close();
  }
});

test('B1 guard: a read-back that already holds the request while the reviewed state is unchanged is never appears_applied', async () => {
  // The write was applied but the review's re-read still shows the feed as it was (a lagging read): nothing shows the write changed it.
  const f = fixture({lose: true});
  try {
    f.feeds.get('feed-1').status = 'PAUSED';
    const p = ok(await f.feedUpdate({status: 'ACTIVE'}));
    assertRefused(await f.execute(p), 'WRITE_OUTCOME_UNCERTAIN');
    // Two rounds, each a state re-read (stale) then the read-back (current).
    f.stale.seq = [true, false, true, false];
    const r = (await f.reconcile(p)).data;
    assert.equal(r.classification, 'indeterminate', JSON.stringify(r).slice(0, 600));
    assert.equal(r.reason, 'request_already_true');
  } finally {
    f.store.close();
  }
});

test('4: a deleted product feed and a deleted product set are verified gone', async () => {
  const f = fixture();
  try {
    const feed = ok(await f.feedRemove('feed-1'));
    ok(await f.execute(feed));
    const a = ok(await f.verify(feed));
    assert.equal(a.data.status, 'verified', JSON.stringify(a).slice(0, 700));
    const s = ok(await f.setRemove('ps-1'));
    ok(await f.execute(s));
    assert.equal(ok(await f.verify(s)).data.status, 'verified');
  } finally {
    f.store.close();
  }
});

test('4: a delete that left the product feed in its catalog is not verified', async () => {
  const f = fixture({dropped: true});
  try {
    const p = ok(await f.feedRemove('feed-1'));
    ok(await f.execute(p));
    assert.notEqual((await f.verify(p)).data?.status, 'verified');
  } finally {
    f.store.close();
  }
});

test('5: the reviews name one feed or set by name and ID, with no catalog as a target', async () => {
  const f = fixture();
  try {
    f.feeds.delete('feed-1');
    const fc = ok(await f.feedCreate({name: 'New feed'}));
    f.feeds.set('feed-1', {
      id: 'feed-1',
      catalog_id: 'cat-1',
      name: 'Feed',
      default_currency: 'USD',
      feed_type: 'PRIMARY',
      schedule,
    });
    assert.equal(fc.data.summary.entity, 'product feed');
    assert.match(fc.data.summary.text, /^Create 1 product feed in account /);
    const fu = ok(await f.feedUpdate({name: 'Renamed feed'}));
    assert.doesNotMatch(JSON.stringify(fu.data.summary.changes.map(x => x.id ?? x.ids)), /cat-1/);
    const fd = ok(await f.feedRemove('feed-1'));
    assert.match(
      fd.data.execute_requirements.reasons.find(r => r.effect === 'destructive').reason,
      /^This deletes or removes product feed "Feed" \(feed-1\)\. /,
    );
    const su = ok(await f.setUpdate(set));
    assert.doesNotMatch(JSON.stringify(su.data.summary.changes.map(x => x.id ?? x.ids)), /cat-1/);
    assert.match(su.data.summary.text, /^Update 1 product set in account /);
    const sd = ok(await f.setRemove('ps-1'));
    assert.match(
      sd.data.execute_requirements.reasons.find(r => r.effect === 'destructive').reason,
      /^This deletes or removes product set "In stock" \(ps-1\)\. /,
    );
  } finally {
    f.store.close();
  }
});

test('N3: a feed of the same name made by another party with another currency is not this create', async () => {
  const f = fixture({lose: true, dropped: true});
  try {
    f.feeds.delete('feed-1');
    const p = ok(await f.feedCreate({name: 'New feed'}));
    assertRefused(await f.execute(p), 'WRITE_OUTCOME_UNCERTAIN');
    f.feeds.set('feed-x', {
      id: 'feed-x',
      catalog_id: 'cat-1',
      name: 'New feed',
      default_currency: 'EUR',
      feed_type: 'PRIMARY',
      schedule,
    });
    assert.equal((await f.reconcile(p)).data.classification, 'appears_not_applied');
  } finally {
    f.store.close();
  }
});
