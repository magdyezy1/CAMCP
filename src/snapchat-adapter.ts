import type {
  CatalogHooks,
  ContractHooks,
  ExpectState,
  ProviderHooks,
  ProviderVerificationRead,
  RefreshRequest,
  ScopeCallBuilder,
  ScopeContext,
  StateTarget,
} from './provider-adapter.js';
import type {Action, CompiledRequest, Connection, Credentials, DeclaredOperation, JsonObject} from './types.js';
import {snapchatEnumRules} from './snapchat-enums.js';
import {snapchatReviewVolatile} from './snapchat-review-volatile.js';
import type {Store} from './store.js';
import type {TransportResult} from './transport.js';
// The write-shape and state refusals keep the write stages' own helpers (src/write-common.ts).
import {fail, object} from './write-common.js';
import {assertTextLimits, textsOver, type TextLimit} from './text-limits.js';
import {activeUnderServingParent, pausedParentChildStatuses, pausedParentCover} from './paused-parents.js';
import {snapAdCreativePaths} from './snapchat-ad-creatives.js';
import {assertSnapLeadCreativeRefs, assertSnapLeadForms, snapLeadFormProjection} from './snapchat-lead-forms.js';
import {
  assertSnapSegmentUpdates,
  assertSnapSegments,
  snapSegmentProjection,
  snapSegmentState,
} from './snapchat-segments.js';
import {snapchatPlanningPlan, snapchatPlanningRoute} from './snapchat-planning-reads.js';
import {MirrorError} from './errors.js';
import {errorObject, errorToken} from './provider-error-core.js';
import {normalizeAccount} from './account-id.js';
import {authorizeSnapCatalogComparisonRead, snapCompareMarker} from './snapchat-catalog-reads.js';
import {snapchatRejectionIsNonApplied} from './snapchat-write-rejection.js';
import {snapCatalogCreated, snapCatalogWriteActions, snapOwnOrganization} from './snapchat-catalogs.js';
import {snapProductFeedCreated} from './snapchat-product-feeds.js';
import {snapProductSetCreated} from './snapchat-product-sets.js';
import type {CreatedLookupContext} from './provider-adapter.js';
import {
  snapchatOrganizationPixels,
  snapchatOwnedFor,
  snapchatRenewalChain,
  snapchatScopedResource,
} from './snapchat-scope.js';
import {snapchatRoute} from './snapchat-business-api.js';
import {resolveSnapchatAttached} from './snapchat-attached.js';
// Writes and campaigns (wave 4c).
import {
  buildSnapchatLeadRecipe,
  buildSnapchatTrafficRecipe,
  snapchatDependencyEvidence,
  snapchatLeadContext,
  snapchatLeadRecipe,
  snapchatTrafficContext,
  snapchatTrafficRecipe,
} from './snapchat-traffic-recipe.js';
import {snapAdCreativePrerequisites, snapAdLeadFormFollowUps} from './snapchat-ad-creatives.js';
import {assertSnapCreativeReferences} from './snapchat-lead-forms.js';
import {snapchatAffectedAdsDisclosure} from './snapchat-affected-ad-pages.js';
import {snapchatAccountStateReads, snapchatStateReads} from './snapchat-state-reads.js';
import {
  snapchatOmittedMoney,
  snapchatUnchangedFields,
  snapchatWithoutUnchanged,
  snapchatWriteImpact,
} from './snapchat-write-impact.js';
import {snapchatClone} from './snapchat-campaign-clone.js';
import {snapchatActivationGates, snapchatActivationSteps} from './snapchat-recipe-activation.js';
import {snapchatPreflight} from './snapchat-preflight.js';
import {snapchatPixelLookups} from './snapchat-pixel-ownership.js';
import {assertSnapSquadCreate, skadnetworkEcho} from './snapchat-squad-create.js';
import type {MutationResponse} from './provider-adapter.js';
// Wave 4c round 6 (w4c-arc6-catalog).
import {snapchatCatalogIngestion} from './snapchat-catalog-ingestion.js';
import {snapchatAdPreviews} from './snapchat-ad-previews.js';
import {fieldsObject, jsonPatchOps, parentFromRecords} from './plain-update.js';
import {snapchatBulk} from './snapchat-bulk-edits.js';

const obj = (v: unknown): JsonObject => (v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : {});
/**
 * The routes whose path names a parent that each record of the body also names (r25-update-shapes item 1, the Snapchat docs' request bodies):
 * the route template, the body's list and the record field, which is also the name of the path value. The create and the replacement share each
 * template. An organization's records are not here: its catalog and pixel routes already compare the path and the body (src/snapchat-catalogs.ts).
 */
