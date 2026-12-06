import {MirrorError} from './errors.js';
import {stable} from './security.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {tiktokClearedText, tiktokFilled} from './tiktok-targeting-clear.js';

/**
 * The classic ad group update, POST /v1.3/adgroup/update/ (r25-update-shapes, the lead's decision of 2026-12-03). TikTok's page "Update an ad group"
 * (slug update-an-ad-group, v1.3, read 2026-12-03 from the gateway JSON endpoint) says: "This update mode of this endpoint is full replacement, not
 * incremental update. Even if you only want to update one data field, you need to specify all required data fields." Before this, AMCP sent a body that
 * named only the fields it changed as it was given, so TikTok could reset what it left out. The review now puts every field the page lists for the
 * update, which the ad group's live read holds, back into the request at the read's own value, verbatim, and shows each as `restated_unchanged`. A field
 * the read does not hold is never invented, and a read that does not return the ad group refuses the update.
 *
 * What stays out of the fill, each by the page:
 * - the three fields it marks incremental (share_disabled, zipcode_ids, purchase_intention_keyword_ids): a value the caller names adds to what the
 *   ad group holds, and an omitted one is kept, so none is restated, and the review says so for each the caller names;
 * - schedule_start_time, and schedule_type that goes with it, once the start is in the past ("cannot be updated if the schedule_start_time ... is earlier
 *   than the current time"), and ios14_targeting with min_ios_version once it is IOS14_PLUS ("cannot be updated"): TikTok keeps what it cannot change;
 * - the partner of a field the caller names (bid_price and conversion_bid_price, saved_audience_id and audience_ids, device_model_ids and
 *   device_price_ranges, the two Pangle package lists): they exclude each other.
 * UNVERIFIED: that the page's field list is exactly what the ad group read returns under the same names, and the budget and bid type while Campaign
 * Budget Optimization is on (the page says they "cannot be updated" then; the read of the ad group does not say whether it is on).
 */
export const tiktokAdgroupUpdatePath = '/v1.3/adgroup/update/';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
/** The request parameters the page lists, in its order, without the two identifiers. */
export const adgroupUpdateFields: readonly string[] = Object.freeze([
  'adgroup_name',
  'catalog_authorized_bc_id',
  'deep_funnel_optimization_status',
  'deep_funnel_event_source',
  'deep_funnel_event_source_id',
  'deep_funnel_optimization_event',
  'comment_disabled',
  'share_disabled',
  'blocked_pangle_app_ids',
  'search_result_enabled',
  'automated_keywords_enabled',
  'search_keywords',
  'audience_type',
  'audience_rule',
  'saved_audience_id',
  'auto_targeting_enabled',
  'shopping_ads_retargeting_type',
  'shopping_ads_retargeting_actions_days',
  'included_custom_actions',
  'excluded_custom_actions',
  'shopping_ads_retargeting_custom_audience_relation',
  'location_ids',
  'zipcode_ids',
  'languages',
  'gender',
  'age_groups',
  'exclude_age_under_eighteen',
  'spending_power',
  'household_income',
  'audience_ids',
  'smart_audience_enabled',
  'excluded_audience_ids',
  'interest_category_ids',
  'interest_keyword_ids',
  'purchase_intention_keyword_ids',
  'actions',
  'smart_interest_behavior_enabled',
  'included_pangle_audience_package_ids',
  'excluded_pangle_audience_package_ids',
  'operating_systems',
  'min_android_version',
  'ios14_targeting',
  'min_ios_version',
  'device_model_ids',
  'network_types',
  'carrier_ids',
  'isp_ids',
  'device_price_ranges',
  'targeting_expansion',
  'contextual_tag_ids',
  'brand_safety_type',
  'category_exclusion_ids',
  'vertical_sensitivity_id',
  'budget',
  'schedule_type',
  'schedule_start_time',
  'schedule_end_time',
  'dayparting',
  'frequency',
  'frequency_schedule',
  'secondary_optimization_event',
  'bid_type',
  'bid_price',
  'conversion_bid_price',
  'deep_bid_type',
  'roas_bid',
  'deep_cpa_bid',
  'next_day_retention',
  'pacing',
  'is_hfss',
  'is_lhf_compliance',
]);
/** Fields the page marks as supporting incremental updates: a value named adds to what the ad group holds. */
export const adgroupIncrementalFields: readonly string[] = Object.freeze([
  'share_disabled',
  'zipcode_ids',
  'purchase_intention_keyword_ids',
]);
const exclusive: readonly (readonly [string, string])[] = [
  ['bid_price', 'conversion_bid_price'],
  ['saved_audience_id', 'audience_ids'],
  ['device_model_ids', 'device_price_ranges'],
  ['included_pangle_audience_package_ids', 'excluded_pangle_audience_package_ids'],
];
const held = (v: unknown): boolean =>
  v !== undefined &&
  v !== null &&
  v !== '' &&
  !(Array.isArray(v) && v.length === 0) &&
  !(obj(v) && Object.keys(v).length === 0);
