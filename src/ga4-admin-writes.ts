import type {ReviewedFamily} from './reviewed-family.js';
import type {CompiledRequest, DeclaredOperation, JsonObject} from './types.js';
import type {TransportResult} from './transport.js';
import {defineFamily, fail, stateReadOf} from './family-kit.js';
import {assertNoMethodOverride} from './write-common.js';

/**
 * R2.5 M7 waves 2 and 3 (writes): the Google Analytics Admin API v1beta property configuration writes, as reviewed
 * actions of the existing `ga4_metadata_ops` operation (so tools/list is unchanged, D17): custom dimensions and custom
 * metrics (create, update, archive), key events and conversion events (create, update, delete) and the data retention
 * settings (update). Each maps to a method of the pinned Admin Discovery document (.mirror/VENDOR/ga4-admin-v1beta.json)
 * in tools/fetch-vendor-specs.mjs. ga4_native_action itself stays preview-only for writes; these run only through
 * amcp_write. Left unmapped (later waves): data streams, Measurement Protocol secrets, Firebase and Google Ads link
 * writes, properties create, update and delete, accounts update and delete, provisionAccountTicket and
 * acknowledgeUserDataCollection.
 */
type Resource = 'customDimensions' | 'customMetrics' | 'keyEvents' | 'conversionEvents' | 'dataRetentionSettings';
type Verb = 'create' | 'update' | 'archive' | 'delete';
interface Contract {
  readonly resource: Resource;
  readonly verb: Verb;
  /** The pinned Discovery method this action maps to (tools/fetch-vendor-specs.mjs lists the same pairs). */
  readonly method: string;
}
const contracts: Readonly<Record<string, Contract>> = Object.freeze({
  admin_create_custom_dimension: {
    resource: 'customDimensions',
    verb: 'create',
    method: 'properties.customDimensions.create',
  },
  admin_update_custom_dimension: {
    resource: 'customDimensions',
    verb: 'update',
    method: 'properties.customDimensions.patch',
  },
  admin_archive_custom_dimension: {
    resource: 'customDimensions',
    verb: 'archive',
    method: 'properties.customDimensions.archive',
  },
  admin_create_custom_metric: {resource: 'customMetrics', verb: 'create', method: 'properties.customMetrics.create'},
  admin_update_custom_metric: {resource: 'customMetrics', verb: 'update', method: 'properties.customMetrics.patch'},
  admin_archive_custom_metric: {resource: 'customMetrics', verb: 'archive', method: 'properties.customMetrics.archive'},
  admin_create_key_event: {resource: 'keyEvents', verb: 'create', method: 'properties.keyEvents.create'},
  admin_update_key_event: {resource: 'keyEvents', verb: 'update', method: 'properties.keyEvents.patch'},
  admin_delete_key_event: {resource: 'keyEvents', verb: 'delete', method: 'properties.keyEvents.delete'},
  admin_create_conversion_event: {
    resource: 'conversionEvents',
    verb: 'create',
    method: 'properties.conversionEvents.create',
  },
  admin_update_conversion_event: {
    resource: 'conversionEvents',
    verb: 'update',
    method: 'properties.conversionEvents.patch',
  },
  admin_delete_conversion_event: {
    resource: 'conversionEvents',
    verb: 'delete',
    method: 'properties.conversionEvents.delete',
  },
  admin_update_data_retention_settings: {
    resource: 'dataRetentionSettings',
    verb: 'update',
    method: 'properties.updateDataRetentionSettings',
  },
});
export const ga4AdminWriteActions: readonly string[] = Object.keys(contracts);
/** [action, Discovery method] pairs, for the vendor route table. */
export const ga4AdminWriteMethods: readonly (readonly [string, string])[] = Object.entries(contracts).map(
  ([action, c]) => [action, c.method] as const,
);
/**
 * The Analytics scopes an Admin write needs: `analytics.edit` or the full `analytics` scope, never `analytics.readonly`
 * (the Admin reference lists analytics.edit as the scope of every method above). Named here, not imported, so this leaf
 * joins no import cycle; tests/ga4-admin-writes.test.mjs holds them equal to the grant registry's.
 */
