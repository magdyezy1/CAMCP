import type {DelegatedHooks, DelegatedScopeContext, ProviderHooks} from './provider-adapter.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {flatResourceTelemetry} from './review-flat-telemetry.js';
import type {TransportResult} from './transport.js';
import {MirrorError} from './errors.js';
import {createsOnPost} from './family-kit.js';
import {assertMeasurementWrite, validateMeasurementState} from './measurement-writes.js';
// Writes and campaigns (wave 4c).
import {assertMeasurementScopes} from './measurement-writes.js';
import {measurementVerificationPhase} from './measurement-writes.js';
// Wave 4c round 6 (w4c-arc6-versions): the owner's realtime test properties (MSR-04).
import {ga4TestProperties, saveGa4TestProperty} from './measurement-test-properties.js';
import {usageNotExposed} from './provider-usage.js';
import {googleInvalidArgument, googleRpcTokens} from './google-rpc-errors.js';
import {extendGa4Tool, ga4AccessReportGuard, ga4AccountScope, ga4OperationNotes} from './ga4-admin-reads.js';

/**
 * Wave 4c (transport and catalog): GA4's part of the delegated compiler (src/delegated-native.ts). Its body is the
 * `request` argument, which on a route without a body carries query values; its requests are scoped by their
 * property, which the path and every nested report property must name.
 */
const ga4Delegated: DelegatedHooks = Object.freeze({
  bodyArgument: 'request',
  queryBody: true as const,
  missingPathStep: 'Supply the property and full audience_export_name or report_task_name when required.',
  scope: Object.freeze({
    own({args, path, body, resourceId, sameResource}: DelegatedScopeContext) {
      const property = args.property === undefined ? undefined : resourceId(args.property, 'properties');
      const match = path.match(/\/properties\/([^/:]+)/);
      if (match && property && decodeURIComponent(match[1]!) !== property)
        throw new MirrorError(
          'ACCOUNT_SCOPE_MISMATCH',
          'The request resource belongs to a different Analytics property.',
          {},
          403,
        );
      const visit = (v: unknown) => {
        if (Array.isArray(v)) {
          for (const n of v) visit(n);
          return;
        }
        if (v && typeof v === 'object')
          for (const [k, n] of Object.entries(v)) {
            if (k === 'property' && property && !sameResource(n, property, 'properties'))
              throw new MirrorError(
                'ACCOUNT_SCOPE_MISMATCH',
                'Nested report property differs from the authorized property.',
                {},
                403,
              );
            visit(n);
          }
      };
      visit(body);
      return property ?? (match ? decodeURIComponent(match[1]!) : undefined);
    },
  }),
});

const withoutJobError = (value: JsonObject) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'errorMessage'));
/**
 * A failed GA4 export is a readable job resource, not a failed HTTP read: its native errorMessage is preserved for
 * verification and set aside for the success check, while API error envelopes, malformed errors and incomplete
 * responses are still rejected.
 */
function ga4JobEnvelope(read: CompiledRequest, result: TransportResult, data: JsonObject): TransportResult {
  const ga4Job = /^\/v1(?:alpha|beta)\/properties\/\d+\/(?:audienceExports|reportTasks)\/[^/]+$/.test(read.path);
  let jobData = data;
  if (ga4Job && data.state === 'FAILED' && typeof data.errorMessage === 'string') jobData = withoutJobError(jobData);
  if (ga4Job && data.reportMetadata?.state === 'FAILED' && typeof data.reportMetadata.errorMessage === 'string')
    jobData = {...jobData, reportMetadata: withoutJobError(data.reportMetadata)};
  return jobData !== data ? {...result, data: jobData} : result;
}

/**
 * Google Analytics 4's provider hooks (ARC-01 phase B; registered in src/provider-hooks.ts). Read classification: the
 * report RPCs and the audience export and report task queries are POST reads. Its writes follow the measurement
 * resource contract (src/measurement-writes.ts); a resource's 404 is its documented absence, a failed job is a readable
 * state, and the resource checks every state read's target.
 */
