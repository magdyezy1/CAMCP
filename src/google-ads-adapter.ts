import type {
  CompileDraft,
  CompileHooks,
  ContractHooks,
  ContractLegacy,
  ContractNote,
  ContractRow,
  ExpectState,
  ProviderHooks,
  ProviderVerificationRead,
  ResolveStage,
  StateTarget,
  WireHeaders,
} from './provider-adapter.js';
import type {Action, CompiledRequest, Connection, Credentials, JsonObject} from './types.js';
import {googleAdsReviewVolatile} from './google-review-volatile.js';
import type {Registry} from './catalog.js';
import type {TransportResult} from './transport.js';
import {MirrorError} from './errors.js';
import {maskPaths} from './plain-update.js';
// The write-shape and state refusals keep the write stages' own helpers (src/write-common.ts), and the verification
// reads the workspace's (src/workspace-core.ts).
import {fail, object, snake} from './write-common.js';
import {bad, obj} from './workspace-core.js';
import {stable} from './security.js';
import {violationSet} from './violation-set.js';
import {keywordPlanObserved} from './google-keyword-plan-writes.js';
import {assetSetCanonical} from './google-asset-set-writes.js';
import {googleSegmentResource, googleSegmentCanonical} from './google-custom-segments.js';
import {googleUserListCanonical} from './google-user-lists.js';
import {googleValueRuleCanonical} from './google-value-rules.js';
import {fillGoogleCreateDefaults, googleConfigurationObserved} from './google-configuration-writes.js';
import {
  assertGoogleGenerationScope,
  googleGenerationKind,
  googleGenerationPlan,
  googleGenerationResult,
  validateGoogleGeneration,
} from './google-generation.js';
import {googleContractEvidence, googleJson, validateGoogleRequest} from './google-contracts.js';
import {
  currentGoogleAdsCapture,
  extendGoogleAdsTool,
  googleAdsActionAliases,
  googleAdsActionVersion,
  googleAdsContract,
  googleAdsCustomers,
  googleAdsRequestChange,
  googleAdsVersion,
} from './google-version.js';
import {adaptGoogleLegacy, googleLegacyCoverage} from './google-legacy.js';
import {isAdPath, maskList, refuseAdMask} from './google-ad-mask.js';
// Wave 4c round 6 (w4c-arc6-versions): its version's request paths and configuration warning.
import {googleAdsPath, googleDeveloperTokenWarning} from './google-version.js';
import legacyMapping from './google-legacy-mapping.json' with {type: 'json'};
import {dataManagerActions} from './google-data-manager-routes.js';
// Wave 4c round 6 (w4c-arc6-tables): the Data Manager routes' origin, which its wire contract names.
import {dataManagerOrigin} from './google-data-manager-routes.js';
import {
  boundedWait,
  errorObject,
  errorToken,
  type ProviderErrorCandidate,
  type ProviderErrorToken,
} from './provider-error-core.js';
import {googleAdsInvalidArgument} from './google-rpc-errors.js';
import type {ProviderErrorClass, ProviderErrorContext, ProviderErrorInput} from './provider-error-taxonomy.js';
// Writes and campaigns (wave 4c).
import {
  buildGoogleSearchRecipe,
  googleRecipeLookup,
  googleSearchDependencyEvidence,
  googleSearchRecipeContext,
  googleSearchRecipes,
} from './google-search-recipes.js';
import {
  buildGooglePmaxRecipe,
  googlePmaxContext,
  googlePmaxDependencyEvidence,
  googlePmaxRecipe,
} from './google-pmax-recipe.js';
import {validateGoogleTargetingState} from './google-targeting-writes.js';
import {
  googleCreatesUnderPausedParents,
  googleRemovalsAlreadyDone,
  googleRemovesUnusedBudgets,
  validateGooglePausedParents,
} from './google-paused-parents.js';
import {googleReferencedBudget, googleStateReadNotices, googleStateReads} from './google-state-reads.js';
import {googleBatch as googleReadBatch} from './google-batched-reads.js';
import {googleClone, googleCloneSelection, googleCloneShrinkAdvice} from './google-campaign-clone.js';
import {composeGoogleBuild} from './google-atomic-builds.js';
import {googleActivationGates, googleActivationRecord, googleActivationSteps} from './google-recipe-activation.js';
import {googlePreflight} from './google-preflight.js';
import type {DependencyEvidenceContext, MutationResponse} from './provider-adapter.js';
import {googleRejectionIsNonApplied} from './google-write-rejection.js';
import {googleCreated, googleNamedTargets} from './google-write-reconciliation.js';
import {googleNameLookup} from './google-name-lookup.js';
import {assertChainWithin, chainLimits, containsTempName} from './google-temp-names.js';
import {withDefaultListingSource} from './google-listing-groups.js';
import {googleShoppingTreeKind} from './google-shopping-tree.js';
import {validateOnlySentence} from './google-tree.js';
import {listingGroupBuildCatalog} from './google-listing-group-routes.js';
import {listingGroupBuildHooks} from './google-listing-group-build.js';
// Writes and campaigns (wave 4c): the spending policy's Google Ads parts.
import {assertGoogleAccessPolicy} from './google-user-access.js';
import {pinnedJson} from './pinned-json.js';
// Wave 4c round 6 (w4c-arc6-catalog).
import {normalizeAccount} from './account-id.js';
import {googleAdPreviews} from './google-ad-previews.js';
import {resolveGoogleAttached} from './google-ads-attached.js';
import {usageNotExposed} from './provider-usage.js';
import {googleBulk} from './google-ads-bulk-edits.js';
import {googleBilling} from './provider-billing.js';

/** The first errorCode token of a Google Ads failure (GoogleAdsFailure details), else the RPC status. */
function googleErrorCode(body: unknown): string | number | undefined {
  const error = errorObject(errorObject(body).error);
  for (const detail of Array.isArray(error.details) ? error.details.slice(0, 10) : [])
    for (const row of Array.isArray(errorObject(detail).errors) ? errorObject(detail).errors.slice(0, 10) : []) {
      const found = Object.values(errorObject(errorObject(row).errorCode))
        .map(errorToken)
        .find(Boolean);
      if (found) return found;
    }
  return errorToken(error.status);
}
/** An error family as its token spells it: assetGroupError is ASSET_GROUP_ERROR. */
const googleErrorFamily = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
/**
 * The error families and the family/enum pairs of the pinned ErrorCode schema of the version AMCP sends (the review's S2-1):
 * the property names are the families and each lists its enums. Built once, the first time a refusal asks, from the vendored
 * Discovery document; a missing schema leaves both sets empty, so nothing is quoted rather than anything.
 */
let googleKnownErrors: {families: ReadonlySet<string>; pairs: ReadonlySet<string>} | undefined;
function googleErrorNames() {
  if (!googleKnownErrors) {
    const families = new Set<string>(),
      pairs = new Set<string>(),
      schema = errorObject(
        errorObject(
          errorObject(
            errorObject(pinnedJson<JsonObject>('generated/vendor-routes.json').schemaComponents)[googleAdsContract],
          ).schemas,
        )['GoogleAdsGoogleads' + googleAdsVersion.toUpperCase() + 'Errors__ErrorCode'],
      );
    for (const [key, property] of Object.entries(errorObject(schema.properties))) {
      const family = googleErrorFamily(key);
      families.add(family);
      for (const value of Array.isArray(errorObject(property).enum) ? errorObject(property).enum : [])
        if (typeof value === 'string') pairs.add(family + '/' + value);
    }
    googleKnownErrors = {families, pairs};
  }
  return googleKnownErrors;
}
/** Whether Google's own schema holds the family and enum of a token row: only then may a message quote the words. */
function googleErrorQuotable(row: ProviderErrorToken): boolean {
  const {families, pairs} = googleErrorNames();
  if (row.code === undefined || typeof row.code !== 'string') return false;
  return row.enum === undefined ? families.has(row.code) : pairs.has(row.code + '/' + row.enum);
}
/** The errors of the GoogleAdsFailure details of a refusal (at most ten of ten, as googleErrorCode reads them). */
function googleFailureErrors(body: unknown): Record<string, any>[] {
  const error = errorObject(errorObject(body).error),
    rows: Record<string, any>[] = [];
  for (const detail of Array.isArray(error.details) ? error.details.slice(0, 10) : [])
    for (const row of Array.isArray(errorObject(detail).errors) ? errorObject(detail).errors.slice(0, 10) : [])
      rows.push(errorObject(row));
  return rows;
}
/**
 * The closed-set tokens of a Google Ads refusal (G9): each GoogleAdsFailure error's error family and enum (`errorCode` is
 * a oneof of one: `{assetGroupError: "NOT_ENOUGH_MARKETING_IMAGE_ASSET"}` is ASSET_GROUP_ERROR and that enum), the index of
 * the failing operation (the first path element when it is the request's operation list) and the field path
 * (`location.fieldPathElements`, as validation.fieldPaths reads them). The policy a refusal names, and whether Google says
 * an exemption may be asked for, are read from the error's details in the v25 names of the pinned schema
 * (r25-field3-errors, AMCP-03; GoogleAdsGoogleadsV25Errors__ErrorDetails): `policyViolationDetails.key.policyName` and
 * `.isExemptible`, else the first `policyFindingDetails.policyTopicEntries` entry's `topic` and `type`. The error's
 * `trigger.stringValue` is offered as the trigger; the shared rule keeps it only when the request holds it. The policy's
 * own sentences (`externalPolicyName`, `externalPolicyDescription`) are free text and are never read here. The transport
 * checks every token again and drops what fails its pattern; no message text is read here.
 */