export const ga4AdminWriteScopes: readonly string[] = Object.freeze([
  'https://www.googleapis.com/auth/analytics.edit',
  'https://www.googleapis.com/auth/analytics',
]);

const origin = 'https://analyticsadmin.googleapis.com';
const entity: Record<Resource, string> = {
  customDimensions: 'custom dimension',
  customMetrics: 'custom metric',
  keyEvents: 'key event',
  conversionEvents: 'conversion event',
  dataRetentionSettings: 'data retention setting',
};
/**
 * What the pinned Discovery document marks mutable. The pinned schemas (GoogleAnalyticsAdminV1beta<Resource>) say:
 * CustomDimension parameterName and scope "Immutable"; CustomMetric parameterName and scope "Immutable"; KeyEvent
 * eventName "Immutable" (name, createTime, deletable and custom are "Output only"); ConversionEvent eventName "Immutable"
 * (the same output-only fields); DataRetentionSettings has no immutable field. A patch may name only these.
 */
const mutable: Record<Resource, readonly string[]> = {
  customDimensions: ['displayName', 'description', 'disallowAdsPersonalization'],
  customMetrics: ['displayName', 'description', 'measurementUnit', 'restrictedMetricType'],
  keyEvents: ['countingMethod', 'defaultValue'],
  conversionEvents: ['countingMethod', 'defaultConversionValue'],
  dataRetentionSettings: ['eventDataRetention', 'userDataRetention', 'resetUserDataOnNewActivity'],
};
/** The fields a create may send (the mutable ones, and the immutable ones a create sets once). */
const creatable: Record<Exclude<Resource, 'dataRetentionSettings'>, readonly string[]> = {
  customDimensions: ['parameterName', 'scope', ...mutable.customDimensions],
  customMetrics: ['parameterName', 'scope', ...mutable.customMetrics],
  keyEvents: ['eventName', ...mutable.keyEvents],
  conversionEvents: ['eventName', ...mutable.conversionEvents],
};
const required: Record<Exclude<Resource, 'dataRetentionSettings'>, readonly string[]> = {
  customDimensions: ['parameterName', 'displayName', 'scope'],
  customMetrics: ['parameterName', 'displayName', 'scope', 'measurementUnit'],
  keyEvents: ['eventName', 'countingMethod'],
  conversionEvents: ['eventName'],
};
/** The fields a row keeps in the review's state: the documented fields only, proto3 defaults filled in (Google omits false, '' and []). */
const rowFields: Record<Resource, readonly string[]> = {
  customDimensions: ['name', 'parameterName', 'displayName', 'description', 'scope', 'disallowAdsPersonalization'],
  customMetrics: [
    'name',
    'parameterName',
    'displayName',
    'description',
    'scope',
    'measurementUnit',
    'restrictedMetricType',
  ],
  keyEvents: ['name', 'eventName', 'countingMethod', 'defaultValue', 'custom', 'deletable'],
  conversionEvents: ['name', 'eventName', 'countingMethod', 'defaultConversionValue', 'custom', 'deletable'],
  dataRetentionSettings: ['name', 'eventDataRetention', 'userDataRetention', 'resetUserDataOnNewActivity'],
};
const rowDefaults: Partial<Record<string, unknown>> = {
  description: '',
  disallowAdsPersonalization: false,
  restrictedMetricType: [],
  resetUserDataOnNewActivity: false,
};
const retentionValues = ['TWO_MONTHS', 'FOURTEEN_MONTHS', 'TWENTY_SIX_MONTHS', 'THIRTY_EIGHT_MONTHS', 'FIFTY_MONTHS'];
const units = [
  'STANDARD',
  'CURRENCY',
  'FEET',
  'METERS',
  'KILOMETERS',
  'MILES',
  'MILLISECONDS',
  'SECONDS',
  'MINUTES',
  'HOURS',
];
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

