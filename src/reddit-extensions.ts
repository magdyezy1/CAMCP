import type {VendorRoute} from './delegated-native.js';
import type {CompiledRequest, Connection, JsonObject, ToolDefinition} from './types.js';
import {pinnedJson} from './pinned-json.js';
import {MirrorError} from './errors.js';

// Independent AMCP extensions from Reddit's published v3 OpenAPI contract.
// Keep the captured AMCP registry and its denominators unchanged.
export const redditAudienceActions = ['CREATE_SAVED_AUDIENCE', 'UPDATE_SAVED_AUDIENCE'];
/**
 * PRV-07 C: planning and diagnosis reads from the pinned v3 OpenAPI (.mirror/VENDOR/reddit-v3.json). All are POST
 * reads under adsread. Delivery estimates and account history name the ad account in their path; bid and keyword
 * suggestions are account-agnostic planning reads that run under a bound account and take no account-owned references.
 * Account history names the people who made changes, so its response keeps only the change and its time.
 */
const redditReads = [
  [
    'GET_DELIVERY_ESTIMATES',
    'Audience and Delivery Estimates',
    '/ad_accounts/{ad_account_id}/forecasting/audience_and_delivery_estimates',
  ],
  ['GET_BID_SUGGESTIONS', 'Generate Bid Suggestion', '/forecasting/bid_suggestions'],
  ['GET_ACCOUNT_HISTORY', 'Get Ad Account History', '/ad_accounts/{ad_account_id}/history'],
  ['LIST_KEYWORD_SUGGESTIONS', 'List Keyword Suggestions', '/targeting/keyword_suggestions'],
] as const;
export const redditReadActions = redditReads.map(([action]) => action);
/**
 * r25-m8-reddit-reads (round 2.5 M8, wave 1): the reads of the pinned v3 OpenAPI the captured registry never carried,
 * [action, vendor operationId, method, path]. All run under adsread. Account-agnostic reference reads (the first nine
 * and the two validations) run under any bound account; the rest name the account, a profile, an app, a pixel, a custom
 * audience, a creative asset or a business that the account's own lists or record show (src/reddit-adapter.ts).
 * Left out on purpose, with their reasons in docs/implementation/VENDOR-METHOD-COVERAGE.json: Get Me (the login's own
 * e-mail, name and phone are personal data), Get Data Deletion Job Status (adsdatadeletion, a scope the connection
 * never holds, and no job of AMCP's to show), the two business-wide Query reads (they name sibling ad accounts and
 * billing the login may not hold) and the catalog family (the next package).
 */
