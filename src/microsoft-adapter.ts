import type {CatalogHooks, ProviderHooks, RefreshRequest, ScopeContext, WireHeaders} from './provider-adapter.js';
import type {Catalog, CompiledRequest, Connection, JsonObject, ToolDefinition} from './types.js';
import {readRole, type ReviewVolatile} from './review-state-core.js';
import type {Store} from './store.js';
import {MirrorError} from './errors.js';
import {
  assertMicrosoftWrite,
  compileMicrosoft,
  microsoftActions,
  microsoftCustomer,
  microsoftCustomerOrigin,
  microsoftContracts,
  microsoftGateway,
  microsoftGeoLocationsContract,
  microsoftRead,
  microsoftReference,
  microsoftScope,
  microsoftTool,
  validateMicrosoftResponse,
} from './microsoft-native.js';
import type {TransportResult} from './transport.js';
import {microsoftReportKey} from './microsoft-report-download.js';
import {assertAccountsVisible, assertCustomerCovered} from './microsoft-customer-scope.js';
// Writes and campaigns (wave 4c).
import {buildMicrosoftSearchRecipe, microsoftSearchContext, microsoftSearchRecipe} from './microsoft-search-recipe.js';
import {microsoftActivationGates, microsoftActivationSteps} from './microsoft-recipe-activation.js';
import {recordedWriteGrant} from './provider-grants.js';
import {fail} from './write-common.js';
import {microsoftLocationsUnpinned} from './microsoft-location-pin.js';
import {nameCandidates, searchTerm} from './name-candidates.js';
// Wave 4c round 6 (w4c-arc6-tables): its wire contract, the pinned WSDL type model.
import {microsoftWireContract} from './microsoft-wire-contract.js';
import {noPreviewRoute} from './ad-preview-kit.js';
import {microsoftAccountState} from './microsoft-account-state.js';
import {microsoftBulk} from './microsoft-bulk-edits.js';
import {microsoftNameLookup} from './microsoft-name-lookup.js';
import {microsoftCriterionWrite} from './microsoft-campaign-criteria.js';
import {resolveMicrosoftParent} from './microsoft-parent-lookup.js';
import type {ProviderErrorClass, ProviderErrorContext, ProviderErrorInput} from './provider-error-taxonomy.js';

/**
 * Wave 4c (transport and catalog): Microsoft's part of the catalog registry (src/catalog.ts). Its tool and catalog are
 * AMCP's own contracts, outside the captured denominator; its help is those contracts, and amcp_tool_help takes only
 * its gateway and an operation name for it.
 */
const microsoftCatalog: CatalogHooks = Object.freeze({
  own: (): {tool: ToolDefinition; catalog: Catalog} => ({
    tool: microsoftTool,
    catalog: {
      gateway: microsoftGateway,
      mode: 'direct',
      api_version: 'v13',
      reported_total: null,
      captured: 0,
      complete: false,
      denominator_kind: 'LIST_ACTIONS',
      actions: microsoftActions,
      gaps: ['Independent extension; not part of the captured AMCP denominator.'],
    },
  }),
  helpArguments(input: JsonObject) {
    if (
      Object.keys(input).some(k => !['gateway', 'operation'].includes(k)) ||
      (input.operation !== undefined && typeof input.operation !== 'string')
    )
      throw new MirrorError('INVALID_ARGUMENT', 'Invalid Microsoft help arguments.');
  },
  // r25-toolhelp-enum: the frozen amcp_tool_help schema does not list this gateway, so its help is its own discovery.
  helpCall: (operation?: string) => ({
    tool: microsoftGateway,
    arguments:
      operation === undefined ? {action: 'LIST_ACTIONS'} : {action: 'DESCRIBE_ACTION', target_action: operation},
  }),
  help(input: JsonObject, tool: ToolDefinition, schema: () => JsonObject) {
    if (input.operation) {
      const action = microsoftActions.find(a => a.name === input.operation);
      if (!action)
        throw new MirrorError('UNKNOWN_OPERATION', 'Unknown Microsoft operation. Use LIST_ACTIONS.', {
          field: 'operation',
          gateway: microsoftGateway,
          ...nameCandidates(
            input.operation,
            microsoftActions.map(a => a.name),
          ),
          list_call: {
            tool: microsoftGateway,
            arguments: {action: 'LIST_ACTIONS', search: searchTerm(input.operation)},
          },
        });
      return structuredClone(action);
    }
    return {
      ...structuredClone(tool.help),
      inputSchema: schema(),
      amcp_actions: microsoftActions.map(a => ({
        action: a.name,
        method: a.method,
        path: a.path,
        read_only: a.read_only,
      })),
    };
  },
});