export interface Ga4AdminTarget {
  readonly resource: Resource;
  readonly verb: Verb;
  readonly property: string;
  /** The child's resource name (properties/{p}/{collection}/{id}), or the singleton's; undefined for a create. */
  readonly name?: string;
  /** The path of the list (or singleton) the review reads. */
  readonly list: string;
}
/** Claims exactly the Admin write routes above: its action, method, origin and path must all agree. */
export function ga4AdminKind(p: CompiledRequest): Ga4AdminTarget | undefined {
  if (p.gateway !== 'ga4_native_action' || p.origin !== origin || !p.action.startsWith('ga4_metadata_ops/')) return;
  const c = contracts[p.action.slice('ga4_metadata_ops/'.length)];
  if (!c) return;
  const settings = /^\/v1beta\/properties\/([1-9]\d*)\/dataRetentionSettings$/.exec(p.path),
    m = settings
      ? undefined
      : /^\/v1beta\/properties\/([1-9]\d*)\/(customDimensions|customMetrics|keyEvents|conversionEvents)(?:\/([A-Za-z0-9_-]+)(:archive)?)?$/.exec(
          p.path,
        );
  const property = (settings ?? m)?.[1];
  if (!property) return;
  const id = m?.[3],
    archive = m?.[4] !== undefined;
  const shape: Record<Verb, boolean> = {
    create: p.method === 'POST' && !!m && !id,
    update: p.method === 'PATCH' && (!!settings || (!!m && !!id && !archive)),
    archive: p.method === 'POST' && !!m && !!id && archive,
    delete: p.method === 'DELETE' && !!m && !!id && !archive,
  };
  if (!shape[c.verb] || (settings ? c.resource !== 'dataRetentionSettings' : m![2] !== c.resource)) return;
  const base = '/v1beta/properties/' + property + '/' + c.resource;
  return {
    resource: c.resource,
    verb: c.verb,
    property,
    ...(c.verb === 'create' ? {} : {name: 'properties/' + property + '/' + c.resource + (id ? '/' + id : '')}),
    list: base,
  };
}
const target = (p: CompiledRequest) => ga4AdminKind(p)!;

const mismatch = (message: string) => fail('ACCOUNT_SCOPE_MISMATCH', message, {}, 403);
const body = (p: CompiledRequest): JsonObject => (object(p.body) ? p.body : {});
const text = (v: unknown, max: number, pattern: RegExp) =>
  typeof v === 'string' && [...v].length <= max && pattern.test(v);