const redditReferenceReads = [
  ['LIST_INDUSTRIES', 'List Industries', 'get', '/industries'],
  ['LIST_CARRIERS', 'List Carriers', 'get', '/targeting/carriers'],
  ['LIST_COMMUNITIES', 'List Communities', 'get', '/targeting/communities'],
  ['LIST_COMMUNITY_SUGGESTIONS', 'List Communities Suggestions', 'get', '/targeting/communities/suggestions'],
  ['LIST_DEVICES', 'List Devices', 'get', '/targeting/devices'],
  ['LIST_LANGUAGES', 'List Languages', 'get', '/targeting/languages'],
  ['LIST_THIRD_PARTY_AUDIENCES', 'List 3rd Party Audiences', 'get', '/targeting/third_party_audiences'],
  ['GET_THIRD_PARTY_TRACKERS', 'Get Third Party Trackers', 'get', '/third_party_trackers'],
  ['GET_CHANNEL_PLANNING_REACH', 'Get Channel Planning Reach', 'get', '/channel_planning/reach'],
  ['VALIDATE_GEOLOCATIONS', 'Do Geolocation Validations', 'post', '/targeting/geolocations_validations'],
  ['VALIDATE_KEYWORDS', 'Do Keyword Validations', 'post', '/targeting/keyword_validations'],
  ['LIST_APPS_BY_AD_ACCOUNT', 'List Apps By Ad Account', 'get', '/ad_accounts/{ad_account_id}/apps'],
  ['GET_APP_LAST_FIRED_AT', 'Get App Last Fired At', 'get', '/apps/{app_id}/last_fired_at_report'],
  ['GET_SKAN_AVAILABILITY', 'Get SKAdNetwork Availability', 'get', '/apps/{app_id}/skan_availability'],
  ['GET_PIXEL_LAST_FIRED_AT', 'Get Last Fired At', 'get', '/pixels/{pixel_id}/last_fired_at'],
  ['LIST_PIXELS_BY_BUSINESS', 'List Pixels By Business', 'get', '/businesses/{business_id}/pixels'],
  ['GET_CUSTOM_AUDIENCE', 'Get Custom Audience', 'get', '/custom_audiences/{audience_id}'],
  ['LIST_CREATIVE_ASSETS', 'List Creative Assets', 'get', '/profiles/{profile_id}/creative_assets'],
  ['GET_CREATIVE_ASSET', 'Get Creative Asset', 'get', '/creative_assets/{creative_asset_id}'],
  [
    'LIST_CREATIVE_ASSET_UPLOADS',
    'List Creative Asset Uploads',
    'get',
    '/profiles/{profile_id}/creative_assets/uploads',
  ],
  ['GET_CREATIVE_ASSET_UPLOAD', 'Get Creative Asset Upload', 'get', '/creative_assets/uploads/{id}'],
] as const;
export const redditReferenceReadActions = redditReferenceReads.map(([action]) => action);
export function extendRedditTool(original: ToolDefinition): ToolDefinition {
  const tool = structuredClone(original),
    op = tool.operations?.find(o => o.operation === 'reddit_account_ops');
  if (op) {
    op.argumentsSchema.properties.action.enum.push(
      ...redditAudienceActions,
      ...redditReadActions,
      ...redditReferenceReadActions,
    );
    op.argumentsSchema.properties.action.description =
      'Captured account actions plus independent AMCP saved-audience create/update and planning/history/reference read extensions.';
  }
  return tool;
}
let readRoutes: VendorRoute[] | undefined;
/** The read routes, built once from the pinned document's own request, response and parameter definitions. */
export function redditReadRoutes(): VendorRoute[] {
  if (readRoutes) return readRoutes;
  const pinned = pinnedJson('.mirror/VENDOR/reddit-v3.json'),
    document = pinned.document,
    resolve = (value: JsonObject) =>
      value?.$ref
        ? (value.$ref as string)
            .slice(2)
            .split('/')
            .reduce((o: JsonObject, key: string) => o[key.replaceAll('~1', '/').replaceAll('~0', '~')], document)
        : value;
  const all: readonly (readonly [string, string, string, string])[] = [
    ...redditReads.map(([action, vendorMethod, path]) => [action, vendorMethod, 'post', path] as const),
    ...redditReferenceReads,
  ];
  readRoutes = all.map(([action, vendorMethod, method, path]) => {
    const item = document.paths[path],
      op = item?.[method];
    if (op?.operationId !== vendorMethod) throw new Error('Pinned Reddit read route changed: ' + action);
    const server = new URL(document.servers[0].url),
      body = op.requestBody ? resolve(op.requestBody).content['application/json'].schema : undefined;
    return {
      gateway: 'reddit_native_action',
      operation: 'reddit_account_ops',
      action,
      vendorMethod,
      source: pinned.source,
      sourceFile: 'reddit-v3',
      origin: server.origin,
      path: server.pathname + path,
      method: method.toUpperCase(),
      readOnly: true,
      parameters: Object.fromEntries(
        [...(item.parameters ?? []), ...(op.parameters ?? [])]
          .map(resolve)
          .map((p: JsonObject) => [p.name, {...p, ...resolve(p.schema), location: p.in}]),
      ),
      ...(body ? {requestSchema: body} : {}),
      responseSchemas: {'200': resolve(op.responses['200']).content['application/json'].schema},
      bodyRequired: !!body,
      // List Communities Suggestions pins no security of its own; its siblings all say adsread.
      scopes: ['adsread'],
      evidence:
        'Independent AMCP read extension, official Reddit v3 schema; locally qualified, live verification pending.',
    };
  });
  return readRoutes;
}
// The two validations take no account reference either (keywords, geolocation IDs and city names).
const unscopedReads = new Set([
  '/api/v3/forecasting/bid_suggestions',
  '/api/v3/targeting/keyword_suggestions',
  '/api/v3/targeting/keyword_validations',
  '/api/v3/targeting/geolocations_validations',
]);
/**
 * Bid and keyword suggestions have no account in their path. Bid suggestions name the selected ad account in
 * data.ad_account_id (the scope guard compares it); keyword suggestions are account-agnostic and run under a selected
 * bound account. Neither may carry an account-owned reference (a custom audience ID), so one login cannot ask about
 * another account's audiences.
 */
