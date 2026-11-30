import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {bc, catalog, catalogFixture, catalogList, catalogRow, ok} from './helpers/tiktok-catalog-fixture.mjs';
import {tiktokCreated} from '../dist/src/tiktok-write-reconciliation.js';

/**
 * Catalog product sets (r25-m4b-catalogs, stage C), from TikTok's pages read 2026-11-29: create-a-product-set-by-conditions,
 * update-a-product-set, delete-product-sets, product-set-operators-and-fields and get-product-sets (v1.3). Synthetic IDs.
 */
const conditions = {
  and: [
    {field: 'gender', operation: 'EQUAL', value: 'MALE'},
    {field: 'price', operation: 'GTE', value: '50'},
    {field: 'brand', operation: 'I_CONTAIN', value: ['Brand', 'Other']},
  ],
};
const createBody = {bc_id: bc, catalog_id: catalog, product_set_name: 'Men over 50', conditions};
function fixture(extra = {}) {
  return catalogFixture({
    state: {sets: [{product_set_id: '31', product_set_name: 'Old set'}], next: 40, type: 'ECOM'},
    ...extra,
    provider({method, path, body, state}) {
      if (method === 'GET' && path === '/v1.3/catalog/get/') return catalogList([catalogRow(catalog, state.type)]);
      if (method === 'GET' && path === '/v1.3/smart_plus/ad/get/')
        return {list: [], page_info: {page: 1, page_size: 100, total_number: 0, total_page: 1}};
      if (method === 'GET' && path === '/v1.3/ad/get/')
        return {list: [], page_info: {page: 1, page_size: 100, total_number: 0, total_page: 1}};
      if (method === 'GET' && path === '/v1.3/catalog/set/get/')
        return {list: state.sets.map(s => ({...s, product_count: 3}))};
      if (method === 'POST' && path === '/v1.3/catalog/set/create/') {
        const id = String(state.next++);
        state.sets.push({product_set_id: id, product_set_name: body.product_set_name});
        return {product_set_id: id, product_set_name: body.product_set_name, product_count: 2};
      }
      if (method === 'POST' && path === '/v1.3/catalog/set/update/') {
        const s = state.sets.find(x => x.product_set_id === body.product_set_id);
        if (body.product_set_name) s.product_set_name = body.product_set_name;
        return {product_set_id: s.product_set_id, product_set_name: s.product_set_name};
      }
      if (method === 'POST' && path === '/v1.3/catalog/set/delete/') {
        state.sets = state.sets.filter(s => !body.product_set_ids.includes(s.product_set_id));
        return {product_set_ids: body.product_set_ids};
      }
    },
  });
}

test('a product set is created by conditions, renamed and deleted; each is verified from the set list', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_catalog_set_create', createBody));
    assert.deepEqual(p.data.creative_impact.conditions, conditions);
    ok(await f.execute(p));
    assert.deepEqual(f.sent, [{path: '/v1.3/catalog/set/create/', body: createBody}]);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    const up = ok(
      await f.prepare('tiktok_catalog_set_update', {
        bc_id: bc,
        catalog_id: catalog,
        product_set_id: '40',
        product_set_name: 'Renamed',
      }),
    );
    ok(await f.execute(up));
    assert.equal(ok(await f.verify(up)).data.status, 'verified');
    const del = ok(
      await f.prepare('tiktok_catalog_set_delete', {bc_id: bc, catalog_id: catalog, product_set_ids: ['40', '31']}),
    );
    assert.match(del.data.creative_impact.effect, /No enabled ad of this advertiser, Upgraded Smart\+ or classic/);
    ok(await f.execute(del));
    assert.equal(ok(await f.verify(del)).data.status, 'verified');
    assert.equal(f.state.sets.length, 0);
  } finally {
    f.close();
  }
});

