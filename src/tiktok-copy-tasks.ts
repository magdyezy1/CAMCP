import {assertNoMethodOverride, object} from './write-common.js';
import {MirrorError} from './errors.js';
import {redact} from './security.js';
import type {ReviewedFamily, Verification, Verified} from './reviewed-family.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {createsOnPostAs, defineFamily, readOf} from './family-kit.js';
import {normalizeAccount} from './account-id.js';
import {tiktokAdvertiserRead} from './tiktok-advertiser-state.js';
import {violationSet} from './violation-set.js';
import {tiktokManualCutoffCopy} from './tiktok-manual-cutoff.js';
import {tiktokRejectionIsNonApplied} from './tiktok-write-rejection.js';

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
 * actually succeeded"). Both creates are allowlist-only: an advertiser that is not on the list gets TikTok's 40118 (one of M2's definitive
 * codes: recorded rejected, nothing created). AMCP never refuses on the allowlist; the review says it and the refusal's remedy names it.
 * Rate limits: 1 QPS and 30 QPM per app (create). The manual page's own banner puts it under the 2027-01-01 cut-off for non-Search Sales, App
 * Promotion and Lead Generation sources (src/tiktok-manual-cutoff.ts: tiktokManualCutoffCopy).
 *
 * Safety. A copy builds a whole campaign tree in one call. It is a reviewed write like any create (prepare, then execute within the review
 * window): the new campaign is created DISABLE unless the caller names ENABLE, and only ENABLE asks for spend_change_confirmed and the owner's
 * activation switch (an ad group or ad that defaults ENABLE under a DISABLE campaign serves nothing: Q14, owner 2026-11-15). The owner's caps
 * see every budget the request names and the source campaign's own. Budgets of the copied ad groups that the request does not name are the
 * source's and are not read here (the review reads the source campaign only), so under a strict cap they are a POLICY_AMOUNT_UNSUPPORTED
 * finding where the budgets live on the ad groups. The task is read back, never sent twice: verification reads the check read once per
 * call (pending while RUNNING) and, on SUCCESS, the new campaign.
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
  sched: [(v: unknown) => v === 'SCHEDULE_START_END' || v === 'SCHEDULE_FROM_NOW', 'SCHEDULE_START_END or SCHEDULE_FROM_NOW'],
  time: [when, 'a UTC time as YYYY-MM-DD HH:MM:SS'],
  mode: [(v: unknown) => v === 'DEFAULT' || v === 'CUSTOM', 'DEFAULT or CUSTOM'],
  request: [
    (v: unknown) => typeof v === 'string' && /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n,
    'a string holding a positive 64-bit integer',
  ],
  dayparting: [(v: unknown) => typeof v === 'string' && /^[01]{336}$/.test(v), '336 characters of 0 and 1 (48 slots a day, Monday to Sunday)'],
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
    createdAs: '/v1.3/campaign/create/',
    other: 'tiktok_smart_plus_campaign_copy_task_create',
    top: {
      ...shared,
      virtual_objective_type: [(v: unknown) => v === 'SALES', 'SALES'],
      sales_destination: [(v: unknown) => ['TIKTOK_SHOP', 'WEBSITE', 'APP'].includes(v as string), 'TIKTOK_SHOP, WEBSITE or APP'],
      is_advanced_dedicated_campaign: T.bool,
      rta_id: T.id,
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
    source: 'https://business-api.tiktok.com/portal/docs/create-an-asynchronous-copy-task-for-an-upgraded-smart-campaign/v1.3',
  },
};
export const tiktokCopyRoutes = [routes.manual, routes.smart];
/** Both creates require request_id (the pages): the paths a request_id fill (package r25-request-id-fill) must name when it merges. */
export const tiktokCopyRequestIdRoutes: readonly string[] = tiktokCopyRoutes.map(r => r.create);
export const tiktokCopyAllowlistNotice =
  'TikTok’s asynchronous campaign copy is allowlist-only: an advertiser that is not on its allowlist is refused with code 40118 and nothing is created.';
export const tiktokCopyAllowlistRefusal =
  'TikTok refused this copy with code 40118: the advertiser is not on its allowlist for the asynchronous campaign copy, and nothing was created. Ask TikTok to allowlist this advertiser for the asynchronous campaign copy.';

export const tiktokCopyRoute = (p: CompiledRequest): CopyRoute | undefined =>
  p.gateway === gateway && p.method === 'POST' ? tiktokCopyRoutes.find(r => r.create === p.path) : undefined;

