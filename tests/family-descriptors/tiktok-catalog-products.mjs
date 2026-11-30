import {bindTiktokCatalog} from '../../dist/src/tiktok-catalog-scope.js';
import {failed, list, ok} from './_tiktok.mjs';

const row = (type = 'ECOM') => ({
  catalog_id: '5001',
  catalog_name: 'Store catalog',
  catalog_type: type,
  catalog_conf: {country: 'US', currency: 'USD'},
  create_time: '2026-01-01 00:00:00',
});
const bind = ({store, owner, login}) => {
  bindTiktokCatalog(
    store,
    owner,
    {...login, accounts: ['123']},
    {account_id: '123', bc_id: '9001', catalog_id: '5001'},
  );
};

// tiktok_catalog_products: POST /v1.3/catalog/product/update/ (TikTok "Update products", read 2026-11-29). The decisive
// fact is that the product is still in the catalog ("Get products"): one removed after the review is refused by the family.
export default {
  family: 'tiktok_catalog_products',
  risk: 'settings',
  gateway: 'tiktok_native_action',
  account: '123',
  request: {
    action: 'tiktok_catalog_product_update',
    payload: {bc_id: '9001', catalog_id: '5001', products: [{sku_id: 'S1', title: 'New title'}]},
  },
  seed: () => ({skus: ['S1'], status: 'SUCCESS'}),
  setup: bind,
  unpaginated:
    'The named-product read asks for at most 100 SKU IDs in one page, and the catalog read takes one catalog by its ID.',
  partialCodes: ['PLATFORM_ERROR', 'WRITE_REJECTED'],
  isWrite: ({method, path}) => method === 'POST' && path.endsWith('/v1.3/catalog/product/update/'),
  provider({method, url, path, state, mode}) {
    if (method === 'GET' && path.endsWith('/v1.3/catalog/get/')) return list([row()]);
    if (method === 'GET' && path.endsWith('/v1.3/catalog/product/get/')) {
      const ids = JSON.parse(url.searchParams.get('sku_ids'));
      return ok({
        list: ids.filter(i => state.skus.includes(i)).map(sku_id => ({sku_id})),
        page_info: {page: 1, total_number: ids.length, total_page: 1},
      });
    }
    if (method === 'GET' && path.endsWith('/v1.3/catalog/product/log/'))
      return ok({product_feed_log: {process_status: state.status, error_count: 0}});
    if (method === 'POST' && path.endsWith('/v1.3/catalog/product/update/')) {
      if (mode.partial) return failed('Product update rejected');
      return ok({feed_log_id: '7001'});
    }
  },
  decisive: {
    change: state => (state.skus = []),
    field: /named|sku/,
    refusal: {code: 'STATE_NOT_FOUND', message: /not in the catalog/},
  },
};
