import {reportJob} from './report-jobs.js';
import type {ReportJobPage} from './report-job.js';
import {connectionDiagnosticKind, connectionDiagnostics, redactConnectionInput} from './connection-diagnostics.js';
import {connectionDisconnectKind, connectionDisconnect} from './connection-disconnect.js';
import {nativeAuthority} from './native-authority.js';
import {campaignPreflight} from './campaign-preflight.js';
import {stepEffects, stepsWithSecretFields} from './campaign-spend-effects.js';
import {approvalSummary} from './plan-approval.js';
import {registerPlanSummaryHash} from './write-approval.js';
import {
  assetUsageReader,
  campaignProviderSteps,
  connectStore,
  nativeReadSteps,
  providerInputRedactors,
  providerWorkflow,
  type DispatchStage,
  type WooCommerceRequest,
  type WorkflowContext,
} from './provider-workflows.js';
import {providerHooks} from './provider-hooks.js';
import {accountListCall} from './account-id.js';
import {assertNotPersonalDataRead, withoutPeople} from './personal-data.js';
import {reviewedFamilies} from './reviewed-families.js';
/** Requests that carry people: their arguments are scrubbed from the error audit (src/personal-data.ts). */
let personalActions: ReadonlySet<string> | undefined;
const personalDataActions = () =>
  (personalActions ??= new Set(reviewedFamilies().flatMap(f => f.personalData?.actions ?? [])));
import {assertProviderActionAvailable} from './retired-provider-actions.js';
import {WriteGroups, groupLimitRefusal, needsGroup} from './write-groups.js';
import type {BuildHooks} from './provider-adapter.js';
import {withEffects, workflowOutcome, writeErrorOutcome} from './workflow-outcomes.js';
import {actionArgumentCheck} from './first-party-contracts.js';
import {conditionalProgramDescription} from './conditional-programs.js';
import {amcpNote, listedDescription, mediaListing, readOnlyTail} from './tool-notes.js';
import {unavailableRefusal} from './unavailable-operations.js';
import {amcpDescribed} from './execution-status.js';
import {accountPlatformGateways, checkContextOptions, contextOperation} from './context-operations.js';
import {unqualifiedUsage, usageKind} from './native-usage.js';
import {fitCapturedDescription, routingSummary} from './tool-summaries.js';
import {ownToolHelp, surfaceRevision, toolHelp} from './tool-help.js';
import {serverIdentity} from './server-identity.js';
import {toolPresentation} from './tool-annotations.js';
import {currentContractProfile, isClientCall, withContractProfile} from './contract-profile.js';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {AsyncLocalStorage} from 'node:async_hooks';
import type {ServiceTimingCategory} from './service-timings.js';
import type {ToolContext} from './tool-actions.js';
import type {Actor, CallOptions, CompiledRequest, Connection, Credentials, JsonObject} from './types.js';
import {Registry, listsActions} from './catalog.js';
import {actionAliasWarning} from './action-aliases.js';
import {gatewayMovedWarning, liftedGateway, misplacedStepKeys, writeGatewaySite} from './campaign-step-help.js';
import {Compiler} from './compiler.js';
import {Introspection} from './introspection.js';
import {Store} from './store.js';
import {CredentialProvider} from './auth.js';
import {NativeTransport} from './transport.js';
import {authorizeExecution, readOnlyPolicy, type ExecutionPolicy} from './preflight.js';
import {
  connectorReadOnly,
  errorResult,
  MirrorError,
  mismatchedAnswerDetails,
  readOnlyDeployment,
  untrustedProviderContent,
} from './errors.js';
import {recordSqliteFailure, sqliteRefusal} from './sqlite-diagnostics.js';
import {currentRequestId} from './request-context.js';
import {runWithQuotaPurpose} from './provider-quota.js';
import {collectUsageTouches, rateLimitSummary, type RateLimitView, type UsageTouch} from './provider-usage.js';
import {guardInput, redactUrlSecrets, sha256, stable} from './security.js';
import {secretReplacement} from './secret-fields.js';
import {nextPageCall, paginate} from './pagination.js';
import {ScopeGuard, ownershipReads} from './scope.js';
import {
  DelegatedNativeCompiler,
  delegatedParameterMatches,
  mergeVendorDrift,
  type VendorSchemaDrift,
} from './delegated-native.js';
import {WorkflowEngine} from './workflows.js';
import {ReportingService, reportingOperations} from './reporting.js';
import {redactReportingRecord} from './report-query-access.js';
import {applyExecutionRisk} from './execution-risk.js';
import {projectResponse, type ResponseControls} from './projection.js';
import {staleClientArguments} from './stale-client-arguments.js';
import {nativeFields} from './parameters.js';
import {
  WriteReviewService,
  argumentsWith,
  assertExecutesThroughItsPlan,
  providerJobWriteTool,
  readOnlyWriteTool,
  writeTool,
} from './write-review.js';
import {attachedCandidates} from './attached-candidates.js';
import {reviewedProviderJob} from './effect-class.js';
import type {WriteOrigin} from './write-records.js';
import {bulkShellArguments, expandBulkSet, inspectBulkSet, isBulkSet, parseBulkSet} from './bulk-edits.js';
import {duringGroupPart} from './review-window.js';
import {WorkspaceService, workspaceTool} from './workspace.js';
import {CampaignRunner, campaignTool, runBudgetMs} from './campaign-runner.js';
import {inlineVerification, type VerificationSink} from './write-inline-check.js';
import {rescheduleQueuedReviewJob} from './job-repository.js';
import {cloneSourceWarnings} from './campaign-clone.js';
import {DecisionReporting, decisionTool} from './decision-reporting.js';
import {ReportingOverview, overviewTool} from './reporting-overview.js';
import {artifactLanguageWarnings} from './report-packs.js';
import {AdPreviews, previewTool} from './ad-previews.js';
import {WriteVerifier, type Inspection} from './write-verification.js';
import {WriteReconciler} from './write-reconciliation.js';
import {reconcileJob} from './write-reconcile-job.js';
import {validateProviderRequest} from './provider-validation.js';
import {MediaUploadService, mediaTool, readOnlyMediaTool} from './media-upload.js';
import type {LinkRequest} from './media-link.js';
import {
  nativeMediaInput,
  workflowMediaInput,
  mediaPreview,
  mediaNext,
  inspectDrive,
  mediaDiscovery,
  mediaInstructions,
} from './media-routing.js';
import {contractAnswer, contractOperation, evidenceForm} from './contract-evidence.js';
import {accountKind, accountMetadataView, resolveAccountMetadata} from './account-metadata.js';
import {readinessContract} from './readiness.js';
import {assertGatewayOffered, gatewayOffered} from './provider-offering.js';
import {creativeAssetView} from './creative-library.js';
import {sameLogin} from './connection-authority.js';
import {accessSetAudit, accessSetView, assetsWithinAccess} from './access-sets.js';
export const strictOptions: CallOptions = {mode: 'strict', flags: {}};
/**
 * What the audit record of a refused tool call keeps of its arguments (ARC-04 stage D): each redactor in turn removes
 * what must not be retained, in this order: the people of a request that carries them (src/personal-data.ts), the
 * providers' own (src/provider-workflows.ts: the links and cursors of a Meta existing-post read, private links of a
 * Business Profile place action), the OAuth code and state of a connection diagnostic, and reporting credentials. A
 * tool whose arguments hold something else that must not be kept adds its redactor here, or its provider's there.
 */
export const auditInputRedactors: readonly ((tool: string, input: JsonObject) => JsonObject)[] = Object.freeze([
  (tool: string, input: JsonObject) => withoutPeople(tool, input, personalDataActions()),
  ...providerInputRedactors,
  redactConnectionInput,
  (_tool: string, input: JsonObject) => redactReportingRecord(input),
]);
/** A refused call's arguments as its audit record keeps them. */
export const auditedInput = (tool: string, input: JsonObject): JsonObject =>
  auditInputRedactors.reduce((kept, redact) => redact(tool, kept), input);
/**
 * The workspace actions whose `gateway` only filters local metadata (ARC-01 and P9): `history` reads the retained audit
 * metadata and sends no request, so it may name a parked provider's gateway. Every other call that names a parked
 * gateway is refused before its arguments are read.
 */
export const localGatewayFilterActions: ReadonlySet<string> = new Set(['history']);
const localGatewayFilter = (tool: string, input: JsonObject | undefined) =>
  tool === workspaceTool.name && typeof input?.action === 'string' && localGatewayFilterActions.has(input.action);
/**
 * A call, or a compiled request, as a caller is shown it back (r25-m4b-smartpush, the lead's review S3-2): the value of each field that a
 * reviewed family holds by its digest (`secretFields`, src/secret-fields.ts), wherever the caller put it, is `[secret]`, so that no answer
 * repeats a creator's authorization code: a native dry run's `request`, and the `next_call` of WRITE_REVIEW_REQUIRED and of a read-only
 * deployment. The caller puts its own value back where it follows the call. Everything else is returned as it is.
 */
function withoutSecretValues(value: unknown, names?: ReadonlySet<string>): unknown {
  const secret = names ?? new Set(reviewedFamilies().flatMap(family => family.secretFields?.fields ?? []));
  if (Array.isArray(value)) return value.map(v => withoutSecretValues(v, secret));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [
      key,
      secret.has(key) && typeof v === 'string' ? secretReplacement : withoutSecretValues(v, secret),
    ]),
  );
}
/**
 * The amcp_write inspect call for a change a native gateway will not send (MCP-09): the caller's arguments without the
 * execution flags (dry_run, confirmed, idempotency_key), which only a review's execute takes.
 */
function reviewInspection(gateway: string, args: JsonObject): JsonObject {
  const strip = (a: JsonObject) => {
    const {dry_run: _dry, confirmed: _confirmed, idempotency_key: _key, ...rest} = a;
    return rest;
  };
  const outer = strip(args ?? {}),
    nested = outer.arguments;
  return {
    tool: 'amcp_write',
    arguments: {
      action: 'inspect',
      gateway,
      // The call is handed back to the caller that made it: a secret-like value in it is `[secret]` (S3-2).
      arguments: withoutSecretValues(
        nested && typeof nested === 'object' && !Array.isArray(nested) ? {...outer, arguments: strip(nested)} : outer,
      ),
    },
  };
}
/**
 * The refusal a native upload answers under the v2 contract profile (V2-MCP-06, target probe 15), as a native change answers
 * WRITE_REVIEW_REQUIRED: nothing was fetched, saved or sent, and `next_call` is the amcp_media call that prepares the review
 * of this very upload, the call the dry-run preview names too. Under legacy the upload itself prepares that review.
 */
const mediaReviewRequired = (media: JsonObject) =>
  new MirrorError('MEDIA_REVIEW_REQUIRED', 'Use amcp_media prepare and execute for a reviewed upload.', {
    next_call: {tool: 'amcp_media', arguments: media},
  });
/**
 * The refusal of a write whose outcome says it did not succeed. When the outcome is the one a family stores for "the
 * provider's own answer did not match what AMCP reviewed" (`native_response_valid: false`, with nothing else in its data
 * but the answer's hash and the closed-set facts of where it differed: mismatchedAnswerDetails, src/errors.ts), the cause is
 * the answer and no part of the request, so the refusal says that, carries the facts, and its remedy is not to check access,
 * scopes or tier (r12-gpreview, found live 2026-11-16, when Google answered a shareable-preview generation with HTTP 200).
 * A provider's own body that carries the marker and fields of its own switches nothing (lead review S4-1). Any other failed
 * outcome is a provider that reported an incomplete or failed mutation, as before.
 */
const failedWrite = (result: JsonObject): MirrorError => {
  const details = mismatchedAnswerDetails(result.data);
  return details
    ? new MirrorError(
        'WRITE_PARTIAL_OR_FAILED',
        'The provider answered, but its answer does not match what AMCP reviewed for this request, so AMCP did not accept it.',
        details,
      )
    : new MirrorError(
        'WRITE_PARTIAL_OR_FAILED',
        'Provider reported an incomplete or failed mutation; inspect the retained outcome before further action.',
      );
};
/** Content without a captured top-level success flag: the envelope carries success once (MCP-05). */
function withoutSuccess(content: JsonObject): JsonObject {
  if (content?.success !== true) return content;
  const {success: _flag, ...rest} = content;
  return rest;
}
/**
 * A LIST_ACTIONS page with one set of paging fields on every gateway (MCP-05): total, offset, limit, has_more and
 * next_offset. The captured fields stay as they were (total_actions; Snapchat's next_cursor), as aliases.
 */
function actionPage(page: JsonObject, input: JsonObject): JsonObject {
  const rest = withoutSuccess(page),
    total = rest.total ?? rest.total_actions,
    offset = rest.offset ?? Number(input.cursor ?? input.offset ?? 0),
    limit = rest.limit ?? (typeof rest.next_cursor === 'number' ? rest.next_cursor - offset : rest.returned),
    more = rest.has_more ?? rest.next_cursor !== undefined;
  return {
    ...rest,
    total,
    offset,
    limit,
    has_more: more,
    next_offset: more ? offset + (Array.isArray(rest.actions) ? rest.actions.length : limit) : null,
  };
}
/**
 * Tools whose results are composed entirely on this server from the static catalog, and so
 * cannot carry provider-authored text. Everything else is labelled, which means a tool added
 * later is labelled by default rather than silently exempt.
 */