test('conditions use only the operators page: unknown field, operator off the field, wrong value type, enum, shape, volume', async () => {
  const f = fixture();
  try {
    const refuse = async (c, field) => {
      const r = await f.prepare('tiktok_catalog_set_create', {...createBody, conditions: c});
      assertRefused(r, 'INVALID_TIKTOK_CATALOG_SET', {writes: f.writes});
      assert.match(r.error.details.field, field);
    };
    await refuse({and: [{field: 'sku_id', operation: 'EQUAL', value: 'S1'}]}, /\.field$/);
    await refuse({and: [{field: 'price', operation: 'WILDCARD', value: '5'}]}, /\.operation$/);
    await refuse({and: [{field: 'title', operation: 'CONTAIN', value: 'x'}]}, /\.operation$/);
    await refuse({and: [{field: 'brand', operation: 'CONTAIN', value: 'single'}]}, /\.value$/);
    await refuse({and: [{field: 'gender', operation: 'EQUAL', value: ['MALE']}]}, /\.value$/);
    await refuse({and: [{field: 'gender', operation: 'EQUAL', value: 'ROBOT'}]}, /\.value$/);
    await refuse({and: [{field: 'price', operation: 'BETWEEN', value: '5'}]}, /\.operation$/);
    await refuse({and: [], or: []}, /^conditions$/);
    await refuse({xor: [{field: 'price', operation: 'GT', value: 1}]}, /^conditions$/);
    await refuse(
      {or: [{field: 'brand', operation: 'CONTAIN', value: Array.from({length: 1025}, (_, i) => 'b' + i)}]},
      /^conditions$/,
    );
    assertRefused(
      await f.prepare('tiktok_catalog_set_create', {...createBody, product_set_name: 'x'.repeat(129)}),
      'INVALID_TIKTOK_CATALOG_SET',
      {
        writes: f.writes,
      },
    );
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
});

test('refused after reading: unbound catalog, a taken name, an absent set, a catalog that is not E-commerce', async () => {
  const u = fixture({bindCatalog: false});
  try {
    assertRefused(await u.prepare('tiktok_catalog_set_create', createBody), 'RESOURCE_SCOPE_REQUIRED', {
      writes: u.writes,
    });
  } finally {
    u.close();
  }
  const f = fixture();
  try {
    assertRefused(
      await f.prepare('tiktok_catalog_set_create', {...createBody, product_set_name: 'OLD SET'}),
      'CONFIGURATION_EXISTS',
      {writes: f.writes},
    );
    assertRefused(
      await f.prepare('tiktok_catalog_set_delete', {bc_id: bc, catalog_id: catalog, product_set_ids: ['99']}),
      'STATE_NOT_FOUND',
      {
        writes: f.writes,
      },
    );
    assertRefused(
      await f.prepare('tiktok_catalog_set_update', {bc_id: bc, catalog_id: catalog, product_set_id: '31'}),
      'INVALID_TIKTOK_CATALOG_SET',
      {
        writes: f.writes,
      },
    );
    f.state.type = 'HOTEL';
    assertRefused(await f.prepare('tiktok_catalog_set_create', createBody), 'INVALID_TIKTOK_CATALOG_SET', {
      writes: f.writes,
    });
  } finally {
    f.close();
  }
});

test('allow_deletion:false refuses a set delete at prepare; a lost set create is reconciled by name', async () => {
  const f = fixture();
  try {
    const del = ok(
      await f.prepare('tiktok_catalog_set_delete', {bc_id: bc, catalog_id: catalog, product_set_ids: ['31']}),
    );
    f.setPolicy({allow_deletion: false});
    assertRefused(await f.execute(del), 'POLICY_DELETION_FORBIDDEN', {writes: f.writes});
    const plan = {
      gateway: 'tiktok_native_action',
      accountId: '123',
      method: 'POST',
      path: '/v1.3/catalog/set/create/',
      body: createBody,
    };
    const lookup = tiktokCreated(
      plan,
      (path, query) => ({gateway: 'tiktok_native_action', method: 'GET', path, query, headers: {}}),
      {
        state: [],
        claimedAt: Date.now(),
        existing: {ids: ['31'], whole: true},
      },
    );
    const answer = rows => ({data: {code: 0, data: {list: rows}}});
    const hit = lookup.match([
      answer([
        {product_set_id: '31', product_set_name: 'Old set'},
        {product_set_id: '77', product_set_name: 'Men over 50'},
      ]),
    ]);
    assert.deepEqual(
      hit.found.map(x => x.id),
      ['77'],
    );
    assert.equal(lookup.receipt(hit.found).data.product_set_id, '77');
  } finally {
    f.close();
  }
});

test('a set delete is refused while an enabled Upgraded Smart+ ad shows the set, and allowed once it is paused (review S2-3)', async () => {
  const f = catalogFixture({
    state: {
      sets: [{product_set_id: '31', product_set_name: 'Old set'}],
      ads: [
        {
          smart_plus_ad_id: '5201',
          ad_name: 'Catalog ad',
          operation_status: 'ENABLE',
          ad_configuration: {product_set_id: '31', product_specific_type: 'PRODUCT_SET'},
        },
      ],
    },
    provider({method, path, state}) {
      if (method === 'GET' && path === '/v1.3/catalog/get/') return catalogList([catalogRow()]);
      if (method === 'GET' && path === '/v1.3/catalog/set/get/') return {list: state.sets.map(s => ({...s}))};
      if (method === 'GET' && path === '/v1.3/smart_plus/ad/get/')
        return {
          list: state.ads.map(a => ({...a})),
          page_info: {page: 1, page_size: 100, total_number: state.ads.length, total_page: 1},
        };
      if (method === 'GET' && path === '/v1.3/ad/get/')
        return {
          list: (state.classic ?? []).map(a => ({...a})),
          page_info: {page: 1, page_size: 100, total_number: (state.classic ?? []).length, total_page: 1},
        };
      if (method === 'POST' && path === '/v1.3/catalog/set/delete/') return {product_set_ids: ['31']};
    },
  });
  try {
    const del = {bc_id: bc, catalog_id: catalog, product_set_ids: ['31']};
    const r = await f.prepare('tiktok_catalog_set_delete', del);
    assertRefused(r, 'STATE_TARGET_MISMATCH', {writes: f.writes});
    assert.deepEqual(r.error.details.ad_ids, ['5201']);
    f.state.ads[0].operation_status = 'DISABLE';
    ok(await f.prepare('tiktok_catalog_set_delete', del));
  } finally {
    f.close();
  }
});

test('a set delete is refused while an enabled classic ad shows the set (the Get ads page returns product_set_id), and released once it is paused', async () => {
  const f = catalogFixture({
    state: {
      sets: [{product_set_id: '31', product_set_name: 'Old set'}],
      classic: [{ad_id: '8101', ad_name: 'Classic catalog ad', operation_status: 'ENABLE', product_set_id: '31'}],
    },
    provider({method, path, state}) {
      if (method === 'GET' && path === '/v1.3/catalog/get/') return catalogList([catalogRow()]);
      if (method === 'GET' && path === '/v1.3/catalog/set/get/') return {list: state.sets.map(s => ({...s}))};
      if (method === 'GET' && path === '/v1.3/smart_plus/ad/get/')
        return {list: [], page_info: {page: 1, page_size: 100, total_number: 0, total_page: 1}};
      if (method === 'GET' && path === '/v1.3/ad/get/')
        return {
          list: state.classic.map(a => ({...a})),
          page_info: {page: 1, page_size: 100, total_number: 1, total_page: 1},
        };
    },
  });
  try {
    const del = {bc_id: bc, catalog_id: catalog, product_set_ids: ['31']};
    const r = await f.prepare('tiktok_catalog_set_delete', del);
    assertRefused(r, 'STATE_TARGET_MISMATCH', {writes: f.writes});
    assert.deepEqual(r.error.details.ad_ids, ['8101']);
    f.state.classic[0].operation_status = 'DISABLE';
    ok(await f.prepare('tiktok_catalog_set_delete', del));
  } finally {
    f.close();
  }
});