/** One field's value, judged by the documented rules (Discovery descriptions of the pinned resources). `scope` is the dimension's, for its name length. */
function checkField(resource: Resource, field: string, value: unknown, scope?: unknown): void {
  const bad = (rule: string) => fail('INVALID_VENDOR_BODY', field + ': ' + rule, {field});
  switch (field) {
    case 'parameterName':
      // "May only contain alphanumeric and underscore characters, starting with a letter. Max length of 24 characters for
      // user-scoped dimensions, 40 characters for event-scoped dimensions." (a metric: 40 for event scope).
      if (!text(value, scope === 'USER' ? 24 : 40, /^[A-Za-z][A-Za-z0-9_]*$/))
        bad(
          'letters, digits and underscore, starting with a letter, at most 24 characters for a user-scoped dimension and 40 otherwise.',
        );
      return;
    case 'eventName':
      if (!text(value, 40, /^[A-Za-z][A-Za-z0-9_]*$/))
        bad('letters, digits and underscore, starting with a letter, at most 40 characters.');
      return;
    case 'displayName':
      // "Max length of 82 characters, alphanumeric plus space and underscore starting with a letter."
      if (!text(value, 82, /^[A-Za-z][A-Za-z0-9 _]*$/))
        bad('letters, digits, space and underscore, starting with a letter, at most 82 characters.');
      return;
    case 'description':
      // "Max length of 150 characters."
      if (!text(value, 150, /^[^\u0000-\u001f\u007f]*$/)) bad('at most 150 characters, no control characters.');
      return;
    case 'scope':
      if (!(resource === 'customMetrics' ? ['EVENT'] : ['EVENT', 'USER', 'ITEM']).includes(value as string))
        bad(resource === 'customMetrics' ? 'EVENT.' : 'EVENT, USER or ITEM.');
      return;
    case 'disallowAdsPersonalization':
      if (typeof value !== 'boolean') bad('true or false.');
      return;
    case 'measurementUnit':
      if (!units.includes(value as string)) bad(units.join(', ') + '.');
      return;
    case 'restrictedMetricType':
      if (
        !Array.isArray(value) ||
        value.some(v => !['COST_DATA', 'REVENUE_DATA'].includes(v)) ||
        new Set(value).size !== value.length
      )
        bad('a list of distinct COST_DATA or REVENUE_DATA.');
      return;
    case 'countingMethod':
      if (!['ONCE_PER_EVENT', 'ONCE_PER_SESSION'].includes(value as string)) bad('ONCE_PER_EVENT or ONCE_PER_SESSION.');
      return;
    case 'defaultValue':
    case 'defaultConversionValue': {
      // Key event: numericValue and currencyCode "Required". Conversion event: "Both value and currency must be provided."
      const amount = field === 'defaultValue' ? 'numericValue' : 'value';
      if (
        !object(value) ||
        Object.keys(value).length !== 2 ||
        typeof value[amount] !== 'number' ||
        !Number.isFinite(value[amount]) ||
        value[amount] < 0 ||
        !text(value.currencyCode, 3, /^[A-Z]{3}$/)
      )
        bad('exactly ' + amount + ' (a number of at least 0) and currencyCode (ISO 4217, three capital letters).');
      return;
    }
    case 'eventDataRetention':
    case 'userDataRetention':
      if (!retentionValues.includes(value as string)) bad(retentionValues.join(', ') + '.');
      return;
    case 'resetUserDataOnNewActivity':
      if (typeof value !== 'boolean') bad('true or false.');
      return;
  }
  bad('not a field of this resource.');
}
/** "Required for metrics with CURRENCY measurement unit. Must be empty for metrics with a non-CURRENCY measurement unit." */
function checkMetricRestriction(row: JsonObject): void {
  const types = Array.isArray(row.restrictedMetricType) ? row.restrictedMetricType : [];
  if ((row.measurementUnit === 'CURRENCY') !== types.length > 0)
    fail(
      'INVALID_VENDOR_BODY',
      'restrictedMetricType is required for a CURRENCY metric and must be empty for any other measurement unit.',
      {field: 'restrictedMetricType'},
    );
}
/** Parses the mask of a patch: comma-separated top-level field names, each documented as mutable. */
function maskOf(p: CompiledRequest, t: Ga4AdminTarget): string[] {
  const raw = p.query.updateMask;
  if (typeof raw !== 'string' || !raw.trim())
    fail('INVALID_UPDATE_MASK', 'Name the fields to change in updateMask: ' + mutable[t.resource].join(', ') + '.', {
      field: 'updateMask',
    });
  const paths = (raw as string).split(',').map(s => s.trim());
  for (const path of paths) {
    if (!mutable[t.resource].includes(path))
      fail(
        'INVALID_UPDATE_MASK',
        (path === '*' || !path
          ? 'updateMask "' + path + '" would replace every field, including the immutable ones.'
          : 'updateMask names ' +
            path.slice(0, 60) +
            ', which Google does not document as changeable on a ' +
            entity[t.resource] +
            '.') +
          ' Changeable: ' +
          mutable[t.resource].join(', ') +
          '.',
        {field: 'updateMask', refused: path.slice(0, 60), allowed: [...mutable[t.resource]]},
      );
  }
  if (new Set(paths).size !== paths.length)
    fail('INVALID_UPDATE_MASK', 'updateMask names a field twice.', {field: 'updateMask'});
  return paths;
}
export function assertGa4AdminWrite(p: CompiledRequest): void {
  assertNoMethodOverride(p);
  const t = target(p);
  if (t.property !== p.accountId)
    mismatch('The request resource belongs to a different Analytics property than the selected one.');
  const b = body(p);
  if (t.verb !== 'update' && Object.keys(p.query).length)
    fail('WRITE_CONTRACT_UNAVAILABLE', 'Query overrides are unavailable for this reviewed Analytics write.');
  if (t.verb === 'archive' || t.verb === 'delete') {
    if (p.body !== undefined && (!object(p.body) || Object.keys(b).length))
      fail('INVALID_VENDOR_BODY', 'This action takes no request body.');
    return;
  }
  if (!object(p.body)) fail('INVALID_VENDOR_BODY', 'Provide the native Analytics resource as request.');
  if (t.verb === 'update') {
    if (Object.keys(p.query).some(k => k !== 'updateMask'))
      fail('INVALID_UPDATE_MASK', 'Only updateMask is accepted as a query value.', {field: 'updateMask'});
    const mask = maskOf(p, t),
      extra = Object.keys(b).filter(k => !mask.includes(k)),
      missing = mask.filter(k => b[k] === undefined);
    if (extra.length)
      fail(
        'INVALID_VENDOR_BODY',
        'request holds ' +
          extra.map(k => k.slice(0, 40)).join(', ') +
          ', which updateMask does not name: Google would ignore it.',
        {field: extra[0]!.slice(0, 40)},
      );
    if (missing.length)
      fail('INVALID_VENDOR_BODY', 'updateMask names ' + missing.join(', ') + ', but request carries no value for it.', {
        field: missing[0],
      });
    for (const k of mask) checkField(t.resource, k, b[k]);
    if (t.resource === 'customMetrics' && mask.includes('measurementUnit') && mask.includes('restrictedMetricType'))
      checkMetricRestriction(b);
    return;
  }
  // A create.
  const allowed = creatable[t.resource as Exclude<Resource, 'dataRetentionSettings'>];
  const unknown = Object.keys(b).filter(k => !allowed.includes(k));
  if (unknown.length)
    fail(
      'INVALID_VENDOR_BODY',
      'request holds ' + unknown.map(k => k.slice(0, 40)).join(', ') + ', which a create does not take.',
      {
        field: unknown[0]!.slice(0, 40),
        allowed: [...allowed],
      },
    );
  for (const k of required[t.resource as Exclude<Resource, 'dataRetentionSettings'>])
    if (b[k] === undefined) fail('INVALID_VENDOR_BODY', 'request needs ' + k + '.', {field: k});
  for (const [k, v] of Object.entries(b)) checkField(t.resource, k, v, b.scope);
  if (t.resource === 'customMetrics') checkMetricRestriction(b);
  if (t.resource === 'customDimensions' && b.disallowAdsPersonalization === true && b.scope !== 'USER')
    fail(
      'INVALID_VENDOR_BODY',
      'disallowAdsPersonalization is "currently only supported by user-scoped custom dimensions".',
      {
        field: 'disallowAdsPersonalization',
      },
    );
}