const localOnlyTools = new Set(['amcp_tool_help']);
/**
 * The audit record of a completed read: its status, pages and headers, and the size, hash and row counts of what the
 * provider returned, but not the content. Report rows, lead details and ad copy stay in the response and in the
 * documents that deliberately keep them, not in the permanent audit trail (F-18).
 */
/**
 * Provider links that are unusable without their signature, which a read returns for the caller to use: Google's
 * generated-image download links (AssetGenerationService.GenerateImages, imageTemporaryUrl).
 */
const signedLinkFields = new Set(['imageTemporaryUrl']);
export function auditedRead(outcome: JsonObject): JsonObject {
  const {data, generation, ...rest} = outcome,
    text = stable(data) ?? 'null';
  const arrays =
    data && typeof data === 'object' && !Array.isArray(data)
      ? Object.entries(data)
          .filter(([, v]) => Array.isArray(v))
          .map(([k, v]) => [k, (v as unknown[]).length])
      : [];
  return {
    ...rest,
    data_summary: {
      sha256: sha256(text),
      bytes: Buffer.byteLength(text),
      ...(Array.isArray(data) ? {rows: data.length} : {}),
      ...(arrays.length ? {arrays: Object.fromEntries(arrays)} : {}),
      content_retained: false,
    },
    ...(generation ? {generation_retained: false} : {}),
  };
}
export const carriesProviderContent = (tool: string) => !localOnlyTools.has(tool);
/** An ownership read AMCP may run itself: the same gateway's account list narrowed to one ID. */
function narrowedAccountList(read: JsonObject | undefined, gateway: unknown) {
  const args = read?.arguments as JsonObject | undefined;
  if (!read || !args || read.tool !== gateway || !/_list$/.test(String(args.action))) return undefined;
  if (!Array.isArray(args.result_ids) || args.result_ids.length !== 1) return undefined;
  return {tool: String(read.tool), arguments: args};
}
/** The read that renews a lapsed ownership observation, when AMCP may run it itself: the refused call is a native read
 * or a write's prepare or inspect, and the read is the same gateway's account list narrowed to one ID. */
function narrowedOwnershipRead(tool: string, input: JsonObject, result: JsonObject) {
  const error = result.success === false ? (result.error as JsonObject) : undefined,
    next = error?.code === 'RESOURCE_SCOPE_REQUIRED' ? (error.details?.next_call as JsonObject | undefined) : undefined;
  const native = /^[a-z0-9]+(?:_[a-z0-9]+)*_native_action$/.test(tool) && tool !== 'amcp_native_action',
    write = tool === 'amcp_write' && ['prepare', 'inspect'].includes(input.action);
  if (!next || (!native && !write)) return undefined;
  return narrowedAccountList(next, error!.details.gateway);
}
/**
 * The most account-list reads one call renews in all, the refused resource's and its chain's (r25-field-snap, #8). The chain
 * reads each list once, so four lists (campaigns, ad squads, ads, creatives) are four reads, never more.
 */
const maxOwnershipRenewals = 4;
/** What `meta.ownership_refreshed` and `meta.ownership_refreshed_all` say of one renewing read. */
const renewed = (tool: string, action: unknown, ids: unknown) => ({tool, action, result_ids: ids});
/**
 * PRV-05: a native read returns 64-bit integers exactly (TransportResult.exactData) only to a call made through
 * withExactIntegers, which the MCP server uses for its callers. Tools called from inside that call, and every other
 * caller (workers, composite tools, tests), keep the provider's JSON numbers, which their checks expect.
 */
const exactIntegerScope = new AsyncLocalStorage<{requested: boolean; active: boolean}>();
export const withExactIntegers = <T>(run: () => Promise<T>): Promise<T> =>
  exactIntegerScope.run({requested: true, active: false}, run);
/**
 * One call of an AMCP tool that MirrorService answers itself (ARC-04 stage D): its arguments and caller, the request it
 * is audited and timed under, and `call`, through which the tool reaches other tools on the person's behalf (a nested
 * call, which is never the person's standalone review).
 */
interface CompositeCall extends ToolContext {
  readonly tool: string;
  readonly requestId: string;
  readonly start: number;
  readonly call: (tool: string, input: JsonObject, actor: Actor) => Promise<JsonObject>;
}
/** An AMCP composite tool: the service-timing category of its calls, and how one call runs. */
interface CompositeTool {
  readonly category: ServiceTimingCategory;
  run(call: CompositeCall): Promise<JsonObject>;
}
/** The table's entry for `tool`: an own entry only, so an inherited name (`constructor`, `toString`) is no tool. */
const compositeTool = (table: Readonly<Record<string, CompositeTool>>, tool: unknown) =>
  typeof tool === 'string' && Object.hasOwn(table, tool) ? table[tool] : undefined;
