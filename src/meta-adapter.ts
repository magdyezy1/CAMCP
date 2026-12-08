import type {
  CatalogHooks,
  CompileHooks,
  ExpectState,
  ProviderHooks,
  ProviderVerificationRead,
  ScopeCallBuilder,
  ScopeContext,
  StateTarget,
} from './provider-adapter.js';
import type {CompiledRequest, Connection, JsonObject} from './types.js';
import {metaEnumRules} from './meta-enums.js';
import type {ReviewVolatile} from './review-state-core.js';
import {flatResourceTelemetry} from './review-flat-telemetry.js';
import type {Store} from './store.js';
import type {TransportResult} from './transport.js';
// The write-shape and state refusals keep the write stages' own helper (src/write-common.ts).
import {fail} from './write-common.js';
import {
  metaActionOverride,
  validateMetaAdSetPromotedObject,
  validateMetaCampaign,
  validateMetaV26,
} from './meta-contracts.js';
import {extendMetaPostWorkflow} from './meta-post-extensions.js';
import {metaRuleActions} from './meta-rule-routes.js';
import {metaActivityActions} from './meta-activities.js';
import {metaCreativeFeaturesObserved} from './meta-creative-features.js';
import {
  activeUnderServingParent,
  pausedParentChildStatuses,
  pausedParentCover,
  servingChildImpact,
} from './paused-parents.js';
import {currentMetaCapture, metaActionVersion, metaApiVersion, metaPrefix, metaRoute} from './meta-version.js';
import {metaRejectionIsNonApplied} from './meta-write-rejection.js';
import {MirrorError} from './errors.js';
import {metaAbsent} from './meta-catalogs.js';
import {metaOwnedFor, metaOwnedMs} from './meta-ownership.js';
import {metaCopiedIds} from './meta-copies.js';
import {accountListCall, normalizeAccount} from './account-id.js';
import {metaAdLibraryRead} from './meta-ad-library-contract.js';
import {assertMetaLabelScope, metaLabelIdentities} from './meta-label-writes.js';
import {
  authorizeMetaCatalogRead,
  metaCatalogRefusal,
  metaCatalogRoute,
  observeMetaCatalogs,
} from './meta-catalog-reads.js';
import {
  authorizeMetaDatasetRead,
  authorizeMetaPixelNodeRead,
  metaDatasetRead,
  metaPixelNodeRead,
  observeMetaPixels,
} from './meta-dataset-scope.js';
import {
  boundedWait,
  errorInteger,
  errorMinute,
  errorObject,
  metaRegainAccessMs,
  providerReference,
  type ProviderErrorCandidate,
} from './provider-error-core.js';
import type {ProviderErrorClass, ProviderErrorContext, ProviderErrorInput} from './provider-error-taxonomy.js';
// Writes and campaigns (wave 4c).
import {
  buildMetaWebsiteRecipe,
  metaDependencyEvidence,
  metaWebsiteRecipeContext,
  metaWebsiteRecipes,
} from './meta-website-recipes.js';
import {metaWriteShapeBefore} from './meta-write-shape.js';
import type {ReviewStateContext} from './provider-adapter.js';
import {metaAdSetAudienceChoice} from './meta-contracts.js';
import {metaPixelLookups} from './meta-pixel-ownership.js';
import {metaCreativeComplete, metaCreativeCreate, metaCreativeState} from './meta-creative-state.js';
import {metaOwnBusiness, metaStudyCreateAction} from './meta-split-tests.js';
import {metaOperation, metaStateReads} from './meta-state-reads.js';
import {metaAccountNotices} from './meta-account-status.js';
import {metaCreativeImpact} from './meta-creative-features.js';
import {metaTargetingAsSent, metaTimesAsSent} from './meta-targeting-readback.js';
import {
  metaTargetingPatchImpact,
  metaTargetingPatchNotesOf,
  metaTargetingPatchUnmerged,
  validateMetaTargetingPatch,
} from './meta-targeting-patch.js';
import {canonicalAssetFeedSpec, metaCreativeStoredLinks, metaCreativeStoredName} from './meta-creative-assets.js';
import {metaActivationGates, metaActivationRecord, metaActivationSteps} from './meta-recipe-activation.js';
import {metaPreflight} from './meta-preflight.js';
import type {MutationResponse} from './provider-adapter.js';
import {metaCreated, metaNamedTargets} from './meta-write-reconciliation.js';
// Wave 4c round 6 (w4c-arc6-versions): the versions its configuration may name, and the catalog's action.
import {metaApiVersions} from './meta-version.js';
import type {Action} from './types.js';
// Wave 4c round 6 (w4c-arc6-catalog).
import {metaCatalogIngestion} from './meta-catalog-ingestion.js';
import {metaAdPreviews} from './meta-ad-previews.js';
import {metaInsightsRead, metaUsage} from './meta-usage.js';
import {metaBulk} from './meta-bulk-edits.js';

const obj = (v: unknown): JsonObject => (v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : {});

// Meta Graph and Marketing API error codes (developers.facebook.com: Graph API "Handling Errors" and Marketing API
// "Rate Limiting", read 2026-10-08, and again 2026-12-06 by r25-tiktok-error-truths: https://developers.facebook.com/docs/graph-api/overview/rate-limiting/,
// which also lists 32 (Pages API, user token), 80001 (Pages), 80002 (Instagram), 80005 (LeadGen), 80006 (Messenger), 80008 (WhatsApp Business Management) and
// 80009 (Catalog Management)). Only these documented codes are mapped (and the two observed account subcodes below); every other Meta code keeps its HTTP classification with layer `unknown`.
const metaThrottles = new Set([4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008, 80009, 80014]);
/** The ad-account-level throttle subcodes Meta documents for codes 17 and 613. */
const metaAccountSubcodes = new Set([2446079, 1487742]);
/**
 * The subcodes under Meta's code 200 that the gate-63 live checks (2026-12-08) met when a write was refused because the ad account itself would not take changes:
 * 2490592 ("Ad account not writable") and 4841021 ("Ad account can't be edited"). Meta's Marketing API error reference (https://developers.facebook.com/docs/marketing-api/error-reference/,
 * read 2026-12-08) lists neither, so they are mapped on that observation alone and reported `documented: false`. The same page names no other subcode of this meaning:
 * 1404163 ("You're no longer allowed to use Facebook Products to advertise") restricts the advertiser, and 2654 with subcode 1713092 ("No write permission for this ad
 * account") is a role on the account; neither is read here. The layer is `account_state`: the grant is not what Meta refuses, so no reauthorization helps.
 */
