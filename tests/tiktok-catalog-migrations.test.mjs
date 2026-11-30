import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {account, bc, catalogFixture, catalogList, catalogRow, ok} from './helpers/tiktok-catalog-fixture.mjs';
import {bindTiktokCatalog, isTiktokCatalogBound} from '../dist/src/tiktok-catalog-scope.js';
import {tiktokCatalogMigrationFamily} from '../dist/src/tiktok-catalog-migrations.js';

/**
 * Migrating an ad account's catalog into a Business Center (r25-m4b-catalogs), from TikTok's page read 2026-11-29:
 * migrate-a-catalog-to-a-bc. The Business Center is bound; the catalog has no binding until the migration's receipt binds it.
 */
const move = {bc_id: bc, advertiser_id: account, catalog_id: '6001'};
function fixture(extra = {}) {
  return catalogFixture({
    state: {catalogs: [catalogRow('5002')]},
    bindCatalog: false,
    ...extra,
    provider({method, path, query, body, state}) {
      if (method === 'GET' && path === '/v1.3/catalog/get/') {
        const rows = state.catalogs.filter(c => !query.catalog_id || c.catalog_id === query.catalog_id);
        return catalogList(rows);
      }
      if (method === 'POST' && path === '/v1.3/catalog/capitalize/') {
        state.catalogs.push(catalogRow(body.catalog_id));
        return {};
      }
    },
  });
}

test('a catalog is migrated into a bound Business Center, verified in its list, and bound by the receipt', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_catalog_capitalize_migrate', move));
    assert.match(p.data.creative_impact.effect, /does not say what moves with it/);
    assert.equal(isTiktokCatalogBound(f.store, f.connection, account, bc, '6001'), false);
    ok(await f.execute(p));
    assert.deepEqual(f.sent, [{path: '/v1.3/catalog/capitalize/', body: move}]);
    // Bound only once the read-back shows the catalog in the Business Center (review S3-3), not on the empty answer.
    assert.equal(isTiktokCatalogBound(f.store, f.connection, account, bc, '6001'), false);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    assert.equal(isTiktokCatalogBound(f.store, f.connection, account, bc, '6001'), true);
  } finally {
    f.close();
  }
});

test('refused: an unbound Business Center, a catalog already in it, another advertiser, an unknown field', async () => {
  const u = fixture({bindBc: false});
  try {
    assertRefused(await u.prepare('tiktok_catalog_capitalize_migrate', move), 'RESOURCE_SCOPE_REQUIRED', {
      writes: u.writes,
    });
  } finally {
    u.close();
  }
  const f = fixture();
  try {
    assertRefused(
      await f.prepare('tiktok_catalog_capitalize_migrate', {...move, catalog_id: '5002'}),
      'STATE_TARGET_MISMATCH',
      {writes: f.writes},
    );
    assertRefused(
      await f.prepare('tiktok_catalog_capitalize_migrate', {...move, advertiser_id: '999'}),
      'ACCOUNT_SCOPE_MISMATCH',
      {
        writes: f.writes,
      },
    );
    assertRefused(
      await f.prepare('tiktok_catalog_capitalize_migrate', {...move, extra: 1}),
      'INVALID_TIKTOK_CATALOG_MIGRATION',
      {writes: f.writes},
    );
  } finally {
    f.close();
  }
});

test('the migration family’s Business Center rule opens no catalog read: a product read of an unbound catalog is still refused (review S3-4)', async () => {
  const f = fixture();
  try {
    assertRefused(
      await f.read('tiktok_catalog_product_get', {bc_id: bc, catalog_id: '5002'}),
      'RESOURCE_SCOPE_REQUIRED',
    );
    assertRefused(
      await f.read('tiktok_catalog_product_get', {bc_id: bc, catalog_id: '6001'}),
      'RESOURCE_SCOPE_REQUIRED',
    );
  } finally {
    f.close();
  }
});

test('a migration whose read-back does not show the catalog in the Business Center binds nothing (review R1)', async () => {
  const f = catalogFixture({
    state: {catalogs: [catalogRow('5002')]},
    bindCatalog: false,
    provider({method, path, query, state}) {
      if (method === 'GET' && path === '/v1.3/catalog/get/')
        return catalogList(state.catalogs.filter(c => !query.catalog_id || c.catalog_id === query.catalog_id));
      // TikTok answers code 0 and the catalog never appears in the Business Center.
      if (method === 'POST' && path === '/v1.3/catalog/capitalize/') return {};
    },
  });
  try {
    const p = ok(await f.prepare('tiktok_catalog_capitalize_migrate', move));
    ok(await f.execute(p));
    const v = await f.verify(p);
    assert.notEqual(v.data?.status, 'verified', JSON.stringify(v).slice(0, 300));
    assert.equal(isTiktokCatalogBound(f.store, f.connection, account, bc, '6001'), false);
    // And no other catalog is ever bound by it.
    assert.equal(isTiktokCatalogBound(f.store, f.connection, account, bc, '5002'), false);
  } finally {
    f.close();
  }
});

test('the migration family’s own authorizer opens no catalog read: a read naming an unbound catalog is refused (review S3-4)', () => {
  const f = fixture();
  try {
    const read = catalog => ({
      gateway: 'tiktok_native_action',
      accountId: account,
      method: 'GET',
      readOnly: true,
      path: '/v1.3/catalog/product/get/',
      query: {bc_id: bc, ...(catalog ? {catalog_id: catalog} : {})},
    });
    // Called directly, so no earlier family answers first: only the Business Center is bound.
    assert.throws(
      () => tiktokCatalogMigrationFamily.authorize(read('6001'), f.connection, account, f.store),
      e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
    );
    // A read that names no catalog needs the Business Center alone, and a bound catalog needs its own binding.
    assert.equal(tiktokCatalogMigrationFamily.authorize(read(undefined), f.connection, account, f.store), true);
    bindTiktokCatalog(f.store, {userId: 'u'}, f.connection, {account_id: account, bc_id: bc, catalog_id: '6001'});
    assert.equal(tiktokCatalogMigrationFamily.authorize(read('6001'), f.connection, account, f.store), true);
  } finally {
    f.close();
  }
});