function invalid(field: string, message: string): never {
  throw new MirrorError(code, message, {field});
}
type Rules = ReturnType<typeof violationSet>;
function typed(set: Rules, at: string, o: JsonObject, spec: Spec) {
  set.rule(at + 'fields', () => {
    const extra = Object.keys(o).find(k => !Object.hasOwn(spec, k));
    if (extra) invalid(at + extra, '"' + extra + '" is outside the documented copy task contract.');
  });
  for (const [key, [ok, what]] of Object.entries(spec))
    if (o[key] !== undefined)
      set.rule(at + key, () => {
        if (!ok(o[key])) invalid(at + key, key + ' must be ' + what + '.');
      });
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
  const set = violationSet(code);
  typed(set, '', b, route.top);
  set.rule('advertiser_id', () => {
    if (b.advertiser_id !== undefined && String(b.advertiser_id) !== plan.accountId)
      invalid('advertiser_id', 'advertiser_id must equal the selected advertiser.');
  });
  set.rule('campaign_id', () => {
    if (b.campaign_id === undefined) invalid('campaign_id', 'campaign_id, the campaign to copy, is required.');
  });
  // Both pages require the key ("Idempotency key", a string of a 64-bit integer). Until the request_id fill of r25-request-id-fill merges, the caller's own.
  set.rule('request_id', () => {
    if (b.request_id === undefined)
      invalid(
        'request_id',
        'request_id is required: a string holding a positive 64-bit integer, which TikTok uses to create the copy task only once.',
      );
  });
  set.rule('virtual_objective_type', () => {
    if (!route.smart && (b.virtual_objective_type === undefined) !== (b.sales_destination === undefined))
      invalid('sales_destination', 'virtual_objective_type and sales_destination are sent together (the page requires the destination with the virtual type).');
  });
  schedule(set, '', b);
  const custom = b.deep_copy_mode === 'CUSTOM',
    groups = b.adgroup_list;
  set.rule('adgroup_list', () => {
    if (custom && (!Array.isArray(groups) || !groups.length || groups.length > route.maxGroups))
      invalid('adgroup_list', 'deep_copy_mode CUSTOM needs adgroup_list with 1 to ' + route.maxGroups + ' ad groups.');
    if (!custom && groups !== undefined)
      invalid('adgroup_list', 'TikTok ignores adgroup_list unless deep_copy_mode is CUSTOM: send CUSTOM, or leave the list out.');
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
          if (!set.rule(aat + 'ad', () => !obj(a) && invalid(at + 'ad_list/' + j, 'Each ad must be an object.'))) return;
          const ad = a as JsonObject;
          typed(set, aat, ad, route.ad);
          set.rule(aat + route.adId, () => {
            if (ad[route.adId] === undefined) invalid(aat + route.adId, route.adId + ', the source ad, is required.');
            if (numId(ad[route.adId])) {
              if (ads.has(ad[route.adId] as string)) invalid(aat + route.adId, 'Each ad may appear once in an ad group.');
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
export function tiktokCopyCreatedAs(plan: CompiledRequest, state: unknown[]): {path: string; body: JsonObject} | undefined {
  const route = tiktokCopyRoute(plan),
    copyName = route && tiktokCopyName(body(plan), sourceRow(plan, state));
  return route && copyName ? {path: route.createdAs, body: {campaign_name: copyName}} : undefined;
}

const enabled = (plan: CompiledRequest) => body(plan).operation_status === 'ENABLE';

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
}

export function tiktokCopyImpact(plan: CompiledRequest, state: unknown[], route: CopyRoute): JsonObject {
  const b = body(plan),
    row = sourceRow(plan, state),
    advertiser = rowsOf(state).find(r => r.advertiser_id !== undefined && r.campaign_id === undefined),
    custom = b.deep_copy_mode === 'CUSTOM',
    on = enabled(plan);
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
    time_zone: 'Schedules are UTC (YYYY-MM-DD HH:MM:SS).',
    unread_budgets:
      'Ad group budgets that this request does not name are the source ad groups’ own; the review reads the source campaign only.',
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

/** The budgets the request names and the source campaign's own, for the owner's caps; budgets it leaves to the copy are unmeasured. */
export function tiktokCopyPolicyAmounts(plan: CompiledRequest, before: unknown, route: CopyRoute) {
  const b = body(plan),
    row = sourceRow(plan, Array.isArray(before) ? before : []),
    amounts: {path: string; key: string; amount: number; decimal?: string}[] = [],
    amount = (path: string, key: string, v: unknown) => {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) amounts.push({path, key, amount: v, decimal: String(v)});
    };
  amount('/budget', 'campaign:copy', b.budget ?? row?.budget);
  const groups = b.deep_copy_mode === 'CUSTOM' && Array.isArray(b.adgroup_list) ? b.adgroup_list.filter(obj) : [];
  groups.forEach((g, i) => amount('/adgroup_list/' + i + '/budget', 'adgroup:' + g.adgroup_id, g.budget));
  // Where the budgets live on the ad groups, the ones the request does not name are the source's, which this review does not read.
  const own = route.smart ? row?.budget_optimize_on === false : row?.budget_mode === 'BUDGET_MODE_INFINITE',
    unread = b.deep_copy_mode !== 'CUSTOM' || groups.some(g => g.budget === undefined);
  return {
    creating: true,
    amounts,
    old: [],
    ...(own && unread ? {unsupported: [{field: 'adgroup_list', reason: 'unmapped' as const}]} : {}),
  };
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
/** "If errors occur (adgroup_error_list is not empty), task ID will not be generated": nothing was created. */
export function tiktokCopyRejectionIsNonApplied(plan: CompiledRequest, status: number, answer: JsonObject): boolean {
  const data = obj(answer.data) ? answer.data : {};
  return (
    tiktokRejectionIsNonApplied(plan, status, answer) ||
    (status === 200 &&
      answer.code === 0 &&
      (data.task_id === '' || data.task_id === undefined) &&
      Array.isArray(data.adgroup_error_list) &&
      data.adgroup_error_list.length > 0)
  );
}

const problems = (list: unknown): string[] =>
  (Array.isArray(list) ? list : []).slice(0, 10).map(e => redact(String(e).slice(0, 300)));
/** What a finished task says went wrong, as closed facts (counts and the provider's own error texts, redacted); empty when every part copied. */
export function tiktokCopyTaskProblems(answer: JsonObject, b: JsonObject): string[] {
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
      out.push(at + 'its Smart Creative part was not copied.', ...problems(g.smart_creative_result.smart_creative_error_list));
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
    if (state === 'RUNNING')
      return {
        status: 'pending',
        checks: [{task_id: task, status: 'pending', provider_status: state, meaning: 'TikTok is still building the copy; verify again later. Never send the copy again.'}],
      };
    if (state !== 'SUCCESS')
      return fail({task_id: task, provider_status: typeof state === 'string' ? state : null, problems: problems(obj(answer.task_result) ? answer.task_result.campaign_error_infos : [])});
    const bad = tiktokCopyTaskProblems(answer, b),
      result = obj(answer.task_result) ? answer.task_result : {};
    campaign = typeof result.campaign_id === 'string' && numId(result.campaign_id) ? result.campaign_id : undefined;
    checks.push({task_id: task, provider_status: state, ...(campaign ? {campaign_id: campaign} : {})});
    if (bad.length)
      return fail({
        task_id: task,
        ...(campaign ? {campaign_id: campaign, meaning: 'The campaign exists in part: review it in TikTok before copying again.'} : {}),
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
    checks: [...checks, {status: 'verified', campaign_id: campaign, campaign_name: row!.campaign_name ?? null, operation_status: row!.operation_status}],
    resources: [{campaign_id: campaign, account_id: plan.accountId, meaning: 'The campaign this copy task created.'}],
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
      return [tiktokAdvertiserRead(stateRead, normalizeAccount(plan.gateway, plan.accountId!)), source];
    },
    prerequisites: (plan, state) => tiktokCopyPrerequisites(plan, state, route),
    impact: (plan, state) => tiktokCopyImpact(plan, state, route),
    operation: createsOnPostAs('campaign copy'),
    spendConfirmation: {
      needed: enabled,
      message:
        'This copy is created enabled and starts serving once TikTok has built it. Review the budgets and provide spend_change_confirmed=true.',
    },
    activates: enabled,
    exemptFromSpendTextMatch: true,
    exemptFromActivationScan: true,
    policyAmounts: (plan, before) => tiktokCopyPolicyAmounts(plan, before, route),
    outcome: (plan, result) => tiktokCopyOutcome(obj(result.data) ? result.data : {}),
    rejectionIsNonApplied: (plan, status, answer) => tiktokCopyRejectionIsNonApplied(plan, status, answer),
    safeError: e =>
      e instanceof MirrorError && e.details?.provider_code === 40118
        ? new MirrorError(e.code, e.message, {...e.details, allowlist: tiktokCopyAllowlistRefusal}, e.status, e.retryable)
        : e,
    verify: (plan, v) => verifyTiktokCopy(plan, v, route),
    pendingOnRetryableError: () => true,
    retryReadAfterMs: route.retryReadAfterMs,
    verifyEveryTime: true,
  });
}
/** Registers these families with the reviewed write lifecycle (src/reviewed-families.ts). */
export const tiktokCampaignCopyFamily: ReviewedFamily = copyFamily(routes.manual);
export const tiktokSmartPlusCampaignCopyFamily: ReviewedFamily = copyFamily(routes.smart);
