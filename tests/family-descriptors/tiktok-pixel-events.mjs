import {failed, ok} from './_tiktok.mjs';

// tiktok_pixel_events: POST /v1.3/pixel/event/update/ (TikTok "Update a Pixel Event", read 2026-11-30). The decisive field is
// the event's current name in "Get pixels" (its `events`), the value the rename overwrites.
const owned = {ownership_status: true, asset_relation_status: 'OWNER'};
export default {
  family: 'tiktok_pixel_events',
  risk: 'settings',
  gateway: 'tiktok_native_action',
  account: '123',
  request: {
    action: 'tiktok_pixel_event_update',
    payload: {advertiser_id: '123', event_id: 'e1', event_name: 'New name'},
  },
  seed: () => ({
    events: [
      {
        event_id: 'e1',
        name: 'Old name',
        event_type: 'ON_WEB_CART',
        optimization_event: 'ON_WEB_CART',
        currency: 'USD',
        currency_value: ' ',
      },
    ],
  }),
  partialCodes: ['PLATFORM_ERROR', 'WRITE_REJECTED'],
  isWrite: ({method, path}) => method === 'POST' && path.endsWith('/v1.3/pixel/event/update/'),
  provider({method, url, path, body, state, mode}) {
    if (method === 'GET' && path.endsWith('/v1.3/pixel/list/')) {
      const page = Number(url.searchParams.get('page') ?? 1);
      return ok({
        pixels:
          page === 1
            ? [{pixel_id: '7001', pixel_code: 'CP1', asset_ownership: owned, events: state.events.map(e => ({...e}))}]
            : [],
        page_info: {page, page_size: 20, total_number: 1, total_page: mode.paginate ? 99 : 1},
      });
    }
    if (method === 'POST' && path.endsWith('/v1.3/pixel/event/update/')) {
      if (mode.partial) return failed('Event name is invalid');
      state.events[0].name = body.event_name;
      return ok({});
    }
  },
  decisive: {change: state => (state.events[0].name = 'Renamed in TikTok'), field: /name/},
};