const rows = (state: unknown[]): JsonObject[] =>
  state.flatMap(v => (obj(v) && obj(v.data) && Array.isArray(v.data.list) ? v.data.list : [])).filter(obj);
/** TikTok writes its times as 'YYYY-MM-DD HH:MM:SS' in UTC; a time that does not parse counts as passed (nothing is restated against it). */
const passed = (v: unknown): boolean => {
  const at = typeof v === 'string' ? Date.parse(v.replace(' ', 'T') + 'Z') : NaN;
  return !Number.isFinite(at) || at < Date.now();
};

/**
 * The fields of a classic ad group update whose value is the ad group's own, as the review read it, whether the caller named them or AMCP restated them
 * (the provider's `unchangedFields`, as Snapchat's campaign PUT): the spend and activation rules read no field of this list as an edit, so a rename that
 * restates the budget and the bids asks for no spend confirmation, while a changed budget is judged as it always was.
 */
export function tiktokAdgroupUnchangedFields(plan: CompiledRequest, state: unknown): string[] {
  if (plan.gateway !== 'tiktok_native_action' || plan.method !== 'POST' || plan.path !== tiktokAdgroupUpdatePath)
    return [];
  const body = obj(plan.body) ? plan.body : {},
    row = rows(Array.isArray(state) ? state : []).find(r => String(r.adgroup_id) === String(body.adgroup_id));
  return row
    ? Object.keys(body).filter(
        k => k !== 'advertiser_id' && k !== 'adgroup_id' && Object.hasOwn(row, k) && stable(body[k]) === stable(row[k]),
      )
    : [];
}
/** The update without those fields (the identifiers stay): what the spend and activation scans read. */
export function tiktokAdgroupWithoutUnchanged(plan: CompiledRequest, state: unknown): CompiledRequest {
  const same = new Set(tiktokAdgroupUnchangedFields(plan, state));
  return same.size
    ? {...plan, body: Object.fromEntries(Object.entries(plan.body as JsonObject).filter(([k]) => !same.has(k)))}
    : plan;
}

/**
 * The targeting settings an update names whose value changes, each before and after, so a limit the update removes is seen (r25-targetclear-global; the
 * Smart+ edit's `cleared (no limit)`, src/tiktok-smart-plus-targeting-edits.ts). TikTok's page "Update an ad group" (update-an-ad-group v1.3, read
 * 2026-12-06) says a languages list may be empty or left out for no limit, gender GENDER_UNLIMITED is no limit, and age_groups takes [] in its age-restriction
 * note: those three are called cleared. For the other lists (location_ids, the interests, the audiences, devices, carriers, ISPs) the page is silent
 * on an empty list, so they are sent as given and shown before and after, with no claim that they clear: the read-back shows what the ad group holds.
 */