const metaAccountNotWritableSubcodes = new Set([2490592, 4841021]);
/** A Meta refusal, classified from its documented codes (PRV-01); every Meta refusal is classified here. */
function classifyMetaError(input: ProviderErrorInput, context: ProviderErrorContext): ProviderErrorClass {
  const {headers, readOnly} = input,
    {base, legacyCode, legacyRetryable, layerOf} = context,
    error = errorObject(errorObject(input.body).error);
  const code = errorInteger(error.code),
    subcode = errorInteger(error.error_subcode),
    meta = {...base, ...(subcode !== undefined ? {providerSubcode: subcode} : {})};
  if (code === 190)
    return {...meta, code: 'REAUTHORIZATION_REQUIRED', layer: 'credential', retryable: false, documented: true};
  // Code 200 is in the permission range below, but these two subcodes say the account is what refuses, not the login's grant.
  if (code === 200 && subcode !== undefined && metaAccountNotWritableSubcodes.has(subcode))
    return {
      ...meta,
      code: 'PROVIDER_ACCOUNT_NOT_WRITABLE',
      layer: 'account_state',
      retryable: false,
      documented: false,
    };
  if (code !== undefined && (code === 10 || (code >= 200 && code <= 299)))
    return {...meta, code: 'PROVIDER_PERMISSION_MISSING', layer: 'consent', retryable: false, documented: true};
  if (code !== undefined && metaThrottles.has(code)) {
    // 32 is a Pages-API limit of the user or app token, never of the whole login: the plan's ad account is the narrowest scope here.
    const account = code >= 80000 || code === 32 || (subcode !== undefined && metaAccountSubcodes.has(subcode));
    return {
      ...meta,
      code: 'PLATFORM_RATE_LIMIT',
      layer: 'rate_limit',
      retryable: readOnly || legacyRetryable,
      retryAfterMs: boundedWait(
        Math.max(metaRegainAccessMs(headers.get('x-business-use-case-usage')) ?? errorMinute, input.retryAfterMs ?? 0),
      ),
      cooldownScope: account ? 'account' : 'login',
      documented: true,
    };
  }
  return {
    ...meta,
    code: legacyCode,
    layer: layerOf(legacyCode),
    // Meta marks a temporary failure is_transient; a read may be retried, a write never is.
    retryable: legacyRetryable || (readOnly && error.is_transient === true),
    documented: false,
  };
}
/**
 * Code 100 is Meta's "Invalid parameter" (the Marketing API error reference, https://developers.facebook.com/docs/marketing-api/error-reference/,
 * read 2026-12-07, which lists subcodes 33, 1487694, 1752129, 3858258 and 5234001 under it). Subcode 33 ("Unsupported post request") is the one
 * the page says usually means the token's system user lacks permissions on the asset, so it is not read as a caller argument.
 * (The Graph "Handling Errors" page, read the same day, does not list code 100.)
 */
const metaInvalidParameter = (input: ProviderErrorInput): boolean => {
  const error = errorObject(errorObject(input.body).error);
  return errorInteger(error.code) === 100 && errorInteger(error.error_subcode) !== 33;
};
/**
 * Meta's provider hooks (ARC-01 phase B; registered in src/provider-hooks.ts). Read classification: a Graph batch is
 * never a read, and an account's value rule sets are a documented read whose path holds "set". The account read is the
 * ad account node with its status, currency and time zone, which the response is.
 */
/** The account edges whose lists and creations are ownership evidence for the global IDs they return. */
const ownedCollections = /^\/v[^/]+\/act_[^/]+\/(campaigns|adsets|ads|adcreatives|customaudiences)$/;
/** The typed list read that establishes a typed action's object, by its route parameter (MCP-09). */
const typedLists: Record<string, string> = {
  campaign_id: 'meta_campaign_list',
  ad_set_id: 'meta_adset_list',
  ad_id: 'meta_ad_list',
  creative_id: 'meta_creative_list',
  custom_audience_id: 'meta_custom_audience_list',
};
/**
 * A minimal identity probe for named ads; every other unknown node still needs collection ownership. Only the previews
 * tool sends it (the service marks a read a first-party workflow sends as `nested`): a caller's own call of the same
 * read is an ordinary node read, which needs the node's ownership before anything is sent, so a reader limited to one
 * client learns nothing about an ad outside their access set (F-L3-03).
 */
function metaAdIdentityRead(plan: CompiledRequest): string | undefined {
  if (
    plan.gateway !== 'meta_native_action' ||
    plan.action !== 'meta_ad_id_get' ||
    plan.method !== 'GET' ||
    !plan.readOnly ||
    plan.specialTransport ||
    (plan.body !== undefined && plan.body !== null) ||
    (plan.origin && plan.origin !== 'https://graph.facebook.com') ||
    Object.keys(plan.query).length !== 1 ||
    plan.query.fields !== 'id,account_id'
  )
    return undefined;
  return metaRoute('([1-9][0-9]{0,31})$').exec(plan.path)?.[1];
}
/**
 * A failed identity probe as it may be kept in the audit and returned (src/provider-workflows.ts safeError). An ad that is
 * another account's (the observer's refusal below) and an ad Meta says does not exist or cannot be loaded are one refusal,
 * "Not in this account": which of the two it was is not the caller's to learn, and the audit rows are the caller's too, since
 * the activity history shows a reader the error of every failed request on the accounts they reach (NF-2). A failure that
 * says nothing about whose ad it is, and every other read, keeps its error.
 */
