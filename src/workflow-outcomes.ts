import type {JsonObject} from './types.js';
import {MirrorError, errorResult} from './errors.js';
import {workspaceWebsitePath} from './provider-workflows.js';

// What following a suggested call does (MCP-09) is declared in the leaf src/call-effects.ts, so a provider's module can
// label its calls without importing this module (and, through it, the providers' workspace workflows); its importers
// keep reading both functions here.
export {callEffects, withEffects} from './call-effects.js';

const campaignPlanActions = new Set([
  'create',
  'get',
  'prepare_next',
  'execute_next',
  'verify',
  'verify_plan',
  'cancel',
  'validate_provider',
  'preflight',
  'recover_step',
  'reconcile_step',
  'approval_summary',
  'approve',
  'run',
  'run_background',
  'create_from_recipe',
  'clone',
]);
const overviewReportActions = new Set(['run', 'get']);
/**
 * The website page that shows the record a first-party result names (MCP-09): an explicit table by tool and action, so
 * a link carries the ID its page loads. The generic `id` fallback sent exports, retries and cancels to the report page
 * with an export hash or a job ID, and media variants to the review page with a variant ID; both opened an error page.
 * A result whose record has no page gets no link.
 */
function handoffRecord(tool: string, action: unknown, data: JsonObject): string | undefined {
  const id = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 160 ? encodeURIComponent(v) : '');
  if (tool === 'amcp_campaign') {
    // A campaign plan: the page loads amcp_campaign get {id}.
    const plan = id(data.campaign_id) || (campaignPlanActions.has(String(action)) ? id(data.id) : '');
    return plan ? '/campaigns?id=' + plan : undefined;
  }
  if (tool === 'amcp_media') {
    // A media review: the page loads amcp_media recovery {review_id}. A variant is no review.
    if (action === 'variant' || data.record_kind === 'media_variant') return;
    const review = id(data.review_id);
    return review ? '/media?review_id=' + review : undefined;
  }
  if (tool === 'amcp_reporting') {
    if (['allocation_plan', 'search_exclusion_plan'].includes(data.record_kind)) {
      const plan = id(data.campaign_id) || id(data.id);
      return plan ? '/campaigns?id=' + plan : undefined;
    }
    const report = id(data.report_id) || id(data.id);
    return report ? '/reports?id=' + report : undefined;
  }
  if (tool === 'amcp_reporting_overview' && data.state) {
    // A report snapshot: the page loads amcp_reporting_overview get {id}. Exports, retries and cancels name it.
    const report = id(data.report_id) || (overviewReportActions.has(String(action)) ? id(data.id) : '');
    return report ? '/reporting-overview?report_id=' + report : undefined;
  }
}

/** The states of meta.workflow (MCP-07). */
export const outcomeStates = [
  'complete',
  'attention_required',
  'blocked',
  'running',
  'review_required',
  'deferred',
  'inspect',
] as const;
/**
 * The published schema of meta.workflow (MCP-07), declared in each AMCP tool's outputSchema. Additive: every property
 * but version, state and automatic_retry_of_mutation is optional, and other properties are allowed. `source_state`, the
 * state the outcome was derived from (any value, null included), is one of them and constrains nothing, so the
 * listing, which repeats this schema in six tools, does not spend bytes on it (V2-MCP-02).
 */
export const outcomeSchema = {
  type: 'object',
  properties: {
    version: {const: 1},
    state: {enum: [...outcomeStates]},
    automatic_retry_of_mutation: {const: false},
    website_path: {type: 'string'},
    next_call: {type: 'object'},
    poll_after_ms: {type: 'integer', minimum: 0},
  },
  required: ['version', 'state', 'automatic_retry_of_mutation'],
};
/** The tools that carry meta.workflow. */
export const workflowTools = [
  'amcp_campaign',
  'amcp_media',
  'amcp_reporting',
  'amcp_reporting_overview',
  'amcp_workspace',
  'amcp_write',
];
/**
 * How long a client waits before it polls a queued or running report snapshot or export: the interval the answers of
 * amcp_reporting_overview publish as `poll_after_ms` (MCP-01), and the tasks extension as its `pollIntervalMs`.
 */
export const reportPollAfterMs = 5000;
/**
 * The failure categories (src/report-errors.ts) of a report source that sending the same job again may end: the
 * platform's own data or the platform itself. The website's source card offers Retry for the same two, and for a login that
 * changed while the report ran. A connection or permission to put right, a request to narrow, a rate limit the worker waits
 * out and an internal failure are not helped by a repeat, so they are offered the step their own error words.
 */
