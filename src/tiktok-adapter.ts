import {
  plainGetRead,
  type CatalogHooks,
  type CompileDraft,
  type CompileHooks,
  type ContractHooks,
  type ContractNote,
  type ExpectState,
  type ProviderHooks,
  type ProviderVerificationRead,
  type ResolveStage,
  type ScopeContext,
  type StateTarget,
} from './provider-adapter.js';
import type {Action, CompiledRequest, Connection, JsonObject} from './types.js';
import type {Store} from './store.js';
import type {ReviewVolatile} from './review-state-core.js';
import type {TransportResult} from './transport.js';
import {MirrorError} from './errors.js';
import {tiktokAttributionWindowActions} from './tiktok-attribution-window.js';
import {tiktokRfInventoryNotes} from './tiktok-rf-help.js';
// The write-shape and state refusals keep the write stages' own helper (src/write-common.ts).
import {fail} from './write-common.js';
import {pausedParentChildStatuses} from './paused-parents.js';
import {tiktokAdgroupConversion, tiktokConversionEligibility} from './tiktok-adgroup-conversions.js';
import {
  tiktokCtaPortfolioProjection,
  tiktokCtaPortfolioState,
  tiktokCtaReferences,
  tiktokPortfolioGetPath,
  validateTiktokCtaPortfolioState,
} from './tiktok-cta-portfolios.js';
import {tiktokImageInfoPath, tiktokImageState} from './tiktok-identities.js';
import {tiktokAudienceGetPath, tiktokAudienceState} from './tiktok-lookalikes.js';
import {
  tiktokConversionGetPath,
  tiktokConversionListPath,
  tiktokConversionListState,
  tiktokCustomConversionProjection,
  tiktokPixelListPath,
  tiktokPixelState,
  validateTiktokConversionState,
} from './tiktok-custom-conversions.js';
import {
  tiktokSavedAudienceProjection,
  tiktokSavedAudienceRead,
  validateTiktokSavedAudienceState,
} from './tiktok-saved-audiences.js';
import {validateTiktokSmartPlusState} from './tiktok-smart-plus-status.js';
import {
  tiktokSmartPlusAdGetPath,
  tiktokSmartPlusAdDefaults,
  tiktokSmartPlusAdProjection,
  tiktokSmartPlusAdState,
  validateTiktokSmartPlusAdState,
} from './tiktok-smart-plus-ads.js';
import {adKindOf} from './tiktok-smart-plus-push.js';
import {
  tiktokSmartPlusAdgroupCampaignState,
  validateTiktokSmartPlusAdgroupCampaignState,
} from './tiktok-smart-plus-adgroup-updates.js';
import {tiktokInstantFormState, validateTiktokInstantFormState} from './tiktok-instant-forms.js';
import {tiktokShownRequest, validateTiktokAutoMessageState} from './tiktok-smart-plus-lead-ads.js';
import {tiktokSmartPlusCampaignProjection} from './tiktok-smart-plus-campaigns.js';
import {tiktokSmartPlusAdgroupProjection} from './tiktok-smart-plus-adgroups.js';
import {stable} from './security.js';
import {errorInteger, errorObject, providerMessageText} from './provider-error-core.js';
import {tiktokBilling} from './provider-billing.js';
import type {ProviderErrorClass, ProviderErrorContext, ProviderErrorInput} from './provider-error-taxonomy.js';
import {tiktokPreviewPlan, tiktokPreviewRoute, tiktokPreviewVariantPath} from './tiktok-preview-reads.js';
import {tiktokMaterialReportPlan} from './tiktok-smart-plus-material-reports.js';
import {tiktokCommentScope} from './tiktok-ad-comments.js';
import {
  tiktokIntegratedReport,
  tiktokReportGrain,
  tiktokReportPage,
  tiktokReportRowKey,
} from './tiktok-report-pagination.js';
// Writes and campaigns (wave 4c).
import {
  buildTiktokLaunchRecipe,
  tiktokConversionContext,
  tiktokConversionRecipe,
  tiktokDependencyEvidence,
  tiktokRecipePrerequisites,
  tiktokTrafficContext,
  tiktokTrafficRecipe,
} from './tiktok-launch-recipes.js';
import {
  buildTiktokSmartPlusInstantFormRecipe,
  tiktokSmartPlusInstantFormSearchContext,
  tiktokSmartPlusInstantFormSearchRecipe,
  buildTiktokSmartPlusRecipe,
  buildTiktokSmartPlusSearchRecipe,
  tiktokBindToPlan,
  tiktokSmartPlusConversionContext,
  tiktokSmartPlusConversionRecipe,
  tiktokSmartPlusDependencyEvidence,
  tiktokSmartPlusInstantFormContext,
  tiktokSmartPlusInstantFormRecipe,
  tiktokSmartPlusRecipePrerequisites,
  tiktokSmartPlusSearchContext,
  tiktokSmartPlusSearchRecipe,
  tiktokSmartPlusTrafficContext,
  tiktokSmartPlusTrafficRecipe,
  tiktokUnbindFromPlan,
} from './tiktok-smart-plus-recipe.js';
import {
  buildTiktokSearchRecipe,
  tiktokSearchContext,
  tiktokSearchDependencyEvidence,
  tiktokSearchRecipe,
} from './tiktok-search-recipe.js';
import {tiktokSearchKeywordSet} from './tiktok-search-keywords.js';
import {tiktokAdgroupConversionPrerequisites} from './tiktok-adgroup-conversions.js';
import {tiktokCtaPortfolioPrerequisites} from './tiktok-cta-portfolios.js';
import {tiktokManualAdIdentityPrerequisites, tiktokManualAdRoutePrerequisites} from './tiktok-manual-ad-identities.js';
import {tiktokManualCutoffPrerequisites, tiktokManualCutoffShape} from './tiktok-manual-cutoff.js';
import {tiktokEnumRules} from './tiktok-enums.js';
import {tiktokInstantFormFollowUps} from './tiktok-instant-forms.js';
import {
  tiktokAdUpdateImpact,
  tiktokAdUpdatePrerequisites,
  tiktokAdUpdateVerification,
  tiktokOperation,
  tiktokStateReads,
} from './tiktok-state-reads.js';
import {tiktokClearCheck} from './tiktok-targeting-clear.js';
import {
  classicClearedLists,
  tiktokAdgroupUnchangedFields,
  tiktokAdgroupUpdateImpact,
  tiktokAdgroupWithoutUnchanged,
} from './tiktok-adgroup-updates.js';
import {tiktokCreated} from './tiktok-write-reconciliation.js';
import {tiktokNameLookup} from './tiktok-name-lookup.js';
import {tiktokPrerequisiteLookups} from './tiktok-offline-sets.js';
import {tiktokPixelLookups, tiktokPixelPrerequisites} from './tiktok-pixel-ownership.js';
import {resolveTiktokCatalogRequest, tiktokCatalogBindingHooks, tiktokCatalogOrigin} from './tiktok-catalog-scope.js';
import {
  resolveTiktokAttached,
  tiktokAttachedAdmits,
  tiktokInspectProbe,
  tiktokQualifiedRefusal,
} from './tiktok-attached.js';
import {catalogCreateRoute, locationCurrencyRoute, withCatalogCountry} from './tiktok-catalog-regions.js';
import {tiktokAdvertiserInfoPath, tiktokAdvertiserQuery, tiktokAdvertiserState} from './tiktok-advertiser-state.js';
import {tiktokClone} from './tiktok-campaign-clone.js';
import {tiktokActivationSteps} from './tiktok-recipe-activation.js';
import {object} from './write-common.js';
import type {
  CampaignPreflightContext,
  DependencyEvidenceContext,
  MutationResponse,
  StateReadBuilder,
} from './provider-adapter.js';
import {tiktokReportRoute} from './tiktok-report-jobs.js';
import {tiktokAdPreviews} from './tiktok-ad-previews.js';
import {tiktokAllowlistOnlyRefusal, tiktokOverQps, tiktokRejectionIsNonApplied} from './tiktok-write-rejection.js';
import {tiktokActivatesUnderServingParent, tiktokServingChildImpact} from './tiktok-serving-children.js';
import {tiktokBulk} from './tiktok-bulk-edits.js';

