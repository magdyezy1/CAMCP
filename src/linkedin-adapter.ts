import {
  plainGetRead,
  type CompileDraft,
  type CompileHooks,
  type ExpectState,
  type ProviderHooks,
  type ProviderVerificationRead,
  type ScopeCallBuilder,
  type ScopeContext,
  type StateReadBuilder,
  type StateTarget,
} from './provider-adapter.js';
import type {CompiledRequest, Connection, DeclaredOperation, JsonObject} from './types.js';
import {linkedinEnumRules} from './linkedin-enums.js';
import {linkedinReviewVolatile} from './linkedin-review-volatile.js';
import {criteriaProjection} from './linkedin-criteria-projection.js';
import {linkedinAccountState} from './linkedin-account-state.js';
import {readRole} from './review-state-core.js';
import type {Store} from './store.js';
import type {TransportResult} from './transport.js';
import {MirrorError} from './errors.js';
import {fieldsObject} from './plain-update.js';
// The write-shape and state refusals keep the write stages' own helper (src/write-common.ts).
import {fail} from './write-common.js';
import {linkedinPlanningAccount, linkedinPlanningPlan, linkedinPlanningRoute} from './linkedin-planning-reads.js';
import {linkedinConversionPlan} from './linkedin-conversion-links.js';
import {linkedinDomainPlan} from './linkedin-insight-domains.js';
import {linkedinTrackingPlan} from './linkedin-tracking-parameters.js';
import {assertLinkedInPoliticalIntent} from './linkedin-political-intent.js';
import {linkedinMessagePlan} from './linkedin-message-ads.js';
import {authorizeLinkedInConversionEvidenceRead} from './linkedin-conversion-evidence.js';
import {
  authorizeLinkedInAdPreview,
  linkedinAdPreviewRead,
  observeLinkedInCreatives,
  linkedinAdPreviews,
} from './linkedin-ad-previews.js';
import {authorizeLinkedInSpecial, linkedinSpecialRequest} from './linkedin-posts.js';
import {linkedInAnalyticsRows} from './linkedin-reporting.js';
import {linkedinDefaultVersion, linkedinVersion} from './linkedin-version.js';
import {
  currentLinkedInCapture,
  extendLinkedInTool,
  linkedinActionVersion,
  linkedinDescribedVersion,
} from './linkedin-version.js';
import {linkedinQuery} from './linkedin-restli.js';
import {linkedinBindingHooks} from './linkedin-bindings.js';
// Wave 4c round 6 (w4c-arc6-versions): the reviewed versions, a stored request's version and the owner's status view.
import {linkedinStoredVersion, linkedinVersionStatus, linkedinVersions} from './linkedin-version.js';
import {errorInteger, errorObject, errorToken, providerReference} from './provider-error-core.js';
import type {ProviderErrorClass, ProviderErrorContext, ProviderErrorInput} from './provider-error-taxonomy.js';
// Writes and campaigns (wave 4c).
import {
  buildLinkedinLeadRecipe,
  linkedinDependencyEvidence,
  linkedinLeadContext,
  linkedinLeadRecipe,
  linkedinRecipePrerequisites,
} from './linkedin-lead-recipe.js';
import {linkedinClone, linkedinCloneFinish} from './linkedin-campaign-clone.js';
import {
  linkedinActivationGates,
  linkedinActivationRecord,
  linkedinActivationSteps,
} from './linkedin-recipe-activation.js';
import type {CampaignPreflightContext, MutationResponse} from './provider-adapter.js';
// Wave 4c round 6 (w4c-arc6-tables): its rows of the shared tables.
import {linkedinPrograms} from './linkedin-programs.js';
// Wave 4c round 6 (w4c-arc6-workspace): its steps of the reviewed media upload.
import {accountOrganizations, assertLinkedInOrganization, linkedinAccountOrganization} from './linkedin-posts.js';
import {
  assertLinkedInResume,
  assertLinkedInWaiting,
  linkedInPartId,
  linkedInResumeReason,
  linkedInTransfer,
} from './linkedin-media-resume.js';
// Wave 4c round 6 (w4c-arc6-catalog).
import {linkedinConditionalPrograms} from './linkedin-conditional-programs.js';
import {linkedinBulk} from './linkedin-bulk-edits.js';
// r25-m13-x-linkedin (L4-25): the shared paused-parent rule's answers for a campaign under a campaign group and a creative under a campaign.
import {activeUnderServingParent, pausedParentCover, servingChildImpact} from './paused-parents.js';
// r25-m13-x-linkedin (L4-22): the read-only fields of its entities, shared with the campaign clone.
import {withoutLinkedinReadOnly} from './linkedin-fields.js';

