import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {bc, catalog, catalogFixture, catalogList, catalogRow, ok} from './helpers/tiktok-catalog-fixture.mjs';
import {tiktokCreated} from '../dist/src/tiktok-write-reconciliation.js';

/**
 * Catalog feeds (r25-m4b-catalogs, stage D), from TikTok's pages read 2026-11-29: create-a-feed, update-a-feed,
 * update-the-schedule-status-of-a-feed, delete-a-feed and get-feeds (v1.3). Every ID is synthetic.
 */
const schedule = {
  source: {uri: 'https://feeds.example.test/products.csv'},
  interval_type: 'DAILY',
  interval_count: 1,
  timezone: 'Africa/Accra',
  hour: 3,
};
const createBody = {
  bc_id: bc,
  catalog_id: catalog,
  feed_name: 'Daily feed',
  update_mode: 'INCREMENTAL',
  schedule_param: schedule,
};
function fixture(extra = {}) {
  return catalogFixture({
    state: {feeds: [{feed_id: '801', feed_name: 'Old feed', status: 'OFF'}], next: 900},
    ...extra,
    provider({method, path, body, state}) {
      if (method === 'GET' && path === '/v1.3/catalog/get/') return catalogList([catalogRow()]);
      if (method === 'GET' && path === '/v1.3/catalog/feed/get/') return {feed_list: state.feeds.map(f => ({...f}))};
      if (method === 'POST' && path === '/v1.3/catalog/feed/create/') {
        const id = String(state.next++);
        state.feeds.push({feed_id: id, feed_name: body.feed_name, status: body.schedule_param ? 'ON' : 'OFF'});
        return {feed_id: id, feed_name: body.feed_name, status: 'ON'};
      }
      if (method === 'POST' && path === '/v1.3/catalog/feed/update/')
        return {feed_id: body.feed_id, feed_name: 'Old feed'};
      if (method === 'POST' && path === '/v1.3/catalog/feed/switch/') {
        state.feeds.find(f => f.feed_id === body.feed_id).status = body.status;
        return {};
      }
      if (method === 'POST' && path === '/v1.3/catalog/feed/delete/') {
        state.feeds = state.feeds.filter(f => f.feed_id !== body.feed_id);
        return {feed_id: Number(body.feed_id)};
      }
    },
  });
}

test('a feed is created with its schedule, verifies by its ID, and is switched on and off', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_catalog_feed_create', createBody));
    assert.equal(p.data.creative_impact.scope, 'catalog_feed');
    assert.equal(p.data.creative_impact.schedule.uri, schedule.source.uri);
    ok(await f.execute(p));
    assert.deepEqual(f.sent, [{path: '/v1.3/catalog/feed/create/', body: createBody}]);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    const off = ok(
      await f.prepare('tiktok_catalog_feed_switch_update', {
        bc_id: bc,
        catalog_id: catalog,
        feed_id: '900',
        status: 'OFF',
      }),
    );
    ok(await f.execute(off));
    assert.equal(ok(await f.verify(off)).data.status, 'verified');
    assertRefused(
      await f.prepare('tiktok_catalog_feed_switch_update', {
        bc_id: bc,
        catalog_id: catalog,
        feed_id: '900',
        status: 'OFF',
      }),
      'INVALID_TIKTOK_CATALOG_FEED',
      {writes: () => f.writes() - 2},
    );
  } finally {
    f.close();
  }
});