const documentedClears = ['languages', 'age_groups'];
const targetingLists = [
  'location_ids',
  'interest_category_ids',
  'interest_keyword_ids',
  'audience_ids',
  'excluded_audience_ids',
  'device_model_ids',
  'carrier_ids',
  'isp_ids',
];
/** The lists a classic update sent as [] (the read-back's evidence of a clear is on these, whether or not the page documents them). */
export const classicClearedLists = (body: JsonObject): string[] =>
  [...documentedClears, ...targetingLists].filter(k => Array.isArray(body[k]) && !body[k].length);
const sortedText = (v: unknown) => stable(Array.isArray(v) ? [...v].map(x => stable(x)).sort() : v);
function classicTargetingChanges(body: JsonObject, row: JsonObject): JsonObject | undefined {
  const fields: JsonObject = {},
    cleared: string[] = [],
    silent: string[] = [];
  for (const k of [...documentedClears, 'gender', ...targetingLists]) {
    if (!Object.hasOwn(body, k)) continue;
    const before = row[k] ?? null,
      after = body[k];
    if (sortedText(before) === sortedText(after)) continue;
    const clears =
        tiktokFilled(before) &&
        (k === 'gender'
          ? after === 'GENDER_UNLIMITED'
          : Array.isArray(after) && !after.length && documentedClears.includes(k)),
      emptied = tiktokFilled(before) && Array.isArray(after) && !after.length;
    fields[k] = {before, after: clears ? tiktokClearedText : after};
    if (clears) cleared.push(k);
    else if (emptied) silent.push(k);
  }
  if (!Object.keys(fields).length) return undefined;
  return {
    targeting_changes: fields,
    ...(cleared.length || silent.length
      ? {
          widens_delivery:
            'This update removes the limit of ' +
            [...cleared, ...silent].join(', ') +
            ', so the ad group can reach people it did not. It needs spend_change_confirmed.' +
            (silent.length
              ? ' TikTok’s page does not say whether an empty list clears ' +
                silent.join(', ') +
                ': it is sent as given, and the read-back shows what the ad group holds.'
              : ''),
        }
      : {}),
  };
}

/**
 * Fills a classic ad group update from the review's read and says what it did, or undefined when the request is not that update or there is nothing to
 * say. Called after the state read and before the review is fingerprinted (the provider's `writes.impact`), at prepare and again at execute, where the
 * body is already whole and nothing more is filled.
 */