function googleProviderErrors(body: unknown): ProviderErrorCandidate[] {
  return googleFailureErrors(body).map(row => {
    const [family, value] = Object.entries(errorObject(row.errorCode))[0] ?? [],
      elements: Record<string, any>[] = (
        Array.isArray(errorObject(row.location).fieldPathElements) ? errorObject(row.location).fieldPathElements : []
      )
        .slice(0, 20)
        .map(errorObject),
      first = elements[0],
      details = errorObject(row.details),
      violation = errorObject(details.policyViolationDetails),
      entries = errorObject(details.policyFindingDetails).policyTopicEntries,
      topic = errorObject(Array.isArray(entries) ? entries[0] : undefined);
    return {
      code: family === undefined ? undefined : googleErrorFamily(family),
      enum: value,
      operation_index:
        first && /^(?:mutate_operations|mutateOperations|operations)$/.test(String(first.fieldName))
          ? first.index
          : undefined,
      // A path is the whole list of names or nothing: one element without a name leaves no path to trust.
      field_path:
        elements.length && elements.every(p => typeof p.fieldName === 'string')
          ? elements.map(p => p.fieldName + (Number.isInteger(p.index) ? '[' + p.index + ']' : '')).join('.')
          : undefined,
      policy: {
        name: errorObject(violation.key).policyName ?? topic.topic,
        topic_type: topic.type,
        exemptible: violation.isExemptible,
      },
      trigger: errorObject(row.trigger).stringValue,
    };
  });
}
/** Google's own first sentence of a refusal: its first error's message, else the response's (third-party text). */
const googleProviderText = (body: unknown): unknown =>
  googleFailureErrors(body).find(row => typeof row.message === 'string' && row.message)?.message ??
  errorObject(errorObject(body).error).message;
/** Google Ads QuotaErrorDetails.retryDelay ("30s", "1.5s"), as milliseconds. */
function googleRetryDelay(row: Record<string, any>): number | undefined {
  const value = errorObject(errorObject(row.details).quotaErrorDetails).retryDelay,
    match = typeof value === 'string' ? /^(\d{1,6}(?:\.\d{1,9})?)s$/.exec(value) : null;
  return match ? Math.ceil(Number(match[1]) * 1000) : undefined;
}
/**
 * The AuthorizationError values that name the account's own state (Google Ads API reference, AuthorizationError enum, v22, read 2026-12-08; both are in the pinned schema
 * generated/vendor-routes.json too): CUSTOMER_NOT_ENABLED, "The customer account can't be accessed because it is not yet enabled or has been deactivated", and
 * ACTION_NOT_PERMITTED_FOR_SUSPENDED_ACCOUNT, an action the page does not permit because the Google Ads account is suspended. Only a write is answered by them
 * (r25-live63-fixes item 2): a read of such an account is "cannot be accessed", which the report card words on its own (src/report-errors.ts). The enum's other values
 * (ACTION_NOT_PERMITTED, a Cloud project without production access; a missing role; a developer token) name no account state and are not read here.
 */
const googleAccountStateErrors: ReadonlySet<string> = new Set([
  'CUSTOMER_NOT_ENABLED',
  'ACTION_NOT_PERMITTED_FOR_SUSPENDED_ACCOUNT',
]);
/**
 * RESOURCE_TEMPORARILY_EXHAUSTED is a documented throttle of the whole login, and the account-state authorization errors above refuse a write; anything else is
 * classified generically.
 */
function classifyGoogleError(input: ProviderErrorInput, context: ProviderErrorContext): ProviderErrorClass | undefined {
  const error = errorObject(errorObject(input.body).error);
  for (const detail of Array.isArray(error.details) ? error.details.slice(0, 10) : [])
    for (const row of Array.isArray(errorObject(detail).errors) ? errorObject(detail).errors.slice(0, 10) : []) {
      const errorCode = errorObject(errorObject(row).errorCode);
      if (errorCode.quotaError === 'RESOURCE_TEMPORARILY_EXHAUSTED')
        return {
          ...context.base,
          code: 'PLATFORM_RATE_LIMIT',
          layer: 'rate_limit',
          retryable: input.readOnly || context.legacyRetryable,
          retryAfterMs: boundedWait(Math.max(googleRetryDelay(errorObject(row)) ?? 30000, input.retryAfterMs ?? 0)),
          cooldownScope: 'login',
          documented: true,
        };
      if (!input.readOnly && googleAccountStateErrors.has(String(errorCode.authorizationError)))
        return {
          ...context.base,
          code: 'PROVIDER_ACCOUNT_NOT_WRITABLE',
          layer: 'account_state',
          retryable: false,
          documented: true,
        };
    }
  return undefined;
}

// Read-only metadata is a compatibility observation, never sufficient execution authorization: POST reads must match
// this separately maintained list of documented read methods.
const googleReadMethods = new Set([
  'search',
  'searchStream',
  'suggest',
  'generateAudienceCompositionInsights',
  'generateAudienceDefinition',
  'generateAudienceOverlapInsights',
  'generateInsightsFinderReport',
  'generateSuggestedTargetingInsights',
  'generateTargetingSuggestionMetrics',
  'searchAudienceInsightsAttributes',
  'listInsightsEligibleDates',
  'generateBenchmarksMetrics',
  'listBenchmarksAvailableDates',
  'listBenchmarksLocations',
  'listBenchmarksProducts',
  'listBenchmarksSources',
  'suggestBrands',
  'generateCreatorInsights',
  'generateTrendingInsights',
  'generateAdGroupThemes',
  'generateKeywordForecastMetrics',
  'generateKeywordHistoricalMetrics',
  'generateKeywordIdeas',
  'generateConversionRates',
  'generateReachForecast',
  'listPlannableLocations',
  'listPlannableProducts',
  'listPlannableUserInterests',
  'listPlannableUserLists',
  'quoteCampaigns',
  'suggestKeywordThemes',
  'suggestSmartCampaignAd',
  'suggestSmartCampaignBudgetOptions',
  'suggestTravelAssets',
]);
// Root-level RPCs are /vNN:method, not /vNN/customers/...:method. These documented planning metadata reads create no
// customer-owned resources.
const googleGlobalReadMethods = new Set([
  'generateConversionRates',
  'listBenchmarksAvailableDates',
  'listBenchmarksLocations',
  'listBenchmarksProducts',
  'listBenchmarksSources',
  'listPlannableLocations',
  'listPlannableProducts',
  'listPlannableUserInterests',
  'listPlannableUserLists',
]);
// Two documented planning reads sit under a service rather than the root: /vNN/audienceInsights:listInsightsEligibleDates
// and /vNN/keywordThemeConstants:suggest. Neither names a customer.
const googleGlobalServiceReads = new Set([
  'audienceInsights:listInsightsEligibleDates',
  'keywordThemeConstants:suggest',
]);
/** A documented Google Ads planning read outside any customer (a decoded path). */
export function googleGlobalRead(pathname: string): boolean {
  const m = /^\/v\d+(?::([A-Za-z]+)|\/([A-Za-z]+:[A-Za-z]+))$/.exec(pathname);
  return !!m && (m[1] ? googleGlobalReadMethods.has(m[1]) : googleGlobalServiceReads.has(m[2]!));
}

/** A documented planning read outside any customer: in scope for every bound account (ScopeGuard, after the families). */
function googleGlobalPlanningRead(p: CompiledRequest): boolean {
  if (p.gateway !== 'google_ads_native_action' || !p.readOnly || p.method !== 'POST') return false;
  try {
    return googleGlobalRead(decodeURIComponent(p.path));
  } catch {
    return false;
  }
}