const snapRecordParents: Record<string, {records: string; field: string; soft?: true}> = {
  '/v1/campaigns/{campaign_id}/adsquads': {records: 'adsquads', field: 'campaign_id'},
  '/v1/adsquads/{ad_squad_id}/ads': {records: 'ads', field: 'ad_squad_id'},
  // A product set's records hold only name and filter (src/snapchat-product-sets.ts), so no product-set route is here; a feed's name its catalog.
  '/v1/catalogs/{catalog_id}/product_feeds': {records: 'product_feeds', field: 'catalog_id'},
  // The organization pixel rename (src/snapchat-pixel-names.ts): its records carry organization_id. Filled only when the path leaves it out; a clash
  // keeps that family's own refusal (`soft`).
  '/v1/organizations/{organization_id}/pixels': {records: 'pixels', field: 'organization_id', soft: true},
};
/**
 * A PATCH sent as a plain object of fields is a JSON Patch list that replaces each top-level field (r25-update-shapes item 2); where the review's
 * read shows a field absent it becomes an `add` there (src/snapchat-write-impact.ts, src/snapchat-nested-updates.ts). Every route's PATCH takes
 * only a JSON Patch list, so a plain object was refused before and nothing a list could not say is accepted now.
 */
function snapchatPlainUpdate(plan: CompiledRequest): CompiledRequest | undefined {
  const fields = plan.method === 'PATCH' ? fieldsObject(plan.body) : undefined;
  return fields
    ? {
        ...plan,
        body: jsonPatchOps(fields),
        plainFields: true,
        warnings: [
          ...plan.warnings,
          'Plain fields sent as a JSON Patch: each named field is replaced whole, a nested object included.',
        ],
      }
    : undefined;
}
/** The list read that establishes ownership of each scoped entity kind. */
const kindLists: Record<string, string> = {
  campaigns: 'snapchat_campaign_list',
  adsquads: 'snapchat_adsquad_list',
  ads: 'snapchat_ad_list',
  creatives: 'snapchat_creative_list',
  media: 'snapchat_media_list',
  pixels: 'snapchat_pixel_list',
  lead_generation_forms: 'snapchat_lead_generation_forms_list',
  segments: 'snapchat_audience_list',
};
/**
 * Snapchat's resource scope, after the account path: an entity of a global ID the account owns, or the pixel list of
 * the organization the account's own read named.
 */
function snapchatResourceScope(
  plan: CompiledRequest,
  connection: Connection,
  id: string,
  {decoded, store}: ScopeContext,
) {
  const resource = snapchatScopedResource(plan.path);
  if (resource && store.ownsResource(connection, id, resource)) return true;
  const organization = plan.method === 'GET' && snapchatOrganizationPixels(decoded);
  return !!organization && store.ownsResource(connection, id, 'organizations/' + organization);
}
/** Ownership learned from the account's own entity lists, its own read and fresh reads of owned entities. */
function observeSnapchat(plan: CompiledRequest, connection: Connection, id: string, data: unknown, store: Store) {
  const d = data as JsonObject;
  const failed = (status: unknown) =>
    status !== undefined && (typeof status !== 'string' || status.toUpperCase() !== 'SUCCESS');
  const usable = (wrapped: unknown): wrapped is JsonObject => {
    if (!wrapped || typeof wrapped !== 'object' || Array.isArray(wrapped)) return false;
    const value = wrapped as JsonObject;
    return !value.error && !failed(value.sub_request_status);
  };
  if (failed(d?.request_status) || d?.error || (Array.isArray(d?.errors) && d.errors.length)) return;
  const m =
    /^\/v1\/adaccounts\/[^/]+\/(campaigns|adsquads|ads|creatives|media|pixels|lead_generation_forms|segments)$/.exec(
      plan.path,
    );
  const kind = m?.[1];
  if (kind && Array.isArray(d?.[kind]))
    for (const wrapped of d[kind]) {
      if (!usable(wrapped)) continue;
      const entity = wrapped[kind === 'media' ? 'media' : kind.slice(0, -1)] ?? wrapped;
      // Account segment lists also show segments shared from other accounts; only the account's own are owned.
      if (
        typeof entity?.id === 'string' &&
        /^[\w-]+$/.test(entity.id) &&
        (entity.ad_account_id === undefined
          ? kind !== 'segments'
          : typeof entity.ad_account_id === 'string' && entity.ad_account_id === id)
      )
        store.rememberResource(connection, id, kind + '/' + entity.id, snapchatOwnedFor(kind));
    }
  // The account's own read names its organization; that binds only the organization's pixel list (S6).
  const own = /^\/v1\/adaccounts\/([\w-]+)$/.exec(plan.path)?.[1],
    account =
      own && String(d?.request_status).toUpperCase() === 'SUCCESS' && usable(d.adaccounts?.[0])
        ? d.adaccounts[0].adaccount
        : undefined;
  if (
    own &&
    normalizeAccount(plan.gateway, own) === id &&
    account?.id === own &&
    typeof account.organization_id === 'string' &&
    /^[\w-]{1,64}$/.test(account.organization_id)
  )
    store.rememberResource(connection, id, 'organizations/' + account.organization_id);
  // A read of an entity authorize() already required ownership for keeps that ownership fresh when the
  // provider names the owning account, or a parent this login still owns. It never learns a new ID.
  const single = /^\/v1\/(campaigns|adsquads|ads|creatives|media|lead_generation_forms|segments)\/([\w-]+)$/.exec(
    plan.path,
  );
  if (single && String(d?.request_status).toUpperCase() === 'SUCCESS') {
    const kind = single[1]!,
      wrapped = d[kind]?.[0],
      entity = usable(wrapped) ? wrapped[kind === 'media' ? 'media' : kind.slice(0, -1)] : undefined,
      parentField = kind === 'adsquads' ? 'campaign_id' : kind === 'ads' ? 'ad_squad_id' : undefined;
    const confirmed = parentField
      ? typeof entity?.[parentField] === 'string' &&
        store.ownsResource(connection, id, (kind === 'adsquads' ? 'campaigns/' : 'adsquads/') + entity[parentField])
      : entity?.ad_account_id === id;
    if (entity?.id === single[2] && confirmed)
      store.rememberResource(connection, id, kind + '/' + single[2], snapchatOwnedFor(kind));
  }
}
/** Ownership of what a verified creation made: each successful row the account (or the parent in the path) owns. */
function observeSnapchatCreated(
  plan: CompiledRequest,
  connection: Connection,
  id: string,
  d: JsonObject,
  store: Store,
) {
  const match =
    /^\/v1\/(?:adaccounts\/[^/]+\/(campaigns|adsquads|ads|creatives|media|lead_generation_forms|segments)|adaccounts\/[^/]+\/(media)_copy|campaigns\/[^/]+\/(adsquads)|adsquads\/[^/]+\/(ads))$/.exec(
      plan.path,
    );
  const kind = match?.slice(1).find(Boolean);
  if (!kind || String(d?.request_status).toUpperCase() !== 'SUCCESS' || !Array.isArray(d[kind])) return;
  for (const row of d[kind]) {
    const entity = row[kind === 'media' ? 'media' : kind.slice(0, -1)];
    if (
      String(row.sub_request_status).toUpperCase() !== 'SUCCESS' ||
      typeof entity?.id !== 'string' ||
      !/^[-\w]+$/.test(entity.id)
    )
      continue;
    if (entity.ad_account_id !== undefined && entity.ad_account_id !== id) continue;
    const parent = /^\/v1\/(campaigns|adsquads)\/([^/]+)\//.exec(plan.path);
    if (
      parent &&
      entity[parent[1] === 'campaigns' ? 'campaign_id' : 'ad_squad_id'] !== undefined &&
      entity[parent[1] === 'campaigns' ? 'campaign_id' : 'ad_squad_id'] !== parent[2]
    )
      continue;
    store.rememberResource(connection, id, kind + '/' + entity.id, snapchatOwnedFor(kind));
  }
}
/**
 * Creative text limits (r25-snap-shapes item 5, decision d, owner 2026-12-02), from Snap's Creatives page,
 * https://developers.snap.com/marketing-api/Ads-API/creatives (read 2026-12-02): headline 34, brand_name 32, name 375. The page does not say
 * how Snapchat counts, so AMCP counts UTF-16 units (src/text-limits.ts). Chat texts, 500 each (same page):
 * chat_properties.additional_messages[].text and chat_properties.default_responses[].text.
 */
