import {assertNoMethodOverride} from './write-common.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {defineFamily, familyErrors, fail as kitFail, type ReasonFirstRefusal} from './family-kit.js';
import {googleJson, assertGoogleAdsScope} from './google-contracts.js';
import {
  readGoogleConversionGraph,
  googleConversionGoalSnapshots,
  goalGraphCampaigns,
  outsideGoalGraphDisclosure,
  unrecognizedRow,
  unrecognizedRowChecks,
  unrecognizedRowsDisclosure,
  unnamedRowMessage,
} from './google-conversion-goals.js';
import {stable, sha256} from './security.js';
import type {CompiledRequest, JsonObject} from './types.js';
import type {TransportResult} from './transport.js';
import {violationSet} from './violation-set.js';

type Send = (p: CompiledRequest) => Promise<TransportResult>;
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const fail: ReasonFirstRefusal = familyErrors('INVALID_CONVERSION_ACTION', {CONVERSION_ACTION_STATE_UNVERIFIED: 502});
const incomplete = (message: string): never => fail(message, 'CONVERSION_ACTION_STATE_UNVERIFIED');
const only = (v: JsonObject, fields: string[]) => {
  if (Object.keys(v).some(k => !fields.includes(k)))
    fail('An immutable, output-only or unqualified conversion-action field was supplied.');
};
const account = (p: CompiledRequest) => {
  const id = p.accountId?.replaceAll('-', '');
  if (!id || !/[1-9]/.test(id) || !/^\d+$/.test(id) || p.path.split('/')[3] !== id)
    fail('Select the exact conversion customer.');
  return id!;
};
const resource = (p: CompiledRequest, v: unknown) => {
  if (typeof v !== 'string' || !new RegExp('^customers/' + account(p) + '/conversionActions/[1-9][0-9]*$').test(v))
    fail('Use an exact conversion action owned by the selected customer.');
  return v as string;
};
const named = (v: unknown): v is string =>
  typeof v === 'string' &&
  v === v.trim() &&
  v.length > 0 &&
  Buffer.byteLength(v, 'utf8') <= 100 &&
  !/[\u0000-\u001f\ud800-\udfff]/u.test(v);
export const googleConversionActionTypes = [
  'WEBPAGE',
  'CLICK_TO_CALL',
  'AD_CALL',
  'WEBSITE_CALL',
  'UPLOAD_CLICKS',
  'UPLOAD_CALLS',
];
export const googleConversionActionCategories = [
  'DEFAULT',
  'PAGE_VIEW',
  'PURCHASE',
  'SIGNUP',
  'DOWNLOAD',
  'ADD_TO_CART',
  'BEGIN_CHECKOUT',
  'SUBSCRIBE_PAID',
  'PHONE_CALL_LEAD',
  'IMPORTED_LEAD',
  'SUBMIT_LEAD_FORM',
  'BOOK_APPOINTMENT',
  'REQUEST_QUOTE',
  'GET_DIRECTIONS',
  'OUTBOUND_CLICK',
  'CONTACT',
  'ENGAGEMENT',
  'STORE_VISIT',
  'STORE_SALE',
  'QUALIFIED_LEAD',
  'CONVERTED_LEAD',
  'YOUTUBE_FOLLOW_ON_VIEWS',
];
const attribution = ['GOOGLE_ADS_LAST_CLICK', 'GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN'];
const nested: Record<string, string[]> = {
  valueSettings: ['defaultValue', 'defaultCurrencyCode', 'alwaysUseDefaultValue'],
  attributionModelSettings: ['attributionModel'],
};
const mutable = [
  'name',
  'category',
  'primaryForGoal',
  'countingType',
  'clickThroughLookbackWindowDays',
  'viewThroughLookbackWindowDays',
  'phoneCallDurationSeconds',
  ...Object.keys(nested),
];
const calls = (type: string) => type === 'AD_CALL' || type === 'WEBSITE_CALL';
/**
 * What a CALLER may send: an exact decimal integer inside AMCP's qualified range (r25-google-rmf-fixes-2, 2026-12-10). A row Google returned is never
 * judged by it: `returnedWhole` below. The pinned v25 document gives a range for only one of the three fields, phoneCallDurationSeconds ("The value
 * must be between 0 and 10000, inclusive", the range AMCP has); for the click-through and view-through windows it says only "The maximum number of
 * days ...", so the ranges below are AMCP's qualification of what it will send, and not a rule of Google's that a returned row could break.
 * The owner approved the click-through range on 2026-12-10 from Google Ads Help "About conversion windows" (https://support.google.com/google-ads/answer/3123169,
 * read 2026-12-10): a click-through window is "anywhere from 1 to 30, 60, or 90 days ... depending on the conversion source" and a view-through window "1 to 30
 * days". A caller's click-through window of 1 to 90 days is sent for every qualified type, and Google's validate-only check at prepare judges the limit of the
 * source; the view-through window stays 1 to 30.
 */