const obj = (v: unknown): JsonObject => (v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : {});
/**
 * LinkedIn's provider hooks (ARC-01 phase B; registered in src/provider-hooks.ts). Read classification: the audience
 * insight and forecast POSTs, and the share-authorization permission check, a documented read whose path holds
 * "authorization", with its authorization.
 */
const denied = (message: string): never => {
  throw new MirrorError('RESOURCE_SCOPE_REQUIRED', message, {}, 403);
};
/**
 * Why the company, member and account tuple is not read (r25-auto-linkedin, owner 2026-12-01). The company half is proved by
 * the ad account's own record when the company is the organization it names (the login's attached `organizations`, src/
 * linkedin-posts.ts; `company` and `organization` URNs of one number name one entity). The member half is not: the pinned
 * catalog lists GET /v2/me, but only for r_liteprofile, r_basicprofile or r_compliance, which AMCP's login does not request
 * (r_ads, r_ads_reporting, rw_ads), and the rows of GET /rest/adAccountUsers?q=authenticatedUser are pinned for their account
 * and role only. So AMCP cannot tell which member signed in, and an administrator's binding of the exact tuple stays the way in.
 */
function shareAuthorizationRefusal(c: Connection, account: string, owner: string, store?: Store): string {
  const member =
      ' AMCP cannot read which LinkedIn member this login signs in as (its scopes include no member profile read), so an administrator’s binding of this exact company, member and account tuple is the override.',
    record = 'LinkedIn’s record of ad account ' + account,
    {found, recorded}: ReturnType<typeof accountOrganizations> = store
      ? accountOrganizations(c, account, store)
      : {found: [], recorded: false},
    company = /(\d+)$/.exec(owner)?.[1],
    named = found.map(o => o.urn.split(':').at(-1));
  if (company !== undefined && named.includes(company))
    return record + ' names this company, so the company needs no binding.' + member;
  if (named.length)
    return (
      record +
      ' names organization ' +
      named.join(', ') +
      ', not this company, and AMCP never reads the other organizations of the member.' +
      member
    );
  return (
    (recorded
      ? record + ' names no organization (its reference is empty or a person).'
      : 'AMCP has not yet recorded which organization ' +
        record +
        ' names (Sync this LinkedIn login on the website).') + member
  );
}
/** The permission check names the selected sponsored account as its agent and an administrator bound the tuple. */
function authorizeShareAuthorizationRead(p: CompiledRequest, c: Connection, account: string, store?: Store): boolean {
  const path = decodeURIComponent(p.path),
    key = path.split('/').at(-1)!,
    parts = key.split('&').map(s => s.split('='));
  if (parts.length !== 3 || parts.some(p => p.length !== 2) || new Set(parts.map(p => p[0])).size !== 3)
    denied('Use the documented owner, loggedInMember and agent composite key.');
  const values = Object.fromEntries(parts);
  if (
    !/^urn:li:(?:company|organization):\d+$/.test(values.owner ?? '') ||
    !/^urn:li:person:[A-Za-z0-9_-]+$/.test(values.loggedInMember ?? '') ||
    values.agent !== 'urn:li:sponsoredAccount:' + account
  )
    denied('The exact company/member permission check must identify the selected sponsored account.');
  if (!c.scopes.includes('rw_ads'))
    throw new MirrorError(
      'INSUFFICIENT_SCOPE',
      'LinkedIn share-authorization diagnostics require rw_ads; reading this status does not grant publishing permission.',
      {},
      403,
    );
  if (
    !c.resourceBindings?.some(
      b => b.accountId === account && b.pathPrefix === path && Object.keys(b.query ?? {}).length === 0,
    )
  )
    denied(shareAuthorizationRefusal(c, account, values.owner, store));
  return true;
}

const shareAuthorizationRead = (p: CompiledRequest) =>
  (!p.origin || p.origin === 'https://api.linkedin.com') &&
  /^\/rest\/organizationalEntityCreateShareAuthorizations\/[^/]+$/.test(p.path);
/**
 * LinkedIn's resource scope, after the account path: the reporting reads and adBudgetPricing (read-only, an account's
 * daily budget limits for allocation drafts, WRT-07) name exactly one sponsored account, which must be the bound one,
 * and a planning read names its account in its request.
 */
