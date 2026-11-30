import type {ReviewedFamily} from './reviewed-family.js';
import type {JsonObject} from './types.js';
import {catalogFamily, checkIds, invalid, obj, unverified, type Role, type Route} from './tiktok-catalog-kit.js';
import {tiktokCatalogIdPattern} from './tiktok-catalog-scope.js';
import {defineFamily, fail} from './family-kit.js';

/**
 * Migrating a catalog of an ad account into a Business Center (r25-m4b-catalogs, stage B). Page read 2026-11-29 on
 * business-api.tiktok.com: /portal/docs/migrate-a-catalog-to-a-bc/v1.3. POST /v1.3/catalog/capitalize/ `bc_id` (the Business
 * Center to migrate to), `advertiser_id` (the ad account the catalog belongs to) and `catalog_id`; "you must be the owner of the
 * ad account" and an Admin of the Business Center, else an error; `data` is empty. The migration cannot be undone by AMCP.
 * Scope: the Business Center must be bound to the selected advertiser (the catalog is not in it yet, so it has no binding of
 * its own); the migration's receipt binds the catalog it moved. The read-back reads the Business Center's catalog list and
 * expects the catalog in it. The catalog's products, product sets and ads are not read: the page does not say what moves
 * with it.
 */
const code = 'INVALID_TIKTOK_CATALOG_MIGRATION',
  source = 'https://business-api.tiktok.com/portal/docs/';
const roles: Record<string, Role> = {
  held: {
    path: '/v1.3/catalog/get/',
    action: 'tiktok_catalog_get',
    query: c => ({bc_id: String(c.bc), page: 1, page_size: 100}),
    paged: true,
    project(data) {
      return {
        catalog_ids: (data.list as unknown[])
          .filter(obj)
          .map(r => String(r.catalog_id))
          .sort(),
      };
    },
  },
  // The read-back lists the Business Center's catalogs (a read that names no catalog, so the Business Center binding is enough): the
  // catalog has no binding until this read-back sees it there (review S3-3, S3-4).
  presence: {
    path: '/v1.3/catalog/get/',
    action: 'tiktok_catalog_get',
    query: c => ({bc_id: String(c.bc), page: 1, page_size: 100}),
    paged: true,
    project(data, c) {
      return {
        catalog: {present: (data.list as unknown[]).filter(obj).some(r => String(r.catalog_id) === String(c.catalog))},
      };
    },
  },
};
const routes: Record<string, Route> = {
  '/v1.3/catalog/capitalize/': {
    kind: 'migrate',
    operation: 'update',
    entity: 'catalog migration',
    allowed: ['bc_id', 'advertiser_id', 'catalog_id'],
    check(b, p) {
      checkIds(b, code);
      if (b.advertiser_id === undefined || String(b.advertiser_id) !== p.accountId)
        invalid(
          code,
          'advertiser_id',
          'advertiser_id must be the selected advertiser, the ad account the catalog belongs to.',
        );
      if (!tiktokCatalogIdPattern.test(String(b.catalog_id)))
        invalid(code, 'catalog_id', 'catalog_id must be the catalog ID.');
    },
    reads: b => [{role: 'held', ctx: {bc: b.bc_id}}],
    prerequisites(b, states) {
      const ids = states[0]?.catalog_ids;
      if (!Array.isArray(ids)) unverified('Missing verified catalog state.');
      if (ids.includes(b.catalog_id))
        fail(
          'STATE_TARGET_MISMATCH',
          'Catalog ' + b.catalog_id + ' is already in Business Center ' + b.bc_id + '.',
          {catalog_id: b.catalog_id},
          409,
        );
    },
    impact: (b, states) => ({
      provider: 'tiktok',
      scope: 'catalog_migration',
      operation: 'migrate',
      bc_id: b.bc_id,
      catalog_id: b.catalog_id,
      from_advertiser: b.advertiser_id,
      catalogs_in_business_center: Array.isArray(states[0]?.catalog_ids)
        ? (states[0]!.catalog_ids as unknown[]).length
        : null,
      may_affect_serving: false,
      effect:
        'Moves the ad account’s catalog into the Business Center. TikTok’s page does not say what moves with it (products, sets, ads) and AMCP does not read that; AMCP cannot move it back. TikTok refuses it unless the login owns the ad account and administers the Business Center.',
      verification: 'Lists the Business Center’s catalogs again and expects this catalog in it.',
      source: source + 'migrate-a-catalog-to-a-bc/v1.3',
    }),
    outcome: () => true,
    verification: b => [
      {
        role: 'presence',
        ctx: {bc: b.bc_id, catalog: b.catalog_id},
        expected: {catalog: {present: true}},
        id: 'catalog ' + b.catalog_id,
      },
    ],
    bindsReceipt: (b: JsonObject) => ({catalog_id: String(b.catalog_id)}),
  },
};
export const tiktokCatalogMigrationFamily: ReviewedFamily = defineFamily(
  catalogFamily({
    name: 'tiktok_catalog_migrations',
    module: 'src/tiktok-catalog-migrations.ts',
    tests: ['tests/tiktok-catalog-migrations.test.mjs'],
    code,
    roles,
    routes,
    bcOnly: () => true,
  }),
);