const snapCreativeTextLimits = Object.freeze({headline: 34, brand_name: 32, name: 375});
function snapCreativeTexts(row: unknown, prefix: string): TextLimit[] {
  const chat: JsonObject = (row as JsonObject | undefined)?.chat_properties ?? {};
  return [
    ...textsOver(row, snapCreativeTextLimits, prefix),
    ...(['additional_messages', 'default_responses'] as const).flatMap(list =>
      Array.isArray(chat[list])
        ? chat[list].flatMap((item: unknown, i: number) =>
            textsOver(item, {text: 500}, prefix + 'chat_properties.' + list + '[' + i + '].'),
          )
        : [],
    ),
  ];
}
export function assertSnapCreativeText(plan: CompiledRequest, body: JsonObject) {
  if (!/\/creatives(?:\/[^/]+)?$/.test(plan.path)) return;
  const over: TextLimit[] = [];
  if (['POST', 'PUT'].includes(plan.method) && Array.isArray(body.creatives))
    (body.creatives as unknown[]).forEach((row, i) => over.push(...snapCreativeTexts(row, 'creatives[' + i + '].')));
  if (plan.method === 'PATCH' && Array.isArray(plan.body))
    for (const op of plan.body)
      if (op && ['add', 'replace'].includes(op.op) && typeof op.path === 'string')
        over.push(...snapCreativeTexts({[op.path.slice(1)]: op.value}, ''));
  assertTextLimits(over, 'https://developers.snap.com/marketing-api/Ads-API/creatives');
}
/**
 * Snapchat's write shape after the generic checks: 1–25 native records per creation, each new serving entity paused
 * unless its parent is read as paused (paused-parents.ts), lead forms, segments and lead creatives by their own
 * contracts, segment updates, and JSON Patch operations of a PATCH.
 */
