import {assertNoMethodOverride} from './write-common.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {MirrorError} from './errors.js';
import {defineFamily, failWithStatus, readOf, type StatusRefusal} from './family-kit.js';
import type {CompiledRequest, Connection, JsonObject} from './types.js';
import type {Store} from './store.js';
import {writeClaim} from './job-repository.js';
import {readRole} from './review-state-core.js';
import {violationSet} from './violation-set.js';

const object = (v: any): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const fail: StatusRefusal = failWithStatus(403);
export const linkedinPostId = (id: unknown): id is string =>
  typeof id === 'string' && /^urn:li:(?:ugcPost|share):\d+$/.test(id);
export function linkedinDSC(plan: CompiledRequest) {
  return plan.gateway === 'linkedin_native_action' && plan.path === '/rest/posts' && plan.method === 'POST';
}
/**
 * `authorOptional`: the shape stage (inspect, prepare, execute) accepts a post that names no author, which the scope check
 * fills from the account's own record (`takeAuthor`, r25-auto-linkedin); the grant path asks for the author.
 */
export function assertLinkedInDSC(plan: CompiledRequest, authorOptional = false): void {
  const b = plan.body as JsonObject;
  const bad = (message: string): never => {
    throw new MirrorError('INVALID_LINKEDIN_DSC', message);
  };
  const keys = (v: any, allowed: string[]) => {
    if (!object(v) || Object.keys(v).some(k => !allowed.includes(k))) bad('Unsupported DSC field or object shape.');
  };
  // Every independent rule is judged and the post is refused once with all that are broken (r25-violations-waves-1).
  const set = violationSet('INVALID_LINKEDIN_DSC');
  set.rule('body', () =>
    keys(b, [
      'author',
      'commentary',
      'visibility',
      'distribution',
      'content',
      'lifecycleState',
      'isReshareDisabledByAuthor',
      'adContext',
      'contentLandingPage',
      'contentCallToActionLabel',
    ]),
  );
  // Every later rule reads the fields of an object body.
  if (!object(b)) return set.done();
  set.rule('author', () => {
    if (
      !/^\d+$/.test(plan.accountId ?? '') ||
      (!(authorOptional && b.author === undefined) && !/^urn:li:organization:\d+$/.test(b.author ?? ''))
    )
      bad(
        'Select an account and an organization author, or leave the author out to use the organization LinkedIn’s record of the account names. Person/organic posts are outside the reviewed DSC contract.',
      );
  });
  set.rule('commentary', () => {
    if (typeof b.commentary !== 'string' || !b.commentary.trim() || b.commentary.length > 3000)
      bad('Provide DSC commentary of 1–3000 characters.');
  });
  const dist = set.rule('distribution', () =>
    keys(b.distribution, ['feedDistribution', 'targetEntities', 'thirdPartyDistributionChannels']),
  );
  set.rule('visibility', () => {
    if (
      b.visibility !== 'PUBLIC' ||
      b.lifecycleState !== 'PUBLISHED' ||
      (dist && b.distribution.feedDistribution !== 'NONE') ||
      b.isReshareDisabledByAuthor !== true
    )
      bad(
        'DSC posts require PUBLISHED, PUBLIC, feedDistribution NONE and isReshareDisabledByAuthor true. They have no paused state; create the later ad creative as PAUSED.',
      );
  });
  if (dist)
    set.rule('distribution', () => {
      for (const key of ['targetEntities', 'thirdPartyDistributionChannels'])
        if (b.distribution[key] !== undefined && (!Array.isArray(b.distribution[key]) || b.distribution[key].length))
          bad('Additional distribution is outside the reviewed non-feed DSC contract.');
    });
  if (set.rule('adContext', () => keys(b.adContext, ['dscAdAccount', 'dscStatus'])))
    set.rule('adContext', () => {
      if (
        b.adContext.dscAdAccount !== 'urn:li:sponsoredAccount:' + plan.accountId ||
        b.adContext.dscStatus !== 'ACTIVE'
      )
        bad('adContext must identify exactly the selected sponsored account and ACTIVE content availability.');
    });
  if (
    set.rule('content', () => keys(b.content, ['media'])) &&
    set.rule('content', () => keys(b.content.media, ['id', 'title', 'altText']))
  ) {
    set.rule('content', () => {
      if (!/^urn:li:(?:image|video):[A-Za-z0-9_-]+$/.test(b.content.media.id ?? ''))
        bad('Use one provider-ready image/video URN. Other post formats are not qualified.');
    });
    set.rule('content', () => {
      for (const key of ['title', 'altText'])
        if (
          b.content.media[key] !== undefined &&
          (typeof b.content.media[key] !== 'string' || b.content.media[key].length > 1000)
        )
          bad('Media title/altText must be text of at most 1000 characters.');
    });
  }
  set.rule('contentLandingPage', () => {
    if (b.contentLandingPage !== undefined) {
      let url: URL;
      try {
        url = new URL(b.contentLandingPage);
      } catch {
        return bad('Use a complete HTTPS landing-page URL.');
      }
      if (url.protocol !== 'https:' || url.username || url.password)
        bad('Use an HTTPS landing-page URL without embedded credentials.');
    }
  });
  set.rule('contentCallToActionLabel', () => {
    if (
      b.contentCallToActionLabel !== undefined &&
      (!b.contentLandingPage ||
        ![
          'APPLY',
          'DOWNLOAD',
          'VIEW_QUOTE',
          'LEARN_MORE',
          'SIGN_UP',
          'SUBSCRIBE',
          'REGISTER',
          'JOIN',
          'ATTEND',
          'REQUEST_DEMO',
        ].includes(b.contentCallToActionLabel))
    )
      bad('Select a documented call-to-action label and provide contentLandingPage.');
  });
  set.done();
}
/**
 * The organization an ad account's own record names (r25-auto-linkedin, owner 2026-12-01: nobody binds what AMCP can read).
 * The login's automatic run attaches it under the kind `organizations` (src/linkedin-login.ts): GET /rest/adAccounts/{id},
 * field `reference`. It is the only organization ever attached to an account: the Pages a member may sponsor are the member's
 * roles, not an assignment to one ad account, so AMCP never attaches them to an account and a refusal never names them (an API limit). Since
 * r25-bind-panel an administrator on the website picks one from that list and binds it (src/linkedin-bindings.ts); the list is read for that
 * administrator only, live, and stored nowhere.
 * `recorded`: the last run read this account's record (an organization was found, or the group was complete without one,
 * which means the record names none).
 */
