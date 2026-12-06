import {assertNoMethodOverride, object} from './write-common.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {MirrorError} from './errors.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {defineFamily} from './family-kit.js';
import {collectViolations, refuseViolations, routeAlternative} from './violation-set.js';
import type {Alternative, Violation} from './violation-set.js';
import {
  tiktokSearchKeywordLimit,
  tiktokSearchKeywordRejected,
  tiktokSearchKeywordReviewSet,
  tiktokSearchKeywordSet,
} from './tiktok-search-keywords.js';
import {assertTiktokSmartPlusSearchKeywords} from './tiktok-smart-plus-adgroups.js';
import {tiktokAudienceGetPath} from './tiktok-paths.js';
import {tiktokTargetingProjection, assertTiktokOwnedAudiences} from './tiktok-targeting.js';
import {
  addedAudiences,
  assertTargetingEditShape,
  targetingEdit,
  targetingEditChanges,
  clearObserved,
  readOnlyObserved,
  targetingEditKeys,
  targetingEditPrerequisites,
} from './tiktok-smart-plus-targeting-edits.js';
import {
  adgroupSettingsCampaignCheck,
  assertBudgetStrategy,
  budgetCeiling,
  ceilingPolicyAmounts,
  raisingStrategy,
  tiktokSettingsAllowlistNotice,
  withSettingsAllowlistHint,
} from './tiktok-smart-plus-settings.js';

/**
 * Upgraded Smart+ ad group edits, per API for Business v1.3 "Update an Upgraded Smart+ Ad Group" and "Get Upgraded
 * Smart+ Ad Groups" (checked 2026-09-26): name, end time, dayparting, comment and share settings, and the custom bid.
 * Updates are incremental. A bid change on one ad group changes the bid of every ad group in the campaign, so the
 * review reads and shows them. Budgets use the Smart+ ad group budget family.
 *
 * r25-m4b-smartsettings (E5, E9; the same page, read 2026-12-06): targeting edits (`targeting_optimization_mode`, `suggestion_audience_enabled`,
 * `targeting_spec`) are built as a full restatement, because the page still does not say whether a targeting_spec replaces or merges
 * (src/tiktok-smart-plus-targeting-edits.ts); they change who the ad group reaches, so they are spend edits. `organic_comment_disabled`, `is_hfss` and
 * `is_lhf_compliance` are top-level fields of the page, edited without a spend confirmation (comments and a compliance declaration, no reach or price).
 *
 * The schedule (T6, r25-m4-smartedits; the same page, read 2026-11-20, impl/r25-m4-DOCS-EVIDENCE.md section 4): `schedule_type` and
 * `schedule_start_time` may be updated, and the page puts no condition on when. It allows SCHEDULE_START_END only with
 * BUDGET_MODE_TOTAL at the campaign or the ad group, and a start "up to 12 hours earlier than the current time, but cannot be later
 * than 2028-01-01 00:00:00" (UTC+0). AMCP's own, stricter rule: the schedule type is only restated (AMCP never changes it, and a
 * START_END restate is sent only when the group's row reads BUDGET_MODE_TOTAL, because a START_END group can exist without a total
 * budget: S3-3 of the lead's review), and the start is moved only on an ad group that has not started, to a time that has not come,
 * before the end in effect (a SCHEDULE_FROM_NOW group that has not started included, its end being vacuous: S3-4). Moving the start of
 * a group that is delivering changes when money is spent in a way this contract does not review. Both are spend edits, confirmed as the
 * end time is.
 *
 * R2.5 M4 (package r25-m4-search2), the keywords of a Search ad group (E6): `search_keywords` and `automated_keywords_enabled`, only for an ad
 * group of a Smart+ Search campaign of the qualified shapes (the review reads the group's campaign, `is_search_campaign`). TikTok's update
 * page (P15, impl/r25-m4-search2-DOCS.md, read 2026-11-21) says the endpoint "supports incremental updates" and records no rule for whether a
 * `search_keywords` list replaces the ad group's or is merged into it. But it sends advertisers to this very endpoint to remove or replace the
 * keywords TikTok rejected, and there is no keyword delete route, which only a list that replaces the stored one can do: the page implies a
 * replace without stating it, so it stays UNVERIFIED until a live check (a paused DNU ad group, a list without one keyword, read back). The edit
 * is built to be right in both readings: the list it sends is always the complete one, every keyword the ad group has and the new ones, and a
 * list that leaves out a keyword that is not rejected is refused with the complete list as `details.fix` and the call that prepares it
 * (`details.next_call`), as package r25-m4-smartedits does for an ad configuration patch: AMCP never sends part of a list that TikTok may take as
 * the whole. The one removal it allows is TikTok's own remedy (S3-2, the lead's review of 27528f0e): a list may leave out the keywords TikTok
 * rejected (a non-empty `reject_info`), and the impact lists them as removed. The verification is the exact set of pairs, so a TikTok that
 * merged instead would show that removal as a mismatch, never as a success; a list that a merging TikTok and a replacing one both store the
 * same way verifies in both. After the live check, removal of any keyword, listed in `removed`, is the next step. TikTok sends every keyword
 * of the ad group back to review after an update, and a campaign whose keywords are all rejected does not deliver (P15). Both keys change where
 * the ad group can serve, so both need spend_change_confirmed, as a bid does.
 */
