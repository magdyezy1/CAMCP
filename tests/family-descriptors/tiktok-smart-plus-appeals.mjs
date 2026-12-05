// tiktok_smart_plus_appeals: POST /v1.3/smart_plus/ad/appeal/ (API for Business v1.3). The decisive field is the ad's `review_status`
// in its review info (GET /v1.3/smart_plus/ad/review_info/), the state an appeal is made against; the appeal answers an empty data.
import {failed, list, ok} from './_tiktok.mjs';

export default {
  family: 'tiktok_smart_plus_appeals',
  risk: 'settings',
  gateway: 'tiktok_native_action',
  account: '123',
  request: {
    action: 'tiktok_smart_plus_ad_appeal',
    payload: {smart_plus_ad_id: '6100', appeal_reason: 'The video shows a licensed product'},
  },
  seed: () => ({
    ads: {
      6100: {
        smart_plus_ad_id: '6100',
        review_status: 'UNAVAILABLE',
        passed_locations: null,
        appeal_status: 'NOT_APPEALED',
        appeal_reject_reasons: null,
        reject_info: [{reasons: ['Restricted content'], content_info: {content_type: 'ModeVideo'}}],
      },
    },
  }),
  partialCodes: ['PLATFORM_ERROR', 'WRITE_REJECTED'],
  isWrite: ({method, path}) => method === 'POST' && path.endsWith('/v1.3/smart_plus/ad/appeal/'),
  provider({method, url, path, body, state, mode}) {
    if (method === 'GET' && path.endsWith('/v1.3/smart_plus/ad/get/')) {
      const ids = JSON.parse(url.searchParams.get('filtering')).smart_plus_ad_ids;
      return list(
        ids
          .filter(id => state.ads[id])
          .map(id => ({smart_plus_ad_id: id, adgroup_id: '300', operation_status: 'ENABLE'})),
        mode.paginate,
      );
    }
    if (method === 'GET' && path.endsWith('/v1.3/smart_plus/ad/review_info/')) {
      const ids = JSON.parse(url.searchParams.get('smart_plus_ad_ids'));
      return ok({
        smart_plus_ad_review_infos: ids.filter(id => state.ads[id]).map(id => structuredClone(state.ads[id])),
        material_review_infos: [],
      });
    }
    if (method === 'POST' && path.endsWith('/v1.3/smart_plus/ad/appeal/')) {
      if (mode.partial) return failed('The ad cannot be appealed');
      state.ads[body.smart_plus_ad_id].appeal_status = 'APPEALING';
      return ok({});
    }
  },
  decisive: {
    change: state => (state.ads[6100].review_status = 'PART_AVAILABLE'),
    field: /review_status/,
  },
};
