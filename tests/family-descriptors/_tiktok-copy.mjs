// Shared by the two campaign copy task descriptors (package r25-m4b-smartcopy; API for Business v1.3, "Create an
// asynchronous campaign copy task" and its Upgraded Smart+ twin). Not a descriptor itself. Synthetic answers follow the
// pages: the create answers data.task_id, the source campaign and its ad groups and ads are listed by filter.
import {failed, ok} from './_tiktok.mjs';

const source = '1800000000000001',
  group = '1900000000000001';
const page = (list, more) => ({
  page: 1,
  page_size: 100,
  total_number: list.length,
  // More pages than one review reads (ten): the review refuses the snapshot as incomplete.
  total_page: more ? 12 : 1,
});
export function copyDescriptor(smart) {
  const base = smart ? '/v1.3/smart_plus' : '/v1.3',
    adId = smart ? 'smart_plus_ad_id' : 'ad_id',
    action = smart ? 'tiktok_smart_plus_campaign_copy_task_create' : 'tiktok_campaign_copy_task_create';
  return {
    family: smart ? 'tiktok_smart_plus_campaign_copy_tasks' : 'tiktok_campaign_copy_tasks',
    risk: 'budget',
    gateway: 'tiktok_native_action',
    account: '123',
    request: {
      action,
      payload: {request_id: '4242', campaign_id: source, operation_status: 'DISABLE', campaign_name: 'Copy of source'},
    },
    // The currency decides what the copied budgets mean, as for a campaign create.
    seed: () => ({
      advertiser: {advertiser_id: '123', name: 'Advertiser', currency: 'SAR', timezone: 'Asia/Riyadh'},
      tasks: 0,
    }),
    partialCodes: ['PLATFORM_ERROR', 'WRITE_REJECTED'],
    isWrite: ({method, path}) => method === 'POST' && path.endsWith(base + '/campaign/copy/task/create/'),
    provider({method, url, path, state, mode}) {
      if (method === 'GET' && path.endsWith('/v1.3/advertiser/info/')) return ok({list: [{...state.advertiser}]});
      if (method === 'GET' && path.endsWith(base + '/campaign/get/'))
        return ok({
          list: [
            {
              advertiser_id: '123',
              campaign_id: source,
              campaign_name: 'Source',
              campaign_automation_type: smart ? 'UPGRADED_SMART_PLUS' : 'MANUAL',
              objective_type: 'TRAFFIC',
              operation_status: 'DISABLE',
              budget: 100,
              budget_mode: 'BUDGET_MODE_DAY',
            },
          ],
          page_info: page([0], false),
        });
      if (method === 'GET' && path.endsWith(base + '/adgroup/get/')) {
        const list = [
          {adgroup_id: group, campaign_id: source, adgroup_name: 'Group', budget_mode: 'BUDGET_MODE_DAY', budget: 20},
        ];
        return ok({list, page_info: page(list, mode.paginate)});
      }
      if (method === 'GET' && path.endsWith(base + '/ad/get/')) {
        const list = [{[adId]: '2000000000000001', adgroup_id: group, ad_name: 'Ad'}];
        return ok({list, page_info: page(list, false)});
      }
      if (method === 'POST' && path.endsWith(base + '/campaign/copy/task/create/')) {
        if (mode.partial) return failed('Copy not allowed');
        return ok({task_id: 'task-' + ++state.tasks});
      }
    },
    decisive: {change: state => (state.advertiser.currency = 'USD'), field: /currency/},
  };
}
