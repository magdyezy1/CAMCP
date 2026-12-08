import type {
  DelegatedHooks,
  ProviderHooks,
  ProviderVerificationRead,
  RefreshRequest,
  ScopeCallBuilder,
  ScopeContext,
} from './provider-adapter.js';
import type {CompiledRequest, Connection, Credentials, JsonObject} from './types.js';
import {readRole, type ReviewVolatile} from './review-state-core.js';
import type {Store} from './store.js';
import {MirrorError} from './errors.js';
import {createsOnPost} from './family-kit.js';
import {redditNextPage} from './reddit-paging.js';
// Writes and campaigns (wave 4c).
import type {TransportResult} from './transport.js';
import {activeUnderServingParent, pausedParentCover, servingChildImpact} from './paused-parents.js';
import {assertRedditWrite, assertRedditWriteScopes, validateRedditState} from './reddit-writes.js';
import {
  authorizeRedditPlanningRead,
  extendRedditTool,
  redditAudienceRoutes,
  redditCatalogWriteRoutes,
  redditReadRoutes,
} from './reddit-extensions.js';
import {assertRedditReportRules} from './reddit-report-rules.js';
import {redditAdPreviews} from './reddit-ad-previews.js';
import {fieldsObject} from './plain-update.js';
import type {VendorRoute} from './delegated-native.js';
import {redditAccountState, redditFundingInstrumentState} from './reddit-account-state.js';
import {
  completeRedditArguments,
  completeRedditRead,
  redditInspectRefusal,
  resolveRedditAttached,
} from './reddit-attached.js';
import {redditBulk} from './reddit-bulk-edits.js';

/** The other names Reddit's tool arguments give its native parameters. */
const redditAliases: Record<string, string[]> = {
  ad_account_id: ['account_id'],
  ad_group_id: ['adgroup_id', 'adset_id'],
  'page.size': ['page_size', 'pageSize', 'limit'],
  'page.token': ['page_token', 'pageToken', 'after', 'cursor'],
  query: ['q'],
};
/**
 * Wave 4c (transport and catalog): Reddit's part of the delegated compiler (src/delegated-native.ts). Its audience and
 * read routes join the vendor snapshot's when the snapshot holds the v3 schemas; its arguments take Reddit's own
 * aliases; its unexploded arrays are comma-separated; its bodies are checked against the published v3 schemas, a
 * report's window and fields and its breakdown rules too; its account argument may be ad_account_id, and its paths
 * name the account under /ad_accounts/.
 */
const redditDelegated: DelegatedHooks = Object.freeze({
  routes: Object.freeze({
    components: 'reddit-v3',
    list: () => [...redditAudienceRoutes, ...redditReadRoutes(), ...redditCatalogWriteRoutes()],
  }),
  aliases: (parameter: string) => redditAliases[parameter],
  joinedArrays: true as const,
  // An update sent as the fields it changes is the native `{data: fields}` body (r25-update-shapes); a body that holds `data` is the caller's own.
  plainUpdate: (route: VendorRoute, body: JsonObject) =>
    route.method === 'PATCH' && route.requestSchema && fieldsObject(body) && !Object.hasOwn(body, 'data')
      ? {
          body: {data: body},
          note: 'Plain fields sent in Reddit’s data envelope: each named field is replaced whole, a nested object included.',
        }
      : undefined,
  bodySchema: Object.freeze({
    applies: () => true,
    refusal: 'Request body does not satisfy the published Reddit API schema.',
    report(action: string, body: JsonObject) {
      if (action !== 'GET_INSIGHTS') return;
      const data = body.data;
      if (
        !/^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/.test(data.starts_at) ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/.test(data.ends_at) ||
        Date.parse(data.starts_at) >= Date.parse(data.ends_at)
      )
        throw new MirrorError(
          'INVALID_REPORT_WINDOW',
          'Reddit reports require increasing UTC timestamps aligned to complete hours.',
        );
      if (data.fields.length === 0)
        throw new MirrorError('INVALID_VENDOR_BODY', 'A Reddit report requires at least one field.');
      // Breakdown rules Reddit enforces from 2026-12-08 (PRV-04): refused here instead of by a provider 400.
      assertRedditReportRules(data);
    },
  }),
  scope: Object.freeze({
    // Anchored: a business's `/businesses/{id}/ad_accounts/query` names no ad account (r25-m8-reddit-reads-b).
    account: Object.freeze({aliases: Object.freeze(['ad_account_id']), path: /^\/api\/v3\/ad_accounts\/([^/:]+)/}),
  }),
});

