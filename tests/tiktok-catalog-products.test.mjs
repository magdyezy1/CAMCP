import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {bc, catalog, catalogFixture, catalogList, catalogRow, ok} from './helpers/tiktok-catalog-fixture.mjs';

/**
 * Catalog products (r25-m4b-catalogs, stage D), from TikTok's pages read 2026-11-29: upload-products-via-a-json-schema,
 * update-products, upload-products-via-a-file-url, remove-products and get-the-product-handling-log (v1.3). Every ID and
 * address is synthetic.
 */
const product = (sku, extra = {}) => ({
  sku_id: sku,
  title: 'Shirt ' + sku,
  description: 'A shirt.',
  availability: 'IN_STOCK',
  brand: 'Brand',
  image_url: 'https://img.example.test/' + sku + '.jpg',
  ...extra,
});
function fixture(extra = {}) {
  return catalogFixture({
    state: {skus: ['S1', 'S2'], status: 'SUCCESS', errors: 0},
    ...extra,
    provider({method, path, query, state}) {
      if (method === 'GET' && path === '/v1.3/catalog/get/') return catalogList([catalogRow()]);
      if (method === 'GET' && path === '/v1.3/catalog/product/get/') {
        const ids = JSON.parse(query.sku_ids);
        return {
          list: ids.filter(i => state.skus.includes(i)).map(sku_id => ({sku_id})),
          page_info: {page: 1, total_number: ids.length, total_page: 1},
        };
      }
      if (method === 'GET' && path === '/v1.3/catalog/product/log/')
        return {product_feed_log: {process_status: state.status, error_count: state.errors, add_count: 1}};
      if (method === 'POST' && path.startsWith('/v1.3/catalog/product/')) return {feed_log_id: '7001'};
    },
  });
}
const upload = {bc_id: bc, catalog_id: catalog, products: [product('S3'), product('S4')]};

test('products are uploaded as one reviewed write whose handling log is the read-back; the review keeps a digest, not the fields', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_catalog_product_upload', upload));
    const impact = p.data.creative_impact;
    assert.equal(impact.products.count, 2);
    assert.deepEqual(impact.products.identifiers, ['sku_id:S3', 'sku_id:S4']);
    assert.equal(
      JSON.stringify(p.data.creative_impact).includes('img.example.test'),
      false,
      'no image address in the impact',
    );
    ok(await f.execute(p));
    assert.equal(f.sent[0].path, '/v1.3/catalog/product/upload/');
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    // A failed handling is not verified.
    f.state.status = 'FAILED';
    f.state.errors = 3;
    const v = await f.verify(p);
    assert.notEqual(v.data?.status, 'verified', JSON.stringify(v).slice(0, 400));
  } finally {
    f.close();
  }
});

test('refused before any request: unbound catalog, unknown field, no identifier, two identifiers, duplicates, missing required, too many', async () => {
  const g = fixture({bindCatalog: false});
  try {
    assertRefused(await g.prepare('tiktok_catalog_product_upload', upload), 'RESOURCE_SCOPE_REQUIRED', {
      writes: g.writes,
    });
  } finally {
    g.close();
  }
  const f = fixture();
  try {
    const refuse = async (products, field) => {
      const r = await f.prepare('tiktok_catalog_product_upload', {...upload, products});
      assertRefused(r, 'INVALID_TIKTOK_CATALOG_PRODUCT', {writes: f.writes});
      assert.match(r.error.details.field, field);
    };
    await refuse([product('S3', {secret_field: 1})], /products\[0\]\.secret_field/);
    await refuse([{title: 'No id'}], /products\[0\]/);
    await refuse([product('S3', {hotel_id: 'H1'})], /products\[0\]/);
    await refuse([product('S3'), product('S3')], /^products$/);
    await refuse([{sku_id: 'S5', title: 'Only a title'}], /products\[0\]\.description/);
    await refuse([product('S3', {availability: 'MAYBE'})], /availability/);
    await refuse(
      Array.from({length: 5001}, (_, i) => product('X' + i)),
      /^products$/,
    );
    await refuse([product('S3', {title: 'bad\u0001title'})], /products\[0\]/);
  } finally {
    f.close();
  }
});

test('an update needs products the catalog holds (read first); a delete lists IDs, is destructive and reads the log', async () => {
  const f = fixture();
  try {
    assertRefused(
      await f.prepare('tiktok_catalog_product_update', {
        bc_id: bc,
        catalog_id: catalog,
        products: [{sku_id: 'GHOST', title: 'x'}],
      }),
      'STATE_NOT_FOUND',
      {writes: f.writes},
    );
    const up = ok(
      await f.prepare('tiktok_catalog_product_update', {
        bc_id: bc,
        catalog_id: catalog,
        products: [{sku_id: 'S1', title: 'New title'}],
      }),
    );
    assert.equal(up.data.creative_impact.already_in_catalog, 1);
    ok(await f.execute(up));
    assert.equal(ok(await f.verify(up)).data.status, 'verified');
    assertRefused(
      await f.prepare('tiktok_catalog_product_delete', {
        bc_id: bc,
        catalog_id: catalog,
        sku_ids: ['S1'],
        hotel_ids: ['H1'],
      }),
      'INVALID_TIKTOK_CATALOG_PRODUCT',
      {writes: () => f.writes() - 1},
    );
    assertRefused(
      await f.prepare('tiktok_catalog_product_delete', {bc_id: bc, catalog_id: catalog, sku_ids: ['NOPE']}),
      'STATE_NOT_FOUND',
      {writes: () => f.writes() - 1},
    );
    const del = ok(
      await f.prepare('tiktok_catalog_product_delete', {bc_id: bc, catalog_id: catalog, sku_ids: ['S1', 'S2']}),
    );
    f.setPolicy({allow_deletion: false});
    assertRefused(await f.execute(del), 'POLICY_DELETION_FORBIDDEN', {writes: () => f.writes() - 1});
    f.setPolicy({});
    ok(await f.execute(del));
    assert.equal(ok(await f.verify(del)).data.status, 'verified');
  } finally {
    f.close();
  }
});

test('a file upload takes an http address; OVERWRITE is destructive and credentials in the address are refused', async () => {
  const f = fixture();
  try {
    const file = {bc_id: bc, catalog_id: catalog, file_url: 'https://files.example.test/products.csv'};
    for (const bad of [
      {file_url: 'ftp://files.example.test/a.csv'},
      {file_url: 'https://u:p@files.example.test/a.csv'},
      {update_mode: 'REPLACE'},
      {feed_id: 'a b'},
    ])
      assertRefused(
        await f.prepare('tiktok_catalog_product_file_upload', {...file, ...bad}),
        'INVALID_TIKTOK_CATALOG_PRODUCT',
        {
          writes: f.writes,
        },
      );
    ok(await f.prepare('tiktok_catalog_product_file_upload', file));
    f.setPolicy({allow_deletion: false});
    assertRefused(
      await f.prepare('tiktok_catalog_product_file_upload', {...file, update_mode: 'OVERWRITE'}),
      'POLICY_DELETION_FORBIDDEN',
      {writes: f.writes},
    );
  } finally {
    f.close();
  }
});
