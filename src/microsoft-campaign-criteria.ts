import type {ReviewedFamily, VerificationBatch, VerificationRead} from './reviewed-family.js';
import {MirrorError} from './errors.js';
import {defineFamily, familyCodeError, type OneCodeRefusal} from './family-kit.js';
import type {CompiledRequest, DeclaredOperation, JsonObject} from './types.js';
import {compileMicrosoft, getByIdsPayload} from './microsoft-native.js';
import {violationSet} from './violation-set.js';
import {
  criterionKind,
  criterionKinds,
  criterionValues,
  deviceNames,
  numericId as numeric,
  sameCriterion,
  type CriterionKind,
} from './microsoft-criterion-types.js';

/**
 * Microsoft Advertising campaign and ad group criteria (CMP-03, owner decision P7; extended by package r25-ms-criteria, "full coverage").
 * A campaign created through the API has no criteria and effectively targets every location until one is added (Microsoft's targeting
 * guide), so AMCP activates a Microsoft campaign only once it holds a positive location criterion, and this reviewed family is how AMCP
 * adds, updates and removes criteria, of every type the Campaign Management API takes for a Search campaign (src/microsoft-criterion-types.ts):
 * location, radius, location intent, age, gender, device and day and time, at the campaign and at the ad group.
 *
 * Contracts: the v13 REST pages of Add, Update, Delete and Get CampaignCriterions and AdGroupCriterions, pinned in
 * .mirror/VENDOR/microsoft-rest-v13.json (tools/microsoft-rest.mjs), and the pinned Campaign Management WSDL. The rules below come from
 * Microsoft Learn (those pages, each criterion's data-object page, the BidMultiplier page, the targeting guide and the geographical
 * location codes guide); the pin records each page's read time and the rules taken from it (`relies_on`):
 * - Criteria are added, updated and deleted with CriterionType `Targets`, but read with the one type (`Location`, `Radius`, ...);
 *   `Targets` is not allowed on a read, and a read with the criterion IDs null returns every criterion of that type of the parent.
 * - A positive criterion is a `BiddableCampaignCriterion` (ad group: `BiddableAdGroupCriterion`) holding the typed Criterion and, for the
 *   types that take one, a CriterionBid of type BidMultiplier (-90 to 900, device -100 to 900, 0 when omitted); a
 *   `NegativeCampaignCriterion` excludes a location. Status, Id, DisplayName and LocationType are read-only on add. An update names the
 *   criterion Id and its parent and must state the multiplier; every other value of a criterion is immutable (delete it and add it again).
 * - Location criteria of an ad group replace the campaign's for that ad group; so do age, gender and day and time. LocationIntent is
 *   added with the first geographical criterion and cannot be deleted. Devices are added all three together.
 * - Add answers with the criterion IDs (null where a row failed) and NestedPartialErrors; Update answers NestedPartialErrors; Delete
 *   answers PartialErrors; none of the error lists is aligned with the rows.
 *
 * Spend (owner rule: a bid or a limit that changes what is paid needs spend_change_confirmed): on a campaign (and ad group) that can
 * serve, a bid multiplier above 0 added, a multiplier raised, a negative criterion removed, a multiplier below 0 removed, or the last
 * positive geographical or day and time criterion removed (delivery widens), asks for it. On a paused parent nothing asks, as before.
 * Owner decision P7 stays: the last positive location of a campaign that is not paused cannot be removed (LOCATION_PARENT_NOT_PAUSED).
 */
const gateway = 'microsoft_ads_native_action';
/**
 * A function that reads no module constant: microsoft-native.ts calls it while it is evaluated, which may be before this
 * module's own body has run (the two modules import each other).
 */
