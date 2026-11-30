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

// tiktok_catalog_event_sources: POST /v1.3/catalog/eventsource/unbind/ (TikTok "Unbind an event source from a catalog", read
// 2026-11-29). The decisive field is the binding as "Get event source binding info" names it.
export default {
  family: 'tiktok_catalog_event_sources',
  risk: 'settings',
  gateway: 'tiktok_native_action',
  account: '123',
  request: {
    action: 'tiktok_catalog_eventsource_unbind',
    payload: {bc_id: '9001', catalog_id: '5001', pixel_code: 'CPIX1'},
  },
  seed: () => ({sources: [{app_id: null, pixel_code: 'CPIX1', event_source_name: 'Web pixel'}]}),
  setup: bind,
  unpaginated:
    'TikTok’s binding info answers one event_sources list with no page_info; the pixel list is read only to check a bind.',
  partialCodes: ['PLATFORM_ERROR', 'WRITE_REJECTED'],
  isWrite: ({method, path}) => method === 'POST' && path.endsWith('/v1.3/catalog/eventsource/unbind/'),
  provider({method, path, body, state, mode}) {
    if (method === 'GET' && path.endsWith('/v1.3/catalog/get/')) return list([row()]);
    if (method === 'GET' && path.endsWith('/v1.3/catalog/eventsource_bind/get/'))
      return ok({catalog_id: '5001', event_sources: state.sources.map(s => ({...s}))});
    if (method === 'GET' && path.endsWith('/v1.3/pixel/list/'))
      return ok({
        pixels: [{pixel_id: '7001', pixel_code: 'CPIX1'}],
        page_info: {page: 1, total_page: mode.paginate ? 99 : 1},
      });
    if (method === 'POST' && path.endsWith('/v1.3/catalog/eventsource/unbind/')) {
      if (mode.partial) return failed('Event source is not bound');
      state.sources = state.sources.filter(s => s.pixel_code !== body.pixel_code);
      return ok({});
    }
  },
  decisive: {change: state => (state.sources[0].event_source_name = 'Renamed in TikTok'), field: /name/},
};