const retryCategories: ReadonlySet<string> = new Set(['provider_data', 'provider']);
/**
 * What a client does next with the report snapshot `get` returned (V2-MCP-06), as fields of meta.workflow only: the
 * snapshot itself is what it was. A queued or running one names the same `get` the run named, and the interval to poll at.
 * A failed one names the step its error names: the job's own retry, to be approved by the person, where a retry can end the
 * failure (the job says it is retryable, and a source failed in a category above), and always the error's own words
 * (`next_action`: reconnect, correct the request, or why nothing helps), taken from the source's diagnostic, else from the
 * job's error as every refusal words it.
 */
function snapshotStep(data: JsonObject): JsonObject {
  const id = data.id;
  if (typeof id !== 'string' || !id || id.length > 160) return {};
  if (['queued', 'running'].includes(data.state))
    return {
      next_call: {tool: 'amcp_reporting_overview', arguments: {action: 'get', id, limit: 1}},
      poll_after_ms: reportPollAfterMs,
    };
  if (data.state !== 'failed') return {};
  const failures: JsonObject[] = (Array.isArray(data.sources) ? data.sources : [])
      .map((source: JsonObject) => source?.error)
      .filter((error: unknown): error is JsonObject => !!error && typeof error === 'object' && !Array.isArray(error)),
    jobError = data.job?.error,
    words =
      failures.find(error => typeof error.next_action === 'string' && error.next_action)?.next_action ??
      (typeof jobError?.code === 'string'
        ? errorResult(
            new MirrorError(
              jobError.code,
              typeof jobError.message === 'string' ? jobError.message : '',
              jobError.details && typeof jobError.details === 'object' ? jobError.details : {},
            ),
            '',
            0,
          ).error.next_action
        : undefined),
    retry =
      data.job?.retry_available === true &&
      typeof data.job_id === 'string' &&
      data.job_id.length > 0 &&
      data.job_id.length <= 160 &&
      failures.some(error => retryCategories.has(error.category) || error.code === 'CONNECTION_AUTHORITY_CHANGED');
  return {
    ...(retry
      ? {
          next_call: {
            tool: 'amcp_reporting_overview',
            arguments: {action: 'retry', id: data.job_id},
            add_after_user_approval: {confirmed: true},
          },
        }
      : {}),
    ...(words ? {next_action: words} : {}),
  };
}
/** Where to look first after an uncertain or failed single write: its own audit events, read locally (MCP-07). */
const writeHistory = (reviewId: unknown) =>
  typeof reviewId === 'string' && reviewId.length > 0 && reviewId.length <= 200
    ? {tool: 'amcp_workspace', arguments: {action: 'history', search: reviewId}}
    : undefined;
/**
 * amcp_write's outcome (MCP-07): inspect → inspect; prepare → review_required with the acknowledgements execute will
 * need; a sent mutation whose read-back is queued → running, with the verify call; a verified one → complete; one the
 * provider reported failed → attention_required. Never a retry of the mutation: execute is not suggested.
 */
function writeOutcomeState(data: JsonObject, action: unknown): JsonObject {
  const base = (state: (typeof outcomeStates)[number], source: unknown) => ({
    version: 1,
    state,
    source_state: source ?? null,
    automatic_retry_of_mutation: false,
  });
  if (action === 'inspect')
    return base('inspect', data.review_contract_supported === true ? 'contract_supported' : 'contract_unsupported');
  // A review the provider rejected when it validated it at prepare (r25-field3-errors, AMCP-03, M5-a): a person's attention, and no execute.
  // Its record's status is the read-only call that follows, as for every other write that needs attention.
  if (action === 'prepare' && data.provider_check?.status === 'provider_rejected')
    return {
      ...base('attention_required', 'rejected'),
      ...(statusCall(data.review_id) ? {next_call: statusCall(data.review_id)} : {}),
    };
  // A build whose targets already have what it would make prepared no review (r25-fr-live-gaps g3): nothing to approve, nothing to call.
  if (action === 'prepare' && data.no_change === true) return base('complete', 'no_change');
  if (action === 'prepare') return base('review_required', data.state ?? 'prepared');
  const verification = data.verification?.status;
  if (data.success === false)
    return {
      ...base('attention_required', 'failed'),
      ...(writeHistory(data.review_id) ? {next_call: writeHistory(data.review_id)} : {}),
    };
  if (verification === 'verified' || verification === 'verified_with_acceptance') return base('complete', verification);
  if (['mismatch', 'inconclusive', 'failed'].includes(verification))
    return {
      ...base('attention_required', verification),
      ...(data.verification?.next_call ? {next_call: data.verification.next_call} : {}),
    };
  if (data.verification?.next_call)
    return {...base('running', 'verification_' + (verification ?? 'queued')), next_call: data.verification.next_call};
  return base(data.success === true ? 'complete' : 'inspect', data.state ?? data.status ?? null);
}
/** The retained record of a standalone review (WRT-08): its ID and the Operations page that shows it. */
const writeRecord = (reviewId: unknown): JsonObject =>
  typeof reviewId === 'string' && reviewId.length > 0 && reviewId.length <= 160
    ? {review_id: reviewId, website_path: '/operations?write_id=' + encodeURIComponent(reviewId)}
    : {};