/** A server-derived optional association query (googleState.allowMissing), whose empty result ProtoJSON omits. */
const optionalState = (read: CompiledRequest) => read.googleState?.allowMissing === true;
/** ProtoJSON omits an empty repeated `results`: only an optional association query reads that as absence. */
function emptyOptionalState(read: CompiledRequest, result: TransportResult, data: JsonObject) {
  return (
    optionalState(read) &&
    result.status === 200 &&
    result.data !== null &&
    typeof result.data === 'object' &&
    !Array.isArray(result.data) &&
    data.results === undefined &&
    (Object.keys(data).length === 0 ||
      typeof data.fieldMask === 'string' ||
      typeof data.queryResourceConsumption === 'string')
  );
}
/** A Google state query must return exactly its requested resources (an optional one, at most them, once each). */
function googleStateTarget(
  read: CompiledRequest,
  result: TransportResult,
  data: JsonObject,
  {id, sameIds}: StateTarget,
) {
  const optionalGoogle = optionalState(read);
  if (emptyOptionalState(read, result, data)) data.results = [];
  if (!Array.isArray(data.results) || (!data.results.length && !optionalGoogle))
    fail('STATE_NOT_FOUND', 'Google state query returned no target rows.');
  const q = String(object(read.body).query),
    type = q.match(/ FROM ([a-z_]+)/)?.[1];
  if (type === 'customer') {
    sameIds(
      data.results.map((r: JsonObject) => r.customer?.id),
      [id],
    );
    return;
  }
  if (!type) fail('STATE_READ_FAILED', 'Unrecognized Google state query.');
  const expected = [...q.matchAll(/'(customers\/[^']+)'/g)].map(m => m[1]),
    camel = type!.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
    actual = data.results.map(
      (r: JsonObject) => (r[camel] ?? r[type!])?.resourceName ?? (r[camel] ?? r[type!])?.resource_name,
    );
  if (optionalGoogle) {
    if (
      read.googleState!.resource !== type ||
      stable(read.googleState!.names) !== stable(expected) ||
      new Set(actual).size !== actual.length ||
      actual.some((name: unknown) => typeof name !== 'string' || !expected.includes(name))
    )
      fail(
        'STATE_TARGET_MISMATCH',
        'Optional state must contain only unique, exactly requested association identities.',
      );
  } else sameIds(actual, expected);
}
/**
 * Google refuses `shopping_setting.enable_local: false` when a Shopping campaign is created (OPERATION_NOT_PERMITTED_FOR_CONTEXT,
 * the owner's live refusal, R2.5 M3, G7), so the create is refused here, at prepare, instead of at execute. The documentation
 * (https://developers.google.com/google-ads/api/docs/shopping-ads/create-campaign) describes the field only as "the option to
 * enable ads for products sold in local stores", so the rule is UNVERIFIED for any other channel and is not applied to one. Either
 * spelling of the keys is read; the details name the field as the snake_case path, and a build meets this through its one-operation
 * request (google-atomic-builds.ts), which adds its own operation index.
 */
function refuseEnableLocalOnCreate(create: JsonObject, operation: number) {
  const settings = [object(create.shopping_setting), object(create.shoppingSetting)];
  if (
    [create.advertising_channel_type, create.advertisingChannelType].includes('SHOPPING') &&
    settings.some(s => s.enable_local === false || s.enableLocal === false)
  )
    fail(
      'INVALID_MUTATION',
      'Google refuses shopping_setting.enable_local: false when a Shopping campaign is created (OPERATION_NOT_PERMITTED_FOR_CONTEXT); omit enable_local, or set it to true.',
      {operation, field: 'operations[' + operation + '].create.shopping_setting.enable_local'},
    );
}
/**
 * Google's write shape: 1–25 homogeneous native operations, atomic and applied (never partial or validate-only), each
 * one create, update or remove. A new campaign starts PAUSED, or ENABLED with spend_change_confirmed (r25-active-campaigns); its ad groups,
 * ads and asset groups may start ENABLED under a parent the review reads as PAUSED, or as serving with the flag (google-paused-parents.ts).
 */
export function googleWriteShape(plan: CompiledRequest, body: JsonObject, expect: ExpectState) {
  // Operations linked by temporary names are one chain: they are never split, so they meet this limit as one request and
  // are refused with their own code, whose message the splitter does not read (R2.5 M3, L2-06 and G4c). Google's 25 for
  // independent operations is not raised (Q28, owner 2026-11-15). L2-02, the lead's decision of 2026-11-30 (R2.5 M5): a one-service review stays at 25;
  // the volume of a go-live goes through the atomic edit build (src/google-atomic-builds.ts), which takes the updates and removals of one account in one
  // all-or-nothing request, up to 1,000 operations.
  // r25-violations-waves-1b: every rule of the shape is judged. Its refusals carry four documented codes (the set's default and the others
  // named here); the answer's own code and field are the first rule's, the one the old code threw first. The operation count is the guard of
  // the rules that walk the operations, and a null or non-object operation is refused by its own rule instead of crashing a walk.
  const set = violationSet('WRITE_CONTRACT_UNAVAILABLE', [
    'INVALID_MUTATION',
    'TEMP_ID_CHAIN_TOO_LONG',
    'PAUSED_CREATION_REQUIRED',
    'INVALID_UPDATE_MASK',
  ]);
  // A chain over the limit is the same fact as an over-long list, said with its own code: the count rule runs only when the chain rule held.
  const chained = set.rule('operations', () => assertChainWithin(body.operations, chainLimits.oneService, plan.action));
  const counted =
    chained &&
    set.rule('operations', () => {
      if (!Array.isArray(body.operations) || !body.operations.length || body.operations.length > 25)
        fail('WRITE_CONTRACT_UNAVAILABLE', 'Reviewed Google mutations require 1–25 homogeneous native operations.');
    });
  const operations: unknown[] = counted ? body.operations : [];
  const isObjectOp = (op: unknown): op is JsonObject => !!op && typeof op === 'object';
  if (/\/campaigns:mutate$/.test(plan.path))
    for (const [i, op] of operations.entries()) {
      if (!isObjectOp(op) || !op.create) continue;
      // r25-active-campaigns (owner 2026-12-02, "every platform"): a campaign may start ENABLED. googlePausedCreation is false for it, so the
      // generic spend match asks for spend_change_confirmed, and the owner's allow_activation and the caps apply as to any ENABLED create.
      set.rule('operations[' + i + '].create.status', () => expect(op.create, 'status', ['PAUSED', 'ENABLED']));
      set.rule('operations[' + i + '].create', () => refuseEnableLocalOnCreate(op.create, i));
    }
  if (/\/(adGroups|adGroupAds|assetGroups):mutate$/.test(plan.path))
    for (const [i, op] of operations.entries())
      if (isObjectOp(op) && op.create)
        set.rule('operations[' + i + '].create.status', () => expect(op.create, 'status', ['PAUSED', 'ENABLED']));
  // r25-google-ad-edits-mixed (Refusal B): the pinned v25 document marks AdGroupAd.ad Immutable, so an update of an ad group ad that names the ad goes to
  // AdService (google-ad-mask.ts), which the refusal says with the call.
  if (/\/adGroupAds:mutate$/.test(plan.path))
    for (const [i, op] of operations.entries())
      if (isObjectOp(op) && isObjectOp(op.update)) {
        const mask = op.update_mask ?? op.updateMask;
        set.rule('operations[' + i + '].update_mask', () => {
          if (maskList(mask).some(isAdPath)) refuseAdMask(op.update, mask, 'operations[' + i + '].update_mask');
        });
      }
  set.rule('partial_failure', () => {
    if (body.partial_failure === true || body.partialFailure === true)
      fail(
        'WRITE_CONTRACT_UNAVAILABLE',
        'Execute homogeneous Google mutations atomically; partial_failure must be false.',
      );
  });
  // The one sentence of every Google review that was sent validateOnly: what validates it instead (r25-fr-listings, the owner's friction report A3).
  set.rule('validate_only', () => {
    if (body.validate_only === true || body.validateOnly === true)
      fail('WRITE_CONTRACT_UNAVAILABLE', validateOnlySentence, {
        field: body.validateOnly === true ? 'validateOnly' : 'validate_only',
        instead: 'provider_check',
      });
  });
  for (const [i, op] of operations.entries())
    set.rule('operations[' + i + ']', () => {
      if (!isObjectOp(op) || ['create', 'update', 'remove'].filter(k => op[k] !== undefined).length !== 1)
        fail('INVALID_MUTATION', 'Each Google operation must contain exactly one create, update or remove.');
    });
  set.done();
}

