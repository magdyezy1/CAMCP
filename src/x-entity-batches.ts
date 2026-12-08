import {MirrorError} from './errors.js';
import type {CompiledRequest, DeclaredOperation, JsonObject} from './types.js';
import type {StateReadBuilder} from './provider-adapter.js';
import type {TransportResult} from './transport.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {defineFamily, fail, stateReadOf} from './family-kit.js';
import {isReviewVolatile} from './review-state-core.js';
import {pausedParentCover} from './paused-parents.js';
import {violationSet} from './violation-set.js';
import {xReviewVolatile} from './x-review-volatile.js';

/**
 * Batch writes of X campaigns and line items, per the X Ads API v12 Campaign Management reference (checked 2026-09-28).
 * POST batch/accounts/:account_id/campaigns and .../line_items take a JSON list of {operation_type, params} items:
 * "The current maximum batch size is 40", "Batch requests fail or succeed together as a group and all API responses for
 * both error and success preserve the item order of the initial request"; request-level errors come under errors and
 * item-level errors under operation_errors. params are the parameters of the single endpoints (POST for Create, PUT for
 * Update); Update and Delete name the entity by campaign_id or line_item_id, as X's Python Ads SDK sends them
 * (Batch.batch_save in xdevplatform/twitter-python-ads-sdk). "Deleting a campaign is not reversible."
 * AMCP reviews one operation type per batch of at most 20 items (an AMCP bound), creates entities PAUSED or ACTIVE like the
 * single reviewed creates (owner 2026-12-02; a line item ACTIVE under campaigns the review reads PAUSED or DRAFT needs no spend flag,
 * r25-m13-x-linkedin), and applies the owner spending policy to each entity's own budgets. standard_delivery is
 * "Deprecated at the campaign level" and is left out there.
 */
type Kind = 'campaigns' | 'line_items';
type Op = 'Create' | 'Update' | 'Delete';
// `single`: the read of the one create of a campaign (xCampaignCreateSnapshots), whose account is the review's own read of it: only its parent is read here.
type State = {kind: Kind; op: Op; ids: string[]; parents: string[]; verify?: true; single?: true};
type Read = CompiledRequest & {xEntityBatchState?: State};
const gateway = 'x_ads_native_action',
  origin = 'https://ads-api.x.com',
  marker = 'AMCP_X_ENTITY_BATCH_READ',
  maxItems = 20;
const route = /^\/12\/batch\/accounts\/([a-z0-9]{1,32})\/(campaigns|line_items)$/,
  native = /^[a-z0-9]{1,32}$/;
const idKey: Record<Kind, string> = {campaigns: 'campaign_id', line_items: 'line_item_id'};
const parentKey: Record<Kind, string> = {campaigns: 'funding_instrument_id', line_items: 'campaign_id'};
const noun: Record<Kind, string> = {campaigns: 'campaign', line_items: 'line item'};
const allowed: Record<Kind, Record<'Create' | 'Update', string[]>> = {
  campaigns: {
    Create: [
      'funding_instrument_id',
      'name',
      'budget_optimization',
      'daily_budget_amount_local_micro',
      'entity_status',
      'purchase_order_number',
      'total_budget_amount_local_micro',
    ],
    Update: [
      'budget_optimization',
      'daily_budget_amount_local_micro',
      'entity_status',
      'name',
      'purchase_order_number',
      'total_budget_amount_local_micro',
    ],
  },
  line_items: {
    Create: [
      'campaign_id',
      'objective',
      'product_type',
      'placements',
      'start_time',
      'end_time',
      'advertiser_domain',
      'android_app_store_identifier',
      'bid_amount_local_micro',
      'categories',
      'ios_app_store_identifier',
      'primary_web_event_tag',
      'advertiser_user_id',
      'audience_expansion',
      'bid_strategy',
      'duration_in_days',
      'entity_status',
      'frequency_cap',
      'goal',
      'name',
      'pay_by',
      'standard_delivery',
      'total_budget_amount_local_micro',
      'daily_budget_amount_local_micro',
    ],
    Update: [
      'advertiser_domain',
      'advertiser_user_id',
      'android_app_store_identifier',
      'audience_expansion',
      'bid_amount_local_micro',
      'bid_strategy',
      'categories',
      'duration_in_days',
      'entity_status',
      'end_time',
      'frequency_cap',
      'goal',
      'ios_app_store_identifier',
      'name',
      'pay_by',
      'start_time',
      'total_budget_amount_local_micro',
      'daily_budget_amount_local_micro',
    ],
  },
};
const choices: Record<string, string[]> = {
  budget_optimization: ['LINE_ITEM'],
  objective: [
    'APP_ENGAGEMENTS',
    'APP_INSTALLS',
    'REACH',
    'FOLLOWERS',
    'ENGAGEMENTS',
    'VIDEO_VIEWS',
    'PREROLL_VIEWS',
    'WEBSITE_CLICKS',
  ],
  product_type: ['MEDIA', 'PROMOTED_ACCOUNT', 'PROMOTED_TWEETS'],
  audience_expansion: ['BROAD', 'DEFINED', 'EXPANDED'],
  bid_strategy: ['AUTO', 'MAX', 'TARGET'],
  goal: [
    'APP_CLICKS',
    'APP_INSTALLS',
    'APP_PURCHASES',
    'ENGAGEMENT',
    'FOLLOWERS',
    'LINK_CLICKS',
    'MAX_REACH',
    'PREROLL',
    'PREROLL_STARTS',
    'REACH_WITH_ENGAGEMENT',
    'SITE_VISITS',
    'VIDEO_VIEW',
    'VIEW_3S_100PCT',
    'VIEW_6S',
    'VIEW_15S',
    'WEBSITE_CONVERSIONS',
  ],
  pay_by: ['APP_CLICK', 'IMPRESSION', 'LINK_CLICK'],
  entity_status: ['ACTIVE', 'PAUSED'],
};
const placementValues = [
  'ALL_ON_TWITTER',
  'PUBLISHER_NETWORK',
  'TAP_BANNER',
  'TAP_FULL',
  'TAP_FULL_LANDSCAPE',
  'TAP_NATIVE',
  'TAP_MRECT',
  'TWITTER_PROFILE',
  'TWITTER_REPLIES',
  'TWITTER_SEARCH',
  'TWITTER_TIMELINE',
];
const budgets = ['daily_budget_amount_local_micro', 'total_budget_amount_local_micro'],
  money = [...budgets, 'bid_amount_local_micro'];