export function microsoftCriterionContracts() {
  const base = '/CampaignManagement/v13/';
  const pairs: [string, string][] = [
    ['Campaign', 'CampaignId'],
    ['AdGroup', 'AdGroupId'],
  ];
  return pairs.flatMap(([level, parent]) => {
    const rows = level + 'Criterions',
      ids = level + 'CriterionIds',
      path = base + rows;
    return [
      {
        name: 'Get' + rows + 'ByIds',
        method: 'POST',
        path: path + '/QueryByIds',
        fields: [ids, parent, 'CriterionType', 'ReturnAdditionalFields'],
        required: [parent, 'CriterionType'],
        result: rows,
        kind: rows,
        parent,
      },
      {
        name: 'Add' + rows,
        method: 'POST',
        path,
        fields: [rows, 'CriterionType'],
        required: [rows, 'CriterionType'],
        result: ids,
        kind: rows,
      },
      {
        name: 'Update' + rows,
        method: 'PUT',
        path,
        fields: [rows, 'CriterionType'],
        required: [rows, 'CriterionType'],
        result: 'NestedPartialErrors',
        kind: rows,
      },
      {
        name: 'Delete' + rows,
        method: 'DELETE',
        path,
        fields: [ids, parent, 'CriterionType'],
        required: [ids, parent, 'CriterionType'],
        result: 'PartialErrors',
        kind: rows,
        parent,
      },
    ];
  });
}
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const fail: OneCodeRefusal = familyCodeError('INVALID_MICROSOFT_REQUEST');
/** The names of one level (campaign or ad group) of the criteria contracts. */
const levels = {
  Campaign: {
    parent: 'CampaignId',
    rows: 'CampaignCriterions',
    ids: 'CampaignCriterionIds',
    biddable: 'BiddableCampaignCriterion',
    negative: 'NegativeCampaignCriterion',
    get: 'GetCampaignCriterionsByIds',
    entity: 'campaign criterion',
    plural: 'campaign criteria',
    parentName: 'campaign',
    idsKey: 'campaign_criterion_ids',
    // Microsoft's documented limit of rows and IDs a call takes (the pages of Add, Update, Delete and GetCampaignCriterionsByIds).
    limit: 100,
  },
  AdGroup: {
    parent: 'AdGroupId',
    rows: 'AdGroupCriterions',
    ids: 'AdGroupCriterionIds',
    biddable: 'BiddableAdGroupCriterion',
    negative: 'NegativeAdGroupCriterion',
    get: 'GetAdGroupCriterionsByIds',
    entity: 'ad group criterion',
    plural: 'ad group criteria',
    parentName: 'ad group',
    idsKey: 'ad_group_criterion_ids',
    limit: 1000,
  },
} as const;
type Level = (typeof levels)[keyof typeof levels];
const levelOf = (action: unknown): Level => (String(action).includes('AdGroup') ? levels.AdGroup : levels.Campaign);
const writes = ['Add', 'Update', 'Delete'].flatMap(v => [v + 'CampaignCriterions', v + 'AdGroupCriterions']);
/** A criterion write (add, update or delete) of this family, at any route; kind() also checks the exact route. */
export function microsoftCriterionWrite(p: CompiledRequest): boolean {
  return p.gateway === gateway && writes.includes(p.action);
}
function microsoftCriterionKind(p: CompiledRequest): boolean {
  return (
    microsoftCriterionWrite(p) &&
    microsoftCriterionContracts().some(c => c.name === p.action && c.path === p.path && c.method === p.method)
  );
}
/** What the review's summary names for a criterion write (R2.5 S2-1): a create or an update of every row it lists. A deletion keeps its words. */
export function microsoftCriterionOperation(p: CompiledRequest): DeclaredOperation | undefined {
  const L = levelOf(p.action),
    rows = obj(p.body) ? p.body[L.rows] : undefined;
  if (p.method === 'DELETE') return undefined;
  return {
    operation: p.method === 'PUT' ? 'update' : 'create',
    entity: L.entity,
    plural: L.plural,
    count: Array.isArray(rows) ? rows.length : undefined,
  };
}
/** The one parent (campaign or ad group) a criterion write changes. */
function parentOf(p: CompiledRequest): string {
  const L = levelOf(p.action),
    b = p.body as JsonObject;
  return String(p.method === 'DELETE' ? b[L.parent] : b[L.rows][0][L.parent]);
}
/** The one campaign a criterion write changes or sits under (an ad group write names it as campaign_id). */
export function criterionCampaign(p: CompiledRequest): string {
  return levelOf(p.action) === levels.AdGroup ? String(p.scopeContext?.campaignId) : parentOf(p);
}
/**
 * A positive location criterion of `campaign`, as Microsoft returns it: a BiddableCampaignCriterion holding a location
 * criterion (Type LocationCriterion in the REST templates; the reference page names the read value Location).
 */
export function positiveLocation(row: unknown, campaign: string): boolean {
  return (
    obj(row) &&
    row.Type === 'BiddableCampaignCriterion' &&
    String(row.CampaignId) === campaign &&
    obj(row.Criterion) &&
    ['LocationCriterion', 'Location'].includes(row.Criterion.Type) &&
    /^[1-9][0-9]*$/.test(String(row.Criterion.LocationId ?? '')) &&
    [undefined, null, 'Active'].includes(row.Status)
  );
}
/** The read of every location criterion of a campaign (CampaignCriterionIds null), or of the IDs given. */
export function locationCriteriaPayload(campaign: string, ids: string[] | null = null): JsonObject {
  return {CampaignId: campaign, CriterionType: 'Location', CampaignCriterionIds: ids};
}
const isNegative = (row: unknown) => obj(row) && String(row.Type).startsWith('Negative');
/** The multiplier a criterion holds (Microsoft applies none, 0, when the criterion has no CriterionBid). */
const multiplier = (row: unknown): number =>
  obj(row) && obj(row.CriterionBid) && typeof row.CriterionBid.Multiplier === 'number'
    ? row.CriterionBid.Multiplier
    : 0;
