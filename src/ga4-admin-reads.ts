import type {CompiledRequest, Connection, JsonObject, ToolDefinition} from './types.js';
import type {ScopeContext} from './provider-adapter.js';
import {MirrorError} from './errors.js';
import {ga4AdminWriteActions} from './ga4-admin-writes.js';

/**
 * R2.5 M7 wave 1 (reads): the Google Analytics Admin API v1beta reads, through ga4_native_action. They are actions of the
 * existing `ga4_metadata_ops` operation, so tools/list is unchanged (D17, the public schema keeps its ten operations).
 * Each maps to a method of the pinned Admin Discovery document (.mirror/VENDOR/ga4-admin-v1beta.json) in
 * tools/fetch-vendor-specs.mjs. A property read is bound by the delegated compiler (src/ga4-adapter.ts); an account read is
 * bound to an account the login's own accountSummaries listing holds (ga4AccountScope). Left unmapped: accounts.list, which
 * accountSummaries.list (ga4_list_properties) already answers for the login, while accounts.list would show accounts the
 * login does not hold; and every write.
 */
export const ga4AdminReads = [
  ['admin_get_property', 'properties.get'],
  ['admin_get_data_retention_settings', 'properties.getDataRetentionSettings'],
  ['admin_list_key_events', 'properties.keyEvents.list'],
  ['admin_get_key_event', 'properties.keyEvents.get'],
  ['admin_list_conversion_events', 'properties.conversionEvents.list'],
  ['admin_get_conversion_event', 'properties.conversionEvents.get'],
  ['admin_list_custom_dimensions', 'properties.customDimensions.list'],
  ['admin_get_custom_dimension', 'properties.customDimensions.get'],
  ['admin_list_custom_metrics', 'properties.customMetrics.list'],
  ['admin_get_custom_metric', 'properties.customMetrics.get'],
  ['admin_list_data_streams', 'properties.dataStreams.list'],
  ['admin_get_data_stream', 'properties.dataStreams.get'],
  ['admin_list_measurement_protocol_secrets', 'properties.dataStreams.measurementProtocolSecrets.list'],
  ['admin_get_measurement_protocol_secret', 'properties.dataStreams.measurementProtocolSecrets.get'],
  ['admin_list_firebase_links', 'properties.firebaseLinks.list'],
  ['admin_list_google_ads_links', 'properties.googleAdsLinks.list'],
  ['admin_get_account', 'accounts.get'],
  ['admin_get_data_sharing_settings', 'accounts.getDataSharingSettings'],
  ['admin_list_properties', 'properties.list'],
  ['admin_search_change_history_events', 'accounts.searchChangeHistoryEvents'],
  ['admin_run_access_report_account', 'accounts.runAccessReport'],
  ['admin_run_access_report_property', 'properties.runAccessReport'],
] as const;
export const ga4AdminReadActions: readonly string[] = ga4AdminReads.map(([action]) => action);
/** Operation help only (amcp_tool_help), not tools/list: a note every client would pay for on every connection is too costly for a one-read note (lead, 2026-12-07). */
export const ga4OperationNotes: readonly string[] = Object.freeze([
  'The Measurement Protocol secret reads (admin_list_measurement_protocol_secrets, admin_get_measurement_protocol_secret) need a higher GA4 property role than read access. Google answers 403 "caller does not have permission" otherwise; AMCP gives the generic 403 advice because a bare 403 is never guessed.',
  "Admin writes (admin_create_*, admin_update_*, admin_archive_*, admin_delete_* for custom dimensions, custom metrics, key events and conversion events, and admin_update_data_retention_settings) go through amcp_write prepare and execute only. They need the analytics.edit scope (a login with analytics.readonly alone must reconnect). A child must be one the property's own list returns. Key event and conversion event create, update and delete need spend_change_confirmed. Archive and delete cannot be undone (Google has no unarchive method and does not document that an archived custom dimension or metric frees its quota). Conversion events are deprecated by Google in favour of key events.",
]);

