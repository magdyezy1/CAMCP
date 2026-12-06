import {assertNoMethodOverride, object} from './write-common.js';
import {MirrorError} from './errors.js';
import {redact} from './security.js';
import type {ReviewedFamily, Verification, Verified} from './reviewed-family.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {createsOnPostAs, defineFamily, fail, readOf} from './family-kit.js';
import {normalizeAccount} from './account-id.js';
import {tiktokAdvertiserRead} from './tiktok-advertiser-state.js';
import {violationSet} from './violation-set.js';
import {tiktokManualCutoffCopy} from './tiktok-manual-cutoff.js';
import {tiktokAllowlistOnlyRefusal, tiktokRejectionIsNonApplied} from './tiktok-write-rejection.js';
import {tiktokAudienceGetPath} from './tiktok-paths.js';
import type {TransportResult} from './transport.js';

/**
 * TikTok's asynchronous campaign copy tasks, manual and Upgraded Smart+ (R2.5 M4b, package r25-m4b-smartcopy; matrix R9 and L1-12).
 *
 * Pages (API for Business v1.3, read through the documentation gateway, content_slug as listed, on 2026-12-05):
 *   - create-an-asynchronous-campaign-copy-task          POST /campaign/copy/task/create/
 *   - create-an-asynchronous-copy-task-for-an-upgraded-smart-campaign   POST /smart_plus/campaign/copy/task/create/
 *   - get-the-results-of-an-asynchronous-campaign-copy-task              GET /campaign/copy/task/check/
 *   - get-the-results-of-an-asynchronous-copy-task-for-an-upgraded-smart-campaign   GET /smart_plus/campaign/copy/task/check/
 *
 * What they say: one campaign is copied per task, inside the one advertiser (there is no target advertiser field), asynchronously. Both
 * creates require `request_id` ("a string representation of a 64-bit integer": TikTok's idempotency key, effective within 10 seconds), take
 * `operation_status` (default DISABLE, for the new campaign; an ad group or ad default is ENABLE, under that campaign), an optional name
 * (default COPIED_{source name}), budget and one shared schedule, and `deep_copy_mode` DEFAULT (every undeleted ad group and ad, `adgroup_list`
 * ignored) or CUSTOM (only `adgroup_list`, with per-ad-group and per-ad overrides). The answer is `data.task_id` (empty, and nothing created,
 * when `adgroup_error_list` is not empty). The check read answers `task_status` RUNNING, SUCCESS or FAILURE, and on SUCCESS a `task_result`
 * with the new `campaign_id`, one entry per new ad group and per ad, each with its error list ("check task_result to confirm whether the copy
 * actually succeeded"). Both creates are allowlist-only: an advertiser that is not on the list gets TikTok's 40118, or 40002 "<Feature> is an allowlist-only feature" (definitive
 * codes: recorded rejected, nothing created). AMCP never refuses on the allowlist; the review says it and the refusal's remedy names it.
 * Rate limits: 1 QPS and 30 QPM per app (create). The manual page's own banner puts it under the 2027-01-01 cut-off for non-Search Sales, App
 * Promotion and Lead Generation sources (src/tiktok-manual-cutoff.ts: tiktokManualCutoffCopy).
 *
 * Safety. A copy builds a whole campaign tree in one call. It is a reviewed write like any create (prepare, then execute within the review
 * window): operation_status is always named (DISABLE, or ENABLE for a copy that serves), and only a campaign ENABLE asks for
 * spend_change_confirmed (an ad group or ad under a DISABLE campaign serves nothing: Q14, owner 2026-11-15), while the owner's activation
 * switch holds for every ENABLE in the body, children included. The review reads the source's ad groups and ads with its own reader, and the
 * owner's caps see the campaign budget, each copied ad group's budget (the override or the source's) and each copied bid. The task is read
 * back, never sent twice: verification reads the check read once per call (pending while RUNNING) and, on SUCCESS, the new campaign.
 *
 * Not done here: a plan step's `$ref` to the new campaign ID (the ID exists only after the task completes; the verification check names it).
 */
const gateway = 'tiktok_native_action',
  code = 'INVALID_TIKTOK_CAMPAIGN_COPY';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const body = (p: CompiledRequest): JsonObject => (obj(p.body) ? p.body : {});

export interface CopyRoute {
  family: string;
  smart: boolean;
  create: string;
  check: string;
  checkAction: string;
  get: string;
  getAction: string;
  /** The lists that read the source's ad groups and ads (the review's tree). */
  adgroupGet: string;
  adgroupAction: string;
  adGet: string;
  adAction: string;
  /** The create route whose reconciliation lookup this copy shares (the new campaign is found on the campaign list by name). */
  createdAs: string;
  /** The route that copies the other kind of campaign. */
  other: string;
  top: Spec;
  adgroup: Spec;
  ad: Spec;
  adId: string;
  maxGroups: number;
  maxAds: number;
  retryReadAfterMs: number;
  source: string;
}
type Spec = Record<string, [(v: unknown) => boolean, string]>;

const str = (v: unknown): v is string => typeof v === 'string';
const numId = (v: unknown) => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const width = (s: string) => [...s].reduce((n, c) => n + (/[぀-ヿ㐀-鿿豈-﫿가-힯]/.test(c) ? 2 : 1), 0);
const name = (v: unknown) =>
  typeof v === 'string' && !!v.trim() && width(v) <= 512 && !/\p{Extended_Pictographic}/u.test(v);
const money = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && Math.abs(v * 100 - Math.round(v * 100)) <= 1e-9;
const when = (v: unknown) =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v.replace(' ', 'T') + 'Z'));
const idList = (v: unknown) => Array.isArray(v) && v.every(numId);
const list = (max: number) => (v: unknown) => Array.isArray(v) && v.length <= max && v.every(obj);
const T = {
  id: [numId, 'a numeric TikTok ID'],
  status: [(v: unknown) => v === 'ENABLE' || v === 'DISABLE', 'ENABLE or DISABLE'],
  name: [name, 'nonempty text of at most 512 characters (Chinese and Japanese count twice) without emoji'],
  money: [money, 'a positive number with at most two decimals'],
  text: [str, 'text'],
  bool: [(v: unknown) => typeof v === 'boolean', 'true or false'],
  ids: [idList, 'a list of numeric IDs'],
  strings: [(v: unknown) => Array.isArray(v) && v.every(str), 'a list of text values'],
  obj: [obj, 'an object'],
  sched: [
    (v: unknown) => v === 'SCHEDULE_START_END' || v === 'SCHEDULE_FROM_NOW',
    'SCHEDULE_START_END or SCHEDULE_FROM_NOW',
  ],
  time: [when, 'a UTC time as YYYY-MM-DD HH:MM:SS'],
  mode: [(v: unknown) => v === 'DEFAULT' || v === 'CUSTOM', 'DEFAULT or CUSTOM'],
  request: [
    (v: unknown) => typeof v === 'string' && /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n,
    'a string holding a positive 64-bit integer',
  ],
  dayparting: [
    (v: unknown) => typeof v === 'string' && /^[01]{336}$/.test(v),
    '336 characters of 0 and 1 (48 slots a day, Monday to Sunday)',
  ],
} satisfies Spec;
const shared: Spec = {
  advertiser_id: T.text,
  campaign_id: T.id,
  request_id: T.request,
  operation_status: T.status,
  campaign_name: T.name,
  budget: T.money,
  schedule_type: T.sched,
  schedule_start_time: T.time,
  schedule_end_time: T.time,
  deep_copy_mode: T.mode,
  adgroup_list: [Array.isArray, 'a list'],
};
const groupShared: Spec = {
  adgroup_id: T.id,
  operation_status: T.status,
  adgroup_name: T.name,
  budget: T.money,
  ad_list: [Array.isArray, 'a list'],
};