function linkedinResourceScope(
  plan: CompiledRequest,
  _c: Connection,
  _id: string,
  {decoded, compare, mismatch, store}: ScopeContext,
) {
  // tracking_gaps (r25-tracking-gaps): the conversions of campaigns the account's own campaign list just named (the tracking read remembers each
  // listed campaign of this account for five minutes). LinkedIn's finder by campaigns names no account, only campaigns.
  if (
    plan.readOnly &&
    plan.method === 'GET' &&
    decoded === '/rest/campaignConversions' &&
    plan.query.q === 'campaigns'
  ) {
    // The exact shape of src/linkedin-conversion-links.ts: 1 to 25 exact campaign URNs (an array, or one List(...) string), no other key than
    // q, campaigns, start and count, and every campaign remembered as this account's; anything else is not this read.
    let list: unknown = plan.query.campaigns;
    if (typeof list === 'string') {
      try {
        list = /^List\((.*)\)$/s.exec(decodeURIComponent(list))?.[1]?.split(',');
      } catch {
        return mismatch('campaign filter');
      }
    }
    const ids = Array.isArray(list)
      ? list.map(v => (typeof v === 'string' ? /^urn:li:sponsoredCampaign:([1-9][0-9]*)$/.exec(v)?.[1] : undefined))
      : [];
    if (
      ids.length > 0 &&
      ids.length <= 25 &&
      Object.keys(plan.query).every(k => ['q', 'campaigns', 'start', 'count'].includes(k)) &&
      ids.every(campaign => campaign !== undefined && store.ownsResource(_c, _id, 'campaigns/' + campaign))
    )
      return true;
  }
  if (
    ['/rest/adAnalytics', '/rest/audienceCounts'].includes(decoded) ||
    (plan.readOnly && plan.method === 'GET' && decoded === '/rest/adBudgetPricing')
  ) {
    const value = plan.query.accounts ?? plan.query.account;
    if (typeof value === 'string') {
      let decodedValue: string;
      try {
        decodedValue = decodeURIComponent(value);
      } catch {
        return mismatch('account filter');
      }
      const filter = /^(?:List\()?urn:li:sponsoredAccount:(\d+)\)?$/.exec(decodedValue);
      if (filter) {
        compare(filter[1], 'account filter');
        return true;
      }
    }
  }
  if (plan.readOnly && linkedinPlanningRoute(plan)) {
    const planned = linkedinPlanningAccount(plan);
    if (planned !== undefined) {
      compare(planned, 'request account');
      return true;
    }
  }
  return false;
}

/** A state read names one entity, whose URN (or its ID) the response must repeat. */
function linkedinStateTarget(read: CompiledRequest, _result: TransportResult, data: JsonObject, context: StateTarget) {
  const target = context.target(),
    exact = decodeURIComponent(read.path.split('/').at(-1)!);
  if (exact.startsWith('urn:li:') && data.id !== exact)
    fail('STATE_TARGET_MISMATCH', 'LinkedIn returned a different resource URN.');
  context.sameIds(
    [
      String(data.id ?? '')
        .split(':')
        .at(-1),
    ],
    [target],
  );
}

/** The read that shows a LinkedIn write took effect: the created entity, by the ID LinkedIn returned, or the written one. */
function linkedinVerification(
  plan: CompiledRequest,
  result: JsonObject,
  read: (path: string, query?: JsonObject) => CompiledRequest,
): ProviderVerificationRead[] {
  const b = (plan.body ?? {}) as JsonObject;
  const id = String(result.created_id ?? result.headers?.['x-restli-id'] ?? plan.path.split('/').at(-1)),
    sent = b.patch?.$set ?? b,
    // A campaign's targetingCriteria is compared in the form the saved audiences use (src/linkedin-criteria-projection.ts): groups and facet values are unordered.
    expected =
      sent && typeof sent === 'object' && sent.targetingCriteria
        ? {...sent, targetingCriteria: criteriaProjection(sent.targetingCriteria)}
        : sent;
  return [
    {
      read: read(
        plan.method === 'POST' && result.status === 201 ? plan.path + '/' + encodeURIComponent(id) : plan.path,
      ),
      expected,
      id: id.split(':').at(-1)!,
    },
  ];
}

/**
 * Every LinkedIn family whose update is a Rest.li PARTIAL_UPDATE of one entity (POST /rest/{collection}/{id}, `{patch: {$set}}`): an ad account and the
 * campaign groups, campaigns and creatives under it, A/B tests (adExperiments), audience templates (adTargetTemplates), conversion rules (conversions), DSC
 * posts (posts), engagement audiences (dmpSegments), insight-tag domains and insight tags, lead forms and lift tests (r25-update-shapes). The families
 * that take another Rest.li method (create, batch, delete, a finder or an action) are not here.
 */
const linkedinPartialUpdateRoute =
  /^\/rest\/(?:adAccounts\/[^/]+(?:\/(?:adCampaignGroups|adCampaigns|creatives)\/[^/]+)?|(?:adExperiments|adTargetTemplates|conversions|posts|dmpSegments|insightTagDomains|insightTags|leadForms|adLiftTests)\/[^/]+)$/;