const counts = ['duration_in_days', 'frequency_cap'],
  times = ['start_time', 'end_time'],
  lists = ['placements', 'categories'];
const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && !!v.trim() && v === v.trim() && [...v].length <= max && !/[\u0000-\u001f\u007f]/.test(v);
function invalid(message: string): never {
  return fail('INVALID_X_ENTITY_BATCH', message);
}
function unverified(message: string): never {
  return fail('INCOMPLETE_STATE', message, {}, 502);
}
export function xEntityBatchKind(p: CompiledRequest): Kind | undefined {
  if (
    p.gateway !== gateway ||
    p.method !== 'POST' ||
    p.specialTransport ||
    (p.origin !== undefined && p.origin !== origin)
  )
    return;
  return route.exec(p.path)?.[2] as Kind | undefined;
}
const operations = (p: CompiledRequest): {operation_type: Op; params: JsonObject}[] =>
  Array.isArray(p.body) ? (p.body as {operation_type: Op; params: JsonObject}[]) : [];
const opOf = (p: CompiledRequest): Op => operations(p)[0]!.operation_type;
/**
 * What a batch does, for the review's summary (R2.5 S2-2): one operation type for every item (AMCP reviews a batch of one
 * type), so a batch of Create items creates that many entities, an Update batch updates them and a Delete batch deletes
 * them. The summary read the route's collection for every batch, "Create 1 campaign", whatever its type or size.
 */
export function xEntityBatchOperation(p: CompiledRequest): DeclaredOperation | undefined {
  const items = operations(p),
    type = object(items[0]) ? items[0].operation_type : undefined,
    operation = type === 'Create' ? 'create' : type === 'Update' ? 'update' : type === 'Delete' ? 'delete' : undefined;
  return operation ? {operation, count: items.length} : undefined;
}
/** A Delete batch removes entities: the owner policy on deletions applies to it. */
export const xEntityBatchDeletes = (p: CompiledRequest): boolean =>
  !!xEntityBatchKind(p) &&
  Array.isArray(p.body) &&
  (p.body as unknown[]).some(o => object(o) && o.operation_type === 'Delete');
/** Normalized for comparison: lists as sorted sets, times as UTC instants, amounts and counts as numbers. */
function norm(field: string, v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (lists.includes(field))
    return (Array.isArray(v) ? v.map(String) : String(v).split(','))
      .map(x => x.trim())
      .filter(Boolean)
      .sort();
  if (times.includes(field)) {
    const t = Date.parse(String(v));
    return Number.isNaN(t) ? String(v) : new Date(t).toISOString();
  }
  if (money.includes(field) || counts.includes(field)) {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^[0-9]+$/.test(v) ? Number(v) : NaN;
    return Number.isFinite(n) ? n : v;
  }
  return v;
}
const same = (field: string, a: unknown, b: unknown) =>
  JSON.stringify(norm(field, a)) === JSON.stringify(norm(field, b));