const shape =
  'Each criterion is {"Type":"Biddable…Criterion" or "Negative…Criterion","CampaignId" or "AdGroupId","Criterion":{"Type":<criterion type>,…its values},"CriterionBid":{"Type":"BidMultiplier","Multiplier"}} (an update also names the criterion "Id" and states the multiplier); Status, DisplayName and other read-only values are not sent.';
/** The first rule a criterion row breaks, or undefined. `verb` is add or update. */
function rowProblem(r: unknown, L: Level, verb: 'add' | 'update'): string | undefined {
  if (!obj(r)) return 'Each criterion must be an object.';
  const negative = r.Type === L.negative;
  if (r.Type !== L.biddable && !negative) return 'Type must be ' + L.biddable + ' or ' + L.negative + '.';
  if (verb === 'update' && negative)
    return 'A negative criterion has nothing to update: delete it and add the new one.';
  const allowed = [
      'Type',
      L.parent,
      'Criterion',
      ...(verb === 'update' ? ['Id'] : []),
      ...(negative ? [] : ['CriterionBid']),
    ],
    stray = Object.keys(r).find(k => !allowed.includes(k));
  // r25-gate50-findings: Status is documented, but not settable here. Read 2026-12-07 (learn.microsoft.com/en-us/advertising/campaign-management-service/,
  // view bingads-13): BiddableCampaignCriterion, Status: "Currently the only supported status for biddable campaign criterions is Active. Add:
  // Read-only. Update: Read-only." BiddableAdGroupCriterion, Status: "For most biddable ad group criterions the only supported status value is
  // Active. Add: Read-only. Update: Read-only"; only a Webpage criterion's Status is settable (Active or Paused, "Webpage Usage"), and Webpage is
  // not a criterion of this contract. So Status stays refused, with its reason.
  if (r.Status !== undefined)
    return (
      'Status is read-only here: Microsoft’s ' +
      L.biddable +
      ' page says Status is read-only on add and on update, and Active is the only status of a ' +
      L.entity +
      ' of these targeting types (only a Webpage criterion takes Active or Paused). A criterion is Active when added; leave Status out, and delete the criterion to stop it applying.'
    );
  if (stray) return stray + ' is not part of this reviewed contract. ' + shape;
  if (!numeric(r[L.parent])) return L.parent + ' must be a numeric ID string.';
  if (verb === 'update' && !numeric(r.Id)) return 'Id must be the numeric ID of an existing criterion.';
  const c = r.Criterion;
  if (!obj(c)) return 'Criterion must be an object. ' + shape;
  const kind = criterionKinds.find(k => k.type === c.Type);
  if (!kind) return 'Criterion.Type must be one of ' + criterionKinds.map(k => k.type).join(', ') + '.';
  const known = [...kind.fields, ...kind.optional],
    unknown = Object.keys(c).find(k => k !== 'Type' && !known.includes(k)),
    absent = kind.fields.find(k => c[k] === undefined || c[k] === null);
  if (unknown) return unknown + ' is not a value of ' + kind.type + ' (read-only values are not sent).';
  if (absent) return kind.type + ' needs ' + absent + '.';
  const bad = kind.check(c);
  if (bad) return bad;
  if (negative) {
    if (!kind.negative)
      return (
        'A negative ' +
        kind.read +
        ' criterion is not supported on a Search campaign; Microsoft excludes locations only.'
      );
    return undefined;
  }
  const bid = r.CriterionBid;
  if (bid === undefined)
    return verb === 'update' && kind.bid
      ? 'An update must state CriterionBid: Microsoft requires the multiplier.'
      : undefined;
  if (!kind.bid) return kind.read + ' criteria take no bid multiplier.';
  if (!obj(bid) || Object.keys(bid).sort().join() !== 'Multiplier,Type' || bid.Type !== 'BidMultiplier')
    return 'CriterionBid must be exactly {"Type":"BidMultiplier","Multiplier"}.';
  const [lo, hi] = kind.bid;
  if (
    typeof bid.Multiplier !== 'number' ||
    !Number.isFinite(bid.Multiplier) ||
    bid.Multiplier < lo ||
    bid.Multiplier > hi
  )
    return kind.read + ' multipliers run from ' + lo + ' to ' + hi + '.';
  return undefined;
}
export function assertMicrosoftCriteria(p: CompiledRequest): void {
  const b = p.body as JsonObject,
    L = levelOf(p.action);
  // Every independent rule is judged and the request is refused once with all that are broken (r25-violations-waves-1).
  const set = violationSet('INVALID_MICROSOFT_REQUEST');
  set.rule('CriterionType', () => {
    if (b.CriterionType !== 'Targets')
      fail('Microsoft criteria are added, updated and deleted with CriterionType Targets.', {field: 'CriterionType'});
  });
  if (L === levels.AdGroup)
    set.rule('campaign_id', () => {
      if (!p.scopeContext?.campaignId)
        fail('Ad group criterion reviews need campaign_id to read the exact parent campaign and ad group.', {
          field: 'campaign_id',
        });
    });
  if (p.method === 'DELETE') return set.done();
  const verb = p.method === 'PUT' ? 'update' : 'add',
    rows = b[L.rows];
  // The same-parent and unique-criterion rules read every row, so they are judged only when the rows have the shape.
  const listed = set.rule(L.rows, () => {
    if (!Array.isArray(rows) || !rows.length || rows.length > L.limit)
      fail('Send 1–' + L.limit + ' criteria (Microsoft’s limit of one call). ' + shape, {field: L.rows});
  });
  if (listed) {
    const problems = (rows as unknown[]).map(r => rowProblem(r, L, verb));
    problems.forEach((why, i) =>
      set.rule(L.rows, () => {
        if (why) fail(L.rows + '[' + i + ']: ' + why, {field: L.rows});
      }),
    );
    if (!problems.some(Boolean)) {
      const all = rows as JsonObject[];
      set.rule(L.rows, () => {
        if (new Set(all.map(r => r[L.parent])).size !== 1)
          fail('All criteria of one request must name the same ' + L.parentName + '.', {field: L.rows});
      });
      set.rule(L.rows, () => {
        const keys = all.map(r => {
          const kind = criterionKind(r.Criterion.Type)!;
          return verb === 'update'
            ? 'Id' + r.Id
            : kind.read + (kind.read === 'LocationIntent' ? '' : JSON.stringify(criterionValues(kind, r.Criterion)));
        });
        if (new Set(keys).size !== keys.length)
          fail('Each location or other criterion may appear once per request.', {field: L.rows});
      });
      if (verb === 'add')
        set.rule(L.rows, () => {
          const named = all.filter(r => r.Criterion.Type === 'DeviceCriterion').map(r => r.Criterion.DeviceName);
          if (named.length && !deviceNames.every(n => named.includes(n)))
            fail(
              'Device criteria are added all three together (Computers, Smartphones and Tablets), each with its own multiplier.',
              {
                field: L.rows,
              },
            );
        });
    }
  }
  set.done();
}
/** The criterion types a request reads: those of its rows and their peers that union with them (every type for a delete). */
function readKinds(p: CompiledRequest): CriterionKind[] {
  const L = levelOf(p.action),
    b = p.body as JsonObject;
  if (p.method === 'DELETE') return [...criterionKinds];
  const named = (b[L.rows] as JsonObject[]).map(r => criterionKind(r.Criterion.Type)!);
  return criterionKinds.filter(k => named.some(n => n === k || (n.group !== undefined && n.group === k.group)));
}
export function microsoftCriterionSnapshots(p: CompiledRequest): CompiledRequest[] {
  const L = levelOf(p.action),
    campaign = criterionCampaign(p),
    parent = parentOf(p),
    read = (action: string, payload: JsonObject) =>
      compileMicrosoft({
        action,
        account_id: p.accountId,
        payload,
        ...(L === levels.AdGroup ? {campaign_id: campaign} : {}),
      });
  return [
    // The account is read as an ACCOUNT (R2.5 M1, S3-3): a review keeps its identity (src/microsoft-account-state.ts).
    {...read('GetAccount', {}), stateRole: 'account'},
    // The parent campaign read by exact ID under the account header: a campaign of another account is not returned.
    read('GetCampaignsByIds', getByIdsPayload('Campaigns', undefined, [campaign])),
    ...(L === levels.AdGroup ? [read('GetAdGroupsByIds', getByIdsPayload('AdGroups', campaign, [parent]))] : []),
    ...readKinds(p).map(kind => read(L.get, {[L.parent]: parent, CriterionType: kind.read, [L.ids]: null})),
  ];
}
/** Microsoft's statuses of a campaign paused by its advertiser (a budget pause alone does not count). */
const paused = ['Paused', 'BudgetAndManualPaused'];
/** A parent that cannot serve, so a criterion change under it can spend nothing. */
const idle = (status: unknown) => paused.includes(status as string) || status === 'Deleted';
type Effect = 'raises_bid' | 'widens' | 'narrows' | 'none';
interface Change {
  operation: 'add' | 'update' | 'delete';
  kind: CriterionKind;
  id?: string;
  before: JsonObject | null;
  after: JsonObject | null;
  effect: Effect;
}
/** What the review's reads hold of the parent and of its criteria, found by the reads that produced the state. */
interface Held {
  L: Level;
  campaign: unknown;
  adGroup: unknown;
  existing(kind: CriterionKind): JsonObject[];
}
function held(p: CompiledRequest, state: readonly unknown[] | undefined, reads: CompiledRequest[]): Held {
  const L = levelOf(p.action),
    at = (action: string, type?: string): JsonObject => {
      const value =
        state?.[
          reads.findIndex(
            r => r.action === action && (type === undefined || (r.body as JsonObject)?.CriterionType === type),
          )
        ];
      return obj(value) ? value : {};
    },
    campaignId = criterionCampaign(p),
    adGroupId = L === levels.AdGroup ? parentOf(p) : undefined;
  return {
    L,
    campaign: ((at('GetCampaignsByIds').Campaigns ?? []) as unknown[]).find(c => obj(c) && c.Id === campaignId),
    adGroup: ((at('GetAdGroupsByIds').AdGroups ?? []) as unknown[]).find(a => obj(a) && a.Id === adGroupId),
    existing: kind => ((at(L.get, kind.read)[L.rows] ?? []) as unknown[]).filter(obj),
  };
}
/** What one criterion is, shown in a review: its type, its values and its multiplier. */
function shown(kind: CriterionKind, row: JsonObject): JsonObject {
  return {
    criterion: kind.read,
    ...(isNegative(row) ? {negative: true} : {}),
    ...criterionValues(kind, row.Criterion),
    ...(kind.bid && !isNegative(row) ? {bid_multiplier: multiplier(row)} : {}),
  };
}
/** Every positive criterion of a group (`geo` or `time`) the parent holds, other than the IDs given. */
const groupRows = (h: Held, group: string, except: ReadonlySet<string> = new Set()) =>
  criterionKinds
    .filter(k => k.group === group)
    .flatMap(k => h.existing(k))
    .filter(r => !isNegative(r) && !except.has(String(r.Id)));
