// tiktok_catalogs: POST /v1.3/catalog/update/ (API for Business v1.3, "Update the name of a catalog", read 2026-11-29). The
// decisive field is the catalog's current `catalog_name` in "Get catalogs", the value the rename overwrites: a rename made in
// TikTok after the review must stop the reviewed one. The login holds the administrator's binding of the exact Business
// Center and catalog (src/tiktok-catalog-scope.ts), which every catalog request needs.
import {bindTiktokCatalog} from '../../dist/src/tiktok-catalog-scope.js';
import {failed, ok} from './_tiktok.mjs';

const row = c => ({
  catalog_id: c.catalog_id,
  catalog_name: c.catalog_name,
  catalog_type: 'ECOM',
  catalog_conf: {country: 'US', currency: 'USD'},
  create_time: '2026-01-01 00:00:00',
});

export default {
  family: 'tiktok_catalogs',
  risk: 'settings',
  gateway: 'tiktok_native_action',
  account: '123',
  request: {action: 'tiktok_catalog_update', payload: {bc_id: '9001', catalog_id: '5001', name: 'Renamed catalog'}},
  seed: () => ({catalogs: [{catalog_id: '5001', catalog_name: 'Store catalog'}]}),
  setup({store, owner, login}) {
    bindTiktokCatalog(
      store,
      owner,
      {...login, accounts: ['123']},
      {account_id: '123', bc_id: '9001', catalog_id: '5001'},
    );
  },
  partialCodes: ['PLATFORM_ERROR', 'WRITE_REJECTED'],
  isWrite: ({method, path}) => method === 'POST' && path.endsWith('/v1.3/catalog/update/'),
  provider({method, url, path, body, state, mode}) {
    if (method === 'GET' && path.endsWith('/v1.3/catalog/get/')) {
      const page = Number(url.searchParams.get('page') ?? 1);
      // Another page: TikTok declares more pages (page_info.total_page) than one review reads.
      return ok({
        list: page === 1 ? state.catalogs.map(row) : [],
        page_info: {page, page_size: 100, total_number: state.catalogs.length, total_page: mode.paginate ? 99 : 1},
      });
    }
    if (method === 'POST' && path.endsWith('/v1.3/catalog/update/')) {
      if (mode.partial) return failed('Catalog name is invalid');
      state.catalogs.find(c => c.catalog_id === body.catalog_id).catalog_name = body.name;
      return ok({catalog_id: body.catalog_id});
    }
  },
  decisive: {change: state => (state.catalogs[0].catalog_name = 'Renamed in TikTok'), field: /name/},
};
