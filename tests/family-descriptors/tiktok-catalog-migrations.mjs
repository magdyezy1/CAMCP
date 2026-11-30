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
  bindTiktokCatalog(store, owner, {...login, accounts: ['123']}, {account_id: '123', bc_id: '9001'});
};

// tiktok_catalog_migrations: POST /v1.3/catalog/capitalize/ (TikTok "Migrate a catalog to a BC", read 2026-11-29). The decisive
// fact is that the catalog is not yet in the Business Center ("Get catalogs"): one that arrived after the review is refused.
export default {
  family: 'tiktok_catalog_migrations',
  risk: 'settings',
  gateway: 'tiktok_native_action',
  account: '123',
  request: {
    action: 'tiktok_catalog_capitalize_migrate',
    payload: {bc_id: '9001', advertiser_id: '123', catalog_id: '6001'},
  },
  seed: () => ({catalogs: []}),
  setup: bind,
  partialCodes: ['PLATFORM_ERROR', 'WRITE_REJECTED'],
  isWrite: ({method, path}) => method === 'POST' && path.endsWith('/v1.3/catalog/capitalize/'),
  provider({method, url, path, body, state, mode}) {
    if (method === 'GET' && path.endsWith('/v1.3/catalog/get/')) {
      const only = url.searchParams.get('catalog_id'),
        rows = state.catalogs.filter(c => !only || c.catalog_id === only);
      const page = Number(url.searchParams.get('page') ?? 1);
      return ok({
        list: page === 1 ? rows.map(c => ({...c})) : [],
        page_info: {page, page_size: 100, total_number: rows.length, total_page: mode.paginate ? 99 : 1},
      });
    }
    if (method === 'POST' && path.endsWith('/v1.3/catalog/capitalize/')) {
      if (mode.partial) return failed('Catalog cannot be migrated');
      state.catalogs.push({...row(), catalog_id: body.catalog_id});
      return ok({});
    }
  },
  decisive: {
    change: state => state.catalogs.push({...row(), catalog_id: '6001'}),
    field: /catalog_ids/,
    refusal: {code: 'STATE_TARGET_MISMATCH', message: /already in Business Center/},
  },
};