export function tiktokAdgroupUpdateImpact(plan: CompiledRequest, state: unknown[]): JsonObject | undefined {
  if (plan.gateway !== 'tiktok_native_action' || plan.method !== 'POST' || plan.path !== tiktokAdgroupUpdatePath)
    return undefined;
  const body = obj(plan.body) ? plan.body : {},
    named = body.adgroup_id,
    id = typeof named === 'string' || typeof named === 'number' ? String(named) : undefined;
  if (id === undefined) return undefined;
  const row = rows(state).find(r => String(r.adgroup_id) === id);
  if (!row)
    throw new MirrorError(
      'INCOMPLETE_STATE',
      'The live read of ad group {adgroup_id} is required to complete its update, because TikTok replaces the whole ad group, and it did not return the ad group. Nothing was sent.',
      {adgroup_id: id},
      502,
      false,
      {adgroup_id: id},
    );
  const skip = new Set<string>(adgroupIncrementalFields);
  if (passed(row.schedule_start_time)) ['schedule_start_time', 'schedule_type'].forEach(k => skip.add(k));
  if (row.ios14_targeting === 'IOS14_PLUS') ['ios14_targeting', 'min_ios_version'].forEach(k => skip.add(k));
  for (const [a, b] of exclusive) {
    if (Object.hasOwn(body, a)) skip.add(b);
    if (Object.hasOwn(body, b)) skip.add(a);
  }
  // The bid fields follow the bid strategy the page names (the review S3-A; update-an-ad-group, read 2026-12-03): the ad group's own, or the one the caller
  // names. bid_price "Valid only when bid_type is BID_TYPE_CUSTOM and billing_event is CPC, CPM, or CPV"; conversion_bid_price "Valid only when bid_type is
  // BID_TYPE_CUSTOM and billing_event is OCPM"; roas_bid "Required when deep_bid_type is VO_MIN_ROAS"; deep_cpa_bid is for the other in-app event strategies;
  // secondary_optimization_event is passed with deep_bid_type; next_day_retention "Only valid when ... secondary_optimization_event is NEXT_DAY_OPEN".
  // The page says budget "cannot be updated" and returns 0.0 under Campaign Budget Optimization, and that bid_type and pacing are then not updatable or ignored:
  // a budget of 0 is that case, so none of the three is restated. A zero bid is no price: it is never restated.
  const bidType = Object.hasOwn(body, 'bid_type') ? body.bid_type : row.bid_type,
    custom = bidType === 'BID_TYPE_CUSTOM',
    deep = Object.hasOwn(body, 'deep_bid_type') ? body.deep_bid_type : row.deep_bid_type;
  if (Number(row.budget) === 0 && row.budget !== undefined && row.budget !== null)
    ['budget', 'bid_type', 'pacing'].forEach(k => skip.add(k));
  if (!(custom && ['CPC', 'CPM', 'CPV'].includes(String(row.billing_event)))) skip.add('bid_price');
  if (!(custom && row.billing_event === 'OCPM')) skip.add('conversion_bid_price');
  if (deep !== 'VO_MIN_ROAS') skip.add('roas_bid');
  if (!held(deep) || deep === 'VO_MIN_ROAS') skip.add('deep_cpa_bid');
  if (!held(deep)) skip.add('secondary_optimization_event');
  if (row.secondary_optimization_event !== 'NEXT_DAY_OPEN') skip.add('next_day_retention');
  const none = (k: string) =>
    ['bid_price', 'conversion_bid_price', 'deep_cpa_bid', 'roas_bid'].includes(k) && Number(row[k]) === 0;
  const fill = adgroupUpdateFields.filter(k => !Object.hasOwn(body, k) && !skip.has(k) && held(row[k]) && !none(k)),
    incremental = adgroupIncrementalFields.filter(k => Object.hasOwn(body, k));
  const targeting = classicTargetingChanges(body, row);
  if (!fill.length && !incremental.length && !targeting) return undefined;
  // A search keyword goes back as the page's own fields, without the output keys a read adds (reject_info and the like).
  const keyword = (v: unknown) =>
    obj(v)
      ? Object.fromEntries(
          ['keyword', 'match_type', 'keyword_bid_type', 'keyword_bid']
            .filter(k => Object.hasOwn(v, k))
            .map(k => [k, v[k]]),
        )
      : v;
  const restated = Object.fromEntries(
    fill.map(k => [k, k === 'search_keywords' && Array.isArray(row[k]) ? (row[k] as unknown[]).map(keyword) : row[k]]),
  );
  if (fill.length) {
    // The request that is sent holds them (replaced, not changed: the caller's arguments stay as sent), before the review is fingerprinted.
    plan.body = {...body, ...restated};
  }
  return {
    provider: 'tiktok',
    effect:
      'TikTok replaces the whole ad group on an update, so a field the update leaves out may be reset. AMCP puts every field the update page lists that the ad group’s live read holds back into the request at its read value (restated_unchanged), and the read-back compares each one.',
    ...(fill.length ? {restated_unchanged: [{adgroup_id: id, fields: restated}]} : {}),
    ...(targeting ?? {}),
    ...(incremental.length
      ? {
          incremental_fields: Object.fromEntries(
            incremental.map(k => [
              k,
              'TikTok adds the value you name to what the ad group holds; it does not replace it.',
            ]),
          ),
        }
      : {}),
    source: 'https://business-api.tiktok.com/portal/docs/update-an-ad-group/v1.3',
    docs_read: 'slug update-an-ad-group, 2026-12-03',
    recovery:
      'Read the ad group again after the update. UNVERIFIED: that the read returns every listed field under the update page’s names, and the budget and bid type while Campaign Budget Optimization is on.',
  };
}