export class MirrorService {
  readonly compiler: Compiler;
  readonly introspection: Introspection;
  readonly credentials: CredentialProvider;
  readonly delegatedCompiler = new DelegatedNativeCompiler();
  /**
   * Receives one metadata-only entry per tool failure that needs an operator (OPS-02): internal and storage failures
   * and failed audit appends. Never messages, SQL, arguments or identities.
   */
  onToolFailure?: (entry: JsonObject) => void;
  /** The AMCP-authored tools, with their full descriptions (amcp_tool_help returns them whole). */
  firstPartyTools() {
    return [
      workspaceTool,
      campaignTool,
      decisionTool,
      overviewTool,
      previewTool,
      // A read-only deployment lists amcp_write with inspect only (owner decision D15, MCP-09), and with the owner's
      // provider-job switch also prepare and execute for report and export jobs (RPT-06).
      ...(this.policy.allowWrites
        ? [writeTool, mediaTool]
        : [this.policy.providerJobs === true ? providerJobWriteTool : readOnlyWriteTool, readOnlyMediaTool]),
    ];
  }
  /** tools/list: each tool with its title and reviewed annotations (MCP-06). */
  listTools() {
    const readOnly = !this.policy.allowWrites;
    // amcp_write creates provider jobs under the owner's switch (RPT-06), so it is not annotated read-only then.
    return this.listedTools().map(t => ({
      ...t,
      // The annotations follow the contract profile of the client asking (V2-MCP-06): legacy outside an MCP request.
      ...toolPresentation(
        t.name,
        readOnly && !(t.name === 'amcp_write' && this.policy.providerJobs === true),
        undefined,
        currentContractProfile(),
      ),
    }));
  }
  private listedTools() {
    const compact = this.options.flags.compactDescriptions !== false,
      readOnly = !this.policy.allowWrites,
      // A provider this deployment does not offer is not listed (CON-06, src/provider-offering.ts).
      offered = this.registry.listTools(this.options).filter(t => gatewayOffered(t.name));
    return [
      ...offered.map(t => {
        const definition = this.registry.tools.get(t.name)!,
          media = mediaDiscovery(t.name) ? mediaInstructions : undefined;
        if (!compact) return {...t, ...(media ? {description: t.description + ' ' + media} : {})};
        const note = amcpNote(definition),
          // A read-only deployment routes to what it lists: amcp_write inspect and amcp_media reads (D15).
          listed = listedDescription(definition, readOnly);
        // AMCP's own description where the captured one is untrue, and a short media sentence (MCP-10).
        return {
          ...t,
          description: fitCapturedDescription(t.name, listed, [
            note ?? '',
            media ? mediaListing(t.name, readOnly) : '',
            readOnly ? readOnlyTail(listed, this.policy.providerJobs === true) : '',
          ]),
        };
      }),
      ...this.firstPartyTools().map(t => {
        const summary = compact ? routingSummary(t.name, !this.policy.allowWrites) : undefined;
        return summary ? {...t, description: summary} : t;
      }),
    ];
  }
  constructor(
    readonly registry: Registry,
    readonly store: Store,
    readonly transport = new NativeTransport(),
    readonly options: CallOptions = strictOptions,
    readonly policy: ExecutionPolicy = readOnlyPolicy,
    private mediaFetcher: typeof fetch = fetch,
    private mediaLinkRequest?: LinkRequest,
    private wooCommerceRequest?: WooCommerceRequest,
  ) {
    this.compiler = new Compiler(registry);
    this.introspection = new Introspection(registry);
    this.credentials = new CredentialProvider(store);
    // The plan approval's summary, as the runner works it out, is known from the start, not from the first amcp_campaign call of the process: a direct
    // execute of a plan step's review reads it (src/write-approval.ts planCoverage; lead review S3-9).
    const hashes = new Map<string, string>();
    registerPlanSummaryHash(store, run => {
      const key = stable([run.id, run.plan_hash, run.preflight?.owner_required_steps ?? null]);
      let hash = hashes.get(key);
      if (hash === undefined) {
        let effects: ReturnType<typeof stepEffects>;
        try {
          const found: unknown = stepEffects(this, run.steps);
          effects = found instanceof Map ? found : new Map();
        } catch {
          effects = new Map();
        }
        hash = String(approvalSummary(run, effects).summary_hash);
        if (hashes.size > 500) hashes.clear();
        hashes.set(key, hash);
      }
      return hash;
    });
  }
  /** Website administrator setup only; provider requests use the same guarded WooCommerce GET transport. */
  connectWooCommerce(actor: Actor, input: unknown, signal?: AbortSignal) {
    return connectStore(this.store, actor, input, {request: this.wooCommerceRequest, signal});
  }
  /** What the providers' steps are given (src/provider-workflows.ts): the service's own parts, read when called. */
  private workflowContext(): WorkflowContext {
    return {
      store: this.store,
      registry: this.registry,
      transport: this.transport,
      credentials: this.credentials,
      fetcher: this.mediaFetcher === fetch ? undefined : this.mediaFetcher,
    };
  }
  /**
   * One tool call. An ownership observation lasts five minutes (F-70), six hours for a Meta campaign, ad set or ad (r25-fr-window); when a read, or a write's prepare or inspect,
   * is refused only because it lapsed, and the refusal names the account's own list narrowed to the one refused ID,
   * AMCP runs that read and retries once (the owner's decision 7, 2026-09-29). Ownership still comes only from the
   * account's list: an ID it does not list stays refused, no request names it, and execute is never retried.
   */
  async call(tool: string, input: JsonObject, actor: Actor): Promise<JsonObject> {
    const exact = exactIntegerScope.getStore()?.requested === true;
    return exactIntegerScope.run({requested: false, active: exact}, async () => {
      // R2.5 M2 (MT3): the answer shows the provider's rate limits for the logins and accounts this call sent requests for.
      const {result, touched} = await collectUsageTouches(() => this.callRenewing(tool, input, actor));
      return this.withRateLimit(result, touched);
    });
  }
  /**
   * `meta.rate_limit` of a call that sent provider requests (R2.5 M2, MT3; src/provider-usage.ts): the one most constrained view
   * of the logins and accounts it touched, as the governor keeps them now, when it has something to say: ok with the usage a
   * provider reported, or cooling with when a throttle ends. A call that sent no request (nor any a call it ran sent), and one
   * whose providers have said nothing or send nothing (unknown, not exposed), is answered as it was: a constant "unknown" on every
   * answer would be bytes of no information, which the journeys budget (tests/journeys/baseline.json). amcp_workspace check says
   * unknown and not exposed. A call that failed carries the view only when it is cooling (S2-1 of the lead's review): a limit that
   * is fine is no news about a refusal, and next to a rate-limit refusal it would read as "retry now". The view carries no
   * payload, account or login.
   */
  private withRateLimit(result: JsonObject, touched: UsageTouch[]): JsonObject {
    if (!touched.length) return result;
    const seen = new Set<string>(),
      views: RateLimitView[] = [];
    for (const t of touched) {
      const id = [t.tenantId, t.gateway, t.connectionId, t.accountId ?? ''].join('\0');
      if (seen.has(id)) continue;
      seen.add(id);
      views.push(this.transport.rateLimit({id: t.connectionId, tenantId: t.tenantId, gateway: t.gateway}, t.accountId));
    }
    const view = rateLimitSummary(views);
    return view && (view.state === 'cooling' || (view.state === 'ok' && result.success !== false))
      ? {...result, meta: {...(result.meta as JsonObject), rate_limit: view}}
      : result;
  }
  private async callRenewing(tool: string, input: JsonObject, actor: Actor): Promise<JsonObject> {
    const first = await this.callOnce(tool, input, actor),
      renew = narrowedOwnershipRead(tool, input, first);
    if (!renew || !this.ownershipLapsed(actor, (first.error as JsonObject).details, renew.arguments)) return first;
    const read = await this.callOnce(renew.tool, renew.arguments, actor),
      found = read.success === true && (read.data as JsonObject)?.result_ids?.found;
    if (!Array.isArray(found) || !found.length) return first;
    // R2.5 field fix (#8): the call reads more than the resource its refusal names (an ad squad's campaign, the ad it changes),
    // and each of them lapses on its own. Renew the lapsed rest of its chain first, then retry once.
    const all = [
        renewed(renew.tool, renew.arguments.action, renew.arguments.result_ids),
        ...(await this.renewChain(tool, input, actor, (first.error as JsonObject).details, renew, read)),
      ],
      again = await this.callOnce(tool, input, actor);
    return {
      ...again,
      meta: {
        ...(again.meta as JsonObject),
        ownership_refreshed: all[0],
        ...(all.length > 1 ? {ownership_refreshed_all: all} : {}),
      },
    };
  }
  /**
   * R2.5 field fix (#8, r25-field-snap): before the one retry of a refused call, renews what else its chain reads and this
   * login observed, when that observation lapsed as well (its provider's `scope.renewalChain`: an ad squad's campaign, the
   * ad an edit changes, the creative an ad names). Each is renewed as the refused resource was: from the account's own list
   * narrowed to its ID, through this connection, run as this person; one read per list, naming every lapsed ID of that
   * list, and at most `maxOwnershipRenewals` reads in all. What this login never observed (or re-provisioning cleared), what
   * another login observed, and what the list no longer returns is not renewed, and the call is refused for it as before.
   * Returns what was renewed, in the order it was read; a read that found nothing renewed nothing.
   */
  private async renewChain(
    tool: string,
    input: JsonObject,
    actor: Actor,
    details: JsonObject,
    renew: {tool: string; arguments: JsonObject},
    read: JsonObject,
  ): Promise<JsonObject[]> {
    const scope = providerHooks(details.gateway)?.scope,
      args = tool === 'amcp_write' ? input.arguments : input;
    if (!scope?.renewalChain || !scope.lapsedResource || !args || typeof args !== 'object' || Array.isArray(args))
      return [];
    let connection: Connection;
    try {
      connection = this.store.resolveConnection(
        actor,
        details.gateway,
        details.account_id,
        renew.arguments.connection_id,
      );
    } catch {
      return [];
    }
    // The lists to read, by action: each once, naming every lapsed ID of it that the chain holds. The list the refused
    // resource was renewed from has just been read, and each list is read once per call.
    const lists = new Map<string, {tool: string; arguments: JsonObject}>();
    for (const path of scope.renewalChain(args as JsonObject, (read.data as JsonObject)?.data)) {
      const resource = scope.lapsedResource(path);
      if (!resource || !this.store.ownershipLapsed(connection, details.account_id, resource)) continue;
      const reads = ownershipReads(details.gateway, path, details.account_id, connection.id),
        next = reads.length === 1 ? narrowedAccountList(reads[0], details.gateway) : undefined,
        action = String(next?.arguments.action);
      if (!next || action === renew.arguments.action) continue;
      const id = next.arguments.result_ids[0],
        pending = lists.get(action);
      if (!pending) lists.set(action, {tool: next.tool, arguments: {...next.arguments, result_ids: [id]}});
      else if (pending.arguments.result_ids.length < 100 && !pending.arguments.result_ids.includes(id))
        pending.arguments.result_ids.push(id);
    }
    const out: JsonObject[] = [];
    for (const chained of [...lists.values()].slice(0, maxOwnershipRenewals - 1)) {
      const result = await this.callOnce(chained.tool, chained.arguments, actor),
        found = result.success === true && (result.data as JsonObject)?.result_ids?.found;
      if (Array.isArray(found) && found.length) out.push(renewed(chained.tool, chained.arguments.action, found));
    }
    return out;
  }
  /**
   * r25-review-window (friction 1, step B): a read a group part makes was refused RESOURCE_SCOPE_REQUIRED. When this login observed the resource
   * before and the observation merely lapsed, renews it from the account's own list narrowed to that ID, run as this person through this
   * connection, and answers true when the list returned it. A resource the login never observed, or that the account no longer lists (it moved
   * to another account), is not renewed: the read stays refused and nothing is sent. Reads only; the caller retries its read once.
   */
  async renewOwnership(actor: Actor, details: JsonObject, connectionId: unknown): Promise<boolean> {
    if (typeof details.path !== 'string' || typeof details.account_id !== 'string') return false;
    const reads = ownershipReads(
        String(details.gateway),
        details.path,
        details.account_id,
        typeof connectionId === 'string' ? connectionId : '',
      ),
      next = reads.length === 1 ? narrowedAccountList(reads[0], details.gateway) : undefined;
    if (!next || !this.ownershipLapsed(actor, details, next.arguments)) return false;
    const read = await this.callOnce(next.tool, next.arguments, actor),
      found = read.success === true && (read.data as JsonObject)?.result_ids?.found;
    return Array.isArray(found) && found.length > 0;
  }
  /** Whether the refused resource was observed through this connection and the observation merely expired. A resource
   * never observed, or whose observations re-provisioning cleared, is not renewed automatically. */
  private ownershipLapsed(actor: Actor, details: JsonObject, read: JsonObject): boolean {
    // The resource the refusal's path names, where its provider renews lapsed observations (Snapchat's scope hooks).
    const resource =
      typeof details.path === 'string'
        ? providerHooks(details.gateway)?.scope?.lapsedResource?.(details.path)
        : undefined;
    if (!resource) return false;
    try {
      const connection = this.store.resolveConnection(actor, details.gateway, details.account_id, read.connection_id);
      return this.store.ownershipLapsed(connection, details.account_id, resource);
    } catch {
      return false;
    }
  }
  /**
   * The tools MirrorService answers itself (ARC-04 stage D), by name: callOnce consults this table after the checks every
   * call passes (an active actor, an offered gateway, the action's own arguments) and before the native gateways. Each
   * entry declares the timing category its calls count under; a new composite tool is one entry.
   */
  private readonly compositeTools: Readonly<Record<string, CompositeTool>> = {
    [overviewTool.name]: {
      category: 'overview',
      run: async ({input, actor, tool, requestId, start}) =>
        this.wrap(
          await new ReportingOverview(this, this.mediaFetcher).handle(input, actor),
          requestId,
          start,
          tool,
          input.action,
        ),
    },
    [previewTool.name]: {
      category: 'preview',
      run: async ({input, actor, tool, requestId, start, call}) =>
        this.wrap(await new AdPreviews(call, this.store).handle(input, actor), requestId, start, tool),
    },
    [workspaceTool.name]: {
      category: 'workspace',
      run: async ({input, actor, tool, requestId, start, call}) =>
        this.wrap(
          await new WorkspaceService(
            this.store,
            this.registry,
            this.transport,
            this.credentials,
            call,
            this.policy.allowWrites,
            this.wooCommerceRequest,
            this.options.flags,
            this.policy.providerJobs === true,
            // The steps of a saved template that apply a secret-like value, a creator's authorization code, are refused (r25-m4b-smartpush, S1-2).
            steps => stepsWithSecretFields(this, steps),
          ).handle(input, actor),
          requestId,
          start,
          tool,
          input.action,
        ),
    },
    [campaignTool.name]: {
      category: 'campaign',
      run: async ({input, actor, tool, requestId, start, call}) =>
        this.wrap(
          await new CampaignRunner(
            this.store,
            call,
            (a, id) => this.verifyWrite(a, id),
            (a, i) => validateProviderRequest(this, a, i),
            (a, steps) => campaignPreflight(this, a, steps),
            (g, op) => this.registry.acceptsArgument(g, 'account_id', op),
            // The runner's provider steps (src/provider-workflows.ts): Google's recipe goals, Microsoft's locations.
            (a, scope, current) => campaignProviderSteps.goals(this.workflowContext(), a, scope, current),
            (a, lookup) => campaignProviderSteps.locations(this.workflowContext(), a, lookup),
            // A plan step's near-miss action name (T7) is saved under its canonical name, and the response says so.
            (gateway, name, field) => {
              const alias =
                this.registry.tools.get(gateway)?.mode === 'direct'
                  ? this.registry.resolveAction(gateway, name).alias
                  : undefined;
              if (!alias) return name;
              this.noteArgumentWarning(requestId, actionAliasWarning(field, alias.used, alias.canonical));
              return alias.canonical;
            },
            // A gateway a plan step wrote inside its arguments is read as the step's own, and the response says so (field fix, call shape).
            warning => this.noteArgumentWarning(requestId, warning),
            // Which write steps of a plan need spend_change_confirmed, by the rule their reviews apply (R2.5 r25-field-plan): compiled
            // locally, as inspect compiles a request. The plan approval names it, and covers exactly the steps it named; the same compile says
            // which steps delete (r25-approval-effects), so the approval shows them.
            steps => stepEffects(this, steps),
            // An activation gate's list read that no catalog action names (Meta's account pixels, r25-field2-access B2), audited
            // under this call's request ID so that one ID follows the preflight (lead review S4-2).
            (a, plan, readInput) => this.runPlan(plan, readInput, a, requestId),
            // The steps that apply a secret-like value, a creator's authorization code, which a plan stored as it is written cannot hold
            // (r25-m4b-smartpush, S1-2): create and an amendment refuse them.
            (steps, only) => stepsWithSecretFields(this, steps, only),
            // verify_plan reads what a plan wrote back without saving anything (r25-m5-verify).
            (a, entries) => this.inspectWrites(a, entries),
          ).handle(input, actor),
          requestId,
          start,
          tool,
          input.action,
        ),
    },
    [decisionTool.name]: {
      category: 'analysis',
      run: async ({input, actor, tool, requestId, start, call}) =>
        this.wrap(
          await new DecisionReporting(
            this.store,
            async (t, a, u) => {
              this.registry.validate(t, a, this.options);
              const p =
                this.registry.tools.get(t)?.mode === 'delegated'
                  ? this.delegatedCompiler.compile(t, a)
                  : this.compiler.compile(t, a, this.options);
              if (!applyExecutionRisk(p).readOnly)
                throw new MirrorError(
                  'REPORT_READ_REQUIRED',
                  'Reporting accepts independently qualified native reads only.',
                );
              return this.wrap(await this.runPlan(p, a.operation ? a.arguments : a, u), requestId, start, tool);
            },
            (plan, u) => call('amcp_campaign', {...plan, action: 'create'}, u),
            (id, u) => call('amcp_campaign', {action: 'get', id, detail: 'full'}, u),
          ).handle(input, actor),
          requestId,
          start,
          tool,
          input.action,
        ),
    },
    [mediaTool.name]: {
      category: 'media',
      run: async ({input, actor, tool, requestId, start, call}) =>
        this.wrap(
          mediaNext(
            input.action === 'asset_usage'
              ? await this.assetUsage(input, actor, call)
              : await duringGroupPart(
                  (details, connectionId) => this.renewOwnership(actor, details, connectionId),
                  () => this.media().call(input, actor),
                ),
          ),
          requestId,
          start,
          tool,
          input.action,
        ),
    },
    [writeTool.name]: {
      category: 'write',
      run: async ({input, actor, tool, requestId, start}) => {
        const lifted = this.liftedWriteGateway(tool, requestId, input),
          result: any = await this.reviewed(lifted, actor),
          waiting = this.checkInline(lifted, result, actor, start);
        // Nothing to wait for is no await: a plan's own calls pass here too, and one more tick would reorder the calls of a plan that run at once.
        if (waiting) await waiting;
        const wrapped = this.wrap(result, requestId, start, tool, input.action);
        if (result.success !== false) return wrapped;
        const refusal = errorResult(failedWrite(result), requestId, Date.now() - start),
          marked = refusal.meta.untrusted_paths as string[] | undefined;
        return {
          ...wrapped,
          success: false,
          error: refusal.error,
          // What the refusal's own details mark as a provider's text (response_mismatch) joins what the response marks (r12-gpreview).
          ...(marked
            ? {
                meta: {
                  ...wrapped.meta,
                  untrusted_provider_content: untrustedProviderContent,
                  untrusted_paths: [
                    ...new Set([...((wrapped.meta.untrusted_paths as string[] | undefined) ?? []), ...marked]),
                  ],
                },
              }
            : {}),
        };
      },
    },
    // Help and introspection share the one envelope {success, data, meta} (MCP-05); a captured success flag inside the
    // content is dropped, and the captured content itself is kept verbatim under data. Its calls are timed with the
    // native gateways' (native_other), as before it was an entry.
    amcp_tool_help: {
      category: 'native_other',
      run: async ({input, tool, requestId, start}) =>
        this.wrap(
          withoutSuccess(
            toolHelp(
              {
                registry: this.registry,
                options: this.options,
                listed: () => this.listTools(),
                firstParty: () => this.firstPartyTools(),
                release: () => serverIdentity(),
                profile: currentContractProfile(),
              },
              input,
            ),
          ),
          requestId,
          start,
          tool,
        ),
    },
  };
  private async callOnce(tool: string, input: JsonObject, actor: Actor): Promise<JsonObject> {
    const requestId = randomUUID(),
      start = Date.now(),
      timingStart = performance.now();
    let actorChecked = false,
      failed = false;
    try {
      this.store.assertActorActive(actor);
      actorChecked = true;
      // A provider this deployment does not offer (a parked one, ARC-01 and P9) is refused before its arguments are
      // read, whether it is the tool itself or the gateway any AMCP tool names (CON-06). The one exception is the audit
      // history of retained work: a local metadata read that sends and offers nothing, so a parked provider's history
      // can still be filtered by its gateway, as its stored connections can still be removed.
      assertGatewayOffered(tool);
      if (!localGatewayFilter(tool, input)) assertGatewayOffered(input?.gateway);
      // Each action of an AMCP tool takes its own arguments (MCP-07): one it does not read is a meta warning, or with
      // MIRROR_FLAGS {"actionArguments":"enforce"} an INVALID_ARGUMENT naming it, before the action runs.
      const own = this.firstPartyTools().find(t => t.name === tool);
      if (own) {
        const warnings = actionArgumentCheck(
          own,
          input,
          this.options.flags.actionArguments === 'enforce' ? 'enforce' : 'report',
        );
        if (warnings.length) this.argumentWarnings.set(requestId, warnings);
        if (input.action === 'help') {
          guardInput(input);
          return this.wrap(ownToolHelp(own, input.topic, currentContractProfile()), requestId, start, tool, 'help');
        }
      }
      // A near-miss action name (T7) is reported beside the result, whether the call answers or is refused.
      for (const warning of this.actionAliasWarnings(tool, input)) this.noteArgumentWarning(requestId, warning);
      // So is a key of a clone's source that its provider's clone does not read, a typo of a selection key (such as
      // ad_group_id) that would copy the whole campaign unseen: named, not refused (field fix r25-field-gclone, round 2).
      if (tool === campaignTool.name)
        for (const warning of cloneSourceWarnings(input)) this.noteArgumentWarning(requestId, warning);
      // A call a workflow makes for the person (a campaign plan preparing its step) is not their standalone review.
      const call = (t: string, a: JsonObject, u: Actor) => {
        this.nested.add(a);
        return this.call(t, a, u);
      };
      // ARC-04 stage D: an AMCP tool is an entry of the composite tool table; the native gateways follow. Its result is
      // awaited here, so its refusal reaches the audit below like every other.
      const composite = compositeTool(this.compositeTools, tool);
      if (composite) return await composite.run({input, actor, tool, requestId, start, call});
      const catalogListing = listsActions.has(tool) && ['LIST_ACTIONS', 'DESCRIBE_ACTION'].includes(input.action);
      // An operation listed only for catalog compatibility is refused before its arguments are checked, since
      // correcting them would not help, and before anything is sent (MCP-10).
      if (this.registry.tools.get(tool)?.mode === 'delegated') {
        guardInput(input);
        const unavailable = unavailableRefusal(tool, input);
        if (unavailable) throw this.listedAlternatives(unavailable);
      }
      if (catalogListing) guardInput(input);
      else this.validatedOrStale(tool, input, requestId);
      if (input.action === 'LIST_ACTIONS')
        return this.wrap(
          actionPage(
            catalogListing
              ? this.introspection.catalogRequest(tool, input)
              : this.introspection.list(tool, input, this.options),
            input,
          ),
          requestId,
          start,
          tool,
        );
      if (input.action === 'DESCRIBE_ACTION') {
        // r25-toolhelp-enum: target_action "amcp_contract" (no gateway action has that name) returns the gateway's provider
        // contract, as amcp_tool_help's operation of that name does, for a gateway amcp_tool_help's frozen schema does not list.
        const contract = input.target_action === contractOperation ? contractAnswer(tool) : undefined;
        if (contract) return this.wrap(contract, requestId, start, tool);
        // A near-miss spelling (T7) is described as the action it stands for: the name is made canonical once, here, for
        // all three answers below, since the conditional-program lookup and the AMCP description match by exact name
        // (the review's S3-2). The warning was noted above.
        const target =
            typeof input.target_action === 'string'
              ? (this.registry.resolveAction(tool, input.target_action).alias?.canonical ?? input.target_action)
              : input.target_action,
          described = target === input.target_action ? input : {...input, target_action: target};
        const description = catalogListing
            ? this.introspection.catalogRequest(tool, described)
            : this.introspection.describe(tool, described),
          media = mediaDiscovery(tool, currentContractProfile()),
          program = conditionalProgramDescription(this.registry, tool, target);
        // read_only is AMCP's contract classification and api_version the version sent; captured values that differ
        // stay under captured_catalog, and amcp_execution says whether AMCP runs the action (MCP-10).
        return this.wrap(
          {
            ...amcpDescribed(this.registry, tool, String(target), withoutSuccess(description)),
            ...(program ? {amcp_conditional_program: program} : {}),
            amcp_write_inspection: {
              tool: 'amcp_write',
              action: 'inspect',
              gateway: tool,
              usage:
                'Supply the intended native arguments to check local review-contract support without provider calls. Media routes use amcp_media.',
            },
            ...(media ? {amcp_media_import: media} : {}),
          },
          requestId,
          start,
          tool,
        );
      }
      if (this.registry.tools.get(tool)?.mode === 'delegated')
        return this.wrap(
          await this.delegated(tool, input.operation, input.arguments ?? {}, actor, requestId),
          requestId,
          start,
          tool,
        );
      // A near-miss action name (T7) runs as its canonical action, so the refusal that names the call to make instead
      // (WRITE_REVIEW_REQUIRED) names the canonical one too; the first-party markers of the call go with it. The audit
      // record of a refusal keeps what the caller sent.
      const alias =
          typeof input.action === 'string' ? this.registry.resolveAction(tool, input.action).alias : undefined,
        sent = alias ? this.withAction(input, alias.canonical) : input;
      // An action its provider builds from state it reads (Google Ads' AMCP_COPY_LISTING_GROUPS and AMCP_MATCH_LISTING_GROUPS, r25-fr-listings) has no
      // request of its own to compile: as a native action it is refused by name, with the call that prepares it (the Opus review, S3-4: it was an
      // INTERNAL_ERROR from the family that reads the request's operations).
      if (isBulkSet({gateway: tool, arguments: {action: sent.action}}))
        throw new MirrorError(
          'WRITE_REVIEW_REQUIRED',
          'bulk_set builds one reviewed group from the entities it reads, so it is called with amcp_write prepare and never as a native action. Nothing was read or sent.',
          {
            next_call: {
              ...reviewInspection(tool, sent),
              arguments: {...(reviewInspection(tool, sent).arguments as JsonObject), action: 'prepare'},
            },
          },
        );
      if (providerHooks(tool)?.writes?.build?.claims({gateway: tool, arguments: {action: sent.action}})) {
        const inspect = reviewInspection(tool, sent);
        throw new MirrorError(
          'WRITE_REVIEW_REQUIRED',
          String(sent.action) +
            ' builds reviews from the trees it reads, so it is called with amcp_write prepare and never as a native action. Nothing was read or sent.',
          {next_call: {...inspect, arguments: {...(inspect.arguments as JsonObject), action: 'prepare'}}},
        );
      }
      // A read a first-party workflow sends for the person is marked, for the provider read authorizers that admit a
      // read on that path only (Meta's ad identity probe, F-L3-03); a caller's own call never is.
      const compiled = this.compiler.compile(tool, sent, this.options),
        plan = this.nested.has(sent) && compiled.readOnly ? {...compiled, nested: true as const} : compiled;
      const hasMediaSource = ['drive_url', 'url', 'image_url', 'video_url', 'file_url', 'source'].some(
        k => plan.body && typeof plan.body === 'object' && (plan.body as JsonObject)[k] !== undefined,
      );
      const media =
        sent.dry_run === false || hasMediaSource ? nativeMediaInput(plan, this.connectionId(sent)) : undefined;
      if (media)
        return this.wrap(
          sent.dry_run === false ? mediaNext(await this.nativeUpload(media, actor)) : mediaPreview(media),
          requestId,
          start,
          tool,
        );
      // The contract profile knows the client's own call by the identity of its arguments object (isClientCall), and the copy
      // an alias is run as is another object: the call runs in a scope that names the copy as the client's, so that a v2
      // client is answered through an alias exactly as through the canonical name (the review's S3-1).
      const run = () => this.runPlan(plan, sent, actor, requestId);
      return this.wrap(
        await (sent !== input && isClientCall(input)
          ? withContractProfile(currentContractProfile(), run, sent)
          : run()),
        requestId,
        start,
        tool,
      );
    } catch (e) {
      failed = true;
      // A genuine SQLite capacity or contention failure becomes its AMCP refusal (OPS-02), not INTERNAL_ERROR.
      const database = recordSqliteFailure(e, 'mcp'),
        refusal = sqliteRefusal(e) ?? e;
      let result: JsonObject = errorResult(refusal, requestId, Date.now() - start),
        auditRecorded = true;
      try {
        this.store.appendAudit(actor.tenantId, requestId, {
          tool,
          ...accessSetAudit(actor),
          input: auditedInput(tool, input),
          outcome: result,
        });
      } catch (auditError) {
        // The envelope must not promise an audit record that was never written.
        auditRecorded = false;
        recordSqliteFailure(auditError, 'mcp');
        if (!(refusal instanceof MirrorError)) {
          const internal = errorResult(
            new MirrorError(
              'INTERNAL_ERROR',
              'The request failed and its audit record could not be written. Report this request ID to the deployment operator.',
              {},
              500,
            ),
            requestId,
            Date.now() - start,
          );
          result = {
            ...internal,
            error: {...internal.error, next_action: 'Report this request ID to the deployment operator.'},
          };
        }
        result = {...result, meta: {...result.meta, audit_recorded: false}};
      }
      // A refused call keeps its argument findings (MCP-07): an argument the action does not read is most useful to
      // see exactly when the call failed.
      const warnings = this.argumentWarnings.get(requestId);
      if (warnings) result = {...result, meta: {...result.meta, argument_warnings: warnings}};
      // An execute that did not complete says whether anything may have been sent (MCP-07): uncertain writes are
      // attention_required with a read of their history, never a retry.
      if (tool === writeTool.name && refusal instanceof MirrorError) {
        const workflow = writeErrorOutcome(input, refusal, this.writeClaim(actor, input));
        if (workflow) {
          if (workflow.next_call && !this.listed(workflow.next_call.tool)) delete workflow.next_call;
          result = {...result, meta: {...result.meta, workflow}};
        }
      }
      const status = refusal instanceof MirrorError ? refusal.status : 500;
      if (database || !auditRecorded || status >= 500)
        try {
          const ingress = currentRequestId();
          this.onToolFailure?.({
            level: status >= 500 || !auditRecorded ? 'error' : 'warn',
            event: 'mcp_tool_failed',
            requestId,
            // The HTTP request's X-AMCP-Request-Id (OPS-08); requestId above is the audit record's request ID.
            ...(ingress ? {http_request_id: ingress} : {}),
            tool_category: this.timingCategory(tool),
            code: result.error.code,
            status,
            audit_recorded: auditRecorded,
            at: new Date().toISOString(),
            ...(database ? {database} : {}),
          });
        } catch {
          // Diagnostic delivery never replaces the envelope.
        }
      return result;
    } finally {
      this.argumentWarnings.delete(requestId);
      if (actorChecked) {
        try {
          this.store.serviceTiming(actor.tenantId, this.timingCategory(tool), performance.now() - timingStart, !failed);
        } catch {
          // Observability cannot replace an accepted receipt or retry a native operation.
          this.store.noteServiceTimingFailure();
        }
      }
    }
  }
  /**
   * amcp_media asset_usage, routed by usage kind (MCP-10): the reader for the asset's provider and media type checks its
   * own receipt; an asset no reader covers (another provider, or a Google video) gets the provider-neutral refusal
   * listing what can be read, before any provider request.
   */
  private assetUsage(
    input: JsonObject,
    actor: Actor,
    call: (t: string, a: JsonObject, u: Actor) => Promise<JsonObject>,
  ) {
    const asset = creativeAssetView(this.store, actor, input.asset_id),
      // The provider's reader of this usage kind (src/provider-workflows.ts: Google's image links, Snapchat's Top
      // Snaps, Meta's scalar references).
      reader = assetUsageReader(usageKind(asset));
    if (reader) return reader(this.workflowContext(), actor, input, call);
    throw unqualifiedUsage(asset);
  }
  /** The state of an execute's idempotency claim after the call (MCP-07): none when nothing was claimed or it was released. */
  private writeClaim(
    actor: Actor,
    input: JsonObject,
  ): 'none' | 'pending' | 'uncertain' | 'complete' | 'rejected' | undefined {
    if (input?.action !== 'execute') return undefined;
    const key = input.idempotency_key ?? input.review_id;
    if (typeof key !== 'string' || !key) return undefined;
    try {
      const row = this.store.db
        .prepare('SELECT state FROM idempotency WHERE tenant_id=? AND key=?')
        .get(actor.tenantId, key) as {state?: string} | undefined;
      if (!row) return 'none';
      return ['pending', 'uncertain', 'complete', 'rejected'].includes(String(row.state))
        ? (row.state as 'pending' | 'uncertain' | 'complete' | 'rejected')
        : undefined;
    } catch {
      return undefined;
    }
  }
  /** Captured validation; an unknown action also names the surface revision, since stale tool definitions send them. */
  private validated(tool: string, input: JsonObject) {
    try {
      this.registry.validate(tool, input, this.options);
    } catch (e) {
      if (e instanceof MirrorError && e.code === 'INVALID_ARGUMENT' && e.details.list_call && tool !== 'amcp_tool_help')
        e.details.surface_revision = surfaceRevision(this.listTools());
      throw e;
    }
  }
  /**
   * `validated`, but a native gateway call whose read-projection or paging arguments arrived as text (a client with a stale
   * tools/list) is read with them typed when the typed call passes the same captured schema; else the original refusal stands.
   */
  private validatedOrStale(tool: string, input: JsonObject, requestId: string) {
    try {
      this.validated(tool, input);
    } catch (e) {
      if (!(e instanceof MirrorError) || e.code !== 'INVALID_ARGUMENT' || !tool.endsWith('_native_action')) throw e;
      const action = typeof input.action === 'string' ? this.registry.action(tool, input.action) : undefined,
        stale = staleClientArguments(input, !!action && !nativeFields(tool, action));
      if (!stale) throw e;
      try {
        this.registry.validate(tool, stale.input, this.options);
      } catch {
        throw e;
      }
      Object.assign(input, stale.input);
      for (const warning of stale.warnings) this.noteArgumentWarning(requestId, warning);
    }
  }
  /** The timing category a composite tool declares; every native gateway and any other name is native_other. */
  private timingCategory(tool: string): ServiceTimingCategory {
    return compositeTool(this.compositeTools, tool)?.category ?? 'native_other';
  }
  /**
   * The website's public origin on an HTTP deployment, set where the website is mounted, so a handoff carries an
   * absolute website_url beside its relative website_path (MCP-09). Unset on stdio, which serves no website.
   */
  websiteOrigin?: string;
  private listedNames?: Set<string>;
  /** Whether this deployment lists the tool; a workflow next_call naming any other tool is withheld (MCP-09). */
  private listed(name: unknown) {
    this.listedNames ??= new Set(this.listedTools().map(t => t.name));
    return typeof name === 'string' && this.listedNames.has(name);
  }
  /**
   * An unavailable operation's refusal keeps only the alternatives this deployment can run (MCP-10): a website page, or
   * a call whose tool is listed here and whose action or operation is in that listed tool's enum. On a read-only
   * deployment amcp_media lists its reads only, so `amcp_media prepare` is not offered there.
   */
  private listedAlternatives(error: MirrorError): MirrorError {
    const alternatives = error.details.alternatives;
    if (!Array.isArray(alternatives)) return error;
    const tools = new Map(this.listedTools().map(t => [t.name, t]));
    error.details.alternatives = alternatives.filter((alternative: JsonObject) => {
      if (typeof alternative?.tool !== 'string') return true;
      const tool = tools.get(alternative.tool);
      if (!tool) return false;
      const properties = (tool.inputSchema as JsonObject)?.properties ?? {};
      return ['action', 'operation'].every(key => {
        const value = alternative.arguments?.[key],
          values = properties[key]?.enum;
        return value === undefined || !Array.isArray(values) || values.includes(value);
      });
    });
    return error;
  }
  /**
   * Campaign names, ad copy, creative and media metadata, report rows and account labels are
   * written by whoever can edit the advertising account — agency staff, clients, and on Reddit
   * and X the wider public. They arrive here as data and are handed to a language model that can
   * go on to prepare provider mutations, which is the shape of a prompt-injection channel.
   *
   * Nothing is rewritten or stripped: altering a campaign name would corrupt the reporting it
   * feeds. Responses that can carry third-party text are labelled instead, so the model is told
   * at the point of use that the content is data rather than instruction. The reviewed-write
   * protocol remains the control that stops an injected instruction from reaching a provider;
   * this makes the risk legible to the model and to the person approving a plan.
   */