/** What each row of a criterion write does to delivery and to the bid, from the criteria the review read. */
function changesOf(p: CompiledRequest, h: Held): Change[] {
  const L = h.L,
    b = p.body as JsonObject,
    out: Change[] = [];
  if (p.method === 'DELETE') {
    const gone = new Set(b[L.ids] as string[]);
    for (const kind of criterionKinds)
      for (const row of h.existing(kind).filter(r => gone.has(String(r.Id)))) {
        const m = multiplier(row);
        // Removing a negative criterion, or the last positive one of a group, widens delivery; removing a multiplier below 0 raises the bid.
        const effect: Effect = isNegative(row)
          ? 'widens'
          : m < 0
            ? 'raises_bid'
            : kind.group
              ? groupRows(h, kind.group, gone).length
                ? 'narrows'
                : 'widens'
              : m > 0
                ? 'narrows'
                : 'none';
        out.push({operation: 'delete', kind, id: String(row.Id), before: shown(kind, row), after: null, effect});
      }
    return out;
  }
  for (const r of b[L.rows] as JsonObject[]) {
    const kind = criterionKind(r.Criterion.Type)!,
      m = multiplier(r);
    if (p.method === 'POST') {
      // A criterion of an ad group replaces the campaign's for that ad group, and the campaign's are not read here, so the first one
      // of a group at the ad group is treated as widening.
      const effect: Effect = isNegative(r)
        ? 'narrows'
        : m > 0
          ? 'raises_bid'
          : kind.read === 'LocationIntent'
            ? r.Criterion.IntentOption === 'PeopleIn'
              ? 'narrows'
              : 'widens'
            : kind.group
              ? groupRows(h, kind.group).length || L === levels.AdGroup
                ? 'widens'
                : 'narrows'
              : m < 0
                ? 'narrows'
                : 'none';
      out.push({operation: 'add', kind, before: null, after: shown(kind, r), effect});
      continue;
    }
    const row = h.existing(kind).find(e => String(e.Id) === r.Id),
      was = multiplier(row);
    const effect: Effect =
      kind.read === 'LocationIntent'
        ? obj(row) && row.Criterion?.IntentOption === r.Criterion.IntentOption
          ? 'none'
          : r.Criterion.IntentOption === 'PeopleIn'
            ? 'narrows'
            : 'widens'
        : m > was
          ? 'raises_bid'
          : m < was
            ? 'narrows'
            : 'none';
    out.push({
      operation: 'update',
      kind,
      id: r.Id,
      before: row ? shown(kind, row) : null,
      after: shown(kind, r),
      effect,
    });
  }
  return out;
}
export function microsoftCriterionPrerequisites(p: CompiledRequest, state: unknown[], reads: CompiledRequest[]): void {
  const h = held(p, state, reads),
    L = h.L,
    b = p.body as JsonObject,
    campaignId = criterionCampaign(p),
    parent = parentOf(p),
    where = {campaign_id: campaignId, ...(L === levels.AdGroup ? {ad_group_id: parent} : {})};
  if (!obj(h.campaign))
    throw new MirrorError('STATE_NOT_FOUND', 'The campaign is not in this Microsoft account.', where, 404);
  if (L === levels.AdGroup && !obj(h.adGroup))
    throw new MirrorError('STATE_NOT_FOUND', 'The ad group is not in the campaign named by campaign_id.', where, 404);
  if (p.method === 'POST') {
    const repeated = (b[L.rows] as JsonObject[]).filter(r => {
      const kind = criterionKind(r.Criterion.Type)!;
      return h
        .existing(kind)
        .some(e => kind.read === 'LocationIntent' || sameCriterion(kind, e.Criterion, r.Criterion));
    });
    if (repeated.length) {
      const locations = repeated.filter(r => r.Criterion.Type === 'LocationCriterion').map(r => r.Criterion.LocationId);
      throw new MirrorError(
        'CONFIGURATION_EXISTS',
        'The ' +
          L.parentName +
          ' already has a criterion for a requested location or setting. Read its current criteria instead of adding it again, or update its multiplier.',
        {
          ...where,
          ...(locations.length ? {location_ids: locations} : {}),
          criteria: repeated.map(r => criterionValues(criterionKind(r.Criterion.Type)!, r.Criterion)),
        },
        409,
      );
    }
    return;
  }
  if (p.method === 'PUT') {
    const rows = b[L.rows] as JsonObject[],
      found = rows.map(r => {
        const kind = criterionKind(r.Criterion.Type)!;
        return {r, kind, row: h.existing(kind).find(e => String(e.Id) === r.Id && !isNegative(e))};
      }),
      missing = found.filter(f => !f.row).map(f => f.r.Id);
    if (missing.length)
      throw new MirrorError(
        'STATE_NOT_FOUND',
        'Only an existing positive criterion of this ' + L.parentName + ' can be updated through this contract.',
        {...where, [L.idsKey]: missing},
        404,
      );
    // Only the multiplier of a criterion changes; LocationIntent, which has none, changes its option.
    for (const f of found)
      if (f.kind.read !== 'LocationIntent' && !sameCriterion(f.kind, f.row!.Criterion, f.r.Criterion))
        fail(
          'Microsoft does not change a criterion’s values after it is added; an update changes its bid multiplier only. Delete the criterion and add the new one.',
          {field: L.rows, [L.idsKey]: [f.r.Id]},
        );
    return;
  }
  const ids = b[L.ids] as string[],
    rows = criterionKinds.flatMap(kind => h.existing(kind).map(row => ({kind, row}))),
    missing = ids.filter(id => !rows.some(x => String(x.row.Id) === id));
  if (missing.length)
    throw new MirrorError(
      'STATE_NOT_FOUND',
      'Only an existing criterion of this ' + L.parentName + ' can be deleted through this contract.',
      {...where, [L.idsKey]: missing},
      404,
    );
  if (rows.some(x => x.kind.read === 'LocationIntent' && ids.includes(String(x.row.Id))))
    fail('A location intent criterion cannot be deleted; update its IntentOption instead.', {field: L.ids});
  // Owner decision P7: a campaign that is not paused keeps a positive location; removing the last one is a change to make while paused.
  if (L === levels.Campaign && !paused.includes((h.campaign as JsonObject).Status as string)) {
    const locations = rows.filter(x => positiveLocation(x.row, campaignId)).map(x => String(x.row.Id));
    if (locations.length && locations.every(id => ids.includes(id)))
      throw new MirrorError(
        'LOCATION_PARENT_NOT_PAUSED',
        'AMCP removes the last positive location of a Microsoft campaign only while the campaign is paused, because a campaign without a location target can serve in any location (owner decision P7).',
        {campaign_id: campaignId, status: (h.campaign as JsonObject).Status ?? null},
        409,
      );
  }
}
/** The change raises a bid or widens delivery of a parent that can serve (owner rule: spend_change_confirmed). */
function spends(plan: CompiledRequest, state?: readonly unknown[]): boolean {
  const L = levelOf(plan.action);
  if (!state)
    return plan.method !== 'POST' || (plan.body as JsonObject)[L.rows].some((r: JsonObject) => r.Type !== L.negative);
  const h = held(plan, state, microsoftCriterionSnapshots(plan));
  if (!obj(h.campaign) || (L === levels.AdGroup && !obj(h.adGroup))) return true;
  if (idle(h.campaign.Status) || (obj(h.adGroup) && idle(h.adGroup.Status))) return false;
  return changesOf(plan, h).some(c => c.effect === 'raises_bid' || c.effect === 'widens');
}
/** The criterion write confirms every row (an ID for each, no nested error); an update or a deletion answers its error lists. */
export function microsoftCriterionOutcome(p: CompiledRequest, result: {status: number; data: unknown}): boolean {
  const L = levelOf(p.action),
    d = result.data,
    clean = (key: string) =>
      obj(d) &&
      Object.hasOwn(d, key) &&
      (d[key] === null || (Array.isArray(d[key]) && d[key].every((e: unknown) => e === null))),
    lenient = (key: string) => clean(key) || (obj(d) && !Object.hasOwn(d, key));
  if (result.status !== 200 || !obj(d)) return false;
  if (p.method === 'DELETE') return clean('PartialErrors');
  if (p.method === 'PUT') return lenient('NestedPartialErrors') && lenient('PartialErrors');
  const ids = d[L.ids],
    rows = (p.body as JsonObject)[L.rows];
  return (
    lenient('NestedPartialErrors') &&
    lenient('PartialErrors') &&
    Array.isArray(ids) &&
    ids.length === rows.length &&
    ids.every(numeric) &&
    new Set(ids).size === ids.length
  );
}
/**
 * Reads each added or updated criterion back by its ID, with the values and the multiplier sent, and confirms each deleted
 * criterion is gone from its type's criteria (Get operations do not return deleted criteria, and a read by a deleted ID may
 * answer with a partial error instead of an empty slot). A deleted criterion's type is the one the review read it as.
 */
