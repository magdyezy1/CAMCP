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
 * Left out on purpose, with their reason in docs/implementation/VENDOR-METHOD-COVERAGE.json: Get Data Deletion Job Status
 * (adsdatadeletion, a scope the connection never holds, and no job of AMCP's to show). Wave 2 (r25-m8-reddit-reads-b)
 * adds Get Me, the two business Query reads and the catalog reads below, each with the removals of redditReadPage.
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
/**
 * r25-m8-reddit-reads-b (M8 wave 2, lead decisions 2026-12-07): Get Me (the user's ID and username only), the two Query reads
 * of a business (the ad accounts, and the funding instruments, this actor may see) and the ten catalog reads. Same shape as
 * the table above plus the operation that offers each. Every answer passes redditReadPage before anything keeps or returns it.
 */
const redditMoreReads = [
  ['GET_ME', 'Get Me', 'get', '/me', 'reddit_account_ops'],
  [
    'QUERY_AD_ACCOUNTS_BY_BUSINESS',
    'Query Ad Accounts',
    'post',
    '/businesses/{business_id}/ad_accounts/query',
    'reddit_account_ops',
  ],
  [
    'QUERY_FUNDING_INSTRUMENTS_BY_BUSINESS',
    'Query Funding Instruments by Business',
    'post',
    '/businesses/{business_id}/funding_instruments/query',
    'reddit_account_ops',
  ],
  ['GET_PRODUCT_CATALOG', 'Get Product Catalog', 'get', '/product_catalogs/{catalog_id}', 'reddit_catalog_ops'],
  [
    'LIST_CATALOG_IMPORTS',
    'List Catalog Imports',
    'get',
    '/product_catalogs/{catalog_id}/catalog_imports',
    'reddit_catalog_ops',
  ],
  [
    'LIST_CATALOG_IMPORT_ISSUES',
    'List Catalog Import Issues',
    'get',
    '/catalog_imports/{import_id}/issues',
    'reddit_catalog_ops',
  ],
  [
    'GET_CATALOG_IMPORT_REPORT',
    'Get Catalog Import Report',
    'get',
    '/catalog_imports/{import_id}/report',
    'reddit_catalog_ops',
  ],
  [
    'LIST_PRODUCT_FEEDS',
    'List Product Feeds',
    'get',
    '/product_catalogs/{catalog_id}/product_feeds',
    'reddit_catalog_ops',
  ],
  ['GET_PRODUCT_FEED', 'Get Product Feed', 'get', '/product_feeds/{feed_id}', 'reddit_catalog_ops'],
  [
    'LIST_PRODUCT_SETS',
    'List Product Sets',
    'get',
    '/product_catalogs/{catalog_id}/product_sets',
    'reddit_catalog_ops',
  ],
  ['GET_PRODUCT_SET', 'Get Product Set', 'get', '/product_sets/{product_set_id}', 'reddit_catalog_ops'],
  [
    'LIST_PRODUCTS_IN_CATALOG',
    'List Products In Product Catalog',
    'get',
    '/product_catalogs/{catalog_id}/products',
    'reddit_catalog_ops',
  ],
  [
    'LIST_PRODUCTS_IN_PRODUCT_SET',
    'List Products In Product Set',
    'get',
    '/product_sets/{product_set_id}/products',
    'reddit_catalog_ops',
  ],
] as const;
export const redditMoreReadActions = redditMoreReads.map(([action]) => action);
/**
 * r25-m8-reddit-catalog-writes (M8, lead rules 2026-12-08): the eleven catalog writes of the pinned v3 OpenAPI, [action, vendor operationId,
 * method, path], all of reddit_catalog_ops and all under adsedit. They are reviewed writes (src/reddit-catalog-writes.ts); the native action only
 * previews them. Left out on purpose: creative assets, custom audiences, account and business updates (the next Reddit package), Post Conversion
 * Events and Update Custom Audience Users (owner decision Q31: no hashed-identifier contract for Reddit yet) and the data deletion jobs.
 */
const redditCatalogWrites = [
  ['CREATE_PRODUCT_CATALOG', 'Create Product Catalog', 'post', '/businesses/{business_id}/product_catalogs'],
  ['UPDATE_PRODUCT_CATALOG', 'Update Product Catalog', 'patch', '/product_catalogs/{catalog_id}'],
  ['DELETE_PRODUCT_CATALOG', 'Delete Product Catalog', 'delete', '/product_catalogs/{catalog_id}'],
  ['CREATE_PRODUCT_FEED', 'Create Product Feed', 'post', '/product_catalogs/{catalog_id}/product_feeds'],
  ['UPDATE_PRODUCT_FEED', 'Update Product Feed', 'patch', '/product_feeds/{feed_id}'],
  ['DELETE_PRODUCT_FEED', 'Delete Product Feed', 'delete', '/product_feeds/{feed_id}'],
  ['CREATE_PRODUCT_SET', 'Create Product Set', 'post', '/product_catalogs/{catalog_id}/product_sets'],
  ['UPDATE_PRODUCT_SET', 'Update Product Set', 'patch', '/product_sets/{product_set_id}'],
  ['DELETE_PRODUCT_SET', 'Delete Product Set', 'delete', '/product_sets/{product_set_id}'],
  ['BATCH_UPSERT_PRODUCTS', 'Batch Create Products', 'post', '/product_catalogs/{catalog_id}/products/batch_upsert'],
  ['BATCH_DELETE_PRODUCTS', 'Batch Delete Products', 'post', '/product_catalogs/{catalog_id}/products/batch_delete'],
] as const;
export const redditCatalogWriteActions = redditCatalogWrites.map(([action]) => action);
export function extendRedditTool(original: ToolDefinition): ToolDefinition {
  const tool = structuredClone(original),
    op = tool.operations?.find(o => o.operation === 'reddit_account_ops');
  if (op) {
    op.argumentsSchema.properties.action.enum.push(
      ...redditAudienceActions,
      ...redditReadActions,
      ...redditReferenceReadActions,
      ...redditMoreReads.filter(r => r[4] === 'reddit_account_ops').map(([action]) => action),
    );
    op.argumentsSchema.properties.action.description =
      'Captured account actions plus independent AMCP saved-audience create/update and planning/history/reference read extensions.';
  }
  const catalog = tool.operations?.find(o => o.operation === 'reddit_catalog_ops');
  if (catalog)
    catalog.argumentsSchema.properties.action.enum.push(
      ...redditMoreReads.filter(r => r[4] === 'reddit_catalog_ops').map(([action]) => action),
      ...redditCatalogWriteActions,
    );
  return tool;
}
let writeRoutes: VendorRoute[] | undefined;
/** The catalog write routes, built once from the pinned document's own request, response and parameter definitions (as the read routes are). */
export function redditCatalogWriteRoutes(): VendorRoute[] {
  if (writeRoutes) return writeRoutes;
  const pinned = pinnedJson('.mirror/VENDOR/reddit-v3.json'),
    document = pinned.document,
    resolve = (value: JsonObject) =>
      value?.$ref
        ? (value.$ref as string)
            .slice(2)
            .split('/')
            .reduce((o: JsonObject, key: string) => o[key.replaceAll('~1', '/').replaceAll('~0', '~')], document)
        : value;
  writeRoutes = redditCatalogWrites.map(([action, vendorMethod, method, path]) => {
    const item = document.paths[path],
      op = item?.[method];
    if (op?.operationId !== vendorMethod) throw new Error('Pinned Reddit write route changed: ' + action);
    const server = new URL(document.servers[0].url),
      body = op.requestBody ? resolve(op.requestBody).content['application/json'].schema : undefined,
      success = ['200', '201', '204'].find(code => op.responses[code]),
      answer = success ? resolve(op.responses[success]).content?.['application/json']?.schema : undefined;
    return {
      gateway: 'reddit_native_action',
      operation: 'reddit_catalog_ops',
      action,
      vendorMethod,
      source: pinned.source,
      sourceFile: 'reddit-v3',
      origin: server.origin,
      path: server.pathname + path,
      method: method.toUpperCase(),
      readOnly: false,
      parameters: Object.fromEntries(
        [...(item.parameters ?? []), ...(op.parameters ?? [])]
          .map(resolve)
          .map((p: JsonObject) => [p.name, {...p, ...resolve(p.schema), location: p.in}]),
      ),
      ...(body ? {requestSchema: body} : {}),
      // A delete answers 204 with no body: no schema is pinned, so the check leaves it as it is.
      ...(success && answer ? {responseSchemas: {[success]: answer}} : {}),
      bodyRequired: !!body,
      scopes: ['adsread', 'adsedit'],
      evidence:
        'Independent AMCP write extension, official Reddit v3 schema; locally qualified, live verification pending.',
    };
  });
  return writeRoutes;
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
  const all: readonly (readonly [string, string, string, string, string])[] = [
    ...redditReads.map(
      ([action, vendorMethod, path]) => [action, vendorMethod, 'post', path, 'reddit_account_ops'] as const,
    ),
    ...redditReferenceReads.map(r => [...r, 'reddit_account_ops'] as const),
    ...redditMoreReads,
  ];
  readRoutes = all.map(([action, vendorMethod, method, path, operation]) => {
    const item = document.paths[path],
      op = item?.[method];
    if (op?.operationId !== vendorMethod) throw new Error('Pinned Reddit read route changed: ' + action);
    const server = new URL(document.servers[0].url),
      body = op.requestBody ? resolve(op.requestBody).content['application/json'].schema : undefined;
    return {
      gateway: 'reddit_native_action',
      operation,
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
/** What the service knows about the caller that a Reddit page may be narrowed by (src/service.ts passes it with the page). */
export interface RedditPageViewer {
  /** The ad accounts of the resolved login this actor may see (a client access set narrows them already). */
  readonly accounts: readonly string[];
  /** Whether an account's own list showed a resource (`funding_instruments/{id}`) within its ownership window. */
  readonly owns: (account: string, resource: string) => boolean;
}
const recordOf = (v: unknown): JsonObject | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : undefined;
const pick = (row: JsonObject, keys: readonly string[]): JsonObject =>
  Object.fromEntries(keys.filter(k => k in row).map(k => [k, row[k]]));
/** Fail closed: anything but the pinned envelope could carry what must not leave, so it is refused, not passed on. */
function envelope(data: unknown, rows: boolean): {body: JsonObject; data: any} {
  const body = recordOf(data),
    inner = body?.data;
  if (!body || (rows ? !Array.isArray(inner) : !recordOf(inner)) || (rows && inner.some((r: unknown) => !recordOf(r))))
    throw new MirrorError(
      'UPSTREAM_RESPONSE_INVALID',
      'Reddit returned an unrecognized answer for this read; it was not shown.',
      {},
      502,
    );
  return {body, data: inner};
}
const paging = (body: JsonObject): JsonObject => (body.pagination !== undefined ? {pagination: body.pagination} : {});
/** The fields of an ad account of Query Ad Accounts (pinned v3 schema), without primary_contact_member_id: a member is a person. */
const businessAccountFields = [
  'id',
  'name',
  'business_id',
  'currency',
  'type',
  'time_zone_id',
  'admin_approval',
  'suspension_reason',
  'attribution_type',
  'click_attribution_window',
  'view_attribution_window',
  'app_attribution_type',
  'app_click_attribution_window',
  'app_view_attribution_window',
  'spend_cap_type',
  'excluded_communities',
  'excluded_keywords',
  'pixel_partner_preferences',
  'created_at',
  'modified_at',
];
/** The fields of a business (pinned v3 `components_schema_business`) without creator_id, phone and primary_contact_id: those are people. */
const businessFields = ['id', 'name', 'industry', 'country', 'agency_affiliated', 'created_at', 'modified_at'];
/** The fields of a funding instrument of Query Funding Instruments by Business: metadata only, no payment instrument detail. */
const fundingFields = [
  'id',
  'name',
  'currency',
  'credit_limit',
  'billable_amount',
  'start_time',
  'end_time',
  'is_servable',
  'reasons_not_servable',
  'invoice_group_status',
  'authorize_status',
];
/** A product feed without its login (username, password) and with its address kept to host and path: a feed URL may carry a token. */
const feedFields = ['id', 'catalog_id', 'name', 'mode', 'schedule', 'created_at', 'modified_at'];
function feedRow(row: JsonObject): JsonObject {
  let url: string | null = null;
  if (typeof row.url === 'string')
    try {
      const u = new URL(row.url);
      url = u.protocol + '//' + u.host + u.pathname;
    } catch {
      url = null;
    }
  return {...pick(row, feedFields), url};
}
const feedRemoved = {feed_login: 'removed', feed_url_query: 'removed'};
/**
 * The page of a r25-m8-reddit-reads-b read that holds something it must not return, in its place; undefined for any other
 * read. Built from allowlists, so a field Reddit adds later is not passed on. Applied to every page before anything keeps
 * or returns it (src/service.ts, nativeReadSteps.page):
 * - Get Me: only the user's id and reddit_username (e-mail, names and phone are personal data);
 * - the two business Query reads: only rows of an ad account of this actor (funding instruments, which carry no account, only
 *   those an ad account's own list showed), with the number withheld;
 * - product feeds: no login, no URL query; a catalog import report: no download link (signed).
 */
export function redditReadPage(
  plan: Pick<CompiledRequest, 'gateway' | 'path' | 'method'>,
  data: unknown,
  viewer: RedditPageViewer = {accounts: [], owns: () => false},
): {readonly data: unknown; readonly observe?: boolean} | undefined {
  if (plan.gateway !== 'reddit_native_action') return undefined;
  let path: string;
  try {
    path = decodeURIComponent(plan.path);
  } catch {
    return undefined;
  }
  if (plan.method === 'GET' && path === '/api/v3/me') {
    return {
      data: {
        data: pick(envelope(data, false).data, ['id', 'reddit_username']),
        personal_data: {account_holder_details: 'removed'},
      },
    };
  }
  // r25-g58-live-fixes: List My Businesses. Only a business that an ad account this actor sees proves (its own record or its profile list, as
  // observeReddit learns it) is shown, without the creator, phone or primary contact (members are people); the rest is a count.
  if (plan.method === 'GET' && path === '/api/v3/me/businesses') {
    const {body, data: rows} = envelope(data, true),
      mine = rows.filter(
        (r: JsonObject) => typeof r.id === 'string' && viewer.accounts.some(a => viewer.owns(a, 'businesses/' + r.id)),
      );
    return {
      data: {
        data: mine.map((r: JsonObject) => pick(r, businessFields)),
        ...paging(body),
        withheld: {
          businesses: rows.length - mine.length,
          reason: 'not_the_business_of_an_ad_account_you_can_see_in_amcp',
        },
        // Every account this actor sees on the login counts (viewer.accounts); none has had its business observed yet (lead, 2026-12-07).
        ...(rows.length && !mine.length
          ? {
              how_to_show:
                'No business of an ad account you can see has been observed yet. Read GET_AD_ACCOUNT (reddit_account_ops) for an ad account, then list again: its business appears.',
            }
          : {}),
        personal_data: {member_identity: 'removed'},
      },
    };
  }
  if (plan.method === 'POST' && /^\/api\/v3\/businesses\/[^/]+\/ad_accounts\/query$/.test(path)) {
    const {body, data: rows} = envelope(data, true),
      mine = rows.filter((r: JsonObject) => typeof r.id === 'string' && viewer.accounts.includes(r.id));
    return {
      data: {
        data: mine.map((r: JsonObject) => pick(r, businessAccountFields)),
        ...paging(body),
        withheld: {ad_accounts: rows.length - mine.length, reason: 'not_an_ad_account_you_can_see_in_amcp'},
        personal_data: {member_identity: 'removed'},
      },
    };
  }
  if (plan.method === 'POST' && /^\/api\/v3\/businesses\/[^/]+\/funding_instruments\/query$/.test(path)) {
    const {body, data: rows} = envelope(data, true),
      mine = rows.filter(
        (r: JsonObject) =>
          typeof r.id === 'string' && viewer.accounts.some(a => viewer.owns(a, 'funding_instruments/' + r.id)),
      );
    return {
      data: {
        data: mine.map((r: JsonObject) => pick(r, fundingFields)),
        ...paging(body),
        withheld: {
          funding_instruments: rows.length - mine.length,
          reason: 'not_shown_by_the_funding_instrument_list_of_an_ad_account_you_can_see_in_amcp',
        },
      },
    };
  }
  if (plan.method === 'GET' && /^\/api\/v3\/product_catalogs\/[^/]+\/product_feeds$/.test(path)) {
    const {body, data: rows} = envelope(data, true);
    // The page's feeds teach ownership of each feed ID (observeReddit).
    return {
      data: {data: rows.map(feedRow), ...paging(body), secrets_removed: feedRemoved},
      observe: true,
    };
  }
  if (plan.method === 'GET' && /^\/api\/v3\/product_feeds\/[^/]+$/.test(path))
    return {data: {data: feedRow(envelope(data, false).data), secrets_removed: feedRemoved}};
  if (plan.method === 'GET' && /^\/api\/v3\/catalog_imports\/[^/]+\/report$/.test(path))
    return {
      data: {
        data: pick(envelope(data, false).data, ['expires_at']),
        secrets_removed: {report_download_link: 'removed'},
      },
    };
  return undefined;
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
