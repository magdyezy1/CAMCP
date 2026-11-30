import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {account, bc, catalog, catalogFixture, catalogList, catalogRow, ok} from './helpers/tiktok-catalog-fixture.mjs';

/**
 * Catalog event sources (r25-m4b-catalogs), from TikTok's pages read 2026-11-29: bind-an-event-source-to-a-catalog,
 * unbind-an-event-source-from-a-catalog and get-event-source-binding-info-of-a-catalog. Every ID is synthetic.
 */
const bind = {advertiser_id: account, bc_id: bc, catalog_id: catalog, pixel_code: 'CPIX1'};
function fixture(extra = {}) {
  return catalogFixture({
    state: {sources: [{app_id: '7001', event_source_name: 'App', pixel_code: null}], pixels: ['CPIX1', 'CPIX2']},
    ...extra,
    provider({method, path, body, state}) {
      if (method === 'GET' && path === '/v1.3/catalog/get/') return catalogList([catalogRow()]);
      if (method === 'GET' && path === '/v1.3/catalog/eventsource_bind/get/')
        return {catalog_id: catalog, event_sources: state.sources.map(s => ({...s}))};
      if (method === 'GET' && path === '/v1.3/pixel/list/')
        return {
          pixels: state.pixels.map((pixel_code, i) => ({pixel_id: String(100 + i), pixel_code})),
          page_info: {page: 1, total_page: 1, total_number: state.pixels.length},
        };
      if (method === 'POST' && path === '/v1.3/catalog/eventsource/bind/') {
        state.sources.push({
          app_id: body.app_id ?? null,
          pixel_code: body.pixel_code ?? null,
          event_source_name: 'New',
        });
        return {};
      }
      if (method === 'POST' && path === '/v1.3/catalog/eventsource/unbind/') {
        state.sources = state.sources.filter(
          s => !(body.app_id && s.app_id === body.app_id) && !(body.pixel_code && s.pixel_code === body.pixel_code),
        );
        return {};
      }
    },
  });
}

test('a pixel of the advertiser is bound to the catalog and unbound again, each read back from the binding list', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_catalog_eventsource_bind', bind));
    assert.equal(p.data.creative_impact.event_source.pixel_code, 'CPIX1');
    ok(await f.execute(p));
    assert.deepEqual(f.sent, [{path: '/v1.3/catalog/eventsource/bind/', body: bind}]);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    const u = ok(await f.prepare('tiktok_catalog_eventsource_unbind', bind));
    ok(await f.execute(u));
    assert.equal(ok(await f.verify(u)).data.status, 'verified');
    assert.equal(f.state.sources.length, 1);
  } finally {
    f.close();
  }
});

test('refused: unbound catalog, no source named, a pixel the advertiser does not own, already bound, not bound', async () => {
  const f0 = fixture({bindCatalog: false});
  try {
    assertRefused(await f0.prepare('tiktok_catalog_eventsource_bind', bind), 'RESOURCE_SCOPE_REQUIRED', {
      writes: f0.writes,
    });
  } finally {
    f0.close();
  }
  const f = fixture();
  try {
    assertRefused(
      await f.prepare('tiktok_catalog_eventsource_bind', {advertiser_id: account, bc_id: bc, catalog_id: catalog}),
      'INVALID_TIKTOK_CATALOG_EVENT_SOURCE',
      {
        writes: f.writes,
      },
    );
    assertRefused(
      await f.prepare('tiktok_catalog_eventsource_bind', {...bind, pixel_code: 'FOREIGN'}),
      'STATE_NOT_FOUND',
      {writes: f.writes},
    );
    assertRefused(
      await f.prepare('tiktok_catalog_eventsource_bind', {...bind, pixel_code: undefined, app_id: '7001'}),
      'STATE_TARGET_MISMATCH',
      {
        writes: f.writes,
      },
    );
    assertRefused(await f.prepare('tiktok_catalog_eventsource_unbind', bind), 'STATE_NOT_FOUND', {writes: f.writes});
    assertRefused(
      await f.prepare('tiktok_catalog_eventsource_bind', {...bind, extra: 1}),
      'INVALID_TIKTOK_CATALOG_EVENT_SOURCE',
      {writes: f.writes},
    );
  } finally {
    f.close();
  }
});

test('an unbind is destructive: allow_deletion:false refuses it, and a bind is not affected (review S3-2)', async () => {
  const f = fixture();
  try {
    f.setPolicy({allow_deletion: false});
    assertRefused(
      await f.prepare('tiktok_catalog_eventsource_unbind', {...bind, pixel_code: undefined, app_id: '7001'}),
      'POLICY_DELETION_FORBIDDEN',
      {
        writes: f.writes,
      },
    );
    ok(await f.prepare('tiktok_catalog_eventsource_bind', bind));
  } finally {
    f.close();
  }
});
