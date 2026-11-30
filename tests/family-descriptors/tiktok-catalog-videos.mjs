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

// tiktok_catalog_videos: POST /v1.3/catalog/video/delete/ (TikTok "Delete uploaded catalog videos", read 2026-11-29). The
// deletion names the video by ID only; the decisive fact is that the video is still in the catalog ("Get catalog videos").
export default {
  family: 'tiktok_catalog_videos',
  risk: 'destructive',
  gateway: 'tiktok_native_action',
  account: '123',
  request: {
    action: 'tiktok_catalog_video_delete',
    payload: {bc_id: '9001', catalog_id: '5001', catalog_video_ids: ['11_22_aa']},
  },
  seed: () => ({videos: ['11_22_aa']}),
  setup: bind,
  unpaginated:
    'The video read asks for the named video IDs, which TikTok answers without paging, and the catalog read takes one catalog by its ID.',
  partialCodes: ['PLATFORM_ERROR', 'WRITE_REJECTED'],
  isWrite: ({method, path}) => method === 'POST' && path.endsWith('/v1.3/catalog/video/delete/'),
  provider({method, url, path, body, state, mode}) {
    if (method === 'GET' && path.endsWith('/v1.3/catalog/get/')) return list([row()]);
    if (method === 'GET' && path.endsWith('/v1.3/catalog/video/get/')) {
      const ids = JSON.parse(url.searchParams.get('catalog_video_ids'));
      return ok({videos: ids.filter(i => state.videos.includes(i)).map(catalog_video_id => ({catalog_video_id}))});
    }
    if (method === 'POST' && path.endsWith('/v1.3/catalog/video/delete/')) {
      if (mode.partial) return failed('Catalog video is in use');
      state.videos = state.videos.filter(v => !body.catalog_video_ids.includes(v));
      return ok({});
    }
  },
  decisive: {
    change: state => (state.videos = []),
    field: /videos/,
    refusal: {code: 'STATE_NOT_FOUND', message: /is not in catalog/},
  },
};