const routes: Record<'manual' | 'smart', CopyRoute> = {
  manual: {
    family: 'tiktok_campaign_copy_tasks',
    smart: false,
    create: '/v1.3/campaign/copy/task/create/',
    check: '/v1.3/campaign/copy/task/check/',
    checkAction: 'tiktok_campaign_copy_task_check',
    get: '/v1.3/campaign/get/',
    getAction: 'tiktok_campaign_get',
    adgroupGet: '/v1.3/adgroup/get/',
    adgroupAction: 'tiktok_adgroup_get',
    adGet: '/v1.3/ad/get/',
    adAction: 'tiktok_ad_get',
    createdAs: '/v1.3/campaign/create/',
    other: 'tiktok_smart_plus_campaign_copy_task_create',
    top: {
      ...shared,
      virtual_objective_type: [(v: unknown) => v === 'SALES', 'SALES'],
      sales_destination: [
        (v: unknown) => ['TIKTOK_SHOP', 'WEBSITE', 'APP'].includes(v as string),
        'TIKTOK_SHOP, WEBSITE or APP',
      ],
      is_advanced_dedicated_campaign: T.bool,
      rta_id: T.text, // the page types it as a string (last look, S3-8)
      po_number: T.text,
    },
    adgroup: {
      ...groupShared,
      automated_keywords_enabled: T.bool,
      location_ids: T.strings,
      zipcode_ids: T.strings,
      audience_ids: T.strings,
      excluded_audience_ids: T.strings,
      age_groups: T.strings,
      schedule_type: T.sched,
      schedule_start_time: T.time,
      schedule_end_time: T.time,
      smart_creative_info: T.obj,
    },
    ad: {
      ad_id: T.id,
      operation_status: T.status,
      ad_name: T.name,
      identity_type: T.text,
      identity_id: T.text,
      identity_authorized_bc_id: T.text,
      ad_format: T.text,
      video_id: T.text,
      image_ids: T.strings,
      music_id: T.text,
      tiktok_item_id: T.text,
      ad_text: [(v: unknown) => typeof v === 'string' && [...v].length <= 100, 'text of at most 100 characters'],
      aigc_disclosure_type: T.text,
      creative_auto_enhancement_strategy_list: T.strings,
      tracking_pixel_id: T.text,
      tracking_app_id: T.text,
    },
    adId: 'ad_id',
    maxGroups: 20,
    maxAds: 50,
    retryReadAfterMs: 60000,
    source: 'https://business-api.tiktok.com/portal/docs/create-an-asynchronous-campaign-copy-task/v1.3',
  },
  smart: {
    family: 'tiktok_smart_plus_campaign_copy_tasks',
    smart: true,
    create: '/v1.3/smart_plus/campaign/copy/task/create/',
    check: '/v1.3/smart_plus/campaign/copy/task/check/',
    checkAction: 'tiktok_smart_plus_campaign_copy_task_check',
    get: '/v1.3/smart_plus/campaign/get/',
    getAction: 'tiktok_smart_plus_campaign_get',
    adgroupGet: '/v1.3/smart_plus/adgroup/get/',
    adgroupAction: 'tiktok_smart_plus_adgroup_get',
    adGet: '/v1.3/smart_plus/ad/get/',
    adAction: 'tiktok_smart_plus_ad_get',
    createdAs: '/v1.3/smart_plus/campaign/create/',
    other: 'tiktok_campaign_copy_task_create',
    top: {...shared, dayparting: T.dayparting},
    adgroup: {
      ...groupShared,
      min_budget: T.money,
      targeting_spec: T.obj,
    },
    ad: {
      smart_plus_ad_id: T.id,
      operation_status: T.status,
      ad_name: T.name,
      creative_list: [list(50), 'a list of 1 to 50 objects'],
      ad_text_list: [list(5), 'a list of at most 5 objects'],
      call_to_action_list: [list(3), 'a list of at most 3 objects'],
      landing_page_url_list: [list(1), 'a list of at most 1 object'],
      ad_configuration: T.obj,
    },
    adId: 'smart_plus_ad_id',
    // The page lists 10 ad groups and 30 ads in the field tables and 30 and 20 in the CUSTOM text; the larger is used, TikTok decides.
    maxGroups: 30,
    maxAds: 30,
    retryReadAfterMs: 300000,
    source:
      'https://business-api.tiktok.com/portal/docs/create-an-asynchronous-copy-task-for-an-upgraded-smart-campaign/v1.3',
  },
};
export const tiktokCopyRoutes = [routes.manual, routes.smart];
/** Both creates require request_id (the pages): the paths src/tiktok-attached.ts fills a missing one for (r25-request-id-fill's mechanism). */
export const tiktokCopyRequestIdRoutes: readonly string[] = tiktokCopyRoutes.map(r => r.create);
export const tiktokCopyAllowlistNotice =
  'TikTok’s asynchronous campaign copy is allowlist-only: an advertiser not on its allowlist is refused with code 40118 or 40002; nothing is created.';
export const tiktokCopyAllowlistRefusal =
  'TikTok refused this copy with code 40118 or 40002: the advertiser is not on its allowlist for the asynchronous campaign copy, and nothing was created. Ask TikTok to allowlist this advertiser for the asynchronous campaign copy.';

export const tiktokCopyRoute = (p: CompiledRequest): CopyRoute | undefined =>
  p.gateway === gateway && p.method === 'POST' ? tiktokCopyRoutes.find(r => r.create === p.path) : undefined;