/**
 * Microsoft's resource scope, after the account path: the mandatory CustomerAccountId header confines Campaign
 * Management resources, so a request in scope is one of its exact contracts for the selected account's customer; a
 * report poll also needs the report this account and connection submitted. Report scope is validated by the
 * compiler too, and a caller cannot override headers.
 */
function microsoftResourceScope(plan: CompiledRequest, connection: Connection, id: string, context: ScopeContext) {
  const {store} = context;
  microsoftCustomer(connection, id);
  // The location lookup's file URL read (CMP-03) has its own exact route; it is no gateway action.
  const contract =
    microsoftContracts.get(plan.action) ??
    (plan.action === microsoftGeoLocationsContract.name ? microsoftGeoLocationsContract : undefined);
  if (!contract || contract.path !== plan.path || contract.method !== plan.method)
    throw new MirrorError('RESOURCE_SCOPE_REQUIRED', 'Unqualified Microsoft request contract.', {}, 403);
  const body = plan.body as JsonObject;
  // R2.5 M6 part 2 (lead rule 1, 2026-12-08): a customer-wide answer or a list of accounts is judged against what the actor may see.
  const wide = microsoftContracts.get(plan.action);
  if (wide?.customerWide) assertCustomerCovered(connection, id, context);
  for (const field of wide?.accountList ?? []) assertAccountsVisible(connection, body[field], field);
  if (plan.action === 'PollGenerateReport') {
    let receipt: JsonObject | undefined;
    try {
      receipt = store.document(
        connection.tenantId,
        'microsoft_report',
        microsoftReportKey(connection.id, id, body.ReportRequestId),
      );
    } catch (e) {
      if (!(e instanceof MirrorError) || e.code !== 'NOT_FOUND') throw e;
    }
    const ownsReport =
      receipt?.connection_id === connection.id && receipt.account_id === id && receipt.expires_at > Date.now();
    if (!ownsReport && !store.ownsResource(connection, id, 'report/' + body.ReportRequestId))
      throw new MirrorError(
        'RESOURCE_SCOPE_REQUIRED',
        'Submit the Microsoft report using this account and connection before polling.',
        {},
        403,
      );
  }
  return true;
}
/** A submitted report is remembered for its poll, for a day; expired receipts are dropped. */
function observeMicrosoft(plan: CompiledRequest, connection: Connection, id: string, data: unknown, store: Store) {
  const d = data as JsonObject;
  if (plan.action !== 'SubmitGenerateReport' || typeof d?.ReportRequestId !== 'string') return;
  store.rememberResource(connection, id, 'report/' + d.ReportRequestId);
  // The kind's declared expiry (src/document-kinds.ts: expires_at reached), applied through the store layer by this,
  // its owner module, before it saves the next receipt.
  store.repo('microsoft_report', connection.tenantId).purgeExpired(Date.now());
  store.putDocument(connection.tenantId, 'microsoft_report', microsoftReportKey(connection.id, id, d.ReportRequestId), {
    connection_id: connection.id,
    account_id: id,
    request: (plan.body as JsonObject).ReportRequest,
    expires_at: Date.now() + 86400000,
  });
}

/**
 * Microsoft Advertising's provider hooks (ARC-01 phase B; registered in src/provider-hooks.ts). Read classification:
 * its contracts declare their reads (Get, Poll and Submit operations on their exact route), so they decide alone. The
 * account read is its own compiled GetAccount contract, whose response names the account under Account. On the wire,
 * every request carries the developer token and, but for the two discovery reads, the selected account and its
 * customer; a report submission is sent once.
 */
/**
 * The money names the owner's spending policy reads in Microsoft writes (writes.moneyFields, r25-mf-caps, review F6): an ad group's CpcBid
 * and a keyword's Bid set to null inherit the bid above them, so a null clears no bid cap. The amounts themselves are read by the generic
 * scan (the Amount of a CpcBid or Bid object).
 */
const microsoftMoneyFields = {bid: [] as string[], unsupported: [] as string[], inherits: ['cpc_bid', 'bid']};