/** The read-only status call of a retained review (WRT-08): AMCP alone, no provider request. */
const statusCall = (reviewId: unknown) =>
  typeof reviewId === 'string' && reviewId.length > 0 && reviewId.length <= 160
    ? {tool: 'amcp_write', arguments: {action: 'status', review_id: reviewId}}
    : undefined;
/**
 * The outcome of an amcp_write execute that was refused or failed (MCP-07). `claim` is the state of its idempotency
 * claim after the call: none (nothing was sent), pending or uncertain (it may have reached the provider), complete.
 * An uncertain write is attention_required, and its next call reads what happened without any provider request: the
 * retained review's status (WRT-08), or its audit history; it is never sent again.
 */
export function writeErrorOutcome(
  input: JsonObject,
  error: {code: string; details?: JsonObject},
  claim: 'none' | 'pending' | 'uncertain' | 'complete' | 'rejected' | undefined,
): JsonObject | undefined {
  if (input?.action !== 'execute') return;
  const details = error.details ?? {},
    reviewId = input.review_id,
    uncertain = /UNCERTAIN/.test(error.code) || claim === 'pending' || claim === 'uncertain',
    next = details.next_call && typeof details.next_call === 'object' ? details.next_call : undefined,
    base = {version: 1, automatic_retry_of_mutation: false, ...writeRecord(reviewId)};
  if (uncertain) {
    const read = statusCall(reviewId) ?? writeHistory(reviewId);
    return {...base, state: 'attention_required', source_state: 'uncertain', ...(read ? {next_call: read} : {})};
  }
  // Refused without being applied (CMP-04): the key is retired; status names the new review to prepare.
  if (claim === 'rejected' || details.submission === 'rejected') {
    const read = statusCall(reviewId);
    return {...base, state: 'attention_required', source_state: 'rejected', ...(read ? {next_call: read} : {})};
  }
  if (claim === 'complete')
    return {
      ...base,
      state: 'attention_required',
      source_state: 'result_withheld',
      ...(writeHistory(reviewId) ? {next_call: writeHistory(reviewId)} : {}),
    };
  if (claim === 'none' || details.submission === 'not_sent')
    return {...base, state: 'blocked', source_state: 'not_sent', ...(next ? {next_call: next} : {})};
}
/** A retained review's state as a workflow state (WRT-08). */
const writeWorkflowStates: Record<string, (typeof outcomeStates)[number]> = {
  unsubmitted: 'review_required',
  not_sent: 'review_required',
  expired: 'blocked',
  executing: 'running',
  verifying: 'running',
  uncertain: 'attention_required',
  // Refused by the provider without being applied (CMP-04): corrected under a new review, never sent again.
  rejected: 'attention_required',
  failed: 'attention_required',
  mismatch: 'attention_required',
  inconclusive: 'attention_required',
  complete: 'complete',
  reconciled: 'complete',
  verified: 'complete',
  superseded: 'deferred',
};
/**
 * amcp_write's outcome. inspect saves nothing and names no record (MCP-07's inspect state only). A standalone review is
 * retained work (WRT-08): prepare, execute, status and reconcile name its record and its page, and prepare's next call
 * is execute with every acknowledgement, confirmed included, left to the user. An executed write keeps MCP-07's
 * states: running while its read-back is queued (with the verify call), complete once verified, attention_required
 * when the provider reported it failed or the read-back disagrees.
 */