/**
 * The state a review keeps of a Google state query: its rows, each named resource once and exactly the requested ones
 * (an optional association query: no others), sorted, each in its canonical configuration.
 */
function googleSnapshot(read: CompiledRequest, d: JsonObject): unknown {
  const query = String((read.body as JsonObject)?.query ?? ''),
    resource = /\bFROM\s+([a-z_]+)/i.exec(query)?.[1];
  const rows = d.results ?? (read.googleState?.allowMissing ? [] : undefined);
  if (!Array.isArray(rows)) return d;
  // Even customer reads without resource_name must exclude query cost, field
  // masks, summary metrics and future envelope metadata. Never ignore a nonempty
  // nextPageToken here instead of rejecting the incomplete raw response first.
  if (!resource || !query.includes(resource + '.resource_name')) return {results: rows};
  const key = resource.replace(/_([a-z])/g, (_m, c) => c.toUpperCase()),
    seen = new Set<string>();
  const items = rows.map((row: JsonObject) => {
    const value = row[resource] ?? row[key],
      id = value?.resourceName ?? value?.resource_name;
    if (typeof id !== 'string' || !id || seen.has(id))
      throw new MirrorError(
        'STATE_RESOURCE_INVALID',
        'The state response contains missing or duplicate resource identities.',
        {},
        502,
      );
    seen.add(id);
    return {id, row};
  });
  const expected = [...new Set([...query.matchAll(/'(customers\/[^']+)'/g)].map(m => m[1]!))];
  if (
    expected.length &&
    (read.googleState?.allowMissing
      ? items.some(item => !expected.includes(item.id))
      : expected.length !== seen.size || expected.some(id => !seen.has(id)))
  )
    throw new MirrorError(
      'STATE_RESOURCE_MISMATCH',
      'The state response does not cover exactly the requested resources.',
      {},
      409,
    );
  items.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  const state = {
    results: items.map(item =>
      resource.startsWith('keyword_plan')
        ? {...item.row, [key]: keywordPlanObserved(resource, item.row[key])}
        : googleSegmentResource(resource)
          ? {
              ...item.row,
              [item.row[resource] ? resource : key]: googleSegmentCanonical(
                resource,
                item.row[resource] ?? item.row[key],
                true,
              ),
            }
          : resource === 'user_list'
            ? {
                ...item.row,
                [item.row[resource] ? resource : key]: googleUserListCanonical(item.row[resource] ?? item.row[key]),
              }
            : resource === 'conversion_value_rule'
              ? {
                  ...item.row,
                  [item.row[resource] ? resource : key]: googleValueRuleCanonical(
                    resource,
                    item.row[resource] ?? item.row[key],
                  ),
                }
              : item.row,
    ),
  };
  return [
    'asset',
    'asset_set',
    'asset_set_asset',
    'campaign_asset_set',
    'ad_group_asset_set',
    'customer_asset_set',
  ].includes(resource)
    ? assetSetCanonical(state)
    : state;
}
/**
 * The reads that show Google mutations took effect: each operation's resource, read back with its state query; a
 * removal reads as absent, and a bidding strategy proves its oneof through Google's selectable native enum.
 */
function googleVerification(
  plan: CompiledRequest,
  result: JsonObject,
  _read: (path: string, query?: JsonObject) => CompiledRequest,
  snapshots: (plan: CompiledRequest) => CompiledRequest[],
): ProviderVerificationRead[] {
  const b = (plan.body ?? {}) as JsonObject,
    d = result.data ?? {};
  const leaves = (value: JsonObject, prefix = ''): string[] =>
    Object.entries(value).flatMap(([k, v]) => (obj(v) ? leaves(v, prefix + snake(k) + '.') : [prefix + snake(k)]));
  return (d.results ?? []).map((r: JsonObject, i: number) => {
    const op = b.operations[i],
      record = op.create ?? op.update,
      // R2.5 M5 (row 20 of the split; the finding of the M3 live check F1, as builds already apply it): Google names a campaign budget created with
      // `explicitly_shared: false` after the campaign that uses it, so its `name` is neither read back nor compared; a shared budget keeps comparing it.
      namedByItsCampaign =
        !!op.create &&
        /\/campaignBudgets:mutate$/.test(plan.path) &&
        (op.create.explicitly_shared ?? op.create.explicitlyShared) === false,
      expected = op.remove
        ? {status: 'REMOVED'}
        : Object.fromEntries(
            Object.entries(record).filter(
              ([k]) => !['resource_name', 'resourceName'].includes(k) && !(namedByItsCampaign && k === 'name'),
            ),
          );
    // An empty bidding message has no scalar leaves. Prove its oneof through Google's selectable native enum,
    // rather than letting an empty object compare successfully with any or no strategy (F-185).
    if (/\/campaigns:mutate$/.test(plan.path) && !op.remove) {
      const schemes: Record<string, string> = {
        manual_cpc: 'MANUAL_CPC',
        target_spend: 'TARGET_SPEND',
        maximize_conversions: 'MAXIMIZE_CONVERSIONS',
        maximize_conversion_value: 'MAXIMIZE_CONVERSION_VALUE',
      };
      const chosen = Object.keys(expected).find(key => Object.hasOwn(schemes, snake(key)));
      if (chosen) {
        expected.bidding_strategy_type = schemes[snake(chosen)];
        // MaximizeConversions.target_cpa_micros is an implicit-presence proto3 int64. Selecting it establishes
        // zero when ProtoJSON omits the default; a positive unexpected target must not verify an untargeted plan.
        if (
          snake(chosen) === 'maximize_conversions' &&
          obj(expected[chosen]) &&
          !Object.keys(expected[chosen]).some(key => snake(key) === 'target_cpa_micros')
        )
          expected[chosen] = {...expected[chosen], target_cpa_micros: '0'};
        // MaximizeConversionValue.target_roas is likewise an implicit-presence proto3 double in v25.
        if (
          snake(chosen) === 'maximize_conversion_value' &&
          obj(expected[chosen]) &&
          !Object.keys(expected[chosen]).some(key => snake(key) === 'target_roas')
        )
          expected[chosen] = {...expected[chosen], target_roas: 0};
      }
    }
    const fake = {
      ...plan,
      body: {
        operations: [
          op.remove
            ? {remove: op.remove}
            : {update: {resource_name: r.resourceName, ...expected}, update_mask: leaves(expected).join(',')},
        ],
      },
    };
    const p = snapshots(fake)[0]!;
    if (Object.keys(expected).some(key => snake(key) === 'maximize_conversion_value'))
      // Added after GAQL compilation: this local typed proof marker is never a native request field.
      expected.amcp_conversion_value_target_shape_valid = true;
    if (op.remove) {
      const resource = String((p.body as JsonObject).query).match(/ FROM ([a-z_]+)/)?.[1];
      if (!resource) bad('Removal has no exact state read.', 'VERIFICATION_UNSUPPORTED');
      p.googleState = {resource, names: [r.resourceName], allowMissing: true, removedAsAbsent: true};
    }
    // The operations of one resource type are read back together, each judged on its own row (R2.5 M5, r25-m5-readbacks, L2-11).
    return {read: p, expected, id: r.resourceName, batch: googleReadBatch(p, r.resourceName)};
  });
}
/**
 * What a Google verification read shows: a removed resource reads as REMOVED once its read finds nothing (only Google's
 * state reads carry googleState); otherwise the first row's resource as observed, with the implicit zero targets of
 * Maximize Conversions and Maximize Conversion Value made explicit and the value target's shape checked.
 */
function googleObserved(plan: CompiledRequest, data: JsonObject): JsonObject {
  if (plan.googleState?.removedAsAbsent && !data.results?.length) return {status: 'REMOVED'};
  let observed = googleConfigurationObserved(plan, Object.values(data.results?.[0] ?? {})[0] as JsonObject);
  const query = (plan.body as JsonObject)?.query ?? '';
  if (
    obj(observed) &&
    observed.biddingStrategyType === 'MAXIMIZE_CONVERSIONS' &&
    /\bcampaign\.maximize_conversions\.target_cpa_micros\b/.test(query) &&
    / FROM campaign(?: |$)/.test(query) &&
    (observed.maximizeConversions === undefined || obj(observed.maximizeConversions)) &&
    !Object.hasOwn(observed.maximizeConversions ?? {}, 'targetCpaMicros')
  )
    observed = {...observed, maximizeConversions: {...observed.maximizeConversions, targetCpaMicros: '0'}};
  if (
    obj(observed) &&
    observed.biddingStrategyType === 'MAXIMIZE_CONVERSION_VALUE' &&
    /\bcampaign\.maximize_conversion_value\.target_roas\b/.test(query) &&
    / FROM campaign(?: |$)/.test(query)
  ) {
    const value = observed.maximizeConversionValue,
      shape = value === undefined || obj(value),
      absent = shape && !Object.hasOwn(value ?? {}, 'targetRoas');
    if (absent) observed = {...observed, maximizeConversionValue: {...value, targetRoas: 0}};
    observed = {
      ...observed,
      amcpConversionValueTargetShapeValid:
        shape && (absent || (typeof value.targetRoas === 'number' && Number.isFinite(value.targetRoas))),
    };
  }
  // R2.5 field3 fix round, the lead's review S2-1: a campaign read that selects its asset automation settings also gives them by type, which is
  // how a build compares the entries it sent (src/google-atomic-builds.ts), whatever else Google lists beside them.
  if (obj(observed) && / FROM campaign(?: |$)/.test(query) && /\bcampaign\.asset_automation_settings\b/.test(query))
    observed = {
      ...observed,
      amcpAssetAutomation: automationByType(observed.assetAutomationSettings ?? observed.asset_automation_settings),
    };
  return observed;
}
/**
 * The asset automation settings of a campaign read, by type: the status of a type listed once, and every status of a type listed more than
 * once, so that a type compares equal to the status a build sent only when Google lists it exactly once with that status. An entry without a
 * type or a status is no entry; a read that gives no list gives no types.
 */
function automationByType(list: unknown): JsonObject {
  const byType = new Map<string, string[]>();
  for (const entry of Array.isArray(list) ? list : []) {
    const type = obj(entry) ? (entry.assetAutomationType ?? entry.asset_automation_type) : undefined,
      status = obj(entry) ? (entry.assetAutomationStatus ?? entry.asset_automation_status) : undefined;
    if (typeof type === 'string' && typeof status === 'string') byType.set(type, [...(byType.get(type) ?? []), status]);
  }
  return Object.fromEntries(
    [...byType].map(([type, statuses]) => [type, statuses.length === 1 ? statuses[0] : statuses.sort()]),
  );
}
/** Retire older value-bidding cache proofs: a campaign mutation that sets Maximize Conversion Value. */
function googleVerificationVersion(plan: CompiledRequest): string | undefined {
  const body = plan.body as JsonObject | undefined;
  return plan.method === 'POST' &&
    /\/campaigns:mutate$/.test(plan.path) &&
    Array.isArray(body?.operations) &&
    body.operations.some((op: JsonObject) =>
      Object.keys(op.create ?? op.update ?? {}).some(key => snake(key) === 'maximize_conversion_value'),
    )
    ? 'google-campaign-value-roas-v1'
    : undefined;
}

// Wave 4c (transport and catalog): Google Ads' part of the catalog compiler (src/compiler.ts).
const plain = (v: unknown): JsonObject => (v && typeof v === 'object' && !Array.isArray(v) ? {...v} : {});
/**
 * Its legacy actions compile as the routed requests they stand for; the account sets customer_id without dashes; its
 * required fields are checked in every mode, under their camelCase names too, except the content the Drive importer
 * supplies after review, and a missing one names its action's version change; a request's body is the field its RPC
 * maps; its requests carry their Discovery route evidence and the generation drafts' checks.
 */
/**
 * `result_fields` of a GAQL search (R2.5 M5, owner friction F7a, 2026-11-30: the first read of a Performance Max asset group was 82 KB): the paths are GAQL field
 * paths as the query writes them (`asset_group_asset.field_type`), projected per row in the camelCase Google answers with. A path the query does not select
 * (nor a part or a child of one that it does) is refused by name with what the query selects, instead of projecting every row to nothing. The projection only ever
 * removes fields: the full result is never larger than it was.
 */
function googleResultFields(draft: CompileDraft, input: JsonObject): JsonObject | undefined {
  // `fields` is the alias of result_fields where the action has no native fields parameter, and a search has none (src/projection.ts).
  const requested = input.result_fields ?? input.fields,
    query = obj(draft.body) ? draft.body.query : undefined;
  // In every profile (owner friction F7a, 2026-11-30: the connector's profile is the legacy one): the rows of a Google search are found by shape, so that a path under
  // campaign or metrics keeps those fields (the name-based containers read campaign as a wrapper and dropped them).
  if (!Array.isArray(requested) || !/googleAds:search(?:Stream)?$/.test(draft.route) || typeof query !== 'string')
    return undefined;
  const select = /^\s*SELECT\s+(.+?)\s+FROM\s/is.exec(query)?.[1],
    selected = select ? select.split(',').map(f => f.trim()) : [];
  if (!selected.length || requested.some(f => typeof f !== 'string' || !f)) return undefined;
  const camel = (path: string) =>
    path
      .split('.')
      .map(p => p.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase()))
      .join('.');
  const fields = (requested as string[]).map(f => {
    const path = f.split('.').map(snake).join('.');
    if (!selected.some(s => s === path || s.startsWith(path + '.') || path.startsWith(s + '.')))
      throw new MirrorError(
        'INVALID_PARAMETER',
        'result_fields names ' +
          f +
          ', which the query does not select. The query selects: ' +
          selected.join(', ') +
          '.',
        {field: 'result_fields', path: f, selected},
      );
    return camel(path);
  });
  // The same controls the compiler made from the paths as sent (it validated max_items and compact), with the paths in Google's spelling.
  return {
    responseControls: {
      fields,
      ...(input.max_items !== undefined ? {maxItems: input.max_items} : {}),
      compact: input.compact === true,
      shape: 'structural' as const,
    },
  };
}
/**
 * A mutate operation that updates a resource without an update mask names the fields of its `update` in the mask, one path per leaf so that a nested
 * object never clears its siblings (r25-update-shapes); the resource name stays out. A mask the caller wrote, in either spelling, is never replaced, and an
 * operation that updates nothing but the resource name is left as sent for Google's own rules.
 */
function googleMaskedUpdates(plan: CompiledRequest): CompiledRequest | undefined {
  if (!/:mutate$/.test(plan.path) || plan.method !== 'POST') return undefined;
  const body = plain(plan.body);
  let changed = false;
  // `snakeMask`: the operation sits under a snake-case key (`campaign_operation`), so its mask is `update_mask`, as the atomic builds read it.
  const fill = (op: unknown, snakeMask = false): unknown => {
    const operation = plain(op),
      update = plain(operation.update);
    if (!Object.keys(update).length || operation.updateMask !== undefined || operation.update_mask !== undefined)
      return op;
    const fields = Object.fromEntries(
      Object.entries(update).filter(([k]) => !['resourceName', 'resource_name'].includes(k)),
    );
    if (!Object.keys(fields).length) return op;
    changed = true;
    return {...operation, [snakeMask ? 'update_mask' : 'updateMask']: maskPaths(fields, true, true).join(',')};
  };
  const next: JsonObject = {...body};
  // The plural `operations` of most services, the singular `operation` of the customer, user access and client link services, and the
  // `mutateOperations` of googleAds:mutate, each of which holds one `<resource>Operation` (or `<resource>_operation`).
  if (Array.isArray(body.operations)) next.operations = body.operations.map(op => fill(op));
  if (body.operation && typeof body.operation === 'object' && !Array.isArray(body.operation))
    next.operation = fill(body.operation);
  if (Array.isArray(body.mutateOperations))
    next.mutateOperations = body.mutateOperations.map(mutation =>
      Object.fromEntries(
        Object.entries(plain(mutation)).map(([key, op]) => [
          key,
          /operation$/i.test(key) ? fill(op, key.includes('_')) : op,
        ]),
      ),
    );
  return changed
    ? {
        ...plan,
        body: next,
        warnings: [
          ...plan.warnings,
          'Plain fields sent with an update mask of leaf paths: only the named leaves change, never their siblings.',
        ],
      }
    : undefined;
}
const googleAdsCompile: CompileHooks = Object.freeze({
  plainUpdate: googleMaskedUpdates,
  legacy: adaptGoogleLegacy,
  accountValues(values: JsonObject, accountId: string) {
    values.customer_id = accountId.replaceAll('-', '');
  },
  required: Object.freeze({
    always: true as const,
    alias: (values: JsonObject, key: string) => values[key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())],
    // The AMCP Drive importer supplies the binary payload after review. Only its
    // exact upload routes may omit their ordinary native content container.
    supplied: (key: string, route: string, values: JsonObject) =>
      ['operations', 'you_tube_video_upload'].includes(key) &&
      /\/(?:assets:mutate|youTubeVideoUploads:create)$/.test(route) &&
      ['drive_url', 'url', 'image_url', 'video_url', 'file_url', 'source'].some(k => typeof values[k] === 'string'),
    missing(action: Action, key: string) {
      const change = googleAdsRequestChange(action.name);
      return new MirrorError(
        'MISSING_PARAMETER',
        action.name +
          " requires request field '" +
          key +
          "'. Pass path values in path_params and all other native request fields in params or payload.",
        {parameter: key, ...(change ? {version_change: change} : {})},
      );
    },
  }),
  request(draft: CompileDraft, input: JsonObject, registry: Registry) {
    const desc = registry.data.descriptions[draft.gateway + '/' + draft.action.name];
    if (desc?.body_mapping && desc.body_mapping !== '*')
      draft.body = plain(draft.body)[desc.body_mapping] ?? draft.body;
    // R2.5 M3, G4a: a tree create that omits its listing source is a retail one; the default is in the compiled body.
    draft.body = withDefaultListingSource(draft.route, draft.body);
    return googleResultFields(draft, input);
  },
  beforeJob: (plan: CompiledRequest) => googleGenerationPlan(googleContractEvidence(plan)),
});