const obj = (v: unknown): JsonObject => (v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : {});

// TikTok's return codes, from TikTok API for Business "Return codes"
// (https://business-api.tiktok.com/portal/docs/return-codes/v2.0, read 2026-11-06, and read again 2026-11-16 by the lead's review of
// package r25-m2-refusal, where it still matched: the nine codes of src/tiktok-write-rejection.ts are, on that page, validation,
// permission or eligibility refusals). AMCP calls API v1.3: the page labelled
// v1.3 covers Business Messaging only, and the three codes it shares with this table agree. TikTok reports a code in the
// body of an HTTP 200 answer (and in the body of an HTTP error). Only the codes of these sets are mapped; every other code,
// the parameter and business-logic ones included (40000, 40002, 40006 to 40008 and the rest), keeps the generic
// classification: PLATFORM_ERROR in a 200 body, with layer `unknown`.
const tiktokCredentialCodes: ReadonlySet<number> = new Set([
  40101, 40102, 40103, 40104, 40105, 40106, 40107, 40110, 40131,
]);
/** Role or asset access (the login cannot act on this advertiser or object). */
const tiktokRoleCodes: ReadonlySet<number> = new Set([40001, 40119]);
/** A permission the login has not granted. */
const tiktokConsentCodes: ReadonlySet<number> = new Set([40125]);
/** An eligibility the app or account lacks. */
const tiktokEligibilityCodes: ReadonlySet<number> = new Set([40118]);
const tiktokThrottleCodes: ReadonlySet<number> = new Set([40100, 40132, 40133]);
/** TikTok's own side failed. */
const tiktokServerCodes: ReadonlySet<number> = new Set([50000, 50002, 51305]);
/**
 * The sentence TikTok answers code 40002 with when the advertiser is not on its allowlist for a Search campaign type (r25-field3-livefix, item 7), with
 * either apostrophe. Narrow on purpose: any other 40002 is a refused parameter, which stays what it was.
 */
