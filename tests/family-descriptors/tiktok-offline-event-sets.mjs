// tiktok_offline_event_sets: POST /v1.3/offline/update/ (TikTok "Update an Offline Event set", read 2026-12-07). The decisive
// field is the set's current `name` in "Get Offline Event sets" (`data.event_set_list`), the value the rename overwrites: a rename
// made in TikTok after the review must stop the reviewed one.
import {failed, ok} from './_tiktok.mjs';

export default {
  family: 'tiktok_offline_event_sets',
  risk: 'settings',
  gateway: 'tiktok_native_action',
  account: '123',
  request: {
    action: 'tiktok_offline_update',
    payload: {advertiser_id: '123', event_set_id: '9002', name: 'In-store sales'},
  },
  seed: () => ({
    sets: [
      {event_set_id: '9001', name: 'Web orders', description: '', auto_tracking: false},
      {event_set_id: '9002', name: 'Store sales', description: '', auto_tracking: false},
    ],
  }),
  unpaginated:
    'GET /v1.3/offline/get/ lists every offline event set of the advertiser; TikTok documents no paging fields for it',
  partialCodes: ['PLATFORM_ERROR', 'WRITE_REJECTED'],
  isWrite: ({method, path}) => method === 'POST' && path.endsWith('/v1.3/offline/update/'),
  provider({method, path, body, state, mode}) {
    if (method === 'GET' && path.endsWith('/v1.3/offline/get/'))
      return ok({event_set_list: structuredClone(state.sets)});
    if (method === 'POST' && path.endsWith('/v1.3/offline/update/')) {
      if (mode.partial) return failed('Event set name is invalid');
      state.sets.find(s => s.event_set_id === body.event_set_id).name = body.name;
      return ok({});
    }
  },
  decisive: {change: state => (state.sets[1].name = 'Renamed in TikTok'), field: /name/},
};