export const tiktokSmartPlusAdgroupUpdatePath = '/v1.3/smart_plus/adgroup/update/';
const getPath = '/v1.3/smart_plus/adgroup/get/';
const campaignGetPath = '/v1.3/smart_plus/campaign/get/';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const emoji = /\p{Extended_Pictographic}/u;
const width = (s: string) => [...s].reduce((n, c) => n + (/[぀-ヿ㐀-鿿豈-﫿가-힯]/.test(c) ? 2 : 1), 0);
const time = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const utc = (v: string) => Date.parse(v.replace(' ', 'T') + 'Z');
/** The documented bid field for each optimization goal under a custom bid. */
const bids: Record<string, string[]> = {
  conversion_bid_price: ['CONVERT', 'TRAFFIC_LANDING_PAGE_VIEW', 'INSTALL', 'IN_APP_EVENT'],
  bid_price: ['CLICK'],
};
const editable = [
  'adgroup_name',
  'schedule_type',
  'schedule_start_time',
  'schedule_end_time',
  'dayparting',
  'comment_disabled',
  'share_disabled',
  'conversion_bid_price',
  'bid_price',
  'search_keywords',
  'automated_keywords_enabled',
  // r25-tracking-gaps item 4 (update-an-upgraded-smart-ad-group, read 2026-12-03): the target ROAS of VO_MIN_ROAS and the value rule set, which that page updates.
  'roas_bid',
  'value_rule_set_id',
  // r25-m4b-smartsettings: the targeting and the three flags of the page.
  'targeting_optimization_mode',
  'suggestion_audience_enabled',
  'targeting_spec',
  'organic_comment_disabled',
  'is_hfss',
  'is_lhf_compliance',
  // The page's budget strategy fields ("You can only update the budget mode when you want to update budget_auto_adjust_strategy"; no switch between the two raising strategies).
  'budget_auto_adjust_strategy',
  'budget_mode',
  'scale_budget_setting',
];
/** The fields the classic ad group edit shares by name, for the route refusal of src/tiktok-manual-ad-identities.ts (r25-fr-tiktok-route). */
export const tiktokSmartPlusAdgroupEditable: readonly string[] = editable;
/** Edits that change when or at what price the ad group can spend, or where it can serve. */
const spending = [
  'schedule_type',
  'schedule_start_time',
  'schedule_end_time',
  'dayparting',
  'conversion_bid_price',
  'bid_price',
  'search_keywords',
  'automated_keywords_enabled',
  'roas_bid',
  'value_rule_set_id',
  // Targeting widening is a spend edit (the plan's gate list; r25-m4b-smartsettings).
  'targeting_optimization_mode',
  'suggestion_audience_enabled',
  'targeting_spec',
  // A budget strategy raises a day's budget on its own.
  'budget_auto_adjust_strategy',
  'budget_mode',
  'scale_budget_setting',
];
const strategyKeys = ['budget_auto_adjust_strategy', 'budget_mode', 'scale_budget_setting'];
const strategyEdit = (b: JsonObject) => strategyKeys.some(k => b[k] !== undefined);
/** The edits of the keywords of a Search ad group (R2.5 M4): the ones that read the group's campaign. */
const searchKeys = ['search_keywords', 'automated_keywords_enabled'];
const searchEdit = (b: JsonObject) => searchKeys.some(k => b[k] !== undefined);
/** A provider token (a schedule type) as a message may quote it: capitals, digits and underscores only. */
const token = (v: unknown) => (typeof v === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(v) ? v : undefined);
/** A time as TikTok returns it, "YYYY-MM-DD HH:MM:SS"; any other text is not repeated. */
const stamp = (v: unknown) => (typeof v === 'string' && time.test(v) ? v : undefined);

export const tiktokSmartPlusAdgroupUpdateKind = (p: CompiledRequest) =>
  p.gateway === 'tiktok_native_action' && p.method === 'POST' && p.path === tiktokSmartPlusAdgroupUpdatePath;
const bidField = (b: JsonObject) => Object.keys(bids).find(k => b[k] !== undefined);
/**
 * The bid whose new value the campaign's other ad groups take: a price bid, or roas_bid (r25-m4b-smartvalue; "Update an Upgraded Smart+ Ad
 * Group", read 2026-12-06: "updating the roas_bid for one ad group will automatically update the bid_price [sic] for all other ad groups
 * under the same campaign with the new value").
 */
const sharedBid = (b: JsonObject) => bidField(b) ?? (b.roas_bid !== undefined ? 'roas_bid' : undefined);

function invalid(field: string, message: string): never {
  throw new MirrorError('INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE', message, {field});
}

const adgroupCode = 'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE';
/**
 * Where a field this edit does not take can be changed instead (r25-restate-first, the A-note): another route of AMCP with its call, or the plain
 * statement that no route is qualified or that TikTok's API has none. Each such key is an impossible rule of this call, whatever its value.
 */
function outsideContract(plan: CompiledRequest, body: JsonObject, extra: string): Violation {
  const route = (action: string, payload: JsonObject, text: string) => routeAlternative(plan, action, payload, text),
    group = numeric(body.adgroup_id) ? {adgroup_id: body.adgroup_id} : {},
    alternatives: Alternative[] =
      extra === 'budget'
        ? [
            route(
              'tiktok_smart_plus_adgroup_budget_update',
              group,
              'Budgets are changed through the Smart+ ad group budget family.',
            ),
          ]
        : extra === 'operation_status'
          ? [
              route(
                'tiktok_smart_plus_adgroup_status_update',
                {},
                'An ad group is paused or enabled through the Smart+ ad group status family.',
              ),
            ]
          : extra === 'pixel_id'
            ? [
                {
                  kind: 'api_limit',
                  text: 'API limit: the update of a Smart+ ad group takes no pixel_id (its pixel is set when the ad group is created), so the pixel of an existing ad group cannot be changed through any route AMCP knows.',
                },
              ]
            : [
                {
                  kind: 'not_qualified',
                  text: 'No qualified route of AMCP changes this field of an existing Smart+ ad group.',
                },
              ];
  return {
    field: extra,
    message:
      '"' +
      extra +
      '" is outside the qualified Smart+ ad group edit contract' +
      (extra === 'budget'
        ? '; change budgets through the Smart+ ad group budget family.'
        : extra === 'operation_status'
          ? '; pause or enable through the Smart+ status family.'
          : '.'),
    kind: 'impossible',
    alternatives,
  };
}
/**
 * Validates the request before review; nothing here reads or contacts TikTok. Every rule is judged and the edit is refused once with all of
 * them, the impossible ones (a field this edit does not take) first and each with where it can be changed instead (r25-restate-first, theme C;
 * as the Smart+ ad edit does, src/violation-set.ts).
 */