/**
 * An entity of those families sent as a plain object of fields is a native Rest.li partial update (r25-update-shapes): `{patch: {$set: fields}}` with
 * X-RestLi-Method PARTIAL_UPDATE, the one form the entity POST accepts (`checks.shape.afterQuery` below, and each family's own check). A null is refused: a
 * field is cleared with the native `$delete`, which a plain object cannot say, and so is a key that starts with `$`. A body that already holds `patch`, or a call
 * that names another Rest.li method, is the caller's native form and stays as sent.
 */
function linkedinPlainUpdate(plan: CompiledRequest): CompiledRequest | undefined {
  const fields = fieldsObject(plan.body),
    method = plan.headers['X-RestLi-Method'];
  if (
    plan.method !== 'POST' ||
    !fields ||
    Object.hasOwn(fields, 'patch') ||
    (method !== undefined && method.toUpperCase() !== 'PARTIAL_UPDATE') ||
    !linkedinPartialUpdateRoute.test(plan.path)
  )
    return undefined;
  const operator = Object.keys(fields).find(k => k.startsWith('$'));
  if (operator !== undefined)
    throw new MirrorError(
      'INVALID_PARAMETER',
      'A plain field name cannot start with $; send the native patch for a $ operator.',
      {field: operator.slice(0, 40)},
    );
  const cleared = Object.keys(fields).find(k => fields[k] === null);
  if (cleared !== undefined)
    throw new MirrorError(
      'INVALID_PARAMETER',
      'A plain field cannot be null. To clear ' + cleared.slice(0, 40) + ' send the native patch with $delete.',
      {field: cleared.slice(0, 40)},
    );
  return {
    ...plan,
    body: {patch: {$set: fields}},
    headers: {...plan.headers, 'X-RestLi-Method': 'PARTIAL_UPDATE'},
    warnings: [
      ...plan.warnings,
      'Plain fields sent as a Rest.li $set: each named field is replaced whole, a nested object included.',
    ],
  };
}
/**
 * Wave 4c (transport and catalog): LinkedIn's part of the catalog compiler (src/compiler.ts). Its parameters go in
 * the query whatever the method; every request carries the LinkedIn-Version and Rest.li protocol headers, and may
 * name a Rest.li method or tunnel an HTTP method (a read stays a read only for a reading method); its keyed paths
 * take their Rest.li encoding before the report job's controls, its planning reads, message ads and insight domains
 * after them.
 */
const linkedinCompile: CompileHooks = Object.freeze({
  queryParameters: true as const,
  request(draft: CompileDraft, input: JsonObject) {
    draft.headers['LinkedIn-Version'] = linkedinVersion(input.api_version);
    draft.headers['X-Restli-Protocol-Version'] = '2.0.0';
    if (input.restli_method) {
      const restli = String(input.restli_method).toUpperCase();
      if (
        ![
          'GET',
          'BATCH_GET',
          'FINDER',
          'GET_ALL',
          'CREATE',
          'BATCH_CREATE',
          'UPDATE',
          'BATCH_UPDATE',
          'PARTIAL_UPDATE',
          'BATCH_PARTIAL_UPDATE',
          'DELETE',
          'BATCH_DELETE',
          'ACTION',
        ].includes(restli)
      )
        throw new MirrorError('INVALID_METHOD_OVERRIDE', 'Unsupported REST.li method.');
      draft.headers['X-RestLi-Method'] = String(input.restli_method);
      draft.readOnly = draft.readOnly && ['GET', 'BATCH_GET', 'FINDER', 'GET_ALL'].includes(restli);
    }
    if (input.http_method_override) {
      const override = String(input.http_method_override).toUpperCase();
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(override))
        throw new MirrorError('INVALID_METHOD_OVERRIDE', 'Unsupported HTTP method override.');
      draft.headers['X-HTTP-Method-Override'] = override;
      draft.method = 'POST';
      draft.readOnly = draft.readOnly && ['GET', 'HEAD'].includes(override);
    }
    return undefined;
  },
  plainUpdate: linkedinPlainUpdate,
  // The fields LinkedIn sets itself are left out of a campaign group's, campaign's or creative's create or update, and named (r25-m13-x-linkedin, L4-22).
  withoutReadOnly: withoutLinkedinReadOnly,
  beforeJob: (plan: CompiledRequest) => linkedinTrackingPlan(linkedinConversionPlan(plan)),
  afterJob: (plan: CompiledRequest) => linkedinDomainPlan(linkedinMessagePlan(linkedinPlanningPlan(plan))),
});