function snapchatWriteShape(plan: CompiledRequest, body: JsonObject, expect: ExpectState) {
  assertSnapCreativeText(plan, body);
  if (plan.method === 'POST') {
    const kind = plan.path.split('/').at(-1)!;
    if (!Array.isArray(body[kind]) || !body[kind].length || body[kind].length > 25)
      fail('MISSING_PAYLOAD', 'Provide 1–25 native ' + kind + ' records.');
    if (kind === 'lead_generation_forms') assertSnapLeadForms(plan, body[kind]);
    else if (kind === 'segments') assertSnapSegments(plan, body[kind]);
    else if (kind === 'creatives') assertSnapLeadCreativeRefs(body[kind]);
    // r25-active-campaigns (owner 2026-12-02, "every platform"): a campaign may also start ACTIVE; it asks for spend_change_confirmed and the
    // owner's allow_activation, as every ACTIVE create does (src/preflight.ts, src/spend-policy.ts).
    else
      for (const row of body[kind])
        expect(object(row), 'status', pausedParentChildStatuses(plan) ?? ['PAUSED', 'ACTIVE']);
    if (kind === 'adsquads') assertSnapSquadCreate(plan);
  }
  if (plan.method === 'PUT' && /^\/v1\/adaccounts\/[^/]+\/segments$/.test(plan.path)) {
    if (!Array.isArray(body.segments) || !body.segments.length || body.segments.length > 25)
      fail('MISSING_PAYLOAD', 'Provide 1–25 native segments records.');
    assertSnapSegmentUpdates(plan, body.segments);
  }
  if (plan.method === 'PATCH') {
    if (
      !Array.isArray(plan.body) ||
      !plan.body.length ||
      plan.body.length > 25 ||
      plan.body.some(
        op =>
          !op ||
          !['add', 'remove', 'replace', 'test'].includes(op.op) ||
          typeof op.path !== 'string' ||
          !/^\/[a-zA-Z0-9_/-]+$/.test(op.path) ||
          op.path.split('/').some((part: string) => ['__proto__', 'constructor', 'prototype'].includes(part)) ||
          (op.op !== 'remove' && !Object.hasOwn(op, 'value')),
      )
    )
      fail('INVALID_PATCH', 'Use 1–25 native JSON Patch add, remove, replace or test operations.');
  }
}
/** A Snapchat entity read returns one exact record; a creative or lead form names the selected ad account. */
function snapchatStateTarget(read: CompiledRequest, _result: TransportResult, data: JsonObject, context: StateTarget) {
  const target = context.target(),
    kind = read.path.split('/').at(-2)!,
    rows = data[kind];
  if (!Array.isArray(rows) || rows.length !== 1)
    fail('STATE_READ_FAILED', 'Snapchat must return one exact target record.');
  const singular = kind === 'adsquads' ? 'adsquad' : kind === 'media' ? 'media' : kind.slice(0, -1);
  context.sameIds(
    rows.map((r: JsonObject) => (r[singular] ?? r).id),
    [target],
  );
  if (
    ['creatives', 'lead_generation_forms'].includes(kind) &&
    (rows[0][singular] ?? rows[0]).ad_account_id !== context.id
  )
    fail(
      'ACCOUNT_SCOPE_MISMATCH',
      'The creative or lead form must explicitly belong to the selected Snapchat ad account.',
    );
}

/**
 * A Snapchat ad account as a review keeps it (Snapchat S9): what a write under it depends on, not its billing centre,
 * funding sources, cells or invoicing arrangements. The state hash covers these fields, so a change of currency or
 * status still invalidates a review.
 */