/** The operation's schema with the Admin reads: the captured schema stays as it is, a copy is extended. */
export function extendGa4Tool(original: ToolDefinition): ToolDefinition {
  const tool = structuredClone(original),
    op = tool.operations?.find(o => o.operation === 'ga4_metadata_ops');
  if (op) {
    const properties = op.argumentsSchema.properties;
    properties.action.enum.push(...ga4AdminReadActions, ...ga4AdminWriteActions);
    properties.updateMask = {
      type: 'string',
      description:
        'Comma-separated top-level field names for an admin_update_* action. Only documented mutable fields; each must also be in request.',
    };
    properties.action.description =
      'Captured Data API metadata actions plus AMCP admin_* reads of the Google Analytics Admin API v1beta.';
    properties.name = {
      type: 'string',
      description:
        'Full resource name for an admin_get_* action, e.g. properties/{property}/dataStreams/{stream} or accounts/{account}. A property resource must name the property argument.',
    };
    properties.parent = {
      type: 'string',
      description:
        'Parent resource name for admin_list_measurement_protocol_secrets: properties/{property}/dataStreams/{stream}.',
    };
    properties.account = {
      type: 'string',
      description: 'accounts/{account} for admin_search_change_history_events.',
    };
    properties.entity = {
      type: 'string',
      description: 'accounts/{account} for admin_run_access_report_account.',
    };
    op.description =
      op.description +
      ' admin_* actions read the Admin API: one property (properties, data retention, key and conversion events, custom dimensions and metrics, data streams, Measurement Protocol secrets, Firebase and Google Ads links, access report) or an account the login lists (admin_get_account, admin_get_data_sharing_settings, admin_list_properties with request:{filter:"parent:accounts/{account}"}, change history, access report); property is always required. Lists take request:{pageSize,pageToken}. Measurement Protocol secret values, Google Ads link creator e-mail addresses, and every e-mail address or IP address in change history and access reports are never returned.';
  }
  return tool;
}

const denied = (message: string, details: JsonObject = {}): never => {
  throw new MirrorError('PERSONAL_DATA_READ_FORBIDDEN', message, {policy: 'personal_data', ...details}, 403);
};
const row = (v: unknown): JsonObject => (v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : {});
const accessReport = /^\/v1beta\/(?:accounts|properties)\/[^/]+:runAccessReport$/,
  changeHistory = /^\/v1beta\/accounts\/[^/]+:searchChangeHistoryEvents$/;

/**
 * The access-report dimensions that hold people's data, by the names Google documents (Data Access Reporting dimensions,
 * https://developers.google.com/analytics/devguides/config/admin/v1/access-api-schema; lead decision 2026-12-07): exactly
 * these, case-sensitive as the API names them.
 */
const personalDimensions: readonly string[] = ['userEmail', 'userIP'];
const personalDimension = (name: unknown) => typeof name === 'string' && personalDimensions.includes(name);
const visitNames = (v: unknown, found: (name: string) => void) => {
  if (Array.isArray(v)) for (const n of v) visitNames(n, found);
  else if (v && typeof v === 'object')
    for (const [k, n] of Object.entries(v)) {
      if ((k === 'dimensionName' || k === 'fieldName') && typeof n === 'string') found(n);
      visitNames(n, found);
    }
};
/**
 * ScopeGuard's provider check (src/scope.ts): an access report may not ask for, or filter on, a dimension that names a
 * person or an IP address. Refused before any request, so Google is never asked.
 */
export function ga4AccessReportGuard(plan: CompiledRequest): void {
  if (
    plan.gateway !== 'ga4_native_action' ||
    plan.method !== 'POST' ||
    !accessReport.test(decodeURIComponent(plan.path))
  )
    return;
  visitNames(plan.body, name => {
    if (personalDimension(name))
      denied(
        'Personal data: access reports here take no e-mail or IP address dimension, because who read the data is not shown. Remove ' +
          name.slice(0, 40) +
          '.',
      );
  });
}