export function assertTiktokSmartPlusAdgroupUpdate(plan: CompiledRequest, body: JsonObject): void {
  const found: Violation[] = [],
    rule = (check: () => void) => collectViolations(adgroupCode, found, check);
  for (const extra of Object.keys(body).filter(k => !['advertiser_id', 'adgroup_id', ...editable].includes(k)))
    found.push(outsideContract(plan, body, extra));
  rule(() => {
    if (body.advertiser_id !== undefined && String(body.advertiser_id) !== plan.accountId)
      invalid('advertiser_id', 'advertiser_id must equal the selected advertiser.');
  });
  rule(() => {
    if (!numeric(body.adgroup_id))
      invalid('adgroup_id', 'adgroup_id must be the numeric ID of an Upgraded Smart+ ad group.');
  });
  rule(() => {
    // Not listed beside a field this edit does not take: that field is the reason nothing editable was sent, and it is already listed.
    if (!found.length && !editable.some(k => body[k] !== undefined))
      invalid('adgroup_name', 'Send at least one of ' + editable.join(', ') + '.');
  });
  rule(() => {
    if (
      body.adgroup_name !== undefined &&
      (typeof body.adgroup_name !== 'string' ||
        !body.adgroup_name.trim() ||
        width(body.adgroup_name) > 512 ||
        emoji.test(body.adgroup_name))
    )
      invalid('adgroup_name', 'adgroup_name must be nonempty, at most 512 characters and without emoji.');
  });
  rule(() => {
    if (
      body.schedule_end_time !== undefined &&
      (typeof body.schedule_end_time !== 'string' ||
        !time.test(body.schedule_end_time) ||
        !Number.isFinite(utc(body.schedule_end_time)) ||
        body.schedule_end_time >= '2038-01-01 00:00:00')
    )
      invalid('schedule_end_time', 'schedule_end_time is "YYYY-MM-DD HH:MM:SS" in UTC, before 2038-01-01 00:00:00.');
  });
  rule(() => {
    if (body.schedule_type !== undefined && !['SCHEDULE_FROM_NOW', 'SCHEDULE_START_END'].includes(body.schedule_type))
      invalid('schedule_type', 'schedule_type must be SCHEDULE_FROM_NOW or SCHEDULE_START_END.');
  });
  rule(() => {
    if (
      body.schedule_start_time !== undefined &&
      (typeof body.schedule_start_time !== 'string' ||
        !time.test(body.schedule_start_time) ||
        !Number.isFinite(utc(body.schedule_start_time)) ||
        body.schedule_start_time >= '2028-01-01 00:00:00')
    )
      invalid('schedule_start_time', 'schedule_start_time is YYYY-MM-DD HH:MM:SS in UTC, before 2028-01-01 00:00:00.');
  });
  rule(() => {
    if (body.dayparting !== undefined && (typeof body.dayparting !== 'string' || !/^[01]{336}$/.test(body.dayparting)))
      invalid('dayparting', 'dayparting is 336 characters of 0 and 1, one per half hour from Monday 00:00.');
  });
  for (const k of ['comment_disabled', 'share_disabled'])
    rule(() => {
      if (body[k] !== undefined && typeof body[k] !== 'boolean') invalid(k, k + ' must be true or false.');
    });
  // The keywords' shape is the create's rule, raised here with this family's code (R2.5 M4); its sentence is the create's.
  if (body.search_keywords !== undefined)
    rule(() => {
      try {
        assertTiktokSmartPlusSearchKeywords(body.search_keywords);
      } catch (e) {
        if (e instanceof MirrorError && e.code === 'INVALID_TIKTOK_SMART_PLUS_ADGROUP')
          invalid(String(e.details.field), e.message);
        throw e;
      }
    });
  rule(() => {
    if (body.automated_keywords_enabled !== undefined && typeof body.automated_keywords_enabled !== 'boolean')
      invalid('automated_keywords_enabled', 'automated_keywords_enabled must be true or false.');
  });
  // r25-m4b-smartsettings (E5, E9): the targeting's shape, and the three flags.
  rule(() => assertTargetingEditShape(body, invalid));
  rule(() => {
    if (strategyEdit(body)) assertBudgetStrategy(body, invalid, body.budget_mode, true);
  });
  for (const k of ['organic_comment_disabled', 'is_hfss', 'is_lhf_compliance'])
    rule(() => {
      if (body[k] !== undefined && typeof body[k] !== 'boolean') invalid(k, k + ' must be true or false.');
    });
  rule(() => {
    if (body.conversion_bid_price !== undefined && body.bid_price !== undefined)
      invalid(
        'bid_price',
        'Send one bid field: conversion_bid_price or bid_price, according to the optimization goal.',
      );
  });
  const bid = bidField(body);
  rule(() => {
    if (
      bid &&
      (typeof body[bid] !== 'number' ||
        !Number.isFinite(body[bid]) ||
        body[bid] <= 0 ||
        Math.abs((body[bid] as number) * 100 - Math.round((body[bid] as number) * 100)) > 1e-9)
    )
      invalid(bid, bid + ' must be a positive amount in the account currency with at most two decimals.');
  });
  rule(() => {
    if (
      body.roas_bid !== undefined &&
      (typeof body.roas_bid !== 'number' || !(body.roas_bid >= 0.01 && body.roas_bid <= 1000))
    )
      invalid('roas_bid', 'roas_bid must be a number from 0.01 to 1000.');
    if (body.value_rule_set_id !== undefined && !numeric(body.value_rule_set_id))
      invalid('value_rule_set_id', 'value_rule_set_id must be the numeric ID of a value rule set of the advertiser.');
  });
  refuseViolations(adgroupCode, found);
}
export function tiktokSmartPlusAdgroupUpdateRead(plan: CompiledRequest) {
  return {
    path: getPath,
    query: {
      advertiser_id: plan.accountId,
      filtering: {adgroup_ids: [(plan.body as JsonObject).adgroup_id]},
      page_size: 100,
    },
    action: 'tiktok_smart_plus_adgroup_get',
  };
}
/** After the ad group read, a bid edit also reads the campaign's ad groups, whose bids TikTok changes with it. */
export function tiktokSmartPlusAdgroupUpdateSiblingRead(
  plan: CompiledRequest,
  read: CompiledRequest,
  data: unknown,
): CompiledRequest | undefined {
  if (
    !tiktokSmartPlusAdgroupUpdateKind(plan) ||
    !sharedBid(plan.body as JsonObject) ||
    read.path !== getPath ||
    !Array.isArray((read.query?.filtering as JsonObject | undefined)?.adgroup_ids)
  )
    return;
  const row =
    obj(data) && obj(data.data) && Array.isArray(data.data.list)
      ? data.data.list.find((r: JsonObject) => String(r?.adgroup_id) === (plan.body as JsonObject).adgroup_id)
      : undefined;
  if (!numeric(row?.campaign_id)) return;
  return {
    ...read,
    query: {advertiser_id: plan.accountId, filtering: {campaign_ids: [row.campaign_id]}, page_size: 100},
  };
}
/**
 * After the ad group read, an edit of its keywords also reads the ad group's campaign: its `is_search_campaign`, which TikTok fixes at create,
 * says whether the ad group has keywords to edit at all (R2.5 M4, package r25-m4-search2). The campaign is the ad group's parent, as it is in
 * the create (src/tiktok-smart-plus-adgroups.ts).
 */