export function metaAdIdentityRefusal(plan: CompiledRequest, error: unknown): unknown {
  if (!plan.nested || !metaAdIdentityRead(plan)) return error;
  if (!(error instanceof MirrorError) || (error.code !== 'ACCOUNT_SCOPE_MISMATCH' && !metaAbsent(error))) return error;
  return new MirrorError('ACCOUNT_SCOPE_MISMATCH', 'Not in this account', {}, 403);
}
/**
 * `meta_me_adaccounts_get` (GET me/adaccounts) names no account, and what Meta answers is the login user's accounts, which are not the
 * accounts this workspace grants: sent as it is, it would show accounts outside the caller's client access set. AMCP binds every
 * native read to one granted account, and amcp_platform_workspace list_accounts already answers from its own records within the
 * caller's access set, so this read is refused before anything is sent (and before any account is asked for, so that with an
 * account_id or on a login of one account it is not left to the scope guard, which could name no read) with the call that lists
 * them (r25-fr-meta-reads A6, the owner's friction report of 2026-11-26). The code is the one the call always drew.
 */
export function validateMetaAccountList(plan: CompiledRequest): void {
  if (plan.gateway !== 'meta_native_action' || plan.action !== 'meta_me_adaccounts_get') return;
  throw new MirrorError(
    'ACCOUNT_REQUIRED',
    'Meta’s own account list names no account, so AMCP does not send it. List the accounts this connection grants with details.next_call.',
    {gateway: plan.gateway, action: plan.action, next_call: accountListCall(plan.gateway)},
    403,
  );
}
/** Meta's ownership learning from a successful account-scoped read or an exact identity proof. */
function observeMeta(plan: CompiledRequest, connection: Connection, id: string, data: unknown, store: Store) {
  observeMetaPixels(plan, connection, id, data, store);
  observeMetaCatalogs(plan, connection, id, data, store);
  const d = data as JsonObject;
  const probe = plan.nested ? metaAdIdentityRead(plan) : undefined;
  if (probe) {
    if (!d || d.id !== probe || d.account_id !== id)
      throw new MirrorError('ACCOUNT_SCOPE_MISMATCH', 'Not in this account', {}, 403);
    // The store's five minutes: the ID is the previews tool's caller's, and a creative or an audience of the account answers the probe as an
    // ad does, so what it proves is no ad's six hours (the security review of r25-fr-window, 2026-11-27, F2).
    store.rememberResource(connection, id, probe);
  }
  if (ownedCollections.test(plan.path) && Array.isArray(d?.data)) {
    // Explicit foreign ownership can never grant access, even on an account edge. Audience lists additionally
    // show shared resources, so they require an explicit matching account rather than relying on the edge.
    const audiences = plan.path.endsWith('/customaudiences');
    for (const entity of d.data)
      if (
        typeof entity?.id === 'string' &&
        /^\d+$/.test(entity.id) &&
        (entity.account_id === undefined
          ? !audiences
          : typeof entity.account_id === 'string' && normalizeAccount(plan.gateway, entity.account_id) === id)
      )
        store.rememberResource(connection, id, entity.id, metaOwnedFor(plan.path));
  }
  // The account's value rule set list is ownership evidence for later edits and deletion of those sets by ID.
  if (metaRoute('act_\\d+/value_rule_set$').test(plan.path) && Array.isArray(d?.data)) {
    for (const set of d.data)
      if (typeof set?.id === 'string' && /^\d+$/.test(set.id)) store.rememberResource(connection, id, set.id);
  }
  if (metaRoute('act_\\d+/adlabels$').test(plan.path)) {
    const labels = metaLabelIdentities(d, id);
    for (const label of labels) store.rememberResource(connection, id, label);
  }
}