function checkValue(field: string, v: unknown): void {
  if (money.includes(field)) {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0)
      invalid(field + ' is a positive whole number of micros of the account currency (5500000 is 5.50).');
    return;
  }
  if (field === 'duration_in_days') {
    if (v !== 1 && v !== 7 && v !== 30) invalid('duration_in_days is 1, 7 or 30.');
    return;
  }
  if (field === 'frequency_cap') {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1)
      invalid('frequency_cap is a positive whole number.');
    return;
  }
  if (field === 'standard_delivery') {
    if (typeof v !== 'boolean') invalid('standard_delivery is true or false.');
    return;
  }
  const allowedValues = choices[field];
  if (allowedValues) {
    if (typeof v !== 'string' || !allowedValues.includes(v))
      invalid(field + ' is one of ' + allowedValues.join(', ') + '.');
    return;
  }
  if (field === 'placements') {
    const parts = typeof v === 'string' ? v.split(',') : [];
    if (!parts.length || parts.some(x => !placementValues.includes(x)) || new Set(parts).size !== parts.length)
      invalid('placements is a comma-separated list of distinct placements: ' + placementValues.join(', ') + '.');
    return;
  }
  if (field === 'categories') {
    const parts = typeof v === 'string' ? v.split(',') : [];
    if (
      !parts.length ||
      parts.some(x => !/^IAB[0-9]{1,2}(?:-[0-9]{1,2})?$/.test(x)) ||
      new Set(parts).size !== parts.length
    )
      invalid('categories is a comma-separated list of distinct IAB category codes, such as IAB3-1.');
    return;
  }
  if (times.includes(field)) {
    if (typeof v !== 'string' || !iso.test(v) || Number.isNaN(Date.parse(v)))
      invalid(field + ' is an ISO 8601 time with its zone, such as 2026-10-01T00:00:00Z.');
    return;
  }
  if (field === 'name') {
    if (!text(v, 255)) invalid('name has 1–255 characters without surrounding spaces.');
    return;
  }
  if (field === 'purchase_order_number') {
    if (!text(v, 50)) invalid('purchase_order_number has 1–50 characters without surrounding spaces.');
    return;
  }
  if (field === 'advertiser_domain') {
    if (typeof v !== 'string' || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(v))
      invalid('advertiser_domain is a website domain without the protocol, such as example.com.');
    return;
  }
  if (field === 'android_app_store_identifier') {
    if (typeof v !== 'string' || v.length > 150 || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(v))
      invalid('android_app_store_identifier is a Google Play package name, such as com.example.app.');
    return;
  }
  if (field === 'ios_app_store_identifier') {
    if (typeof v !== 'string' || !/^[0-9]{1,20}$/.test(v))
      invalid('ios_app_store_identifier is the numeric part of the App Store identifier, as a string.');
    return;
  }
  if (field === 'advertiser_user_id') {
    if (typeof v !== 'string' || !/^[1-9][0-9]{0,24}$/.test(v))
      invalid('advertiser_user_id is a numeric X user ID, as a string.');
    return;
  }
  if (['funding_instrument_id', 'campaign_id', 'line_item_id', 'primary_web_event_tag'].includes(field)) {
    if (typeof v !== 'string' || !native.test(v)) invalid(field + ' is an X ID such as 8yn7m.');
    return;
  }
  invalid('Unqualified field ' + field + '.');
}
/** Rules that hold within one item, whatever the entity holds now. */
function checkItem(params: JsonObject, where: string, into?: ReturnType<typeof violationSet>): void {
  // Without a caller's set (the state check of an update) the item's own rules are judged together and refused at its end.
  const set = into ?? violationSet('INVALID_X_ENTITY_BATCH'),
    daily = params.daily_budget_amount_local_micro,
    total = params.total_budget_amount_local_micro;
  set.rule(where + '.daily_budget_amount_local_micro', () => {
    if (typeof daily === 'number' && typeof total === 'number' && daily > total)
      invalid(where + ': daily_budget_amount_local_micro must not exceed total_budget_amount_local_micro.');
  });
  set.rule(where + '.bid_strategy', () => {
    if (params.bid_strategy === 'AUTO' && params.bid_amount_local_micro !== undefined)
      invalid(where + ': bid_strategy AUTO ignores bid_amount_local_micro; bid MAX or TARGET with it.');
  });
  set.rule(where + '.end_time', () => {
    if (
      typeof params.start_time === 'string' &&
      typeof params.end_time === 'string' &&
      Date.parse(params.end_time) <= Date.parse(params.start_time)
    )
      invalid(where + ': end_time must be after start_time.');
  });
  if (!into) set.done();
}
export function assertXEntityBatch(p: CompiledRequest): void {
  const kind = xEntityBatchKind(p);
  if (!kind) return;
  if (route.exec(p.path)?.[1] !== p.accountId)
    fail('ACCOUNT_SCOPE_MISMATCH', 'The batch path names the selected account.', {}, 403);
  if (Object.keys(p.query).length || Object.keys(p.headers ?? {}).length)
    invalid('A batch takes its operations as the JSON body, without query or header overrides.');
  const ops = p.body;
  if (!Array.isArray(ops) || !ops.length || ops.length > maxItems)
    invalid(
      'Provide 1–' +
        maxItems +
        ' operations. X accepts 40 per batch; ' +
        maxItems +
        ' is the AMCP bound for one review.',
    );
  const first = ops[0],
    type = object(first) ? first.operation_type : undefined;
  if (type !== 'Create' && type !== 'Update' && type !== 'Delete')
    invalid('operation_type is Create, Update or Delete.');
  // Every rule of every operation is judged (r25-violations-waves-1b); the operations' shape is the guard of the rest of one operation.
  const ids = new Set<string>(),
    set = violationSet('INVALID_X_ENTITY_BATCH');
  (ops as unknown[]).forEach((o, i) => {
    const where = 'operation ' + i;
    if (
      !set.rule(where, () => {
        if (!object(o) || Object.keys(o).some(k => k !== 'operation_type' && k !== 'params') || !object(o.params))
          invalid(where + ' is {operation_type, params}.');
      })
    )
      return;
    const op = o as JsonObject;
    // Every later rule judges the operation by the batch's type, so an operation of another type has this one violation and no other.
    if (
      !set.rule(where + '.operation_type', () => {
        if (op.operation_type !== type)
          invalid(
            'AMCP reviews one operation type per batch; ' +
              where +
              ' is ' +
              String(op.operation_type) +
              ', not ' +
              type +
              '.',
          );
      })
    )
      return;
    const params = op.params as JsonObject,
      keys = Object.keys(params);
    set.rule(where + '.account_id', () => {
      if (Object.hasOwn(params, 'account_id'))
        invalid('The account comes from the path; drop account_id from ' + where + '.');
    });
    if (type !== 'Create') {
      // The duplicate rule reads the ID, so it runs only when the ID held.
      if (set.rule(where + '.' + idKey[kind], () => checkValue(idKey[kind], params[idKey[kind]]))) {
        const id = params[idKey[kind]] as string;
        set.rule(where + '.' + idKey[kind], () => {
          if (ids.has(id)) invalid('Each ' + noun[kind] + ' appears once per batch: ' + id + '.');
          ids.add(id);
        });
      }
    }
    if (type === 'Delete') {
      set.rule(where, () => {
        if (keys.length !== 1) invalid('A Delete names only ' + idKey[kind] + ' (' + where + ').');
      });
      return;
    }
    const fields = type === 'Create' ? allowed[kind].Create : [idKey[kind], ...allowed[kind].Update];
    const extra = keys.filter(k => !fields.includes(k));
    set.rule(where + '.fields', () => {
      if (extra.length)
        invalid(
          'Unqualified fields for a ' +
            noun[kind] +
            ' ' +
            type +
            ' (' +
            where +
            '): ' +
            extra.join(', ') +
            (kind === 'campaigns' && extra.includes('standard_delivery')
              ? '; standard_delivery is deprecated for campaigns and set on line items.'
              : '.'),
        );
    });
    // A key the fields rule refused is not judged again as a value.
    for (const k of keys)
      if ((k !== idKey[kind] || type === 'Create') && fields.includes(k))
        set.rule(where + '.' + k, () => checkValue(k, params[k]));
    set.rule(where + '.' + idKey[kind], () => {
      if (type === 'Update' && keys.length < 2)
        invalid('An Update names ' + idKey[kind] + ' and at least one change (' + where + ').');
    });
    if (type === 'Create') {
      // Q1(b), owner 2026-11-15, extended 2026-12-02 (r25-snap-shapes item 4): a line item may be created ACTIVE under a campaign the review reads
      // (xEntityBatchPrerequisites), and a campaign ACTIVE too (owner 2026-12-02: X ads launch only active); both ask for spend_change_confirmed.
      set.rule(where + '.entity_status', () => {
        if (params.entity_status !== 'PAUSED' && params.entity_status !== 'ACTIVE')
          invalid('Create ' + noun[kind] + 's with entity_status PAUSED or ACTIVE (' + where + ').');
      });
      const required =
        kind === 'campaigns'
          ? ['funding_instrument_id', 'name']
          : ['campaign_id', 'objective', 'product_type', 'placements'];
      set.rule(where + '.required', () => {
        const missing = required.filter(k => params[k] === undefined);
        if (missing.length) invalid(where + ' needs ' + missing.join(', ') + '.');
      });
    }
    checkItem(params, where, set);
  });
  set.done();
}
function read(p: CompiledRequest, path: string, query: JsonObject = {}, state?: State): Read {
  return stateReadOf<Read>(p, marker, '/12/accounts/' + p.accountId + path, query, {xEntityBatchState: state});
}
function stateOf(p: CompiledRequest): State {
  const kind = xEntityBatchKind(p)!,
    op = opOf(p),
    ops = operations(p);
  return {
    kind,
    op,
    ids: op === 'Create' ? [] : ops.map(o => String(o.params[idKey[kind]])),
    parents: op === 'Create' ? [...new Set(ops.map(o => String(o.params[parentKey[kind]])))].sort() : [],
  };
}
/** One marked read of the account; the reader adds each funding instrument or campaign to create under, or each entity. */
export function xEntityBatchSnapshots(p: CompiledRequest): Read[] {
  return [read(p, '', {}, stateOf(p))];
}
export function isXEntityBatchRead(p: CompiledRequest): p is Read {
  return p.gateway === gateway && !!(p as Read).xEntityBatchState;
}
const notFound = (e: unknown) => e instanceof MirrorError && e.code === 'UPSTREAM_ERROR' && e.status === 404;
// X states these per read; they change without an advertiser edit (X's review table).
const view = (row: JsonObject): JsonObject =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !isReviewVolatile(xReviewVolatile, k)));
export async function readXEntityBatches(
  p: CompiledRequest,
  send: (p: CompiledRequest) => Promise<TransportResult>,
): Promise<TransportResult> {
  const s = (p as Read).xEntityBatchState;
  if (!s) return send(p);
  let requests = 0;
  const get = async (path: string, query: JsonObject = {}): Promise<JsonObject | null> => {
    if (++requests > 2 * maxItems + 1) unverified('Batch reads exceeded their bound.');
    let r: TransportResult;
    try {
      r = await send(read(p, path, query));
    } catch (e) {
      if (notFound(e)) return null;
      throw e;
    }
    const d = r.data;
    if (r.status !== 200 || !object(d) || (Array.isArray(d.errors) && d.errors.length) || !object(d.data))
      unverified('X returned a failed or unrecognized read of ' + (path || 'the account') + '.');
    return d.data as JsonObject;
  };
  const entity = async (id: string): Promise<JsonObject> => {
    const row = await get('/' + s.kind + '/' + id, s.verify ? {with_deleted: true} : {});
    if (!row) return {present: false, id};
    if (String(row.id) !== id)
      fail('STATE_TARGET_MISMATCH', 'X returned another ' + noun[s.kind] + ' for ' + id + '.', {id}, 409);
    return {...view(row), present: row.deleted !== true};
  };
  const entities: JsonObject = {};
  if (s.verify) {
    for (const id of s.ids) entities['e' + id] = await entity(id);
    return {status: 200, headers: {}, data: {entities}};
  }
  const account = s.single ? null : await get('');
  if (!s.single && (!account || String(account.id) !== p.accountId))
    unverified('X did not return the selected account.');
  const parents: JsonObject = {};
  // r25-m13-x-linkedin (the lead's item 3): X documents `with_draft` (default false) for the campaign list and says nothing of drafts on this read by ID,
  // so a campaign this read does not find is asked for once more with it: a DRAFT campaign, which serves nothing, is then found whichever way the read
  // treats drafts. A failure of that second read keeps the first answer (not found), so the review is never worse off than it was.
  const campaign = async (path: string) => {
    const row = await get(path);
    return row ?? (await get(path, {with_draft: true}).catch(() => null));
  };
  for (const id of s.parents) {
    const path = (s.kind === 'campaigns' ? '/funding_instruments/' : '/campaigns/') + id,
      row = s.kind === 'campaigns' ? await get(path) : await campaign(path);
    if (!row) {
      parents['p' + id] = {present: false, id};
      continue;
    }
    if (String(row.id) !== id)
      fail(
        'STATE_TARGET_MISMATCH',
        'X returned another ' + (s.kind === 'campaigns' ? 'funding instrument' : 'campaign') + ' for ' + id + '.',
        {id},
        409,
      );
    // A funding instrument keeps only what decides whether it can fund: no description or credit amounts.
    parents['p' + id] =
      s.kind === 'campaigns'
        ? {
            present: row.deleted !== true,
            id,
            account_id: row.account_id ?? null,
            entity_status: row.entity_status ?? null,
            able_to_fund: row.able_to_fund ?? null,
            reasons_not_able_to_fund: row.reasons_not_able_to_fund ?? [],
            currency: row.currency ?? null,
            type: row.type ?? null,
            start_time: row.start_time ?? null,
            end_time: row.end_time ?? null,
          }
        : {...view(row), present: row.deleted !== true};
  }
  for (const id of s.ids) entities['e' + id] = await entity(id);
  return {
    status: 200,
    headers: {},
    data: {
      ...(account
        ? {
            account: {
              id: String(account.id),
              approval_status: account.approval_status ?? null,
              deleted: account.deleted ?? null,
            },
          }
        : {}),
      parents,
      entities,
    },
  };
}
export function validateXEntityBatchState(p: CompiledRequest, r: TransportResult): void {
  const s = (p as Read).xEntityBatchState,
    d = r.data;
  if (
    !s ||
    r.status !== 200 ||
    !object(d) ||
    !object(d.entities) ||
    s.ids.some(id => !object((d.entities as JsonObject)['e' + id])) ||
    (!s.verify &&
      ((!s.single && !object(d.account)) ||
        !object(d.parents) ||
        s.parents.some(id => !object((d.parents as JsonObject)['p' + id]))))
  )
    unverified('Missing verified campaign or line item state.');
}
/**
 * What a create needs of each parent it is made under, from the marked read: a campaign's funding instrument, a line item's campaign. It is present, it is the
 * selected account's, and an instrument can fund (`able_to_fund`, never its status: X keeps ended instruments listed as ACTIVE). Shared by a batch of creates and,
 * since r25-auto-finish (item 6), by the one create of a campaign (`xCampaignCreatePrerequisites`).
 */