  /** Report-only argument findings of the call in flight, by request ID (MCP-07); wrap puts them under meta. */
  private argumentWarnings = new Map<string, JsonObject[]>();
  /** One more report-only finding of the call in flight, after the ones already noted. */
  private noteArgumentWarning(requestId: string, warning: JsonObject) {
    this.argumentWarnings.set(requestId, [...(this.argumentWarnings.get(requestId) ?? []), warning]);
  }
  /**
   * The near-miss action names (T7) a call writes, where it writes them: a native gateway's `action` (and the
   * `target_action` of its DESCRIBE_ACTION), and the `arguments.action` that amcp_write prepares or inspects. Only a
   * spelling that resolves is reported (an exact name draws nothing, an unknown one is refused by its own call). The
   * names of a plan's steps are reported by amcp_campaign create, which also saves them under the canonical name.
   */
  private actionAliasWarnings(tool: string, input: JsonObject): JsonObject[] {
    const found: JsonObject[] = [],
      note = (gateway: unknown, name: unknown, field: string) => {
        if (
          typeof gateway !== 'string' ||
          typeof name !== 'string' ||
          this.registry.tools.get(gateway)?.mode !== 'direct'
        )
          return;
        const alias = this.registry.resolveAction(gateway, name).alias;
        if (alias) found.push(actionAliasWarning(field, alias.used, alias.canonical));
      };
    if (this.registry.tools.get(tool)?.mode === 'direct') {
      note(tool, input.action, 'action');
      if (input.action === 'DESCRIBE_ACTION') note(tool, input.target_action, 'target_action');
    } else if (
      tool === writeTool.name &&
      (input.action === 'prepare' || input.action === 'inspect') &&
      input.arguments &&
      typeof input.arguments === 'object'
    )
      note(input.gateway, input.arguments.action, 'arguments.action');
    return found;
  }
  /** A copy of a call that names another action, carrying the first-party marks the original had (src/service.ts nested). */
  private withAction(input: JsonObject, action: string): JsonObject {
    const copy = {...input, action};
    if (this.nested.has(input)) this.nested.add(copy);
    return copy;
  }
  private wrap(data: unknown, requestId: string, start: number, tool?: string, action?: unknown) {
    const meta: JsonObject = {requestId, latencyMs: Date.now() - start};
    // A presentation that still says artifact_language "ar", sent or stored and read back, is answered in English with a warning that
    // names "en" (r25-report-en, owner 2026-11-23). Only the answers of the two tools that hold presentations are read, and only for
    // an object under `presentation` or `report_presentation` (arabicPresentationFields), so no provider value can draw it.
    const warnings = [
      ...(this.argumentWarnings.get(requestId) ?? []),
      ...(tool === overviewTool.name || tool === workspaceTool.name ? artifactLanguageWarnings(data) : []),
    ];
    if (warnings.length) meta.argument_warnings = warnings;
    // A first-party tool's own help (action:"help") is AMCP's text, read locally: it is no workflow step and holds no
    // provider content (F-L3-09). Help is answered before any handler, so no other result carries this action.
    const ownHelp = action === 'help';
    // A media review that amcp_write prepared or executed is no write review: it keeps no write workflow (WRT-08).
    const workflow = ownHelp
      ? undefined
      : workflowOutcome(
          tool === writeTool.name && this.mediaResults.has(data as JsonObject) ? undefined : tool,
          data as JsonObject,
          action,
        );
    if (workflow) {
      if (workflow.next_call && !this.listed(workflow.next_call.tool)) delete workflow.next_call;
      const path = workflow.website_path;
      if (this.websiteOrigin && typeof path === 'string' && path.startsWith('/') && !path.startsWith('//'))
        workflow.website_url = new URL(path, this.websiteOrigin).href;
      meta.workflow = workflow;
    }
    // Everything under data may be provider text; meta, and any error message, remedy or next step, are AMCP's own.
    if (tool && !ownHelp && carriesProviderContent(tool)) {
      meta.untrusted_provider_content = untrustedProviderContent;
      meta.untrusted_paths = ['data'];
    }
    return {success: true, data, meta};
  }
  /** Prepare inputs being tried whole before any split (see reviewed). */
  private ungrouped = new WeakSet<JsonObject>();
  /** Inputs a first-party workflow sent on the person's behalf, and the parts a group prepares (WRT-08 origin). */
  private nested = new WeakSet<JsonObject>();
  private groupParts = new WeakSet<JsonObject>();
  private mediaResults = new WeakSet<JsonObject>();
  private media_(result: unknown): unknown {
    if (result && typeof result === 'object') this.mediaResults.add(result as JsonObject);
    return result;
  }
  private origin(input: JsonObject): WriteOrigin {
    return this.nested.has(input) ? 'plan' : this.groupParts.has(input) ? 'group_part' : 'standalone';
  }
  private writeGroups() {
    return new WriteGroups(
      this.store,
      (input, actor) => {
        // The calls a group makes for its parts, to prepare each and to execute each in turn, are marked: a part executed by its group's execute
        // was checked with the group (the maker-checker of CMP-05 runs once, for the group, in WriteGroups.execute).
        if (input.action === 'prepare' || input.action === 'execute') this.groupParts.add(input);
        // A part's reads renew a lapsed ownership observation of this login from the account's list (src/review-window.ts, friction 1 step B).
        return duringGroupPart(
          (details, connectionId) => this.renewOwnership(actor, details, connectionId),
          () => this.reviewed(input, actor),
        );
      },
      (actor, id, flags) =>
        new WriteReviewService(
          this.registry,
          this.compiler,
          this.store,
          this.transport,
          this.credentials,
          this.options,
          this.policy,
          this.delegatedCompiler,
        ).admit(actor, id, flags),
      (actor, id) => assertExecutesThroughItsPlan(this.store, actor, id),
      (actor, id) =>
        duringGroupPart(
          (details, connectionId) => this.renewOwnership(actor, details, connectionId),
          () =>
            new WriteReviewService(
              this.registry,
              this.compiler,
              this.store,
              this.transport,
              this.credentials,
              this.options,
              this.policy,
              this.delegatedCompiler,
            ).renewAccess(actor, id),
        ),
    );
  }
  /**
   * A write its provider builds from state it reads (Google Ads' copy of product trees and match of a list of item ids, r25-fr-listings; the owner's
   * friction report A2): the provider reads the trees through a review's own authority (`treeReader`), turns the call into one tree review for
   * each target that has something to change, and those are prepared as one write group, which is approved, executed, resumed and verified as any
   * group is. A call whose targets all have the tree already prepares nothing: it answers `no_change`, which is what makes a repeat harmless.
   */
  private async groupBuild(input: JsonObject, actor: Actor, groups: WriteGroups, build: BuildHooks): Promise<unknown> {
    if (input.action === 'inspect') return build.inspect(input);
    // supersedes_review_id names the stored review of an uncertain part, which the provider checks was a part for one of the targets.
    let replaces: {id: string; plan: CompiledRequest} | undefined;
    if (typeof input.supersedes_review_id === 'string') {
      try {
        const old = this.store.document(actor.tenantId, 'write_review', input.supersedes_review_id);
        if (old.user_id === actor.userId && old.plan) replaces = {id: input.supersedes_review_id, plan: old.plan};
      } catch {
        replaces = undefined;
      }
    }
    const reader = new WriteReviewService(
      this.registry,
      this.compiler,
      this.store,
      this.transport,
      this.credentials,
      this.options,
      this.policy,
      this.delegatedCompiler,
    ).treeReader(actor, build.shell(input), build.connection(input));
    const {group, skipped, digest} = await build.expand(input, reader, replaces);
    if (!group)
      return {
        success: true,
        executed: false,
        no_change: true,
        build: {
          ...digest,
          skipped,
          summary: 'Every target already has this tree, so nothing was prepared and nothing was sent.',
        },
        meaning:
          'The targets already have the tree this call builds: there is no review to approve, and preparing it again changes nothing.',
      };
    return groups.prepare(input, actor, this.origin(input), group);
  }
  /**
   * "Set field F to V on these entities" (src/bulk-edits.ts, r25-bulk-edits): the entities are read through a review's own authority (`treeReader`),
   * the ones that already hold the value are left out, and one ordinary update review is prepared for each request the provider takes, as one write
   * group: one approval, one idempotency record, the group claim and lease, and a stop at the first failure.
   */
  private async bulkBuild(input: JsonObject, actor: Actor, groups: WriteGroups): Promise<unknown> {
    const table = typeof input.gateway === 'string' ? providerHooks(input.gateway)?.writes?.bulk : undefined;
    if (!table)
      throw new MirrorError(
        'INVALID_ARGUMENT',
        'bulk_set is not available for this provider yet. Nothing was read or sent.',
        {
          field: 'arguments.action',
        },
      );
    const call = parseBulkSet(input, table);
    if (input.action === 'inspect') return inspectBulkSet(call, table);
    // A delegated gateway (Reddit) takes {operation, arguments}, as a review compiles it (src/write-review.ts).
    const gateway = String(input.gateway),
      delegated = this.registry.tools.get(gateway)?.mode === 'delegated',
      compile = (args: JsonObject) =>
        delegated ? this.delegatedCompiler.compile(gateway, args) : this.compiler.compile(gateway, args, this.options);
    // A read is compiled and run through the review's reader: its refusals (access, ownership, a read that fails) are the review's own.
    // The build's reads, and the first access of its reader, renew a lapsed ownership observation as a part's reads do (r25-review-window, review
    // S3-4); the parts themselves are prepared and executed through `writeGroups()`, which gives each the group window (`reviewWindowMs`) and
    // re-checks ownership at execute.
    const {group, skipped, digest} = await duringGroupPart(
      (details, connectionId) => this.renewOwnership(actor, details, connectionId),
      async () => {
        const reader = await new WriteReviewService(
          this.registry,
          this.compiler,
          this.store,
          this.transport,
          this.credentials,
          this.options,
          this.policy,
          this.delegatedCompiler,
        ).renewedTreeReader(actor, compile(bulkShellArguments(call, table)), call.connectionId);
        return expandBulkSet(call, table, args => reader(compile(args)));
      },
    );
    if (!group)
      return {
        success: true,
        executed: false,
        no_change: true,
        build: {
          ...digest,
          summary: 'Every entity already holds this value, so nothing was prepared and nothing was sent.',
        },
        meaning:
          'The entities already hold the value: there is no review to approve, and preparing it again changes nothing.',
        skipped,
      };
    // The login the build read with is the one the parts write with, whether the call named it beside `arguments` or inside it (review S3-2).
    return groups.prepare(
      call.connectionId !== undefined ? {...input, connection_id: call.connectionId} : input,
      actor,
      this.origin(input),
      group,
    );
  }
  async verifyWrite(actor: Actor, id: string, sink?: VerificationSink): Promise<JsonObject> {
    // A verification read-back may use the reserved slice of a shared provider app quota (OPS-08).
    return runWithQuotaPurpose('reserved', () => {
      const groups = this.writeGroups();
      if (groups.group(actor, id)) return groups.verify(actor, id, part => this.verifyWrite(actor, part, sink));
      return new WriteVerifier(this.store, this.registry, this.transport, this.credentials).verify(actor, id, sink);
    });
  }
  /**
   * What the writes of a plan hold now, read without saving anything (amcp_campaign verify_plan, r25-m5-verify): the reviews named by `entries`, a write group
   * as its parts, each item read with the others of its batch key. A verification read-back may use the reserved slice of a shared provider app quota (OPS-08).
   */
  inspectWrites(actor: Actor, entries: {key: string; review_id: string}[]): Inspection {
    const groups = this.writeGroups(),
      inspection = new WriteVerifier(this.store, this.registry, this.transport, this.credentials).inspect(
        actor,
        entries.flatMap(e => {
          const parts = groups.group(actor, e.review_id)?.parts as string[] | undefined;
          return (parts ?? [e.review_id]).map(review_id => ({key: e.key, review_id}));
        }),
      );
    return {
      items: inspection.items,
      read: (items, deadline) => runWithQuotaPurpose('reserved', () => inspection.read(items, deadline)),
    };
  }
  /**
   * The read-back of an execute a person or an AI client made on their own (R2.5 r25-fr-verify, the owner's friction B1): when the deployment's policy sets
   * `inlineVerifyMs`, the write's claim holds its read-back queued, and the call began less than the 25 seconds a call may take ago, the answer waits for the
   * read-back a plan's step makes and carries what it found in place of the queued marker (src/write-inline-check.ts). Only the answer changes: the outcome
   * the claim stores, the job it queued and the write itself are untouched, and a call a plan or a group makes for one of its steps verifies through its own.
   */
  private checkInline(input: JsonObject, result: any, actor: Actor, start: number): Promise<void> | undefined {
    const limit = this.policy.inlineVerifyMs,
      marker = result?.verification;
    if (
      !limit ||
      input.action !== 'execute' ||
      this.origin(input) !== 'standalone' ||
      result?.success !== true ||
      marker?.status !== 'queued' ||
      typeof result.review_id !== 'string'
    )
      return undefined;
    const wait = Math.min(limit, runBudgetMs - (Date.now() - start));
    if (wait <= 0) return undefined;
    // A group's parts were sent one after the other, each with its read-back job held back from its own send, so the job of an earlier part may fall inside
    // the wait: now that the last is sent, every part's job waits for the end of it.
    if (result.group === true && Array.isArray(result.parts))
      for (const part of result.parts)
        rescheduleQueuedReviewJob(
          this.store,
          actor.tenantId,
          'write_verification',
          part.review_id,
          Date.now() + wait + 1000,
        );
    return inlineVerification(
      sink => this.verifyWrite(actor, result.review_id, sink),
      wait,
      marker,
      // A group's parts are read one after the other: its records are the resources the read-back means to read. A group the provider built (r25-fr-listings: one
      // part for each target, each a whole tree of up to 3,050 nodes) is read back one tree for each part, so its parts are what there is to read, not the nodes it
      // creates (r25-friction-merge, J-A).
      result.group === true
        ? this.writeGroups().group(actor, result.review_id)?.build
          ? result.parts.length
          : Number.isInteger(result.records)
            ? result.records
            : 0
        : 0,
    ).then(block => {
      result.verification = block;
    });
  }
  async verificationJob(tenant: string, kind: string, input: JsonObject) {
    if (kind !== 'write_verification') throw new MirrorError('UNKNOWN_JOB_KIND', 'No worker handles this job.');
    const actor = this.store.restoreJobActor(tenant, input.review_id, input.actor_binding);
    if (input.__job_id)
      this.store.bindActorCheck(actor, () => {
        const job = this.store.db
          .prepare('SELECT state,lease_token,lease_until FROM jobs WHERE tenant_id=? AND id=?')
          .get(tenant, input.__job_id) as JsonObject | undefined;
        if (!job || job.state !== 'running' || job.lease_token !== input.__lease_token || job.lease_until <= Date.now())
          throw new MirrorError('STALE_JOB_LEASE', 'This worker no longer owns the verification job.', {}, 409);
      });
    return this.verifyWrite(actor, input.review_id);
  }
  /**
   * The worker's automatic check of an uncertain write (R2.5 M2, src/write-reconcile-job.ts): today's read-only
   * reconciliation, as the person who executed the write. It reads and records; it never sends anything.
   */
  async reconcileWriteJob(tenant: string, input: JsonObject, leaseCheck: () => void) {
    return reconcileJob(this.store, tenant, input, leaseCheck, (actor, reviewId, attempt) =>
      new WriteReconciler(this.store, this.registry, this.transport, this.credentials, this.policy).automatic(
        actor,
        reviewId,
        attempt,
      ),
    );
  }
  /**
   * A native upload with dry_run:false: the import of a file through a native gateway's upload action or through
   * amcp_native_action platform_media_upload. Under legacy it prepares the upload's review (amcp_media prepare), which saves
   * the review and the file's frozen bytes. Under v2 (V2-MCP-06) a native route saves nothing and fetches nothing: whoever
   * prepare would refuse before it fetched anything (a read-only deployment or role, a connection or an account without a
   * write grant) is refused the same way, and anyone else is handed to amcp_media, which prepares the review a person then
   * approves. The reviewed paths, amcp_media and amcp_write prepare, are the same under both.
   */
  private nativeUpload(media: JsonObject, actor: Actor) {
    if (currentContractProfile() !== 'v2') return this.media().call(media, actor);
    this.media().assertMayUpload(actor, media);
    throw mediaReviewRequired(media);
  }
  private media() {
    return new MediaUploadService(
      this.registry,
      this.store,
      this.transport,
      this.credentials,
      this.policy,
      this.mediaFetcher,
      this.mediaLinkRequest,
    );
  }
  /** Files uploaded to AMCP or imported from a link, for the website's upload routes. */
  mediaSources() {
    return this.media().sources;
  }
  /** A planned media step checked against its original and cached fitted copy without preparing it (MED-03 C). */
  plannedMedia(actor: Actor, input: JsonObject) {
    return this.media().plannedMedia(actor, input);
  }
  private connectionId(input: JsonObject, outer?: string) {
    const ids = [outer, input.connection_id, input.connectionId].filter(v => v !== undefined);
    if (ids.some(v => typeof v !== 'string' || v !== ids[0]))
      throw new MirrorError('CONFLICTING_PARAMETER', 'Connection ID aliases must identify the same connection.');
    return ids[0];
  }
  /** Whether a retained amcp_write review of this workspace is a provider report or export job (RPT-06). */
  private providerJobReview(actor: Actor, reviewId: unknown): boolean {
    if (typeof reviewId !== 'string') return false;
    const row = this.store.db
      .prepare("SELECT json_extract(data,'$.plan') AS plan FROM documents WHERE tenant_id=? AND kind=? AND id=?")
      .get(actor.tenantId, 'write_review', reviewId) as {plan: string | null} | undefined;
    return !!row?.plan && reviewedProviderJob(JSON.parse(row.plan) as CompiledRequest);
  }
  /**
   * amcp_write's gateway written inside arguments (R2.5 field fix, call shape, the lead's decision of 2026-11-19; the rule is
   * liftedGateway's): read as the call's gateway before anything reads the call, so that the read-only refusal's next call, the group
   * check, the review and every later call that prepares it again see the canonical shape. What a gateway at the top level meets
   * before it reaches reviewed is met here: a provider this deployment does not offer (callOnce), and the near-miss action name
   * beside it (actionAliasWarnings). Only prepare and inspect take arguments.
   */
  private liftedWriteGateway(tool: string, requestId: string, input: JsonObject): JsonObject {
    const lifted =
      input.action === 'prepare' || input.action === 'inspect'
        ? liftedGateway(input, name => this.registry.tools.has(name))
        : undefined;
    if (!lifted) return input;
    // The warning comes first: a provider this deployment does not offer is refused, and the refusal keeps the finding that the gateway was
    // read where it stood (round 2, S4-6).
    this.noteArgumentWarning(requestId, gatewayMovedWarning('arguments.gateway', 'gateway', writeGatewaySite));
    assertGatewayOffered(lifted.gateway);
    for (const warning of this.actionAliasWarnings(tool, lifted)) this.noteArgumentWarning(requestId, warning);
    // The copy is the same call: a workflow's mark on it goes with it, as for a call that names a canonical action.
    if (this.nested.has(input)) this.nested.add(lifted);
    return lifted;
  }
  private async reviewed(input: JsonObject, actor: Actor): Promise<unknown> {
    // Who may change anything is decided before the payload is checked (MCP-09): a read-only deployment or a read-only
    // client learns that first, instead of after correcting arguments that could never run. Under the owner's
    // provider-job switch (RPT-06) a reader or a read-only deployment may still prepare and execute a report or export
    // job: a prepare is decided per compiled request (WriteReviewService.access) before any state is read, and an
    // execute here only when its retained review is a provider job.
    if (
      (input.action === 'prepare' || input.action === 'execute') &&
      !(
        this.policy.providerJobs === true &&
        (input.action === 'prepare' || this.providerJobReview(actor, input.review_id))
      )
    ) {
      if (!this.policy.allowWrites)
        throw readOnlyDeployment(
          input.action === 'prepare' &&
            typeof input.gateway === 'string' &&
            input.arguments &&
            typeof input.arguments === 'object' &&
            !Array.isArray(input.arguments)
            ? {next_call: reviewInspection(input.gateway, input.arguments)}
            : {},
        );
      if (actor.role === 'reader') throw connectorReadOnly(actor);
    }
    // A plan step's keys beside arguments are named for what they are, with where each goes, before the generic refusal of a
    // parameter this tool does not take (R2.5 field fix, call shape, 2026-11-19).
    const planStep = misplacedStepKeys(input);
    if (planStep) throw planStep;
    for (const key of Object.keys(input))
      if (!Object.hasOwn(writeTool.inputSchema.properties, key))
        throw new MirrorError('INVALID_ARGUMENT', 'Unknown write-tool parameter.', {parameter: key});
    // Media reviews carry no provider contract, but a wrong form is refused on every route alike.
    evidenceForm(input.evidence);
    if (
      input.action === 'execute' &&
      typeof input.review_id === 'string' &&
      this.store.db
        .prepare('SELECT 1 FROM documents WHERE tenant_id=? AND kind=? AND id=?')
        .get(actor.tenantId, 'media_review', input.review_id)
    ) {
      if (
        input.gateway !== undefined ||
        input.arguments !== undefined ||
        input.connection_id !== undefined ||
        input.spend_change_confirmed !== undefined
      )
        throw new MirrorError('INVALID_ARGUMENT', 'Media execution uses only its frozen review and confirmation.');
      return this.media_(
        await duringGroupPart(
          (details, connectionId) => this.renewOwnership(actor, details, connectionId),
          () => this.media().call(input, actor),
        ),
      );
    }
    // One approval for a list longer than one native call takes: parts of 25, each an ordinary review (owner item 4).
    const groups = this.writeGroups();
    if (input.action === 'execute' && groups.group(actor, input.review_id))
      return groups.execute(input, actor, this.origin(input));
    // A write its provider builds from state it reads (Google Ads' copy of product trees, r25-fr-listings): the group is built and prepared here,
    // and executed as any group is.
    // "Set field F to V on these entities" (r25-bulk-edits): any provider with a table; tried before the provider's own build (Google's is taken by listing groups).
    if ((input.action === 'prepare' || input.action === 'inspect') && isBulkSet(input))
      return this.bulkBuild(input, actor, groups);
    const build = typeof input.gateway === 'string' ? providerHooks(input.gateway)?.writes?.build : undefined;
    if ((input.action === 'prepare' || input.action === 'inspect') && build?.claims(input))
      return this.groupBuild(input, actor, groups, build);
    // The request as sent first: a family whose own limit is larger takes it whole. Only a refusal of the 25-record
    // limit itself turns it into a group.
    if (input.action === 'prepare' && !this.ungrouped.has(input) && needsGroup(input.gateway, input.arguments)) {
      this.ungrouped.add(input);
      try {
        return await this.reviewed(input, actor);
      } catch (e) {
        if (groupLimitRefusal(e)) return groups.prepare(input, actor, this.origin(input));
        throw e;
      } finally {
        this.ungrouped.delete(input);
      }
    }
    if (
      input.action === 'prepare' &&
      typeof input.gateway === 'string' &&
      input.arguments &&
      typeof input.arguments === 'object' &&
      !Array.isArray(input.arguments)
    ) {
      const args = input.arguments;
      this.registry.validate(input.gateway, args, this.options);
      if (input.gateway === 'amcp_native_action' && args.operation === 'platform_media_upload')
        return this.media_(
          mediaNext(await this.media().call(workflowMediaInput(args.arguments, input.connection_id), actor)),
        );
      if (this.registry.tools.get(input.gateway)?.mode !== 'delegated') {
        const plan = this.compiler.compile(input.gateway, args, this.options),
          media = nativeMediaInput(plan, this.connectionId(args, input.connection_id));
        if (media) return this.media_(mediaNext(await this.media().call(media, actor)));
      }
    }
    // A caller that does not choose receives the compact form on every path; evidence "full" returns the whole (r25-compact-prepare).
    const run = () =>
      new WriteReviewService(
        this.registry,
        this.compiler,
        this.store,
        this.transport,
        this.credentials,
        this.options,
        this.policy,
        this.delegatedCompiler,
      ).call(input, actor, this.origin(input));
    // A single review lasts as long as a group part (30 minutes, owner 2026-12-07), so its execute renews a lapsed ownership observation of this login
    // the way a group part does (read-only; the state is still read again and any change refuses, src/review-window.ts).
    return (await (input.action === 'execute'
      ? duringGroupPart((details, connectionId) => this.renewOwnership(actor, details, connectionId), run)
      : run())) as JsonObject;
  }
  /**
   * What a native read leaves out that its provider names from the login itself (`ResourceBindingHooks.resolve`; TikTok's Business
   * Center of a catalog read, r25-tiktok-bc-auto, owner 2026-12-01). `plan` is completed in place, before ScopeGuard checks it. Each
   * read the provider makes must be a read-only GET: ScopeGuard authorizes it before the login's token is fetched, and the actor, the
   * login and its credentials are checked around it as for every page of a native read. Undefined (no promise: nothing is awaited) for a
   * provider that names nothing of the kind.
   */
  private found(
    plan: CompiledRequest,
    input: JsonObject,
    actor: Actor,
    connection: Connection,
  ): Promise<JsonObject | undefined> | undefined {
    const resolve = providerHooks(plan.gateway)?.resourceBindings?.resolve;
    if (!resolve) return undefined;
    const scope = new ScopeGuard(this.registry, this.store);
    let credentials: Credentials | undefined;
    return resolve(plan, {
      open: () => async request => {
        if (!request.readOnly || request.method !== 'GET')
          throw new MirrorError(
            'STATE_READ_UNSAFE',
            'The read of an automatic resource must be a read-only GET.',
            {},
            500,
          );
        const current = this.store.resolveConnection(actor, request.gateway, request.accountId, connection.id);
        scope.authorize(request, current);
        credentials ??= await this.credentials.get(current);
        const access = nativeAuthority(this.store, this.registry, actor, request, current, credentials),
          result = await this.transport.request(request, access(), credentials, undefined, {beforeAttempt: access});
        access();
        return result;
      },
      // A parameter of the call, or (`payload.<field>`) one field of the payload the caller sent: a preview's identity (r25-auto-tiktok).
      callWith: (field, value) => ({tool: plan.gateway, arguments: argumentsWith(input, field, value)}),
      // The connection was resolved for this actor above: a member limited to one client sees that client's accounts, not the login's.
      visible: () => connection.accounts,
      // What this login's stored attachments hold for the request's account, as this actor sees it (r25-auto-tiktok).
      attached: (kind, options) =>
        plan.accountId
          ? attachedCandidates(this.store, actor, {
              connection_id: connection.id,
              account_id: String(plan.accountId),
              kind,
              ...options,
            })
          : {candidates: [], state: 'unread'},
    });
  }
  /**
   * What a native read of a delegated call leaves out that its provider's own record settles (`AutomaticHooks.completeRead`; Reddit's business_id,
   * r25-g58-live-fixes). Runs before the call is compiled, never for a dry run (it sends nothing). The hook reads through `read`: a read-only GET,
   * authorized by ScopeGuard before the login's token is fetched, with the actor, grants and login checked as for every page of a native read, and what
   * its page names is learned by the guard as from a native read (so the read that finds the value is also the ownership observation).
   */
  private completedRead(
    gateway: string,
    call: JsonObject,
    actor: Actor,
  ): Promise<{arguments: JsonObject; found?: JsonObject} | undefined> {
    const complete = providerHooks(gateway)?.automatic?.completeRead,
      native = call.arguments as JsonObject;
    if (!complete || native.dry_run === true) return Promise.resolve(undefined);
    const connectionId = (native.connection_id ?? native.connectionId) as string | undefined,
      scope = new ScopeGuard(this.registry, this.store);
    let credentials: Credentials | undefined;
    return complete(call, {
      compile: input => this.delegatedCompiler.compile(gateway, input),
      visible: () => {
        try {
          return this.store.resolveConnection(actor, gateway, undefined, connectionId).accounts;
        } catch (e) {
          if (e instanceof MirrorError) return [];
          throw e;
        }
      },
      read: async request => {
        if (!request.readOnly || request.method !== 'GET')
          throw new MirrorError(
            'STATE_READ_UNSAFE',
            'The read of an automatic resource must be a read-only GET.',
            {},
            500,
          );
        const current = this.store.resolveConnection(actor, request.gateway, request.accountId, connectionId);
        scope.authorize(request, current);
        credentials ??= await this.credentials.get(current);
        const access = nativeAuthority(this.store, this.registry, actor, request, current, credentials),
          result = await this.transport.request(request, access(), credentials, undefined, {beforeAttempt: access});
        access();
        scope.observe(request, current, result.data);
        return result;
      },
    });
  }
  /**
   * The response controls of a native read. Under the v2 contract profile (V2-MCP-06) a read of a gateway that compiles its own
   * controls is compact when it is a list, unless the call says compact:false, and its rows are found by shape, so result_fields
   * and max_items work on every paging gateway, Google Ads included. Only the client's own call is shaped: the reads a workflow
   * makes while serving it (a report's collection, a preflight, a campaign step) keep the response the provider gave, as do the
   * delegated gateways and everything under legacy.
   */
  private v2Controls(plan: CompiledRequest, input: JsonObject): ResponseControls | undefined {
    const controls = plan.responseControls;
    if (
      currentContractProfile() !== 'v2' ||
      !isClientCall(input) ||
      this.registry.tools.get(plan.gateway)?.mode === 'delegated'
    )
      return controls;
    const compact = input.compact === true ? true : input.compact === false ? false : 'lists';
    return {...controls, compact, shape: 'structural'};
  }
  /** `review` is the gateway input as the caller sent it, when `input` is only its nested arguments (delegated tools). */
  async runPlan(
    plan: CompiledRequest,
    input: JsonObject,
    actor: Actor,
    requestId: string = randomUUID(),
    review?: JsonObject,
    // What the provider's completeRead found before the call was compiled (Reddit's business; r25-g58-live-fixes).
    foundEarlier?: JsonObject,
  ): Promise<unknown> {
    assertProviderActionAvailable(plan);
    assertNotPersonalDataRead(plan);
    // Checked before any request: result_ids reads an account list, whose path establishes ownership (Snapchat S3).
    // The providers' steps of a native read are src/provider-workflows.ts's, at the points where this read named them.
    const wantedIds = nativeReadSteps.wanted(plan, input);
    if (input.connection_id && input.connectionId && input.connection_id !== input.connectionId)
      throw new MirrorError(
        'CONFLICTING_PARAMETER',
        'Connection ID aliases must identify the same connection.',
        {},
        403,
      );
    plan = applyExecutionRisk(plan);
    // Each provider's request checks: Google's draft generation, DV360's targeting search, Snapchat's by-ID reads, X's
    // audience estimate (one complete read with its deadline), Business Profile's place-action discovery.
    plan = nativeReadSteps.prepare(plan, input);
    // ARC-04 stage F: an asynchronous report job's read refuses arguments it does not take (src/report-jobs.ts).
    const job = reportJob(plan.gateway);
    if (job?.admit) plan = job.admit(plan, input);
    nativeReadSteps.admitted(plan, input);
    if (input.dry_run === true || (!plan.readOnly && input.dry_run !== false)) {
      // Access limited to a client access set prepares nothing for an account outside it, not even a dry run (SEC-08).
      if (actor.accessSetId !== undefined && plan.accountId)
        this.store.resolveConnection(actor, plan.gateway, plan.accountId, input.connection_id ?? input.connectionId);
      // The caller's own value of a secret-like field is `[secret]` in the request it is shown (S3-2); the audit row below is redacted by name.
      const result = {
        success: true,
        dry_run: true,
        action: plan.action,
        request: withoutSecretValues(plan),
        executed: false,
        // What the provider's own checks found in the request it does not send (Google Ads: the query's local findings).
        ...nativeReadSteps.previewed(plan),
      };
      this.store.appendAudit(actor.tenantId, requestId, {
        event: 'preview',
        ...accessSetAudit(actor),
        request: plan,
        outcome: 'not_executed',
      });
      return result;
    }
    // A native gateway never writes, so a write with dry_run:false is refused first, with the call that reviews it
    // (MCP-09). The execution checks below were written for a review and named one that does not exist here.
    if (!plan.readOnly) {
      const next_call = reviewInspection(plan.gateway, review ?? input);
      if (!this.policy.allowWrites) throw readOnlyDeployment({next_call});
      if (actor.role === 'reader') throw connectorReadOnly(actor);
      throw new MirrorError('WRITE_REVIEW_REQUIRED', 'Use amcp_write prepare and execute for a reviewed mutation.', {
        next_call,
      });
    }
    authorizeExecution(actor, plan, input, this.policy);
    const connection = this.store.resolveConnection(
      actor,
      plan.gateway,
      plan.accountId,
      input.connection_id ?? input.connectionId,
    );
    // A read that names no account on a login of several: the refusal names the read that lists them (r25-fr-meta-reads A6).
    if (!plan.accountId && connection.accounts.length !== 1)
      throw new MirrorError('ACCOUNT_REQUIRED', 'Specify an account_id for this connection.', {
        gateway: plan.gateway,
        next_call: accountListCall(plan.gateway),
      });
    // What the read leaves out and its provider names from the login itself (TikTok's Business Center of a catalog read) is found before
    // anything checks the read, and the answer says so (r25-tiktok-bc-auto, owner 2026-12-01). A dry run above sent nothing.
    const finding = this.found(plan, input, actor, connection),
      found = (finding ? await finding : undefined) ?? foundEarlier,
      scope = new ScopeGuard(this.registry, this.store),
      scopedId = scope.authorize(plan, connection);
    plan = nativeReadSteps.scoped(plan, scopedId);
    const credentials = await this.credentials.get(connection);
    this.store.appendAudit(actor.tenantId, requestId, {
      event: 'request_started',
      actor: actor.userId,
      ...accessSetAudit(actor),
      request: plan,
    });
    try {
      // The properties a provider's answers carry that the pinned schema of their route does not declare, over every page.
      const drifts: VendorSchemaDrift[] = [];
      // A report job's read keeps its login from the first request to the last (Criteo, TikTok and X).
      const reportAccess = (p: CompiledRequest) => {
        if (reportJob(p.gateway)?.sameLogin?.(p)) {
          this.store.assertActorActive(actor);
          if (!sameLogin(credentials, this.store.credentials(actor.tenantId, connection.id)))
            throw new MirrorError(
              'CONNECTION_AUTHORITY_CHANGED',
              'The selected login changed during report retrieval.',
              {},
              409,
            );
        }
      };
      const fetchPage = async (p: CompiledRequest) => {
        const current = this.store.resolveConnection(actor, p.gateway, p.accountId, connection.id);
        scope.authorize(p, current);
        reportAccess(p);
        const access = nativeAuthority(this.store, this.registry, actor, p, current, credentials, () =>
          reportAccess(p),
        );
        const result = await this.transport.request(p, access(), credentials, undefined, {beforeAttempt: access}),
          {data, status} = result;
        access();
        const active = this.store.resolveConnection(actor, p.gateway, p.accountId, current.id);
        const activeAccount = scope.authorize(p, active);
        reportAccess(p);
        nativeReadSteps.received(p, data, status, activeAccount);
        // A read tolerates what its provider added to a response and reports it; any other deviation from the pinned
        // schema is refused (r25-hotfix, 5.8b of the live checks of 2026-11-15). Reviewed writes keep the strict check.
        const drift = this.delegatedCompiler.validateReadResponse(p, data, status);
        if (drift) drifts.push(drift);
        // The providers' response contracts, and the data a provider's read returns instead of the page (Reddit's
        // account history without people, PRV-07; Business Profile's place actions).
        const provided = nativeReadSteps.page(p, result, {
          accounts: active.accounts,
          owns: (account, resource) => this.store.ownsResource(active, account, resource),
        });
        if (provided) {
          // A page whose answer holds ownership evidence the projection kept (Reddit's product feeds) is observed as projected.
          if (provided.observe) scope.observe(p, active, provided.data);
          return provided.data;
        }
        // ARC-04 stage F: a page of an asynchronous report job's read is the job's (src/report-jobs.ts): its status or
        // result with what it retains, before the scope observes the page, or a downloaded report after it does.
        const pageJob = reportJob(p.gateway),
          page: ReportJobPage | undefined = pageJob && {
            store: this.store,
            actor,
            connection: active,
            credentials,
            result,
            authorize: (q, c) => new ScopeGuard(this.registry, this.store).authorize(q, c),
            authority: (q, c, before) => nativeAuthority(this.store, this.registry, actor, q, c, credentials, before),
            request: (q, authority) =>
              this.transport.request(q, authority(), credentials, undefined, {beforeAttempt: authority}),
            fetcher: this.mediaFetcher === fetch ? undefined : this.mediaFetcher,
          };
        const jobData = page && pageJob!.page?.(p, page);
        if (jobData) return jobData;
        scope.observe(p, active, data);
        const downloaded = page && pageJob!.observed?.(p, data, page);
        if (downloaded) return downloaded;
        // PRV-05: an MCP caller receives 64-bit integers exactly; every check above saw the provider's JSON numbers.
        return exactIntegerScope.getStore()?.active ? (result.exactData ?? data) : data;
      };
      // A report job's read runs as its job reads it (TikTok and Criteo: an output fenced by two status reads; Meta:
      // bounded result pages). A job answers only its own gateway's reads, so at most one runner applies to a plan:
      // a read its provider runs before any job (X's audience estimate), the job's, then one its provider runs when
      // no job does (Business Profile's place actions, DV360's targeting search).
      const first = nativeReadSteps.first(plan, fetchPage),
        jobRead = first ? undefined : job?.read?.(plan, fetchPage, input),
        own = first || jobRead ? undefined : nativeReadSteps.own(plan, fetchPage, input, connection.id);
      const result = first
        ? await first
        : jobRead
          ? await jobRead
          : own
            ? await own
            : wantedIds || input.aggregate_pages || input.paginate || input.allPages
              ? await paginate(plan, fetchPage, Number(input.max_pages ?? 25))
              : {data: await fetchPage(plan), pages: 1, truncated: false};
      // A capped aggregation continues from the first page it did not read (MCP-04), never from a merged page's cursor.
      const continuation = 'continuation' in result ? result.continuation : undefined;
      if ('continuation' in result) delete result.continuation;
      const delegated = this.registry.tools.get(plan.gateway)?.mode === 'delegated',
        nextCall = continuation
          ? nextPageCall(plan, continuation, input, result.data, {
              delegated,
              sameParameter: delegated ? (a, n) => delegatedParameterMatches(plan.gateway, a, n) : undefined,
              compile: call => {
                this.registry.validate(plan.gateway, call, this.options);
                // The request as this read sent it: a provider's request checks may rewrite it (Meta's activity read adds its fields,
                // page size and window), and the continuation is compared with the request that was sent, not with the call as typed.
                return delegated
                  ? this.delegatedCompiler.compile(plan.gateway, call)
                  : nativeReadSteps.prepare(this.compiler.compile(plan.gateway, call, this.options), call);
              },
            })
          : undefined,
        compileCall = (call: JsonObject) => {
          this.registry.validate(plan.gateway, call, this.options);
          return this.compiler.compile(plan.gateway, call, this.options);
        },
        legacyLimit = nativeReadSteps.disclosed(plan, result.data, input, compileCall),
        // Where a read's real settings live, when the read cannot show them (r25-restate-first, theme D).
        steered = nativeReadSteps.steered(plan, result.data, input, compileCall);
      const kept = wantedIds ? nativeReadSteps.keep(result.data, wantedIds, result.pages, result.truncated) : undefined;
      if (kept) result.data = kept.data;
      const nativeCsv = plan.tiktokReportRead?.kind === 'download' ? (result.data as JsonObject) : undefined;
      const projected = projectResponse(
        nativeCsv ? {data: nativeCsv.data} : result.data,
        this.v2Controls(plan, input),
        plan.gateway,
      );
      if (nativeCsv) {
        const rows = (projected.data as JsonObject).data;
        projected.data = {
          data: rows,
          report: {
            ...nativeCsv.report,
            source_complete: nativeCsv.report.complete,
            source_rows: nativeCsv.report.rows,
            returned_rows: rows.length,
            complete: !projected.truncated,
            projection: {
              fields: plan.responseControls?.fields ?? null,
              empty_values_omitted: plan.responseControls?.compact === true,
              rows_omitted: projected.truncated,
            },
          },
        };
      }
      const generation = nativeReadSteps.produced(plan, result.data);
      // Secrets in provider URLs (paging links, permalinks) never reach the caller; other provider text stays verbatim.
      const scrubbed = redactUrlSecrets(
        projected.data,
        new Set([...signedLinkFields, ...(providerHooks(plan.gateway)?.signedLinkFields?.(plan) ?? [])]),
      );
      const outcome = {
        success: true,
        action: plan.action,
        dry_run: false,
        ...result,
        data: scrubbed.value,
        ...(scrubbed.redacted ? {url_secrets_redacted: scrubbed.redacted} : {}),
        ...(found ? {found_automatically: found} : {}),
        // The request checks' warnings (an unlisted report name TikTok judges itself, Apple's extension note) reach a live read as a dry run shows them.
        ...(plan.checkWarnings?.length ? {warnings: plan.checkWarnings} : {}),
        // Names and places, never values: this is under data, which the envelope labels untrusted, and the audit keeps it.
        ...(drifts.length ? {vendor_schema_drift: mergeVendorDrift(drifts)} : {}),
        ...(generation ? {generation} : {}),
        ...(steered ?? {}),
        truncated: result.truncated || projected.truncated,
        ...(projected.truncated ? {response_truncated: true} : {}),
        ...(kept ? {result_ids: kept.summary} : {}),
        ...(continuation
          ? nextCall
            ? {next_call: nextCall}
            : {
                next_call: null,
                continuation_unavailable:
                  'The next page cannot be requested through this tool. The collection is partial: narrow the read or raise max_pages.',
              }
          : {}),
        ...(legacyLimit && !continuation ? legacyLimit : {}),
      };
      this.store.appendAudit(actor.tenantId, requestId, {
        event: 'request_completed',
        ...accessSetAudit(actor),
        request: plan,
        outcome:
          (plan.reportDownload && plan.xReportRead) || plan.tiktokReportRead?.kind === 'download'
            ? {success: true, action: plan.action, report: (result.data as JsonObject).report, rows_omitted: true}
            : auditedRead(outcome),
      });
      return outcome;
    } catch (e) {
      e = nativeReadSteps.safeError(plan, e);
      this.store.appendAudit(actor.tenantId, requestId, {
        event: 'request_failed',
        ...accessSetAudit(actor),
        request: plan,
        error:
          e instanceof MirrorError ? {code: e.code, message: e.message, details: e.details} : {code: 'INTERNAL_ERROR'},
      });
      throw e;
    }
  }
  private async delegated(
    gateway: string,
    operation: string,
    args: JsonObject,
    actor: Actor,
    requestId: string,
  ): Promise<unknown> {
    // A provider workflow answers its tool's operation at its stage among these steps (src/provider-workflows.ts):
    // before the connection disconnect and diagnostics (WooCommerce's store listing, Adjust's reporting, GA4's, Search
    // Console's and Business Profile's sync), after them (Meta's Ad Library and existing posts), or after the Drive
    // inspection and the platform upload (Tag Manager's diagnostics).
    const workflow = (stage: DispatchStage) => {
      const answer = providerWorkflow(stage, gateway, operation, args.action);
      return answer && (() => answer.run(this.workflowContext(), {gateway, operation, args, actor, requestId}));
    };
    const beforeConnection = workflow('before_connection');
    if (beforeConnection) return beforeConnection();
    if (connectionDisconnectKind(gateway, operation, args.action))
      return connectionDisconnect(this.store, gateway, operation, args, actor);
    if (connectionDiagnosticKind(gateway, operation, args.action))
      return connectionDiagnostics(this.store, gateway, operation, args, actor, this.policy.allowWrites);
    const afterConnection = workflow('after_connection');
    if (afterConnection) return afterConnection();
    if (gateway === 'amcp_native_action' && operation === 'inspect_google_drive_media') {
      this.store.assertActorActive(actor);
      return inspectDrive(args.link, this.mediaFetcher, actor.tenantId);
    }
    if (gateway === 'amcp_native_action' && operation === 'platform_media_upload') {
      if (args.action === 'FINALIZE_UPLOAD_SESSION') {
        if (
          Object.keys(args).some(
            k => !['action', 'upload_session_id', 'idempotency_key', 'confirmed', 'dry_run'].includes(k),
          )
        )
          throw new MirrorError('INVALID_ARGUMENT', 'Finalize uses only the frozen review.');
        if (args.dry_run !== false)
          return {
            dry_run: true,
            executed: false,
            next_call: {
              tool: 'amcp_write',
              arguments: {
                action: 'execute',
                review_id: args.upload_session_id,
                idempotency_key: args.idempotency_key,
                confirmed: true,
              },
            },
          };
        return this.media().call(
          {
            action: 'execute',
            review_id: args.upload_session_id,
            idempotency_key: args.idempotency_key,
            confirmed: args.confirmed,
          },
          actor,
        );
      }
      const media = workflowMediaInput(args);
      return args.dry_run === false ? mediaNext(await this.nativeUpload(media, actor)) : mediaPreview(media);
    }
    const afterMedia = workflow('after_media');
    if (afterMedia) return afterMedia();
    if (this.delegatedCompiler.isNativeOperation(gateway, operation)) {
      // What the call leaves out that the provider's own record settles (Reddit's business_id) is found before the call is compiled.
      const completed = await this.completedRead(gateway, {operation, arguments: args}, actor),
        call = completed?.arguments ?? {operation, arguments: args};
      return this.runPlan(
        this.delegatedCompiler.compile(gateway, call),
        call.arguments as JsonObject,
        actor,
        requestId,
        call,
        completed?.found,
      );
    }
    if (gateway === 'amcp_native_action' && reportingOperations.has(operation))
      return new ReportingService(this.store).handle(operation, args, actor);
    if (['get_workspace_context', 'list_accounts', 'list_workspace_assets'].includes(operation)) {
      // A captured option AMCP does not implement is refused by name instead of being ignored (MCP-10).
      if (contextOperation(gateway, operation)) checkContextOptions(this.registry, operation, args);
      const connections = this.store.connectionsFor(actor).filter(c => c.enabled);
      if (operation === 'get_workspace_context')
        return {
          workspace: {id: actor.tenantId},
          actor: {id: actor.userId, role: actor.role},
          // Access limited to a client access set says so, with its name (SEC-08); the connections below are narrowed.
          ...(actor.accessSetId !== undefined ? {access_set: accessSetView(this.store, actor)} : {}),
          connections: connections.map(c => ({
            id: c.id,
            platform: c.gateway,
            accounts: c.accounts,
            write_accounts: c.writeAccounts ?? [],
            is_default: c.isDefault === true,
          })),
          live_writes_enabled: this.policy.allowWrites,
        };
      if (operation === 'list_accounts') {
        // Report destinations and media sources are not advertising accounts: they are listed only when their platform
        // is asked for (CON-05). A platform name selects the one gateway it stands for (src/context-operations.ts,
        // r25-field2-access B5): the label a row carries, that without its suffix or the provider's own ID, never the
        // prefix of a gateway; a name that stands for none selects nothing.
        const platform = !args.platform
          ? undefined
          : (accountPlatformGateways(this.registry).get(String(args.platform)) ?? '');
        return connections
          .filter(c => (platform !== undefined ? c.gateway === platform : accountKind(c.gateway) !== 'destination'))
          .flatMap(c =>
            c.accounts.map(id => {
              // One resolver (CON-05): the last live read, then the login's cached discovery listing, then nothing;
              // never the connection's label (Snapchat S8).
              const meta = resolveAccountMetadata(this.store, actor.tenantId, c, id),
                live = meta.source === 'live_account_read';
              return {
                id,
                platform: c.gateway,
                connection_id: c.id,
                name: meta.name,
                connection_label: c.label,
                source: 'configured_binding',
                kind: meta.kind,
                currency: meta.currency,
                timezone: meta.timezone,
                metadata: accountMetadataView(meta),
                ...((!live || meta.stale) && readinessContract(c.gateway)
                  ? {
                      // check saves a readiness record and, live, the account's metadata: said with it (MCP-09).
                      next_call: withEffects({
                        tool: 'amcp_workspace',
                        arguments: {action: 'check', connection_id: c.id, account_id: id, live: true},
                      }),
                    }
                  : {}),
                write_enabled:
                  this.policy.allowWrites && actor.role !== 'reader' && c.writeAccounts?.includes(id) === true,
                is_default: c.isDefault === true,
              };
            }),
          );
      }
      // A client access set lists only the assets of accounts it reaches (SEC-08); other access lists them all, as before.
      return assetsWithinAccess(this.store, actor, this.store.documents(actor.tenantId, 'workspace_asset'));
    }
    // Under a client access set only the set's own jobs are found by ID (SEC-08); elsewhere any job, as before.
    if (operation === 'get_creative_generation_job') return this.store.jobFor(actor, String(args.job_id));
    if (gateway === 'amcp_native_action')
      return new WorkflowEngine({
        registry: this.registry,
        store: this.store,
        runNative: async (g, input, a) => this.runPlan(this.compiler.compile(g, input, this.options), input, a),
      }).handle(operation, args, actor);
    throw new MirrorError(
      'WORKFLOW_ADAPTER_REQUIRED',
      'This captured workflow still requires its independent implementation.',
      {gateway, operation},
    );
  }
}