/** The name a creative write sent, by its verification read (the read object is the key its read-back is shaped by). */
const sentCreativeNames = new WeakMap<CompiledRequest, string>();
/** The object_story_spec a creative write sent, by its verification read: a bare-origin link Meta reads back with "/" is the sent link. */
const sentCreativeStories = new WeakMap<CompiledRequest, JsonObject>();
/** The targeting an ad set write sent, by its verification read: Meta's read adds names to places and interests (src/meta-targeting-readback.ts). */
const sentTargetings = new WeakMap<CompiledRequest, JsonObject>();
/** What a write that sent a start_time or end_time sent, by its verification read: the same instant in another offset is the time sent (src/meta-targeting-readback.ts). */
const sentTimes = new WeakMap<CompiledRequest, JsonObject>();
/** The read that shows a Meta write took effect: its node, read back with the fields the write sent. */
function metaVerification(
  plan: CompiledRequest,
  result: JsonObject,
  read: (path: string, query?: JsonObject) => CompiledRequest,
): ProviderVerificationRead[] {
  const b = (plan.body ?? {}) as JsonObject,
    d = result.data ?? {};
  const id = String(d.id ?? plan.path.split('/').at(-1));
  if (!/^\d+$/.test(id)) return [];
  const expected = {...b};
  delete expected.execution_options;
  // A form post may carry targeting as a JSON string: it is compared as the object it holds.
  if (typeof expected.targeting === 'string')
    try {
      const parsed = JSON.parse(expected.targeting);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) expected.targeting = parsed;
    } catch {
      // Left as sent: a string that is no object is compared whole.
    }
  if (expected.creative?.creative_id) expected.creative = {id: expected.creative.creative_id};
  // Meta's reference does not say whether a creative read returns destination_spec (the owner's condition of
  // 2026-09-29: verify it on read-back, else against the write response, never silently). The Advantage+ creative
  // feature choices (PRV-06 C) are compared the same way, and the features Meta shows on its own are reported.
  // A creative's asset_feed_spec is compared in its canonical form (the same one metaObserved gives the read), since Meta
  // may reorder its lists and add ids to its labels (r25-fr-meta-creatives).
  if (expected.asset_feed_spec && typeof expected.asset_feed_spec === 'object')
    expected.asset_feed_spec = canonicalAssetFeedSpec(expected.asset_feed_spec);
  const creative = /\/adcreatives$/.test(plan.path),
    readOptional = creative
      ? [
          'destination_spec',
          'degrees_of_freedom_spec',
          'asset_feed_spec',
          'product_set_id',
          'contextual_multi_ads',
          'creative_sourcing_spec',
        ].filter(field => Object.hasOwn(expected, field))
      : [];
  const verifyRead = read(metaPrefix + id, {fields: ['id', ...Object.keys(expected)].join(',')});
  if (expected.targeting && typeof expected.targeting === 'object') sentTargetings.set(verifyRead, expected.targeting);
  if (typeof expected.start_time === 'string' || typeof expected.end_time === 'string')
    sentTimes.set(verifyRead, expected);
  // Meta appends its own suffix to a stored creative name (r25-fr-meta-fix F); the rename gets the same rule as a precaution.
  if ((creative || /^meta_creative(_id)?_update$/.test(plan.action)) && typeof expected.name === 'string')
    sentCreativeNames.set(verifyRead, expected.name);
  if (creative && expected.object_story_spec && typeof expected.object_story_spec === 'object')
    sentCreativeStories.set(verifyRead, expected.object_story_spec);
  return [
    {
      read: verifyRead,
      expected,
      id,
      ...(readOptional.length ? {readOptional} : {}),
      ...(creative && Object.hasOwn(expected, 'degrees_of_freedom_spec')
        ? {observe: (actual: unknown) => metaCreativeFeaturesObserved(expected, actual)}
        : {}),
    },
  ];
}

/** A route template whose first segment is the ad account without its `act_` prefix. */
const metaBareAccount = /^\/v[^/]+\/\{ad_account_id\}(?:\/|$)/;
/**
 * Wave 4c (transport and catalog): Meta's part of the catalog compiler (src/compiler.ts). Its `fields` lists are one
 * comma-separated value; an ad account path takes the account ID without its act_ prefix (the template adds it); a
 * Graph batch carries other requests, so it is never a read.
 */