export interface AccountOrganization {
  urn: string;
  name: string;
  proof: string;
}
export function accountOrganizations(
  connection: Connection,
  account: string,
  store: Store,
): {found: AccountOrganization[]; recorded: boolean} {
  const assets = document(store, connection.tenantId, 'website_assets', connection.id),
    groups: JsonObject[] = assets && Array.isArray(assets.groups) ? assets.groups : [],
    group = groups.find(g => g?.kind === 'organizations'),
    rows: JsonObject[] = group && Array.isArray(group.assets) ? group.assets : [],
    found = rows
      .filter(
        a => object(a) && a.parentId === account && typeof a.proof === 'string' && /^\d+$/.test(String(a.providerId)),
      )
      .map(a => ({
        urn: 'urn:li:organization:' + a.providerId,
        name: typeof a.name === 'string' ? a.name : 'Organization ' + a.providerId,
        proof: a.proof as string,
      }));
  return {found, recorded: found.length > 0 || group?.complete === true};
}
/** The organization the account's record names, when the login's attachments hold exactly one: the owner a media upload takes when it names none. */
export function linkedinAccountOrganization(
  connection: Connection,
  account: string,
  store: Store,
): AccountOrganization | undefined {
  const {found} = accountOrganizations(connection, account, store);
  return found.length === 1 ? found[0] : undefined;
}
export type OrganizationProof = 'binding' | 'account_record';
/**
 * How an organization is vouched for under an ad account: an administrator's exact binding (the override), or the account's
 * own record, a stored attachment that only CHOOSES the candidate: a write reads the record again, at prepare and at execute
 * (`assertAccountNamesOrganization`). The attachment needs `store`; a caller without one gets the binding alone, as before.
 */