function invalid(field: string, message: string): never {
  throw new MirrorError(code, message, {field});
}
type Rules = ReturnType<typeof violationSet>;
/** Judges each field's type; returns the keys whose type held, so a rule that reads one is judged only after its input passed. */
function typed(set: Rules, at: string, o: JsonObject, spec: Spec): Set<string> {
  const held = new Set<string>();
  set.rule(at + 'fields', () => {
    const extra = Object.keys(o).find(k => !Object.hasOwn(spec, k));
    if (extra) invalid(at + extra, '"' + extra + '" is outside the documented copy task contract.');
  });
  for (const [key, [ok, what]] of Object.entries(spec))
    if (o[key] !== undefined) {
      if (
        set.rule(at + key, () => {
          if (!ok(o[key])) invalid(at + key, key + ' must be ' + what + '.');
        })
      )
        held.add(key);
    }
  return held;
}
function schedule(set: Rules, at: string, o: JsonObject) {
  set.rule(at + 'schedule_start_time', () => {
    if (o.schedule_type !== undefined && o.schedule_start_time === undefined)
      invalid(at + 'schedule_start_time', 'schedule_start_time is required with schedule_type.');
    if (o.schedule_type === undefined && o.schedule_start_time !== undefined)
      invalid(at + 'schedule_start_time', 'schedule_start_time goes with schedule_type.');
    if (when(o.schedule_start_time) && (o.schedule_start_time as string) > '2028-01-01 00:00:00')
      invalid(at + 'schedule_start_time', 'schedule_start_time cannot be later than 2028-01-01 00:00:00 (UTC).');
  });
  set.rule(at + 'schedule_end_time', () => {
    if (o.schedule_type === 'SCHEDULE_START_END' && o.schedule_end_time === undefined)
      invalid(at + 'schedule_end_time', 'schedule_end_time is required for SCHEDULE_START_END.');
    if (o.schedule_type === 'SCHEDULE_FROM_NOW' && o.schedule_end_time !== undefined)
      invalid(at + 'schedule_end_time', 'schedule_end_time is not allowed for SCHEDULE_FROM_NOW.');
    if (o.schedule_type === undefined && o.schedule_end_time !== undefined)
      invalid(at + 'schedule_end_time', 'schedule_end_time goes with schedule_type.');
    if (when(o.schedule_end_time) && (o.schedule_end_time as string) > '2038-01-01 00:00:00')
      invalid(at + 'schedule_end_time', 'schedule_end_time cannot be later than 2038-01-01 00:00:00 (UTC).');
  });
}

/** Validates the request before review; nothing here reads or contacts TikTok. */
export function assertTiktokCopyTask(plan: CompiledRequest, b: JsonObject, route: CopyRoute): void {
  // Every independent rule is judged and the copy is refused once with all that are broken (r25-violations-waves).
  // The account scope is the access boundary: it is judged first, stands alone and is never collected (r25-violations-waves, loneAsOld).
  if (b.advertiser_id !== undefined && String(b.advertiser_id) !== plan.accountId)
    fail('ACCOUNT_SCOPE_MISMATCH', 'advertiser_id must be the selected advertiser.', {}, 403);
  const set = violationSet(code, [], true),
    topHeld = typed(set, '', b, route.top);
  set.rule('campaign_id', () => {
    if (b.campaign_id === undefined) invalid('campaign_id', 'campaign_id, the campaign to copy, is required.');
  });
  // Both pages require the key ("Idempotency key", a string of a 64-bit integer): a prepare fills one when the caller names none
  // (r25-request-id-fill, tiktokCopyRequestIdRoutes), and a caller's own is checked by its type above.
  // The body always carries the status that was reviewed (the lead's review S2-3): TikTok's DISABLE default is not relied on.
  set.rule('operation_status', () => {
    if (b.operation_status === undefined)
      invalid(
        'operation_status',
        'Name operation_status: DISABLE for a paused copy, or ENABLE to start serving with spend_change_confirmed.',
      );
  });
  set.rule('virtual_objective_type', () => {
    if (!route.smart && (b.virtual_objective_type === undefined) !== (b.sales_destination === undefined))
      invalid(
        'sales_destination',
        'virtual_objective_type and sales_destination are sent together (the page requires the destination with the virtual type).',
      );
  });
  schedule(set, '', b);
  const custom = b.deep_copy_mode === 'CUSTOM',
    groups = b.adgroup_list;
  // Reads deep_copy_mode and the list's own type: judged only when both held (a bad mode is already named, and is not "not CUSTOM").
  const listInputs =
    (b.deep_copy_mode === undefined || topHeld.has('deep_copy_mode')) &&
    (groups === undefined || topHeld.has('adgroup_list'));
  if (listInputs)
    set.rule('adgroup_list', () => {
      if (custom && (!Array.isArray(groups) || !groups.length || groups.length > route.maxGroups))
        invalid(
          'adgroup_list',
          'deep_copy_mode CUSTOM needs adgroup_list with 1 to ' + route.maxGroups + ' ad groups.',
        );
      if (!custom && groups !== undefined)
        invalid(
          'adgroup_list',
          'TikTok ignores adgroup_list unless deep_copy_mode is CUSTOM: send CUSTOM, or leave the list out.',
        );
    });
  if (custom && Array.isArray(groups)) {
    const seen = new Set<string>();
    groups.slice(0, route.maxGroups).forEach((g: unknown, i: number) => {
      const at = 'adgroup_list/' + i + '/';
      if (!set.rule(at + 'group', () => !obj(g) && invalid('adgroup_list/' + i, 'Each ad group must be an object.')))
        return;
      const o = g as JsonObject;
      typed(set, at, o, route.adgroup);
      set.rule(at + 'adgroup_id', () => {
        if (o.adgroup_id === undefined) invalid(at + 'adgroup_id', 'adgroup_id, the source ad group, is required.');
        if (numId(o.adgroup_id)) {
          if (seen.has(o.adgroup_id as string)) invalid(at + 'adgroup_id', 'Each ad group may appear once.');
          seen.add(o.adgroup_id as string);
        }
      });
      if (!route.smart) schedule(set, at, o);
      set.rule(at + 'ad_list', () => {
        if (route.smart && o.ad_list === undefined)
          invalid(at + 'ad_list', 'Under deep_copy_mode CUSTOM each ad group needs ad_list (the page requires it).');
        if (Array.isArray(o.ad_list) && o.ad_list.length > route.maxAds)
          invalid(at + 'ad_list', 'ad_list takes at most ' + route.maxAds + ' ads.');
      });
      if (Array.isArray(o.ad_list)) {
        const ads = new Set<string>();
        o.ad_list.slice(0, route.maxAds).forEach((a: unknown, j: number) => {
          const aat = at + 'ad_list/' + j + '/';
          if (!set.rule(aat + 'ad', () => !obj(a) && invalid(at + 'ad_list/' + j, 'Each ad must be an object.')))
            return;
          const ad = a as JsonObject;
          typed(set, aat, ad, route.ad);
          set.rule(aat + route.adId, () => {
            if (ad[route.adId] === undefined) invalid(aat + route.adId, route.adId + ', the source ad, is required.');
            if (numId(ad[route.adId])) {
              if (ads.has(ad[route.adId] as string))
                invalid(aat + route.adId, 'Each ad may appear once in an ad group.');
              ads.add(ad[route.adId] as string);
            }
          });
          if (route.smart)
            set.rule(aat + 'creative_list', () => {
              if (Array.isArray(ad.creative_list) && !ad.creative_list.length)
                invalid(aat + 'creative_list', 'creative_list takes 1 to 50 creatives.');
            });
        });
      }
    });
  }
  set.done();
}