export const linkedinHooks: ProviderHooks = Object.freeze({
  gateway: 'linkedin_native_action',
  // Its creatives and their previews for amcp_ad_previews (src/ad-previews.ts).
  previews: linkedinAdPreviews,
  // The Pages and media an administrator binds to a login on the website (r25-bind-panel): exact path bindings of the connection, proved by a live
  // read each. It declares no `resolve`: a LinkedIn write resolves what it did before (the shared `??` of write-review finds none, and LinkedIn has no
  // `automatic` hook either: its author and media checks are the scope guard's).
  resourceBindings: linkedinBindingHooks,
  compile: linkedinCompile,
  // Wave 4c (transport and catalog): its captured catalog reports 202605 (its li-lms-2026-05 snapshot); it is read at
  // the reviewed version AMCP sends (PRV-02, src/catalog-versions.ts), as that version is when it is read.
  catalog: Object.freeze({
    version: Object.freeze({
      get version() {
        return linkedinDescribedVersion();
      },
      action: linkedinActionVersion,
      capture: currentLinkedInCapture,
      tool: extendLinkedInTool,
    }),
  }),
  checks: Object.freeze({
    enums: linkedinEnumRules,
    shape: Object.freeze({
      // An entity POST is a native PARTIAL_UPDATE patch.
      afterQuery(plan: CompiledRequest, body: JsonObject) {
        assertLinkedInPoliticalIntent(plan, body);
        if (
          plan.method === 'POST' &&
          /^\/rest\/adAccounts\/[^/]+\/[^/]+\/[^/]+$/.test(plan.path) &&
          (!body.patch || plan.headers['X-RestLi-Method']?.toUpperCase() !== 'PARTIAL_UPDATE')
        )
          fail(
            'WRITE_CONTRACT_UNAVAILABLE',
            'LinkedIn entity POST requires a native patch and restli_method PARTIAL_UPDATE.',
          );
      },
      // New campaign groups, campaigns and creatives start paused or as drafts, or ACTIVE (r25-active-campaigns, owner 2026-12-02: the earlier
      // note that LinkedIn never refused it was wrong; this rule did). ACTIVE asks for spend_change_confirmed and allow_activation (the
      // creative's through `writes.activationRule`). Creatives use intendedStatus.
      after(plan: CompiledRequest, body: JsonObject, expect: ExpectState) {
        if (
          !/^\/rest\/adAccounts\/[^/]+\/(adCampaigns|adCampaignGroups|creatives)$/.test(plan.path) ||
          plan.method !== 'POST'
        )
          return;
        const creative = plan.path.endsWith('/creatives');
        if (creative && Object.hasOwn(body, 'status'))
          fail('INVALID_ARGUMENT', 'LinkedIn creatives use intendedStatus; remove the unsupported status field.');
        expect(body, creative ? 'intendedStatus' : 'status', ['PAUSED', 'DRAFT', 'ACTIVE']);
      },
    }),
    state: Object.freeze({target: linkedinStateTarget}),
  }),
  review: Object.freeze({
    volatile: linkedinReviewVolatile,
    // The ad account a create is made in is kept to its identity (R2.5 M1, the ACCOUNT role, L5-01); a read of what a write
    // changes is kept whole, minus the fields of the table above.
    identity: (read: CompiledRequest, d: JsonObject) =>
      readRole(read) === 'account' ? linkedinAccountState(d) : undefined,
    // A verification read keeps the write's versioning headers: its API version and Rest.li protocol.
    verificationHeaders: (plan: CompiledRequest) =>
      Object.fromEntries(
        Object.entries(plan.headers).filter(([k]) => ['LinkedIn-Version', 'X-Restli-Protocol-Version'].includes(k)),
      ),
    verification: linkedinVerification,
    observed: (_read: CompiledRequest, data: JsonObject) =>
      data && typeof data === 'object' && data.targetingCriteria
        ? {...data, targetingCriteria: criteriaProjection(data.targetingCriteria)}
        : data,
  }),
  reads: Object.freeze({
    plannedRead: (p: CompiledRequest) => !!linkedinPlanningRoute(p),
    qualifiedRead: shareAuthorizationRead,
    postRead: (plan: CompiledRequest) => !!linkedinPlanningRoute(plan),
  }),
  scope: Object.freeze({
    authorizers: Object.freeze([
      Object.freeze({
        name: 'linkedin_share_authorization_read',
        stage: 'before_families' as const,
        claims: (p: CompiledRequest) =>
          p.gateway === 'linkedin_native_action' && plainGetRead(p) && shareAuthorizationRead(p),
        authorize: authorizeShareAuthorizationRead,
      }),
      Object.freeze({
        name: 'linkedin_conversion_evidence_read',
        stage: 'before_families' as const,
        claims: (p: CompiledRequest) =>
          p.gateway === 'linkedin_native_action' && p.path === '/rest/conversions' && p.method === 'GET' && p.readOnly,
        authorize: authorizeLinkedInConversionEvidenceRead,
      }),
      Object.freeze({
        name: 'linkedin_ad_preview',
        stage: 'after_families' as const,
        claims: linkedinAdPreviewRead,
        authorize: (p: CompiledRequest, c: Connection, account: string, store: Store) =>
          authorizeLinkedInAdPreview(p, c, store, account),
      }),
      Object.freeze({
        name: 'linkedin_dsc_media_and_post_reads',
        stage: 'after_families' as const,
        claims: linkedinSpecialRequest,
        authorize: (p: CompiledRequest, c: Connection, account: string, store: Store) =>
          authorizeLinkedInSpecial(p, c, store, account),
      }),
    ]),
    resource: linkedinResourceScope,
    // An ad preview names its creative, not its account: the account's creatives finder establishes its ownership.
    ownershipReads: (path: string, _a: string, _c: string, _t: string | undefined, call: ScopeCallBuilder) =>
      path === '/rest/adPreviews'
        ? [
            call('linkedin_rest_ad_accounts_ad_account_id_creatives_get', {
              restli_method: 'FINDER',
              query: {q: 'criteria', pageSize: 100},
            }),
          ]
        : [],
    observe: (plan: CompiledRequest, connection: Connection, account: string, data: unknown, store: Store) =>
      observeLinkedInCreatives(plan, connection, store, account, data),
  }),
  paging: Object.freeze({
    nextPage(plan: CompiledRequest, response: unknown, next: CompiledRequest) {
      const d = obj(response);
      if (plan.path === '/rest/adAnalytics') {
        linkedInAnalyticsRows(response);
        return null;
      }
      // Search and criteria finders page by cursor: the next page's pageToken is metadata.nextPageToken, and a page
      // without one is the last (Microsoft Learn, "Create and Manage Creatives", li-lms-2026-05). Older finders page by
      // start and count against paging.total.
      const token = obj(d.metadata).nextPageToken;
      if (token !== undefined && token !== null && (typeof token !== 'string' || !token))
        throw new MirrorError('UNKNOWN_PAGINATION', 'LinkedIn returned a malformed page cursor.');
      if (typeof token === 'string') {
        if (plan.query.start !== undefined)
          throw new MirrorError('UNKNOWN_PAGINATION', 'LinkedIn returned a page cursor for a read paged by offset.');
        next.query.pageToken = token;
        return next;
      }
      if (plan.query.pageSize !== undefined || plan.query.pageToken !== undefined) return null;
      const paging = d.paging;
      if (!paging || Number(paging.start) + Number(paging.count) >= Number(paging.total)) return null;
      next.query.start = Number(paging.start) + Number(paging.count);
      return next;
    },
  }),
  // The account read is the ad account entity, with the reviewed LinkedIn version and Rest.li 2.0.
  accountRead: Object.freeze({
    plan(read: CompiledRequest, id: string) {
      read.path = '/rest/adAccounts/' + id;
      read.headers = {'LinkedIn-Version': linkedinVersion(), 'X-Restli-Protocol-Version': '2.0.0'};
      return read;
    },
  }),
  // Queries are Rest.li 2.0 encoded. LinkedIn names created entities in x-restli-id and documents only the status of a
  // tracking parameter create (201) or replace (200), keyed by the path; lead form IDs are 64-bit longs. Callers record
  // x-li-uuid (x-li-request-id on older responses) and x-li-fabric, and a refused version names the one sent.
  wire: Object.freeze({
    search: (query: JsonObject) => linkedinQuery(query),
    deadline: (plan: CompiledRequest) =>
      plan.action === 'AMCP_LINKEDIN_TEMPLATE_READ' && plan.readOnly && plan.method === 'GET'
        ? plan.linkedinTemplateDeadline
        : undefined,
    emptyWrite: (plan: CompiledRequest, response: Response) =>
      (response.status === 200 &&
        plan.method === 'POST' &&
        plan.path === '/rest/videos' &&
        plan.query.action === 'finalizeUpload') ||
      (response.status === 201 && response.headers.has('x-restli-id')) ||
      (plan.method === 'PUT' &&
        /^\/rest\/adTrackingParameters\/[^/]+$/.test(plan.path) &&
        [200, 201].includes(response.status)),
    int64: (plan: CompiledRequest) => /^\/rest\/leadForms(?:\/|$)/.test(plan.path),
    reportData: (plan: CompiledRequest) => plan.path === '/rest/adAnalytics',
    fabric: (response: Response) => providerReference(response.headers.get('x-li-fabric')),
    versionSent: (headers: Record<string, string>) => ({
      api_version_sent: headers['LinkedIn-Version'] ?? null,
      default_version: linkedinDefaultVersion,
    }),
    referenceHeaders: Object.freeze(['x-li-uuid', 'x-li-request-id', 'x-li-fabric']),
    errors: Object.freeze({
      requestId: (header: (name: string) => string | undefined) => header('x-li-uuid') ?? header('x-li-request-id'),
      code: (body: unknown) => errorToken(errorObject(body).code) ?? errorInteger(errorObject(body).serviceErrorCode),
      // HTTP 426: LinkedIn no longer serves the version sent (PRV-02).
      classify: (input: ProviderErrorInput, {base}: ProviderErrorContext): ProviderErrorClass | undefined =>
        !input.inBody && input.status === 426
          ? {...base, code: 'PROVIDER_VERSION_UNSUPPORTED', layer: 'api_version', retryable: false, documented: true}
          : undefined,
    }),
  }),
  // Writes and campaigns (wave 4c): the guided lead generation recipe.
  campaign: Object.freeze({
    recipes: Object.freeze([
      Object.freeze({definition: linkedinLeadRecipe, build: buildLinkedinLeadRecipe, context: linkedinLeadContext}),
    ]),
    // A campaign group, its campaigns and their creatives, read and recreated paused (src/campaign-clone.ts).
    clone: Object.freeze({build: linkedinClone, finish: linkedinCloneFinish}),
    // A lead launch's campaign group, campaign and creative activated in turn, gated on its lead form's state.
    activation: Object.freeze({
      steps: linkedinActivationSteps,
      record: linkedinActivationRecord,
      gates: linkedinActivationGates,
    }),
    // The lead generation pack's lead form, read through its owner finder (src/campaign-preflight.ts).
    preflight: Object.freeze({
      prerequisites: (
        plan: CompiledRequest,
        {service, actor, connectionId}: CampaignPreflightContext,
        _deferredPaths: string[],
        declared: string[],
      ) => linkedinRecipePrerequisites(service, actor, plan, connectionId, declared),
    }),
    // The lead generation pack's lead form, as its eligibility shows it (src/recipe-eligibility.ts).
    dependencyEvidence: linkedinDependencyEvidence,
  }),
  // A create on an ad account reads the account (src/write-snapshots.ts).
  writes: Object.freeze({
    // "Set field F to V on these entities" (src/bulk-edits.ts, r25-bulk-edits).
    bulk: linkedinBulk,
    // Its response contract for the one mutation (src/write-outcome.ts).
    confirms: linkedinConfirms,
    // The summary names a POST to a collection a create and a POST to an entity an update, as Rest.li does.
    operation: linkedinOperation,
    accountPath: /^\/rest\/adAccounts\/[^/]+/,
    // r25-m13-x-linkedin (L4-25; owner 2026-09-29, extended 2026-12-02): a campaign created ACTIVE may sit under a campaign group, and a creative under a
    // campaign, that the review reads PAUSED or DRAFT (src/paused-parents.ts, the facts in src/provider-adapters.ts): nothing under it serves, so it needs
    // no spend_change_confirmed. Under ACTIVE ones it is allowed with the flag, and a parent that was not read refuses. A campaign reads its group whatever
    // its own status (r25-live63-fixes: the cover has no condition on it); a creative reads its campaign only when created ACTIVE (it carries no spend).
    snapshots: linkedinParentSnapshots,
    pausedChildCreation: pausedParentCover,
    activatesUnderServingParent: activeUnderServingParent,
    impact: (plan: CompiledRequest, state: unknown[]) => servingChildImpact('linkedin', plan, state),
    // The owner's spending policy (src/spend-policy.ts): a creative spells activation as its intendedStatus.
    activationRule: (plan: CompiledRequest) =>
      /^\/rest\/adAccounts\/[^/]+\/creatives(?:\/[^/]+)?$/.test(plan.path)
        ? {field: 'intendedStatus', active: ['ACTIVE']}
        : undefined,
  }),
  // Wave 4c round 6 (w4c-arc6-versions): the LinkedIn-Version it sends, each answer src/linkedin-version.ts's own (the
  // explicit, AMCP_LINKEDIN_API_VERSION or default version, read at each call, and the reviewed table).
  versions: Object.freeze({
    current: linkedinDescribedVersion,
    header: 'LinkedIn-Version',
    request: linkedinVersion,
    stored: linkedinStoredVersion,
    reviewed: linkedinVersions,
    // 202609 stays reachable as the way back (AMCP_LINKEDIN_API_VERSION), as Meta keeps v25.0.
    configurable: linkedinVersions.map(v => v.version),
    status: linkedinVersionStatus,
  }),
  // Wave 4c round 6 (w4c-arc6-tables): its rows of the shared tables (src/provider-hooks.ts orders them).
  // Its programs AMCP lists but never checks (src/discovery-programs.ts).
  programs: linkedinPrograms,
  // Its top-level parameters (src/parameters.ts): its account aliases, its Rest.li controls and JSON bodies only.
  parameters: Object.freeze({
    accountAliases: Object.freeze(['account_id', 'ad_account_id']),
    platformControls: Object.freeze(['restli_method', 'http_method_override', 'body_format', 'api_version']),
    encodedBody: true as const,
    onlyValue: Object.freeze({
      parameter: 'body_format',
      value: 'json',
      refusal: (parameter: string) =>
        new MirrorError(
          'UNSUPPORTED_PARAMETER',
          'LinkedIn form query tunneling is not implemented; use JSON requests.',
          {
            parameter,
          },
        ),
    }),
  }),
  // Wave 4c round 6 (w4c-arc6-workspace): the reviewed media upload's organization owners and resumable video transfers
  // (src/media-upload.ts).
  media: Object.freeze({
    assertOrganization: assertLinkedInOrganization,
    organizationOf: linkedinAccountOrganization,
    transfer: linkedInTransfer,
    resumeReason: linkedInResumeReason,
    assertResume: assertLinkedInResume,
    assertWaiting: assertLinkedInWaiting,
    partId: linkedInPartId,
  }),
  // Wave 4c round 6 (w4c-arc6-catalog): its conditional programs, Media Planning's forecast and Audience Insights
  // (src/conditional-programs.ts).
  conditionalPrograms: linkedinConditionalPrograms,
});