function assertParents(p: CompiledRequest, kind: Kind, ids: string[], parents: JsonObject): void {
  for (const id of ids) {
    const e = parents['p' + id],
      what = kind === 'campaigns' ? 'Funding instrument ' : 'Campaign ';
    if (!object(e) || e.present !== true)
      fail('STATE_NOT_FOUND', what + id + ' was not found in the selected account.', {id}, 404);
    if (e.account_id !== undefined && e.account_id !== null && e.account_id !== p.accountId)
      fail('RESOURCE_SCOPE_REQUIRED', what + id + ' belongs to another account.', {id}, 403);
    if (kind === 'campaigns' && e.able_to_fund !== true)
      invalid(
        'Funding instrument ' +
          id +
          ' cannot fund campaigns' +
          (Array.isArray(e.reasons_not_able_to_fund) && e.reasons_not_able_to_fund.length
            ? ' (' + e.reasons_not_able_to_fund.join(', ') + ')'
            : '') +
          '.',
      );
  }
}
export function xEntityBatchPrerequisites(p: CompiledRequest, states: unknown[]): void {
  const kind = xEntityBatchKind(p);
  if (!kind) return;
  const s = states[0];
  if (!object(s) || !object(s.account) || !object(s.parents) || !object(s.entities))
    unverified('Missing verified campaign or line item state.');
  if (s.account.deleted === true) invalid('The selected account is deleted.');
  const op = opOf(p),
    label = noun[kind].charAt(0).toUpperCase() + noun[kind].slice(1) + ' ';
  if (op === 'Create') {
    assertParents(p, kind, stateOf(p).parents, s.parents as JsonObject);
    // An ACTIVE line item serves as soon as it is created unless its campaign reads PAUSED: the campaign's status is read for it and judged by the
    // paused-parent rule (src/paused-parents.ts, the review's own check after this one; r25-m13-x-linkedin replaced this file's copy of it).
    return;
  }
  operations(p).forEach((o, i) => {
    const id = String(o.params[idKey[kind]]),
      e = (s.entities as JsonObject)['e' + id];
    if (!object(e) || e.present !== true)
      fail('STATE_NOT_FOUND', label + id + ' was not found in the selected account (or is deleted).', {id}, 404);
    if (e.account_id !== undefined && e.account_id !== null && e.account_id !== p.accountId)
      fail('RESOURCE_SCOPE_REQUIRED', label + id + ' belongs to another account.', {id}, 403);
    if (op === 'Delete') return;
    const changes = Object.keys(o.params).filter(k => k !== idKey[kind]);
    if (changes.every(k => same(k, o.params[k], e[k])))
      invalid(label + id + ' already has these values; nothing would change.');
    checkItem(
      {
        daily_budget_amount_local_micro: o.params.daily_budget_amount_local_micro ?? e.daily_budget_amount_local_micro,
        total_budget_amount_local_micro: o.params.total_budget_amount_local_micro ?? e.total_budget_amount_local_micro,
        bid_strategy: o.params.bid_strategy ?? e.bid_strategy,
        bid_amount_local_micro: o.params.bid_amount_local_micro,
        start_time: o.params.start_time ?? e.start_time,
        end_time: o.params.end_time ?? e.end_time,
      },
      'operation ' + i + ' (' + noun[kind] + ' ' + id + ')',
    );
  });
}
// ---- The one create of a campaign (r25-auto-finish, item 6) ---------------------------------------------------------------------------
// A campaign made by the single route is made under a funding instrument just as a batch's Create is, and its review proves the instrument the way the batch's
// does: the marked read of the batch (the account, and the instrument kept to what decides whether it can fund: never a description, limit or amount), at
// prepare and again at execute, and the same check of it. So an instrument that X no longer offers, one of another account, or one that cannot fund, a stored
// attachment or a typed one, is refused before anything is sent.
const campaignRoute = /^\/12\/accounts\/([a-z0-9]{1,32})\/campaigns$/;
/** Whether the request is the one create of a campaign (`POST /12/accounts/{account_id}/campaigns`; its fields travel as the body, as a reviewed write takes no query). */
export function xCampaignCreate(p: CompiledRequest): boolean {
  return (
    p.gateway === gateway &&
    p.method === 'POST' &&
    !p.specialTransport &&
    (p.origin === undefined || p.origin === origin) &&
    campaignRoute.test(p.path)
  );
}
const lineItemRoute = /^\/12\/accounts\/([a-z0-9]{1,32})\/line_items$/;
/**
 * The campaign the one create of a line item names (POST /12/accounts/{account_id}/line_items), as an X ID, and whether it starts ACTIVE; undefined for any
 * other request. A line item that starts PAUSED reads its campaign too since r25-live63-fixes: the paused-parent cover answers for it as for an ACTIVE one.
 */