/**
 * Operation error codes that Microsoft's operation error codes page (https://learn.microsoft.com/en-us/advertising/guides/operation-error-codes?view=bingads-13,
 * read 2026-12-07, first 100000 characters only, up to code 2923) describes as an invalid, missing or out-of-range value of the request:
 * 113 InvalidDateObject, 201 ApiInputValidationError, 203 NullParameter, 206 NullArrayArgument, 606 InvalidParameters, 609 ValueLessThanMinLimit,
 * 610 ValueGreaterThanMaxLimit, 700 RequiredElementMissing, 1101 InvalidCampaignName, 1106 InvalidDailyBudget, 1202 InvalidAdGroupName,
 * 1301 InvalidAdTitle, 1503 InvalidKeywordText, 1538 InvalidBidAmount, 2011 EndDateBeforeStartDate, 2040 InvalidCustomDateRange. The state, access and
 * eligibility codes of that page (105, 106, 109, 120 to 126, 478 and the pilot and account-type codes) are not here, and a body that also holds
 * a code outside this set is not read as a caller argument. The page's later ranges were not read.
 */
const microsoftInvalidValueCodes: ReadonlySet<string> = new Set(
  '113 201 203 206 606 609 610 700 1101 1106 1202 1301 1503 1538 2011 2040'.split(' '),
);
/**
 * Operation error codes that the same page (read 2026-12-08, first 100000 characters) describes as the account's own status refusing the operation: 1008
 * CampaignServiceInvalidAccountStatus, "The account status is not valid for the requested operation", and 2192, "The account may not be updated given its current
 * lifecycle status". Only a write is answered by them (r25-live63-fixes item 2). The page's 105 (InvalidCredentials, whose reasons include AccountInactive) is a credential
 * failure, 1126 (the existing status cannot move to the requested one) concerns the status change a request asks for, and 1472 (an account being linked or unlinked) is
 * neither: none of the three is read here. The page's later ranges were not read.
 */
const microsoftAccountStatusCodes: ReadonlySet<string> = new Set(['1008', '2192']);
/** Every operation error code of a fault body (bounded search, as hasCallRateExceeded reads it). */
function operationCodes(body: unknown, depth = 0): string[] {
  if (!body || typeof body !== 'object' || depth > 3) return [];
  if (Array.isArray(body)) return body.slice(0, 20).flatMap(v => operationCodes(v, depth + 1));
  const value = body as JsonObject,
    own = value.Code ?? value.code;
  return [
    ...(typeof own === 'number' || typeof own === 'string' ? [String(own)] : []),
    ...['Errors', 'OperationErrors', 'BatchErrors', 'PartialErrors', 'error', 'Detail', 'detail'].flatMap(key =>
      operationCodes(value[key], depth + 1),
    ),
  ];
}
/** Whether a fault body holds operation error 117 (bounded search; local, as importing microsoft-timezones here makes an import cycle). */
function hasCallRateExceeded(body: unknown, depth = 0): boolean {
  if (!body || typeof body !== 'object' || depth > 3) return false;
  if (Array.isArray(body)) return body.slice(0, 20).some(v => hasCallRateExceeded(v, depth + 1));
  const value = body as JsonObject;
  if (String(value.Code ?? value.code ?? '') === '117') return true;
  return ['Errors', 'OperationErrors', 'BatchErrors', 'PartialErrors', 'error', 'Detail', 'detail'].some(key =>
    hasCallRateExceeded(value[key], depth + 1),
  );
}