export function tiktokSmartPlusAdgroupUpdateCampaignRead(
  plan: CompiledRequest,
  read: CompiledRequest,
  data: unknown,
): CompiledRequest | undefined {
  if (
    !tiktokSmartPlusAdgroupUpdateKind(plan) ||
    // A rule set edit reads the campaign too: value rules are incompatible with special ad categories (S3-7). So does a targeting edit (RTA, special ad
    // categories, all-ages targeting: r25-m4b-smartsettings).
    !(
      searchEdit(plan.body as JsonObject) ||
      (plan.body as JsonObject).value_rule_set_id !== undefined ||
      targetingEdit(plan.body as JsonObject) ||
      strategyEdit(plan.body as JsonObject)
    ) ||
    read.path !== getPath ||
    !Array.isArray((read.query?.filtering as JsonObject | undefined)?.adgroup_ids)
  )
    return;
  const row =
    obj(data) && obj(data.data) && Array.isArray(data.data.list)
      ? data.data.list.find((r: JsonObject) => String(r?.adgroup_id) === (plan.body as JsonObject).adgroup_id)
      : undefined;
  if (!numeric(row?.campaign_id)) return;
  return {
    ...read,
    path: campaignGetPath,
    action: 'tiktok_smart_plus_campaign_get',
    query: {advertiser_id: plan.accountId, filtering: {campaign_ids: [row.campaign_id]}, page_size: 100},
    stateRole: 'parent',
  };
}
/** The campaign's ad groups must all arrive on one page. */
export function validateTiktokSmartPlusAdgroupCampaignState(read: CompiledRequest, data: JsonObject): boolean {
  if (read.gateway !== 'tiktok_native_action' || read.path !== getPath) return false;
  const campaigns = (read.query?.filtering as JsonObject | undefined)?.campaign_ids;
  if (!Array.isArray(campaigns)) return false;
  const list = data.data?.list,
    total = data.data?.page_info?.total_number;
  if (
    data.code !== 0 ||
    !Array.isArray(list) ||
    list.some((r: JsonObject) => String(r?.campaign_id) !== String(campaigns[0])) ||
    (total !== undefined && total !== list.length)
  )
    throw new MirrorError('STATE_READ_FAILED', 'TikTok must return every ad group of the campaign on one page.');
  return true;
}
/**
 * The review state of an ad group read, where it needs one. A read of the campaign's ad groups keeps each one's identity and bid, sorted, so
 * unrelated changes do not count. A read of ad groups by ID keeps the rows as they were read, except that the keywords of a Search ad group
 * are a set (R2.5 M4, package r25-m4-search2): TikTok states no order for them and adds a review status to each (`audit_status`), which moves
 * by itself, so neither is a change a review is refused for between its prepare and its execute. Everything else of a keyword stays, `reject_info`
 * included, so a rejection between the two is a change (tiktokSearchKeywordReviewSet; S2-3 and S3-3, the lead's review of 27528f0e). A read
 * with no keywords keeps the generic state.
 */
export function tiktokSmartPlusAdgroupCampaignState(read: CompiledRequest, d: JsonObject): JsonObject | undefined {
  if (read.gateway !== 'tiktok_native_action' || read.path !== getPath) return;
  const campaigns = (read.query?.filtering as JsonObject | undefined)?.campaign_ids;
  if (!Array.isArray(campaigns)) {
    const list = d.data?.list;
    return Array.isArray((read.query?.filtering as JsonObject | undefined)?.adgroup_ids) &&
      Array.isArray(list) &&
      list.some((r: JsonObject) => Array.isArray(r?.search_keywords))
      ? {
          data: {
            list: list.map((r: JsonObject) =>
              Array.isArray(r?.search_keywords)
                ? {...r, search_keywords: tiktokSearchKeywordReviewSet(r.search_keywords)}
                : r,
            ),
          },
        }
      : undefined;
  }
  if (obj(d.data) && obj(d.data.campaign_adgroups)) return {data: {campaign_adgroups: d.data.campaign_adgroups}};
  if (!Array.isArray(d.data?.list)) return;
  const adgroups = d.data.list
    .map((r: JsonObject) => ({
      adgroup_id: String(r?.adgroup_id),
      adgroup_name: r?.adgroup_name ?? null,
      bid_type: r?.bid_type ?? null,
      optimization_goal: r?.optimization_goal ?? null,
      conversion_bid_price: r?.conversion_bid_price ?? null,
      bid_price: r?.bid_price ?? null,
      roas_bid: r?.roas_bid ?? null,
    }))
    .sort((a: JsonObject, b: JsonObject) => (a.adgroup_id < b.adgroup_id ? -1 : a.adgroup_id > b.adgroup_id ? 1 : 0));
  return {data: {campaign_adgroups: {campaign_id: String(campaigns[0]), adgroups}}};
}
const rows = (state: unknown[]) =>
  state.flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.list) ? s.data.list : [])) as JsonObject[];
const campaignOf = (state: unknown[]) =>
  state
    .map(s => (obj(s) && obj(s.data) && obj(s.data.campaign_adgroups) ? s.data.campaign_adgroups : undefined))
    .find(Boolean) as JsonObject | undefined;
const targetOf = (plan: CompiledRequest, state: unknown[]) =>
  rows(state).find(r => String(r?.adgroup_id) === (plan.body as JsonObject).adgroup_id);
/** A keyword is its text with its match type: the pair a list holds at most once. */
const pairOf = (k: JsonObject) => JSON.stringify([k.keyword, k.match_type]);
/** The fields of a keyword that are its own or TikTok's record of its review, which a review never reads as a setting that a list would lose. */
const tiktokSearchKeywordOwnFields = ['keyword', 'match_type', 'audit_status', 'reject_info'];
/** A keyword by what a list says of it, without the record of its review (a reason of TikTok's is provider text and stays out of every message). */
const pairShown = (k: JsonObject) => ({keyword: k.keyword, match_type: k.match_type});
const keywordsOf = (g: JsonObject) => (Array.isArray(g.search_keywords) ? (g.search_keywords as JsonObject[]) : []);
/**
 * The refusal of a list that leaves out keywords the ad group has, with the complete list in `details.fix` and the call that prepares it
 * (`details.next_call`), the way package r25-m4-smartedits hands back a merged ad configuration: `fix` is a list of `{path, value}` JSON pointers
 * into the PAYLOAD of this edit (`fix_base` says so), and the call carries none of the options of this one (it has no connection: its
 * `meaning` says to add the connection_id). Nothing partial is ever sent, and nothing was sent.
 */
function handBack(plan: CompiledRequest, left: number, merged: JsonObject[], rejectedOut = 0): never {
  const {advertiser_id: _advertiser, ...rest} = plan.body as JsonObject;
  void _advertiser;
  throw new MirrorError(
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE',
    'Ad group ' +
      rest.adgroup_id +
      ' has ' +
      left +
      ' keyword(s) this list leaves out, and TikTok may take a list as the whole one, so AMCP never sends part of one. Send the complete list (details.fix) as search_keywords; details.next_call is that call.' +
      (rejectedOut
        ? ' The ' + rejectedOut + ' keyword(s) TikTok rejected that this list also leaves out stay out of that list.'
        : '') +
      ' Nothing was sent.',
    {
      field: 'search_keywords',
      fix_base: 'payload',
      fix: [{path: '/search_keywords', value: merged}],
      next_call: {
        tool: 'amcp_write',
        arguments: {
          action: 'prepare',
          gateway: plan.gateway,
          arguments: {
            action: 'tiktok_smart_plus_adgroup_update',
            account_id: plan.accountId,
            payload: {...rest, search_keywords: merged},
          },
        },
        meaning:
          'The same edit with the complete keyword list, as an amcp_write prepare. It carries none of the options of this call: add its connection_id and any other it had. details.fix holds the same change as a JSON pointer into this edit’s payload (details.fix_base is "payload").',
      },
    },
  );
}
/**
 * The keyword rules of an edit, against the ad group and campaign the review read (R2.5 M4, package r25-m4-search2): the ad group is in a Smart+
 * Search campaign of the qualified shapes (website conversions with a website destination, or lead generation, and no catalog), and a list
 * of keywords holds every keyword the ad group has that TikTok has not rejected: one that leaves some out is handed back whole (`handBack`), and
 * one the ad group could not hold with them is refused. A keyword with a field this edit does not know besides its text, match type and TikTok's
 * record of its review (S2-3: `audit_status`, `reject_info`) cannot be restated by a list of keywords and match types, so the edit of a list that
 * holds one is refused: a replacing TikTok would drop it.
 */
