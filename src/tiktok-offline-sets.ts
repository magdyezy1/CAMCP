import {MirrorError} from './errors.js';
import {normalizeAccount} from './account-id.js';
import {object} from './write-common.js';
import {tiktokSmartPlusAdPath} from './tiktok-smart-plus-ads.js';
import {tiktokSmartPlusAdUpdatePath} from './tiktok-smart-plus-ad-updates.js';
import type {PrerequisiteLookup, StateReadBuilder} from './provider-adapter.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * The offline event sets an Upgraded Smart+ ad names (`ad_configuration.tracking_info.tracking_offline_event_set_ids`, create and update; r25-undecided-prereq,
 * 2026-12-07). Before such a write is stored, the advertiser's own offline event set list is read (`GET /v1.3/offline/get/`, catalog action tiktok_offline_get,
 * request fields advertiser_id, event_set_ids and name; .mirror/CATALOG/tiktok_native_action.json). A set the list does not hold is refused here, naming it
 * and the sets the advertiser has. TikTok decides what it accepts, so a read that fails leaves the check undecided and TikTok decides at execute.
 *
 * The answer is `data.event_set_list`, each row with `event_set_id` (TikTok's get-offline-event-sets page, read 2026-12-07, and the lead's live read the same
 * day; r25-tiktok-offline-writes corrected the earlier reading `data.event_sets`, which made every real answer undecided). Any other shape, a row without an
 * ID, or a list that says it holds more than it returned is UNREADABLE, which is undecided, never a refusal.
 */
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const field = 'ad_configuration.tracking_info.tracking_offline_event_set_ids';

/** The offline event set IDs the request names (only well-formed ones: the shape rules refuse the rest), without repeats. */
export function tiktokNamedOfflineSets(plan: CompiledRequest): string[] {
  if (plan.gateway !== 'tiktok_native_action' || plan.method !== 'POST' || !object(plan.body)) return [];
  const b = plan.body as JsonObject,
    config =
      plan.path === tiktokSmartPlusAdPath
        ? b.ad_configuration
        : plan.path === tiktokSmartPlusAdUpdatePath
          ? (b.ad_configuration ?? b.ad_configuration_patch)
          : undefined,
    info = object(config).tracking_info,
    sets = object(info).tracking_offline_event_set_ids;
  return Array.isArray(sets) ? [...new Set(sets.filter(numeric))] : [];
}

export function tiktokPrerequisiteLookups(plan: CompiledRequest, read: StateReadBuilder): PrerequisiteLookup[] {
  const wanted = tiktokNamedOfflineSets(plan);
  if (!wanted.length || !plan.accountId) return [];
  const list = read('/v1.3/offline/get/', {advertiser_id: normalizeAccount(plan.gateway, plan.accountId)});
  // The scope guard knows a TikTok read by the action it names (as the review's own state reads do).
  list.action = 'tiktok_offline_get';
  return [
    {
      what: 'TikTok offline event sets named in tracking_offline_event_set_ids',
      reads: [list],
      decide(responses) {
        const answer = object(object(responses[0]?.data).data),
          rows = answer.event_set_list,
          total = object(answer.page_info).total_number;
        if (
          !Array.isArray(rows) ||
          rows.some(r => !['string', 'number'].includes(typeof object(r).event_set_id)) ||
          (total !== undefined && total !== rows.length)
        )
          throw new Error('unreadable');
        const held = rows.map(r => String(object(r).event_set_id)),
          absent = wanted.filter(id => !held.includes(id));
        if (absent.length)
          throw new MirrorError(
            'INVALID_TIKTOK_SMART_PLUS_AD',
            'Offline event set' +
              (absent.length === 1 ? ' ' : 's ') +
              absent.slice(0, 5).join(', ') +
              (absent.length > 5 ? ' and ' + (absent.length - 5) + ' more' : '') +
              (absent.length === 1 ? ' is' : ' are') +
              ' not among the offline event sets of this advertiser, so TikTok would refuse the ad. ' +
              (held.length
                ? 'The advertiser has: ' + held.slice(0, 20).join(', ') + (held.length > 20 ? ' and more' : '') + '.'
                : 'The advertiser has no offline event set.') +
              ' Nothing was sent.',
            {
              field,
              offline_event_set_ids: absent.slice(0, 20),
              advertiser_offline_event_set_ids: held.slice(0, 20),
              submission: 'not_sent',
            },
          );
      },
    },
  ];
}