/** Reddit's account-agnostic reference reads, which any bound account may make. */
const globalReads = [
  '/api/v3/time_zones',
  '/api/v3/targeting/interests',
  '/api/v3/targeting/geolocations',
  '/api/v3/targeting/communities/search',
  // r25-m8-reddit-reads: the reference reads of the targeting catalogue, the planning reach and the tracker domains. None
  // names an account, a profile or any entity of one.
  '/api/v3/industries',
  '/api/v3/targeting/carriers',
  '/api/v3/targeting/communities',
  '/api/v3/targeting/communities/suggestions',
  '/api/v3/targeting/devices',
  '/api/v3/targeting/languages',
  '/api/v3/targeting/third_party_audiences',
  '/api/v3/third_party_trackers',
  '/api/v3/channel_planning/reach',
  // r25-m8-reddit-reads-b: Get Me names no account; only its id and username are returned (redditReadPage).
  '/api/v3/me',
];
/**
 * The entities Reddit addresses by a global ID, owned once an account-scoped list or creation showed them. r25-m8-reddit-reads
 * adds the apps, pixels, custom audiences and creative assets that an account's own lists (or a profile's) show. A business
 * is owned only once a profile of the account's own list names it, and only its pixels, product catalogs and the two Query reads
 * are opened by that (businessReads): the rest of a business (its accounts list, its profiles) stays refused as before.
 * r25-m8-reddit-reads-b adds the product catalogs (shown by the business list), and their feeds, sets and imports (shown by the
 * catalog's own lists).
 */
const ownedEntity =
  /^\/api\/v3\/(campaigns|ad_groups|ads|profiles|saved_audiences|lead_gen_forms|posts|structured_posts|funding_instruments|apps|pixels|custom_audiences|creative_assets|product_catalogs|product_feeds|product_sets|catalog_imports)\/([^/]+)/;
/** An upload ID has its own namespace: `/creative_assets/uploads/{id}` must not read as the asset named "uploads". */
const uploadEntity = /^\/api\/v3\/creative_assets\/uploads\/([^/]+)$/;
/** The reads of a business a profile of the account proves: GET pixels and product catalogs, POST the two Query reads. */
const businessReads =
  /^\/api\/v3\/businesses\/([^/]+)\/(pixels|product_catalogs|ad_accounts\/query|funding_instruments\/query)$/;
/**
 * Reddit's resource scope, after the account path: its reference reads, the businesses of the selected account, and
 * an entity of a global ID the account owns.
 */
function redditResourceScope(
  plan: CompiledRequest,
  connection: Connection,
  id: string,
  {decoded, store}: ScopeContext,
) {
  if (globalReads.includes(decoded) && plan.readOnly) return true;
  // r25-g58-live-fixes (live finding 2026-12-07): the list of the user's businesses is refused for no ad_account_id filter; any bound account may read
  // it now, and the page (redditReadPage) keeps only the businesses that an account this actor sees proves, with the count of the rest.
  if (decoded === '/api/v3/me/businesses' && plan.readOnly && plan.method === 'GET') return true;
  const upload = uploadEntity.exec(decoded);
  if (upload) return store.ownsResource(connection, id, 'creative_asset_uploads/' + upload[1]);
  const business = businessReads.exec(decoded);
  if (business)
    return (
      // r25-m8-reddit-catalog-writes: the one business write is a catalog create, made under a business the account's own record or profile list proved.
      ((plan.readOnly && plan.method === (business[2]!.endsWith('query') ? 'POST' : 'GET')) ||
        (!plan.readOnly && plan.method === 'POST' && business[2] === 'product_catalogs')) &&
      store.ownsResource(connection, id, 'businesses/' + business[1])
    );
  const entity = ownedEntity.exec(decoded);
  if (!entity || !store.ownsResource(connection, id, entity[1] + '/' + entity[2])) return false;
  // SKAdNetwork availability narrows to a campaign or an ad group: each must be the account's own too.
  if (/^\/api\/v3\/apps\/[^/]+\/skan_availability$/.test(decoded))
    return (
      [
        ['campaigns', plan.query.campaign_id],
        ['ad_groups', plan.query.ad_group_id],
      ] as const
    ).every(([kind, value]) => value === undefined || store.ownsResource(connection, id, kind + '/' + value));
  return true;
}
/**
 * How long a listing or a verified creation vouches for a Reddit ID (r25-snap-ownership, lead decision (a), 2026-12-02, following Meta's Q22). A campaign, an
 * ad group and an ad are created under one ad account and the v3 spec (.mirror/VENDOR/reddit-v3.json) has no call that moves or copies one to another,
 * so six hours; profiles, saved audiences, lead forms, funding instruments and posts can be shared or re-owned and keep five minutes (undefined).
 */
