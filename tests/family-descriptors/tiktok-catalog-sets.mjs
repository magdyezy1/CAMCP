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

// tiktok_catalog_sets: POST /v1.3/catalog/set/update/ (TikTok "Update a product set", read 2026-11-29). The decisive field is
// the set's current name in "Get product sets", the value the rename overwrites.
export default {
  family: 'tiktok_catalog_sets',
  risk: 'settings',
  gateway: 'tiktok_native_action',
  account: '123',
  request: {
    action: 'tiktok_catalog_set_update',
    payload: {bc_id: '9001', catalog_id: '5001', product_set_id: '31', product_set_name: 'New name'},
  },
  seed: () => ({sets: [{product_set_id: '31', product_set_name: 'Old set'}]}),
  setup: bind,
  unpaginated:
    'TikTok’s Get product sets answers one list with no page_info; the catalog read takes one catalog by its ID.',
  partialCodes: ['PLATFORM_ERROR', 'WRITE_REJECTED'],
  isWrite: ({method, path}) => method === 'POST' && path.endsWith('/v1.3/catalog/set/update/'),
  provider({method, path, body, state, mode}) {
    if (method === 'GET' && path.endsWith('/v1.3/catalog/get/')) return list([row()]);
    if (method === 'GET' && path.endsWith('/v1.3/catalog/set/get/')) return ok({list: state.sets.map(s => ({...s}))});
    if (method === 'POST' && path.endsWith('/v1.3/catalog/set/update/')) {
      if (mode.partial) return failed('Product set name is invalid');
      state.sets[0].product_set_name = body.product_set_name;
      return ok({product_set_id: body.product_set_id, product_set_name: body.product_set_name});
    }
  },
  decisive: {change: state => (state.sets[0].product_set_name = 'Renamed in TikTok'), field: /name/},
};