export const snapAccountFields = ['id', 'name', 'status', 'currency', 'timezone', 'organization_id', 'type'];
function snapAccountState(account: unknown): unknown {
  if (!account || typeof account !== 'object' || Array.isArray(account)) return account;
  return Object.fromEntries(
    snapAccountFields.filter(k => Object.hasOwn(account, k)).map(k => [k, (account as JsonObject)[k]]),
  );
}
// Snapchat records whose read-back adds provider fields or renames sent ones are compared as projections.
const snapProjections: Record<string, (row: unknown) => unknown> = {
  lead_generation_forms: snapLeadFormProjection,
  segments: snapSegmentProjection,
};
/** The state a review keeps of a Snapchat read: each row's record, segments and ad accounts in their projections. */
function snapchatSnapshot(read: CompiledRequest, d: JsonObject): unknown {
  const kind = read.path.split('/').at(-2)!,
    singular = kind === 'adsquads' ? 'adsquad' : kind === 'media' ? 'media' : kind.slice(0, -1);
  if (!Array.isArray(d[kind])) return d;
  return {
    [kind]: d[kind].map((row: JsonObject) =>
      Object.hasOwn(row, singular)
        ? {
            [singular]:
              kind === 'segments'
                ? snapSegmentState(row[singular])
                : kind === 'adaccounts'
                  ? snapAccountState(row[singular])
                  : row[singular],
          }
        : row,
    ),
  };
}
/** The reads that show Snapchat writes took effect: each returned record, read back by its ID. */
function snapchatVerification(
  plan: CompiledRequest,
  result: JsonObject,
  read: (path: string, query?: JsonObject) => CompiledRequest,
): ProviderVerificationRead[] {
  const b = (plan.body ?? {}) as JsonObject,
    d = result.data ?? {};
  const kind = Object.keys(d).find(k =>
    ['campaigns', 'adsquads', 'ads', 'creatives', 'lead_generation_forms', 'segments'].includes(k),
  );
  if (!kind) return [];
  const singular = kind === 'adsquads' ? 'adsquad' : kind.slice(0, -1);
  // Array-index patches and removes need before/after reconstruction. Do not label partial checks verified.
  if (
    Array.isArray(plan.body) &&
    plan.body.some((p: JsonObject) => !['add', 'replace'].includes(p.op) || !/^\/[A-Za-z_]+$/.test(p.path))
  )
    return [];
  // Snapchat's GET never returns placement_v2 (it reads back as placement:"UNSUPPORTED"). A field no read
  // can observe is compared with the provider's own write response instead; a missing echo stays inconclusive.
  const writeOnly = kind === 'adsquads' ? ['placement_v2'] : [];
  return d[kind].map((r: JsonObject, i: number) => {
    const id = r[singular].id,
      expected = {
        ...(b[kind]?.[i] ??
          (Array.isArray(plan.body)
            ? Object.fromEntries((plan.body as JsonObject[]).map(p => [p.path.slice(1), p.value]))
            : b)),
      },
      acknowledged: Record<string, {sent: unknown; echoed: unknown}> = {},
      unobservable: string[] = [];
    for (const field of writeOnly)
      if (Object.hasOwn(expected, field)) {
        acknowledged[field] = {sent: expected[field], echoed: r[singular]?.[field]};
        delete expected[field];
      }
    // L4-34: the read-back of a created ad squad is not known to show its SKAdNetwork settings either. The write echo is then their only sight, and it
    // shows them in its own shape (src/snapchat-squad-create.ts): what it shows is compared, the rest and an echo without them are listed as unobservable.
    if (kind === 'adsquads' && plan.method === 'POST' && Object.hasOwn(expected, 'skadnetwork_properties')) {
      const {shown, hidden} = skadnetworkEcho(expected.skadnetwork_properties);
      if (Object.keys(shown).length && Object.hasOwn(r[singular] ?? {}, 'skadnetwork_properties')) {
        acknowledged.skadnetwork_properties = {sent: shown, echoed: r[singular].skadnetwork_properties};
        unobservable.push(...hidden);
      } else unobservable.push('skadnetwork_properties');
      delete expected.skadnetwork_properties;
    }
    return {
      read: read('/v1/' + kind + '/' + id),
      expected: (snapProjections[kind]?.(expected) ?? expected) as JsonObject,
      id,
      ...(Object.keys(acknowledged).length ? {acknowledged} : {}),
      ...(unobservable.length ? {unobservable} : {}),
    };
  });
}
/** What a Snapchat verification read shows: its one record, lead forms and segments in their projections. */
function snapchatObserved(plan: CompiledRequest, data: JsonObject): JsonObject {
  const kind = plan.path.split('/').at(-2)!,
    singular = kind === 'adsquads' ? 'adsquad' : kind.slice(0, -1),
    row = data[kind]?.[0]?.[singular];
  return (snapProjections[kind]?.(row) ?? row) as JsonObject;
}

/**
 * Wave 4c (transport and catalog): Snapchat's part of the action contract ledger (src/action-contracts.ts). Its chunked
 * upload: amcp_media sends INIT, each ADD and FINALIZE itself (F-58). A raw ADD or FINALIZE has no upload of AMCP's to
 * continue, so it stays refused; the ledger names the workflow that performs it.
 */
const snapchatContracts: ContractHooks = Object.freeze({
  mediaStep: (plan: CompiledRequest) =>
    plan.method === 'POST' &&
    /^\/(?:us\/)?v1\/media\/[^/]+\/multipart-upload-v2$/.test(plan.path) &&
    ['ADD', 'FINALIZE'].includes(String(plan.query.action))
      ? 'A step of the chunked upload amcp_media performs itself (INIT, each ADD, FINALIZE). Send the file through amcp_media; a raw ' +
        plan.query.action +
        ' is not accepted.'
      : undefined,
});

/**
 * Snapchat's curated spelling (T7; the lead's decision (b) of the review, 2026-11-15): the ad account's read under the word
 * agents use for it, a synonym no generic rule produces. It reaches the canonical action of GET /v1/adaccounts/{ad_account_id};
 * the generator holds it to its own rules (unique, no exact name, a read only).
 */
const snapchatActionAliases = (a: Action): readonly string[] =>
  (a.canonical_name || a.name) === 'snapchat_adaccounts_ad_account_id_get' ? ['snapchat_adaccount_get'] : [];
const snapchatCatalog: CatalogHooks = Object.freeze({aliases: snapchatActionAliases});
/**
 * Snapchat's provider hooks (ARC-01 phase B; registered in src/provider-hooks.ts). Read classification: the planning
 * POSTs, the by-ID entity reads, the audience, bid and forecasting estimates, and the catalog and Ads Library searches.
 * Its scope: the catalog comparison's internal reads, and ownership of the global IDs its account lists and creations
 * show (Snapchat S3, S6). Its gateway checks: an ad's creative paths, its native records and a state read's one record.
 * A review keeps each row's record and verifies each returned record by its ID.
 */