export const redditOwnedFor = (kind: string): number | undefined =>
  kind === 'campaigns' || kind === 'ad_groups' || kind === 'ads' ? 6 * 60 * 60 * 1000 : undefined;
/** Ownership of entities listed by the selected account's own collections (or a profile's posts). */
function observeReddit(plan: CompiledRequest, connection: Connection, id: string, data: unknown, store: Store) {
  const d = data as JsonObject;
  // r25-m8-reddit-reads (lead decision 1, 2026-12-07): a profile of the account's own list names its business. Source: the pinned v3
  // OpenAPI (.mirror/VENDOR/reddit-v3.json, captured 2026-09-05), GET /ad_accounts/{ad_account_id}/profiles, "List Profiles By Ad
  // Account": each row of `data` has `business_id` (format uuid). That opens the business's pixels list (businessPixels).
  // r25-g58-live-fixes: the pinned Ad Account record (`components_schema_ad_account`) has `business_id` too (read 2026-12-07; the older note that it
  // named none was wrong), so the account's own record proves its business in the same way.
  const own = /^\/api\/v3\/ad_accounts\/([^/]+)$/.exec(plan.path),
    record = d?.data as JsonObject | undefined;
  if (
    own &&
    record &&
    typeof record === 'object' &&
    !Array.isArray(record) &&
    record.id === id &&
    typeof record.business_id === 'string' &&
    /^[A-Za-z0-9_-]{1,100}$/.test(record.business_id)
  )
    store.rememberResource(connection, id, 'businesses/' + record.business_id);
  if (/^\/api\/v3\/ad_accounts\/[^/]+\/profiles$/.test(plan.path) && Array.isArray(d?.data))
    for (const profile of d.data)
      if (typeof profile?.business_id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(profile.business_id))
        store.rememberResource(connection, id, 'businesses/' + profile.business_id);
  // A profile's asset library: the asset's ID is under `result`, an upload's own at the top (the upload list is by IDs the caller names).
  const library = /^\/api\/v3\/profiles\/[^/]+\/creative_assets(\/uploads)?$/.exec(plan.path);
  if (library && Array.isArray(d?.data)) {
    for (const row of d.data) {
      const asset = library[1] ? row : row?.result;
      if (typeof asset?.id === 'string' && /^[A-Za-z0-9_.-]{1,200}$/.test(asset.id))
        store.rememberResource(
          connection,
          id,
          (library[1] ? 'creative_asset_uploads/' : 'creative_assets/') + asset.id,
        );
    }
    return;
  }
  // r25-m8-reddit-reads-b: a proven business's catalogs, then a catalog's feeds, sets and imports. A row that names another business
  // or catalog (its `business_id`, `catalog_id`) is no evidence.
  const catalogList = /^\/api\/v3\/businesses\/([^/]+)\/(product_catalogs)$/.exec(plan.path),
    childList = /^\/api\/v3\/product_catalogs\/([^/]+)\/(product_feeds|product_sets|catalog_imports)$/.exec(plan.path),
    listed = catalogList ?? childList;
  if (listed && Array.isArray(d?.data)) {
    for (const row of d.data) {
      const parent = row?.[catalogList ? 'business_id' : 'catalog_id'];
      if (
        typeof row?.id === 'string' &&
        /^[A-Za-z0-9_.-]{1,200}$/.test(row.id) &&
        (parent === undefined || parent === listed[1])
      )
        store.rememberResource(connection, id, listed[2] + '/' + row.id);
    }
    return;
  }
  const collection =
    /^\/api\/v3\/ad_accounts\/[^/]+\/(campaigns|ad_groups|ads|profiles|saved_audiences|lead_gen_forms|funding_instruments|pixels|apps|custom_audiences)$/.exec(
      plan.path,
    )?.[1] ?? /^\/api\/v3\/profiles\/[^/]+\/(posts|structured_posts)$/.exec(plan.path)?.[1];
  if (collection && Array.isArray(d?.data))
    for (const entity of d.data)
      if (
        typeof entity?.id === 'string' &&
        // Apps (`com.example.app`) and custom audiences (`ca.123`) carry dots in their IDs.
        /^[A-Za-z0-9_.-]+$/.test(entity.id) &&
        (!entity.ad_account_id || entity.ad_account_id === id)
      )
        store.rememberResource(connection, id, collection + '/' + entity.id, redditOwnedFor(collection));
}
/**
 * What changes by itself in a Reddit record (R2.5 M1, L5-02): Reddit computes `modified_at`, `updated_at`, `effective_status`
 * and `delivery_status` (a write that sends one is refused as server-derived, src/reddit-writes.ts), and a pixel's
 * `last_fired_at` is its last event (PRV-06 D: a review keeps whether and how recently it fired, not the time). The status a
 * user sets is `configured_status`, which stays. A funding instrument's `billable_amount` is its outstanding debt, a meter that
 * grows with every day the account spends, and `is_servable` and `reasons_not_servable` are what Reddit computes from it
 * (`components_schema_funding_instrument` of `.mirror/VENDOR/reddit-v3.json`; no other schema of Reddit carries these three).
 */