const rowsOf = (state: unknown[]): JsonObject[] =>
  state.flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.list) ? s.data.list : [])).filter(obj);
const sourceRow = (plan: CompiledRequest, state: unknown[]) =>
  rowsOf(state).find(r => String(r.campaign_id) === String(body(plan).campaign_id));
/** The copy's name: the caller's, or TikTok's default COPIED_{source name} (both pages). */
export function tiktokCopyName(b: JsonObject, source: JsonObject | undefined): string | undefined {
  return typeof b.campaign_name === 'string'
    ? b.campaign_name.trim()
    : typeof source?.campaign_name === 'string'
      ? 'COPIED_' + source.campaign_name
      : undefined;
}
/**
 * What the reconciliation of a lost copy looks for: the new campaign, on the campaign list of its kind, by its name (the lookup of a
 * campaign create of the same route: src/tiktok-write-reconciliation.ts).
 */
export function tiktokCopyCreatedAs(
  plan: CompiledRequest,
  state: unknown[],
): {path: string; body: JsonObject} | undefined {
  const route = tiktokCopyRoute(plan),
    copyName = route && tiktokCopyName(body(plan), sourceRow(plan, state));
  return route && copyName ? {path: route.createdAs, body: {campaign_name: copyName}} : undefined;
}

// Named apart from any word a lifecycle module uses: tests/reviewed-families.test.mjs forbids a hook's function name there.
const copyStartsServing = (plan: CompiledRequest) => body(plan).operation_status === 'ENABLE';

/** The source campaign: read, of the route's kind, and for a manual copy under the cut-off (src/tiktok-manual-cutoff.ts). */
export function tiktokCopyPrerequisites(plan: CompiledRequest, state: unknown[], route: CopyRoute): void {
  const b = body(plan),
    row = sourceRow(plan, state);
  if (!row)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Campaign ' +
        b.campaign_id +
        ' was not returned for the selected advertiser as ' +
        (route.smart ? 'an Upgraded Smart+ campaign' : 'a manual campaign') +
        ' (a deleted campaign cannot be copied)' +
        (route.smart ? '; a manual campaign is copied with ' + route.other + '.' : '.'),
      {campaign_id: b.campaign_id, field: 'campaign_id', ...(route.smart ? {use_action: route.other} : {})},
    );
  const type = row.campaign_automation_type,
    none = type === undefined || type === null || type === '';
  if (route.smart ? !none && type !== 'UPGRADED_SMART_PLUS' : !none && type !== 'MANUAL')
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Campaign ' +
        b.campaign_id +
        ' is ' +
        type +
        ', which this copy route does not copy' +
        (type === 'UPGRADED_SMART_PLUS' || type === 'MANUAL' ? '; use ' + route.other + '.' : '.'),
      {
        campaign_id: b.campaign_id,
        campaign_automation_type: type,
        field: 'campaign_id',
        ...(type === 'UPGRADED_SMART_PLUS' || type === 'MANUAL' ? {use_action: route.other} : {}),
      },
    );
  // From 2027-01-01 TikTok stops copying a manual non-Search Sales, App Promotion or Lead Generation campaign (the banner of the manual page).
  if (!route.smart)
    tiktokManualCutoffCopy({
      ...row,
      ...(typeof b.virtual_objective_type === 'string' ? {virtual_objective_type: b.virtual_objective_type} : {}),
    });
  // The ad groups and ads a CUSTOM copy names must be the source campaign's own (the lead's review S2-2), at prepare and again at execute.
  const tree = treeOf(state);
  if (!tree) throw new MirrorError('INCOMPLETE_STATE', 'The source campaign’s ad groups were not read.', {}, 502);
  if (!tree.adgroups.length)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Campaign ' + b.campaign_id + ' has no undeleted ad group to copy.',
      {
        campaign_id: b.campaign_id,
        field: 'campaign_id',
      },
    );
  if (b.deep_copy_mode !== 'CUSTOM' || !Array.isArray(b.adgroup_list)) return;
  b.adgroup_list.filter(obj).forEach((g, i) => {
    if (!tree.adgroups.some(r => String(r.adgroup_id) === String(g.adgroup_id)))
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'Ad group ' + g.adgroup_id + ' is not an undeleted ad group of campaign ' + b.campaign_id + '.',
        {adgroup_id: g.adgroup_id, campaign_id: b.campaign_id, field: 'adgroup_list/' + i + '/adgroup_id'},
      );
    (Array.isArray(g.ad_list) ? g.ad_list.filter(obj) : []).forEach((a, j) => {
      if (
        !tree.ads.some(r => String(r.ad_id) === String(a[route.adId]) && String(r.adgroup_id) === String(g.adgroup_id))
      )
        throw new MirrorError(
          'STATE_TARGET_MISMATCH',
          'Ad ' + a[route.adId] + ' is not an undeleted ad of ad group ' + g.adgroup_id + '.',
          {
            ad_id: a[route.adId],
            adgroup_id: g.adgroup_id,
            field: 'adgroup_list/' + i + '/ad_list/' + j + '/' + route.adId,
          },
        );
    });
  });
}

/**
 * What the copy's ad groups and ads will be set to: the ones the request names ENABLE (they serve once the copy is turned on, and under
 * the owner's activation switch), and the rest, which take the source's status (TikTok's default for a child is ENABLE).
 */