test('refused before any request: an unbound catalog, a password, credentials in the address, a half schedule, a bad count, an unknown field', async () => {
  const f = fixture({bindCatalog: false});
  try {
    assertRefused(await f.prepare('tiktok_catalog_feed_create', createBody), 'RESOURCE_SCOPE_REQUIRED', {
      writes: f.writes,
    });
  } finally {
    f.close();
  }
  const g = fixture();
  try {
    const bad = (patch, field) => ({patch, field});
    for (const {patch, field} of [
      bad(
        {schedule_param: {...schedule, source: {uri: schedule.source.uri, password: 'x'}}},
        'schedule_param.source.password',
      ),
      bad(
        {schedule_param: {...schedule, source: {uri: 'https://user:pw@feeds.example.test/a.csv'}}},
        'schedule_param.source.uri',
      ),
      bad({schedule_param: {...schedule, source: {uri: 'file:///etc/passwd'}}}, 'schedule_param.source.uri'),
      bad({schedule_param: {source: schedule.source, interval_type: 'DAILY'}}, 'schedule_param'),
      bad({schedule_param: {...schedule, interval_count: 31}}, 'schedule_param.interval_count'),
      bad({schedule_param: {...schedule, hour: 24}}, 'schedule_param.hour'),
      bad({update_mode: 'SUPPLEMENT'}, 'update_mode'),
      bad({extra: 1}, 'extra'),
    ]) {
      const r = await g.prepare('tiktok_catalog_feed_create', {...createBody, ...patch});
      assertRefused(r, 'INVALID_TIKTOK_CATALOG_FEED', {writes: g.writes});
      assert.equal(r.error.details.field, field);
    }
  } finally {
    g.close();
  }
});

test('refused after reading: a taken feed name, an absent feed; delete and an OVERWRITE feed are destructive (allow_deletion)', async () => {
  const f = fixture();
  try {
    assertRefused(
      await f.prepare('tiktok_catalog_feed_create', {...createBody, feed_name: 'old FEED'}),
      'CONFIGURATION_EXISTS',
      {writes: f.writes},
    );
    assertRefused(
      await f.prepare('tiktok_catalog_feed_delete', {bc_id: bc, catalog_id: catalog, feed_id: '999'}),
      'STATE_NOT_FOUND',
      {writes: f.writes},
    );
    const del = ok(await f.prepare('tiktok_catalog_feed_delete', {bc_id: bc, catalog_id: catalog, feed_id: '801'}));
    assert.match(del.data.creative_impact.effect, /does not say what a feed delete does to the products/);
    f.setPolicy({allow_deletion: false});
    assertRefused(await f.execute(del), 'POLICY_DELETION_FORBIDDEN', {writes: f.writes});
    assertRefused(
      await f.prepare('tiktok_catalog_feed_create', {...createBody, update_mode: 'OVERWRITE'}),
      'POLICY_DELETION_FORBIDDEN',
      {writes: f.writes},
    );
    ok(await f.prepare('tiktok_catalog_feed_create', createBody));
    f.setPolicy({});
    ok(await f.execute(del));
    assert.equal(ok(await f.verify(del)).data.status, 'verified');
  } finally {
    f.close();
  }
});

test('a lost feed create is reconciled by name against the frozen list of feeds', async () => {
  const f = fixture();
  try {
    const plan = {
      gateway: 'tiktok_native_action',
      accountId: '123',
      method: 'POST',
      path: '/v1.3/catalog/feed/create/',
      body: createBody,
    };
    const lookup = tiktokCreated(
      plan,
      (path, query) => ({gateway: 'tiktok_native_action', method: 'GET', path, query, headers: {}}),
      {
        state: [],
        claimedAt: Date.now(),
        existing: {ids: ['801'], whole: true},
      },
    );
    assert.equal(lookup.reads[0].path, '/v1.3/catalog/feed/get/');
    const answer = rows => ({data: {code: 0, data: {feed_list: rows}}});
    const mine = {feed_id: '950', feed_name: 'Daily feed'};
    const hit = lookup.match([answer([{feed_id: '801', feed_name: 'Old feed'}, mine])]);
    assert.deepEqual(
      hit.found.map(x => x.id),
      ['950'],
    );
    assert.equal(hit.complete, true);
    assert.equal(lookup.receipt(hit.found).data.feed_id, '950');
    // The name only an older feed holds is no match.
    const same = lookup.match([answer([{feed_id: '801', feed_name: 'Daily feed'}])]);
    assert.equal(same.found.length, 0);
  } finally {
    f.close();
  }
});