export function microsoftCriterionVerification(
  p: CompiledRequest,
  result: JsonObject,
  before: unknown[] = [],
): VerificationRead[] {
  const b = p.body as JsonObject,
    L = levelOf(p.action),
    parent = parentOf(p),
    read = (kind: CriterionKind, id: string, ids: string[] | null): CompiledRequest => {
      const r = compileMicrosoft({
        action: L.get,
        account_id: p.accountId,
        payload: {[L.parent]: parent, CriterionType: kind.read, [L.ids]: ids},
        ...(L === levels.AdGroup ? {campaign_id: criterionCampaign(p)} : {}),
      });
      return {...r, scopeContext: {...r.scopeContext, microsoftCriterionId: id}};
    },
    // Up to 100 criteria of one type share one read (the verifier's batch size, below Microsoft's 100 or 1000 IDs a call), so a write of
    // 1000 rows is read back in 10 requests rather than 1000. A deletion reads the whole set of its type: a read by a deleted ID may
    // answer with a partial error instead of an empty slot.
    batched = (kind: CriterionKind, id: string, whole: boolean): VerificationBatch => ({
      key: L.get + ':' + parent + ':' + kind.read + (whole ? ':all' : ''),
      max: L.limit,
      merge: reads => read(kind, '', whole ? null : reads.map(r => r.scopeContext!.microsoftCriterionId!)),
      find: data => ({
        ...data,
        [L.rows]: (Array.isArray(data[L.rows]) ? data[L.rows] : []).filter(
          (r: unknown) => obj(r) && String(r.Id) === id,
        ),
      }),
    });
  if (p.method === 'DELETE') {
    const h = held(p, before, microsoftCriterionSnapshots(p));
    return (b[L.ids] as string[]).map(id => {
      const kind = criterionKinds.find(k => h.existing(k).some(e => String(e.Id) === id)) ?? criterionKinds[0]!;
      return {read: read(kind, id, null), batch: batched(kind, id, true), expected: {present: false}, id};
    });
  }
  const ids: unknown = p.method === 'PUT' ? (b[L.rows] as JsonObject[]).map(r => r.Id) : result.data?.[L.ids];
  if (!Array.isArray(ids)) return [];
  return ids.map((id: string, i: number) => {
    const row = b[L.rows][i] as JsonObject,
      kind = criterionKind(row.Criterion.Type)!,
      positive = !isNegative(row);
    return {
      read: read(kind, id, [id]),
      batch: batched(kind, id, false),
      expected: {
        present: true,
        positive,
        [L.parent]: parent,
        ...criterionValues(kind, row.Criterion),
        ...(kind.bid && positive ? {BidMultiplier: multiplier(row)} : {}),
      },
      id,
    };
  });
}
/** What a verification read shows of one criterion: present or not, and what Microsoft holds for it. */
export function microsoftCriterionObserved(read: CompiledRequest, data: JsonObject): JsonObject {
  if (data.amcp_absent === true) return data;
  const L = levelOf(read.action),
    id = read.scopeContext!.microsoftCriterionId!,
    kind = criterionKind((read.body as JsonObject).CriterionType)!,
    row = (Array.isArray(data[L.rows]) ? data[L.rows] : []).find((r: unknown) => obj(r) && String(r.Id) === id);
  if (!row) return {present: false};
  const positive = row.Type === L.biddable && [undefined, null, 'Active'].includes(row.Status);
  return {
    present: true,
    positive,
    [L.parent]: String(row[L.parent]),
    ...criterionValues(kind, row.Criterion),
    ...(kind.bid && positive ? {BidMultiplier: multiplier(row)} : {}),
    ...(kind.read === 'Location'
      ? {DisplayName: row.Criterion?.DisplayName ?? null, LocationType: row.Criterion?.LocationType ?? null}
      : {}),
  };
}
/** Refuses a criterion read that returns a criterion of another campaign or ad group. */
export function validateMicrosoftCriteria(read: CompiledRequest, data: JsonObject): void {
  const L = levelOf(read.action),
    parent = (read.body as JsonObject)[L.parent];
  if ((data[L.rows] ?? []).some((r: unknown) => r !== null && (!obj(r) || String(r[L.parent]) !== parent)))
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Microsoft returned a ' + L.entity + ' of another ' + L.parentName + '.',
      {[L.parent === 'CampaignId' ? 'campaign_id' : 'ad_group_id']: parent},
      502,
    );
}
/** What a criterion write changes, as prepare returns it for review: each criterion before and after, and what it does to spend. */
export function microsoftCriterionImpact(p: CompiledRequest, state: unknown[] = []): JsonObject {
  const L = levelOf(p.action),
    h = held(p, state, microsoftCriterionSnapshots(p)),
    changes = obj(h.campaign) ? changesOf(p, h) : [],
    verb = p.method === 'DELETE' ? 'Removes' : p.method === 'PUT' ? 'Updates' : 'Adds';
  return {
    provider: 'microsoft',
    effect:
      verb +
      ' ' +
      L.plural +
      ' of a Microsoft Search ' +
      L.parentName +
      '. A multiplier is a percentage added to the bid (200 triples it, -50 halves it); a negative location excludes it; the campaign’s location intent applies.',
    may_activate: false,
    changes: changes.map(c => ({
      operation: c.operation,
      ...(c.id ? {criterion_id: c.id} : {}),
      before: c.before,
      after: c.after,
      spend_effect: c.effect,
    })),
    ...(L === levels.AdGroup
      ? {
          ad_group_note:
            'An ad group’s criteria of a type replace the campaign’s for that type, so its first location, radius or day and time criterion can grow or shrink the reach; AMCP does not read the campaign’s here and asks for spend_change_confirmed on a serving ad group.',
        }
      : {}),
    limits:
      'The campaign and ad group keep their status; activating is a separate reviewed change, refused without a positive location criterion. On a campaign or ad group that is not paused, a multiplier above 0 added or raised, a negative criterion or a negative multiplier removed, and the last positive location, radius or day and time criterion removed ask for spend_change_confirmed. An ad group’s criteria of a type replace the campaign’s for that ad group, so its first one counts as widening. Activation preflight lists each location with the name Microsoft gives it; confirm the names before approving the activation.',
  };
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const microsoftCriterionFamily: ReviewedFamily = defineFamily({
  name: 'microsoft_location_targets',
  files: ['src/microsoft-campaign-criteria.ts', ['tests/microsoft-campaign-criteria.test.ts']],
  kind: microsoftCriterionKind,
  operation: microsoftCriterionOperation,
  snapshots: microsoftCriterionSnapshots,
  prerequisites: microsoftCriterionPrerequisites,
  impact: (plan, state) => microsoftCriterionImpact(plan, state),
  outcome: microsoftCriterionOutcome,
  verification: (plan, result, before) => microsoftCriterionVerification(plan, result, before),
  // Only the verification reads, which name the criterion they look for.
  isRead: read =>
    read.gateway === gateway &&
    ['GetCampaignCriterionsByIds', 'GetAdGroupCriterionsByIds'].includes(read.action) &&
    typeof read.scopeContext?.microsoftCriterionId === 'string',
  observed: (read, data) => microsoftCriterionObserved(read, data),
  // The family decides its spending effect itself, from the criteria and the parent's status the review read.
  spendConfirmation: {
    needed: (plan, state) => spends(plan, state),
    message:
      'This criterion change raises a bid or widens delivery of a Microsoft campaign or ad group that is not paused. Read the review’s before and after of each criterion, then confirm with spend_change_confirmed=true.',
  },
  exemptFromSpendTextMatch: true,
  activates: () => false,
});