const searchTypeAccessRefusal = (message: unknown): boolean =>
  // Anchored (r25-error-leftovers S3-E, applied globally): the phrase sits in a sentence of its own with no quote or colon before it, so caller text quoted in a refusal cannot match.
  typeof message === 'string' &&
  /(?:^|[.!?]\s+)[^.:"'“”‘’]{0,100}\bdoesn['’]t have access to this Search campaign type\b/i.test(message);
/**
 * A TikTok refusal, classified from its return code (PRV-01). The classes use the codes the other providers' profiles use
 * for their layers (a credential failure is AUTH_EXPIRED, a missing permission PROVIDER_PERMISSION_MISSING, an access
 * denial PROVIDER_ACCESS_DENIED, a throttle PLATFORM_RATE_LIMIT). A read the table calls transient (a throttle, a failure
 * on TikTok's side) is retryable; a write never is, as for every provider. Anything else is classified generically.
 */
function classifyTikTokError(input: ProviderErrorInput, context: ProviderErrorContext): ProviderErrorClass | undefined {
  const code = errorInteger(errorObject(input.body).code);
  if (code === undefined) return undefined;
  const {base, legacyCode, layerOf} = context;
  // R2.5 field3, package r25-field3-livefix, item 7: TikTok answers an advertiser that is not on its allowlist for a Search campaign type with code
  // 40002 and a message, not only with 40118 (the live check LV-30 of 2026-11-21, the Smart+ Search pack: "Your account doesn't have access to this
  // Search campaign type. Request access or choose a type your account supports."). It is the same refusal, so it has the class of 40118; the pair is
  // observed, not in TikTok's return-code table (`documented` is false), and only this sentence of the generic code 40002 is read as one.
  if (code === 40002 && searchTypeAccessRefusal(errorObject(input.body).message))
    return {...base, code: 'PROVIDER_ACCESS_DENIED', layer: 'app_eligibility', retryable: false, documented: false};
  // r25-tiktok-error-truths F3 (observed live on production): "<Feature> is an allowlist-only feature" under 40002 is the allowlist refusal, the class of 40118.
  if (code === 40002 && tiktokAllowlistOnlyRefusal(errorObject(input.body).message))
    return {...base, code: 'PROVIDER_ACCESS_DENIED', layer: 'app_eligibility', retryable: false, documented: false};
  // r25-tiktok-error-truths F1 (observed live 2026-12-06, not in the return-code table): 40002 "OVER_QPS_LIMIT." is a throttle, classified as 40100 is.
  if (tiktokOverQps(code, errorObject(input.body).message))
    return {...base, code: 'PLATFORM_RATE_LIMIT', layer: 'rate_limit', retryable: input.readOnly, documented: false};
  if (tiktokCredentialCodes.has(code))
    return {...base, code: 'AUTH_EXPIRED', layer: 'credential', retryable: false, documented: true};
  if (tiktokRoleCodes.has(code))
    return {...base, code: 'PROVIDER_ACCESS_DENIED', layer: 'role_or_asset_access', retryable: false, documented: true};
  if (tiktokConsentCodes.has(code))
    return {...base, code: 'PROVIDER_PERMISSION_MISSING', layer: 'consent', retryable: false, documented: true};
  if (tiktokEligibilityCodes.has(code))
    return {...base, code: 'PROVIDER_ACCESS_DENIED', layer: 'app_eligibility', retryable: false, documented: true};
  if (tiktokThrottleCodes.has(code))
    return {...base, code: 'PLATFORM_RATE_LIMIT', layer: 'rate_limit', retryable: input.readOnly, documented: true};
  if (tiktokServerCodes.has(code))
    return {...base, code: legacyCode, layer: layerOf(legacyCode), retryable: input.readOnly, documented: true};
  return undefined;
}
/**
 * r25-provider-param-remedy (live finding 2026-12-07: code 40002 "Invalid start_time or end_time" on an R&F inventory estimate): code 40002 is the
 * parameter-error code of the return-code table (the in-repo reads of 2026-11-06 and 2026-11-16 above and in src/tiktok-write-rejection.ts; the
 * page did not render for a fetch on 2026-12-07, so only this live-confirmed code is mapped). Asked only after every narrower 40002 rule
 * above (allowlist and Search-type sentences, OVER_QPS) and the billing sentences found nothing.
 */
const tiktokInvalidParameter = (input: ProviderErrorInput): boolean =>
  errorInteger(errorObject(input.body).code) === 40002;
/**
 * TikTok's provider hooks (ARC-01 phase B; registered in src/provider-hooks.ts). Read classification: the planning and
 * preview POSTs, the documented reads whose paths hold mutation-like words, and their authorization.
 */

// POST routes that are reads.
const tiktokReads = new Set([
  '/v1.3/ad/audience_size/estimate/',
  '/v1.3/audience/insight/info/',
  '/v1.3/tool/bid/recommend/',
  '/v1.3/tool/targeting/info/',
  '/v1.3/tool/targeting/search/',
  '/v1.3/tool/targeting_category/recommend/',
  '/v1.3/business/message/auto_message/get/',
  '/v1.3/business/message/media/download/',
  '/v1.3/gmv_max/creation/custom_anchor_video_list/get/',
]);
/**
 * Exact documented reads whose resource names contain mutation-like words, with the native identifiers each one takes.
 * This only establishes HTTP semantics; credentials and object scope are separate (authorizeQualifiedTikTokRead, the
 * tiktok_qualified_read read authorizer that ScopeGuard consults).
 */
export const qualifiedTikTokReadPaths: Readonly<Record<string, readonly string[]>> = Object.freeze({
  '/v1.3/catalog/set/get/': Object.freeze(['bc_id', 'catalog_id']),
  '/v1.3/catalog/set/product/get/': Object.freeze(['bc_id', 'catalog_id']),
  '/v1.3/business/publish/status/': Object.freeze(['business_id']),
  '/v1.3/business/publish/location/': Object.freeze(['business_id']),
  '/v1.3/business/post/authorize/status/': Object.freeze(['business_id']),
  '/v1.3/business/mention/hashtag/verify/list/': Object.freeze(['business_id']),
  '/v1.3/tool/brand_safety/partner/authorize/status/': Object.freeze(['advertiser_id']),
  '/v1.3/ctm/message_event_set/get/': Object.freeze([
    'advertiser_id',
    'messaging_app_type',
    'messaging_app_account_id',
  ]),
  '/v1.3/gmv_max/exclusive_authorization/get/': Object.freeze(['advertiser_id', 'store_id', 'store_authorized_bc_id']),
  '/v1.3/identity/music/authorization/': Object.freeze(['advertiser_id', 'identity_type', 'identity_id']),
});
const denied = (message: string): never => {
  throw new MirrorError('RESOURCE_SCOPE_REQUIRED', message, {}, 403);
};
/**
 * A qualified TikTok read names the selected advertiser, or an administrator bound its exact identifiers, or (an identity's music
 * authorization, a store's exclusive authorization) the login attached the identity or store to the advertiser and TikTok's own list, read
 * again just now, still names it: the resolver marks such a read (src/tiktok-attached.ts), and a caller cannot.
 */
function authorizeQualifiedTikTokRead(p: CompiledRequest, c: Connection, account: string, store?: Store): boolean {
  const fields = qualifiedTikTokReadPaths[p.path]!;
  if (fields.some(k => typeof p.query[k] !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(p.query[k])))
    denied('Select the exact native business/catalog identifiers for this read.');
  if (fields[0] === 'advertiser_id') {
    if (p.query.advertiser_id !== account) denied('The advertiser must match the selected account.');
    if (fields.length === 1) return true;
  }
  const bound = c.resourceBindings?.some(
    b =>
      b.accountId === account &&
      b.pathPrefix === p.path.slice(0, -1) &&
      fields.every(k => b.query?.[k] === p.query[k]) &&
      Object.entries(b.query ?? {}).every(([k, v]) => stable(v) === stable(p.query[k])),
  );
  // r25-m4b-catalogs: a catalog an administrator bound on the website, or that AMCP created, opens the two catalog set reads.
  const how =
      store && fields[0] === 'bc_id'
        ? tiktokCatalogOrigin(store, c, account, String(p.query.bc_id), String(p.query.catalog_id))
        : undefined,
    mark = p.tiktokCatalogAssignment,
    // A provider assignment is re-read by the review's readers (src/tiktok-catalog-scope.ts) before they send this read, and it
    // marks the review's reads (never a caller's): a native read carries no mark, so it is not enough here (r25-auto-attach, S3).
    catalogBound =
      how === 'provider_assignment'
        ? !!mark && mark.bc_id === p.query.bc_id && mark.catalog_id === p.query.catalog_id
        : how !== undefined;
  // The catalog reads say what TikTok lacks, not that someone must bind (r25-tiktok-bc-auto, item 3): an assignment is re-read by the
  // review of a change and by no direct read, so an assigned catalog's product sets are read through a reviewed change, or an
  // administrator may bind the catalog as an optional override.
  if (!bound && !catalogBound && !tiktokAttachedAdmits(p))
    denied(
      fields[0] !== 'bc_id'
        ? // A store and an identity say what TikTok lacks (r25-auto-tiktok, row 44); a TikTok account's `business_id` and a messaging account have
          // no list to find them in (rows 7 and 8: API limits), so their sentence says that, and that the binding of the exact read is the deployment
          // operator's to add (r25-auto-finish; only TikTok's catalog panel binds anything on the website).
          (tiktokQualifiedRefusal(p.path) ??
            'TikTok gives AMCP no list of the TikTok accounts (business_id) or the messaging accounts that belong to an advertiser, so AMCP cannot confirm that the IDs this read names are this advertiser’s. Advertiser access alone does not grant access to them, and the website binds only Business Centers and catalogs, so as a last resort the deployment operator can add an exact resource binding for this read path and these IDs (npm run admin -- provision).')
        : how === 'provider_assignment'
          ? 'TikTok assigns this catalog to the advertiser, but AMCP re-reads that assignment only inside the review of a change and never for a direct read of its product sets. An administrator may bind the catalog on the website as an optional override.'
          : 'TikTok gives AMCP no proof that this advertiser may read this catalog’s product sets: TikTok does not assign the catalog to the advertiser, AMCP did not create it on this login and no administrator bound it. Assign the catalog to this advertiser in TikTok Business Center, then Sync; an administrator may also bind it on the website as an optional override.',
    );
  return true;
}

const qualifiedTikTokRead = (p: CompiledRequest) =>
  (!p.origin || p.origin === 'https://business-api.tiktok.com') && Object.hasOwn(qualifiedTikTokReadPaths, p.path);
/** The report, campaign and ad group lists the Overview reads (RPT-04), scoped by the selected advertiser. */
const advertiserLists = ['/v1.3/report/integrated/get/', '/v1.3/campaign/get/', '/v1.3/adgroup/get/'];
/**
 * TikTok's resource scope, after the account path: its reads name the selected advertiser in advertiser_id (the
 * advertiser info read in a list of one), and a route whose vendor schema requires advertiser_id is bound by it; some
 * Business Center routes ignore advertiser_id, so only that declared requirement establishes the boundary.
 */
function tiktokResourceScope(
  plan: CompiledRequest,
  _c: Connection,
  id: string,
  {decoded, compare, registry}: ScopeContext,
) {
  if (
    plan.readOnly &&
    plan.method === 'GET' &&
    // The ad group list is the Overview's optimization-event read (RPT-04), scoped like the campaign list.
    advertiserLists.includes(decoded) &&
    plan.query.advertiser_id === id
  )
    return true;
  if (
    plan.readOnly &&
    decoded === '/v1.3/advertiser/info/' &&
    Array.isArray(plan.query.advertiser_ids) &&
    plan.query.advertiser_ids.length === 1
  ) {
    compare(plan.query.advertiser_ids, 'advertiser_ids');
    return true;
  }
  // /page/get/ takes advertiser_id or a Business Center library_id; only the advertiser's own pages are in scope.
  if (
    plan.readOnly &&
    plan.method === 'GET' &&
    decoded === '/v1.3/page/get/' &&
    plan.query.advertiser_id === id &&
    plan.query.library_id === undefined
  )
    return true;
  // TikTok's list of the locations and currencies a catalog can be made with (r25-tiktok-catalog-regions) takes no parameter and holds no
  // client's data, so it names no advertiser or Business Center (the vendor schema requires none): any login the actor may use with the
  // selected advertiser reads it, and only the plain read, with no parameter at all.
  if (
    plan.readOnly &&
    plan.method === 'GET' &&
    (!plan.origin || plan.origin === 'https://business-api.tiktok.com') &&
    locationCurrencyRoute.test(decoded) &&
    Object.keys(plan.query).length === 0
  )
    return true;
  const action = registry.action(plan.gateway, plan.action);
  return !!(
    action?.required.includes('advertiser_id') &&
    (plan.query.advertiser_id === id || (plan.body as JsonObject)?.advertiser_id === id)
  );
}

/**
 * TikTok's write shape after the generic checks: a new campaign or ad group starts disabled unless its parent is read
 * as paused (paused-parents.ts), an ad group's conversion and an ad's CTA portfolio references are checked, and an ad
 * is created from exactly one native creatives record that carries its operation_status.
 */
function tiktokWriteShape(plan: CompiledRequest, body: JsonObject, expect: ExpectState) {
  // From 2027-01-01 a classic Sales, App Promotion or Lead Generation campaign create is refused as TikTok will (R2.5 M4, L2).
  tiktokManualCutoffShape(plan, body);
  // r25-active-campaigns (owner 2026-12-02): a standard campaign may start ENABLE; the generic spend match asks for the flag (tiktokPausedCreation
  // is false for it) and allow_activation applies. The ad group and ad levels always have a paused-parents level, so the fallback is the campaign's.
  if (/^\/v1\.3\/(?:campaign|adgroup)\/create\/$/.test(plan.path))
    expect(body, 'operation_status', pausedParentChildStatuses(plan) ?? ['DISABLE', 'ENABLE']);
  tiktokAdgroupConversion(plan);
  tiktokCtaReferences(plan);
  if (plan.path === '/v1.3/ad/create/') {
    if (
      !Array.isArray(body.creatives) ||
      body.creatives.length !== 1 ||
      !body.creatives[0] ||
      Array.isArray(body.creatives[0]) ||
      typeof body.creatives[0] !== 'object'
    )
      fail(
        'WRITE_CONTRACT_UNAVAILABLE',
        'Reviewed TikTok ad creation requires exactly one native creatives record per review. Put the ad fields and operation_status inside that record.',
      );
    if (Object.hasOwn(body, 'operation_status'))
      fail(
        'INVALID_ARGUMENT',
        'TikTok ad creation uses creatives[0].operation_status; a top-level status does not pause the creative.',
      );
    expect(body.creatives[0], 'operation_status', pausedParentChildStatuses(plan) ?? ['DISABLE']);
  }
}
/** A TikTok state read confirms success and lists exactly its requested targets, however each read names them. */
function tiktokStateTarget(read: CompiledRequest, _result: TransportResult, data: JsonObject, context: StateTarget) {
  const {id, sameIds} = context;
  if (read.path === '/v1.3/identity/info/') {
    const info = data.data?.identity_info;
    if (data.code !== 0 || !info || typeof info !== 'object' || Array.isArray(info))
      // TikTok's own code and sentence ride in details when its answer carries them (r25-creative-leftovers; the sentence is third-party text).
      fail(
        'STATE_READ_FAILED',
        'TikTok identity info must confirm success and contain identity_info.' +
          (data.code !== undefined && data.code !== 0 ? ' TikTok answered with code ' + String(data.code) + '.' : ''),
        {
          ...(data.code !== undefined && data.code !== 0 ? {provider_code: data.code} : {}),
          ...(data.code !== 0 && providerMessageText(data.message) !== undefined
            ? {provider_message: providerMessageText(data.message)}
            : {}),
        },
      );
    sameIds([info.identity_id], [read.query.identity_id]);
    return;
  }
  // The advertiser's whole app list (a Smart+ app ad group and an iOS 14 campaign read it) answers `data.apps`, not a list
  // (live 2026-12-01: {code: 0, data: {apps: []}}); r25-hotfix-app-list: it was refused through the service.
  if (read.path === '/v1.3/app/list/') {
    if (data.code !== 0 || !Array.isArray(data.data?.apps))
      fail('STATE_READ_FAILED', 'TikTok app list must confirm success and contain apps.');
    return;
  }
  if (
    validateTiktokConversionState(read, data, sameIds) ||
    validateTiktokSavedAudienceState(read, data, sameIds) ||
    validateTiktokSmartPlusAdState(read, data, sameIds) ||
    validateTiktokSmartPlusAdgroupCampaignState(read, data) ||
    validateTiktokAutoMessageState(read, data) ||
    validateTiktokSmartPlusState(read, data, sameIds) ||
    validateTiktokCtaPortfolioState(read, data, sameIds)
  )
    return;
  if (data.code !== 0 || !Array.isArray(data.data?.list))
    fail('STATE_READ_FAILED', 'TikTok state must confirm success and contain its native list.');
  if (read.path === tiktokImageInfoPath) {
    sameIds(
      data.data.list.map((r: JsonObject) => r.image_id),
      read.query.image_ids,
    );
    return;
  }
  if (read.path === tiktokAudienceGetPath) {
    sameIds(
      data.data.list.map((r: JsonObject) => r?.audience_details?.audience_id),
      read.query.custom_audience_ids,
    );
    return;
  }
  const kind = read.path.split('/')[2]!,
    key = kind === 'advertiser' ? 'advertiser_id' : kind + '_id';
  sameIds(
    data.data.list.map((r: JsonObject) => r[key]),
    kind === 'advertiser' ? [id] : read.query.filtering[kind + '_ids'],
  );
}

/**
 * The state a review keeps of a TikTok read: the pixels, the Smart+ and Instant Form states, the advertiser's identity
 * fields (T1, Q15), a CTA portfolio and a custom conversion's eligibility in their own projections, and a native list
 * (the image, audience and conversion lists in theirs); any other response whole.
 */
function tiktokSnapshot(read: CompiledRequest, d: JsonObject): unknown {
  if (read.path === tiktokPixelListPath && Array.isArray(d.data?.pixels)) return {data: tiktokPixelState(d)};
  const state =
    tiktokSmartPlusAdState(read, d) ?? tiktokSmartPlusAdgroupCampaignState(read, d) ?? tiktokInstantFormState(read, d);
  if (state) return state;
  // The advertiser row, wherever it is read from (a create, the media upload) and whether the answer is fresh or a saved
  // review's: its identity fields only. The signed licence link and the balance change without any change by the
  // user, and the contact record is nothing a write depends on (T1, Q15, owner 2026-11-15).
  const advertiser = read.path === tiktokAdvertiserInfoPath ? tiktokAdvertiserState(d) : undefined;
  if (advertiser) return advertiser;
  if (read.path === tiktokPortfolioGetPath && d.data && typeof d.data === 'object' && !Array.isArray(d.data))
    return {data: tiktokCtaPortfolioState(read, d.data)};
  if (read.path === tiktokConversionGetPath && d.data && typeof d.data === 'object' && !Array.isArray(d.data))
    return {data: tiktokConversionEligibility(d.data)};
  if (Array.isArray(d.data?.list))
    return {
      data:
        read.path === tiktokImageInfoPath
          ? tiktokImageState(d)
          : read.path === tiktokAudienceGetPath
            ? tiktokAudienceState(d)
            : read.path === tiktokConversionListPath
              ? tiktokConversionListState(d)
              : {list: d.data.list},
    };
  return d;
}
/** The reads that show TikTok writes took effect: each returned or written entity, read back from its get route. */
function tiktokVerification(
  plan: CompiledRequest,
  result: JsonObject,
  read: (path: string, query?: JsonObject) => CompiledRequest,
): ProviderVerificationRead[] {
  // An ad update in TikTok's own shape is read back ad by ad, each against its own creative (R2.5 M4, L1-03).
  const update = tiktokAdUpdateVerification(plan, read);
  if (update) return update;
  const b = (plan.body ?? {}) as JsonObject,
    d = result.data ?? {};
  const kind = plan.path.split('/')[2]!,
    ids = d.data?.[kind + '_ids'] ?? [d.data?.[kind + '_id'] ?? b[kind + '_id']];
  if (ids.some((id: unknown) => typeof id !== 'string')) return [];
  // `request_id` is the deduplication key of a create (the caller's own: a Smart+ create requires it and a standard create may
  // carry it; R2.5 M2), not a field of the entity: TikTok does not return it, so the read-back does not expect it.
  const expected =
    kind === 'ad' && plan.path === '/v1.3/ad/create/'
      ? {...b.creatives[0], adgroup_id: b.adgroup_id}
      : Object.fromEntries(
          Object.entries(b).filter(([k]) => !['advertiser_id', 'request_id', kind + '_ids'].includes(k)),
        );
  // The keywords of a Search Ads ad group are compared as a set, as the read below shows them (R2.5 M4, package r25-m4-search).
  if (kind === 'adgroup' && Array.isArray(expected.search_keywords))
    expected.search_keywords = tiktokSearchKeywordSet(expected.search_keywords);
  const cleared = plan.path === '/v1.3/adgroup/update/' ? classicClearedLists(b) : [];
  return ids.map((id: string) => ({
    // A list sent as [] reads back as no key (live 2026-12-06): the check says whether each reads back empty or still holds its old value.
    ...(cleared.length ? {observe: (actual: unknown) => tiktokClearCheck(cleared, (actual ?? {}) as JsonObject)} : {}),
    read: {
      ...read('/v1.3/' + kind + '/get/', {
        advertiser_id: plan.accountId,
        filtering: {[kind + '_ids']: [id]},
        page_size: 100,
      }),
      action: 'tiktok_' + kind + '_get',
    },
    expected,
    id,
  }));
}
/** What a TikTok verification read shows: its record, in its own projection where the read has one. */
function tiktokObserved(plan: CompiledRequest, data: JsonObject): JsonObject {
  if (plan.path === '/v1.3/identity/info/') return data.data?.identity_info;
  if (plan.path === tiktokAudienceGetPath) return data.data?.list?.[0]?.audience_details;
  if (plan.path === tiktokConversionGetPath) return tiktokCustomConversionProjection(data.data);
  if (tiktokSavedAudienceRead(plan)) return tiktokSavedAudienceProjection(data.data?.saved_audiences?.[0]);
  if (plan.path === '/v1.3/smart_plus/campaign/get/')
    return tiktokSmartPlusCampaignProjection(data.data?.list?.[0]) as JsonObject;
  if (plan.path === '/v1.3/smart_plus/adgroup/get/')
    return tiktokSmartPlusAdgroupProjection(data.data?.list?.[0]) as JsonObject;
  if (plan.path === tiktokPortfolioGetPath) return tiktokCtaPortfolioProjection(data.data);
  // A verification read of an ad carries the kind of ad its request was for: the read-back is read as that kind (the lead's review S2-1).
  if (plan.path === tiktokSmartPlusAdGetPath)
    return tiktokSmartPlusAdProjection(data.data?.list?.[0], adKindOf(plan)) as JsonObject;
  const row = data.data?.list?.[0];
  // The keywords of a Search Ads ad group, without the review status TikTok adds to each, in one order (R2.5 M4).
  if (plan.path === '/v1.3/adgroup/get/' && Array.isArray(row?.search_keywords))
    return {...row, search_keywords: tiktokSearchKeywordSet(row.search_keywords)};
  return row;
}
/**
 * What changes by itself in a TikTok row (R2.5 M1, L5-02): a campaign, ad group or ad's last modification (`modify_time`),
 * the delivery state TikTok computes from its parents and budget (`secondary_status`; the status a user sets is
 * `operation_status`, which stays), and the request ID of an answer that is kept whole. Answers are projected to their
 * `data` list, so these are all a row carries of it; nothing else TikTok returns is excused by name. R2.5 M4 (package
 * r25-m4-search) adds the review status of a Search Ads keyword (`audit_status`, an item of an ad group's `search_keywords`
 * in "Create Manual Search Ads Campaigns", read 2026-11-20): TikTok reviews a keyword after the ad group is created, so a
 * review of the ad group, a negative keyword add on it, must not be refused for a status that moved by itself. The drop is by name
 * and is applied to the state a review keeps before a family's `prerequisites` read it (`normalizeSnapshot`, src/review-state.ts),
 * so a gate that must read a keyword's review status finds none there: no TikTok gate reads the name today, and a later one (Smart+
 * Search keyword edits, catalogs, leads) must keep the status through its own family `snapshotValue`, which bypasses this table
 * (src/write-review.ts, `snapshotValue`), or the status is lost to it (the lead's review S4-1).
 *
 * It also declares where TikTok signs the links it hands out, which are signed anew at every read (lead review S2-2): the
 * advertiser's licence document (`ads.tiktok.com`, the `ticket` of the White Friday report), its media CDNs (`x-expires`
 * and `x-signature`), and the fields TikTok fills with such a link (`license_url`, an ad's `profile_image_url`). A link on
 * any other host is the advertiser's own (a landing page, a tracking URL) and keeps every parameter in the review.
 */
const tiktokReviewVolatile: ReviewVolatile = Object.freeze([
  'secondary_status',
  'modify_time',
  'request_id',
  'audit_status',
  // The catalog overview's counts, read anew at every review and execute (r25-smartplus-catalog-rest, review S1-1): shown, and read by a rule, never hashed.
  'catalog_counts_read_now',
  'signed-host:ads.tiktok.com',
  'signed-host:*.tiktokcdn.com',
  'signed-host:*.tiktokcdn-us.com',
  'signed-host:*.ibyteimg.com',
  'signed-host:*.byteimg.com',
  'signed-host:*.tiktokv.com',
  'signed-field:license_url',
  'signed-field:profile_image_url',
]);
/** The read an amcp_media upload keeps the advertiser's state from: its identity fields only, as a review keeps them (T1). */
function tiktokAccountState(read: CompiledRequest, id: string): CompiledRequest {
  read.path = tiktokAdvertiserInfoPath;
  read.query = tiktokAdvertiserQuery(id);
  return read;
}

// Wave 4c (transport and catalog): TikTok's part of the catalog compiler (src/compiler.ts).
const plain = (v: unknown): JsonObject => (v && typeof v === 'object' && !Array.isArray(v) ? {...v} : {});
/**
 * Each preview type's required fields are its plan step's to check (the catalog lists every variant's together); a
 * request names its advertiser in the query or the body and may carry a lead region; a comment status update rides
 * beside its reviewed comment list read; preview reads are planned after the report job's controls.
 */
const tiktokCompile: CompileHooks = Object.freeze({
  required: Object.freeze({unchecked: (route: string) => tiktokPreviewVariantPath('tiktok_native_action', route)}),
  request(draft: CompileDraft, input: JsonObject) {
    if (draft.accountId) {
      // r25-m4b-catalogs: a catalog route names its Business Center and catalog, and its page lists no advertiser_id unless the
      // route requires one (capitalize, event source bind), so the selected advertiser is not added to it; the scope is the
      // binding of src/tiktok-catalog-scope.ts.
      const bcRoute = /^\/v1\.3\/catalog\//.test(draft.route) && !draft.action.required.includes('advertiser_id');
      if (bcRoute) {
        /* the Business Center binding is the scope */
      } else if (['GET', 'HEAD', 'DELETE'].includes(draft.method)) draft.query.advertiser_id ??= draft.accountId;
      else if (!Array.isArray(draft.body)) draft.body = {advertiser_id: draft.accountId, ...plain(draft.body)};
      // A Spark Ad Push says ads only unless its request says otherwise (r25-m4b-smartpush, the owner's O1).
      tiktokSmartPlusAdDefaults(draft.route, draft.body);
      if (input.lead_region) draft.headers['X-Lead-Region'] = input.lead_region;
    }
    // A catalog create names its region as `country` too (r25-tiktok-catalog-country): in the plan's body, so every stage shows what is sent.
    if (draft.method === 'POST' && draft.route === catalogCreateRoute) draft.body = withCatalogCountry(draft.body);
    // The comment list read a comment status update is reviewed against; it rides beside the request, never in it.
    const commentScope = tiktokCommentScope(draft.route, input.comment_scope);
    return commentScope ? {tiktokCommentScope: commentScope} : undefined;
  },
  // r25-m4b-smartinsight: the Upgraded Smart+ creative report reads are checked against their pages' limits, then planned as before.
  afterJob: (plan: CompiledRequest) => tiktokMaterialReportPlan(tiktokPreviewPlan(plan)),
});
/** Wave 4c (transport and catalog): what TikTok's report task reads add to their action contract rows. */
const reportTaskNote: ContractNote = Object.freeze({
  implementation: 'src/tiktok-report-jobs.ts',
  test: 'tests/tiktok-report-jobs.test.ts',
  reason:
    'Exact original task/advertiser/connection/token binding; bounded untranslated CSV_STRING retrieval with fresh status, row/date checks and explicit pending/failed/cancelled states.',
});
const tiktokContracts: ContractHooks = Object.freeze({
  readNotes: (plan: CompiledRequest) => (tiktokReportRoute(plan) ? [reportTaskNote] : []),
});

/**
 * Its captured catalog files 22 file, image, video and music actions under "Custom Conversions" (the owner's live check of 2026-11-30: the upload actions
 * were listed there). The capture is left as it is; the classification is AMCP's, by route: only a /custom_conversion/ route is a custom conversion, and the
 * rest are Files, the category the capture gives the chunked file upload routes.
 */
const refiled = (record: JsonObject): JsonObject =>
  record.category !== 'Custom Conversions' || /^\/v1\.3\/custom_conversion\//.test(String(record.path ?? ''))
    ? record
    : {...record, category: 'Files'};
const tiktokCatalog: CatalogHooks = Object.freeze({
  // The attribution-window read, which the capture lacks (r25-smartplus-app-rest; src/tiktok-attribution-window.ts).
  supplemental: Object.freeze({actions: tiktokAttributionWindowActions, requires: 'catalog' as const}),
  action: (a: Action): Action => {
    const raw = refiled(a.raw);
    return raw === a.raw ? a : {...a, raw};
  },
  // The captured pages and descriptions the capture verification and tests/catalog.test.ts replay, with the same correction.
  capture: (data: JsonObject): JsonObject =>
    Array.isArray(data.actions) ? {...data, actions: data.actions.map(refiled)} : refiled(data),
});

export const tiktokHooks: ProviderHooks = Object.freeze({
  gateway: 'tiktok_native_action',
  // The Business Centers and catalogs an administrator binds to a login (r25-m4b-catalogs, stage A). What a request leaves out is found first
  // in the Business Center and the currency of a catalog request, then in the attachments (r25-auto-tiktok): the two touch no request alike.
  resourceBindings: Object.freeze({
    ...tiktokCatalogBindingHooks,
    inspectProbe: tiktokInspectProbe,
    async resolve(plan: CompiledRequest, stage: ResolveStage): Promise<JsonObject | undefined> {
      const center = await resolveTiktokCatalogRequest(plan, stage),
        attached = await resolveTiktokAttached(plan, stage);
      if (!attached) return center;
      if (!center) return attached;
      return {
        ...center,
        ...attached,
        message: [center.message, attached.message].filter(m => typeof m === 'string').join(' '),
      };
    },
  }),
  catalog: tiktokCatalog,
  // Its ads and their previews for amcp_ad_previews (src/ad-previews.ts).
  previews: tiktokAdPreviews,
  compile: tiktokCompile,
  contracts: tiktokContracts,
  checks: Object.freeze({
    enums: tiktokEnumRules,
    shape: Object.freeze({after: tiktokWriteShape}),
    state: Object.freeze({
      // Published Instant Forms cannot be read by ID; every page is read through follow-up reads
      // (src/tiktok-instant-forms.ts), so their page information is expected rather than incomplete.
      complete: validateTiktokInstantFormState,
      target: tiktokStateTarget,
    }),
  }),
  review: Object.freeze({
    snapshot: tiktokSnapshot,
    verification: tiktokVerification,
    observed: tiktokObserved,
    accountState: tiktokAccountState,
    volatile: tiktokReviewVolatile,
  }),
  scope: Object.freeze({
    authorizers: Object.freeze([
      Object.freeze({
        name: 'tiktok_qualified_read',
        stage: 'before_families' as const,
        claims: (p: CompiledRequest) =>
          p.gateway === 'tiktok_native_action' && plainGetRead(p) && qualifiedTikTokRead(p),
        authorize: authorizeQualifiedTikTokRead,
      }),
    ]),
    resource: tiktokResourceScope,
  }),
  reads: Object.freeze({
    // Ad previews are POSTs the catalog marks as writes; they are reviewed reads, and their path words are not edits.
    plannedRead: (p: CompiledRequest) => !!tiktokPreviewRoute(p),
    wordExempt: (p: CompiledRequest) => !!tiktokPreviewRoute(p),
    qualifiedRead: qualifiedTikTokRead,
    postRead: (plan: CompiledRequest, pathname: string) =>
      tiktokReads.has(pathname.replace(/^\/open_api/, '')) || !!tiktokPreviewRoute(plan),
  }),
  paging: Object.freeze({
    nextPage(plan: CompiledRequest, response: unknown, next: CompiledRequest) {
      const d = obj(response),
        data = obj(d.data);
      if (tiktokIntegratedReport(plan)) {
        const page = tiktokReportPage(response, plan.query);
        if (page.page >= page.pages) return null;
        next.query.page = page.page + 1;
        return next;
      }
      const info = data.page_info ?? d.page_info;
      if (info) {
        if (Number(info.page) >= Number(info.total_page)) return null;
        next.query.page = Number(info.page) + 1;
        return next;
      }
      // Business, identity, mention and TTO lists page by cursor: {cursor, has_more} (13 catalogued reads declare a
      // cursor). The cursor is opaque, a number or a string by endpoint; has_more without one cannot be continued.
      if (data.has_more !== true) return null;
      const cursor = data.cursor;
      if (!((typeof cursor === 'string' && cursor) || (Number.isSafeInteger(cursor) && cursor >= 0)))
        throw new MirrorError('UNKNOWN_PAGINATION', 'TikTok reports more results but supplies no usable cursor.');
      next.query.cursor = cursor;
      return next;
    },
    // Integrated reports are collected whole from page one: their counts and native rows are checked across the
    // collection, and the merged result keeps the first page's counts, which describe the whole verified collection.
    whole: Object.freeze({
      claims: tiktokIntegratedReport,
      start(plan: CompiledRequest) {
        const dimensions = tiktokReportGrain(plan.query),
          nativeRows = new Set<string>();
        if ((plan.query.page ?? 1) !== 1)
          throw new MirrorError('REPORT_INCOMPLETE', 'Start a complete TikTok report collection at page one.');
        let expectedTotal: number | undefined;
        return (request: CompiledRequest, response: unknown) => {
          const page = tiktokReportPage(response, request.query, {
            total: expectedTotal ?? null,
            returned: nativeRows.size,
          });
          expectedTotal = page.total;
          for (const row of page.rows) {
            const key = tiktokReportRowKey(row, dimensions);
            if (nativeRows.has(key))
              throw new MirrorError(
                'REPORT_DUPLICATE_ROWS',
                'TikTok repeated a native reporting dimension tuple.',
                {
                  page_facts: {
                    page: page.page,
                    page_size: page.size,
                    total_number: page.total,
                    total_page: page.pages,
                    list_length: page.rows.length,
                    rule: 'duplicate_tuple',
                  },
                },
                502,
              );
            nativeRows.add(key);
          }
        };
      },
      pages: (data: unknown) => {
        const info = obj(obj(obj(data).data).page_info);
        return info.total_page ?? Math.ceil(info.total_number / info.page_size);
      },
      meaning:
        'TikTok reports are collected whole from page one: this repeats the collection with max_pages covering every page.',
    }),
  }),
  // The advertiser info read takes a list of one advertiser and returns it in data.list. It asks for the seven fields an
  // advertiser is known by (Q15, owner 2026-11-15; R2.5 M1, L1-02): without `fields` TikTok's answer carries the advertiser's
  // contact record, a signed licence link and its balance, which readiness, plan preflight and report collection kept as
  // evidence. What they read of it (the name, the currency and the time zone) is among the seven.
  accountRead: Object.freeze({
    plan(read: CompiledRequest, id: string) {
      read.path = tiktokAdvertiserInfoPath;
      read.query = tiktokAdvertiserQuery(id);
      return read;
    },
    account: (data: JsonObject) => data.data?.list?.[0],
  }),
  // Requests go under /open_api with the access token in Access-Token; a failed result is a non-zero code in an HTTP
  // 200 body, and the report reads carry their own deadline.
  wire: Object.freeze({
    path: (path: string) => (path.startsWith('/open_api/') ? path : '/open_api' + path),
    tokenHeader: 'Access-Token',
    deadline: (plan: CompiledRequest) =>
      plan.readOnly && plan.method === 'GET' ? plan.tiktokReportDeadline : undefined,
    csv: (plan: CompiledRequest) =>
      plan.tiktokReportRead?.kind === 'download' &&
      plan.method === 'GET' &&
      plan.path === '/v1.3/report/task/download/',
    reportData: (plan: CompiledRequest) => /\/report\/integrated\/get\/$/.test(plan.path),
    failedResult: (data: JsonObject) => data.code !== undefined && data.code !== 0,
    errors: Object.freeze({
      code: (body: unknown) => errorInteger(errorObject(body).code),
      classify: classifyTikTokError,
      request: tiktokInvalidParameter,
      billing: tiktokBilling,
      // G9: a refusal's code is all TikTok gives structurally (its parameter errors name a field only in free text, which
      // is never parsed here); its message is third-party text, kept in details.provider_message.
      tokens: (body: unknown) => {
        const code = errorInteger(errorObject(body).code);
        return code !== undefined && code !== 0 ? [{code}] : [];
      },
      text: (body: unknown) => errorObject(body).message,
    }),
  }),
  // Writes and campaigns (wave 4c): the guided traffic and conversion packs (CMP-07).
  campaign: Object.freeze({
    recipes: Object.freeze([
      Object.freeze({
        definition: tiktokTrafficRecipe,
        build: (b: JsonObject) => buildTiktokLaunchRecipe(b, false),
        context: tiktokTrafficContext,
      }),
      Object.freeze({
        definition: tiktokConversionRecipe,
        build: (b: JsonObject) => buildTiktokLaunchRecipe(b, true),
        context: tiktokConversionContext,
        // From 2027-01-01 its build refuses (src/tiktok-manual-cutoff.ts), and the listing marks it retired (R2.5 M4a merge, classic Q2).
        retiredBy: 'tiktok_manual_sales_app_lead_creates',
      }),
      // R2.5 M4: the Upgraded Smart+ packs, the replacement of the manual purchases pack from 2027-01-01.
      Object.freeze({
        definition: tiktokSmartPlusTrafficRecipe,
        build: (b: JsonObject) => buildTiktokSmartPlusRecipe(b, false),
        context: tiktokSmartPlusTrafficContext,
      }),
      Object.freeze({
        definition: tiktokSmartPlusConversionRecipe,
        build: (b: JsonObject) => buildTiktokSmartPlusRecipe(b, true),
        context: tiktokSmartPlusConversionContext,
      }),
      // R2.5 M4 (package r25-m4-search, stage 1; Q6, owner): a manual Search Ads campaign for allowlisted advertisers.
      Object.freeze({
        definition: tiktokSearchRecipe,
        build: (b: JsonObject) => buildTiktokSearchRecipe(b),
        context: tiktokSearchContext,
      }),
      // R2.5 M4 (package r25-m4-search2): the Smart+ Search pack, the Search route that stays if TikTok ends manual creates after 2026-12-31.
      Object.freeze({
        definition: tiktokSmartPlusSearchRecipe,
        build: (b: JsonObject) => buildTiktokSmartPlusSearchRecipe(b),
        context: tiktokSmartPlusSearchContext,
      }),
      // R2.5 M4b (package r25-m4b-smartlead): the Smart+ Instant Form lead generation pack.
      Object.freeze({
        definition: tiktokSmartPlusInstantFormRecipe,
        build: (b: JsonObject) => buildTiktokSmartPlusInstantFormRecipe(b),
        context: tiktokSmartPlusInstantFormContext,
      }),
      // The Lead Search pack of the same package (matrix C9): the Instant Form pack with a Search campaign and keywords.
      Object.freeze({
        definition: tiktokSmartPlusInstantFormSearchRecipe,
        build: (b: JsonObject) => buildTiktokSmartPlusInstantFormRecipe(b, undefined, true),
        context: tiktokSmartPlusInstantFormSearchContext,
      }),
    ]),
    // A campaign, its ad groups and their ads, read and recreated disabled (src/campaign-clone.ts).
    clone: Object.freeze({build: tiktokClone}),
    // A launch's campaign enabled (a Smart+ launch's through the Smart+ status family); no gate.
    activation: Object.freeze({steps: tiktokActivationSteps}),
    // A launch pack's Spark identity, post and pixel, before any predecessor is created (src/campaign-preflight.ts); a Smart+ pack's
    // also read its CTA portfolio (R2.5 M4), by the same reads on its own routes. A classic ad group or ad that names a pixel
    // without declaring the pixel prerequisite has it checked against the advertiser's list (r25-pixel-ownership).
    preflight: Object.freeze({
      prerequisites: async (
        plan: CompiledRequest,
        context: CampaignPreflightContext,
        _deferredPaths: string[],
        declared: string[],
      ) => [
        ...(await tiktokRecipePrerequisites(context.service, context.actor, plan, context.connectionId, declared)),
        ...(await tiktokSmartPlusRecipePrerequisites(
          context.service,
          context.actor,
          plan,
          context.connectionId,
          declared,
        )),
        ...(await tiktokPixelPrerequisites(plan, context, declared)),
      ],
    }),
    // A launch pack's identity, post and pixel, as its eligibility shows them (src/recipe-eligibility.ts); a Smart+ pack's CTA portfolio too, and the Search
    // pack's allowlist precondition. One chain, in this order (R2.5 M4a merge, join 2): the three functions answer different dependency IDs, so none shadows another.
    dependencyEvidence: (id: string, context: DependencyEvidenceContext) =>
      tiktokDependencyEvidence(id, context) ??
      tiktokSmartPlusDependencyEvidence(id, context) ??
      tiktokSearchDependencyEvidence(id, context),
    // The request_id of a Smart+ create is its plan's own (R2.5 M4, the lead's decision L3): the compile leaves a placeholder, the plan
    // engine gives it its value where the plan is saved, and the saved steps compare with the compiled ones for the eligibility reuse.
    bindToPlan: tiktokBindToPlan,
    unbindFromPlan: tiktokUnbindFromPlan,
  }),
  // Its parts of the reviewed write lifecycle (src/write-review.ts): Instant Forms cannot be read by ID, so the first
  // page of their read names how many more to read; the route of a classic ad create (an Upgraded Smart+ ad group has its
  // own: r25-field-tiktok, #2), a custom conversion, a CTA portfolio and a manual ad identity are checked against the
  // state, in that order, after every read.
  writes: Object.freeze({
    // "Set field F to V on these entities" (src/bulk-edits.ts, r25-bulk-edits).
    bulk: tiktokBulk,
    // Its response contract for the one mutation (src/write-outcome.ts).
    confirms: tiktokConfirms,
    // A status update to DELETE deletes, though its route is an update (src/write-effects.ts).
    deletes: (plan: CompiledRequest) =>
      /\/status\/update\/$/.test(plan.path) &&
      !!plan.body &&
      typeof plan.body === 'object' &&
      !Array.isArray(plan.body) &&
      (plan.body as JsonObject).operation_status === 'DELETE',
    // What an ad update in the earlier shape may set to null (R2.5 M4, the lead's review of r25-m4-classic, S3-2): the fields of each ad that its
    // creative leaves out, listed at prepare and again at execute as the review's `creative_impact`; nothing is refused.
    // Composed at the M4a merge (join 1): classic's listing for the ad update comes first, then smartops' disclosure of a standard child created under a
    // serving parent. Their routes are disjoint (the ad update; the standard ad group and ad creates, the only creates that have a serving parent: a
    // campaign is always created paused), so at most one of the two answers.
    impact: (plan: CompiledRequest, state: unknown[]) =>
      tiktokAdUpdateImpact(plan, state) ??
      tiktokAdgroupUpdateImpact(plan, state) ??
      tiktokServingChildImpact(plan, state),
    // A classic ad group update's fields that equal the ad group's own (restated or named) are no edit for the spend and activation rules (r25-update-shapes).
    unchangedFields: tiktokAdgroupUnchangedFields,
    withoutUnchanged: tiktokAdgroupWithoutUnchanged,
    // A campaign, ad group or ad write's state reads: the advertiser and parent of a create, or its exact targets.
    snapshots: tiktokStateReads,
    // An uncertain standard or Upgraded Smart+ create's reconciliation (src/write-reconciliation.ts): the advertiser's list in the
    // creation window around the claim, under the frozen parent, matched by exact name (R2.5 M2, L1-07; Smart+, R2.5 M4).
    createdLookup: tiktokCreated,
    // A classic campaign create without a request_id whose name an existing campaign holds is refused before it is sent: TikTok refuses a
    // duplicate name unless the request carries a request_id (every Smart+ create does), and then it is a warning (r25-name-uniqueness,
    // 2026-12-04; src/tiktok-name-lookup.ts cites the pages).
    nameLookup: tiktokNameLookup,
    // The offline event sets an Upgraded Smart+ ad names are read from the advertiser's list before the review is stored; a failed read is undecided (r25-undecided-prereq).
    // The pixel a classic ad group or ad names is read the same way (r25-pixel-ownership); the one hook slot runs both.
    prerequisiteLookups: (plan: CompiledRequest, read: StateReadBuilder) => [
      ...tiktokPrerequisiteLookups(plan, read),
      ...tiktokPixelLookups(plan, read),
    ],
    // Q1, owner 2026-11-15 (R2.5 M4, the lead's design (b) of L5): a child created ENABLE under parents the review reads serving serves at
    // once, so it asks for spend_change_confirmed (src/preflight.ts), and a standard one's review says so (Smart+ families say it themselves).
    activatesUnderServingParent: tiktokActivatesUnderServingParent,
    // The creates the verb in a path does not show (a negative keyword's add), for the summary (R2.5 S2-2).
    operation: tiktokOperation,
    morePages: tiktokInstantFormFollowUps,
    // A business phone number is shown and audited masked but for its last four digits (r25-m4b-smartlead; the owner's O4, 2026-11-29).
    shownRequest: tiktokShownRequest,
    // A refusal TikTok declares in an HTTP 200 body, with a code its return-code table defines as a refusal of the request
    // and no data, applied nothing: the review is rejected, not uncertain (Q16, owner 2026-11-15; R2.5 M2).
    rejectionIsNonApplied: tiktokRejectionIsNonApplied,
    // No `dedupeBody` (Q16, owner 2026-11-15; R2.5 M2, L1-09; the lead's review S1-1): AMCP sends no request_id of its own on a
    // TikTok create. TikTok's create pages say a different request_id is how a second object of the same name is created, and that a
    // key de-duplicates only within 10 seconds, so a key that is new for every review would switch off TikTok's own same-name
    // refusal across reviews and add nothing within a review, which is sent once. A key the caller supplies is frozen and sent as it
    // is. Whether AMCP sends one waits for the live check LV-10 (see WriteReviewHooks.dedupeBody). The one exception is a Smart+ campaign
    // or ad group create, where TikTok makes the key required: its resolve fills one, derived from the review's ID (src/tiktok-attached.ts).
    prerequisites(plan: CompiledRequest, values: unknown[]) {
      // An ad update in TikTok's own shape changes the ads of the ad group it names (R2.5 M4, L1-03).
      tiktokAdUpdatePrerequisites(plan, values);
      tiktokManualAdRoutePrerequisites(plan, values);
      // And, from 2027-01-01, an ad group create under a classic campaign TikTok stops creating ad groups for (R2.5 M4, L2).
      tiktokManualCutoffPrerequisites(plan, values);
      tiktokAdgroupConversionPrerequisites(plan, values);
      tiktokCtaPortfolioPrerequisites(plan, values);
      tiktokManualAdIdentityPrerequisites(plan, values);
    },
  }),
  listing: Object.freeze({
    extra: tiktokAttributionWindowActions,
    // The R&F inventory estimate's help from TikTok's live answers (r25-g58-live-fixes).
    notes: (action: Action) => (action.name === 'tiktok_rf_inventory_estimate' ? tiktokRfInventoryNotes : undefined),
  }),
  // Wave 4c round 6 (w4c-arc6-versions): what tools/list and amcp_tool_help say of its gateway (src/tool-notes.ts).
  notes: Object.freeze({
    description: 'Run one TikTok Business API action by name; LIST_ACTIONS and DESCRIBE_ACTION find it.',
    routing: true as const,
  }),
  // Wave 4c round 6 (w4c-arc6-tables): its rows of the shared tables (src/provider-hooks.ts orders them). Its top-level
  // parameters (src/parameters.ts): its account aliases and its lead region and comment scope controls.
  parameters: Object.freeze({
    accountAliases: Object.freeze(['advertiser_id', 'account_id']),
    platformControls: Object.freeze(['lead_region', 'comment_scope']),
  }),
  // Its report and change-log job families and what each guarantees (src/provider-jobs.ts).
  jobFamilies: Object.freeze([
    Object.freeze({
      family: 'tiktok_report_jobs',
      kind: 'report' as const,
      admission: 'One per second and 500 per hour per app and account (admitTiktokReport).',
      lost_response: 'Uncertain; the original task is checked, never resubmitted.',
      retrieval: 'The original task is checked and its bounded file downloaded with the same login.',
    }),
    Object.freeze({
      family: 'tiktok_change_log_tasks',
      kind: 'change_log' as const,
      admission: 'The deployment-wide hourly bound per account (admitProviderJob).',
      lost_response: 'Uncertain; the original task is checked, never resubmitted.',
      retrieval: 'The original task’s status and bounded download.',
    }),
  ]),
});

// Writes and campaigns (wave 4c): moved verbatim from confirmedMutationResult (src/write-outcome.ts).
/** Code 0, and a create returns the one ad ID, or the created entity IDs. */
function tiktokConfirms(
  plan: CompiledRequest,
  _result: TransportResult,
  {data: d, segments, hasId}: MutationResponse,
): boolean {
  if (d.code !== 0) return false;
  if (!plan.path.endsWith('/create/')) return true;
  const kind = segments[2]!,
    data = object(d.data);
  if (kind === 'ad') {
    const ids = data.ad_ids ?? [data.ad_id];
    return Array.isArray(ids) && ids.length === 1 && typeof ids[0] === 'string' && /^\d+$/.test(ids[0]);
  }
  return (
    hasId(data[kind + '_id']) ||
    (Array.isArray(data[kind + '_ids']) && data[kind + '_ids'].length > 0 && data[kind + '_ids'].every(hasId))
  );
}