export function linkedinOrganizationProof(
  connection: Connection,
  account: string,
  organization: string,
  store?: Store,
): OrganizationProof | undefined {
  if (!/^urn:li:organization:\d+$/.test(organization)) return undefined;
  const path = '/rest/organizations/' + organization.split(':').at(-1);
  if (
    connection.resourceBindings?.some(
      b => b.accountId === account && b.pathPrefix === path && Object.keys(b.query ?? {}).length === 0,
    )
  )
    return 'binding';
  return store && accountOrganizations(connection, account, store).found.some(o => o.urn === organization)
    ? 'account_record'
    : undefined;
}
const organizationNumber = (urn: string) => /^urn:li:organization:(\d+)$/.exec(urn)?.[1];
/** What LinkedIn lacks when an organization is neither bound nor the one the account's record names: the override is a binding. */
function organizationRefusal(connection: Connection, account: string, organization: string, store?: Store): never {
  if (!store)
    return fail(
      'LINKEDIN_ORGANIZATION_BINDING_REQUIRED',
      // r25-auto-finish (row 44): no stored list was given to read, so the refusal cannot say what the account's record names; it says what LinkedIn lacks
      // and who can bind. r25-bind-panel: an administrator, on the website (Connections, this login), where the Pages the login's member may sponsor for are listed.
      'LinkedIn gives AMCP no list of the Pages an ad account may use beyond the one the account’s own record names. Account access does not establish Page access, so this organization needs an exact binding to the selected account and connection: an administrator binds it on the website, under Connections, then this login.',
    );
  const {found, recorded} = accountOrganizations(connection, account, store),
    record = 'LinkedIn’s record of ad account ' + account;
  return fail(
    'LINKEDIN_ORGANIZATION_BINDING_REQUIRED',
    found.length
      ? record +
          ' names organization ' +
          found.map(o => organizationNumber(o.urn)).join(', ') +
          ', not ' +
          (organizationNumber(organization) ?? 'this one') +
          '. LinkedIn gives AMCP no list of the Pages an ad account may use beyond that one, so this one needs an administrator’s binding to the account and login: an administrator binds it on the website, under Connections, then this login.'
      : recorded
        ? record +
          ' names no organization (its reference is empty or a person). Only an organization an administrator has bound to this account and login can be used: an administrator binds it on the website, under Connections, then this login.'
        : 'AMCP has not yet recorded which organization ' +
          record +
          ' names: Sync this LinkedIn login on the website to record it. An organization an administrator has bound to this account and login on the website, under Connections, is used as it is.',
    {account_id: account},
  );
}
/** The account's own record, read now, must still name an organization that only that record vouched for (at prepare and at execute). */
export function assertAccountNamesOrganization(account: string, organization: string, record: unknown): void {
  const reference = object(record) ? record.reference : undefined;
  if (reference === organization) return;
  fail(
    'LINKEDIN_ORGANIZATION_BINDING_REQUIRED',
    'LinkedIn’s record of ad account ' +
      account +
      ' no longer names organization ' +
      organization.split(':').at(-1) +
      ' (it names ' +
      (typeof reference === 'string' && organizationNumber(reference)
        ? 'organization ' + organizationNumber(reference)
        : 'no organization') +
      '), so AMCP no longer treats it as the account’s own. Prepare the request again to use the organization the record names now, or have an administrator bind this exact organization to the account and login on the website, under Connections, then this login.',
    {account_id: account, reason: 'account_record_changed'},
  );
}
// The requests admitted by the account's own record alone (no administrator's binding), by the organization that record
// named. A WeakMap, set at every scope check and never stored: execute computes its review's fingerprint after the scope
// check, so a mark kept in the plan could move it.
const viaAccountRecord = new WeakMap<object, string>();
/** The organization a plan was admitted for by the account's record alone, for the review's check of that record. */
export const accountRecordOrganization = (plan: object): string | undefined => viaAccountRecord.get(plan);
/**
 * Vouches for an organization under an ad account or refuses (`organizationRefusal`). `plan`: the request this vouches for,
 * marked when only the account's record admits it. `record`: the account's record read now (a media upload's state read),
 * which must then still name the organization.
 */