const metaCompile: CompileHooks = Object.freeze({
  joinedFields: true as const,
  accountValues(values: JsonObject, _accountId: string, route: string) {
    // The ad account's Graph node is act_<id>. A template that shows the prefix takes the ID without it. 69 captured reads name the
    // account as a bare `{ad_account_id}` (a documentation example that left the prefix out): they take it with the prefix, whichever
    // spelling the caller sent, or account_id "123" was sent as /123/insights, which the scope guard takes for an object ID
    // (r25-fr-meta-reads D5, the owner's friction report of 2026-11-26).
    const bare = metaBareAccount.test(route);
    if (bare || route.includes('act_{ad_account_id}'))
      values.ad_account_id = String(values.ad_account_id).replace(/^act_/, '');
    if (bare) values.ad_account_id = 'act_' + values.ad_account_id;
  },
  // A Meta node ID is one path segment. An edge, a dot segment or a delimiter inside one is part of the path the server reads:
  // ad_id "act_123/activities" was sent as /v26.0/act_123%2Factivities, past the checks of the activity read (r25-fr-meta-reads, the
  // review's S3). Only Meta's placeholders are checked here: all 586 are IDs, where Google Ads' patterned ones ({name=customers/*})
  // and the delegated Google tools' reserved ones ({+path}) hold slashes by design.
  pathValues(values: JsonObject, route: string, action: string) {
    // A split test that names no business is created on the ad account's own (r25-auto-meta-snap, owner 2026-12-01): the compile cannot
    // read the account, so the path holds a name for it that the review replaces with the business the account read returns, before it
    // is fingerprinted (src/meta-split-tests.ts); a study that names its business is as it was, and no other action is touched.
    if (
      action === metaStudyCreateAction &&
      (values.business_id === undefined || values.business_id === null || values.business_id === '')
    )
      values.business_id = metaOwnBusiness;
    for (const [, name] of route.matchAll(/\{\+?([^{}=]+)(?:=[^{}]+)?\}/g)) {
      const value = values[name!];
      if (typeof value === 'string' && /[/\\?#]|%2f|%5c|\.\./i.test(value))
        throw new MirrorError('INVALID_PATH_PARAMETER', 'Unsafe path parameter.', {parameter: name});
    }
  },
  batchParameter: 'batch',
});

/**
 * Wave 4c (transport and catalog): Meta's part of the catalog registry (src/catalog.ts). AMCP's native workflow tool
 * takes Meta's post workflow; its captured actions take their documented overrides; it documents rule update and
 * delete beyond the captured catalog, which maps only creation (src/meta-ad-rules.ts).
 */
/**
 * Meta's curated spelling (T7; the lead's decision (b) of the review, 2026-11-15): the ad account's read named without its
 * path-parameter word, which no generic rule produces. One read, one action; the generator holds it to its own rules (unique, no
 * exact name, a read only).
 */
const metaActionAliases = (a: Action): readonly string[] => {
  const name = a.canonical_name || a.name;
  // The activity read (r25-fr-meta-reads A5) is guessed both with and without the path-parameter word.
  return name === 'meta_ad_account_id_get'
    ? ['meta_ad_account_get']
    : name === 'meta_ad_account_id_activities_get'
      ? ['meta_ad_account_activities_get']
      : [];
};
const metaCatalog: CatalogHooks = Object.freeze({
  tools: Object.freeze({amcp_native_action: extendMetaPostWorkflow}),
  aliases: metaActionAliases,
  action: metaActionOverride,
  supplemental: Object.freeze({actions: [...metaRuleActions, ...metaActivityActions], requires: 'catalog' as const}),
  // Its captured catalog is read at the Graph API version AMCP sends (src/catalog-versions.ts).
  version: Object.freeze({version: metaApiVersion, action: metaActionVersion, capture: currentMetaCapture}),
});

/**
 * What changes by itself in a Meta answer (R2.5 M1, L5-02 and L3-14). A Graph node is a flat resource of the fields the
 * read selected, so the flat-resource names apply (`effective_status`, `updated_time`, `delivery_status`, `insights`);
 * beyond them Meta's meters, counters and delivery diagnostics, which no edit changes: an account's `amount_spent` and
 * `balance`, `spend`, `delivery_info`, `learning_stage_info`, `issues_info`, an ad's `ad_review_feedback`, an audience's
 * `approximate_count_*` and a catalog's `product_count`. Meta's reads select named fields only, so none of these is asked
 * for by a state read; tests/review-meta-volatile-lint.test.mjs holds the reads to that, and this table is the second guard
 * (a family that selects one to decide something projects it away: a catalog's count becomes whether it has products).
 */
const metaReviewVolatile: ReviewVolatile = Object.freeze([
  ...flatResourceTelemetry,
  'amount_spent',
  'balance',
  'spend',
  'delivery_info',
  'learning_stage_info',
  'issues_info',
  'ad_review_feedback',
  'approximate_count_*',
  'product_count',
]);

export const metaHooks: ProviderHooks = Object.freeze({
  gateway: 'meta_native_action',
  compile: metaCompile,
  catalog: metaCatalog,
  checks: Object.freeze({
    enums: metaEnumRules,
    // Meta's campaign and v26 request rules come first.
    request(plan: CompiledRequest) {
      validateMetaCampaign(plan);
      validateMetaTargetingPatch(plan);
      validateMetaV26(plan);
      validateMetaAdSetPromotedObject(plan);
    },
    shape: Object.freeze({
      // Writes and campaigns (wave 4c): a creative's own contract, no budget schedules and no inline creatives, before
      // the generic checks (src/meta-write-shape.ts).
      before: metaWriteShapeBefore,
      // Ad sets and ads may start active under a parent the review reads as paused (paused-parents.ts, the owner's decision of 2026-09-29).
      // r25-active-campaigns (owner 2026-12-02): a campaign may start ACTIVE too, with spend_change_confirmed and the owner's allow_activation.
      after(plan: CompiledRequest, body: JsonObject, expect: ExpectState) {
        if (/^\/v[^/]+\/act_[^/]+\/(campaigns|adsets|ads)$/.test(plan.path) && plan.method === 'POST')
          expect(body, 'status', pausedParentChildStatuses(plan) ?? ['PAUSED', 'ACTIVE']);
      },
    }),
    // A node read names its ID last; a status asked for must be returned.
    state: Object.freeze({
      target(read: CompiledRequest, _result: TransportResult, data: JsonObject, {sameIds, target}: StateTarget) {
        sameIds([String(data.id).replace(/^act_/, '')], [target()]);
        if (String(read.query.fields).split(',').includes('status') && !Object.hasOwn(data, 'status'))
          fail('STATE_READ_FAILED', 'Meta did not return the requested target status.');
      },
    }),
  }),
  review: Object.freeze({
    verification: metaVerification,
    volatile: metaReviewVolatile,
    // A creative read back with an asset_feed_spec shows it in the canonical form the verification compares.
    observed(read: CompiledRequest, data: JsonObject) {
      const sent = sentCreativeNames.get(read);
      if (sent !== undefined && Object.hasOwn(data, 'name'))
        data = {...data, name: metaCreativeStoredName(sent, data.name)};
      const targeting = sentTargetings.get(read);
      if (targeting !== undefined && Object.hasOwn(data, 'targeting'))
        data = {...data, targeting: metaTargetingAsSent(targeting, data.targeting)};
      const times = sentTimes.get(read);
      if (times !== undefined) data = metaTimesAsSent(times, data);
      const story = sentCreativeStories.get(read);
      if (story !== undefined && Object.hasOwn(data, 'object_story_spec'))
        data = {...data, object_story_spec: metaCreativeStoredLinks(story, data.object_story_spec)};
      return data.asset_feed_spec && typeof data.asset_feed_spec === 'object'
        ? {...data, asset_feed_spec: canonicalAssetFeedSpec(data.asset_feed_spec)}
        : data;
    },
  }),
  reads: Object.freeze({
    batch: (key: string) => key === 'batch',
    // GET act_<id>/value_rule_set. The fixed act_ path binds it, so it has no authorizer of its own.
    qualifiedRead: (p: CompiledRequest) =>
      (!p.origin || p.origin === 'https://graph.facebook.com') && metaRoute('act_\\d+/value_rule_set$').test(p.path),
  }),
  scope: Object.freeze({
    // The public Ad Library read needs no account (its fixed contract only).
    publicRead: metaAdLibraryRead,
    // Labels are read with ads_read or ads_management.
    assert(plan: CompiledRequest, connection: Connection) {
      if (
        plan.action === 'AMCP_META_LABEL_READ' ||
        (plan.method === 'GET' && metaRoute('act_\\d+/adlabels$').test(plan.path))
      )
        assertMetaLabelScope(connection);
    },
    authorizers: Object.freeze([
      Object.freeze({
        name: 'meta_ad_identity_read',
        stage: 'before_families' as const,
        claims: (plan: CompiledRequest) => metaAdIdentityRead(plan) !== undefined,
        // Decided only for the previews tool's own read: any other call of this shape falls through to the node's
        // ownership. The observer withholds a mismatched identity before the native read can return or be cached.
        authorize: (plan: CompiledRequest) => plan.nested === true && metaAdIdentityRead(plan) !== undefined,
      }),
      Object.freeze({
        name: 'meta_dataset_read',
        stage: 'before_families' as const,
        claims: (p: CompiledRequest) => metaDatasetRead(p) !== undefined,
        authorize: authorizeMetaDatasetRead,
      }),
      // The business, catalog and product-set reads of the account's own business (r25-meta-catalog-reads): namespaced keys the
      // guard's own reads taught, so it claims only its exact action names and no pixel, node or write route.
      Object.freeze({
        name: 'meta_catalog_read',
        stage: 'before_families' as const,
        claims: (p: CompiledRequest) => metaCatalogRoute(p) !== undefined,
        authorize: authorizeMetaCatalogRead,
      }),
      // The pixel node (r25-field2-access, B1; the lead's decision D5): the list that opens a pixel's aggregates opens its
      // node for the six pinned fields; its action and path are not the aggregate routes', so the claims stay disjoint.
      Object.freeze({
        name: 'meta_pixel_node_read',
        stage: 'before_families' as const,
        claims: (p: CompiledRequest) => metaPixelNodeRead(p) !== undefined,
        authorize: authorizeMetaPixelNodeRead,
      }),
    ]),
    // A Graph node of a global ID is in scope when an account-scoped list established its ownership.
    resource(plan: CompiledRequest, connection: Connection, id: string, {decoded, store}: ScopeContext) {
      const resource = /^\/v[^/]+\/([^/]+)/.exec(decoded)?.[1];
      return !!resource && store.ownsResource(connection, id, resource);
    },
    // The node a path names: what a verification counts as owned for the rest of its call when this login observed it and the observation lapsed
    // (r25-fr-window, src/write-verification.ts). MirrorService renews nothing for Meta: its refusals name no list narrowed to one ID.
    lapsedResource: (path: string) => metaRoute('(\\d+)(?:/|$)').exec(path)?.[1],
    ownershipReads(
      path: string,
      account: string,
      connectionId: string,
      template: string | undefined,
      call: ScopeCallBuilder,
    ) {
      // A Meta pixel's reads (its node, its stats and dataset quality) are opened by the account's pixel list, which the
      // measurement ledger reads (MSR-03; the node since r25-field2-access B1). Only the pixel routes name it: a numeric path
      // without that route could be another object's, and keeps the candidate-list hints below. The node had them, five
      // lists that can never list a pixel.
      if (/^\/v[^/]+\/\{pixel_id\}(?:\/stats)?$/.test(template ?? '') || /^\/v[^/]+\/dataset_quality$/.test(path))
        return [
          {
            tool: 'amcp_workspace',
            arguments: {
              action: 'measurement_ledger',
              gateway: 'meta_native_action',
              account_id: account,
              connection_id: connectionId,
            },
          },
        ];
      // The catalog reads start from the account's business (r25-meta-catalog-reads); the refusal's message names the rest of the chain.
      if (metaCatalogRefusal(template)) return [call('meta_ad_account_id_get', {query: {fields: 'id,business{id}'}})];
      if (!/^\/v[^/]+\/\d+(?:\/|$)/.test(path)) return [];
      // A typed action names its object's type in its route ({campaign_id}, {ad_set_id}...), so one list read
      // establishes its ownership (MCP-09); a bare ID of unknown type still offers each candidate list.
      const typed = typedLists[/^\/v[^/]+\/\{([a-z_]+)\}/.exec(template ?? '')?.[1] ?? ''];
      return (
        typed
          ? [typed]
          : ['meta_campaign_list', 'meta_adset_list', 'meta_ad_list', 'meta_creative_list', 'meta_custom_audience_list']
      ).map(a => call(a, {query: {fields: 'id'}}));
    },
    ownershipRefusal: metaCatalogRefusal,
    observe: observeMeta,
    // Meta object IDs are global: a creation on an account edge is owned by that account unless it names another.
    observeCreated(plan: CompiledRequest, connection: Connection, id: string, d: JsonObject, store: Store) {
      // The campaigns, ad sets and ads a copy made: AMCP's own creates, so they keep the six hours of their kinds, where the copy family has just
      // noted them for the store's five minutes (the last write wins; the security review of r25-fr-window, 2026-11-27, F5).
      for (const copied of metaCopiedIds(plan, d)) store.rememberResource(connection, id, copied, metaOwnedMs);
      if (!ownedCollections.test(plan.path) || typeof d?.id !== 'string' || !/^\d+$/.test(d.id)) return;
      if (d.account_id !== undefined && normalizeAccount(plan.gateway, d.account_id) !== id) return;
      store.rememberResource(connection, id, d.id, metaOwnedFor(plan.path));
    },
  }),
  paging: Object.freeze({
    nextPage(_plan: CompiledRequest, response: unknown, next: CompiledRequest) {
      const d = obj(response);
      if (!d.paging?.next) return null;
      const cursor = d.paging?.cursors?.after;
      if (!cursor) throw new MirrorError('UNKNOWN_PAGINATION', 'Meta advertises another page but supplies no cursor.');
      next.query.after = cursor;
      return next;
    },
  }),
  accountRead: Object.freeze({
    plan(read: CompiledRequest, id: string) {
      read.path = metaPrefix + 'act_' + id;
      read.query = {fields: 'id,name,account_status,currency,timezone_name'};
      return read;
    },
    account: (data: JsonObject) => data,
  }),
  // Graph requests send their body form-encoded; Meta's trace ID may sit in the error body, and its documented codes
  // classify credential, permission and throttle refusals.
  wire: Object.freeze({
    formBody: () => true,
    reportData: metaInsightsRead,
    // Its three usage headers, read on every response a success included (R2.5 M2, MT3): the rate governor keeps what they say.
    usage: metaUsage,
    errors: Object.freeze({
      bodyRequestId: (body: unknown) => providerReference(errorObject(errorObject(body).error).fbtrace_id),
      code: (body: unknown) => errorInteger(errorObject(errorObject(body).error).code),
      classify: classifyMetaError,
      request: metaInvalidParameter,
      // G9: Meta's error code and its error_subcode (r25-field3-errors, AMCP-03: the subcode is what tells apart the errors that
      // share code 100), and one row for each field it blames (error_data.blame_field_specs, a list of name lists:
      // [["targeting", "geo_locations"]] is targeting.geo_locations, as validation.fieldPaths reads them).
      tokens: (body: unknown): ProviderErrorCandidate[] => {
        const error = errorObject(errorObject(body).error),
          code = errorInteger(error.code),
          subcode = errorInteger(error.error_subcode),
          blame = errorObject(error.error_data).blame_field_specs,
          paths = (Array.isArray(blame) ? blame : [])
            .slice(0, 20)
            .map((spec: unknown) => [spec].flat().map(String).join('.'));
        return paths.length ? paths.map(field_path => ({code, subcode, field_path})) : [{code, subcode}];
      },
      // Its user-facing message when it gives one, else its message: third-party text, kept in details.provider_message.
      text: (body: unknown) => {
        const error = errorObject(errorObject(body).error);
        return typeof error.error_user_msg === 'string' && error.error_user_msg ? error.error_user_msg : error.message;
      },
    }),
  }),
  // Writes and campaigns (wave 4c): the guided website recipes.
  campaign: Object.freeze({
    recipes: Object.freeze(
      metaWebsiteRecipes.map(definition =>
        Object.freeze({
          definition,
          build: (b: JsonObject) => buildMetaWebsiteRecipe(definition.id, b),
          context: metaWebsiteRecipeContext(definition.id),
        }),
      ),
    ),
    // A launch's campaign activated, gated on its ad's review and its conversion pixel.
    activation: Object.freeze({steps: metaActivationSteps, record: metaActivationRecord, gates: metaActivationGates}),
    // A plan step's creative contract and its Page and media (src/campaign-preflight.ts).
    preflight: metaPreflight,
    // Its recipes' Page, pixel and attribution windows, as their eligibility shows them (src/recipe-eligibility.ts).
    dependencyEvidence: metaDependencyEvidence,
  }),
  // Its parts of the reviewed write lifecycle (src/write-review.ts): a new creative's state is the account read and the
  // creative's identity sources, which Meta's module reads itself through the review's access check; an ad set's audience
  // choice is checked after the review's paused-parent check.
  writes: Object.freeze({
    // "Set field F to V on these entities" (src/bulk-edits.ts, r25-bulk-edits).
    bulk: metaBulk,
    // Its response contract for the one mutation (src/write-outcome.ts).
    confirms: metaConfirms,
    // An account-edge creation reads the account and its parent, a node edit the node (src/meta-state-reads.ts), and the
    // summary names them as the review's reads do: a POST to an edge creates, a POST to a node edits.
    snapshots: metaStateReads,
    operation: metaOperation,
    ownState: Object.freeze({
      claims: metaCreativeCreate,
      state: async (plan: CompiledRequest, {store, transport, credentials, actor, access}: ReviewStateContext) => ({
        creative_source: await metaCreativeState(plan, store, transport, credentials, actor, access),
      }),
      // The Page or Instagram account a creative leaves out, from the account's stored attachments, before the request's identity
      // (r25-auto-meta-snap, the lead's D2).
      complete: metaCreativeComplete,
    }),
    parentChecks: metaAdSetAudienceChoice,
    // The pixel an ad set names is read from the ad account's list before the review is stored; a failed read is undecided (r25-pixel-ownership).
    prerequisiteLookups: metaPixelLookups,
    // An ad set's targeting_patch, merged onto the review's read (src/meta-targeting-patch.ts), a creative's shop destination and creative
    // feature choices (src/write-impact.ts).
    impact: (plan: CompiledRequest, state: unknown[]) =>
      metaTargetingPatchImpact(plan, state) ??
      metaCreativeImpact(plan, state) ??
      servingChildImpact('meta', plan, state),
    // r25-live63-fixes item 3: an ad account Meta reports in a status that may refuse edits and deletes (UNSETTLED, DISABLED, ...) is said in the review,
    // joined to whatever impact a family or this provider gives; a notice only (src/meta-account-status.ts).
    accountNotices: metaAccountNotices,
    // r25-snap-shapes item 4 (owner 2026-12-02): an ad set or ad created ACTIVE under parents the review reads ACTIVE asks for the spend flag.
    activatesUnderServingParent: activeUnderServingParent,
    // r25-m13-x-linkedin (owner 2026-11-19, on every provider the API allows): an ad set or ad created ACTIVE under a parent the review reads
    // PAUSED (an ad: its ad set or its campaign) serves nothing, so it asks no spend flag. The owner's allow_activation still refuses it.
    pausedChildCreation: pausedParentCover,
    // An uncertain write's reconciliation (src/write-reconciliation.ts): a campaign, ad set or ad create found by name
    // and creation time, a node edit's ID as the receipt.
    createdLookup: metaCreated,
    namedTargets: metaNamedTargets,
    // The owner's spending policy (src/spend-policy.ts): a currency cap its offsets cannot convert.
    currencyCapRefusal: metaCurrencyCapRefusal,
    // A clear Graph refusal applied nothing (src/meta-write-rejection.ts, r25-fr-meta-fix B).
    rejectionIsNonApplied: metaRejectionIsNonApplied,
  }),
  // Wave 4c round 6 (w4c-arc6-versions): the Graph API version it sends (src/meta-version.ts: AMCP_META_API_VERSION,
  // read at load) and the versions that setting may name; its tool description; and DESCRIBE_ACTION of the account ad
  // label read, which answers the captured record at the version sent, with the SDK source it was checked against.
  versions: Object.freeze({
    current: () => metaApiVersion,
    path: (rest: string) => '/' + metaApiVersion + rest,
    configurable: metaApiVersions,
  }),
  notes: Object.freeze({
    description: 'Run one Meta Graph Marketing API action by name; LIST_ACTIONS and DESCRIBE_ACTION find it.',
    routing: true as const,
  }),
  listing: Object.freeze({
    // The account activity read, which the capture lacks, is what a search of the listing finds beyond the captured actions.
    extra: metaActivityActions,
    // The ad set update's targeting_patch, in DESCRIBE_ACTION and amcp_tool_help only, never in tools/list.
    notes: (action: Action) => metaTargetingPatchNotesOf(action.canonical_name || action.name),
    operationNotes: metaTargetingPatchNotesOf,
    describe: (action: Action) =>
      action.name === 'meta_ad_account_id_adlabels_get'
        ? {
            success: true,
            api_version: metaApiVersion,
            ...structuredClone(action.raw),
            path: action.path,
            mirror_evidence: action.evidence,
            captured_mapping: structuredClone(action.raw),
            source:
              'https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/adaccount.py',
          }
        : undefined,
  }),
  // Wave 4c round 6 (w4c-arc6-tables): its rows of the shared tables (src/provider-hooks.ts orders them). Its top-level
  // parameters (src/parameters.ts): its account aliases, the Graph API's fields on every action, and its controls,
  // which a captured action refuses since AMCP resolves no Page Access Token.
  parameters: Object.freeze({
    accountAliases: Object.freeze(['ad_account_id', 'account_id']),
    platformControls: Object.freeze(['business_id', 'page_id', 'report_run_id', 'batch', 'adbatch', 'include_headers']),
    controlRefusal: 'Automatic Page Access Token resolution is not implemented.',
    everyActionFields: true as const,
  }),
  // Its insights job family and what it guarantees (src/provider-jobs.ts).
  jobFamilies: Object.freeze([
    Object.freeze({
      family: 'meta_insights_jobs',
      kind: 'report' as const,
      admission: 'The deployment-wide hourly bound per account (admitProviderJob).',
      lost_response: 'Uncertain; the original report run is read by its ID, never resubmitted.',
      retrieval: 'Bounded pages of the original report run.',
    }),
  ]),
  // Its provider validation (src/provider-validation.ts): a campaign or ad set create or edit with execution_options
  // ["validate_only"], after refusing a request that sets execution_options itself; a refusal names its blamed fields,
  // and a reply with success: false refuses too.
  validation: Object.freeze({
    request: (plan: CompiledRequest): CompiledRequest | undefined =>
      plan.method === 'POST' &&
      (/^\/v[^/]+\/act_\d+\/(?:campaigns|adsets)$/.test(plan.path) ||
        (metaValidatedEdits.has(plan.action) && /^\/v[^/]+\/\d+$/.test(plan.path)))
        ? {...plan, body: {...(plan.body as JsonObject), execution_options: ['validate_only']}}
        : undefined,
    fieldPaths(error: JsonObject): string[] {
      const paths: string[] = [];
      const blame = error?.error_data?.blame_field_specs;
      for (const spec of Array.isArray(blame) ? blame : []) paths.push([spec].flat().map(String).join('.'));
      return paths;
    },
    unsuccessful: (data: JsonObject) => data?.success === false,
    refusal: (plan: CompiledRequest) =>
      (plan.body as JsonObject)?.execution_options !== undefined
        ? new MirrorError(
            'INVALID_ARGUMENT',
            'Omit execution_options: provider validation adds validate_only itself.',
            {
              field: 'execution_options',
            },
          )
        : metaTargetingPatchUnmerged(plan),
  }),
  // Wave 4c round 6 (w4c-arc6-catalog): its catalog destination's projection (src/catalog-ingestion.ts).
  catalogProjection: metaCatalogIngestion,
  // Its ads and their previews for amcp_ad_previews (src/ad-previews.ts).
  previews: metaAdPreviews,
  // Moved verbatim from the creative library's asset view (src/creative-library.ts), which asks the asset's platform:
  // a Meta image or video has its scalar references read.
  mediaUsage: (p: JsonObject) => ({
    supported: ['image', 'video'].includes(p.media_type),
    kind: 'meta_scalar_references',
  }),
});
/** Its campaign and ad set edits, by compiled (canonical) action: the meta_campaign_update and meta_adset_update
 * aliases compile to these. Creates are recognized by their account-edge path. */
const metaValidatedEdits = new Set(['meta_campaign_id_update', 'meta_ad_set_id_update']);

// Writes and campaigns (wave 4c): moved verbatim from moneyLimits (src/spend-policy.ts), as its INVALID_POLICY refusal.
/** A cap stated in currency that Meta's minor unit cannot be computed for: state it in native units. */
function metaCurrencyCapRefusal(field: string, nativeField: string, currency: string | null | undefined): MirrorError {
  return new MirrorError(
    'INVALID_POLICY',
    'Meta counts money in the minor unit of the account currency, and AMCP converts a currency cap (field) only with the account currency (currency) and a pinned capture of Meta’s currency offsets that lists it. State it in native units instead (native_field; 100 USD is 10000).',
    {
      gateway: 'meta_native_action',
      field,
      native_field: nativeField,
      // The currency Meta's offsets were looked up for (stated, or the account's observed one), or null (WRT-07).
      currency: currency ?? null,
    },
  );
}

// Writes and campaigns (wave 4c): moved verbatim from confirmedMutationResult (src/write-outcome.ts).
/** An account-edge creation returns its ID; a node edit returns success. */
function metaConfirms(plan: CompiledRequest, _result: TransportResult, {data: d, hasId}: MutationResponse): boolean {
  return /^\/v[^/]+\/act_/.test(plan.path) ? hasId(d.id) : d.success === true;
}