export function tiktokCopyChildren(b: JsonObject): JsonObject {
  const groups = b.deep_copy_mode === 'CUSTOM' && Array.isArray(b.adgroup_list) ? b.adgroup_list.filter(obj) : [];
  const ads = groups.flatMap(g => (Array.isArray(g.ad_list) ? g.ad_list.filter(obj) : []));
  const count = (list: JsonObject[], status: string) => list.filter(c => c.operation_status === status).length;
  return {
    named_enable: {ad_groups: count(groups, 'ENABLE'), ads: count(ads, 'ENABLE')},
    named_disable: {ad_groups: count(groups, 'DISABLE'), ads: count(ads, 'DISABLE')},
    status_of_the_rest:
      b.deep_copy_mode === 'CUSTOM'
        ? 'Ad groups and ads that name no operation_status take the source’s status (TikTok’s default for a child is ENABLE).'
        : 'Every ad group and ad takes the source’s status (TikTok’s default for a child is ENABLE).',
    meaning:
      'Children set or defaulting to ENABLE serve once the copied campaign is turned on; the owner’s activation switch applies to every child named ENABLE.',
  };
}

export function tiktokCopyImpact(plan: CompiledRequest, state: unknown[], route: CopyRoute): JsonObject {
  const b = body(plan),
    row = sourceRow(plan, state),
    advertiser = rowsOf(state).find(r => r.advertiser_id !== undefined && r.campaign_id === undefined),
    tree = treeOf(state),
    custom = b.deep_copy_mode === 'CUSTOM',
    on = copyStartsServing(plan);
  return {
    provider: 'tiktok',
    scope: route.smart ? 'smart_plus_campaign_copy_tasks' : 'campaign_copy_tasks',
    may_affect_serving: on,
    effect:
      'Starts an asynchronous TikTok task that copies campaign ' +
      b.campaign_id +
      ' (' +
      (row?.campaign_name ?? 'unnamed') +
      ') ' +
      (custom ? 'with the ad groups and ads listed' : 'with all its ad groups and ads') +
      ' into a new ' +
      (on ? 'enabled' : 'paused') +
      ' campaign in the same advertiser. ' +
      (on
        ? 'The copy starts serving as soon as TikTok has built it, so execute needs spend_change_confirmed.'
        : 'Nothing delivers until a reviewed status change turns the copy on.') +
      ' The copy is built after this call returns: verify reads the task until it finishes.',
    source: {
      campaign_id: b.campaign_id,
      name: row?.campaign_name ?? null,
      objective_type: row?.objective_type ?? null,
      campaign_automation_type: row?.campaign_automation_type ?? null,
      budget: row?.budget ?? null,
      currency: advertiser?.currency ?? null,
    },
    copy: {
      name: tiktokCopyName(b, row) ?? null,
      operation_status: b.operation_status ?? 'DISABLE',
      deep_copy_mode: b.deep_copy_mode ?? 'DEFAULT',
      budget: b.budget ?? 'the source campaign’s',
      ad_groups: custom && Array.isArray(b.adgroup_list) ? b.adgroup_list.length : 'all',
    },
    // Lead decision S3-9 (2026-12-06): children may be ENABLE or default under a DISABLE copy (Q14), but the review says which.
    children: tiktokCopyChildren(b),
    time_zone: 'Schedules are UTC (YYYY-MM-DD HH:MM:SS).',
    // What the copy duplicates of the source's ad groups (budgets and bids they keep unless the request names another budget), as the review read it.
    copied_ad_groups: (tree ? copiedGroups(b, tree) : []).map(({row: g, budget}) => ({
      adgroup_id: g.adgroup_id,
      budget: budget ?? null,
      budget_mode: g.budget_mode ?? null,
      bid_price: g.bid_price ?? null,
      conversion_bid_price: g.conversion_bid_price ?? null,
    })),
    allowlist: tiktokCopyAllowlistNotice,
    ...(route.smart
      ? {}
      : {
          cut_off:
            'TikTok stops copying manual non-Search Sales, App Promotion and Lead Generation campaigns on 2027-01-01 (UTC); from then AMCP refuses such a source and names ' +
            route.other +
            ' for an Upgraded Smart+ one.',
        }),
    source_docs: route.source,
  };
}

interface Tree {
  adgroups: JsonObject[];
  ads: JsonObject[];
}
/** The source's ad groups and ads, as the review's own read kept them (the family reader below); undefined when the state has none. */
const treeOf = (state: unknown[]): Tree | undefined => {
  const t = state
    .map(s => (obj(s) ? (obj(s.tree) ? s.tree : obj(s.data) && obj(s.data.tree) ? s.data.tree : undefined) : undefined))
    .find(Boolean);
  return t && Array.isArray(t.adgroups) && Array.isArray(t.ads) ? (t as unknown as Tree) : undefined;
};
// deep_cpa_bid too: the engine reads it as a bid on any create (last look, S1-B).
const bidFields = ['bid_price', 'conversion_bid_price', 'deep_cpa_bid'];
/** The caps the source's tree feeds: with none of them set, a copy has nothing the tree could breach. */
const treeCaps = ['max_budget_native', 'max_total_budget_native', 'max_daily_increase_native', 'max_bid_native'];
/** The ad groups the copy makes: every one of the source's, or the listed ones with the budget the request gives them. */
function copiedGroups(b: JsonObject, tree: Tree): {row: JsonObject; budget: unknown}[] {
  const listed =
    b.deep_copy_mode === 'CUSTOM' && Array.isArray(b.adgroup_list) ? b.adgroup_list.filter(obj) : undefined;
  return tree.adgroups.flatMap(row => {
    const over = listed?.find(g => String(g.adgroup_id) === String(row.adgroup_id));
    return listed && !over ? [] : [{row, budget: over?.budget ?? row.budget}];
  });
}
const isLifetime = (row: JsonObject | undefined) => row?.budget_mode === 'BUDGET_MODE_TOTAL';

/**
 * Every budget and bid the copy will have, for the owner's caps, as a create of the same objects is judged (the lead's review S1-2, S2-1):
 * the campaign's budget (the request's, or the source's), and for each copied ad group the request's override or the source's budget. The
 * copied ad groups keep the source's bids, which the policy engine cannot take from a family as bids, so a bid above `max_bid_native` is a
 * finding that names the ad group (POLICY_AMOUNT_UNSUPPORTED, which the cap's enforcement mode handles like every cap finding). A state
 * with no tree is a copy whose ad groups were not read: that is unmeasured too, never passed.
 */
