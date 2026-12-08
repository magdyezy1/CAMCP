import type {
  ContractHooks,
  ContractNote,
  ExpectState,
  ProviderHooks,
  ProviderVerificationRead,
  StateReadBuilder,
  StateTarget,
} from './provider-adapter.js';
import type {CompiledRequest, Credentials, JsonObject} from './types.js';
import {xEnumRules} from './x-enums.js';
import type {TransportResult} from './transport.js';
import {assertXTargeting} from './x-targeting-writes.js';
import {xReviewVolatile} from './x-review-volatile.js';
import {xRoleRecord} from './x-identity-state.js';
// Writes and campaigns (wave 4c).
import {
  validateXTargetingState,
  xServingTargetingEdit,
  xTargetingDeleteParentRead,
  xTargetingKind,
  xTargetingSnapshots,
} from './x-targeting-writes.js';
import {authorizeXAudienceEstimate, xAudienceEstimatePlan, xAudienceEstimateRoute} from './x-audience-estimate.js';
import {extendXReportTool, xReportRoute} from './x-report-jobs.js';
import {scopeKey, sha256} from './security.js';
import {oauth1} from './oauth1.js';
import {errorInteger, errorObject, errorToken} from './provider-error-core.js';
import {xBilling} from './provider-billing.js';
// Writes and campaigns (wave 4c).
import type {MutationResponse} from './provider-adapter.js';
import {
  assertCatalogRemovalStep,
  catalogRemovalChanged,
  catalogRemovalCreationBinding,
} from './x-catalog-removal-binding.js';
import {withXCatalogRemovalExpectation} from './x-catalog-products.js';
// Wave 4c round 6 (w4c-arc6-tables).
import {deepFrozen} from './frozen-facts.js';
// Wave 4c round 6 (w4c-arc6-workspace).
import {xAnalyticsTime} from './x-report-jobs.js';
// Wave 4c round 6 (w4c-arc6-catalog).
import {xCatalogIngestion} from './x-catalog-ingestion.js';
import {xAdPreviews} from './x-ad-previews.js';
import {resolveXAttached, xWorkflowRefusal} from './x-attached.js';
import {
  assertXCampaignCreate,
  assertXSingleLineItemRoute,
  xCampaignCreatePrerequisites,
  xCampaignCreateSnapshots,
} from './x-entity-batches.js';
import {xBulk} from './x-bulk-edits.js';
import {activeUnderServingParent, pausedParentCover, servingChildImpact} from './paused-parents.js';

const obj = (v: unknown): JsonObject => (v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : {});
/** X's catalog reference gives products and product sets a "JSON body"; catalogs and feeds take parameters. */
const jsonBody = (plan: CompiledRequest) =>
  (['POST', 'PUT'].includes(plan.method) &&
    /^\/12\/accounts\/[^/]+\/cards(?:\/[^/]+)?$/.test(plan.path) &&
    !/\/cards\/(?:poll|image_conversation|video_conversation)$/.test(plan.path)) ||
  (plan.method === 'POST' && /^\/12\/accounts\/[a-z0-9]{1,32}\/audience_estimate$/.test(plan.path)) ||
  (['PUT', 'DELETE'].includes(plan.method) && /^\/12\/product_catalogs\/\d+\/products$/.test(plan.path)) ||
  (['POST', 'PUT'].includes(plan.method) && /^\/12\/product_catalogs\/\d+\/product_sets(?:\/\d+)?$/.test(plan.path));
/** Wave 4c (transport and catalog): what X's audience estimate and report job status reads add to their contract rows. */
const audienceEstimateNote: ContractNote = Object.freeze({
  implementation: 'src/x-audience-estimate.ts',
  test: 'tests/x-audience-estimate.test.mjs',
  once: true as const,
  reason:
    'Native JSON potential-audience range, bounded criteria and private-reference reads, current account/login authority and explicit non-additive estimate semantics; no targeting or ad mutation.',
});
const reportStatusNote: ContractNote = Object.freeze({
  implementation: 'src/x-report-jobs.ts / src/x-report-download.ts',
  test: 'tests/x-report-jobs.test.ts',
  once: true as const,
  reason:
    'Original AMCP job/account/connection/app-user binding; fresh native status and bounded server-only gzip retrieval with encrypted result recovery, exact row identity and explicit incomplete output.',
});
const xContracts: ContractHooks = Object.freeze({
  readNotes: (plan: CompiledRequest) => [
    ...(xAudienceEstimateRoute(plan) ? [audienceEstimateNote] : []),
    ...(xReportRoute(plan) === 'status' ? [reportStatusNote] : []),
  ],
});
/**
 * X Ads' provider hooks (ARC-01 phase B; registered in src/provider-hooks.ts). Read classification: the audience
 * estimate, a POST the catalog marks as a write, is a reviewed read. On the wire, requests are signed with OAuth 1.0a
 * and their bodies form-encoded outside batches and the JSON-body routes; X's rate limits are its own (per access
 * token, origin and endpoint, its account limits under them) and a 429 reports its reset in headers.
 */