export const ga4Hooks: ProviderHooks = Object.freeze({
  gateway: 'ga4_native_action',
  delegated: ga4Delegated,
  // R2.5 M7 wave 1: the Admin API reads, as actions of ga4_metadata_ops (src/ga4-admin-reads.ts).
  catalog: Object.freeze({tools: Object.freeze({ga4_native_action: extendGa4Tool})}),
  // Account reads only for an account the login lists, and no e-mail or IP dimension in an access report.
  scope: Object.freeze({assert: ga4AccessReportGuard, resource: ga4AccountScope}),
  checks: Object.freeze({
    routeWrite: assertMeasurementWrite,
    state: Object.freeze({
      settled(read: CompiledRequest, result: TransportResult) {
        if (result.status !== 404) return false;
        validateMeasurementState(read, result);
        return true;
      },
      envelope: ga4JobEnvelope,
      ownTarget: true as const,
      target: (read: CompiledRequest, result: TransportResult) => validateMeasurementState(read, result),
    }),
  }),
  reads: Object.freeze({
    postRead: (_plan: CompiledRequest, pathname: string) =>
      /\/properties\/[^/:]+:(?:runReport|batchRunReports|runPivotReport|batchRunPivotReports|runRealtimeReport|checkCompatibility|runFunnelReport)$/.test(
        pathname,
      ) ||
      // R2.5 M7: the Admin API's access reports and change history are POST reads.
      /^\/v1beta\/(?:accounts|properties)\/[^/:]+:runAccessReport$/.test(pathname) ||
      /^\/v1beta\/accounts\/[^/:]+:searchChangeHistoryEvents$/.test(pathname) ||
      /^\/v1beta\/properties\/[^/:]+\/audienceExports\/[^/:]+:query$/.test(pathname) ||
      /^\/v1alpha\/properties\/[^/:]+\/reportTasks\/[^/:]+:query$/.test(pathname),
  }),
  // Its Admin API resources are flat (a property's `updateTime` is `update_time`): the flat-resource names change by themselves.
  review: Object.freeze({volatile: flatResourceTelemetry}),
  // Readiness reads the selected property on the Admin API (CON-03).
  accountRead: Object.freeze({
    readiness: (id: string, read: (path: string, origin: string) => CompiledRequest) =>
      read('/v1beta/properties/' + id, 'https://analyticsadmin.googleapis.com'),
    names: (id: string, data: JsonObject) => data.name === 'properties/' + id,
  }),
  // A measurement asset sync read carries the sync's deadline.
  wire: Object.freeze({
    // Its APIs send no usage header: the rate governor’s view says "not exposed" (R2.5 M2, MT3; src/provider-usage.ts).
    usage: usageNotExposed,
    errors: Object.freeze({request: googleInvalidArgument, tokens: googleRpcTokens}),
    deadline: (plan: CompiledRequest) =>
      plan.action === 'AMCP_MEASUREMENT_ASSET_SYNC' && plan.readOnly && plan.method === 'GET'
        ? plan.measurementSyncDeadline
        : undefined,
  }),
  // Workbook reporting (ARC-01, reporting; src/report-resource-scope.ts): a saved query names its property by a
  // property selector or by a properties/{property}/... resource name, the exact parent ScopeGuard derives too.
  reportScope: Object.freeze({
    account(kind: unknown, value: string) {
      if (kind === 'property') return /^(?:properties\/)?([0-9]{1,32})$/.exec(value)?.[1];
      if (kind !== 'resource') return undefined;
      const match = /^properties\/([0-9]{1,32})(?:\/[^/\x00-\x20\\?#%]+)*$/.exec(value);
      return match && !value.split('/').some(part => part === '.' || part === '..') ? match[1] : undefined;
    },
    anchorKind: (anchor: string) => (anchor.startsWith('properties/') ? 'property' : undefined),
    // Wave 4c round 6 (w4c-arc6-reporting): the selectors src/workbook-repository.ts projects: a property, name or
    // parent field of the arguments, their params or path_params; a report task's or audience export's resource name
    // in the arguments or params; and a property field at any depth of the report request, the body.
    selectors: Object.freeze({
      order: 1,
      groups: Object.freeze([
        Object.freeze({
          paths: Object.freeze(['$', '$.params', '$."path_params"']),
          keys: Object.freeze(['property', 'name', 'parent']),
        }),
        Object.freeze({
          paths: Object.freeze(['$', '$.params']),
          keys: Object.freeze(['reporttaskname', 'audienceexportname']),
          resourceNames: true,
        }),
        Object.freeze({within: '$.request', keys: Object.freeze(['property'])}),
      ]),
      kinds: Object.freeze({property: 'property'}),
      otherwise: 'resource',
      body: 'request',
    }),
  }),
  // Writes and campaigns (wave 4c): a review's write needs the Analytics edit permission (src/write-review.ts).
  writes: Object.freeze({
    writePermission: assertMeasurementScopes,
    // A provider job's verification read shows its phase: running is pending, failed is failed (src/write-verification.ts).
    verificationPhase: measurementVerificationPhase,
    // Its reviewed writes are the report task and audience export it creates with a POST (R2.5 S2-2).
    operation: createsOnPost,
  }),
  // Wave 4c round 6 (w4c-arc6-versions): what tools/list and amcp_tool_help say of its gateway (src/tool-notes.ts), whose
  // catalog has write actions, previewed or refused; and the properties the owner marks for the realtime test-identity
  // mode (MSR-04, P4), which owner health lists and an owner operation saves (src/owner-operations.ts).
  notes: Object.freeze({
    description:
      'Google Analytics 4 gateway for properties, metadata, reports, asynchronous report tasks and audience exports.',
    connectedOnWebsite: true as const,
    delegatedWrites: true as const,
  }),
  // The Measurement Protocol secret reads' role note, in operation help only (r25-g58-live-fixes; never in tools/list).
  listing: Object.freeze({
    operationNotes: (operation: string) => (operation === 'ga4_metadata_ops' ? ga4OperationNotes : undefined),
  }),
  ownerSetting: Object.freeze({
    field: 'ga4_test_properties',
    action: 'save_ga4_test_property',
    list: ga4TestProperties,
    save: saveGa4TestProperty,
  }),
  // Wave 4c round 6 (w4c-arc6-tables): its rows of the shared tables (src/provider-hooks.ts orders them). Its connection
  // operation, whose OAuth steps run on the website (src/unavailable-operations.ts, src/connection-diagnostics.ts).
  connection: Object.freeze({operation: 'ga4_connection_ops', provider: 'Google Analytics'}),
  // Its export job family and what it guarantees (src/provider-jobs.ts).
  jobFamilies: Object.freeze([
    Object.freeze({
      family: 'ga4_export_jobs',
      kind: 'report' as const,
      admission: 'The deployment-wide hourly bound per property (admitProviderJob); report tasks only.',
      lost_response: 'Uncertain; the original report task is read by its name, never resubmitted.',
      retrieval: 'Bounded pages of the original report task.',
    }),
  ]),
  // Its wire contract (src/wire-contracts.ts): each route's request schema in its pinned Google Discovery document.
  wireContract: Object.freeze({routes: Object.freeze({label: 'Google'})}),
});