function integer(v: unknown, min: number, max: number): string {
  if (!((typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v))))
    fail('Use exact decimal integers for day windows and call duration.');
  const n = BigInt(v as string | number);
  if (n < BigInt(min) || n > BigInt(max)) fail('The conversion window or call duration exceeds this qualified range.');
  return String(n);
}
/**
 * A window or call duration of a row Google returned (r25-google-rmf-fixes-2, 2026-12-10): the value as Google returned it. A whole number is written
 * as the decimal it is, as before, so what a caller sent as 20 and Google answers as "20" compare equal in the read-back; any other value, and any value
 * outside the ranges AMCP qualifies for a caller, stays exactly as returned, because the review never changes it and `integer` judges what a caller
 * may send, not what Google holds. A request that sets the field is judged as caller input, by `shape` and `typeRules`, as before.
 */
const returnedWhole = (v: unknown): unknown =>
  (typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0)
    ? String(BigInt(v as string | number))
    : v;
export function googleConversionActionKind(p: CompiledRequest): boolean {
  return (
    p.gateway === 'google_ads_native_action' &&
    p.method === 'POST' &&
    !p.specialTransport &&
    (!p.origin || p.origin === 'https://googleads.googleapis.com') &&
    /^\/v\d+\/customers\/\d+\/conversionActions:mutate$/.test(p.path)
  );
}
type RuleSet = ReturnType<typeof violationSet>;
/** Runs one rule into the set when there is one (every rule of the row is then judged), or directly, so the first broken rule is refused. */
const rule = (set: RuleSet | undefined, field: string, check: () => void): boolean => {
  if (set) return set.rule(field, check);
  check();
  return true;
};
/** One row's rules, all at once (r25-violations-waves-2a): a rule that reads another field's value runs only when that field's own rule held. */
function shape(row: JsonObject, creating: boolean, set: RuleSet, at: string) {
  rule(set, at, () => only(row, [...mutable, ...(creating ? ['type', 'status'] : ['resourceName'])]));
  rule(set, at + '.name', () => {
    if (row.name !== undefined && !named(row.name)) fail('Conversion names need 1–100 UTF-8 bytes, already trimmed.');
  });
  rule(set, at + '.category', () => {
    if (row.category !== undefined && !googleConversionActionCategories.includes(row.category))
      fail('Choose an explicit native conversion category.');
  });
  rule(set, at + '.primaryForGoal', () => {
    if (row.primaryForGoal !== undefined && typeof row.primaryForGoal !== 'boolean')
      fail('primaryForGoal must be an explicit boolean.');
  });
  rule(set, at + '.countingType', () => {
    if (row.countingType !== undefined && !['ONE_PER_CLICK', 'MANY_PER_CLICK'].includes(row.countingType))
      fail('Choose ONE_PER_CLICK or MANY_PER_CLICK.');
  });
  const windows: string[] = [];
  for (const field of ['clickThroughLookbackWindowDays', 'viewThroughLookbackWindowDays', 'phoneCallDurationSeconds'])
    if (row[field] !== undefined) {
      const held = rule(set, at + '.' + field, () =>
        integer(
          row[field],
          field === 'phoneCallDurationSeconds' ? 0 : 1,
          field === 'phoneCallDurationSeconds' ? 10000 : field === 'clickThroughLookbackWindowDays' ? 90 : 30,
        ),
      );
      if (!held) windows.push(field);
    }
  const leaves: Record<string, boolean> = {};
  for (const [parent, fields] of Object.entries(nested))
    if (row[parent] !== undefined) {
      leaves[parent] = rule(set, at + '.' + parent, () => {
        if (!object(row[parent]) || !Object.keys(row[parent]).length) fail('Use explicit mutable nested leaves.');
        only(row[parent], fields);
      });
    }
  if (row.valueSettings && leaves.valueSettings !== false) {
    const v = row.valueSettings;
    rule(set, at + '.valueSettings.defaultValue', () => {
      if (
        v.defaultValue !== undefined &&
        (typeof v.defaultValue !== 'number' ||
          !Number.isFinite(v.defaultValue) ||
          v.defaultValue < 0 ||
          v.defaultValue > 1e12)
      )
        fail('Conversion values are nonnegative currency units, not micros (local limit 1e12).');
    });
    rule(set, at + '.valueSettings.defaultCurrencyCode', () => {
      if (
        v.defaultCurrencyCode !== undefined &&
        (typeof v.defaultCurrencyCode !== 'string' || !/^[A-Z]{3}$/.test(v.defaultCurrencyCode))
      )
        fail('Specify a three-letter uppercase conversion currency.');
    });
    rule(set, at + '.valueSettings.alwaysUseDefaultValue', () => {
      if (v.alwaysUseDefaultValue !== undefined && typeof v.alwaysUseDefaultValue !== 'boolean')
        fail('Choose whether to override event values explicitly.');
    });
  }
  if (row.attributionModelSettings && leaves.attributionModelSettings !== false)
    rule(set, at + '.attributionModelSettings', () => {
      if (!attribution.includes(row.attributionModelSettings.attributionModel))
        fail('Only Google last-click and data-driven attribution are qualified. Eligibility remains a provider check.');
    });
  if (creating) {
    const typed = rule(set, at + '.type', () => {
      if (!googleConversionActionTypes.includes(row.type) || row.status !== 'ENABLED')
        fail(
          'Choose a qualified manual conversion type and ENABLED status. Imported/app/system types require their separate setup workflow.',
        );
    });
    // The required list reads the type (call types need a duration), and a value setting that is not an object has no leaves to name.
    if (typed)
      rule(set, at, () => {
        const required = [
          'name',
          'category',
          'primaryForGoal',
          'countingType',
          'clickThroughLookbackWindowDays',
          'valueSettings',
          'attributionModelSettings',
          calls(row.type) ? 'phoneCallDurationSeconds' : 'viewThroughLookbackWindowDays',
        ];
        if (
          required.some(k => row[k] === undefined) ||
          (leaves.valueSettings !== false && nested.valueSettings!.some(k => row.valueSettings?.[k] === undefined))
        )
          fail(
            'Provide the complete business definition: primary/secondary, category, counting, attribution, windows, value/currency behavior and call duration where applicable.',
          );
      });
    if (typed) typeRules(row, row.type, set, at, windows);
  }
}
/**
 * The rules a type adds to what a CALLER sends. With `set` each is judged on its own; `skip` names windows whose own rule already refused them. They
 * judge a request's fields only (r25-google-rmf-fixes-2, 2026-12-10): a row Google returned is read as returned and compared with what the read-back
 * returns, and a request that does not set a field is never refused for the value an existing action holds.
 */
