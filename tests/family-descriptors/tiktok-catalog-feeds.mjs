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

// tiktok_catalog_feeds: POST /v1.3/catalog/feed/switch/ (TikTok "Update the schedule status of a feed", read 2026-11-29). The
// decisive field is the feed as "Get feeds" names it: a feed renamed in TikTok after the review must stop the reviewed one.
export default {
  family: 'tiktok_catalog_feeds',
  risk: 'settings',
  gateway: 'tiktok_native_action',
  account: '123',
  request: {
    action: 'tiktok_catalog_feed_switch_update',
    payload: {bc_id: '9001', catalog_id: '5001', feed_id: '801', status: 'ON'},
  },
  seed: () => ({feeds: [{feed_id: '801', feed_name: 'Daily feed', status: 'OFF'}]}),
  setup: bind,
  unpaginated:
    'TikTok’s Get feeds answers one feed_list with no page_info; the catalog read takes one catalog by its ID.',
  partialCodes: ['PLATFORM_ERROR', 'WRITE_REJECTED'],
  isWrite: ({method, path}) => method === 'POST' && path.endsWith('/v1.3/catalog/feed/switch/'),
  provider({method, path, body, state, mode}) {
    if (method === 'GET' && path.endsWith('/v1.3/catalog/get/')) return list([row()]);
    if (method === 'GET' && path.endsWith('/v1.3/catalog/feed/get/'))
      return ok({feed_list: state.feeds.map(f => ({...f}))});
    if (method === 'POST' && path.endsWith('/v1.3/catalog/feed/switch/')) {
      if (mode.partial) return failed('Feed schedule cannot be switched');
      state.feeds.find(f => f.feed_id === body.feed_id).status = body.status;
      return ok({});
    }
  },
  decisive: {change: state => (state.feeds[0].feed_name = 'Renamed in TikTok'), field: /name/},
};