export function tiktokCopyPolicyAmounts(plan: CompiledRequest, before: unknown, policy: JsonObject = {}) {
  const b = body(plan),
    state = Array.isArray(before) ? before : [],
    row = sourceRow(plan, state),
    tree = treeOf(state),
    amounts: {path: string; key: string; amount: number; decimal?: string; lifetime?: boolean}[] = [],
    unsupported: {field: string; reason: 'unmapped'}[] = [],
    amount = (path: string, key: string, v: unknown, lifetime: boolean) => {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0)
        amounts.push({path, key, amount: v, decimal: String(v), ...(lifetime ? {lifetime} : {})});
      else if (v !== undefined && v !== null && v !== 0 && v !== '0')
        unsupported.push({field: path, reason: 'unmapped'});
    };
  amount('/budget', 'campaign:copy', b.budget ?? row?.budget, isLifetime(row));
  // Unread ad groups are unmeasured only where a cap could be breached by them (last look, S2-1): a plan's preflight reads no tree.
  if (!tree) {
    if (treeCaps.some(k => policy[k] !== undefined && policy[k] !== null))
      unsupported.push({field: 'adgroup_list', reason: 'unmapped'});
  } else
    for (const {row: g, budget} of copiedGroups(b, tree)) {
      const id = String(g.adgroup_id);
      amount('/adgroup/' + id + '/budget', 'adgroup:' + id, budget, isLifetime(g));
      if (policy.max_bid_native !== undefined)
        for (const field of bidFields) {
          const bid = g[field];
          if (bid === undefined || bid === null || bid === 0 || bid === '0') continue;
          if (!(Number(bid) <= Number(policy.max_bid_native)))
            unsupported.push({
              field: '/adgroup/' + id + '/' + field + ' (the copy keeps a bid above max_bid_native)',
              reason: 'unmapped',
            });
        }
    }
  return {creating: true, amounts, old: [], ...(unsupported.length ? {unsupported} : {})};
}

export function tiktokCopyOutcome(d: JsonObject): boolean {
  const data = obj(d.data) ? d.data : {};
  return (
    d.code === 0 &&
    typeof data.task_id === 'string' &&
    data.task_id !== '' &&
    (data.adgroup_error_list === undefined ||
      (Array.isArray(data.adgroup_error_list) && data.adgroup_error_list.length === 0))
  );
}
/**
 * "If errors occur (adgroup_error_list is not empty), task ID will not be generated": nothing was created. Only the manual page says so
 * (last look, S3-1); the Smart+ page's row names the errors and no empty task ID, so there the answer stays uncertain. UNVERIFIED for
 * Smart+ until the live check LV-46.
 */
export function tiktokCopyRejectionIsNonApplied(plan: CompiledRequest, status: number, answer: JsonObject): boolean {
  const data = obj(answer.data) ? answer.data : {};
  return (
    tiktokRejectionIsNonApplied(plan, status, answer) ||
    (tiktokCopyRoute(plan)?.smart === false &&
      status === 200 &&
      answer.code === 0 &&
      (data.task_id === '' || data.task_id === undefined) &&
      Array.isArray(data.adgroup_error_list) &&
      data.adgroup_error_list.length > 0)
  );
}

const problems = (list: unknown): string[] =>
  (Array.isArray(list) ? list : []).slice(0, 10).map(e => redact(String(e).slice(0, 300)));
/** What a finished task says went wrong, as closed facts (counts and the provider's own error texts, redacted); empty when every part copied. */
export function tiktokCopyTaskProblems(answer: JsonObject, b: JsonObject, tree?: Tree): string[] {
  const out: string[] = [],
    result = obj(answer.task_result) ? answer.task_result : {},
    info = obj(answer.task_info) ? answer.task_info : {},
    groups = Array.isArray(result.adgroup_result_list) ? result.adgroup_result_list.filter(obj) : [];
  const id = result.campaign_id;
  if (typeof id !== 'string' || !numId(id)) out.push('The task names no new campaign.');
  out.push(...problems(result.campaign_error_infos));
  if (!groups.length) out.push('The task copied no ad group.');
  if (b.deep_copy_mode === 'CUSTOM' && Array.isArray(b.adgroup_list) && groups.length !== b.adgroup_list.length)
    out.push('The task copied ' + groups.length + ' of the ' + b.adgroup_list.length + ' ad groups asked for.');
  // A DEFAULT copy takes every undeleted ad group of the source, as the review read them (last look, S3-4).
  if (b.deep_copy_mode !== 'CUSTOM' && tree && groups.length !== tree.adgroups.length)
    out.push('The task copied ' + groups.length + ' of the ' + tree.adgroups.length + ' ad groups of the source.');
  if (info.total_ad_count !== undefined && info.total_ad_count !== info.success_ad_count)
    out.push('The task copied ' + info.success_ad_count + ' of ' + info.total_ad_count + ' ads.');
  groups.forEach((g, i) => {
    const at = 'Ad group ' + (i + 1) + ': ';
    if (!numId(g.adgroup_id)) out.push(at + 'not created.');
    out.push(...problems(g.adgroup_error_list).map(e => at + e));
    if (g.ad_status !== undefined && g.ad_status !== 'ALL_SUCCESS') out.push(at + 'its ads copied only in part.');
    for (const ad of Array.isArray(g.ad_result_list) ? g.ad_result_list.filter(obj) : [])
      if (ad.is_success === false) out.push(at + 'an ad was not copied.', ...problems(ad.ad_error_list));
    if (obj(g.smart_creative_result) && g.smart_creative_result.is_success === false)
      out.push(
        at + 'its Smart Creative part was not copied.',
        ...problems(g.smart_creative_result.smart_creative_error_list),
      );
  });
  return out;
}