function xLineItemCreate(p: CompiledRequest): {campaign: string | undefined; active: boolean} | undefined {
  if (
    p.gateway !== gateway ||
    p.method !== 'POST' ||
    p.specialTransport ||
    !lineItemRoute.test(p.path) ||
    !object(p.body)
  )
    return undefined;
  const id = p.body.campaign_id;
  return {
    campaign: typeof id === 'string' && native.test(id) ? id : undefined,
    active: p.body.entity_status === 'ACTIVE',
  };
}
/** The funding instrument the one create of a campaign names, as an X ID; undefined for any other request and for a create that names none. */
export function xCampaignCreateInstrument(p: CompiledRequest): string | undefined {
  if (!xCampaignCreate(p) || !object(p.body)) return undefined;
  const id = p.body.funding_instrument_id;
  return typeof id === 'string' && native.test(id) ? id : undefined;
}
/**
 * The shape rule of that create for its instrument: a value that is present (anything but undefined) and is no X ID is refused as a batch's is (`checkValue`),
 * before anything is read. It can be neither filled (it is not undefined) nor proved (it names no instrument), so it would otherwise reach X unread.
 */
export function assertXCampaignCreate(p: CompiledRequest): void {
  if (xCampaignCreate(p) && object(p.body) && p.body.funding_instrument_id !== undefined)
    checkValue('funding_instrument_id', p.body.funding_instrument_id);
}
/**
 * The review's reads of that create: the account as every create reads it (kept to its identity, as before), and the batch's marked read of the instrument. The
 * account is not read twice: the marked read of a single create (`single`) reads the instrument alone, so a change of the account is still one named field.
 */