export const xHooks: ProviderHooks = Object.freeze({
  gateway: 'x_ads_native_action',
  // Its Tweet previews, of promoted Tweets and named dark Tweets, for amcp_ad_previews (src/ad-previews.ts), by the read that
  // docs/records/X-TWEET-PREVIEWS-PIN-2026-11-16.md pins.
  previews: xAdPreviews,
  // Wave 4c (transport and catalog): the audience estimate is planned as a bounded read after its report job's controls.
  compile: Object.freeze({afterJob: xAudienceEstimatePlan}),
  // Its tool takes the report job operations AMCP adds to the captured definition.
  catalog: Object.freeze({tools: Object.freeze({x_ads_native_action: extendXReportTool})}),
  contracts: xContracts,
  // What a write leaves out that the ad account's own lists settle: a campaign's funding instrument, a conversion line item's website tag and a
  // catalog's promotable user (src/x-attached.ts; r25-auto-xrg, owner 2026-12-01). The review's own reads stay the proof.
  automatic: Object.freeze({resolve: resolveXAttached}),
  // Its login holds its OAuth 1.0a app's consumer secret, which a renewal after an app change needs.
  refresh: Object.freeze({appSecret: (c: Credentials) => c.consumerSecret}),
  checks: Object.freeze({
    enums: xEnumRules,
    shape: Object.freeze({
      // New campaigns and line items may start PAUSED or ACTIVE (owner 2026-12-02: X ads launch only active; an ACTIVE line item needs its
      // campaign read, src/x-entity-batches.ts); a targeting criterion follows its own contract.
      after(plan: CompiledRequest, body: JsonObject, expect: ExpectState) {
        // goal and primary_web_event_tag are the batch family's (r25-m13-x-linkedin, L4-09 a): the single line item route would send them unverified.
        assertXSingleLineItemRoute(plan);
        if (/^\/12\/accounts\/[^/]+\/(campaigns|line_items)$/.test(plan.path) && plan.method === 'POST')
          expect(body, 'entity_status', ['PAUSED', 'ACTIVE']);
        assertXTargeting(plan);
        assertXCampaignCreate(plan);
      },
    }),
    // An entity read returns it under data.
    state: Object.freeze({
      target: (_read: CompiledRequest, _result: TransportResult, data: JsonObject, context: StateTarget) =>
        context.sameIds([data.data?.id], [context.target()]),
    }),
  }),
  // A response's records are under data, the rest is its envelope; a write is verified by each record it returned.
  review: Object.freeze({
    snapshot: (_read: CompiledRequest, d: JsonObject) => (Object.hasOwn(d, 'data') ? {data: d.data} : d),
    // The account a create is made in is kept to its identity; the line item or campaign a promotion or a criterion goes
    // under is not (its budget, bid and flight are what the child spends by), so it is answered for the account alone.
    identity(read: CompiledRequest, d: JsonObject) {
      const role = Object.hasOwn(d, 'data') ? xRoleRecord(read, d.data) : undefined;
      return role === undefined ? undefined : {data: role};
    },
    volatile: xReviewVolatile,
    verification(
      plan: CompiledRequest,
      result: JsonObject,
      read: (path: string, query?: JsonObject) => CompiledRequest,
    ): ProviderVerificationRead[] {
      const b = (plan.body ?? {}) as JsonObject,
        d = result.data ?? {};
      const records = Array.isArray(d.data) ? d.data : [d.data];
      return records.filter(Boolean).map((r: JsonObject) => ({
        read: read(plan.method === 'POST' ? plan.path + '/' + r.id : plan.path),
        expected: b,
        id: String(r.id),
      }));
    },
    observed: (_plan: CompiledRequest, data: JsonObject) => data.data,
  }),
  // The audience estimate: an account-scoped POST read of the current connection's account.
  scope: Object.freeze({
    authorizers: Object.freeze([
      Object.freeze({
        name: 'x_audience_estimate',
        stage: 'before_families' as const,
        claims: xAudienceEstimateRoute,
        authorize: authorizeXAudienceEstimate,
      }),
    ]),
  }),
  reads: Object.freeze({
    plannedRead: (p: CompiledRequest) => xAudienceEstimateRoute(p),
    postRead: (plan: CompiledRequest) => xAudienceEstimateRoute(plan),
  }),
  paging: Object.freeze({
    nextPage(_plan: CompiledRequest, response: unknown, next: CompiledRequest) {
      const d = obj(response),
        data = obj(d.data);
      const cursor = d.next_cursor ?? data.next_cursor;
      if (!cursor || cursor === '0') return null;
      next.query.cursor = cursor;
      return next;
    },
  }),
  accountRead: Object.freeze({
    plan(read: CompiledRequest, id: string) {
      read.path = '/12/accounts/' + id;
      return read;
    },
  }),
  wire: Object.freeze({
    formBody: (plan: CompiledRequest) => !plan.path.includes('/batch/') && !jsonBody(plan),
    authorization: (plan: CompiledRequest, url: URL, credentials: Credentials, form?: URLSearchParams) =>
      oauth1(plan.method, url, credentials, form),
    userRateKey(tenantKey: string, url: URL, credentials: Credentials) {
      const endpoint = url.pathname.replace(/\/accounts\/[^/]+/, '/accounts/:account');
      return scopeKey(
        tenantKey,
        'x-rate',
        sha256(credentials.accessToken ?? ''),
        url.origin,
        endpoint.startsWith('/12/stats/accounts/') ? 'analytics' : endpoint,
      );
    },
    accountThrottle: (response: Response) => response.headers.has('x-account-rate-limit-reset'),
    resetWait(response: Response, now: number) {
      const reset = response.headers.get('x-account-rate-limit-reset') ?? response.headers.get('x-rate-limit-reset'),
        seconds = Number(reset);
      if (!reset || !Number.isFinite(seconds) || seconds <= 0) return undefined;
      const server = Date.parse(response.headers.get('date') ?? '');
      return seconds * 1000 - (Number.isFinite(server) ? server : now);
    },
    // Targeting, audience and report reads carry their own deadlines.
    deadline(plan: CompiledRequest) {
      if (!plan.readOnly) return undefined;
      if (plan.method === 'GET' && plan.xTargetingDeadline !== undefined) return plan.xTargetingDeadline;
      if (plan.xAudienceDeadline !== undefined) return plan.xAudienceDeadline;
      if (plan.method === 'GET' && plan.xReportDeadline !== undefined) return plan.xReportDeadline;
      return undefined;
    },
    failedResult: (data: JsonObject) => Array.isArray(data.errors) && data.errors.length > 0,
    errors: Object.freeze({
      billing: xBilling,
      code(body: unknown) {
        const errors = errorObject(body).errors,
          first = Array.isArray(errors) ? errorObject(errors[0]) : {};
        return errorToken(first.code) ?? errorInteger(first.code);
      },
    }),
  }),
  // Writes and campaigns (wave 4c): targeting criteria are applied only under a paused line item, checked after the
  // review's paused-parent check (src/write-review.ts).
  // Its targeting criteria are read from their line item, and a create on an account reads the account.
  writes: Object.freeze({
    // "Set field F to V on these entities" (src/bulk-edits.ts, r25-bulk-edits).
    bulk: xBulk,
    // Its response contract for the one mutation (src/write-outcome.ts).
    confirms: xConfirms,
    parentChecks: validateXTargetingState,
    // A targeting criterion on an ACTIVE line item asks for spend_change_confirmed (r25-active-campaigns item 3, owner 2026-12-02).
    servingEdit: xServingTargetingEdit,
    // A criterion to delete reads the line item it names, so a removal on an ACTIVE line item asks for the same flag.
    dependentReads: xTargetingDeleteParentRead,
    // A criterion's delete widens the audience; it stops no delivery (r25-gate49-findings B2).
    widensOnDelete: (plan: CompiledRequest) => xTargetingKind(plan) === 'delete',
    // A line item created ACTIVE is covered by a paused campaign (src/paused-parents.ts, r25-m13-x-linkedin, L4-10): under one the review reads PAUSED
    // (or DRAFT) it asks for no spend flag, under ACTIVE ones it asks, and says so in the review's impact. The batch's own impact (below) says it for a batch.
    pausedChildCreation: pausedParentCover,
    activatesUnderServingParent: activeUnderServingParent,
    impact: (plan: CompiledRequest, state: unknown[]) => servingChildImpact('x', plan, state),
    // The one create of a campaign reads the funding instrument it names as a batch's Create does, at prepare and again at execute (r25-auto-finish, item 6).
    prerequisites: xCampaignCreatePrerequisites,
    snapshots: (plan: CompiledRequest, read: StateReadBuilder) =>
      xTargetingKind(plan) ? xTargetingSnapshots(plan) : xCampaignCreateSnapshots(plan, read),
    accountPath: /^\/12\/accounts\/[^/]+/,
  }),
  // Writes and campaigns (wave 4c): a plan's preflight places a predecessor's media key and card URI by their own
  // shapes (src/campaign-preflight.ts), varying only the number of the result the reference names (R2.5 r25-field3-refs,
  // AMCP-01); any other reference is the generic placeholder.
  campaign: Object.freeze({
    preflight: Object.freeze({
      reference: ({path, ordinal}: {path: string; ordinal: number}) =>
        path.endsWith('/media_key') ? '13_' + ordinal : path.endsWith('/card_uri') ? 'card://' + ordinal : undefined,
    }),
    // A selected catalog removal's plan binding: each unsent step's review and execution run under the product it
    // expects, refused when its evidence changed (src/campaign-runner.ts).
    planBinding: Object.freeze({
      key: 'catalog_removal',
      create: catalogRemovalCreationBinding,
      expectation: assertCatalogRemovalStep,
      under: withXCatalogRemovalExpectation,
      changed: catalogRemovalChanged,
    }),
  }),
  // Wave 4c round 6 (w4c-arc6-tables): its rows of the shared tables (src/provider-hooks.ts orders them).
  // The Ads API access every X request needs, which AMCP lists but never checks (src/discovery-programs.ts).
  programs: deepFrozen([
    {
      id: 'program:x_ads_api_access',
      name: 'X Ads API access',
      description: 'Use the X Ads API for an advertiser account: reads, reviewed writes and analytics.',
      prerequisites: [
        {
          id: 'ads_api_access_form',
          text: 'X must approve the developer application through the Ads API access form before any Ads API request succeeds.',
        },
        {
          id: 'advertiser_account_access',
          text: 'The connected X user needs access to the advertiser account in X Ads.',
        },
      ],
      program: {
        access: 'The X Ads API needs an approved application through the Ads API access form.',
        reference: 'https://docs.x.com/x-ads-api/introduction',
        checked_on: '2026-10-08',
      },
      unlocks: ['X reporting', 'Reviewed X campaign and catalog writes'],
      withheld_actions: [],
    },
  ]),
  // Its top-level parameters (src/parameters.ts): its account alias, its report download control, which drops offset
  // and limit, and its JSON-encoded native bodies.
  parameters: deepFrozen({
    accountAliases: ['account_id'],
    platformControls: ['download_report'],
    encodedBody: true as const,
    droppedWhile: {parameter: 'download_report', dropped: ['offset', 'limit']},
  }),
  // Its report job family and what it guarantees (src/provider-jobs.ts).
  jobFamilies: deepFrozen([
    {
      family: 'x_report_jobs',
      kind: 'report' as const,
      admission: 'At most 100 unresolved jobs per account (admitXReport).',
      lost_response: 'Uncertain; the original job is polled by its ID and never replaced.',
      retrieval: 'download_report on the original job: a bounded gzip from the pinned X download host.',
    },
  ]),
  // Wave 4c round 6 (w4c-arc6-workspace): the generic X report of amcp_native_action (src/workflows.ts) states its
  // range in X's whole UTC hours. r25-auto-finish: its campaign create that names no funding instrument lists the ad account's
  // attached ones (src/x-attached.ts); it fills none.
  genericWorkflows: Object.freeze({statsTime: xAnalyticsTime, attachedRefusal: xWorkflowRefusal}),
  // Wave 4c round 6 (w4c-arc6-catalog): its catalog destination's projection (src/catalog-ingestion.ts).
  catalogProjection: xCatalogIngestion,
});

// Writes and campaigns (wave 4c): moved verbatim from confirmedMutationResult (src/write-outcome.ts).
/** A create returns its records with IDs; an edit returns its target. */
function xConfirms(plan: CompiledRequest, _result: TransportResult, {data: d, last, hasId}: MutationResponse): boolean {
  return Array.isArray(d.data)
    ? plan.method === 'POST' && d.data.length > 0 && d.data.every(r => hasId(r.id))
    : hasId(d.data?.id) && (plan.method === 'POST' || String(d.data.id) === last);
}