const childCreateRoute = /^(\/rest\/adAccounts\/[^/]+)\/(adCampaigns|creatives)$/;
/**
 * The reads of a campaign (any status) or a creative created ACTIVE (r25-m13-x-linkedin, L4-25): the ad account every create reads, then the campaign group the
 * campaign names (`campaignGroup`) or the campaign the creative names (`campaign`), each by the URN's number and under the account's own path, so that the
 * paused-parent rule can judge what they show (src/paused-parents.ts) and a parent that changes between prepare and execute changes the state hash. Undefined for
 * every other write, which keeps the reads it had. A campaign created PAUSED or DRAFT reads its group too since r25-live63-fixes: it carries a budget and a bid, which
 * a group read PAUSED or DRAFT covers (gate 63's live check of 2026-12-08); a creative carries no spend, so one created PAUSED or DRAFT still needs no parent.
 */
function linkedinParentSnapshots(plan: CompiledRequest, base: StateReadBuilder): CompiledRequest[] | undefined {
  const route = plan.method === 'POST' ? childCreateRoute.exec(plan.path) : null,
    body = obj(plan.body);
  if (!route) return undefined;
  const campaign = route[2] === 'adCampaigns',
    parent = new RegExp(
      '^urn:li:' + (campaign ? 'sponsoredCampaignGroup' : 'sponsoredCampaign') + ':(\\d{1,20})$',
    ).exec(String(campaign ? body.campaignGroup : body.campaign))?.[1];
  if (parent === undefined || (!campaign && body.intendedStatus !== 'ACTIVE')) return undefined;
  return [
    {...base(route[1]!), stateRole: 'account'},
    base(route[1] + (campaign ? '/adCampaignGroups/' : '/adCampaigns/') + parent),
  ];
}