export function xCampaignCreateSnapshots(p: CompiledRequest, base: StateReadBuilder): CompiledRequest[] | undefined {
  // The one create of a line item reads the campaign it names, as a batch's Create does (r25-snap-shapes item 4), whatever its own status (r25-live63-fixes).
  const line = xLineItemCreate(p);
  if (line?.campaign !== undefined)
    return [
      {...base('/12/accounts/' + p.accountId), stateRole: 'account'},
      read(
        p,
        '/campaigns/' + line.campaign,
        {},
        {kind: 'line_items', op: 'Create', ids: [], parents: [line.campaign], single: true},
      ),
    ];
  const id = xCampaignCreateInstrument(p);
  if (id === undefined) return undefined;
  return [
    {...base('/12/accounts/' + p.accountId), stateRole: 'account'},
    read(p, '/funding_instruments/' + id, {}, {kind: 'campaigns', op: 'Create', ids: [], parents: [id], single: true}),
  ];
}
/** The batch's check of the instrument, of the create that names one; nothing for any other request. */
export function xCampaignCreatePrerequisites(p: CompiledRequest, states: unknown[]): void {
  const line = xLineItemCreate(p);
  if (line) {
    // The campaign's status is judged by the paused-parent rule (src/paused-parents.ts), which the review asks after this; a campaign it names that is no X ID is unread there.
    // Only an ACTIVE line item is refused for a campaign that is not there (as before): one that starts PAUSED is read for the cover alone and stays uncovered.
    if (line.active && line.campaign !== undefined) {
      const s = states.find(v => object(v) && object(v.parents));
      assertParents(p, 'line_items', [line.campaign], object(s) && object(s.parents) ? s.parents : {});
    }
    return;
  }
  const id = xCampaignCreateInstrument(p);
  if (id === undefined) return;
  const s = states.find(v => object(v) && object(v.parents));
  if (!object(s) || !object(s.parents)) unverified('Missing verified funding instrument state.');
  assertParents(p, 'campaigns', [id], s.parents as JsonObject);
}

// ---- goal and primary_web_event_tag are the batch's (r25-m13-x-linkedin, L4-09 a) -----------------------------------------------------------
const lineItemUpdateRoute = /^\/12\/accounts\/([a-z0-9]{1,32})\/line_items\/([a-z0-9]{1,32})$/,
  batchOnly = ['goal', 'primary_web_event_tag'],
  batchLineItems = 'x_batch_accounts_account_id_line_items_post';