const redditReviewVolatile: ReviewVolatile = Object.freeze([
  'modified_at',
  'updated_at',
  'effective_status',
  'delivery_status',
  'last_fired_at',
  'billable_amount',
  'is_servable',
  'reasons_not_servable',
]);
/**
 * Reddit's provider hooks (ARC-01 phase B; registered in src/provider-hooks.ts). Read classification: reports, plus
 * the PRV-07 planning and history reads (src/reddit-extensions.ts), are POST reads. Its scope: the planning reads'
 * authorizer, the reference reads, and ownership of the global IDs its account lists and creations show. A review keeps
 * a response's records and verifies a write by the entity it returned. Its write contract and state check are its
 * gateway checks (src/reddit-writes.ts).
 */
export const redditHooks: ProviderHooks = Object.freeze({
  gateway: 'reddit_native_action',
  // Its ads and their previews for amcp_ad_previews (src/ad-previews.ts).
  previews: redditAdPreviews,
  // Wave 4c (transport and catalog): its tool takes the audience and read operations AMCP adds to the captured one.
  catalog: Object.freeze({tools: Object.freeze({reddit_native_action: extendRedditTool})}),
  delegated: redditDelegated,
  // A token renewal sends the connection's descriptive User-Agent and authenticates the app with HTTP Basic, so the
  // app's ID and secret leave the form body.
  refresh: Object.freeze({
    request({body, headers}: RefreshRequest, c: Credentials, connection: Connection) {
      if (!connection.userAgent || /[\r\n]/.test(connection.userAgent))
        throw new MirrorError(
          'USER_AGENT_REQUIRED',
          'Configure a descriptive Reddit application userAgent on the connection.',
        );
      headers['User-Agent'] = connection.userAgent;
      headers.Authorization = 'Basic ' + Buffer.from(c.clientId + ':' + c.clientSecret).toString('base64');
      body.delete('client_id');
      body.delete('client_secret');
    },
  }),
  // A response's records are under data, the rest is its envelope.
  review: Object.freeze({
    snapshot: (_read: CompiledRequest, d: JsonObject) => (Object.hasOwn(d, 'data') ? {data: d.data} : d),
    // The ad account a write is made in (the role `account`) is kept to its identity (S3-3): it carries no balance, and
    // what changes by itself in it is `modified_at`, which the table drops; the rest of its row is not what a write depends on.
    // The funding instrument a campaign names (the role `reference`, S3-4) is kept to what the campaign depends on: its meter
    // and its computed servable state grow and flip as the account spends.
    identity(read: CompiledRequest, d: JsonObject) {
      const role = readRole(read);
      if (role === 'account' && d.data && typeof d.data === 'object' && !Array.isArray(d.data))
        return {data: redditAccountState(d.data)};
      if (role === 'reference' && Array.isArray(d.data)) return {data: d.data.map(redditFundingInstrumentState)};
      return undefined;
    },
    volatile: redditReviewVolatile,
    verification(
      plan: CompiledRequest,
      result: JsonObject,
      read: (path: string, query?: JsonObject) => CompiledRequest,
    ): ProviderVerificationRead[] {
      const b = (plan.body ?? {}) as JsonObject,
        d = result.data ?? {};
      const kind = plan.method === 'POST' ? plan.path.split('/').at(-1) : plan.path.split('/').at(-2),
        id = d.data?.id;
      if (!id) return [];
      return [{read: read('/api/v3/' + kind + '/' + id), expected: b.data, id}];
    },
    observed: (_plan: CompiledRequest, data: JsonObject) => data.data,
  }),
  scope: Object.freeze({
    authorizers: Object.freeze([
      Object.freeze({
        name: 'reddit_planning_read',
        stage: 'before_families' as const,
        claims: (p: CompiledRequest) => p.gateway === 'reddit_native_action' && p.readOnly && p.method === 'POST',
        authorize: authorizeRedditPlanningRead,
      }),
    ]),
    resource: redditResourceScope,
    ownershipReads(path: string, account: string, connectionId: string, _t: string | undefined, _c: ScopeCallBuilder) {
      const kind = /^\/api\/v3\/(campaigns|ad_groups|ads)\//.exec(path)?.[1],
        action =
          kind &&
          ({campaigns: 'LIST_CAMPAIGNS', ad_groups: 'LIST_AD_GROUPS', ads: 'LIST_ADS'} as Record<string, string>)[kind];
      // r25-m8-reddit-reads: the read that shows an app, pixel, custom audience, or the account's business.
      const account_ops = /^\/api\/v3\/(apps|pixels|custom_audiences)\//.exec(path)?.[1],
        accountAction = account_ops
          ? (
              {
                apps: 'LIST_APPS_BY_AD_ACCOUNT',
                pixels: 'LIST_PIXELS',
                custom_audiences: 'LIST_CUSTOM_AUDIENCES',
              } as Record<string, string>
            )[account_ops]
          : // The business of a catalog, feed, set or import is proven the same way: through a profile of the account (its business_id).
            businessReads.test(path) ||
              /^\/api\/v3\/(product_catalogs|product_feeds|product_sets|catalog_imports)\//.test(path)
            ? 'LIST_PROFILES_BY_AD_ACCOUNT'
            : undefined;
      if (accountAction)
        return [
          {
            tool: 'reddit_native_action',
            arguments: {
              operation: 'reddit_account_ops',
              arguments: {action: accountAction, account_id: account, connection_id: connectionId},
            },
          },
        ];
      return action
        ? [
            {
              tool: 'reddit_native_action',
              arguments: {
                operation: 'reddit_campaign_ops',
                arguments: {action, account_id: account, connection_id: connectionId},
              },
            },
          ]
        : [];
    },
    // A catalog, feed, set or import is proven by a chain of lists, not by the profiles alone (r25-m8-reddit-reads-b, lead review S3).
    ownershipRefusal(template: string | undefined) {
      const [, field] =
        /^\/api\/v3\/(?:product_catalogs|product_feeds|product_sets|catalog_imports)\/\{(catalog_id|feed_id|product_set_id|import_id)\}/.exec(
          template ?? '',
        ) ?? [];
      if (!field) return undefined;
      return {
        field,
        message:
          'A catalog is readable through the business of the ad account: list the account’s profiles first (LIST_PROFILES_BY_AD_ACCOUNT proves the business), then that business’s catalogs (LIST_PRODUCT_CATALOGS with its business_id)' +
          (field === 'catalog_id'
            ? ''
            : ', then the catalog’s own list (LIST_PRODUCT_FEEDS, LIST_PRODUCT_SETS or LIST_CATALOG_IMPORTS with catalog_id)') +
          '. Page through a list if the ID is not on the first page; each ID it returns is usable for five minutes.',
      };
    },
    observe: observeReddit,
    // Only an accepted, account/profile-bound original creation may authorize a job read.
    observeCreated(plan: CompiledRequest, connection: Connection, id: string, d: JsonObject, store: Store) {
      const kind = /^\/api\/v3\/ad_accounts\/[^/]+\/(campaigns|ad_groups|ads|saved_audiences|lead_gen_forms)$/.exec(
          plan.path,
        )?.[1],
        entity = d?.data;
      if (
        kind &&
        typeof entity?.id === 'string' &&
        /^[A-Za-z0-9_-]{1,128}$/.test(entity.id) &&
        entity.ad_account_id === id
      )
        store.rememberResource(connection, id, kind + '/' + entity.id, redditOwnedFor(kind));
    },
  }),
  reads: Object.freeze({
    postRead: (_plan: CompiledRequest, pathname: string) =>
      /^\/api\/v3\/ad_accounts\/[^/]+\/(?:reports|history|forecasting\/audience_and_delivery_estimates)$/.test(
        pathname,
      ) ||
      [
        '/api/v3/forecasting/bid_suggestions',
        '/api/v3/targeting/keyword_suggestions',
        // r25-m8-reddit-reads: the two validations are POST reads.
        '/api/v3/targeting/keyword_validations',
        '/api/v3/targeting/geolocations_validations',
      ].includes(pathname) ||
      // r25-m8-reddit-reads-b: the two Query reads of a business are POST reads (the filter is in the body).
      /^\/api\/v3\/businesses\/[^/]+\/(?:ad_accounts|funding_instruments)\/query$/.test(pathname),
  }),
  paging: Object.freeze({
    nextPage: redditNextPage,
  }),
  accountRead: Object.freeze({
    plan(read: CompiledRequest, id: string) {
      read.path = '/api/v3/ad_accounts/' + id;
      return read;
    },
  }),
  wire: Object.freeze({
    // Reddit requires a descriptive application User-Agent on every request.
    connectionHeaders(headers: Record<string, string>, connection: Connection) {
      if (!connection.userAgent || /[\r\n]/.test(connection.userAgent))
        throw new MirrorError(
          'USER_AGENT_REQUIRED',
          'Configure a descriptive Reddit application userAgent on the connection.',
        );
      headers['User-Agent'] = connection.userAgent;
    },
  }),
  // Workbook reporting (ARC-01, reporting; src/report-resource-scope.ts): delegated Reddit routes identify their exact
  // ad-account parent by ad_account_id. Scope never comes from a campaign or ad child ID or an arbitrary HTTP path.
  reportScope: Object.freeze({
    account: (kind: unknown, value: string) =>
      kind === 'account' && /^[A-Za-z0-9_-]{1,200}$/.test(value) ? value : undefined,
    // Wave 4c round 6 (w4c-arc6-reporting): the selectors src/workbook-repository.ts projects: an account ID or ad
    // account ID field of the arguments, their params or path_params; no body makes them invalid.
    selectors: Object.freeze({
      order: 5,
      groups: Object.freeze([
        Object.freeze({
          paths: Object.freeze(['$', '$.params', '$."path_params"']),
          keys: Object.freeze(['accountid', 'adaccountid']),
        }),
      ]),
      otherwise: 'account',
    }),
  }),
  // What a write leaves out that the ad account's own lists settle: a post's author, a conversion pixel, a campaign's funding instrument
  // (src/reddit-attached.ts; r25-auto-xrg, owner 2026-12-01). The review's own reads below stay the proof.
  automatic: Object.freeze({
    resolve: resolveRedditAttached,
    completeArguments: completeRedditArguments,
    inspectRefusal: redditInspectRefusal,
    // The business of a business read (r25-g58-live-fixes).
    completeRead: completeRedditRead,
  }),
  // Writes and campaigns (wave 4c): its write contract decides alone, and its state check is the exact-target check.
  // Its family reads pages with src/reddit-paging.ts, not src/pagination.ts, so this adapter imports them in no cycle.
  checks: Object.freeze({
    contract: assertRedditWrite,
    state: Object.freeze({
      target: (read: CompiledRequest, result: TransportResult) => validateRedditState(read, result),
    }),
  }),
  // Its review needs adsread and adsedit on the connection, before the family's scope check (src/write-review.ts).
  // Reddit creates with a POST and updates with a PATCH: every POST its review accepts creates (R2.5 S2-2).
  writes: Object.freeze({
    // "Set field F to V on these entities" (src/bulk-edits.ts, r25-bulk-edits).
    bulk: redditBulk,
    writeScopes: assertRedditWriteScopes,
    operation: createsOnPost,
    // An ad group or ad created ACTIVE under parents the review reads ACTIVE serves at once: it asks for the spend flag (r25-snap-shapes item 4).
    activatesUnderServingParent: activeUnderServingParent,
    // r25-m13-x-linkedin (owner 2026-11-19, on every provider the API allows): one created ACTIVE under a parent the review reads PAUSED (an ad: its
    // ad group or its campaign) serves nothing, so it asks no spend flag, which `everyWriteConfirmsSpend` would otherwise ask. allow_activation still refuses it.
    pausedChildCreation: pausedParentCover,
    impact: (plan: CompiledRequest, state: unknown[]) => servingChildImpact('reddit', plan, state),
  }),
  // Wave 4c round 6 (w4c-arc6-versions): its catalog has write actions, which its gateway previews or refuses
  // (src/tool-notes.ts).
  notes: Object.freeze({delegatedWrites: true as const}),
  // Wave 4c round 6 (w4c-arc6-tables): its rows of the shared tables (src/provider-hooks.ts orders them). Its account
  // aliases (src/parameters.ts).
  parameters: Object.freeze({accountAliases: Object.freeze(['account_id', 'ad_account_id'])}),
});