export function vouchLinkedInOrganization(
  plan: object | undefined,
  connection: Connection,
  account: string,
  organization: string,
  store?: Store,
  record?: unknown,
): OrganizationProof {
  const proof = linkedinOrganizationProof(connection, account, organization, store);
  if (!proof) return organizationRefusal(connection, account, organization, store);
  if (plan) {
    if (proof === 'account_record') viaAccountRecord.set(plan, organization);
    else viaAccountRecord.delete(plan);
  }
  if (proof === 'account_record' && record !== undefined) assertAccountNamesOrganization(account, organization, record);
  return proof;
}
export function assertLinkedInOrganization(
  connection: Connection,
  account: string,
  author: string,
  store?: Store,
  record?: unknown,
): void {
  vouchLinkedInOrganization(undefined, connection, account, author, store, record);
}
/**
 * A DSC post that names no author takes the organization the account's own record names: one candidate (an account has one
 * `reference`), stated in the review's warnings. With none, the refusal says what LinkedIn lacks, and naming an author an
 * administrator bound is the override (r25-auto-linkedin, owner 2026-12-01). The record is read again by the review.
 */
function takeAuthor(plan: CompiledRequest, c: Connection, store: Store, account: string): void {
  const b = plan.body as JsonObject;
  if (!object(b) || b.author !== undefined) return;
  const {found, recorded} = accountOrganizations(c, account, store),
    only = found[0],
    record = 'LinkedIn’s record of ad account ' + account;
  if (found.length !== 1 || !only)
    return fail(
      'LINKEDIN_ORGANIZATION_BINDING_REQUIRED',
      found.length > 1
        ? 'AMCP holds more than one organization for ad account ' + account + ', so it cannot choose: name author.'
        : recorded
          ? 'This post names no author, and ' +
            record +
            ' names no organization (its reference is empty or a person). Name author as an organization an administrator has bound to this account and login on the website, under Connections, then this login.'
          : 'This post names no author, and AMCP has not yet recorded which organization ' +
            record +
            ' names: Sync this LinkedIn login on the website, or name author as an organization an administrator has bound to this account and login on the website, under Connections.',
      {account_id: account},
    );
  try {
    // A copy: the body may be the caller's own payload object.
    plan.body = {...b, author: only.urn};
    plan.warnings = [
      ...(plan.warnings ?? []),
      'Author ' + only.name + ' (' + only.urn + '), found automatically: ' + only.proof + ' names it.',
    ];
  } catch {
    // A frozen request is refused below.
  }
  if ((plan.body as JsonObject).author !== only.urn)
    fail(
      'LINKEDIN_ORGANIZATION_BINDING_REQUIRED',
      'AMCP could not add the organization LinkedIn’s record names to this post: name author.',
      {account_id: account},
    );
}
function assertLinkedInDSCScopes(c: Connection, write: boolean) {
  const scopes = write ? ['w_organization_social', 'r_organization_social'] : ['r_organization_social'];
  if (scopes.some(s => !c.scopes.includes(s)))
    fail(
      'INSUFFICIENT_SCOPE',
      'AMCP DSC creation requires w_organization_social and r_organization_social for authoring and mandatory read-back. Check token grants, app product access and Page role separately; reconnect after grants change.',
    );
}
export function assertLinkedInDSCGrant(plan: CompiledRequest, c: Connection, write = true, store?: Store) {
  assertLinkedInDSC(plan);
  vouchLinkedInOrganization(plan, c, plan.accountId!, (plan.body as JsonObject).author, store);
  assertLinkedInDSCScopes(c, write);
}
function document(store: Store, tenant: string, kind: string, id: string): JsonObject | undefined {
  try {
    return store.document(tenant, kind, id);
  } catch (e) {
    if (e instanceof MirrorError && e.code === 'NOT_FOUND') return undefined;
    throw e;
  }
}
/** Media AMCP did not upload for this account: LinkedIn lists no account's existing media (an API limit), so a binding is the override. */
function mediaRefusal(): never {
  return fail(
    'LINKEDIN_MEDIA_BINDING_REQUIRED',
    'AMCP holds no receipt of uploading this media with this connection and account, and LinkedIn gives AMCP no list of an ad account’s existing media to prove it is this account’s. Upload it through amcp_media with this login and account (AMCP then holds its receipt), or have an administrator bind this exact media to the account and login on the website, under Connections, then this login (the administrator gives its URN there).',
  );
}
function mediaBound(store: Store, c: Connection, id: string, urn: string) {
  const path = '/rest/' + (urn.startsWith('urn:li:video:') ? 'videos' : 'images') + '/' + urn;
  if (
    c.resourceBindings?.some(
      b => b.accountId === id && decodeURIComponent(b.pathPrefix) === path && Object.keys(b.query ?? {}).length === 0,
    )
  )
    return true;
  return store
    .documents(c.tenantId, 'workspace_asset')
    .some(
      a =>
        a.connection_id === c.id &&
        a.account_id === id &&
        a.platform === 'linkedin' &&
        a.media_id === urn &&
        a.status_source === 'provider' &&
        a.ready === true,
    );
}
const specialMedia = /^\/rest\/(?:images|videos)\/(urn:li:(?:image|video):[A-Za-z0-9_-]+)$/,
  specialPost = /^\/rest\/posts\/(urn:li:(?:ugcPost|share):\d+)$/;