/**
 * The one create (`POST /12/accounts/{account_id}/line_items`) and the one update (`PUT .../line_items/{line_item_id}`) of a line item do not carry `goal` and
 * `primary_web_event_tag` (the owner's trap, lane L4 audit L4-09: X is reported to drop them on the single routes, unproven in the repo). The batch family
 * carries them, and one operation is reviewed and read back as twenty are. The refusal names that call with its exact shape; `suggested_request` is the call
 * itself when every field of the request is one the batch operation takes (its Update has `goal` but no `primary_web_event_tag`, which only a Create sets).
 */
export function assertXSingleLineItemRoute(p: CompiledRequest): void {
  const body = p.body;
  if (p.gateway !== gateway || p.specialTransport || (p.origin !== undefined && p.origin !== origin) || !object(body))
    return;
  const create = p.method === 'POST' && lineItemRoute.test(p.path),
    id = p.method === 'PUT' ? lineItemUpdateRoute.exec(p.path)?.[2] : undefined;
  if (!create && id === undefined) return;
  // An update names its line item in the path and, as a request, in its body too (line_item_id); the batch's Update names it in its params.
  const params: JsonObject = Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'line_item_id')),
    fields = batchOnly.filter(k => params[k] !== undefined);
  if (!fields.length) return;
  const op = create ? 'Create' : 'Update',
    unfit = Object.keys(params).filter(k => !allowed.line_items[op].includes(k)),
    shape = '[{"operation_type":"' + op + '","params":{' + (create ? '' : '"line_item_id":"' + id + '",') + '...}}]';
  fail(
    'UNSUPPORTED_PARAMETER',
    fields.join(' and ') +
      (fields.length > 1 ? ' are' : ' is') +
      ' set through ' +
      batchLineItems +
      ', not through the single line item ' +
      op.toLowerCase() +
      '.',
    {
      field: fields[0]!,
      parameter: fields[0]!,
      fields,
      next_action:
        'Call ' +
        batchLineItems +
        ' with account_id and the payload ' +
        shape +
        ', where params are the fields of this request' +
        (unfit.length
          ? ' that the batch ' +
            op +
            ' takes; it does not take ' +
            unfit.join(', ') +
            (unfit.includes('primary_web_event_tag')
              ? ' (primary_web_event_tag is set when a line item is created, by a Create operation)'
              : '')
          : ' (suggested_request has it filled in)') +
        '.',
      ...(unfit.length
        ? {}
        : {
            suggested_request: {
              action: batchLineItems,
              account_id: p.accountId,
              payload: [{operation_type: op, params: create ? params : {line_item_id: id!, ...params}}],
            },
          }),
    },
  );
}

type Amount = {path: string; key: string; amount: number; decimal: string};
/** Each new budget is compared with its own entity's current budget under the owner spending policy; a create has none. */
export function xEntityBatchPolicyAmounts(p: CompiledRequest, before: unknown) {
  const kind = xEntityBatchKind(p);
  if (!kind || !operations(p).length) return;
  const op = opOf(p),
    first = Array.isArray(before) ? before[0] : undefined,
    entities: JsonObject = object(first) && object(first.entities) ? first.entities : {};
  const amounts: Amount[] = [],
    old: Amount[] = [];
  operations(p).forEach((o, i) => {
    const who = op === 'Create' ? 'new' + i : String(o.params[idKey[kind]]);
    for (const f of budgets) {
      const v = o.params[f];
      if (typeof v !== 'number') continue;
      const path = '/' + i + '/params/' + f,
        key = noun[kind] + ':' + who + ':' + f;
      amounts.push({path, key, amount: v, decimal: String(v)});
      const e = entities['e' + who],
        c = op === 'Update' && object(e) ? e[f] : undefined;
      if (typeof c === 'number' && Number.isFinite(c)) old.push({path, key, amount: c, decimal: String(c)});
    }
  });
  return {creating: op === 'Create', amounts, old};
}
export function xEntityBatchImpact(p: CompiledRequest, state: unknown[]): JsonObject | undefined {
  const kind = xEntityBatchKind(p);
  if (!kind || !operations(p).length) return;
  const op = opOf(p),
    ops = operations(p),
    first = state[0],
    s: JsonObject = object(first) ? first : {},
    entities: JsonObject = object(s.entities) ? s.entities : {};
  const items = ops.map((o, i) => {
    if (op === 'Create')
      return {
        item: i,
        name: o.params.name ?? null,
        [parentKey[kind]]: o.params[parentKey[kind]],
        fields: Object.keys(o.params),
      };
    const id = String(o.params[idKey[kind]]),
      e = entities['e' + id],
      current = object(e) ? e : {};
    return {
      id,
      name: current.name ?? null,
      entity_status: current.entity_status ?? null,
      ...(op === 'Update'
        ? {
            changes: Object.fromEntries(
              Object.keys(o.params)
                .filter(k => k !== idKey[kind])
                .map(k => [k, {from: current[k] ?? null, to: o.params[k]}]),
            ),
          }
        : {}),
    };
  });
  // r25-m13-x-linkedin (L4-10): ACTIVE line items under campaigns the review reads PAUSED or DRAFT (the paused-parent rule's reading of the batch) serve nothing.
  const activeCreated = op === 'Create' && ops.some(o => o.params.entity_status === 'ACTIVE'),
    covered = activeCreated && pausedParentCover(p, state),
    activeLines = activeCreated && !covered;
  const serving =
    op === 'Delete'
      ? items.some(r => (r as JsonObject).entity_status === 'ACTIVE')
      : op === 'Update' &&
        ops.some(o => Object.keys(o.params).some(k => ![idKey[kind], 'name', 'purchase_order_number'].includes(k)));
  return {
    provider: 'x',
    scope: kind,
    operation: op.toLowerCase() + '_batch',
    items,
    may_affect_serving: serving || activeLines,
    effect:
      op === 'Create'
        ? activeLines
          ? 'Creates ' +
            ops.length +
            ' ' +
            noun[kind] +
            '(s) in one batch; those created ACTIVE serve at once, so execute needs spend_change_confirmed.'
          : covered
            ? 'Creates ' +
              ops.length +
              ' ' +
              noun[kind] +
              '(s) in one batch; those created ACTIVE sit under campaigns the review reads PAUSED or DRAFT, so none serves until a reviewed update enables its campaign.'
            : 'Creates ' +
              ops.length +
              ' paused ' +
              noun[kind] +
              '(s) in one batch; none serves until a reviewed update activates it.'
        : op === 'Update'
          ? 'Changes ' +
            ops.length +
            ' ' +
            noun[kind] +
            '(s) in one batch; budget, bid, schedule and status changes apply at once to what serves.'
          : 'Deletes ' +
            ops.length +
            ' ' +
            noun[kind] +
            '(s) in one batch; X cannot restore a deleted ' +
            noun[kind] +
            '.',
    limits:
      '1–' +
      maxItems +
      ' operations of one type per review (an AMCP bound; X accepts 40); X applies all of them or none.',
    verification:
      'Reads each ' +
      noun[kind] +
      ' again' +
      (op === 'Delete' ? ' and expects it deleted or gone.' : ' and compares the fields sent.'),
    source: 'https://docs.x.com/x-ads-api/campaign-management/reference',
  };
}
/**
 * Success is every item back in order, without request or item errors; anything else is a failure never resubmitted. X does
 * not document an operation_errors list on success, so any non-empty one fails, as the generic outcome check also decides.
 */