/** The accounts the login's last accountSummaries discovery listed: the parents of its stored properties. */
function heldAccounts(c: Connection, store: ScopeContext['store']): Set<string> {
  const assets = store.repo('website_assets', c.tenantId).payload(c.id),
    out = new Set<string>();
  for (const group of Array.isArray(assets?.groups) ? (assets!.groups as JsonObject[]) : [])
    if (group.kind === 'properties')
      for (const a of Array.isArray(group.assets) ? (group.assets as JsonObject[]) : [])
        if (a?.source === 'vendor' && typeof a.parentId === 'string') out.add(a.parentId);
  return out;
}
/**
 * ScopeGuard's resource scope (src/scope.ts): an account read is in scope only for an account the login's accountSummaries
 * listing holds (a ga4_sync_properties run stores it); properties.list only with filter `parent:accounts/{account}` for such
 * an account. Reads only, so a later account write is never claimed by this.
 */
export function ga4AccountScope(plan: CompiledRequest, c: Connection, _id: string, {decoded, store}: ScopeContext) {
  if (plan.gateway !== 'ga4_native_action' || !plan.readOnly) return false;
  let account = /^\/v1beta\/accounts\/(\d+)(?:[:/][A-Za-z]+)?$/.exec(decoded)?.[1];
  if (decoded === '/v1beta/properties' && plan.method === 'GET') {
    account = /^parent:accounts\/(\d+)$/.exec(String(plan.query.filter))?.[1];
    if (!account)
      throw new MirrorError(
        'ACCOUNT_SCOPE_MISMATCH',
        'List properties of one account with filter "parent:accounts/{account}" for an account this login lists.',
        {field: 'filter'},
        403,
      );
  }
  if (!account) return false;
  if (!heldAccounts(c, store).has('accounts/' + account))
    throw new MirrorError(
      'ACCOUNT_SCOPE_MISMATCH',
      'This login does not list that Analytics account. Run ga4_sync_properties for the login, then use an account its listing shows.',
      {field: 'account'},
      403,
    );
  return true;
}

const secrets = /^\/v1beta\/properties\/[^/]+\/dataStreams\/[^/]+\/measurementProtocolSecrets(?:\/[^/]+)?$/,
  adsLinks = /^\/v1beta\/properties\/[^/]+\/googleAdsLinks$/;
/**
 * Measurement Protocol secrets: the secret value is a credential that lets anyone send events to the stream, so a read
 * names the secret and says one exists, never what it is. Built from an allowlist (name, displayName), so a field Google
 * adds later is not passed on either.
 */
function secretRow(v: unknown): JsonObject {
  const r = row(v);
  return {name: r.name ?? null, displayName: r.displayName ?? null, secretPresent: typeof r.secretValue === 'string'};
}
const email = /[^\s@"',;<>()]+@[^\s@"',;<>()]+\.[A-Za-z0-9-]+/g;
/** A copy of a value without any key that names an e-mail address and with every e-mail address in a text replaced. */
function withoutEmails(v: unknown): unknown {
  if (typeof v === 'string') return v.replace(email, 'e-mail removed');
  if (Array.isArray(v)) return v.map(withoutEmails);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v)
        .filter(([k]) => !/e-?mail/i.test(k))
        .map(([k, n]) => [k, withoutEmails(n)]),
    );
  return v;
}
const addresses = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9A-Fa-f:]{3,}:[0-9A-Fa-f:.]*)$/;
/**
 * An access report without the people: a column whose header names a person or an address is removed from the headers and
 * every row (Google answers it only if asked, which the guard refuses; this holds if it arrives anyway), and any other
 * value that is an e-mail or IP address is replaced.
 */