/**
 * Wave 4c (transport and catalog): Google Ads' part of the action contract ledger (src/action-contracts.ts). A draft
 * generation RPC's row names its contract; a legacy action the catalog lists without a route is the GAQL search or
 * the RPC its mapping names (an explicit adapter's own row when its route depends on the request).
 */
const generationNote: ContractNote = Object.freeze({
  implementation: 'src/google-generation.ts',
  test: 'tests/google-generation.test.ts',
  reason:
    'Fixed draft-generation RPC: native required inputs and oneofs, selected Ads scope, one attempt and explicit no-output semantics. It does not save assets or apply recommendations. Text/image generation requires provider closed-beta access.',
});
const legacyAdapterRow: ContractRow = Object.freeze({
  status: 'adapter_requires_input' as const,
  implementation: 'src/google-legacy.ts',
  reason:
    'An explicit legacy adapter exists, but its route depends on the requested scope/type. Inspect the exact payload; each selected destination retains its own reviewed contract.',
  tests: Object.freeze(['tests/google-legacy.test.ts']),
});
const googleAdsContracts: ContractHooks = Object.freeze({
  readNotes: (plan: CompiledRequest) => (googleGenerationKind(plan) ? [generationNote] : []),
  legacy(registry: Registry): ContractLegacy {
    const coverage = googleLegacyCoverage(),
      search = (a: Action): Action => ({
        ...a,
        method: 'POST',
        path: googleAdsCustomers + '{customer_id}/googleAds:search',
        read_only: true,
      });
    return {
      route(a: Action, route: Action, source: string) {
        const entry = legacyMapping.entries.find(e => e.name === a.name) as JsonObject | undefined;
        if (entry?.kind === 'GAQL') route = search(a);
        else {
          const hint = coverage.entries.find(e => e.action === a.name)?.destination;
          const mapped = hint
            ? registry.catalogs
                .get('google_ads_native_action')
                ?.actions.find(x => x.path && (x.name === hint || x.raw.service + '.' + x.raw.rpc === hint))
            : undefined;
          if (mapped) route = mapped;
          else if (hint && /^[a-z_]+$/.test(hint)) route = search(a);
        }
        return {route, source: entry ? 'src/google-legacy-mapping.json' : source};
      },
      adapted: (a: Action) => coverage.entries.some(e => e.action === a.name),
      row: legacyAdapterRow,
    };
  },
});