function typeRules(row: JsonObject, type: string, set?: RuleSet, at = 'row', skip: string[] = []) {
  rule(set, at + '.type', () => {
    if (!googleConversionActionTypes.includes(type))
      fail('This definition type needs a separately qualified provider workflow.');
  });
  if (calls(type)) {
    rule(set, at + '.viewThroughLookbackWindowDays', () => {
      if (row.viewThroughLookbackWindowDays !== undefined)
        fail('Google disallows view-through windows for AD_CALL and WEBSITE_CALL.');
    });
    rule(set, at + '.valueSettings.alwaysUseDefaultValue', () => {
      if (row.valueSettings?.alwaysUseDefaultValue === false)
        fail('Call-duration conversions require alwaysUseDefaultValue=true.');
    });
  } else
    rule(set, at + '.phoneCallDurationSeconds', () => {
      if (row.phoneCallDurationSeconds !== undefined)
        fail('Call duration is only qualified for AD_CALL and WEBSITE_CALL.');
    });
  // The click-through window has one range for every type (judged in `shape`), so a type adds no rule of its own to it.
  if (row.viewThroughLookbackWindowDays !== undefined && !skip.includes('viewThroughLookbackWindowDays'))
    rule(set, at + '.viewThroughLookbackWindowDays', () => integer(row.viewThroughLookbackWindowDays, 1, 30));
}
export function assertGoogleConversionAction(p: CompiledRequest) {
  if (!googleConversionActionKind(p)) return;
  account(p);
  // r25-violations-waves-2a: every broken rule at once; the envelope and the operation list are guards of the rules after them.
  const set = violationSet('INVALID_CONVERSION_ACTION');
  const body = googleJson(p.body);
  if (!set.rule('body', () => !object(body) && fail('Use a native mutation envelope.'))) return set.done();
  set.rule('body', () => only(body, ['operations', 'partialFailure', 'validateOnly', 'responseContentType']));
  set.rule('operations', () => {
    if (
      Object.keys(p.headers).length ||
      Object.keys(p.query).length ||
      !Array.isArray(body.operations) ||
      !body.operations.length ||
      body.operations.length > 25 ||
      (body.partialFailure !== undefined && body.partialFailure !== false) ||
      (body.validateOnly !== undefined && body.validateOnly !== false) ||
      (body.responseContentType !== undefined && body.responseContentType !== 'RESOURCE_NAME_ONLY')
    )
      fail('Review 1–25 atomic operations with resource-name receipts and no header/query overrides.');
  });
  // A list that is missing, empty or over the size limit is refused alone: its operations are not read.
  if (!Array.isArray(body.operations) || !body.operations.length || body.operations.length > 25) return set.done();
  const seen = new Set<string>();
  (body.operations as unknown[]).forEach((op, i) => {
    const at = 'operations[' + i + ']';
    if (!set.rule(at, () => !object(op) && fail('Use native operation objects.'))) return;
    const o = op as JsonObject;
    set.rule(at, () => only(o, ['create', 'update', 'remove', 'updateMask']));
    if (
      !set.rule(at, () => {
        if (['create', 'update', 'remove'].filter(k => o[k] !== undefined).length !== 1)
          fail('Select one create, update or remove per operation.');
      })
    )
      return;
    let key: string | undefined;
    if (o.create !== undefined || o.update !== undefined) {
      const row = o.create ?? o.update,
        where = at + (o.create !== undefined ? '.create' : '.update');
      if (!set.rule(where, () => !object(row) && fail('Create/update requires an object.'))) return;
      const r = row as JsonObject;
      // The mask reads the nested leaves of the row, so it is judged only when every rule of the row held.
      const before = set.found.length;
      shape(r, o.create !== undefined, set, where);
      const whole = set.found.length === before;
      // A create without a name, or with a refused one, has no name to repeat.
      if (o.create) key = r.name !== undefined && named(r.name) ? 'name:' + r.name : undefined;
      else key = take(set, where + '.resourceName', () => resource(p, r.resourceName));
      if (o.update && whole)
        set.rule(at + '.updateMask', () => {
          if (typeof o.updateMask !== 'string' || !o.updateMask) fail('Updates require an exact leaf field mask.');
          const mask = (o.updateMask as string).split(','),
            leaves = Object.keys(r)
              .filter(k => k !== 'resourceName')
              .flatMap(k => (nested[k] ? Object.keys(r[k]).map(f => k + '.' + f) : [k]));
          if (
            !leaves.length ||
            new Set(mask).size !== mask.length ||
            stable([...mask].sort()) !== stable(leaves.sort())
          )
            fail(
              'The native mask must match every explicit mutable leaf. Nulls, whole-object masks, wildcards and implicit clearing are unsupported.',
            );
        });
    } else key = take(set, at + '.remove', () => resource(p, o.remove));
    set.rule(at + '.updateMask', () => {
      if (!o.update && o.updateMask !== undefined) fail('Only updates accept masks.');
    });
    // The duplicate rule reads the key, which exists only when the target or the name held.
    if (key === undefined) return;
    const k = key;
    set.rule(at, () => {
      if (seen.has(k)) fail('A target or new name may occur only once per review.');
    });
    seen.add(k);
  });
  set.done();
}
function take<T>(set: RuleSet, field: string, fn: () => T): T | undefined {
  let out: T | undefined;
  return set.rule(field, () => {
    out = fn();
  })
    ? out
    : undefined;
}
function normalize(row: JsonObject): JsonObject {
  const out: JsonObject = {};
  for (const k of [
    'resourceName',
    'id',
    'name',
    'status',
    'type',
    'category',
    'origin',
    'ownerCustomer',
    'primaryForGoal',
    'countingType',
    'appId',
  ])
    if (row[k] !== undefined) out[k] = row[k];
  for (const k of ['clickThroughLookbackWindowDays', 'viewThroughLookbackWindowDays', 'phoneCallDurationSeconds'])
    if (row[k] !== undefined) out[k] = returnedWhole(row[k]);
  for (const [k, fields] of Object.entries(nested))
    if (object(row[k]))
      out[k] = Object.fromEntries(fields.filter(f => row[k][f] !== undefined).map(f => [f, row[k][f]]));
  return out;
}
function target(p: CompiledRequest, row: JsonObject | undefined): JsonObject {
  // A row Google returned with a type, category or origin this API version cannot name is never a target (r25-google-rmf-fixes,
  // 2026-12-10): a rule of the goal graph that names it, with its own remedy, and not a manual definition that is missing a field.
  if (row && unrecognizedRow('conversionActions', row))
    kitFail(
      'CONVERSION_ACTION_STATE_UNVERIFIED',
      unnamedRowMessage('conversionActions', row, 'a request that would edit or remove it is refused.'),
      {resource: row.resourceName, reason: 'goal_graph_rule'},
      502,
    );
  if (
    !row ||
    row.ownerCustomer !== 'customers/' + account(p) ||
    row.status !== 'ENABLED' ||
    !googleConversionActionTypes.includes(row.type) ||
    row.appId
  )
    incomplete('The target must be an enabled, client-owned manual conversion definition.');
  resource(p, row!.resourceName);
  if (
    String(row!.id) !== row!.resourceName.split('/').at(-1) ||
    !named(row!.name) ||
    typeof row!.primaryForGoal !== 'boolean' ||
    !googleConversionActionCategories.includes(row!.category) ||
    !['ONE_PER_CLICK', 'MANY_PER_CLICK'].includes(row!.countingType) ||
    !attribution.includes(row!.attributionModelSettings?.attributionModel) ||
    !object(row!.valueSettings) ||
    typeof row!.valueSettings.defaultValue !== 'number' ||
    !Number.isFinite(row!.valueSettings.defaultValue) ||
    row!.valueSettings.defaultValue < 0 ||
    !/^[A-Z]{3}$/.test(row!.valueSettings.defaultCurrencyCode) ||
    typeof row!.valueSettings.alwaysUseDefaultValue !== 'boolean' ||
    row!.clickThroughLookbackWindowDays === undefined ||
    (calls(row!.type) ? row!.phoneCallDurationSeconds === undefined : row!.viewThroughLookbackWindowDays === undefined)
  )
    incomplete('The complete native conversion identity and business settings are required.');
  return normalize(row!);
}
const pair = (r: JsonObject) => r.category + '/' + r.origin;
function desired(p: CompiledRequest, before: JsonObject, receipts?: JsonObject[]) {
  const definitions = structuredClone(before.conversionActions),
    touched = new Set<string>();
  for (const [i, op] of (googleJson(p.body).operations as JsonObject[]).entries()) {
    const id = op.remove ?? op.update?.resourceName ?? receipts?.[i]?.resourceName ?? 'new:' + i,
      old = op.create ? undefined : target(p, definitions[id]);
    if (op.remove) {
      if (
        Object.values(before.goals.customConversionGoals).some(
          (g: any) => g.status === 'ENABLED' && g.conversionActions.includes(id),
        )
      )
        fail('Detach this action from every enabled custom goal in separate reviewed changes before removal.');
      definitions[id] = {...old, status: 'REMOVED'};
    } else {
      const input = op.create ?? op.update;
      if (op.update) typeRules(input, old!.type);
      const row = {...old, ...input, resourceName: id};
      for (const k of Object.keys(nested)) if (input[k]) row[k] = {...old?.[k], ...input[k]};
      if (Object.entries(definitions).some(([key, value]: [string, any]) => key !== id && value.name === row.name))
        fail('Use a unique conversion name, including retained removed definitions.');
      if (op.update) {
        if (input.category !== undefined && input.category !== old!.category) {
          const wanted = pair(row);
          if (
            !Object.values(before.goals.customerConversionGoals).some((g: any) => pair(g) === wanted) ||
            // A campaign outside the goal graph has no campaign goal to ask for (r25-field2-google, G2).
            goalGraphCampaigns(before).some(
              c =>
                !Object.values(before.goals.campaignConversionGoals).some(
                  (g: any) => g.campaign === c && pair(g) === wanted,
                ),
            )
          )
            fail(
              'Before changing category, establish and review the destination standard goals. A new category needs a separately verified creation workflow.',
            );
        }
      }
      definitions[id] = normalize(row);
    }
    touched.add(id);
  }
  if (Object.keys(definitions).length > 2000) fail('Creation would exceed complete definition read-back capacity.');
  return {definitions, touched};
}
export const googleConversionActionSnapshots = googleConversionGoalSnapshots;
export async function readGoogleConversionActionState(p: CompiledRequest, send: Send): Promise<unknown[]> {
  const state = await readGoogleConversionGraph(p, send, true),
    // The campaigns Google keeps campaign goals for: a campaign outside the goal graph (a Smart campaign) is not asked for one
    // (r25-field2-google, G2).
    goalCampaigns = goalGraphCampaigns(state);
  for (const [id, row] of Object.entries(state.conversionActions) as [string, JsonObject][]) {
    state.conversionActions[id] = normalize(row);
    if (
      row.status === 'ENABLED' &&
      row.ownerCustomer === 'customers/' + account(p) &&
      googleConversionActionTypes.includes(row.type) &&
      // An action AMCP cannot name is not asked for the automatic goals of a category and origin it cannot name.
      !unrecognizedRow('conversionActions', row)
    ) {
      if (
        !Object.values(state.goals.customerConversionGoals).some((g: any) => pair(g) === pair(row)) ||
        goalCampaigns.some(
          c =>
            !Object.values(state.goals.campaignConversionGoals).some(
              (g: any) => g.campaign === c && pair(g) === pair(row),
            ),
        )
      )
        incomplete(
          'An existing conversion definition is missing its automatic customer or campaign goal. Read the complete current graph before preparing.',
        );
    }
  }
  desired(p, state);
  return [state];
}
export function googleConversionActionOutcome(p: CompiledRequest, result: TransportResult, before: unknown[]): boolean {
  const ops = googleJson(p.body).operations,
    d = result.data;
  if (
    result.status !== 200 ||
    !object(d) ||
    Object.keys(d).some(k => k !== 'results') ||
    !Array.isArray(d.results) ||
    d.results.length !== ops.length
  )
    return false;
  const seen = new Set<string>();
  return d.results.every((row: unknown, i: number) => {
    try {
      if (!object(row) || Object.keys(row).some(k => k !== 'resourceName')) return false;
      const name = resource(p, row.resourceName),
        op = ops[i];
      if (
        seen.has(name) ||
        (op.create && Object.hasOwn((before[0] as JsonObject).conversionActions, name)) ||
        (!op.create && name !== (op.remove ?? op.update.resourceName))
      )
        return false;
      seen.add(name);
      return true;
    } catch {
      return false;
    }
  });
}
function goalProjection(goals: JsonObject) {
  const out: JsonObject = {};
  for (const [kind, rows] of Object.entries(goals) as [string, JsonObject][]) {
    out[kind] = {};
    for (const row of Object.values(rows) as JsonObject[]) {
      const key =
        kind === 'customerConversionGoals'
          ? pair(row)
          : kind === 'campaignConversionGoals'
            ? row.campaign + '/' + pair(row)
            : row.resourceName;
      const value = {...row};
      delete value.resourceName;
      out[kind][key] = value;
    }
  }
  return out;
}
export async function verifyGoogleConversionAction(
  p: CompiledRequest,
  result: JsonObject,
  before: unknown[],
  send: Send,
) {
  const prior = before[0] as JsonObject,
    actual = await readGoogleConversionGraph(p, send, true),
    {definitions, touched} = desired(p, prior, result.data.results),
    checks: JsonObject[] = [];
  /**
   * One check: what the request set against what Google holds, by field; a check that differs in no field has one hash for both. On a CREATE
   * (`created`), a field the request did not set and Google returned is Google's own value (r25-google-rmf-fixes-3, the owner's live run RMF
   * C.65: Google fills phoneCallDurationSeconds 60 on a WEBPAGE definition): it is reported as `google_filled`, and is neither a difference nor
   * part of the observed hash. Every field the request set must still match exactly, and an update is never excused.
   */
  const add = (id: string, e: unknown, a: unknown, scope: string, created = false, extra: JsonObject = {}) => {
    const expected = (e ?? {}) as JsonObject,
      returned = (a ?? {}) as JsonObject,
      filled = created ? Object.entries(returned).filter(([k]) => !Object.hasOwn(expected, k)) : [],
      observed = Object.fromEntries(Object.entries(returned).filter(([k]) => !filled.some(([f]) => f === k))),
      fields = [...new Set([...Object.keys(expected), ...Object.keys(observed)])].filter(
        k => stable(expected[k]) !== stable(observed[k]),
      );
    checks.push({
      resource_id: id,
      status: fields.length ? 'inconclusive' : 'verified',
      verification_scope: scope,
      changed_fields: fields,
      expected_hash: sha256(stable(expected)),
      actual_hash: sha256(stable(observed)),
      ...(filled.length ? {google_filled: Object.fromEntries(filled)} : {}),
      ...extra,
    });
  };
  const goals = goalProjection(prior.goals),
    // The categories and origins this request introduces to the account: Google adds their standard goals itself.
    introduced = new Map<string, JsonObject>();
  for (const [i, op] of (googleJson(p.body).operations as JsonObject[]).entries()) {
    const id = result.data.results[i].resourceName,
      expected = definitions[id],
      observed = actual.conversionActions[id];
    if (op.remove) {
      add(id, {removed: true}, {removed: !observed || observed.status === 'REMOVED'}, 'conversion_definition');
      continue;
    }
    let value: JsonObject | undefined;
    try {
      value = target(p, observed);
    } catch {}
    if (op.create) {
      expected.id = id.split('/').at(-1);
      expected.ownerCustomer = 'customers/' + account(p);
      // The output-only origin is established by the exact owned native read,
      // never accepted from the caller or the mutation receipt.
      expected.origin = value?.origin;
      if (!value || !['WEBSITE', 'CALL_FROM_ADS'].includes(value.origin)) expected.origin = 'UNVERIFIED_MANUAL_ORIGIN';
      else {
        const key = pair(expected);
        if (!Object.values(prior.goals.customerConversionGoals).some((g: any) => pair(g) === key)) {
          // A category and origin the account has no goal for is new: Google adds its standard goals, with the biddability it chooses, and
          // they are judged below as that create's side effects (r25-google-rmf-fixes-3).
          introduced.set(key, {category: expected.category, origin: expected.origin});
        } else {
          // For one the account already has, the campaign goals it is missing are predicted as before. Google creates no campaign goal for a
          // campaign outside the goal graph, so none is expected for it; if Google adds one, the goal-graph check below differs and the
          // verification is inconclusive, never a silent pass (lead's decision D2, 2026-11-21).
          for (const campaign of goalGraphCampaigns(prior)) {
            const keyFor = campaign + '/' + key;
            if (!goals.campaignConversionGoals[keyFor])
              goals.campaignConversionGoals[keyFor] = {
                campaign,
                category: expected.category,
                origin: expected.origin,
                biddable: !Object.values(goals.campaignConversionGoals).some(
                  (g: any) => g.campaign === campaign && g.category === expected.category && g.biddable === false,
                ),
              };
          }
        }
      }
    }
    add(id, expected, value, 'conversion_definition', !!op.create);
  }
  // The standard goals Google adds for a category and origin a create introduced (r25-google-rmf-fixes-3, the owner's live run RMF C.65): the
  // account goal, and a campaign goal for the campaigns of the goal graph. They are that create's expected side effects, with the biddability
  // Google chose: each is reported by its resource, and is only checked to belong to that pair, and the account goal must exist. A row of any
  // other pair, a campaign goal of a campaign outside the goal graph and any other collection stay in the comparison below, which they fail.
  const observedGoals = goalProjection(actual.goals),
    customer = 'customers/' + account(p);
  for (const [key, {category, origin}] of introduced) {
    const report = (name: string, row: JsonObject | undefined, about: JsonObject) =>
      add(
        name,
        {category, origin},
        row && {category: row.category, origin: row.origin},
        'automatic_goal_of_the_created_pair',
        false,
        row ? {google_added: {...about, category: row.category, origin: row.origin, biddable: row.biddable}} : {},
      );
    const accountName = customer + '/customerConversionGoals/' + category + '~' + origin,
      accountGoal = actual.goals.customerConversionGoals[accountName];
    report(accountName, accountGoal, {kind: 'account_goal'});
    if (accountGoal) delete observedGoals.customerConversionGoals[key];
    for (const campaign of goalGraphCampaigns(prior).sort()) {
      const name = customer + '/campaignConversionGoals/' + campaign.split('/').at(-1) + '~' + category + '~' + origin,
        row = actual.goals.campaignConversionGoals[name];
      if (!row || Object.hasOwn(prior.goals.campaignConversionGoals, name)) continue;
      delete observedGoals.campaignConversionGoals[campaign + '/' + key];
      report(name, row, {kind: 'campaign_goal', campaign});
    }
  }
  add('goal_graph', goals, observedGoals, 'automatic_standard_goals_and_existing_membership');
  for (const collection of ['customer', 'campaigns', 'budgets', 'strategies'] as const)
    add(collection, prior[collection], actual[collection], 'unchanged_bidding_dependencies');
  const untouched = (rows: JsonObject) =>
    Object.fromEntries(
      Object.entries(rows)
        .filter(([id]) => !touched.has(id))
        .map(([id, v]) => [id, normalize(v as JsonObject)]),
    );
  add(
    'other_definitions',
    untouched(prior.conversionActions),
    untouched(actual.conversionActions),
    'unchanged_conversion_definitions',
  );
  // The rows AMCP cannot name are shown as they were read, by the code the goal family uses, and a row that changed or went is not a pass.
  checks.push(...unrecognizedRowChecks(prior, actual, normalize));
  return {status: checks.every(c => c.status === 'verified') ? 'verified' : 'inconclusive', checks};
}
export function googleConversionActionServing(p: CompiledRequest): boolean {
  return (
    googleConversionActionKind(p) &&
    googleJson(p.body).operations.some(
      (o: JsonObject) =>
        o.remove || o.create || Object.keys(o.update ?? {}).some(k => !['resourceName', 'name'].includes(k)),
    )
  );
}
export const googleConversionActionImpact = {
  provider: 'google_ads',
  scope: 'client_owned_conversion_definitions',
  may_affect_serving: true,
  effect:
    'Changes counting, attribution and values used by reporting and bidding. A primary action may affect current and future campaigns immediately. Custom goals can bid on secondary actions. Creation automatically adds the standard goals of a new category and origin, with the biddability Google chooses; campaign defaults also depend on existing goals for the same category.',
  units:
    'defaultValue uses the explicit conversion currency in whole currency units, not micros and not a campaign budget. Windows are days; call duration is seconds. No default business choices are inferred.',
  review:
    'The complete client goal, campaign, budget, portfolio and definition graph is frozen. Business-setting changes require spend confirmation and obey the owner activation policy; removal also obeys deletion policy. Rename-only operations do not change optimization.',
  limits:
    'Up to 25 atomic operations and 2000 definitions including removed history. Qualified manual types: WEBPAGE, CLICK_TO_CALL, AD_CALL, WEBSITE_CALL, UPLOAD_CLICKS and UPLOAD_CALLS. Own conversion customer with no current App campaigns; no manager sharing, imported GA4/app/system types, PII/event uploads, type changes or implicit masks. Qualified input windows: click-through 1–90 days for every qualified type (the check Google runs at prepare judges the limit of the conversion source: 30, 60 or 90); view-through 1–30. A window or call duration an existing definition holds is read as Google returned it, whatever its value: a request that does not set it never changes it, and is never refused for it. Provider eligibility and data-driven attribution approval remain native checks. A Smart campaign that has no campaign conversion goal and no goal configuration is outside the goal graph: it is listed in campaigns_outside_goal_graph, and no campaign goal is created or expected for it.',
  verification:
    'Checks the exact native definition and automatic goal creation while preserving existing dependencies. A field Google fills on a create that the request did not set is reported as google_filled, and the goals Google adds for a new category and origin are reported by resource with the biddability Google set. This does not install website tags, link call assets, enable offline upload access, ingest conversions or establish tracking accuracy.',
  recovery:
    'Keep the original review/key after partial, lost or inconclusive outcomes. Never automatically resubmit. Remove custom-goal membership before deletion; configure goal biddability in separately reviewed steps.',
};

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const googleConversionActionFamily: ReviewedFamily = defineFamily({
  name: 'google_conversion_actions',
  files: ['src/google-conversion-actions.ts', ['tests/google-conversion-actions.test.ts']],
  kind: googleConversionActionKind,
  assert: (plan, gateway) => {
    assertNoMethodOverride(plan);
    gateway();
    assertGoogleConversionAction(plan);
  },
  scope: c => assertGoogleAdsScope(c),
  snapshots: googleConversionActionSnapshots,
  state: (plan, readers) =>
    readGoogleConversionActionState(
      plan,
      readers.guarded(
        'Portfolio prerequisites must remain read-only.',
        readers.sameLogin('The selected login changed during portfolio checks. Prepare again with the current login.'),
      ).read,
    ),
  impact: (plan, state) => ({
    ...googleConversionActionImpact,
    may_affect_serving: googleConversionActionServing(plan),
    ...outsideGoalGraphDisclosure(state),
    ...unrecognizedRowsDisclosure(state),
  }),
  outcome: googleConversionActionOutcome,
  verify: (plan, v) =>
    verifyGoogleConversionAction(
      plan,
      v.result,
      v.state,
      v.guarded('Portfolio verification must remain read-only.', {
        check: assertGoogleAdsScope,
        binding: v.sameLogin('The selected login changed during portfolio verification.'),
      }),
    ).then(o => ({status: o.status, checks: o.checks})),
  spendConfirmation: {
    needed: plan => !!googleConversionActionServing(plan),
    message:
      'Conversion definition changes can alter reporting and bidding. Review the complete goal graph and provide spend_change_confirmed=true.',
  },
  exemptFromSpendTextMatch: true,
  activates: plan => !!googleConversionActionServing(plan),
  exemptFromActivationScan: true,
});