// ---- State: the property's own list of the same kind, read completely ----------------------------------------------------
const listKey: Record<Resource, string> = {
  customDimensions: 'customDimensions',
  customMetrics: 'customMetrics',
  keyEvents: 'keyEvents',
  conversionEvents: 'conversionEvents',
  dataRetentionSettings: 'dataRetentionSettings',
};
const pageSize = 200,
  maxPages = 10,
  maxRows = 2000;
const read = (
  p: CompiledRequest,
  path: string,
  query: JsonObject,
  ga4AdminState: NonNullable<CompiledRequest['ga4AdminState']>,
) => stateReadOf(p, 'AMCP_GA4_ADMIN_READ', path, query, {ga4AdminState});
export function ga4AdminSnapshots(p: CompiledRequest): CompiledRequest[] {
  const t = target(p);
  return [read(p, t.list, t.resource === 'dataRetentionSettings' ? {} : {pageSize}, {resource: t.resource})];
}
/** A row as the review keeps it: the documented fields, with proto3 defaults filled in. */
function project(resource: Resource, v: unknown, property: string): JsonObject {
  const name = object(v) ? v.name : undefined,
    pattern =
      resource === 'dataRetentionSettings'
        ? new RegExp('^properties/' + property + '/dataRetentionSettings$')
        : new RegExp('^properties/' + property + '/' + resource + '/[A-Za-z0-9_-]+$');
  if (!object(v) || typeof name !== 'string' || !pattern.test(name))
    fail('STATE_TARGET_MISMATCH', 'Google returned a ' + entity[resource] + ' that is not of the selected property.');
  const row: JsonObject = {};
  for (const f of rowFields[resource]) {
    const value = (v as JsonObject)[f] ?? rowDefaults[f];
    if (value !== undefined) row[f] = value;
  }
  return row;
}
/** Reads the property's complete list (or its one settings object) of the marked kind, as one projected answer. */
export async function readGa4Admin(
  r: CompiledRequest,
  next: (read: CompiledRequest) => Promise<TransportResult>,
): Promise<TransportResult> {
  const marker = r.ga4AdminState;
  if (!marker) return next(r);
  const property = r.accountId!,
    resource = marker.resource as Resource,
    rows: JsonObject[] = [],
    tokens = new Set<string>();
  let current = r;
  for (let page = 0; page < maxPages; page++) {
    const response = await next(current),
      d = response.data;
    if (response.status !== 200 || !object(d) || d.error)
      fail('STATE_READ_FAILED', 'Google did not return the ' + entity[resource] + ' state for review.', {}, 502);
    if (resource === 'dataRetentionSettings') {
      return {...response, data: {resource, rows: [project(resource, d, property)]}};
    }
    const items = d[listKey[resource]];
    if (
      (items !== undefined && !Array.isArray(items)) ||
      Object.keys(d).some(k => k !== listKey[resource] && k !== 'nextPageToken') ||
      (d.nextPageToken !== undefined && typeof d.nextPageToken !== 'string')
    )
      fail('STATE_READ_FAILED', 'Google returned a malformed ' + entity[resource] + ' list.', {}, 502);
    for (const item of items ?? []) rows.push(project(resource, item, property));
    if (rows.length > maxRows)
      fail('STATE_TOO_LARGE', 'The property holds more than ' + maxRows + ' ' + entity[resource] + 's.');
    if (!d.nextPageToken) {
      const names = rows.map(row => String(row.name));
      if (new Set(names).size !== names.length)
        fail('STATE_TARGET_MISMATCH', 'Google listed the same ' + entity[resource] + ' twice.');
      return {
        ...response,
        data: {resource, rows: rows.sort((a, b) => String(a.name).localeCompare(String(b.name), 'en'))},
      };
    }
    // A page that adds nothing, or a cursor seen before, is no progress: the list is not complete.
    if (tokens.has(d.nextPageToken) || !(items ?? []).length)
      fail('INCOMPLETE_STATE', 'Google repeated a page cursor of the ' + entity[resource] + ' list.');
    tokens.add(d.nextPageToken);
    current = {...r, query: {...r.query, pageToken: d.nextPageToken}};
  }
  return fail('INCOMPLETE_STATE', 'The ' + entity[resource] + ' list ran past ' + maxPages + ' pages.');
}
export function validateGa4AdminState(r: CompiledRequest, result: TransportResult): void {
  const d = result.data,
    marker = r.ga4AdminState;
  if (
    !marker ||
    result.status !== 200 ||
    !object(d) ||
    d.resource !== marker.resource ||
    !Array.isArray(d.rows) ||
    (marker.resource === 'dataRetentionSettings' && d.rows.length !== 1)
  )
    fail('STATE_READ_FAILED', 'The complete Analytics configuration state is missing.', {}, 502);
}
const rowsOf = (state: unknown): JsonObject[] => {
  const rows = object(state) ? state.rows : undefined;
  return Array.isArray(rows) ? (rows as JsonObject[]) : [];
};
/** The target's row at prepare and execute: absent for a create, which must name no row that already holds its identity. */
export function ga4AdminPrerequisites(p: CompiledRequest, state: unknown[]): void {
  const t = target(p),
    rows = rowsOf(state[0]),
    b = body(p);
  if (t.verb === 'create') {
    const same = rows.find(row =>
      t.resource === 'keyEvents' || t.resource === 'conversionEvents'
        ? row.eventName === b.eventName
        : (row.parameterName === b.parameterName && (t.resource === 'customMetrics' || row.scope === b.scope)) ||
          row.displayName === b.displayName,
    );
    if (same)
      fail(
        'CONFIGURATION_EXISTS',
        'This property already holds ' +
          (t.resource === 'keyEvents' || t.resource === 'conversionEvents'
            ? 'a ' + entity[t.resource] + ' named ' + String(same.eventName)
            : 'a ' +
              entity[t.resource] +
              ' with the same ' +
              (same.displayName === b.displayName ? 'display name' : 'parameter name')) +
          ' (' +
          String(same.name) +
          '). Read it with the matching admin_get action instead of creating it again.',
        {existing: same.name},
      );
    return;
  }
  const row = rows.find(r => r.name === t.name);
  if (!row)
    fail('STATE_NOT_FOUND', 'The property’s own ' + entity[t.resource] + ' list does not hold ' + t.name + '.', {
      resource: t.name,
    });
  if (t.verb === 'update' && t.resource === 'customMetrics') checkMetricRestriction({...row, ...body(p)});
}
export function ga4AdminOutcome(p: CompiledRequest, r: TransportResult, before: unknown[]): boolean {
  const t = target(p),
    d = r.data;
  if (r.status !== 200 || !object(d) || d.error) return false;
  if (t.verb === 'archive' || t.verb === 'delete') return Object.keys(d).length === 0;
  if (t.verb === 'create')
    return (
      typeof d.name === 'string' &&
      new RegExp('^properties/' + t.property + '/' + t.resource + '/[A-Za-z0-9_-]+$').test(d.name) &&
      !rowsOf(before[0]).some(row => row.name === d.name)
    );
  return d.name === t.name;
}
export function ga4AdminVerification(
  p: CompiledRequest,
  result: JsonObject,
): {read: CompiledRequest; expected: JsonObject; id: string}[] {
  const t = target(p),
    name = t.verb === 'create' ? String(result.data?.name) : t.name!;
  const expected: JsonObject =
    t.verb === 'archive' || t.verb === 'delete'
      ? {present: false}
      : t.resource === 'dataRetentionSettings'
        ? {...body(p)}
        : {present: true, ...body(p)};
  return [
    {
      read: read(p, t.list, t.resource === 'dataRetentionSettings' ? {} : {pageSize}, {
        resource: t.resource,
        target: name,
      }),
      expected,
      id: name,
    },
  ];
}
/** The read-back's view of the target: its row with `present`, or `present: false`; the settings object as it is. */
export function ga4AdminObserved(r: CompiledRequest, data: JsonObject): JsonObject {
  const marker = r.ga4AdminState;
  if (!marker?.target) return data;
  const rows = rowsOf(data),
    row = marker.resource === 'dataRetentionSettings' ? rows[0] : rows.find(x => x.name === marker.target);
  return row ? (marker.resource === 'dataRetentionSettings' ? row : {present: true, ...row}) : {present: false};
}
const ga4AdminSpends = (p: CompiledRequest) => ['keyEvents', 'conversionEvents'].includes(target(p).resource);
const ga4AdminRemoves = (p: CompiledRequest) => ['archive', 'delete'].includes(target(p).verb);
export function ga4AdminImpact(p: CompiledRequest, state: unknown[]): JsonObject {
  const t = target(p),
    row = rowsOf(state[0]).find(r => r.name === t.name),
    word = entity[t.resource];
  const effect =
    t.verb === 'create'
      ? 'Creates a ' +
        word +
        ' on the property. The property’s own list was read: no ' +
        word +
        ' with the same ' +
        (ga4AdminSpends(p) ? 'event name' : 'parameter name or display name') +
        ' exists.'
      : t.verb === 'update'
        ? 'Changes ' + Object.keys(body(p)).join(', ') + ' of ' + t.name + '.'
        : t.resource === 'keyEvents' || t.resource === 'conversionEvents'
          ? 'Deletes ' + t.name + '. Google Ads goals that import it stop counting it.'
          : 'Archives ' +
            t.name +
            '. Archiving cannot be undone: the pinned Admin API lists no method that restores an archived ' +
            word +
            ', and Google does not document that archiving frees the property’s quota.';
  return {
    provider: 'ga4',
    scope: 'property_configuration',
    effect,
    ...(row ? {before: row} : {}),
    may_affect_serving: ga4AdminSpends(p),
    ...(ga4AdminSpends(p)
      ? {
          spend:
            'Key events and conversion events decide which actions Google Ads can bid on when the property is linked, so this needs spend_change_confirmed=true.',
        }
      : {}),
    ...(t.resource === 'conversionEvents'
      ? {
          deprecated:
            'Google marks the conversion event methods deprecated in favour of key events: admin_create_key_event, admin_update_key_event and admin_delete_key_event are the current actions.',
        }
      : {}),
    ...(t.resource === 'dataRetentionSettings'
      ? {
          retention:
            'Retention sets how long Google keeps event-level and user-level data for explorations. Google does not document in the pinned reference whether shortening it deletes data already collected; treat a shorter value as irreversible.',
        }
      : {}),
    verification: 'The property’s own list is read again and the fields sent are compared with the row it shows.',
    recovery: ga4AdminRemoves(p)
      ? 'Nothing here restores it. If the response is lost, read the list before any new review.'
      : 'Retain the original claim after a partial or lost response; read the list, never resend.',
  };
}
export function ga4AdminOperation(p: CompiledRequest): DeclaredOperation {
  const t = target(p);
  return {operation: t.verb === 'archive' ? 'delete' : t.verb, entity: entity[t.resource]};
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const ga4AdminFamily: ReviewedFamily = defineFamily({
  name: 'ga4_admin_config',
  files: ['src/ga4-admin-writes.ts', ['tests/ga4-admin-writes.test.mjs']],
  kind: ga4AdminKind,
  assert: plan => assertGa4AdminWrite(plan),
  snapshots: ga4AdminSnapshots,
  isRead: r => r.gateway === 'ga4_native_action' && !!r.ga4AdminState,
  reader: (r, next) => readGa4Admin(r, next),
  validateState: (r, result) => validateGa4AdminState(r, result),
  prerequisites: (plan, state) => ga4AdminPrerequisites(plan, state),
  impact: (plan, state) => ga4AdminImpact(plan, state),
  outcome: ga4AdminOutcome,
  verification: ga4AdminVerification,
  observed: (r, data) => ga4AdminObserved(r, data),
  operation: ga4AdminOperation,
  warnings: plan =>
    target(plan).resource === 'conversionEvents'
      ? [
          'Google marks conversion events deprecated; key events (admin_create_key_event, admin_update_key_event, admin_delete_key_event) are the current action.',
        ]
      : [],
  exemptFromSpendTextMatch: true,
  spendConfirmation: {
    needed: ga4AdminSpends,
    message:
      'Key events and conversion events change what Google Ads can bid on once the property is linked. Provide spend_change_confirmed=true.',
  },
  destructive: ga4AdminRemoves,
});