function writeWorkflow(data: JsonObject, action: unknown): JsonObject | undefined {
  if (action === 'inspect') return writeOutcomeState(data, action);
  const record = writeRecord(data.review_id);
  let result: JsonObject;
  // A prepared review the provider rejected is not a review to execute (r25-field3-errors, AMCP-03): its state and its call stay as set above.
  const rejectedAtPrepare = action === 'prepare' && data.provider_check?.status === 'provider_rejected';
  if (action === 'prepare' || action === 'execute' || (!record.review_id && typeof data.success === 'boolean')) {
    result = writeOutcomeState(data, action);
    if (action === 'prepare' && !rejectedAtPrepare) result.source_state = 'unsubmitted';
    else if (data.reconciled && result.state === 'complete') result.source_state = 'reconciled';
  } else if (record.review_id) {
    const raw = data.record_kind === 'write_reconciliation' ? data.classification : data.state;
    result = {
      version: 1,
      state:
        data.record_kind === 'write_reconciliation'
          ? data.classification === 'appears_applied'
            ? 'review_required'
            : 'attention_required'
          : (writeWorkflowStates[raw] ?? 'inspect'),
      source_state: raw ?? null,
      automatic_retry_of_mutation: false,
    };
  } else if (data.verification) result = writeOutcomeState(data, action);
  else return;
  Object.assign(result, record);
  if (rejectedAtPrepare) return result;
  if (action === 'prepare' && data.execute_requirements) {
    // r25-ask-mode-hints (owner's live check 2026-11-30): exactly what execute_requirements lists as true, `confirmed` included only
    // when the account's ask_mode asks for it. Nothing listed, nothing to add after the user approves.
    const asked = Object.keys(data.execute_requirements).filter(k => data.execute_requirements[k] === true);
    if (data.expires_at !== undefined) result.expires_at = data.expires_at;
    result.required_acknowledgements = asked;
    if (record.review_id)
      result.next_call = {
        tool: 'amcp_write',
        arguments: {action: 'execute', review_id: record.review_id},
        ...(asked.length ? {add_after_user_approval: Object.fromEntries(asked.map(k => [k, true]))} : {}),
      };
  } else if (!result.next_call && data.next_call) result.next_call = data.next_call;
  else if (!result.next_call && action === 'execute' && data.verification?.next_call)
    result.next_call = data.verification.next_call;
  return result;
}