function accessReportWithoutPeople(data: unknown): JsonObject {
  const d = row(data),
    headers = Array.isArray(d.dimensionHeaders) ? (d.dimensionHeaders as JsonObject[]) : [],
    values = (r: unknown) => (Array.isArray(row(r).dimensionValues) ? (row(r).dimensionValues as JsonObject[]) : []),
    // A column goes when its header is a documented personal dimension or any of its values looks like an e-mail or IP address.
    looksPersonal = (v: unknown) =>
      typeof row(v).value === 'string' && (new RegExp(email.source).test(row(v).value) || addresses.test(row(v).value)),
    drop = new Set(
      headers.flatMap((h, i) =>
        personalDimension(row(h).dimensionName) ||
        (Array.isArray(d.rows) && (d.rows as unknown[]).some(r => looksPersonal(values(r)[i])))
          ? [i]
          : [],
      ),
    ),
    clean = (v: unknown) => {
      const text = withoutEmails(v);
      return typeof text === 'string' && addresses.test(text) ? 'address removed' : text;
    };
  return {
    ...(withoutEmails({...d, dimensionHeaders: undefined, rows: undefined}) as JsonObject),
    ...(d.dimensionHeaders !== undefined ? {dimensionHeaders: headers.filter((_h, i) => !drop.has(i))} : {}),
    ...(Array.isArray(d.rows)
      ? {
          rows: (d.rows as JsonObject[]).map(r => ({
            ...(withoutEmails({...row(r), dimensionValues: undefined}) as JsonObject),
            dimensionValues: (Array.isArray(row(r).dimensionValues) ? (row(r).dimensionValues as JsonObject[]) : [])
              .filter((_v, i) => !drop.has(i))
              .map(v => ({...row(v), value: clean(row(v).value)})),
          })),
        }
      : {}),
    personal_data: {user_email_and_ip: 'removed'},
  };
}
/**
 * The page of an Admin read that holds something it must not return, in place of the provider's; undefined for any other
 * read. Applied to every page, before anything keeps or returns the answer (src/service.ts, nativeReadSteps.page).
 */
export function ga4AdminPage(plan: CompiledRequest, data: unknown): {readonly data: unknown} | undefined {
  if (plan.gateway !== 'ga4_native_action') return undefined;
  if (plan.method === 'POST') {
    if (accessReport.test(plan.path)) return {data: accessReportWithoutPeople(data)};
    if (changeHistory.test(plan.path))
      return {data: {...(withoutEmails(data) as JsonObject), personal_data: {actor_email: 'removed'}}};
    return undefined;
  }
  if (plan.method !== 'GET') return undefined;
  if (secrets.test(plan.path)) {
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new MirrorError(
        'UPSTREAM_RESPONSE_INVALID',
        'Google returned an unrecognized Measurement Protocol secret answer; it was not shown.',
        {},
        502,
      );
    const d = data as JsonObject;
    // An empty list is `{}` in Google's answer: the path, not the body, says whether this is a list or one secret.
    return {
      data: plan.path.endsWith('/measurementProtocolSecrets')
        ? {
            measurementProtocolSecrets: (Array.isArray(d.measurementProtocolSecrets)
              ? d.measurementProtocolSecrets
              : []
            ).map(secretRow),
            ...(d.nextPageToken !== undefined ? {nextPageToken: d.nextPageToken} : {}),
            secret_values: 'withheld',
          }
        : {...secretRow(d), secret_values: 'withheld'},
    };
  }
  if (adsLinks.test(plan.path)) {
    const d = row(data);
    return {
      data: {
        ...d,
        googleAdsLinks: (Array.isArray(d.googleAdsLinks) ? d.googleAdsLinks : []).map((l: unknown) => {
          const {creatorEmailAddress: _creator, ...rest} = row(l);
          return rest;
        }),
        personal_data: {creator_email: 'removed'},
      },
    };
  }
  return undefined;
}