const okData = (r: {status: number; data?: unknown}): JsonObject => {
  if (r.status !== 200 || !obj(r.data) || r.data.code !== 0 || !obj(r.data.data))
    throw new MirrorError('STATE_READ_FAILED', 'TikTok did not answer the copy read.', {}, 502, true);
  return r.data.data;
};
/** The read-back: the task read once (pending while it runs), then the new campaign. A reconciled receipt names the campaign only. */
export async function verifyTiktokCopy(plan: CompiledRequest, v: Verification, route: CopyRoute): Promise<Verified> {
  const read = v.guarded('Copy task verification must remain read-only.'),
    b = body(plan),
    data = obj(v.result.data) && obj(v.result.data.data) ? v.result.data.data : {},
    task = typeof data.task_id === 'string' && data.task_id ? data.task_id : undefined,
    account = normalizeAccount(plan.gateway, plan.accountId!);
  let campaign = typeof data.campaign_id === 'string' ? data.campaign_id : undefined;
  const checks: JsonObject[] = [];
  const fail = (extra: JsonObject): Verified => ({status: 'failed', checks: [...checks, {status: 'failed', ...extra}]});
  if (task) {
    const answer = okData(
      await read(
        readOf(plan, {
          action: route.checkAction,
          path: route.check,
          query: {advertiser_id: account, task_id: task},
          clears: ['responseControls'],
        }),
      ),
    );
    const state = answer.task_status;
    // Only FAILURE is a failed task (the pages' states: RUNNING, SUCCESS, FAILURE): any other answer is a task not settled, never a reason to copy again (review S3-3).
    if (state !== 'SUCCESS' && state !== 'FAILURE')
      return {
        status: 'pending',
        checks: [
          {
            task_id: task,
            status: 'pending',
            provider_status: typeof state === 'string' ? state : null,
            meaning: 'TikTok is still building the copy; verify again later. Never send the copy again.',
          },
        ],
      };
    if (state === 'FAILURE')
      return fail({
        task_id: task,
        provider_status: state,
        problems: problems(obj(answer.task_result) ? answer.task_result.campaign_error_infos : []),
      });
    const bad = tiktokCopyTaskProblems(answer, b, treeOf(v.state)),
      result = obj(answer.task_result) ? answer.task_result : {};
    campaign = typeof result.campaign_id === 'string' && numId(result.campaign_id) ? result.campaign_id : undefined;
    checks.push({task_id: task, provider_status: state, ...(campaign ? {campaign_id: campaign} : {})});
    if (bad.length)
      return fail({
        task_id: task,
        ...(campaign
          ? {campaign_id: campaign, meaning: 'The campaign exists in part: review it in TikTok before copying again.'}
          : {}),
        problems: bad,
      });
  }
  if (!campaign) return fail({problems: ['The receipt names neither a task nor a campaign.']});
  const rows = okData(
    await read(
      readOf(plan, {
        action: route.getAction,
        path: route.get,
        query: {advertiser_id: account, filtering: {campaign_ids: [campaign]}, page_size: 10},
        clears: ['responseControls'],
      }),
    ),
  ).list;
  const row = Array.isArray(rows) ? rows.filter(obj).find(r => String(r.campaign_id) === campaign) : undefined,
    wanted = tiktokCopyName(b, sourceRow(plan, v.state)),
    differing = [
      ...(!row ? ['campaign_id'] : []),
      ...(row && wanted !== undefined && row.campaign_name !== wanted ? ['campaign_name'] : []),
      ...(row && row.operation_status !== (b.operation_status ?? 'DISABLE') ? ['operation_status'] : []),
    ];
  if (differing.length) return fail({campaign_id: campaign, differing});
  return {
    status: 'verified',
    checks: [
      ...checks,
      {
        status: 'verified',
        campaign_id: campaign,
        campaign_name: row!.campaign_name ?? null,
        operation_status: row!.operation_status,
        // What the read-back does not cover (last look, S3-4): the task's own result and the campaign are checked, the copied ad groups are not.
        not_verified: 'Ad group budgets, schedules and overrides of the copy are not read back.',
      },
    ],
    resources: [{campaign_id: campaign, account_id: plan.accountId, meaning: 'The campaign this copy task created.'}],
  };
}

type Read = CompiledRequest & {tiktokCopyTree?: string};
/**
 * The audiences and identities a CUSTOM copy's overrides name (review S2-2): each is read for the advertiser at prepare and again at execute, and
 * TikTok's own read refuses one that is not the advertiser's. An AUTH_CODE identity is a creator's code, never read.
 */
function overrideRefs(b: JsonObject, route: CopyRoute) {
  const audiences = new Set<string>(),
    identities = new Map<string, JsonObject>();
  const identity = (o: unknown) => {
    if (
      !obj(o) ||
      !numId(o.identity_id) ||
      !['CUSTOMIZED_USER', 'TT_USER', 'BC_AUTH_TT'].includes(o.identity_type as string)
    )
      return;
    if (o.identity_type === 'BC_AUTH_TT' && !numId(o.identity_authorized_bc_id)) return;
    identities.set(o.identity_type + '/' + o.identity_id, {
      identity_id: o.identity_id,
      identity_type: o.identity_type,
      ...(o.identity_type === 'BC_AUTH_TT' ? {identity_authorized_bc_id: o.identity_authorized_bc_id} : {}),
    });
  };
  if (b.deep_copy_mode === 'CUSTOM' && Array.isArray(b.adgroup_list))
    for (const g of b.adgroup_list.filter(obj)) {
      const spec = route.smart ? (obj(g.targeting_spec) ? g.targeting_spec : {}) : g;
      for (const k of ['audience_ids', 'excluded_audience_ids'])
        for (const a of Array.isArray(spec[k]) ? spec[k] : []) if (numId(a)) audiences.add(a);
      for (const ad of Array.isArray(g.ad_list) ? g.ad_list.filter(obj) : []) {
        identity(ad);
        for (const c of Array.isArray(ad.creative_list) ? ad.creative_list.filter(obj) : []) identity(c.creative_info);
      }
    }
  return {audiences: [...audiences].sort(), identities: [...identities.values()]};
}
const unreadTree = (message: string): never => {
  throw new MirrorError('INCOMPLETE_STATE', message, {}, 502);
};
/** One TikTok list, every page (at most 10), as rows; anything else than a whole list is an unread state. */
async function listAll(
  read: Read,
  next: (p: CompiledRequest) => Promise<TransportResult>,
  path: string,
  action: string,
  filtering: JsonObject,
): Promise<JsonObject[]> {
  const rows: JsonObject[] = [];
  for (let page = 1, total = 1; page <= total; page++) {
    if (page > 10) unreadTree('The source campaign has more ad groups or ads than one review reads.');
    const r = await next({
      ...read,
      tiktokCopyTree: undefined,
      path,
      action,
      query: {advertiser_id: read.query.advertiser_id, filtering, page_size: 100, page},
    } as CompiledRequest);
    const d = r.status === 200 && obj(r.data) && r.data.code === 0 && obj(r.data.data) ? r.data.data : undefined;
    if (!d || !Array.isArray(d.list)) unreadTree('TikTok did not list the source campaign’s ad groups or ads.');
    const n = Number(obj(d!.page_info) ? ((d!.page_info as JsonObject).total_page ?? 1) : 1);
    if (!Number.isInteger(n) || n < 0) unreadTree('TikTok returned an invalid page count.');
    if (page === 1) total = Math.max(n, 1);
    rows.push(...(d!.list as unknown[]).filter(obj));
  }
  return rows;
}
const pick = (row: JsonObject, keys: string[]): JsonObject =>
  Object.fromEntries(keys.filter(k => row[k] !== undefined).map(k => [k, row[k]]));
const byId = (key: string) => (a: JsonObject, b: JsonObject) =>
  String(a[key]) < String(b[key]) ? -1 : String(a[key]) > String(b[key]) ? 1 : 0;
/**
 * The source's ad groups (by campaign) and their ads (by ad group), projected to what the review judges: IDs, budgets and bids. Kept in a
 * family reader because the generic Smart+ ad group projection drops budgets and the generic check wants ad group IDs.
 */