export const snapchatHooks: ProviderHooks = Object.freeze({
  gateway: 'snapchat_native_action',
  catalog: snapchatCatalog,
  // A creative create that names no public profile gets the account's one stored profile (r25-snap-profile).
  automatic: Object.freeze({resolve: resolveSnapchatAttached}),
  // Its ads, their creatives' ownership and their previews for amcp_ad_previews (src/ad-previews.ts).
  previews: snapchatAdPreviews,
  signedLinkFields: (plan: CompiledRequest) =>
    plan.gateway === 'snapchat_native_action' &&
    plan.method === 'GET' &&
    plan.readOnly &&
    !plan.specialTransport &&
    (plan.body === undefined || plan.body === null) &&
    (!plan.origin || plan.origin === 'https://adsapi.snapchat.com') &&
    /^\/v1\/creatives\/[\w-]{1,64}\/creative_preview$/.test(plan.path)
      ? Object.freeze(['creative_preview_link'])
      : [],
  // Wave 4c (transport and catalog): its targeting insight and forecast POSTs are planned as reviewed reads.
  compile: Object.freeze({
    afterJob: snapchatPlanningPlan,
    plainUpdate: snapchatPlainUpdate,
    // A catalog write that names no organization is made in the ad account's own (r25-auto-meta-snap, owner 2026-12-01): the compile cannot
    // read the account, so the path holds a name for it that the review replaces with the organization the account read returns, before the
    // review is fingerprinted (src/snapchat-catalogs.ts); a write that names its organization is as it was.
    pathValues(values: JsonObject, route: string, action: string) {
      // A parent the route names in its path that every record also names is taken from the records (r25-update-shapes item 1): the compiled path,
      // not the records, is what the ownership and paused-parent checks read, and a disagreement is refused.
      const parent = snapRecordParents[route];
      if (parent) {
        const id = parentFromRecords(values[parent.records], parent.field, values[parent.field], !parent.soft);
        if (id !== undefined) values[parent.field] = id;
      }
      if (
        snapCatalogWriteActions.includes(action) &&
        (values.organization_id === undefined || values.organization_id === null || values.organization_id === '')
      )
        values.organization_id = snapOwnOrganization;
    },
  }),
  contracts: snapchatContracts,
  // A token renewal names the callback registered with its OAuth app, which the login must have recorded.
  refresh: Object.freeze({
    request({body}: RefreshRequest, c: Credentials, connection: Connection) {
      if (!c.redirectUri)
        throw new MirrorError(
          'REAUTHORIZATION_REQUIRED',
          'Reconnect Snapchat to record the registered callback required for refresh.',
          {connection_id: connection.id},
          401,
        );
      body.set('redirect_uri', c.redirectUri);
    },
  }),
  checks: Object.freeze({
    enums: snapchatEnumRules,
    // An ad's creative references are checked before anything else (src/snapchat-ad-creatives.ts).
    shape: Object.freeze({
      before: (plan: CompiledRequest) => void snapAdCreativePaths(plan),
      after: snapchatWriteShape,
    }),
    state: Object.freeze({target: snapchatStateTarget}),
  }),
  review: Object.freeze({
    snapshot: snapchatSnapshot,
    verification: snapchatVerification,
    observed: snapchatObserved,
    volatile: snapchatReviewVolatile,
  }),
  scope: Object.freeze({
    authorizers: Object.freeze([
      Object.freeze({
        name: 'snapchat_catalog_comparison_read',
        stage: 'before_families' as const,
        claims: (p: CompiledRequest) => p.gateway === 'snapchat_native_action' && p.action === snapCompareMarker,
        authorize: authorizeSnapCatalogComparisonRead,
      }),
    ]),
    resource: snapchatResourceScope,
    ownershipReads(path: string, _a: string, _c: string, _t: string | undefined, call: ScopeCallBuilder) {
      // An organization's pixel list is readable once the account's own read names the organization (Snapchat S6).
      if (snapchatOrganizationPixels(path)) return [call('snapchat_account_get')];
      const [kind, resource] = snapchatScopedResource(path)?.split('/') ?? [],
        action = kind && kindLists[kind];
      // Only the refused ID comes back, however long the account's list (Snapchat S3: 312 creatives were 52 KB).
      return action ? [call(action, resource && /^[\w-]{1,64}$/.test(resource) ? {result_ids: [resource]} : {})] : [];
    },
    observe: observeSnapchat,
    observeCreated: observeSnapchatCreated,
    // Wave 4c (transport and catalog): a lapsed observation of a scoped entity is renewed from the account's list.
    lapsedResource: snapchatScopedResource,
    // R2.5 field fix (#8): and so is the rest of the chain the refused call reads, before its one retry.
    renewalChain: snapchatRenewalChain,
  }),
  reads: Object.freeze({
    plannedRead: (p: CompiledRequest) => !!snapchatPlanningRoute(p),
    postRead: (_plan: CompiledRequest, pathname: string) =>
      /^\/v1\/adaccounts\/[^/]+\/(?:get_(?:campaigns|adsquads|ads|creatives|media)_by_ids|ad_squad_outcome_estimates_v2|audience_size(?:_v2)?|bid_estimate|targeting_insights|reserved_forecasting)$/.test(
        pathname,
      ) ||
      /^\/v1\/(?:catalogs\/[^/]+\/(?:product_search|products\/search|flights\/search|hotels\/search|facets)|ads_library\/(?:ads|sponsored_content)\/search)$/.test(
        pathname,
      ),
  }),
  paging: Object.freeze({
    nextPage(plan: CompiledRequest, response: unknown, next: CompiledRequest) {
      const d = obj(response);
      const link = d.paging?.next_link ?? d.paging?.next;
      if (!link) return null;
      const url = new URL(link, 'https://adsapi.snapchat.com');
      if (url.origin !== 'https://adsapi.snapchat.com' || url.pathname !== plan.path)
        throw new MirrorError('UNSAFE_PAGINATION_LINK', 'Pagination link changed upstream scope.');
      const paginationKeys = new Set(['cursor', 'offset', 'page', 'page_token']);
      for (const [key, value] of url.searchParams) {
        if (paginationKeys.has(key)) {
          next.query[key] = value;
          continue;
        }
        const original = plan.query[key];
        if (original === undefined || String(original) !== value)
          throw new MirrorError('UNSAFE_PAGINATION_LINK', 'Pagination link changed account scope or report filters.', {
            parameter: key,
          });
      }
      // The server may omit invariant filters from its link; retain them verbatim.
      return next;
    },
  }),
  // The account read returns the ad account wrapped like every entity read (adaccounts[0].adaccount, S8).
  accountRead: Object.freeze({
    plan(read: CompiledRequest, id: string) {
      read.path = '/v1/adaccounts/' + id;
      return read;
    },
    account: (data: JsonObject) => data.adaccounts?.[0]?.adaccount,
  }),
  // Chunked media uploads INIT and FINALIZE as field-only multipart forms; a PATCH body is a JSON Patch; an update's
  // state reads carry their own deadline.
  wire: Object.freeze({
    // The business host (Public Profile API) takes three GET routes only (src/snapchat-business-api.ts).
    route: snapchatRoute,
    fieldUpload: (plan: CompiledRequest) =>
      plan.method === 'POST' &&
      /^\/(?:[a-z]{2}\/)?v1\/media\/[\w-]+\/multipart-upload-v2$/.test(plan.path) &&
      ['INIT', 'FINALIZE'].includes(plan.query.action),
    jsonType: (plan: CompiledRequest) => (plan.method === 'PATCH' ? 'application/json-patch+json' : undefined),
    deadline: (plan: CompiledRequest) => (plan.readOnly && plan.method === 'GET' ? plan.snapUpdateDeadline : undefined),
    reportData: (plan: CompiledRequest) => /\/stats$/.test(plan.path),
    errors: Object.freeze({code: (body: unknown) => errorToken(errorObject(body).error_code)}),
  }),
  // Writes and campaigns (wave 4c): the guided traffic and lead recipes.
  campaign: Object.freeze({
    recipes: Object.freeze([
      Object.freeze({
        definition: snapchatTrafficRecipe,
        build: buildSnapchatTrafficRecipe,
        context: snapchatTrafficContext,
      }),
      Object.freeze({definition: snapchatLeadRecipe, build: buildSnapchatLeadRecipe, context: snapchatLeadContext}),
    ]),
    // A campaign, its ad squads and their ads, read and recreated paused (src/campaign-clone.ts).
    clone: Object.freeze({build: snapchatClone}),
    // A launch's campaign, ad squad and ad activated in turn, gated on the ad's creative review.
    activation: Object.freeze({steps: snapchatActivationSteps, gates: snapchatActivationGates}),
    // A plan step's symbolic predecessor ID, its ad squads' pixels and its ads' creatives (src/campaign-preflight.ts).
    preflight: snapchatPreflight,
    // Its recipes' existing creative and lead form, as their eligibility shows them (src/recipe-eligibility.ts).
    dependencyEvidence: snapchatDependencyEvidence,
  }),
  // Its parts of the reviewed write lifecycle (src/write-review.ts): ScopeGuard learns ownership from each of its state
  // reads; an ad's lead form is read after its creative, and its creatives' prerequisites are checked after every read;
  // an edited creative's references must be the account's, and the ads a creative edit changes are listed.
  writes: Object.freeze({
    // "Set field F to V on these entities" (src/bulk-edits.ts, r25-bulk-edits).
    bulk: snapchatBulk,
    // Its response contract for the one mutation (src/write-outcome.ts).
    confirms: snapchatConfirms,
    // A long record list's parts of 25 under one approval (src/write-groups.ts).
    batch: snapchatBatch,
    // Its updates and patches read each target; a create reads its parent collection or its account and dependencies.
    snapshots: snapchatStateReads,
    accountPath: /^\/v1\/adaccounts\/[^/]+/,
    accountSnapshots: snapchatAccountStateReads,
    observeState: true as const,
    dependentReads: snapAdLeadFormFollowUps,
    // A raw ad squad create names only pixels its ad account owns; the pixel list is read at prepare (r25-m13-snapchat-safety, L4-36).
    prerequisiteLookups: snapchatPixelLookups,
    prerequisites: (plan: CompiledRequest, values: unknown[]) => snapAdCreativePrerequisites(plan, values),
    ownedReferences: assertSnapCreativeReferences,
    affectedAds: snapchatAffectedAdsDisclosure,
    // A request writes a list of records, and a creative edit or segment replacement changes more than its target.
    recordCount: (body: JsonObject, kind: string) => (Array.isArray(body[kind]) ? body[kind].length : undefined),
    impact: snapchatWriteImpact,
    // A new ad squad or ad created ACTIVE under parents the review reads as serving serves at once, so it asks for the spend flag (item 4).
    activatesUnderServingParent: activeUnderServingParent,
    // r25-m13-x-linkedin (owner 2026-11-19, on every provider the API allows): one created ACTIVE under a parent the review reads PAUSED (an ad: its
    // ad squad or its campaign) serves nothing, so it asks no spend flag. The owner's allow_activation still refuses it.
    pausedChildCreation: pausedParentCover,
    // Snapchat creates with a POST and updates with a PUT or a PATCH: every POST its review accepts creates, one entity for
    // each record of the list its route takes (R2.5 S2-2, S3-2).
    operation: snapchatOperation,
    // The owner's spending policy (src/spend-policy.ts): the caps a campaign PUT clears by leaving them out.
    omittedMoney: snapchatOmittedMoney,
    unchangedFields: snapchatUnchangedFields,
    withoutUnchanged: snapchatWithoutUnchanged,
    // A refusal in a 200 answer whose every sub-request is ERROR with its reason applied nothing (r25-catalog-live-fixes, finding 2).
    rejectionIsNonApplied: snapchatRejectionIsNonApplied,
    // A lost create of a catalog, product feed or product set is looked up again by name (finding 3).
    createdLookup: (plan: CompiledRequest, _read: unknown, context?: CreatedLookupContext) =>
      snapCatalogCreated(plan, context) ??
      snapProductFeedCreated(plan, context) ??
      snapProductSetCreated(plan, context),
  }),
  // Wave 4c round 6 (w4c-arc6-versions): what tools/list and amcp_tool_help say of its gateway (src/tool-notes.ts);
  // its captured LIST_ACTIONS lists 25 actions a page by `cursor` in its own envelope (src/introspection.ts).
  notes: Object.freeze({
    description: 'Run one Snapchat Marketing API action by name; LIST_ACTIONS and DESCRIBE_ACTION find it.',
    routing: true as const,
  }),
  listing: Object.freeze({defaultLimit: 25, cursorPages: true as const}),
  // Wave 4c round 6 (w4c-arc6-tables): its rows of the shared tables (src/provider-hooks.ts orders them). Its top-level
  // parameters (src/parameters.ts): its account aliases, and the native limit of its stats and reports.
  parameters: Object.freeze({
    accountAliases: Object.freeze(['ad_account_id', 'account_id']),
    nativeLimit: Object.freeze(/stats|report/i),
  }),
  // Wave 4c round 6 (w4c-arc6-catalog): its catalog destination's projection, the supplied rows its read-only
  // comparison reads (src/catalog-ingestion.ts).
  catalogProjection: snapchatCatalogIngestion,
  // Moved verbatim from the creative library's asset view (src/creative-library.ts), which asks the asset's platform:
  // an uploaded image or video of a Snapchat account has its Top Snap usage read.
  mediaUsage: (p: JsonObject) =>
    ['image', 'video'].includes(p.media_type) &&
    [p.account_id, p.media_id].every(
      v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
    ) &&
    typeof p.uploaded_sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(p.uploaded_sha256)
      ? {supported: true, kind: 'snapchat_top_snap', views: ['snapchat_top_snap']}
      : undefined,
});