/**
 * The `customers/{id}/<Service>:mutate` services whose request has no `validateOnly` field (R2.5 M3 round 2, S1-1, the lead's review
 * of 2026-11-18). In the pinned Discovery document (.mirror/VENDOR/google-ads-v25.json, revision 20260923, captured 2026-09-28) they
 * are the four whose request carries one singular `operation` and nothing else; every other `:mutate` request has it. The check that
 * asks Google to validate a mutate without applying it (`validation.request` below) is not sent to them: the field is one they do not
 * know, so the local wire contract refuses it (`INVALID_VENDOR_BODY`) and Google's REST front end would too. tests/google-validation-routes.test.mjs
 * walks every `:mutate` method of the pinned document, so a pin that changes this set fails there.
 */
const mutateServicesWithoutValidateOnly: readonly string[] = Object.freeze([
  'batchJobs',
  'billingSetups',
  'customerUserAccessInvitations',
  'customerUserAccesses',
]);

/**
 * Google Ads' provider hooks (ARC-01 phase B; registered in src/provider-hooks.ts). Read classification: the
 * documented read RPCs a POST may carry (src/execution-risk.ts keeps the generic rules). The account read is a GAQL
 * customer query. On the wire, bodies are ProtoJSON, the login customer header names the manager route, and quota
 * errors are documented throttles. A review keeps a state query's rows, each resource in its canonical configuration,
 * and verifies each operation by its resource's state query.
 */