async function readTree(
  read: Read,
  next: (p: CompiledRequest) => Promise<TransportResult>,
  route: CopyRoute,
): Promise<TransportResult> {
  const campaign = String(
      ((read.query.filtering as JsonObject | undefined)?.campaign_ids as unknown[] | undefined)?.[0] ?? '',
    ),
    groups = (await listAll(read, next, route.adgroupGet, route.adgroupAction, {campaign_ids: [campaign]})).sort(
      byId('adgroup_id'),
    );
  // TikTok filters by the campaign; a row that names another is not this campaign's tree.
  if (groups.some(g => g.campaign_id !== undefined && String(g.campaign_id) !== campaign))
    unreadTree('TikTok listed an ad group of another campaign.');
  const ids = groups.map(g => String(g.adgroup_id)),
    ads: JsonObject[] = [];
  for (let at = 0; at < ids.length; at += 100)
    ads.push(...(await listAll(read, next, route.adGet, route.adAction, {adgroup_ids: ids.slice(at, at + 100)})));
  return {
    status: 200,
    headers: {},
    data: {
      tree: {
        campaign_id: campaign,
        adgroups: groups.map(g => ({
          ...pick(g, [
            'adgroup_name',
            'budget_mode',
            'budget',
            'bid_type',
            'bid_price',
            'conversion_bid_price',
            'deep_cpa_bid',
          ]),
          adgroup_id: String(g.adgroup_id),
        })),
        ads: ads
          .map(a => ({ad_id: String(a[route.adId]), adgroup_id: String(a.adgroup_id), ...pick(a, ['ad_name'])}))
          .sort(byId('ad_id')),
      },
    },
  };
}
function copyFamily(route: CopyRoute): ReviewedFamily {
  return defineFamily({
    name: route.family,
    files: ['src/tiktok-copy-tasks.ts', ['tests/tiktok-copy-tasks.test.mjs']],
    kind: p => tiktokCopyRoute(p) === route,
    assert: (plan, gatewayShape) => {
      assertNoMethodOverride(plan);
      gatewayShape();
      assertTiktokCopyTask(plan, object(plan.body), route);
    },
    snapshots: (plan, stateRead) => {
      const b = body(plan),
        source = stateRead(route.get, {
          advertiser_id: plan.accountId,
          filtering: {campaign_ids: typeof b.campaign_id === 'string' ? [b.campaign_id] : []},
          page_size: 10,
        });
      source.action = route.getAction;
      // The source's ad groups and ads, read by the family's own reader (the lead's review S1-2, S2-1, S2-2): marked, so that no generic
      // projection drops the budgets and bids the owner's caps judge.
      const tree: Read = {
        ...stateRead(route.adgroupGet, {
          advertiser_id: plan.accountId,
          filtering: {campaign_ids: typeof b.campaign_id === 'string' ? [b.campaign_id] : []},
          page_size: 100,
        }),
        tiktokCopyTree: route.family,
      };
      tree.action = route.adgroupAction;
      const id = normalizeAccount(plan.gateway, plan.accountId!),
        {audiences, identities} = overrideRefs(b, route),
        audienceReads = Array.from({length: Math.ceil(audiences.length / 100)}, (_, n) => {
          const r = stateRead(tiktokAudienceGetPath, {
            advertiser_id: id,
            custom_audience_ids: audiences.slice(n * 100, n * 100 + 100),
          });
          r.action = 'tiktok_dmp_custom_audience_get';
          return r;
        }),
        identityReads = identities.map(q => {
          const r = stateRead('/v1.3/identity/info/', {advertiser_id: id, ...q});
          r.action = 'tiktok_identity_info_get';
          return r;
        });
      return [tiktokAdvertiserRead(stateRead, id), source, tree, ...audienceReads, ...identityReads];
    },
    // The mark names the family, so each of the two claims only its own tree read (two families claiming one read is a conflict).
    isRead: p => p.gateway === gateway && (p as Read).tiktokCopyTree === route.family,
    reader: (read, next) =>
      (read as Read).tiktokCopyTree !== route.family ? next(read) : readTree(read as Read, next, route),
    validateState(p, r) {
      if ((p as Read).tiktokCopyTree !== route.family || r.status !== 200 || !obj(r.data))
        throw new MirrorError('INCOMPLETE_STATE', 'The source campaign’s ad groups were not read.', {}, 502);
    },
    prerequisites: (plan, state) => tiktokCopyPrerequisites(plan, state, route),
    impact: (plan, state) => tiktokCopyImpact(plan, state, route),
    // A copy creates one campaign: the review's summary reads "create 1 campaign", as tests/provider-review-stages.test.mjs expects of a create verb under /campaign/.
    operation: createsOnPostAs('campaign'),
    spendConfirmation: {
      needed: copyStartsServing,
      message:
        'This copy is created enabled and starts serving once TikTok has built it. Review the budgets and provide spend_change_confirmed=true.',
    },
    activates: copyStartsServing,
    // Only the spend-text scan is exempt (Q14: an ENABLE child under a DISABLE copy asks no spend flag). The activation scan stays on: the owner's
    // switch holds under a paused parent too, so an ENABLE ad group or ad in the body is refused when allow_activation is false (last look, S1-A).
    exemptFromSpendTextMatch: true,
    policyAmounts: (plan, before, policy) => tiktokCopyPolicyAmounts(plan, before, policy),
    outcome: (plan, result) => tiktokCopyOutcome(obj(result.data) ? result.data : {}),
    rejectionIsNonApplied: (plan, status, answer) => tiktokCopyRejectionIsNonApplied(plan, status, answer),
    safeError: e =>
      // 40118, or 40002 with TikTok's "<Feature> is an allowlist-only feature" (live on production, r25-tiktok-error-truths F3).
      e instanceof MirrorError &&
      (e.details?.provider_code === 40118 ||
        (e.details?.provider_code === 40002 && tiktokAllowlistOnlyRefusal(e.details?.provider_message)))
        ? new MirrorError(
            e.code,
            e.message,
            {...e.details, allowlist: tiktokCopyAllowlistRefusal},
            e.status,
            e.retryable,
          )
        : e,
    verify: (plan, v) => verifyTiktokCopy(plan, v, route),
    pendingOnRetryableError: () => true,
    retryReadAfterMs: route.retryReadAfterMs,
    verifyEveryTime: true,
  });
}
/** Registers these families with the reviewed write lifecycle (src/reviewed-families.ts). */
// One factory builds both; each export is still declared through defineFamily (tests/family-kit.test.mjs reads the call).
export const tiktokCampaignCopyFamily: ReviewedFamily = defineFamily(copyFamily(routes.manual));
export const tiktokSmartPlusCampaignCopyFamily: ReviewedFamily = defineFamily(copyFamily(routes.smart));