export function xEntityBatchOutcome(p: CompiledRequest, r: TransportResult): boolean {
  const kind = xEntityBatchKind(p)!,
    op = opOf(p),
    ops = operations(p),
    d = r.data;
  if (
    r.status < 200 ||
    r.status >= 300 ||
    !object(d) ||
    (d.error !== undefined && d.error !== null) ||
    (d.errors !== undefined && (!Array.isArray(d.errors) || d.errors.length > 0)) ||
    (d.operation_errors !== undefined &&
      d.operation_errors !== null &&
      !(Array.isArray(d.operation_errors) && !d.operation_errors.length)) ||
    !Array.isArray(d.data) ||
    d.data.length !== ops.length
  )
    return false;
  const seen = new Set<string>();
  return ops.every((o, i) => {
    const row = (d.data as unknown[])[i];
    if (!object(row) || typeof row.id !== 'string' || !native.test(row.id) || seen.has(row.id)) return false;
    seen.add(row.id);
    if (op === 'Create') return row.deleted !== true && row.entity_status === (o.params.entity_status ?? 'PAUSED');
    return row.id === o.params[idKey[kind]] && (op === 'Delete' ? row.deleted === true : row.deleted !== true);
  });
}
export function xEntityBatchVerification(
  p: CompiledRequest,
  result: JsonObject,
): {read: CompiledRequest; expected: JsonObject; id: string}[] {
  const kind = xEntityBatchKind(p)!,
    op = opOf(p),
    ops = operations(p),
    rows = object(result.data) ? result.data.data : undefined;
  const ids = ops.map((o, i) =>
    op === 'Create'
      ? Array.isArray(rows) && object(rows[i])
        ? String(rows[i].id)
        : ''
      : String(o.params[idKey[kind]]),
  );
  if (ids.some(id => !native.test(id)))
    fail('VERIFICATION_UNSUPPORTED', 'The batch receipt does not name every new ' + noun[kind] + '.');
  const entities: JsonObject = {};
  ops.forEach((o, i) => {
    if (op === 'Delete') {
      entities['e' + ids[i]] = {present: false};
      return;
    }
    const want: JsonObject = {present: true};
    for (const [k, v] of Object.entries(o.params)) if (k !== idKey[kind] || op === 'Create') want[k] = norm(k, v);
    entities['e' + ids[i]] = want;
  });
  return [
    {
      read: read(p, '', {}, {kind, op, ids, parents: [], verify: true}),
      expected: {entities},
      id: (kind === 'campaigns' ? 'campaigns ' : 'line items ') + ids.join(', '),
    },
  ];
}
export function xEntityBatchObserved(_read: CompiledRequest, data: JsonObject): JsonObject {
  const entities: JsonObject = {};
  for (const [k, e] of Object.entries(object(data.entities) ? data.entities : {}))
    entities[k] = object(e)
      ? Object.fromEntries(Object.entries(e).map(([f, v]) => [f, f === 'present' ? v : norm(f, v)]))
      : {present: false};
  return {entities};
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const xEntityBatchFamily: ReviewedFamily = defineFamily({
  name: 'x_entity_batches',
  files: ['src/x-entity-batches.ts', ['tests/x-entity-batches.test.mjs']],
  kind: xEntityBatchKind,
  operation: xEntityBatchOperation,
  assert: assertXEntityBatch,
  snapshots: xEntityBatchSnapshots,
  isRead: isXEntityBatchRead,
  reader: readXEntityBatches,
  validateState: validateXEntityBatchState,
  prerequisites: xEntityBatchPrerequisites,
  impact: xEntityBatchImpact,
  outcome: xEntityBatchOutcome,
  verification: xEntityBatchVerification,
  observed: xEntityBatchObserved,
  destructive: xEntityBatchDeletes,
  policyAmounts: xEntityBatchPolicyAmounts,
});