export const googleAdsHooks: ProviderHooks = Object.freeze({
  gateway: 'google_ads_native_action',
  // Its shareable previews are a reviewed write: amcp_ad_previews names the call (src/ad-previews.ts).
  previews: googleAdPreviews,
  compile: googleAdsCompile,
  // Wave 4c (transport and catalog): Customer Match and offline conversions through the Data Manager API, documented
  // beyond the captured catalog; its captured catalog is read at the API version AMCP sends (src/catalog-versions.ts).
  catalog: Object.freeze({
    // And the two actions that build a product tree request from a source (r25-fr-listings): hidden like the Data Manager's, described by DESCRIBE_ACTION.
    supplemental: Object.freeze({
      actions: [...dataManagerActions, ...listingGroupBuildCatalog],
      requires: 'catalog' as const,
    }),
    version: Object.freeze({
      version: googleAdsVersion,
      action: googleAdsActionVersion,
      capture: currentGoogleAdsCapture,
      tool: extendGoogleAdsTool,
    }),
    // T7 (Round 2.5 M0): the version-neutral and current-version spellings of the recorded v23 names.
    aliases: googleAdsActionAliases,
  }),
  // Its requests are compiled by its own compiler with ProtoJSON validation (src/compiler.ts): a vendor snapshot's
  // Google Ads routes are never delegated.
  delegated: Object.freeze({direct: true as const}),
  contracts: googleAdsContracts,
  // The Merchant Center ID a feed asset set leaves out, from the customer's accepted Merchant Center links (src/google-ads-attached.ts; r25-auto-xrg,
  // owner 2026-12-01), proved by a read of Google's own list just now.
  // And the membershipStatus a user list create leaves out, filled OPEN (src/google-configuration-writes.ts; r25-gate50-findings).
  automatic: Object.freeze({
    resolve: async (plan: CompiledRequest, stage: ResolveStage) =>
      fillGoogleCreateDefaults(plan) ?? resolveGoogleAttached(plan, stage),
  }),
  checks: Object.freeze({
    // Every reviewed write is checked against its pinned Discovery schema first.
    request: validateGoogleRequest,
    shape: Object.freeze({after: googleWriteShape}),
    state: Object.freeze({
      envelope: (read: CompiledRequest, result: TransportResult, data: JsonObject) =>
        emptyOptionalState(read, result, data) ? {...result, data: {...data, results: []}} : result,
      target: googleStateTarget,
    }),
  }),
  review: Object.freeze({
    snapshot: googleSnapshot,
    verification: googleVerification,
    observed: googleObserved,
    verificationVersion: googleVerificationVersion,
    volatile: googleAdsReviewVolatile,
  }),
  scope: Object.freeze({
    // Generation drafts need the Ads scope on the selected connection.
    assert: assertGoogleGenerationScope,
    authorizers: Object.freeze([
      Object.freeze({
        name: 'google_ads_global_planning_read',
        stage: 'after_families' as const,
        claims: googleGlobalPlanningRead,
        authorize: () => true,
      }),
    ]),
  }),
  reads: Object.freeze({
    // Generation drafts (reviewed as reads), the customer read RPCs and the global planning reads.
    postRead: (plan: CompiledRequest, pathname: string) =>
      !!googleGenerationKind(plan) ||
      (/^\/v\d+\//.test(pathname) && googleReadMethods.has(pathname.split(':').at(-1)!)) ||
      googleGlobalRead(pathname),
  }),
  // The account read is one GAQL row of the customer: its ID, currency and time zone.
  accountRead: Object.freeze({
    plan(read: CompiledRequest, id: string) {
      read.method = 'POST';
      read.path = googleAdsCustomers + id + '/googleAds:search';
      read.body = {query: 'SELECT customer.id, customer.currency_code, customer.time_zone FROM customer LIMIT 1'};
      return read;
    },
    account: (data: JsonObject) => data.results?.[0]?.customer,
  }),
  wire: Object.freeze({
    // Its APIs send no usage header: the rate governor’s view says "not exposed" (R2.5 M2, MT3; src/provider-usage.ts).
    usage: usageNotExposed,
    // Every request is checked against its pinned Discovery schema, and the generation RPCs against their contract.
    validate: validateGoogleRequest,
    validateRoute: validateGoogleGeneration,
    json(plan: CompiledRequest, url: URL, connection: Connection, credentials: Credentials) {
      let json = googleJson(plan.body);
      // The Data Manager API names the manager login in each destination, where the Google Ads API takes the
      // login-customer-id header; it is the same login, from the same connection settings.
      if (url.origin === 'https://datamanager.googleapis.com') {
        const login = (
          (plan.accountId ? connection.accountLoginCustomers?.[plan.accountId] : undefined) ??
          credentials.loginCustomerId
        )?.replaceAll('-', '');
        if (login && json && Array.isArray((json as JsonObject).destinations))
          json = {
            ...(json as JsonObject),
            destinations: (json as JsonObject).destinations.map((d: JsonObject) =>
              d?.operatingAccount?.accountId && d.operatingAccount.accountId !== login
                ? {...d, loginAccount: {accountType: 'GOOGLE_ADS', accountId: login}}
                : d,
            ),
          };
      }
      return json;
    },
    // The developer token and login customer are Google Ads API headers; the Data Manager API takes neither.
    headers({plan, url, connection, credentials, headers}: WireHeaders) {
      if (url.origin !== 'https://googleads.googleapis.com') return;
      // Google Cloud projects own API access since developer tokens were sunset on September 9, 2026. Google ignores the
      // header today and will reject it in a future major version, so a configured legacy token is never sent (PRV-04;
      // src/google-version.ts warns while AMCP_GOOGLE_DEVELOPER_TOKEN is set).
      const mapped =
        plan.action !== 'AMCP_GOOGLE_DISCOVERY' && plan.accountId
          ? connection.accountLoginCustomers?.[plan.accountId.replaceAll('-', '')]
          : undefined;
      // A website login records the manager route of every selected account when it is synced. An account without one
      // is refused with re-sync guidance: no login header, and never a deployment-wide manager guessed for it (CON-05).
      // Operator-provisioned logins, which have no recorded routes, keep their own provisioned login customer.
      if (
        mapped === undefined &&
        plan.action !== 'AMCP_GOOGLE_DISCOVERY' &&
        plan.accountId &&
        connection.accountLoginCustomers !== undefined
      )
        throw new MirrorError(
          'GOOGLE_LOGIN_CUSTOMER_UNMAPPED',
          'This Google Ads account has no recorded manager route on this login. Sync the Google Ads login in Connections, then try again.',
          {account_id: plan.accountId, connection_id: connection.id, website: '/connections'},
          409,
        );
      const loginCustomerId = mapped ?? credentials.loginCustomerId;
      if (loginCustomerId) headers['login-customer-id'] = loginCustomerId.replaceAll('-', '');
    },
    // Generated drafts may differ on retry and consume provider generation quota: they are sent once.
    singleAttempt: (plan: CompiledRequest) => !!googleGenerationKind(plan),
    // A resumable video upload session answers without a body, with its upload URL in a header.
    emptyWrite: (plan: CompiledRequest, response: Response) =>
      response.status === 200 &&
      plan.method === 'POST' &&
      /^\/resumable\/upload\/v\d+\/customers\/\d+\/youTubeVideoUploads:create$/.test(plan.path) &&
      response.headers.has('x-goog-upload-url'),
    reportData: (plan: CompiledRequest) => /\/googleAds:search$/.test(plan.path),
    sentLogin: (headers: Record<string, string>) => ({login_customer_id: headers['login-customer-id'] ?? null}),
    checkResult: (plan: CompiledRequest, data: unknown) => {
      googleGenerationResult(plan, data);
    },
    sessionHeaders: (plan: CompiledRequest) =>
      plan.path.startsWith('/resumable/upload/') ? ['x-goog-upload-url', 'x-goog-upload-chunk-granularity'] : [],
    errors: Object.freeze({
      code: googleErrorCode,
      classify: classifyGoogleError,
      request: googleAdsInvalidArgument,
      billing: googleBilling,
      tokens: googleProviderErrors,
      quotable: googleErrorQuotable,
      text: googleProviderText,
    }),
  }),
  // Writes and campaigns (wave 4c): the guided Search recipes, then Performance Max (CMP-07).
  campaign: Object.freeze({
    recipes: Object.freeze([
      ...googleSearchRecipes.map(definition =>
        Object.freeze({
          definition,
          build: (b: JsonObject) => buildGoogleSearchRecipe(definition.id, b),
          context: googleSearchRecipeContext(definition.id),
        }),
      ),
      Object.freeze({definition: googlePmaxRecipe, build: buildGooglePmaxRecipe, context: googlePmaxContext}),
    ]),
    // A Search campaign, read and recreated paused; one all-or-nothing build by default (src/campaign-clone.ts,
    // src/campaign-runner.ts), whose customer is compared without the dashes of its display form. It copies the ad groups
    // and languages its source names, when it names any (field fix r25-field-gclone): the only clone that does.
    clone: Object.freeze({
      build: googleClone,
      allOrNothing: (steps: JsonObject[], accountId: unknown) =>
        composeGoogleBuild(steps, String(accountId).replace(/-/g, ''), googleCloneShrinkAdvice),
      selection: googleCloneSelection,
      shrinkAdvice: googleCloneShrinkAdvice,
    }),
    // A launch's campaign enabled, a conversion launch gated on its account-default goals.
    activation: Object.freeze({
      steps: googleActivationSteps,
      record: googleActivationRecord,
      gates: googleActivationGates,
    }),
    // A plan step's predecessor resource names (src/campaign-preflight.ts).
    preflight: googlePreflight,
    // A build Google refused outright created nothing, and recipe_lookup's country and language constants
    // (src/campaign-runner.ts).
    refusedBuild: googleRefusedBuild,
    lookups: Object.freeze({
      country: Object.freeze({search: googleRecipeLookup}),
      language: Object.freeze({search: googleRecipeLookup}),
    }),
    // Its recipes' explicit bidding settings and Performance Max asset counts, as their eligibility shows them
    // (src/recipe-eligibility.ts).
    dependencyEvidence: (id: string, context: DependencyEvidenceContext) =>
      googleSearchDependencyEvidence(id, context) ?? googlePmaxDependencyEvidence(id, context),
  }),
  // Its parts of the reviewed write lifecycle (src/write-review.ts): targeting and the paused parents of new entities are
  // checked against the state, in that order, before the review's paused-parent check.
  writes: Object.freeze({
    // "Set field F to V on these entities" (src/bulk-edits.ts, r25-bulk-edits).
    bulk: googleBulk,
    // Its response contract for the one mutation (src/write-outcome.ts).
    confirms: googleConfirms,
    // A long mutation's parts of 25 under one approval (src/write-groups.ts).
    batch: googleBatch,
    // A mutation's state reads: its targets, the customer of a create, and each existing parent.
    snapshots: googleStateReads,
    // What those reads leave out of a mask that names a message, said in the review (r25-google-rmf-fixes-3, RMF M.98 again).
    snapshotNotices: googleStateReadNotices,
    prerequisites(plan: CompiledRequest, values: unknown[]) {
      // A Standard Shopping tree edit has its own state check (its ad group and campaign, the whole tree); a unit it creates
      // under a serving ad group is that review's activation, which the owner's switch decides, not a targeting write that
      // must start PAUSED (R2.5 M3, G5 route B).
      if (!googleShoppingTreeKind(plan)) validateGoogleTargetingState(plan, values);
      validateGooglePausedParents(plan, values);
    },
    // The owner's decision of 2026-11-19 (R2.5 field fix r25-field-pausedspend): a child created under a parent the review reads PAUSED
    // can start no spend, so it asks for no spend_change_confirmed (src/preflight.ts, given the review's state).
    pausedChildCreation: googleCreatesUnderPausedParents,
    // A budget removal that no campaign uses is no spend change (r25-fr-live-gaps g2).
    inertRemoval: googleRemovesUnusedBudgets,
    // A removal of what Google already removed is no change at prepare (r25-fr-gleft L2).
    alreadyRemoved: googleRemovalsAlreadyDone,
    // A per-service mutate refused outright applied nothing (src/write-rejection.ts, the rejected outcome).
    rejectionIsNonApplied: googleRejectionIsNonApplied,
    // An uncertain write's reconciliation (src/write-reconciliation.ts): its named creates found by name, the
    // operations' resources as the receipt of an update or removal.
    createdLookup: googleCreated,
    // A campaign, ad group, asset group or named budget whose name another holds is refused before it is sent (r25-name-uniqueness, 2026-12-04;
    // src/google-name-lookup.ts cites the error enums).
    nameLookup: googleNameLookup,
    namedTargets: googleNamedTargets,
    // The owner's spending policy (src/spend-policy.ts): its switches over the user access a write grants, and the
    // money fields of the pinned Discovery document.
    accessPolicy: assertGoogleAccessPolicy,
    moneyFields: googleMoneyFields,
    // A campaign moved to another shared budget: the amount of each (review F4 of r25-mf-caps).
    referencedMoney: googleReferencedBudget,
    // The copy of product trees and the match of a list of item ids (r25-fr-listings): built from the trees it reads, prepared as one write group.
    build: listingGroupBuildHooks,
  }),
  // Wave 4c round 6 (w4c-arc6-versions): the API version it sends (src/google-version.ts), which its tool note states;
  // its listing counts its catalog's RPC and legacy actions; the owner's alias baseline counts its legacy names.
  versions: Object.freeze({current: () => googleAdsVersion, path: googleAdsPath, warning: googleDeveloperTokenWarning}),
  notes: Object.freeze({
    version:
      'Requests go to Google Ads API ' +
      googleAdsVersion +
      '; action names keep their recorded google_ads_v23_ spelling.',
  }),
  listing: Object.freeze({
    totals: (actions: readonly Action[]) => ({
      rpc_action_count: actions.filter(a => a.raw.surface === 'rpc').length,
      legacy_action_count: actions.filter(a => a.raw.surface === 'legacy').length,
    }),
  }),
  legacyAliases: () => googleLegacyCoverage().entries.map(e => e.action),
  // Wave 4c round 6 (w4c-arc6-tables): its rows of the shared tables (src/provider-hooks.ts orders them). Its account
  // aliases (src/parameters.ts).
  parameters: Object.freeze({accountAliases: Object.freeze(['account_id', 'customer_id'])}),
  // Its provider validation (src/provider-validation.ts): a mutate request with validate_only, and the field path of
  // each error its refusal lists.
  validation: Object.freeze({
    // R2.5 M3, L2-12: a Google prepare validates by default where the deployment's policy says so; it would have caught the Demand
    // Gen, Shopping and Performance Max refusals of the White Friday launch before a review was spent.
    byDefault: true as const,
    request(plan: CompiledRequest): CompiledRequest | undefined {
      const service = /^\/v\d+\/customers\/\d+\/([A-Za-z]+):mutate$/.exec(plan.path)?.[1];
      // R2.5 M3 round 2, S1-1: a service whose request has no `validateOnly` has no validation route: the field is not one it knows.
      if (plan.method !== 'POST' || !service || mutateServicesWithoutValidateOnly.includes(service)) return undefined;
      const body: JsonObject = {...(plan.body as JsonObject), validate_only: true};
      delete body.validateOnly;
      return {...plan, body};
    },
    fieldPaths(error: JsonObject): string[] {
      const paths: string[] = [];
      for (const detail of Array.isArray(error?.details) ? error.details : [])
        for (const e of Array.isArray(detail?.errors) ? detail.errors : []) {
          const path = (Array.isArray(e?.location?.fieldPathElements) ? e.location.fieldPathElements : [])
            .map((p: JsonObject) => String(p.fieldName) + (Number.isInteger(p.index) ? '[' + p.index + ']' : ''))
            .join('.');
          if (path) paths.push(path);
        }
      return paths;
    },
  }),
  // Its wire contract (src/wire-contracts.ts): the Data Manager v1 routes' methods in the pinned Discovery document,
  // checked on top of AMCP's own exact-body check (src/google-data-manager.ts). Its other requests are checked by
  // validateGoogleRequest (src/google-contracts.ts).
  wireContract: Object.freeze({
    dataManager: Object.freeze({
      origin: dataManagerOrigin,
      document: 'datamanager-v1',
      label: 'Data Manager',
      methods: Object.freeze({
        DATA_MANAGER_INGEST_AUDIENCE_MEMBERS: 'datamanager.audienceMembers.ingest',
        DATA_MANAGER_REMOVE_AUDIENCE_MEMBERS: 'datamanager.audienceMembers.remove',
        DATA_MANAGER_INGEST_EVENTS: 'datamanager.events.ingest',
        DATA_MANAGER_RETRIEVE_REQUEST_STATUS: 'datamanager.requestStatus.retrieve',
      }),
    }),
  }),
  // Wave 4c round 6 (w4c-arc6-catalog): moved verbatim from the creative library's asset view
  // (src/creative-library.ts), which asks the asset's platform: an uploaded image asset of the account's own customer
  // has its image links read.
  mediaUsage: (p: JsonObject) =>
    p.media_type === 'image' &&
    typeof p.account_id === 'string' &&
    /^\d{1,20}$/.test(normalizeAccount('google_ads_native_action', p.account_id)) &&
    typeof p.media_id === 'string' &&
    new RegExp(
      '^customers/' + normalizeAccount('google_ads_native_action', p.account_id) + '/assets/[1-9][0-9]{0,19}$',
    ).test(p.media_id) &&
    typeof p.uploaded_sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(p.uploaded_sha256)
      ? {supported: true, kind: 'google_image_links', views: ['ad_images', 'performance_max', 'performance_max_brand']}
      : undefined,
});

// Writes and campaigns (wave 4c): moved verbatim from rejectedBuild (src/campaign-runner.ts), after the runner's own
// failed-write checks.
/**
 * A build Google refused outright (HTTP 4xx other than a timeout or rate limit). The pinned v25 contract applies a
 * partialFailure-false googleAds:mutate "if and only if" every operation is valid, so a refused build created nothing
 * (the owner's decision 5, 2026-09-29).
 */
function googleRefusedBuild(step: JsonObject): boolean {
  return (
    /_google_ads_mutate$/.test(String(step.arguments?.action ?? '')) &&
    step.arguments?.payload?.partial_failure !== true &&
    step.arguments?.payload?.partialFailure !== true &&
    [400, 401, 403, 404, 409, 412, 422].includes(Number(step.error?.details?.http_status))
  );
}

// Writes and campaigns (wave 4c): moved verbatim from src/spend-policy.ts.
/**
 * Google Ads money fields classified from the pinned Discovery document (tools/google-bid-fields.mjs, WRT-01 stage B):
 * bid ceilings, floors and targets join the bid cap, and money that is neither a bid nor a measured budget is refused
 * as unsupported under a numeric policy. Ratios such as location_fraction_micros stay out.
 */
type GoogleMoneyFields = {bid: string[]; unsupported: string[]};
let googleMoney: GoogleMoneyFields | undefined;
export function googleMoneyFields(): GoogleMoneyFields {
  return (googleMoney ??= (() => {
    const fields = pinnedJson<{fields: GoogleMoneyFields}>('generated/google-bid-fields.json').fields;
    return {bid: [...fields.bid], unsupported: [...fields.unsupported]};
  })());
}

// Writes and campaigns (wave 4c): moved verbatim from confirmedMutationResult (src/write-outcome.ts).
/** One result per operation, each naming its target or a new resource of the mutated collection in the account. */
function googleConfirms(
  plan: CompiledRequest,
  _result: TransportResult,
  {data: d, body: b, last}: MutationResponse,
): boolean {
  return (
    Array.isArray(d.results) &&
    d.results.length === b.operations.length &&
    d.results.every((r: JsonObject, i: number) => {
      const op = b.operations[i],
        expected = op.remove ?? op.update?.resource_name ?? op.update?.resourceName;
      return (
        typeof r.resourceName === 'string' &&
        (expected
          ? r.resourceName === expected
          : r.resourceName.startsWith('customers/' + plan.accountId + '/' + last.replace(':mutate', '') + '/'))
      );
    })
  );
}

// Writes and campaigns (wave 4c): moved verbatim from splittableBatch (src/write-groups.ts).
/** A mutation's operations, unless temporary resource names link them. */
function googleBatch(payload: JsonObject): {key: string; items: unknown[]} | undefined {
  if (Array.isArray(payload.operations)) {
    // Temporary resource names, in either grammar (customers/1/campaigns/-1, customers/1/adGroupCriteria/5~-1), link
    // operations inside one request; they cannot be split (R2.5 M3, L2-06: the composite form was missed before).
    if (containsTempName(payload.operations)) return undefined;
    return {key: 'operations', items: payload.operations};
  }
  return undefined;
}