/** Additive metadata for first-party workflows. Native provider payloads never choose UI routes or next actions. */
export function workflowOutcome(tool: string | undefined, data: JsonObject, action?: unknown): JsonObject | undefined {
  if (!workflowTools.includes(tool ?? '') || !data || typeof data !== 'object') return;
  if (tool === 'amcp_write') return writeWorkflow(data, action);
  const raw = data.attention_state ?? data.state ?? data.status ?? data.decision ?? data.run?.state;
  const state = ['complete', 'verified', 'verified_with_acceptance', 'available', 'resolved'].includes(raw)
    ? 'complete'
    : ['uncertain', 'mismatch', 'failed', 'inconclusive', 'open', 'attention'].includes(raw)
      ? 'attention_required'
      : ['blocked', 'cancelled', 'expired'].includes(raw)
        ? 'blocked'
        : ['running', 'queued', 'processing', 'verifying', 'executing'].includes(raw)
          ? 'running'
          : data.execute_requirements ||
              data.review ||
              data.approval ||
              data.approval_required === true ||
              ['prepared', 'review_ready'].includes(raw)
            ? 'review_required'
            : ['snoozed', 'acknowledged', 'paused', 'superseded'].includes(raw)
              ? 'deferred'
              : 'inspect';
  const result: JsonObject = {version: 1, state, source_state: raw ?? null, automatic_retry_of_mutation: false};
  if (
    tool === 'amcp_workspace' &&
    data.record_kind === 'conditional_program_check' &&
    /^program:(?:linkedin_forecast|linkedin_audience_insights|dv360_advertiser)$/.test(data.workflow_id ?? '') &&
    typeof data.scope?.connection_id === 'string' &&
    typeof data.scope?.account_id === 'string'
  ) {
    result.website_path =
      '/capabilities?workflow_id=' +
      encodeURIComponent(data.workflow_id) +
      '&connection_id=' +
      encodeURIComponent(data.scope.connection_id) +
      '&account_id=' +
      encodeURIComponent(data.scope.account_id);
    result.entitlement = 'unverified';
    result.advertising_writes = 0;
    result.automatic_retry_of_mutation = false;
  }
  if (tool === 'amcp_campaign' && data.record_kind === 'recipe_eligibility') {
    // WEB-06: the composer opens with the checked workflow, playbook and account preselected; it reads and saves
    // nothing until the person acts.
    const query = [
      ['recipe', data.recipe_id],
      ['profile_id', data.provenance?.profile?.id],
      ['connection_id', data.scope?.connection_id],
      ['account_id', data.scope?.account_id],
    ]
      .filter(([, value]) => typeof value === 'string' && value.length <= 200)
      .map(([key, value]) => key + '=' + encodeURIComponent(value))
      .join('&');
    result.website_path = '/campaigns' + (query ? '?' + query : '') + '#campaign-create';
  }
  if (
    tool === 'amcp_media' &&
    data.record_kind === 'native_asset_references' &&
    typeof data.asset_id === 'string' &&
    data.asset_id.length <= 160
  ) {
    result.website_path = '/media?asset_id=' + encodeURIComponent(data.asset_id);
    const imageViews: JsonObject = {
      ad_images: 'ad_group_ad_asset_view',
      performance_max: 'asset_group_asset',
      performance_max_brand: 'campaign_asset',
    };
    if (
      data.platform === 'google_ads' &&
      data.complete === true &&
      typeof data.reference_view === 'string' &&
      Object.hasOwn(imageViews, data.reference_view) &&
      data.qualified_view === imageViews[data.reference_view] &&
      Number.isSafeInteger(data.selected_limit) &&
      data.selected_limit >= 1 &&
      data.selected_limit <= 1000
    )
      result.website_path +=
        '&reference_view=' + encodeURIComponent(data.reference_view) + '&reference_limit=' + data.selected_limit;
    if (
      data.platform === 'snapchat' &&
      data.complete === true &&
      data.reference_view === 'snapchat_top_snap' &&
      data.qualified_view === 'creative.top_snap_media_id' &&
      Number.isSafeInteger(data.selected_limit) &&
      data.selected_limit >= 1 &&
      data.selected_limit <= 1000
    )
      result.website_path += '&reference_view=snapchat_top_snap&reference_limit=' + data.selected_limit;
    if (data.has_more === true && typeof data.next_cursor === 'string' && Number.isInteger(data.page_size))
      result.next_call = {
        tool: 'amcp_media',
        arguments: {action: 'asset_usage', asset_id: data.asset_id, limit: data.page_size, cursor: data.next_cursor},
      };
  }
  if (tool === 'amcp_workspace') {
    let page: {readonly path?: string} | undefined;
    if (Array.isArray(data.operations)) result.website_path = '/operations';
    else if (['portfolio', 'portfolio_reconciliation'].includes(data.record_kind)) result.website_path = '/portfolio';
    else if (data.record_kind === 'audit_history') result.website_path = '/activity';
    else if (data.record_kind === 'catalog_comparison') {
      // The gateway names the destination (COM-01): an X comparison reopens its X account and catalog, not Meta's.
      const query = ['gateway', 'connection_id', 'account_id', 'catalog_id']
        .filter(key => typeof data.scope?.[key] === 'string' && data.scope[key].length <= 200)
        .map(key => key + '=' + encodeURIComponent(data.scope[key]))
        .join('&');
      result.website_path = '/commerce?catalog_comparison=1' + (query ? '&' + query : '');
    } else if ((page = workspaceWebsitePath(data))) {
      // A provider's record of a workspace action (WooCommerce's complete store reads) names its page in the provider
      // workflows registry (ARC-01 phase B, src/provider-workflows.ts), here in this chain; its record without one gets
      // no link.
      if (page.path !== undefined) result.website_path = page.path;
    } else if (data.record_kind === 'measurement_events') result.website_path = '/measurement';
    else if (data.record_kind === 'measurement_event_identity') {
      const values = {
        ...data.scope,
        account_id: data.scope?.property_id,
        expected_count: data.observation?.declared_expected_count,
        // The realtime mode (MSR-04) links its minute window instead of calendar dates.
        minutes: Number.isSafeInteger(data.scope?.minutes) ? String(data.scope.minutes) : undefined,
      };
      const query = [
        'connection_id',
        'account_id',
        'event_name',
        'test_id',
        'mode',
        'date_from',
        'date_to',
        'minutes',
        'stream_id',
        'expected_count',
      ]
        .filter(key => typeof values[key] === 'string' && values[key].length <= 200)
        .map(key => key + '=' + encodeURIComponent(values[key]))
        .join('&');
      result.website_path = '/measurement?event_identity=1' + (query ? '&' + query : '');
    } else if (data.record_kind === 'conversion_rules') {
      const query = ['connection_id', 'account_id']
        .filter(key => typeof data.scope?.[key] === 'string' && data.scope[key].length <= 200)
        .map(key => key + '=' + encodeURIComponent(data.scope[key]))
        .join('&');
      result.website_path = '/measurement?conversion_rules=1' + (query ? '&' + query : '');
    } else if (data.record_kind === 'measurement_google_goals') {
      const query = ['connection_id', 'account_id']
        .filter(key => typeof data.scope?.[key] === 'string' && data.scope[key].length <= 200)
        .map(key => key + '=' + encodeURIComponent(data.scope[key]))
        .join('&');
      result.website_path = '/measurement?google_goals=1' + (query ? '&' + query : '');
    } else if (data.record_kind === 'measurement_ga4_config') {
      // The GA4 scope names the property property_id; the website link selects it by account_id.
      const values = {connection_id: data.scope?.connection_id, account_id: data.scope?.property_id},
        query = (['connection_id', 'account_id'] as const)
          .filter(key => typeof values[key] === 'string' && values[key].length <= 200)
          .map(key => key + '=' + encodeURIComponent(values[key]))
          .join('&');
      result.website_path = '/measurement?ga4_config=1' + (query ? '&' + query : '');
    } else if (data.record_kind === 'measurement_ledger') {
      // MSR-03: the ledger link names its gateway, because one picker lists every qualified provider's assets, and the
      // pixel or dataset it read (P8).
      const query = ['gateway', 'connection_id', 'account_id', 'pixel_id']
        .filter(key => typeof data.scope?.[key] === 'string' && data.scope[key].length <= 200)
        .map(key => key + '=' + encodeURIComponent(data.scope[key]))
        .join('&');
      result.website_path = '/measurement?ledger=1' + (query ? '&' + query : '');
    } else if (data.record_kind === 'measurement_audit') {
      const query = ['connection_id', 'account_id', 'container_id', 'workspace_id']
        .filter(key => typeof data.scope?.[key] === 'string' && data.scope[key].length <= 200)
        .map(key => key + '=' + encodeURIComponent(data.scope[key]))
        .join('&');
      result.website_path = '/measurement' + (query ? '?' + query : '');
    } else if (data.record_kind === 'workbook_report' && typeof data.id === 'string')
      result.website_path = '/operations?run_id=' + encodeURIComponent(data.id);
    else if (data.record_kind === 'workbook_schedule' && typeof data.id === 'string')
      result.website_path = '/operations?workbook_schedule_id=' + encodeURIComponent(data.id);
    else if (['incident', 'monitor'].includes(data.record_kind) && typeof data.id === 'string')
      result.website_path = '/monitors?' + data.record_kind + '_id=' + encodeURIComponent(data.id);
    else if (data.record_kind === 'monitor_notifications' && typeof data.monitor_id === 'string')
      result.website_path = '/monitors?monitor_id=' + encodeURIComponent(data.monitor_id);
    else if (data.record_kind === 'monitor_notice' && typeof data.incident_id === 'string')
      result.website_path = '/monitors?incident_id=' + encodeURIComponent(data.incident_id);
    else if (['workbook_query', 'workbook_query_preview'].includes(data.record_kind) && typeof data.id === 'string')
      result.website_path = '/operations?query_id=' + encodeURIComponent(data.id);
    else if (data.record_kind === 'workbook_query_move_preview' && typeof data.id === 'string')
      result.website_path = '/operations?move_query_id=' + encodeURIComponent(data.id);
    else if (data.record_kind === 'workbook_queries') result.website_path = '/operations?queries=1';
    else if (
      ['workbook_binding', 'workbook_binding_preview', 'workbook_binding_state_preview'].includes(data.record_kind) &&
      typeof data.id === 'string'
    )
      result.website_path = '/operations?workbook_binding_id=' + encodeURIComponent(data.id);
    else if (data.record_kind === 'workbook_bindings') result.website_path = '/operations?bindings=1';
    else if (Array.isArray(data.incidents) || Array.isArray(data.monitors)) result.website_path = '/monitors';
  }
  const record = handoffRecord(tool!, action, data);
  if (record) result.website_path = record;
  // A snapshot read names its next step before the page continuation below, which, when a read has one, is the next call.
  if (tool === 'amcp_reporting_overview' && action === 'get') Object.assign(result, snapshotStep(data));
  if (data.next_call) result.next_call = data.next_call;
  if (data.poll_after_ms !== undefined) result.poll_after_ms = data.poll_after_ms;
  if (data.execute_requirements)
    result.required_acknowledgements = Object.keys(data.execute_requirements).filter(
      k => data.execute_requirements[k] === true,
    );
  return result;
}