// Writes and campaigns (wave 4c): moved verbatim from confirmedMutationResult (src/write-outcome.ts).
/** Every record of the request succeeded with its ID; a delete returns none. */
function snapchatConfirms(
  plan: CompiledRequest,
  _result: TransportResult,
  {data: d, body: b, segments, last, hasId}: MutationResponse,
): boolean {
  if (String(d.request_status).toUpperCase() !== 'SUCCESS') return false;
  const kind = [...segments]
      .reverse()
      .find(k => ['campaigns', 'adsquads', 'ads', 'creatives', 'lead_generation_forms', 'segments'].includes(k))!,
    rows = d[kind];
  if (plan.method === 'DELETE') return Array.isArray(rows) && rows.length === 0;
  const singular = kind === 'adsquads' ? 'adsquad' : kind.slice(0, -1),
    expected = Array.isArray(b[kind]) ? b[kind].length : 1;
  return (
    Array.isArray(rows) &&
    rows.length === expected &&
    rows.every(
      (r, i) =>
        String(r.sub_request_status).toUpperCase() === 'SUCCESS' &&
        hasId(r[singular]?.id) &&
        (plan.method === 'POST' || String(r[singular].id) === String(plan.method === 'PUT' ? b[kind][i].id : last)),
    )
  );
}

/**
 * What a Snapchat write does for the review's summary (R2.5 S2-2, S3-2): a POST creates, one entity for each record of the
 * list its route takes (…/product_feeds takes {product_feeds: [...]}), where the summary used to count only the collections
 * it knew; any other method updates or deletes what exists.
 */
function snapchatOperation(plan: CompiledRequest): DeclaredOperation | undefined {
  if (plan.method !== 'POST') return undefined;
  const records = object(plan.body)[plan.path.split('/').at(-1) ?? ''];
  return {operation: 'create', count: Array.isArray(records) ? records.length : undefined};
}

// Writes and campaigns (wave 4c): moved verbatim from splittableBatch (src/write-groups.ts).
/** The one record list of an entity batch. */
function snapchatBatch(payload: JsonObject): {key: string; items: unknown[]} | undefined {
  const keys = ['campaigns', 'adsquads', 'ads', 'creatives', 'media', 'segments'].filter(k =>
    Array.isArray(payload[k]),
  );
  if (keys.length === 1) return {key: keys[0]!, items: payload[keys[0]!]};
  return undefined;
}