export const microsoftHooks: ProviderHooks = Object.freeze({
  gateway: microsoftGateway,
  previews: noPreviewRoute(
    'microsoft_ads',
    'Microsoft Advertising has no ad preview route in its API that AMCP can read.',
  ),
  // Wave 4c (transport and catalog): its requests are compiled from its own contracts, not the catalog compiler's.
  compile: Object.freeze({own: compileMicrosoft}),
  catalog: microsoftCatalog,
  // A token renewal asks again for its API scope, and for renewal itself (offline_access).
  refresh: Object.freeze({
    request: ({body}: RefreshRequest) => body.set('scope', microsoftScope + ' offline_access'),
  }),
  // Its contracts decide alone: the write contract, and a state read's response contract in place of the generic
  // success check; the contract is the target check, whatever a family supplies.
  checks: Object.freeze({
    contract: assertMicrosoftWrite,
    state: Object.freeze({
      contract: (read: CompiledRequest, result: TransportResult) => validateMicrosoftResponse(read, result, true),
      ownTarget: true as const,
      target: () => undefined,
    }),
  }),
  // A contract's result field is its state and what its verification read shows; the rest is its envelope.
  review: Object.freeze({
    // A campaign management entity's last modification (`LastModifiedTime`), beside the configuration of its records.
    volatile: Object.freeze(['last_modified_time']) as ReviewVolatile,
    snapshot(read: CompiledRequest, d: JsonObject) {
      const field = microsoftContracts.get(read.action)?.result;
      return field && Object.hasOwn(d, field) ? {[field]: d[field]} : d;
    },
    // The account a write is made in (`GetAccount`, the role `account`) is kept to its identity: its row carries a row
    // version, the user who last modified it and its financial status, which change without any edit (S3-3).
    identity: (read: CompiledRequest, d: JsonObject) =>
      readRole(read) === 'account' && d.Account && typeof d.Account === 'object' && !Array.isArray(d.Account)
        ? {Account: microsoftAccountState(d.Account)}
        : undefined,
    observed: (plan: CompiledRequest, data: JsonObject) => data[microsoftContracts.get(plan.action)!.result]?.[0],
  }),
  scope: Object.freeze({resource: microsoftResourceScope, observe: observeMicrosoft}),
  reads: Object.freeze({readOnly: microsoftRead}),
  accountRead: Object.freeze({
    plan: (_read: CompiledRequest, id: string) => compileMicrosoft({action: 'GetAccount', account_id: id}),
    account: (data: JsonObject) => data.Account,
  }),
  wire: Object.freeze({
    headers({plan, url, connection, credentials, headers}: WireHeaders) {
      if (!credentials.developerToken)
        throw new MirrorError('DEVELOPER_TOKEN_REQUIRED', 'Microsoft Advertising requires its own developer token.');
      headers.DeveloperToken = credentials.developerToken;
      if (plan.accountId) {
        headers.CustomerAccountId = plan.accountId;
        headers.CustomerId = microsoftCustomer(connection, plan.accountId);
      } else if (
        plan.action !== 'AMCP_MICROSOFT_DISCOVERY' ||
        ![
          microsoftCustomerOrigin + '/CustomerManagement/v13/User/Query',
          microsoftCustomerOrigin + '/CustomerManagement/v13/Accounts/Search',
        ].includes(url.href)
      )
        throw new MirrorError('ACCOUNT_REQUIRED', 'Microsoft requests require an explicit selected account.');
    },
    // Report submission creates a provider job: one attempt.
    singleAttempt: (plan: CompiledRequest) => plan.action === 'SubmitGenerateReport',
    // r25-error-paths item 3: operation error 117 (CallRateExceeded) in an ApiFaultDetail / AdApiFaultDetail is a throttle. Microsoft's "Handling
    // Service Errors and Exceptions" (learn.microsoft.com/advertising/guides/handle-service-errors-exceptions, read 2026-12-07): resubmit under
    // the limit after waiting 60 seconds. A read is retryable, a write never is, as for every provider.
    errors: Object.freeze({
      // The operation errors' numeric codes (Microsoft's "Handling Service Errors and Exceptions", read 2026-12-07), as rows (r25-g58-live-fixes).
      tokens: (body: unknown) =>
        operationCodes(body)
          .filter(code => /^\d{1,9}$/.test(code))
          .map(code => ({code: Number(code)})),
      request: (input: ProviderErrorInput) => {
        const codes = operationCodes(input.body);
        return codes.length > 0 && codes.every(code => microsoftInvalidValueCodes.has(code));
      },
      classify(input: ProviderErrorInput, {base}: ProviderErrorContext): ProviderErrorClass | undefined {
        if (hasCallRateExceeded(input.body))
          return {
            ...base,
            code: 'PLATFORM_RATE_LIMIT',
            layer: 'rate_limit',
            retryable: input.readOnly,
            retryAfterMs: Math.max(60000, input.retryAfterMs ?? 0),
            // Login-scoped: the page (handle-service-errors-exceptions, read 2026-12-07) does not say what the per-minute limit is per.
            cooldownScope: 'login',
            documented: true,
          };
        // The account's own status refuses a write (microsoftAccountStatusCodes); a throttle in the same fault came first, since waiting is what it asks for.
        if (!input.readOnly && operationCodes(input.body).some(code => microsoftAccountStatusCodes.has(code)))
          return {
            ...base,
            code: 'PROVIDER_ACCOUNT_NOT_WRITABLE',
            layer: 'account_state',
            retryable: false,
            documented: true,
          };
        return undefined;
      },
    }),
  }),
  // The campaign of a write's ad group, found from the account's own lists when campaign_id is not sent (r25-gate50-findings; src/microsoft-parent-lookup.ts).
  automatic: Object.freeze({resolve: resolveMicrosoftParent}),
  // Writes and campaigns (wave 4c): the guided Search recipe (CMP-03).
  campaign: Object.freeze({
    recipes: Object.freeze([
      Object.freeze({
        definition: microsoftSearchRecipe,
        build: buildMicrosoftSearchRecipe,
        context: microsoftSearchContext,
      }),
    ]),
    // A launch's campaign, ad group, keywords and ad activated in turn, gated on positive location criteria (P7).
    activation: Object.freeze({steps: microsoftActivationSteps, gates: microsoftActivationGates}),
    // A plan's preflight judges a pointer into a Microsoft predecessor's answer, /data/<result>/<i> (R2.5 r25-field3-refs, AMCP-02, F2-3).
    preflight: Object.freeze({reference: microsoftReference}),
    // recipe_lookup's locations, which the service answers from Microsoft's geographical locations file (CMP-03,
    // src/microsoft-locations.ts); refused while the file's request is not pinned (src/campaign-runner.ts).
    lookups: Object.freeze({microsoft_location: Object.freeze({unavailable: microsoftLocationsUnpinned})}),
  }),
  // Its review needs msads.manage, after the family's scope check (src/write-review.ts).
  writes: Object.freeze({
    // "Set field F to V on these entities" (src/bulk-edits.ts, r25-bulk-edits).
    bulk: microsoftBulk,
    writeGrant: microsoftWriteGrant,
    // A campaign or ad group create or rename whose name another holds is refused before it is sent (r25-name-uniqueness, 2026-12-04;
    // src/microsoft-name-lookup.ts cites the pages).
    nameLookup: microsoftNameLookup,
    // Deleting a location, radius, age, gender, device or day-time criterion removes a limit: it widens delivery and stops none
    // (r25-gate49-findings B2). The spend confirmation is the criteria family's own and is unchanged.
    widensOnDelete: (plan: CompiledRequest) => plan.method === 'DELETE' && microsoftCriterionWrite(plan),
    // The owner's spending policy: an ad group's CpcBid and a keyword's Bid set to null inherit the bid above them, they clear no cap.
    moneyFields: () => microsoftMoneyFields,
    // Batch errors can align with request items using null success slots: those top-level lists hold no error. The
    // exception is exact (src/write-outcome.ts); false or objects still fail.
    emptyErrors: (key: string, value: unknown) =>
      (key === 'PartialErrors' || key === 'NestedPartialErrors') &&
      Array.isArray(value) &&
      value.every(item => item === null),
  }),
  // Wave 4c round 6 (w4c-arc6-versions): a report submission, compiled as a read, is the reporting pipeline's provider
  // job (src/effect-class.ts).
  jobs: Object.freeze({
    submission: (plan: CompiledRequest) => plan.action === 'SubmitGenerateReport' && plan.method === 'POST',
  }),
  // Wave 4c round 6 (w4c-arc6-tables): its rows of the shared tables (src/provider-hooks.ts orders them). Its reporting
  // pipeline's job family and what it guarantees (src/provider-jobs.ts): the Overview's jobs, which no reviewed family
  // creates.
  jobFamilies: Object.freeze([
    Object.freeze({
      family: 'microsoft_reporting_pipeline',
      kind: 'report' as const,
      admission: 'The deployment-wide hourly bound per account (admitProviderJob).',
      lost_response:
        'Uncertain; the Overview never submits it again (PROVIDER_JOB_UNCERTAIN), and a new snapshot submits a new job.',
      retrieval: 'PollGenerateReport on the original ReportRequestId, a bounded ZIP and CSV.',
      pipeline: true as const,
    }),
  ]),
  // Its wire contract (src/wire-contracts.ts): the operation's request element of the pinned WSDL type model.
  wireContract: Object.freeze({model: microsoftWireContract}),
});

// Writes and campaigns (wave 4c): moved verbatim from WriteReviewService.access (src/write-review.ts).
/** The one grant registry (CON-03): msads.manage, recorded in its full or short form. */
function microsoftWriteGrant(connection: Connection): void {
  if (recordedWriteGrant(connection) === false)
    fail('INSUFFICIENT_SCOPE', 'Reconnect Microsoft Advertising with msads.manage permission.');
}