/**
 * The requests authorizeLinkedInSpecial decides (its read authorizer's claim): a DSC creation, and GET reads of one
 * image, video or post.
 */
export function linkedinSpecialRequest(plan: CompiledRequest): boolean {
  if (plan.gateway !== 'linkedin_native_action') return false;
  if (linkedinDSC(plan)) return true;
  let path: string;
  try {
    path = decodeURIComponent(plan.path);
  } catch {
    return false;
  }
  return plan.method === 'GET' && plan.readOnly && (specialMedia.test(path) || specialPost.test(path));
}
/** Internal verification context grants one read of the returned ID, never ownership.
 * Native request inputs cannot supply scopeContext. Ownership follows an exact read. */
export function authorizeLinkedInSpecial(plan: CompiledRequest, c: Connection, store: Store, id: string): boolean {
  if (plan.gateway !== 'linkedin_native_action') return false;
  if (linkedinDSC(plan)) {
    takeAuthor(plan, c, store, id);
    assertLinkedInDSCGrant(plan, c, true, store);
    if (!mediaBound(store, c, id, (plan.body as JsonObject).content.media.id)) return mediaRefusal();
    return true;
  }
  const path = decodeURIComponent(plan.path),
    media = specialMedia.exec(path);
  if (media && plan.method === 'GET' && plan.readOnly) {
    if (mediaBound(store, c, id, media[1]!)) return true;
    return mediaRefusal();
  }
  const post = specialPost.exec(path);
  if (post && plan.method === 'GET' && plan.readOnly) {
    const retained = document(store, c.tenantId, 'linkedin_post', c.id + '/' + post[1]);
    if (retained?.account_id === id) {
      // A read of a post AMCP created for this account (not a write): the stored attachment admits it as a binding does.
      assertLinkedInOrganization(c, id, retained.author, store);
      if (!c.scopes.includes('r_organization_social'))
        fail('INSUFFICIENT_SCOPE', 'Reading this organization post requires r_organization_social.');
      return true;
    }
    const reviewId = plan.scopeContext?.linkedinPostReviewId;
    if (reviewId) {
      const review = document(store, c.tenantId, 'write_review', reviewId),
        row = writeClaim(store, c.tenantId, reviewId);
      if (
        review?.connection_id === c.id &&
        review.plan?.accountId === id &&
        linkedinDSC(review.plan) &&
        row?.state === 'complete'
      ) {
        const result = JSON.parse(row.result);
        if (result.success === true && result.status === 201 && result.headers?.['x-restli-id'] === post[1]) {
          assertLinkedInDSCGrant(review.plan, c, false, store);
          return true;
        }
      }
    }
    fail('RESOURCE_SCOPE_REQUIRED', 'Read this newly created DSC through its completed review before reusing it.');
  }
  return false;
}
export function linkedinDSCReads(plan: CompiledRequest): CompiledRequest[] {
  const media = (plan.body as JsonObject).content.media.id;
  const base = (path: string): CompiledRequest =>
    readOf(plan, {
      action: 'AMCP_DSC_STATE_READ',
      path,
      query: {},
      headers: Object.fromEntries(
        Object.entries(plan.headers).filter(([k]) => ['LinkedIn-Version', 'X-Restli-Protocol-Version'].includes(k)),
      ),
      clears: [],
    });
  return [
    // The account the post is made under (R2.5 M1, the ACCOUNT role): a review keeps its identity.
    {...base('/rest/adAccounts/' + plan.accountId), stateRole: 'account'},
    base('/rest/' + (media.startsWith('urn:li:video:') ? 'videos' : 'images') + '/' + encodeURIComponent(media)),
  ];
}
export function linkedinMediaProjection(plan: CompiledRequest, data: JsonObject): JsonObject {
  const b = plan.body as JsonObject;
  if (
    data.id !== b.content.media.id ||
    data.owner !== b.author ||
    data.status !== 'AVAILABLE' ||
    (data.mediaLibraryMetadata?.associatedAccount !== undefined &&
      data.mediaLibraryMetadata.associatedAccount !== b.adContext.dscAdAccount)
  )
    fail(
      'LINKEDIN_MEDIA_NOT_READY',
      'The exact media must be AVAILABLE, owned by the DSC author and accessible in the selected account. AMCP currently qualifies matching owner/author only.' +
        // An image uploaded with no owner belongs to the sponsored account (r25-auto-linkedin): say which owner the post needs.
        (data.status === 'AVAILABLE' && typeof data.owner === 'string' && data.owner !== b.author
          ? ' This media is owned by ' +
            data.owner +
            ': upload it again through amcp_media with owner_urn ' +
            b.author +
            ', the author of this post.'
          : ''),
    );
  return {
    id: data.id,
    owner: data.owner,
    status: data.status,
    associatedAccount: data.mediaLibraryMetadata?.associatedAccount ?? null,
  };
}
export function rememberLinkedInPost(store: Store, c: Connection, plan: CompiledRequest, id: string) {
  assertLinkedInDSCGrant(plan, c, false, store);
  store.putDocument(c.tenantId, 'linkedin_post', c.id + '/' + id, {
    account_id: plan.accountId,
    connection_id: c.id,
    author: (plan.body as JsonObject).author,
    post_id: id,
    verified_at: Date.now(),
  });
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const linkedinDSCFamily: ReviewedFamily = defineFamily({
  name: 'linkedin_dsc',
  files: ['src/linkedin-posts.ts', ['tests/linkedin-posts.test.ts']],
  kind: linkedinDSC,
  assert: plan => {
    assertNoMethodOverride(plan);
    if (Object.keys(plan.query).length)
      throw new MirrorError(
        'WRITE_CONTRACT_UNAVAILABLE',
        'DSC creation does not accept query actions or method overrides.',
      );
    assertLinkedInDSC(plan, true);
  },
  // A read-back keeps the post's shape and the read scope here; which organization may author it is the scope check's
  // (authorizeLinkedInSpecial, which has the store) at every read, now also the account's own record (r25-auto-linkedin).
  scope: (c, write, plan) => {
    if (!write) {
      assertLinkedInDSC(plan!);
      assertLinkedInDSCScopes(c, false);
    }
  },
  // An author only the account's own record vouched for must be named by the account's record read again by this review, at
  // prepare and at execute: a stored attachment never admits a write alone.
  prerequisites: (plan, state, reads) => {
    const organization = accountRecordOrganization(plan);
    if (organization === undefined) return;
    const i = reads.findIndex(r => readRole(r) === 'account');
    assertAccountNamesOrganization(plan.accountId!, organization, i < 0 ? undefined : state[i]);
  },
  snapshots: linkedinDSCReads,
  snapshotValue: (plan, read, data) =>
    /^\/rest\/(images|videos)\//.test(read.path) ? linkedinMediaProjection(plan, data) : undefined,
  outcome: (plan, result) => result.status === 201 && linkedinPostId(result.headers['x-restli-id']),
  bindVerificationRead: (plan, read, reviewId) => {
    read.scopeContext = {linkedinPostReviewId: reviewId};
    read.query = {viewContext: 'AUTHOR'};
  },
  afterReadBack: (plan, check, verification) => {
    if (check.consistent)
      rememberLinkedInPost(
        verification.store,
        verification.current(),
        plan,
        verification.result.headers['x-restli-id'],
      );
  },
});