function searchPrerequisites(plan: CompiledRequest, g: JsonObject, values: unknown[], reads: CompiledRequest[]): void {
  const b = plan.body as JsonObject,
    id = b.adgroup_id,
    key = b.search_keywords !== undefined ? 'search_keywords' : 'automated_keywords_enabled',
    at = reads.findIndex(r => r.path === campaignGetPath);
  // The campaign row is the one without an ad group ID: an ad group's row names its campaign too.
  const campaign =
    at < 0
      ? undefined
      : rows([values[at]]).find(
          r => !Object.hasOwn(r, 'adgroup_id') && String(r.campaign_id) === String(g.campaign_id),
        );
  if (!campaign) throw new MirrorError('STATE_READ_FAILED', 'The campaign of ad group ' + id + ' was not read.');
  if (
    campaign.is_search_campaign !== true ||
    campaign.catalog_enabled === true ||
    !(
      campaign.objective_type === 'LEAD_GENERATION' ||
      (campaign.objective_type === 'APP_PROMOTION' &&
        ['APP_INSTALL', 'APP_RETARGETING'].includes(campaign.app_promotion_type)) ||
      (campaign.objective_type === 'WEB_CONVERSIONS' && campaign.sales_destination === 'WEBSITE')
    )
  )
    invalid(
      key,
      'Ad group ' +
        id +
        ' is not in a Smart+ Search campaign of the qualified shapes (website conversions with a website destination, lead generation, or app install or retargeting), so its keywords are not edited here.',
    );
  if (b.search_keywords === undefined) return;
  const current = keywordsOf(g),
    sent = b.search_keywords as JsonObject[],
    sentPairs = new Set(sent.map(pairOf)),
    held = new Set(current.map(pairOf)),
    left = current.filter(k => !sentPairs.has(pairOf(k)));
  // TikTok's own record of a keyword is no setting of it: `audit_status` (volatile, so already out of the state) and `reject_info` (S2-3: the
  // Smart+ keyword item is keyword, match_type, audit_status and reject_info, and the remedy of a rejected keyword is this very edit, P14, P15, P17).
  // Any other field is fail closed, since a list of keywords and match types cannot restate it.
  const own = current.find(k => Object.keys(k).some(f => !tiktokSearchKeywordOwnFields.includes(f)));
  if (own)
    // AMCP's own limit, not the caller's mistake: a capability refusal (contract, AMCP), as for a targeting setting it cannot restate.
    throw new MirrorError(
      'CAPABILITY_UNAVAILABLE',
      'Ad group ' +
        id +
        ' has a keyword that carries a setting AMCP cannot restate yet (TikTok documents none for a Smart+ keyword besides its review status), and a list of keywords and match types would lose it. Nothing was sent. Edit its keywords in TikTok Ads Manager.',
      {
        field: 'search_keywords',
        alternatives: [
          {kind: 'provider_ui', text: 'Edit the ad group’s keywords in TikTok Ads Manager.'},
        ] satisfies Alternative[],
        submission: 'not_sent',
      },
    );
  // A keyword TikTok rejected may be left out (S3-2): removing it is TikTok's own remedy for it, and it serves nowhere. Any other keyword that
  // the list leaves out is handed back, since a TikTok that replaces would drop it and one that merges would keep it.
  const lost = left.filter(k => !tiktokSearchKeywordRejected(k));
  if (!lost.length) return;
  // The complete list that keeps what is not rejected: the keywords the ad group has (the rejected ones only if the caller restated them), and the
  // new ones.
  const merged = [
    ...current.filter(k => !tiktokSearchKeywordRejected(k) || sentPairs.has(pairOf(k))).map(pairShown),
    ...sent.filter(k => !held.has(pairOf(k))),
  ];
  if (merged.length > tiktokSearchKeywordLimit)
    invalid(
      'search_keywords',
      'Ad group ' +
        id +
        ' has ' +
        lost.length +
        ' keyword(s) this list leaves out, and with them the list would exceed the 1,000 keywords TikTok allows, so no complete list can be sent.',
    );
  handBack(plan, lost.length, merged, left.length - lost.length);
}
/** Checked against the state read before review and again before execution. */
export function tiktokSmartPlusAdgroupUpdatePrerequisites(
  plan: CompiledRequest,
  values: unknown[],
  reads: CompiledRequest[] = [],
): void {
  if (!tiktokSmartPlusAdgroupUpdateKind(plan)) return;
  const b = plan.body as JsonObject,
    g = targetOf(plan, values),
    id = b.adgroup_id;
  if (!g)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Smart+ ad group ' + id + ' was not returned for the selected advertiser.',
      {adgroup_id: id},
    );
  if (searchEdit(b)) searchPrerequisites(plan, g, values, reads);
  // r25-m4b-smartsettings (E5): the targeting is restated whole, the campaign's rules hold, and an audience the edit adds is an owned one as at the create.
  if (targetingEdit(b)) {
    const at = reads.findIndex(r => r.path === campaignGetPath),
      campaign =
        at < 0
          ? undefined
          : rows([values[at]]).find(
              r => !Object.hasOwn(r, 'adgroup_id') && String(r.campaign_id) === String(g.campaign_id),
            );
    targetingEditPrerequisites(plan, g, campaign, invalid);
    const added = addedAudiences(b, g);
    if (added.length) assertTiktokOwnedAudiences(values, added, invalid, 'Smart+ ad groups');
  }
  // The budget strategy (the page's conditions against the ad group and campaign rows): no direct switch between the two raising strategies, a setting
  // alone only for an ad group on SCALE_BUDGET, and no campaign budget optimization.
  if (strategyEdit(b)) {
    const at = reads.findIndex(r => r.path === campaignGetPath),
      campaign =
        at < 0
          ? undefined
          : rows([values[at]]).find(
              r => !Object.hasOwn(r, 'adgroup_id') && String(r.campaign_id) === String(g.campaign_id),
            ),
      held = (g.budget_auto_adjust_strategy ?? 'UNSET') as string,
      s = b.budget_auto_adjust_strategy as string | undefined,
      raising = ['AUTO_BUDGET_INCREASE', 'SCALE_BUDGET'];
    if (!campaign) throw new MirrorError('STATE_READ_FAILED', 'The campaign of ad group ' + id + ' was not read.');
    if (s !== undefined && raising.includes(s) && raising.includes(held) && s !== held)
      invalid(
        'budget_auto_adjust_strategy',
        'Ad group ' +
          id +
          ' uses ' +
          held +
          ': TikTok does not switch between AUTO_BUDGET_INCREASE and SCALE_BUDGET directly. Set UNSET first, then the other.',
      );
    if (s === undefined && b.scale_budget_setting !== undefined && held !== 'SCALE_BUDGET')
      invalid(
        'scale_budget_setting',
        'Ad group ' +
          id +
          ' does not use SCALE_BUDGET (it uses ' +
          held +
          '), and scale_budget_setting belongs to it: send budget_auto_adjust_strategy SCALE_BUDGET and budget_mode BUDGET_MODE_DAY with it.',
      );
    adgroupSettingsCampaignCheck({budget_auto_adjust_strategy: s}, {}, campaign, invalid);
  }
  // E9: the page's own conditions, judged against the ad group's row where the row says (a row that does not say leaves it to TikTok).
  if (
    b.organic_comment_disabled !== undefined &&
    g.placement_type === 'PLACEMENT_TYPE_NORMAL' &&
    !(Array.isArray(g.placements) && g.placements.includes('PLACEMENT_TIKTOK'))
  )
    invalid(
      'organic_comment_disabled',
      'Ad group ' +
        id +
        ' does not place on TikTok, and organic_comment_disabled is valid with automatic placement or with PLACEMENT_TIKTOK selected.',
    );
  if (
    b.is_hfss !== undefined &&
    (b.targeting_optimization_mode ?? g.targeting_optimization_mode ?? 'AUTOMATIC') !== 'MANUAL'
  )
    invalid(
      'is_hfss',
      'Ad group ' + id + ' does not use MANUAL targeting, and is_hfss is valid with MANUAL targeting only.',
    );
  if (b.value_rule_set_id !== undefined) {
    const at = reads.findIndex(r => r.path === campaignGetPath),
      campaign =
        at < 0
          ? undefined
          : rows([values[at]]).find(
              r => !Object.hasOwn(r, 'adgroup_id') && String(r.campaign_id) === String(g.campaign_id),
            );
    if (!campaign) throw new MirrorError('STATE_READ_FAILED', 'The campaign of ad group ' + id + ' was not read.');
    if (Array.isArray(campaign.special_industries) && campaign.special_industries.length)
      invalid(
        'value_rule_set_id',
        'Ad group ' +
          id +
          ' is in a campaign with special ad categories (' +
          campaign.special_industries.join(', ') +
          '), and TikTok’s value rules are incompatible with them.',
      );
  }
  // r25-tracking-gaps item 4: "roas_bid is valid when deep_bid_type is VO_MIN_ROAS and a rule set is one the advertiser lists.
  if (b.roas_bid !== undefined && g.deep_bid_type !== 'VO_MIN_ROAS')
    invalid(
      'roas_bid',
      'Ad group ' + id + ' does not optimize with deep_bid_type VO_MIN_ROAS, so it has no target ROAS to edit.',
    );
  if (
    b.value_rule_set_id !== undefined &&
    !values.some(
      v =>
        obj(v) &&
        obj(v.data) &&
        Array.isArray(v.data.value_rule_sets) &&
        v.data.value_rule_sets.some((r: JsonObject) => String(r?.value_rule_set_id) === b.value_rule_set_id),
    )
  )
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Value rule set ' + b.value_rule_set_id + ' was not returned for the selected advertiser.',
      {
        value_rule_set_id: b.value_rule_set_id,
      },
    );
  const bid = bidField(b);
  if (bid) {
    if (g.bid_type !== 'BID_TYPE_CUSTOM' || !bids[bid]!.includes(g.optimization_goal))
      invalid(
        bid,
        'Ad group ' +
          id +
          ' has ' +
          (g.bid_type ?? 'no bid type') +
          ' with optimization goal ' +
          (g.optimization_goal ?? 'none') +
          '; ' +
          bid +
          ' applies only to a custom bid with ' +
          bids[bid]!.join(', ') +
          '.',
      );
    if (
      g.budget_mode !== 'BUDGET_MODE_INFINITE' &&
      typeof g.budget === 'number' &&
      g.budget > 0 &&
      (b[bid] as number) >= g.budget
    )
      invalid(bid, bid + ' must be lower than the ad group budget (' + g.budget + ').');
  }
  if (sharedBid(b)) {
    const campaign = campaignOf(values);
    if (
      !campaign ||
      campaign.campaign_id !== String(g.campaign_id) ||
      !(campaign.adgroups as JsonObject[]).some(r => r.adgroup_id === id)
    )
      throw new MirrorError('STATE_READ_FAILED', 'The ad groups of campaign ' + g.campaign_id + ' were not read.');
  }
  // T6 (r25-m4-smartedits): the schedule type is only restated, and the start moves only before the group starts (the module comment).
  // TikTok allows SCHEDULE_START_END only with BUDGET_MODE_TOTAL at the campaign or the ad group ("Update an Upgraded Smart+ Ad Group",
  // read 2026-11-20). AMCP never changes the type, but a START_END group can exist without a total budget (AMCP's own create allowed it
  // before r25-m4-smartweb's rule, and groups made in TikTok's UI can be one), so that precondition does not always hold (S3-3 of the lead's
  // review): the type is restated only when the group's row reads BUDGET_MODE_TOTAL, and otherwise the start alone, which is accepted, is
  // the way. Whether TikTok needs the type sent with a start is UNVERIFIED (live check LV-21).
  if (b.schedule_type !== undefined && b.schedule_type !== g.schedule_type)
    invalid(
      'schedule_type',
      'A schedule type change is not qualified; ad group ' +
        id +
        ' is ' +
        (token(g.schedule_type) ?? 'not scheduled') +
        '.',
    );
  if (b.schedule_type === 'SCHEDULE_START_END' && g.budget_mode !== 'BUDGET_MODE_TOTAL')
    invalid(
      'schedule_type',
      'Ad group ' +
        id +
        ' is SCHEDULE_START_END with ' +
        (token(g.budget_mode) ?? 'no budget mode') +
        '; TikTok allows that schedule type only with BUDGET_MODE_TOTAL, so leave schedule_type out: a new schedule_start_time alone is accepted.',
    );
  if (b.schedule_start_time !== undefined) {
    // A start moves under either schedule type (S3-4): AMCP's own create takes a start for both, so a SCHEDULE_FROM_NOW group can start in
    // the future too. Its end is vacuous: it has none, and an end time is refused for it below.
    if (g.schedule_type !== 'SCHEDULE_START_END' && g.schedule_type !== 'SCHEDULE_FROM_NOW')
      invalid(
        'schedule_start_time',
        'Ad group ' +
          id +
          ' has ' +
          (token(g.schedule_type) ? 'the schedule type ' + token(g.schedule_type) : 'no schedule type') +
          ', and AMCP moves a start only under SCHEDULE_START_END or SCHEDULE_FROM_NOW.',
      );
    // AMCP's own rule, stricter than TikTok's, which puts no condition on when and allows a start up to 12 hours in the past: only an
    // ad group that has not started has its start moved, and only to a time that has not come, before the end in effect.
    const started = typeof g.schedule_start_time === 'string' ? utc(g.schedule_start_time) : Number.NaN,
      now = Date.now();
    if (!Number.isFinite(started))
      invalid(
        'schedule_start_time',
        'Ad group ' + id + ' reads no start time, so AMCP cannot tell that it has not started; its start is not moved.',
      );
    if (started <= now)
      invalid(
        'schedule_start_time',
        'Ad group ' +
          id +
          ' has already started' +
          (stamp(g.schedule_start_time) ? ' (' + stamp(g.schedule_start_time) + ')' : '') +
          '; AMCP moves the start only of an ad group that has not started.',
      );
    if (utc(b.schedule_start_time as string) <= now)
      invalid(
        'schedule_start_time',
        'schedule_start_time must be in the future: AMCP moves a start only to a time that has not come.',
      );
    const ending = g.schedule_type === 'SCHEDULE_START_END' ? (b.schedule_end_time ?? g.schedule_end_time) : undefined;
    if (typeof ending === 'string' && utc(b.schedule_start_time as string) >= utc(ending))
      invalid(
        'schedule_start_time',
        'schedule_start_time must be before the end time in effect' +
          (stamp(ending) ? ' (' + stamp(ending) + ')' : '') +
          '.',
      );
  }
  if (b.schedule_end_time !== undefined) {
    if (g.schedule_type !== 'SCHEDULE_START_END')
      invalid(
        'schedule_end_time',
        'Ad group ' +
          id +
          ' runs continuously (' +
          (token(g.schedule_type) ?? 'no schedule type') +
          '); an end time applies only to SCHEDULE_START_END.',
      );
    const end = utc(b.schedule_end_time as string),
      // The start in effect: the one this edit sets, else the group's own.
      starting = b.schedule_start_time ?? g.schedule_start_time;
    if (end <= Date.now() || (typeof starting === 'string' && end <= utc(starting)))
      invalid(
        'schedule_end_time',
        'schedule_end_time must be in the future and after the start time' +
          (stamp(starting) ? ' (' + stamp(starting) + ')' : '') +
          '.',
      );
  }
}
const keywordsEffect =
  'Changes the keywords this Search ad group can serve on, or its automated keywords, so where it can show. TikTok sends every keyword of the ad group back to review and AMCP does not wait for the review; if TikTok rejects all of them, the campaign does not deliver.';