// Writes and campaigns (wave 4c): moved verbatim from confirmedMutationResult (src/write-outcome.ts).
/** A create returns 201 with its x-restli-id; any other write 204. */
function linkedinConfirms(_plan: CompiledRequest, result: TransportResult, {hasId}: MutationResponse): boolean {
  return result.status === 201 ? hasId(result.headers['x-restli-id']) : result.status === 204;
}
/**
 * What a LinkedIn write does for the review's summary (R2.5 S2-2), as Rest.li builds its URLs: a collection is
 * /rest/{collection} and an entity /rest/{collection}/{key}, so a path alternates the two (a collection below an entity is
 * /rest/{collection}/{key}/{collection}), and a POST to a collection creates (Rest.li's CREATE) while a POST to an entity
 * updates it (PARTIAL_UPDATE). Before this, only the account's own collections read as creates. A POST whose headers name
 * another Rest.li method is no create (the summary applies that guard to every declaration).
 */
function linkedinOperation(plan: CompiledRequest): DeclaredOperation | undefined {
  const parts = plan.path.split('/').filter(Boolean);
  if (plan.method !== 'POST' || parts[0] !== 'rest' || parts.length % 2 !== 0) return undefined;
  // A BATCH_CREATE lists what it creates under elements, and a CREATE is one entity (R2.5 S3-2).
  const batch = Object.entries(plan.headers ?? {}).some(
      ([name, value]) => /^x-restli-method$/i.test(name) && String(value).trim().toUpperCase() === 'BATCH_CREATE',
    ),
    elements = batch ? obj(plan.body).elements : undefined;
  return {operation: 'create', count: Array.isArray(elements) ? elements.length : undefined};
}