export function authorizeRedditPlanningRead(plan: CompiledRequest, _connection: Connection, account: string): boolean {
  if (plan.gateway !== 'reddit_native_action' || !plan.readOnly || plan.method !== 'POST') return false;
  let path: string;
  try {
    path = decodeURIComponent(plan.path);
  } catch {
    return false;
  }
  // Account history never shows who made a change (projectRedditAccountHistory); a member filter would name them.
  if (
    redditAccountHistoryRead({...plan, path}) &&
    (plan.body as JsonObject | undefined)?.data?.member_ids !== undefined
  )
    throw new MirrorError(
      'PERSONAL_DATA_READ_FORBIDDEN',
      'Personal data: account history here takes no member_ids, because who made a change is not shown. Remove member_ids.',
      {gateway: plan.gateway, policy: 'personal_data'},
      403,
    );
  if (!unscopedReads.has(path)) return false;
  const data = (plan.body as JsonObject | undefined)?.data,
    targeting = data?.targeting;
  if (path === '/api/v3/forecasting/bid_suggestions' && data?.ad_account_id !== account)
    throw new MirrorError(
      'ACCOUNT_SCOPE_MISMATCH',
      'Name the selected ad account in data.ad_account_id for bid suggestions.',
      {},
      403,
    );
  // Included and excluded audiences alike are account-owned references.
  if (
    ['custom_audience_ids', 'excluded_custom_audience_ids'].some(
      key => Array.isArray(targeting?.[key]) && targeting[key].length,
    )
  )
    throw new MirrorError(
      'ACCOUNT_SCOPE_MISMATCH',
      'Bid suggestions here take no custom audience IDs: an audience belongs to one ad account. Remove custom_audience_ids and excluded_custom_audience_ids.',
      {},
      403,
    );
  return true;
}
/** The fields of a history change in the pinned v3 schema (AdAccountHistory.change, additionalProperties false). */
const historyChangeFields = ['entity_type', 'entity_id', 'entity_name', 'field_name', 'before_value', 'after_value'];
/** Whether a request reads an ad account's change history (its response names people). */
export function redditAccountHistoryRead(plan: Pick<CompiledRequest, 'gateway' | 'path' | 'method'>): boolean {
  return (
    plan.gateway === 'reddit_native_action' &&
    plan.method === 'POST' &&
    /^\/api\/v3\/ad_accounts\/[^/]+\/history$/.test(plan.path)
  );
}
/**
 * The change history without who made each change: member IDs, usernames, e-mails and full names are personal data
 * (personal-data policy) and are dropped before the response leaves the service. The change itself, its time and a
 * partner business name stay; `changed_by` says only whether Reddit named a member.
 */
export function projectRedditAccountHistory(data: unknown): JsonObject {
  const value = data as JsonObject;
  // Fail closed: anything but the pinned envelope could carry the people, so it is refused instead of passed on.
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.data))
    throw new MirrorError(
      'UPSTREAM_RESPONSE_INVALID',
      'Reddit returned an unrecognized account history; it was not shown.',
      {},
      502,
    );
  return {
    ...(value.pagination !== undefined ? {pagination: value.pagination} : {}),
    data: value.data.map((row: JsonObject) => {
      const cause = (row?.cause ?? {}) as JsonObject,
        change = row?.change && typeof row.change === 'object' ? (row.change as JsonObject) : null;
      return {
        // The pinned change fields only, named one by one (the schema allows no others).
        change: change
          ? Object.fromEntries(historyChangeFields.filter(k => k in change).map(k => [k, change[k]]))
          : null,
        cause: {
          changed_at: cause.changed_at ?? null,
          partner_business_name: cause.partner_business_name ?? null,
          changed_by: ['member_id', 'reddit_username', 'email', 'fullname'].some(k => cause[k] != null)
            ? 'member_not_shown'
            : 'not_reported',
        },
      };
    }),
    personal_data: {member_identity: 'removed'},
  };
}
const ref = (name: string) => ({$ref: '#/components/schemas/' + name});
export const redditAudienceRoutes: VendorRoute[] = redditAudienceActions.map((action, i) => ({
  gateway: 'reddit_native_action',
  operation: 'reddit_account_ops',
  action,
  vendorMethod: i ? 'Update Saved Audience' : 'Create Saved Audience',
  source: 'https://ads-api.reddit.com/api/v3/openapi.json',
  sourceFile: 'reddit-v3',
  origin: 'https://ads-api.reddit.com',
  path: i ? '/api/v3/saved_audiences/{saved_audience_id}' : '/api/v3/ad_accounts/{ad_account_id}/saved_audiences',
  method: i ? 'PATCH' : 'POST',
  readOnly: false,
  parameters: {[i ? 'saved_audience_id' : 'ad_account_id']: {location: 'path', type: 'string', required: true}},
  bodyRequired: true,
  requestSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['data'],
    properties: {
      data: {
        type: 'object',
        additionalProperties: false,
        ...(i ? {} : {required: ['name', 'type', 'targeting']}),
        properties: {
          name: ref('name-4'),
          targeting: ref('targeting-2'),
          ...(i ? {status: ref('status-3')} : {type: {type: 'string', const: 'REDDIT_AUDIENCE'}}),
        },
      },
    },
  },
  responseSchemas: {
    [i ? '200' : '201']: {
      type: 'object',
      additionalProperties: false,
      properties: {data: ref('components_schema_saved_audience')},
    },
  },
  scopes: ['adsread', 'adsedit'],
  evidence: 'Independent AMCP extension, official Reddit v3 schema; locally qualified, live verification pending.',
}));