/** Bid, schedule, dayparting and keyword edits change what the ad group can spend, or where it can serve. */
export const tiktokSmartPlusAdgroupUpdateServing = (plan: CompiledRequest) =>
  tiktokSmartPlusAdgroupUpdateKind(plan) && spending.some(k => (plan.body as JsonObject)[k] !== undefined);
export function tiktokSmartPlusAdgroupUpdateImpact(plan: CompiledRequest, state: unknown[]): JsonObject {
  const b = plan.body as JsonObject,
    g = targetOf(plan, state) ?? {},
    changes: JsonObject = {},
    bid = sharedBid(b);
  for (const k of editable)
    if (b[k] !== undefined && !targetingEditKeys.includes(k)) changes[k] = {before: g[k] ?? null, after: b[k]};
  // The targeting, field by field before and after (r25-m4b-smartsettings, E5): the review is where a widening is seen.
  if (targetingEdit(b)) changes.targeting = targetingEditChanges(b, g);
  // A keyword list is shown as what changes in it, not as two whole lists: what is added, what is left out (only keywords TikTok rejected: an edit
  // hands back a list that leaves out any other, see searchPrerequisites), the keywords TikTok rejected and the counts (R2.5 M4, package
  // r25-m4-search2).
  if (b.search_keywords !== undefined) {
    const current = keywordsOf(g),
      sent = b.search_keywords as JsonObject[],
      held = new Set(current.map(pairOf)),
      sentPairs = new Set(sent.map(pairOf));
    changes.search_keywords = {
      before_count: current.length,
      after_count: sent.length,
      added: sent.filter(k => !held.has(pairOf(k))),
      removed: current.filter(k => !sentPairs.has(pairOf(k))).map(pairShown),
      // The keywords TikTok rejected, by their pairs: the record of a rejection (its reasons) is provider text and stays out of the review.
      rejected: current.filter(tiktokSearchKeywordRejected).map(pairShown),
    };
  }
  const siblings = bid
    ? ((campaignOf(state)?.adgroups as JsonObject[] | undefined) ?? [])
        .filter(r => r.adgroup_id !== b.adgroup_id)
        .map(r => ({adgroup_id: r.adgroup_id, adgroup_name: r.adgroup_name, [bid]: {before: r[bid], after: b[bid]}}))
    : [];
  const serving = spending.some(k => b[k] !== undefined);
  // A keyword edit says all there is to say of itself only when no other spend key is given: a bid, the schedule's type or start or end, or dayparting.
  // The keys are the `spending` list's own, so an edit that joins it later (smartedits' schedule at the merge, T6) is never left unsaid (M4a, join 9 (a)).
  const keywordsOnly = searchEdit(b) && !spending.some(k => !searchKeys.includes(k) && b[k] !== undefined);
  // A targeting edit with no other spending key (no bid, schedule, dayparting, budget or keywords) changes whom the group reaches, not when or at what price it spends.
  const targetingOnly = targetingEdit(b) && !spending.some(k => !targetingEditKeys.includes(k) && b[k] !== undefined);
  return {
    provider: 'tiktok',
    scope: 'smart_plus_adgroup_edits',
    may_affect_serving: serving && g.operation_status === 'ENABLE',
    effect: serving
      ? bid === 'roas_bid'
        ? 'Changes the target ROAS of this ad group' +
          (siblings.length
            ? '; TikTok updates the bid of the ' +
              siblings.length +
              ' other ad group(s) in the campaign to the new value.'
            : '.')
        : bid && siblings.length
          ? 'Changes the bid of this ad group and, as TikTok documents, of ' +
            siblings.length +
            ' other ad group(s) in the campaign.' +
            (searchEdit(b) ? ' ' + keywordsEffect : '')
          : keywordsOnly
            ? keywordsEffect
            : targetingOnly
              ? 'Changes whom the ad group reaches; each targeting setting is listed before and after.'
              : 'Changes when or at what price the ad group can spend.' + (searchEdit(b) ? ' ' + keywordsEffect : '')
      : 'Changes the name or the comment, share and compliance settings; delivery is unchanged.',
    ...(targetingEdit(b)
      ? {
          targeting_effect:
            'Restates the whole targeting of this ad group (TikTok does not say whether a partial targeting_spec replaces or merges), so who it reaches can widen or narrow: each field is listed with its value before and after. Widening needs spend_change_confirmed.',
        }
      : {}),
    ...tiktokSettingsAllowlistNotice({...b, ...(obj(b.targeting_spec) ? {targeting_spec: b.targeting_spec} : {})}),
    ...(strategyEdit(b)
      ? {
          strategy_effect:
            'Changes the ad group’s budget strategy: a day can spend up to ' +
            String(
              budgetCeiling(
                b.budget_auto_adjust_strategy ?? g.budget_auto_adjust_strategy,
                g.budget,
                b.scale_budget_setting ?? g.scale_budget_setting,
              ) ?? 'an amount AMCP cannot compute',
            ) +
            ' (the budget plus the safe increase, or for the goal-based increase 3 times the budget: 10 steps of 20% of the original budget per TikTok’s help page), against ' +
            String(budgetCeiling(g.budget_auto_adjust_strategy, g.budget, g.scale_budget_setting) ?? 'unknown') +
            ' now. The owner’s caps judge that amount.',
        }
      : {}),
    ...(b.automated_keywords_enabled === true
      ? {
          // S4-1: the manual Search page lists an allowlist for automated keywords; the Smart+ pages say none, so TikTok's answer decides.
          automated_keywords:
            'TikTok’s manual Search pages list automated keywords as allowlisted and its Smart+ pages do not say so (the option is off by default and recommended): TikTok’s answer decides, and an advertiser it refuses gets code 40118 with nothing changed.',
        }
      : {}),
    adgroup: {
      adgroup_id: b.adgroup_id,
      campaign_id: g.campaign_id ?? null,
      operation_status: g.operation_status ?? null,
      bid_type: g.bid_type ?? null,
      optimization_goal: g.optimization_goal ?? null,
    },
    changes,
    ...(bid ? {campaign_bid_changes: siblings} : {}),
    source: 'https://business-api.tiktok.com/portal/docs/update-an-upgraded-smart-ad-group/v1.3',
  };
}
export function tiktokSmartPlusAdgroupUpdateVerification(plan: CompiledRequest) {
  const b = plan.body as JsonObject,
    expected: JsonObject = {adgroup_id: b.adgroup_id};
  for (const k of editable) if (b[k] !== undefined && k !== 'targeting_spec') expected[k] = b[k];
  // The targeting is compared as at create: lists as sets, price ranges as bounds (src/tiktok-targeting.ts); only the keys the edit sent are asked of the read.
  if (obj(b.targeting_spec))
    expected.targeting_spec = tiktokTargetingProjection(b.targeting_spec, Object.keys(b.targeting_spec));
  // The keywords are a set, read back as one without TikTok's review status of each (src/tiktok-search-keywords.ts).
  if (b.search_keywords !== undefined)
    expected.search_keywords = tiktokSearchKeywordSet(b.search_keywords as unknown[]);
  return [
    {
      path: getPath,
      query: {advertiser_id: plan.accountId, filtering: {adgroup_ids: [b.adgroup_id]}, page_size: 100},
      expected,
      id: b.adgroup_id as string,
    },
  ];
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const tiktokSmartPlusAdgroupUpdateFamily: ReviewedFamily = defineFamily({
  name: 'tiktok_smart_plus_adgroup_edits',
  files: [
    'src/tiktok-smart-plus-adgroup-updates.ts',
    [
      'tests/tiktok-smart-plus-adgroup-updates.test.mjs',
      'tests/tiktok-smart-plus-schedule-edits.test.mjs',
      'tests/tiktok-smart-plus-search.test.mjs',
      'tests/tiktok-smart-plus-targeting-edits.test.mjs',
      'tests/tiktok-smart-plus-value.test.mjs',
    ],
  ],
  kind: tiktokSmartPlusAdgroupUpdateKind,
  assert: (plan, gateway) => {
    assertNoMethodOverride(plan);
    gateway();
    assertTiktokSmartPlusAdgroupUpdate(plan, object(plan.body));
  },
  snapshots: (plan, stateRead) => {
    const r = tiktokSmartPlusAdgroupUpdateRead(plan),
      read = stateRead(r.path, r.query);
    read.action = r.action;
    const b = plan.body as JsonObject,
      set =
        b.value_rule_set_id === undefined
          ? undefined
          : stateRead('/v1.3/smart_plus/value_rule_set/get/', {
              advertiser_id: plan.accountId,
              value_rule_set_ids: [b.value_rule_set_id],
            });
    if (set) set.action = 'tiktok_smart_plus_value_rule_set_get';
    // The audiences of a restated targeting are read as the create reads them (the owner check is on the ones the edit adds).
    const spec = obj(b.targeting_spec) ? b.targeting_spec : {},
      audiences = [...new Set<string>([...(spec.audience_ids ?? []), ...(spec.excluded_audience_ids ?? [])])].sort(),
      owned = audiences.length
        ? stateRead(tiktokAudienceGetPath, {advertiser_id: plan.accountId, custom_audience_ids: audiences})
        : undefined;
    if (owned) owned.action = 'tiktok_dmp_custom_audience_get';
    return [read, ...(set ? [set] : []), ...(owned ? [owned] : [])];
  },
  followUps: (plan, read, data) => {
    const sibling = tiktokSmartPlusAdgroupUpdateSiblingRead(plan, read, data),
      campaign = tiktokSmartPlusAdgroupUpdateCampaignRead(plan, read, data);
    return [sibling, campaign].filter((r): r is CompiledRequest => !!r);
  },
  prerequisites: (plan, state, reads) => tiktokSmartPlusAdgroupUpdatePrerequisites(plan, state, reads),
  impact: tiktokSmartPlusAdgroupUpdateImpact,
  verification: (plan, result, before, verificationRead) =>
    tiktokSmartPlusAdgroupUpdateVerification(plan).map(v => ({
      ...v,
      read: {...verificationRead(v.path, v.query), action: 'tiktok_smart_plus_adgroup_get'},
      // The settings TikTok keeps itself are read back against what the review read: evidence in the check, never a failure of the write.
      ...(targetingEdit(plan.body as JsonObject)
        ? {
            observe: (actual: unknown) => {
              const kept = readOnlyObserved(targetOf(plan, Array.isArray(before) ? before : []), actual),
                cleared = clearObserved(plan.body as JsonObject, actual);
              return kept || cleared ? {...kept, ...cleared} : undefined;
            },
          }
        : {}),
    })),
  safeError: withSettingsAllowlistHint,
  // A targeting restatement can widen delivery, so an owner policy with allow_activation=false sees it (fail closed: any restatement can widen).
  activates: plan => targetingEdit(plan.body as JsonObject),
  requiresSpendPolicy: plan => raisingStrategy(plan.body as JsonObject),
  policyAmounts: (plan, before) => {
    const b = plan.body as JsonObject;
    return strategyEdit(b)
      ? ceilingPolicyAmounts('adgroup', b.adgroup_id, b, targetOf(plan, Array.isArray(before) ? before : []), false)
      : undefined;
  },
  spendConfirmation: {
    needed: plan => !!tiktokSmartPlusAdgroupUpdateServing(plan),
    message:
      'Bid, schedule (type, start and end time), dayparting, keyword, targeting and budget strategy edits change when, at what price and where the ad group spends or whom it reaches, and a bid edit also changes the other ad groups of the campaign. Review them, then provide spend_change_confirmed=true.',
  },
});
