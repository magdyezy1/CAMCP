import {randomUUID} from 'node:crypto';
import {MirrorError} from './errors.js';
import {stateReadOf} from './family-kit.js';
import {violationSet} from './violation-set.js';
import {sha256} from './security.js';
import type {ResolveStage, ResourceBindingHooks} from './provider-adapter.js';
import type {Store} from './store.js';
import type {TransportResult} from './transport.js';
import type {Actor, CompiledRequest, Connection, JsonObject} from './types.js';
import {
  availableCountryRoute,
  currencyChoice,
  currencyFor,
  currencyNotFound,
  foundCurrency,
  locationCurrencies,
  locationCurrencyPath,
  providerFailure,
} from './tiktok-catalog-regions.js';

/**
 * Which TikTok Business Center and catalog a login may touch (r25-m4b-catalogs, stage A; QUESTIONS L5, lead 2026-11-21).
 *
 * A catalog belongs to a Business Center, not to an advertiser: "Advertiser access alone does not grant access to these
 * additional resources" (src/tiktok-adapter.ts, qualified reads). So a catalog read or write names `bc_id` (and a
 * `catalog_id`), and is authorized only when
 *  - an administrator bound that exact Business Center, or that exact Business Center and catalog, to the selected
 *    advertiser on this login (the website, audited: PUT /api/connections/:id/tiktok-catalog-bindings), or
 *  - the catalog was created through AMCP's reviewed `tiktok_catalog_create` on this login: the create's receipt binds
 *    the new catalog at once (origin `receipt`), so AMCP can read, rename and delete what it made (owner O5, 2026-11-29:
 *    test catalogs are created and deleted by AMCP).
 *  - TikTok itself assigns the catalog to the advertiser (r25-auto-attach, owner 2026-12-01): the login's automatic run reads
 *    the assignment and records a binding of origin `provider_assignment`. It admits a catalog request only while
 *    TikTok's assignment read still names this advertiser: the scope check below marks the request, and every read of the
 *    review (prepare and execute) re-reads the assignment first (`verifyTiktokAssignment`), refusing when it is gone.
 * A Business Center binding authorizes the reads of the Business Center's catalog list and the creation of a catalog; any
 * read or write that names a catalog needs that catalog's own binding. An assignment is never a Business Center binding:
 * creating a catalog still needs an administrator's.
 *
 * A request that names no `bc_id` has it found first (r25-tiktok-bc-auto, owner 2026-12-01: users do not type a Business Center ID
 * for each advertiser): `resolveTiktokBusinessCenter` reads, with the login's own token and before the checks below, which Business
 * Center of the login lists the advertiser (and the catalog), fills it in when exactly one does, and the filled request goes through
 * these checks unchanged. It never admits anything itself, with one exception it proves rather than assumes: the regions a Business Center's
 * catalogs can be delivered to (r25-tiktok-catalog-regions) hold no client's data, so a read of them is admitted for a Business Center the
 * search found, or the caller named, when TikTok's own lists show the login holds it and it lists this advertiser (`tiktokBcRegions`).
 * TikTok's list of locations and currencies belongs to no Business Center: it is admitted by the provider's resource scope
 * (src/tiktok-adapter.ts), as any login that may use the advertiser may read it.
 *
 * Pages read: only the parameter names of the three Business Center reads below are OBSERVED (the qualified catalog of
 * tiktok_native_action: tiktok_bc_get bc_id/page/page_size; tiktok_bc_asset_get bc_id/asset_type/page/page_size;
 * tiktok_bc_asset_advertiser_assigned_get bc_id/asset_id/asset_type/page/page_size). Their answers' fields are UNVERIFIED:
 * business-api.tiktok.com/portal/docs rendered no text signed out on 2026-12-01, so the readers below accept only the shapes
 * named in `assignedRows` and treat anything else as "not assigned" (fails closed).
 */
const gateway = 'tiktok_native_action',
  origin = 'https://business-api.tiktok.com',
  kind = 'catalog_resource_binding';
export const tiktokCatalogIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

export interface TiktokCatalogBinding {
  connection_id: string;
  account_id: string;
  bc_id: string;
  /** Empty for a Business Center binding. */
  catalog_id: string;
  origin: 'administrator' | 'receipt' | 'provider_assignment';
  bound_by: string;
  bound_at: string;
  /** provider_assignment: the read that showed the assignment, and when it was read (ISO). */
  proof?: string;
  read_at?: string;
}

const bindingId = (connection: string, account: string, bc: string, catalog: string) =>
  sha256(JSON.stringify(['tiktok-catalog', connection, account, bc, catalog]));
function invalid(message: string, details: JsonObject = {}): never {
  throw new MirrorError('INVALID_ARGUMENT', message, details, 400);
}
function denied(message: string, details: JsonObject): never {
  throw new MirrorError('RESOURCE_SCOPE_REQUIRED', message, details, 403);
}

export function isTiktokCatalogBound(
  store: Store,
  connection: Connection,
  account: string,
  bc: string,
  catalog = '',
): boolean {
  return store.repo(kind, connection.tenantId).has(bindingId(connection.id, account, bc, catalog));
}
/** How an advertiser's Business Center or catalog is bound, or undefined when it is not. */
export function tiktokCatalogOrigin(
  store: Store,
  connection: Connection,
  account: string,
  bc: string,
  catalog = '',
): TiktokCatalogBinding['origin'] | undefined {
  const row = store.repo(kind, connection.tenantId).payload(bindingId(connection.id, account, bc, catalog));
  return row ? (row as unknown as TiktokCatalogBinding).origin : undefined;
}

/** Binds a Business Center (no `catalog_id`) or one catalog to an advertiser of the login. Idempotent. */
export function bindTiktokCatalog(
  store: Store,
  actor: Pick<Actor, 'userId'>,
  connection: Connection,
  input: {account_id?: unknown; bc_id?: unknown; catalog_id?: unknown},
  by: TiktokCatalogBinding['origin'] = 'administrator',
): TiktokCatalogBinding {
  if (connection.gateway !== gateway) invalid('Catalog bindings belong to TikTok logins.');
  const {account_id: account, bc_id: bc, catalog_id: catalog = ''} = input;
  if (typeof account !== 'string' || !connection.accounts.includes(account))
    invalid('account_id must be an advertiser granted to this login.', {field: 'account_id'});
  // r25-violations-waves-2b (#63): the account (the access boundary) stays first and alone; the two IDs are judged together.
  const set = violationSet('INVALID_ARGUMENT');
  set.rule('bc_id', () => {
    if (typeof bc !== 'string' || !tiktokCatalogIdPattern.test(bc))
      invalid('bc_id must be the Business Center ID.', {field: 'bc_id'});
  });
  set.rule('catalog_id', () => {
    if (typeof catalog !== 'string' || (catalog !== '' && !tiktokCatalogIdPattern.test(catalog)))
      invalid('catalog_id must be a catalog ID, or absent to bind the Business Center.', {field: 'catalog_id'});
  });
  set.done();
  if (typeof bc !== 'string' || typeof catalog !== 'string') return invalid('bc_id and catalog_id are text.');
  const binding: TiktokCatalogBinding = {
    connection_id: connection.id,
    account_id: account,
    bc_id: bc,
    catalog_id: catalog,
    origin: by,
    bound_by: actor.userId,
    bound_at: new Date().toISOString(),
  };
  const repo = store.repo(kind, connection.tenantId),
    id = bindingId(connection.id, account, bc, catalog);
  const existing = repo.payload(id);
  // An administrator's binding, or a receipt's, replaces a provider assignment of the same catalog: it must outlive the assignment.
  if (existing && !(existing.origin === 'provider_assignment' && by !== 'provider_assignment'))
    return existing as unknown as TiktokCatalogBinding;
  repo.put(id, binding as unknown as JsonObject);
  return binding;
}

export function unbindTiktokCatalog(
  store: Store,
  connection: Connection,
  input: {account_id?: unknown; bc_id?: unknown; catalog_id?: unknown},
): boolean {
  const {account_id: account, bc_id: bc, catalog_id: catalog = ''} = input;
  if (typeof account !== 'string' || typeof bc !== 'string' || typeof catalog !== 'string')
    invalid('Name account_id and bc_id, and catalog_id for a catalog binding.');
  return store.repo(kind, connection.tenantId).delete(bindingId(connection.id, account, bc, catalog));
}

export function listTiktokCatalogBindings(store: Store, connection: Connection): TiktokCatalogBinding[] {
  return store
    .repo(kind, connection.tenantId)
    .findBy('connection_id', connection.id)
    .map(({id: _id, revision: _revision, ...row}) => row as unknown as TiktokCatalogBinding)
    .sort((a, b) => (a.bc_id + '/' + a.catalog_id).localeCompare(b.bc_id + '/' + b.catalog_id));
}

/** Records the audit event of a binding change; ids only, never a name. */
export function auditTiktokCatalogBinding(
  store: Store,
  tenant: string,
  event: 'tiktok_catalog_bound' | 'tiktok_catalog_unbound',
  b: Pick<TiktokCatalogBinding, 'connection_id' | 'account_id' | 'bc_id' | 'catalog_id' | 'origin'>,
  actor: string,
): void {
  store.appendAudit(tenant, randomUUID(), {event, ...b, actor, vendor_writes: 0});
}

const catalogRoute = /^\/(?:open_api\/)?v1\.3\/catalog\//;
export const assignedPath = '/v1.3/bc/asset/advertiser/assigned/';
/**
 * The largest page_size each list read accepts: a larger one is refused with HTTP 200 and code 40002 ("page_size: number must be
 * most N", seen live 2026-12-01). Documentation read 2026-12-01:
 * - bcGet: https://business-api.tiktok.com/portal/docs/get-business-centers/v1.3 (1-50, default 10)
 * - bcAssetGet: https://business-api.tiktok.com/portal/docs/get-assets/v1.3 (1-50, default 10)
 * - pixelList: https://business-api.tiktok.com/portal/docs/get-pixels/v1.3 (1-20, default 10)
 * - assigned: UNVERIFIED, no documentation page was found; 20 is the smallest list cap documented for TikTok.
 */
export const tiktokPageCap = {bcGet: 50, bcAssetGet: 50, pixelList: 20, assigned: 20} as const;
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The advertisers one page of TikTok's assigned-advertisers answer names (`data` of the envelope), or undefined when the
 * answer is not one of the shapes read here: `list` or `advertiser_ids`, of IDs or of rows holding `advertiser_id`.
 * UNVERIFIED against the page (see the header): an unknown shape is "not assigned", never a guess.
 */
export function assignedAdvertisers(data: unknown): string[] | undefined {
  if (!obj(data)) return undefined;
  const rows = Array.isArray(data.list)
    ? data.list
    : Array.isArray(data.advertiser_ids)
      ? data.advertiser_ids
      : undefined;
  if (!rows) return undefined;
  const ids: string[] = [];
  for (const r of rows) {
    const id = obj(r) ? r.advertiser_id : r;
    if (typeof id !== 'string' && typeof id !== 'number') return undefined;
    ids.push(String(id));
  }
  return ids;
}
/** The query of the assignment read of one catalog, one page. */
export const assignmentQuery = (bc: string, catalog: string, page: number): JsonObject => ({
  bc_id: bc,
  asset_id: catalog,
  asset_type: 'CATALOG',
  page,
  page_size: tiktokPageCap.assigned,
});
const heldOf = new WeakMap<object, string[]>();
/**
 * Marks a request that only a provider assignment authorizes, so its review re-reads the assignment (`verifyTiktokAssignment`).
 * A plan that cannot carry the mark is refused: the check never admits what it cannot re-verify.
 */
function markAssignment(p: CompiledRequest, bc: string, catalog: string | undefined, held: string[]): void {
  if (catalog === undefined) return denied('A catalog assignment never admits a Business Center request.', {bc_id: bc});
  try {
    const mark = {bc_id: bc, catalog_id: catalog};
    // The login's own advertisers are kept beside the mark, not in it: the mark is part of the reviewed, fingerprinted request,
    // and the actor's selection must not change that request (N14). A mark that is copied loses them: the count then excludes
    // only the selected advertiser (see `verifyTiktokAssignment`).
    heldOf.set(mark, [...held]);
    p.tiktokCatalogAssignment = mark;
  } catch {
    /* A frozen plan is refused below. */
  }
  if (p.tiktokCatalogAssignment?.catalog_id !== catalog)
    denied('This request cannot be re-verified against TikTok’s catalog assignment.', {bc_id: bc, catalog_id: catalog});
}
const createPath = /^\/(?:open_api\/)?v1\.3\/catalog\/create\/$/;
export const bcAssetPath = '/v1.3/bc/asset/get/';
/**
 * Whether TikTok's answer says this Business Center holds no assets of the type asked (r25-tiktok-error-truths F2, observed live 2026-12-06): code 40002
 * and a message like "asset_type: value is not one of the allowed values, value is CATALOG ,correct is MANAGED_BUSINESS_ACCOUNT, TT_ACCOUNT". It reads
 * "value is <X>" and "correct is <list>" and requires X to be the type asked and absent from the list; any other 40002 is a failure as before.
 */
export function assetTypeNotHeld(code: unknown, message: unknown, asked: unknown): boolean {
  if (Number(code) !== 40002 || typeof message !== 'string' || typeof asked !== 'string') return false;
  // Anchored on the whole sentence (r25-error-leftovers S3-E): it starts with the field and ends after the list, so caller text quoted inside TikTok's message cannot match.
  const m =
    /^\s*asset_type\s*:\s*value is not one of the allowed values\s*,\s*value is ([A-Za-z_]+)\s*,\s*correct is ([A-Za-z_]+(?:\s*,\s*[A-Za-z_]+)*)\s*\.?\s*$/i.exec(
      message,
    );
  if (!m) return false;
  const type = asked.toUpperCase();
  return m[1]!.toUpperCase() === type && !m[2]!.split(',').some(t => t.trim().toUpperCase() === type);
}
/** TikTok's code and message of a thrown refusal (the redacted body it answered, `details.upstream`), when it holds both. */
export function tiktokAnswerOf(e: unknown): {code: number | string; message: string} | undefined {
  const up = e instanceof MirrorError ? e.details?.upstream : undefined;
  return obj(up) && (typeof up.code === 'number' || typeof up.code === 'string') && typeof up.message === 'string'
    ? {code: up.code, message: up.message}
    : undefined;
}
/**
 * The Business Center's advertisers, one page of `/v1.3/bc/asset/get/` with asset_type ADVERTISER (parameters OBSERVED in the
 * qualified catalog: bc_id, asset_type, filtering, keyword, page, page_size; the page of 2026-12-01 confirms `data.list[].asset_id`
 * as a string and asset_type ADVERTISER/CATALOG/..., see tiktokPageCap): `list` of rows holding `asset_id` (or `advertiser_id`), or of
 * IDs. An unknown shape is undefined.
 */
export function bcAdvertisers(data: unknown): string[] | undefined {
  if (!obj(data) || !Array.isArray(data.list)) return undefined;
  const ids: string[] = [];
  for (const r of data.list) {
    const id = obj(r) ? (r.asset_id ?? r.advertiser_id) : r;
    if (typeof id !== 'string' && typeof id !== 'number') return undefined;
    ids.push(String(id));
  }
  return ids;
}
/** The create, or the review's own catalog list read (a mark of the create), is admitted and marked; else false. */
function membershipAdmits(p: CompiledRequest, read: boolean, bc: string): boolean {
  const create = !read && p.method === 'POST' && createPath.test(p.path),
    // The reader sends its list read without the review's state mark (it would recurse), so it marks it `review` instead.
    own =
      read &&
      p.tiktokBcMembership?.bc_id === bc &&
      (!!(p as {tiktokCatalogState?: unknown}).tiktokCatalogState || p.tiktokBcMembership.review === true);
  if (!create && !own) return false;
  if (create) {
    try {
      p.tiktokBcMembership = {bc_id: bc};
    } catch {
      /* A frozen plan is refused below. */
    }
    if (p.tiktokBcMembership?.bc_id !== bc)
      denied('This request cannot be re-verified against TikTok’s Business Center advertisers.', {bc_id: bc});
  }
  return true;
}
export const bcListPath = '/v1.3/bc/get/';
/**
 * The Business Center IDs one page of the login's `/v1.3/bc/get/` names: `list` of rows holding `bc_info.bc_id` or `bc_id` (the shape
 * the automatic run reads, src/tiktok-login.ts; TikTok's page of 2026-12-01 confirms `data.list[].bc_info.{bc_id, name}`). An unknown
 * shape is undefined.
 */
export function bcIds(data: unknown): string[] | undefined {
  if (!obj(data) || !Array.isArray(data.list)) return undefined;
  const ids: string[] = [];
  for (const r of data.list) {
    const id = obj(r) ? (obj(r.bc_info) ? r.bc_info.bc_id : r.bc_id) : r;
    if (typeof id !== 'string' && typeof id !== 'number') return undefined;
    ids.push(String(id));
  }
  return ids;
}
/** A flagged server-side read of `read`'s request: the review's own marks are cleared, so only `mark` says what it is. */
const centerRead = (read: CompiledRequest, mark: Partial<CompiledRequest>, path: string, query: JsonObject) =>
  stateReadOf(read, 'AMCP_STATE_READ', path, query, {
    tiktokCatalogState: undefined,
    tiktokCatalogKit: undefined,
    tiktokBcMembership: undefined,
    tiktokCatalogAssignment: undefined,
    tiktokAssignmentRead: undefined,
    tiktokBcMembershipRead: undefined,
    tiktokBcOwn: undefined,
    tiktokBcRegions: undefined,
    ...mark,
  } as Partial<CompiledRequest>);
/**
 * The IDs of a flagged server-side read (the assignment, the login's Business Centers, a Business Center's advertisers), page by
 * page (at most ten): `ids` reads one page's `data`, and `stop` ends the read at the first page that holds it. Undefined when a
 * page fails or is not a shape read here; `complete` is false when pages remain unread.
 */
async function readIds(
  read: CompiledRequest,
  request: (p: CompiledRequest) => Promise<TransportResult>,
  mark: Partial<CompiledRequest>,
  path: string,
  query: (page: number) => JsonObject,
  ids: (data: unknown) => string[] | undefined,
  stop?: string,
): Promise<{ids: string[]; complete: boolean} | undefined> {
  const all: string[] = [];
  for (let page = 1; page <= 10; page++) {
    const plan = centerRead(read, mark, path, query(page));
    // r25-tiktok-error-truths F2: a Business Center that cannot hold the asked type holds none of it (an empty, complete list), not a failed read.
    // Only on the first page of the Business Center asset list: a refusal after a page was read contradicts it and stays a failure, and the empty list proves nothing
    // (S2-1: an empty list never admits an asset, see the whole-list proof below).
    const asked = page === 1 && path === bcAssetPath ? plan.query.asset_type : undefined;
    let answer: TransportResult;
    try {
      answer = await request(plan);
    } catch (e) {
      const said = tiktokAnswerOf(e);
      if (said && assetTypeNotHeld(said.code, said.message, asked)) return {ids: all, complete: true};
      throw e;
    }
    const envelope = answer.data;
    const data = obj(envelope) && envelope.code === 0 && obj(envelope.data) ? envelope.data : undefined,
      got = answer.status === 200 ? ids(data) : undefined;
    if (!got) return undefined;
    all.push(...got);
    if (stop !== undefined && all.includes(stop)) return {ids: all, complete: true};
    const pages = obj(data) && obj(data.page_info) ? data.page_info.total_page : undefined;
    if (!(typeof pages === 'number' && pages > page)) return {ids: all, complete: true};
  }
  return {ids: all, complete: false};
}
/**
 * Re-reads that TikTok lists the advertiser in the Business Center of a marked create (item 9), for every read of its review at
 * prepare and at execute: refuses RESOURCE_SCOPE_REQUIRED when the login's own Business Center list (`/v1.3/bc/get/`) does not hold
 * the bc_id, when TikTok does not name the advertiser among that Business Center's advertisers, when a read fails or a shape is unknown.
 * Both reads are server-side and flagged (`tiktokBcMembershipRead`), the only requests the scope check admits on these two paths.
 */
async function verifyBcMembership(
  read: CompiledRequest,
  request: (p: CompiledRequest) => Promise<TransportResult>,
): Promise<void> {
  const m = read.tiktokBcMembership;
  if (!m) return;
  const details = {bc_id: m.bc_id, account_id: read.accountId},
    mine = await readIds(
      read,
      request,
      // `fresh`: this check runs before every read of a review on purpose (r25-prepare-memo), so a prepare never answers it from an earlier ask.
      {tiktokBcMembershipRead: 'list', fresh: true},
      bcListPath,
      page => ({page, page_size: tiktokPageCap.bcGet}),
      bcIds,
      m.bc_id,
    );
  if (!mine)
    denied(
      'TikTok’s list of this login’s Business Centers could not be read, so AMCP does not create a catalog.',
      details,
    );
  if (!mine.ids.includes(m.bc_id))
    denied('This login’s Business Centers do not include this one, so AMCP does not create a catalog in it.', details);
  const members = await readIds(
    read,
    request,
    {tiktokBcMembershipRead: 'advertisers', fresh: true},
    bcAssetPath,
    page => ({bc_id: m.bc_id, asset_type: 'ADVERTISER', page, page_size: tiktokPageCap.bcAssetGet}),
    bcAdvertisers,
    String(read.accountId),
  );
  if (!members)
    denied(
      'TikTok’s advertiser list of this Business Center could not be read, so AMCP does not create a catalog in it.',
      details,
    );
  if (!members.ids.includes(String(read.accountId)))
    denied(
      'TikTok does not list this advertiser in this Business Center, so AMCP does not create a catalog in it.',
      details,
    );
}
/**
 * The server-side Business Center reads of `verifyBcMembership` and of the automatic Business Center (`resolveTiktokBusinessCenter`),
 * and only those: GET, read-only, flagged by them (never by a caller), the selected advertiser, and exactly the parameters they send
 * (the advertiser list asks for asset_type ADVERTISER, the catalog list for CATALOG, of one bc_id that the login's own Business
 * Center list held). The same paths asked for by an MCP caller carry no flag and stay refused.
 */
function authorizeBcMembershipRead(p: CompiledRequest, account: string): boolean {
  const kind = p.tiktokBcMembershipRead,
    q = p.query;
  if (!kind || p.method !== 'GET' || !p.readOnly) return false;
  if (p.accountId !== account) denied('Select an explicit account_id for this catalog request.', {account_id: account});
  const list = kind === 'list',
    allowed = list ? ['page', 'page_size'] : ['bc_id', 'asset_type', 'page', 'page_size'];
  if (
    p.path !== (list ? bcListPath : bcAssetPath) ||
    Object.keys(q).some(k => !allowed.includes(k)) ||
    (!list &&
      (q.asset_type !== (kind === 'catalogs' ? 'CATALOG' : 'ADVERTISER') ||
        typeof q.bc_id !== 'string' ||
        !tiktokCatalogIdPattern.test(q.bc_id)))
  )
    denied(
      'Only the Business Center reads of a catalog create’s membership check and of the automatic Business Center are admitted here.',
      {
        account_id: account,
      },
    );
  return true;
}
/** The assignment re-read: read-only, built by verifyTiktokAssignment, and only for a catalog a provider assignment attached. */
function authorizeAssignmentRead(p: CompiledRequest, c: Connection, account: string, store: Store): boolean {
  const q = p.query;
  if (!p.tiktokAssignmentRead || p.method !== 'GET' || !p.readOnly) return false;
  if (p.accountId !== account) denied('Select an explicit account_id for this catalog request.', {account_id: account});
  if (
    typeof q.bc_id !== 'string' ||
    typeof q.asset_id !== 'string' ||
    q.asset_type !== 'CATALOG' ||
    tiktokCatalogOrigin(store, c, account, q.bc_id, q.asset_id) !== 'provider_assignment'
  )
    denied('Only a catalog TikTok assigns to this advertiser has an assignment to re-read.', {account_id: account});
  return true;
}
/**
 * Re-reads TikTok's assignment of the catalog a marked request names: every read of a review runs it first, at prepare and
 * again at execute, so a catalog TikTok no longer assigns to the advertiser refuses the write (RESOURCE_SCOPE_REQUIRED) before
 * anything is sent. An unreadable or unrecognized answer refuses as well, and so does an assignment list longer than ten pages.
 * An unmarked request is left alone (undefined). Otherwise returns how many advertisers this login does not hold the catalog is
 * assigned to as well (the review says so; never their IDs).
 */
export async function verifyTiktokAssignment(
  read: CompiledRequest,
  request: (p: CompiledRequest) => Promise<TransportResult>,
): Promise<number | undefined> {
  await verifyBcMembership(read, request);
  const a = read.tiktokCatalogAssignment;
  if (!a) return undefined;
  const details = {bc_id: a.bc_id, catalog_id: a.catalog_id},
    assigned = await readIds(
      read,
      request,
      {tiktokAssignmentRead: true, fresh: true},
      assignedPath,
      page => assignmentQuery(a.bc_id, a.catalog_id, page),
      assignedAdvertisers,
    );
  if (!assigned) denied('TikTok’s assignment of this catalog could not be read, so AMCP does not use it.', details);
  if (!assigned.complete)
    denied('This catalog is assigned to more advertisers than one review reads, so AMCP does not use it.', details);
  if (!assigned.ids.includes(String(read.accountId)))
    denied('TikTok no longer assigns this catalog to this advertiser.', {...details, account_id: read.accountId});
  const held = new Set(heldOf.get(a) ?? [String(read.accountId)]);
  return new Set(assigned.ids.filter(id => !held.has(id))).size;
}

/**
 * The provider reads one automatic Business Center search makes at most: the login's list and each Business Center's pages. (The
 * proof of a Business Center-wide read adds the ten pages of that Business Center's advertiser list, and no more.)
 */
export const tiktokResolutionReads = 40;
/** The one catalog route that takes no Business Center (captured 2026-12-01: tiktok_catalog_location_currency_get lists no required field). */
const catalogRouteWithoutBc = locationCurrencyPath;
/**
 * A catalog request of one advertiser that names no `bc_id` at all. A `bc_id` the caller supplied, whatever its value, is never
 * "left out": the request goes on as it always did and the checks refuse a bad one.
 */
function leavesOutBusinessCenter(p: CompiledRequest): boolean {
  if (p.gateway !== gateway || (p.origin && p.origin !== origin) || !catalogRoute.test(p.path)) return false;
  if (p.path.replace(/^\/open_api/, '') === catalogRouteWithoutBc) return false;
  const bag = p.readOnly && p.method === 'GET' ? p.query : p.method === 'POST' ? p.body : undefined;
  return obj(bag) && bag.bc_id === undefined && typeof p.accountId === 'string' && p.accountId !== '';
}
/** A Business Center's name as one short line that holds no control character, or undefined: it is the Business Center's own text. */
function centerName(v: unknown): string | undefined {
  const name = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return name && name.length <= 80 && !/[\u0000-\u001f\u007f]/.test(name) ? name : undefined;
}
/** `ids` of one page of the login's Business Centers, remembering each one's name (`bcIds` reads the same rows). */
function centersWithNames(names: Map<string, string>): (data: unknown) => string[] | undefined {
  return data => {
    const ids = bcIds(data);
    if (ids && obj(data) && Array.isArray(data.list))
      for (const r of data.list) {
        const info = obj(r) ? (obj(r.bc_info) ? r.bc_info : r) : undefined,
          name = centerName(info?.name),
          id = info?.bc_id;
        if (name && (typeof id === 'string' || typeof id === 'number')) names.set(String(id), name);
      }
    return ids;
  };
}
/** A read of the regions a Business Center's catalogs can be delivered to: the one catalog read that shows no client's data. */
function isRegionRead(p: CompiledRequest): boolean {
  return (
    p.gateway === gateway &&
    (!p.origin || p.origin === origin) &&
    p.method === 'GET' &&
    p.readOnly &&
    availableCountryRoute.test(p.path)
  );
}
function markRegions(plan: CompiledRequest, bc: string): void {
  try {
    plan.tiktokBcRegions = {bc_id: bc};
  } catch {
    /* A frozen plan is left unmarked, and the scope check refuses it. */
  }
}
/**
 * A read of the regions of a Business Center the caller named (r25-tiktok-catalog-regions): the same proof a catalog create in an unbound
 * Business Center has (`verifyBcMembership`: TikTok's list of the login's Business Centers holds it, and its advertiser list holds this
 * advertiser) makes it a Business Center whose regions are read. A proof that does not hold, or cannot be read from TikTok, marks nothing:
 * an administrator's binding admits the read as it always did, and without one the scope check refuses it. The answer says nothing of it, as
 * for any Business Center that was named.
 */
async function provesRegionList(plan: CompiledRequest, stage: ResolveStage): Promise<undefined> {
  const bc = isRegionRead(plan) ? plan.query.bc_id : undefined;
  if (
    typeof bc !== 'string' ||
    !tiktokCatalogIdPattern.test(bc) ||
    typeof plan.accountId !== 'string' ||
    !plan.accountId
  )
    return undefined;
  const first = centerRead(plan, {accountId: plan.accountId, tiktokBcMembershipRead: 'list'}, bcListPath, {
    page: 1,
    page_size: tiktokPageCap.bcGet,
  });
  try {
    await verifyBcMembership({...plan, tiktokBcMembership: {bc_id: bc}}, stage.open(first));
  } catch (e) {
    if ((e instanceof MirrorError && e.code === 'RESOURCE_SCOPE_REQUIRED') || providerFailure(e)) return undefined;
    throw e;
  }
  markRegions(plan, bc);
  return undefined;
}
/**
 * The Business Center of a catalog request that names none, found from the login itself (r25-tiktok-bc-auto, owner 2026-12-01:
 * "i shouldn't ask my users to input every single BC id to every ad account"). Asked before the family's checks and the scope check,
 * by a prepare and by a native read, with the stage's own authority-checked reader (`stage.open`); an inspect makes no request and
 * an execute runs a review that already holds its Business Center.
 *
 * Live reads only, with the login's own token (at most `tiktokResolutionReads`): the login's Business Centers (`/v1.3/bc/get/`, one
 * pass of at most ten pages), then each one's advertisers (`/v1.3/bc/asset/get/`, asset_type ADVERTISER) and, when the request names
 * a catalog, the catalogs of those that list the advertiser (asset_type CATALOG). Exactly one candidate is filled in (`plan.query` or
 * `plan.body` gets `bc_id`); two or more are refused for the caller to choose from (BUSINESS_CENTER_CHOICE_REQUIRED, with only those
 * candidates, each with its own call, and no call that chooses); none is refused with the reason (an API limit: TikTok has no call that
 * adds a user to a Business Center). A Business Center whose list was not read to its end and does not show the advertiser is unknown:
 * with fewer than two candidates AMCP cannot tell, so it asks for the `bc_id` (ASSET_SYNC_LIMIT). A stored attachment is never
 * consulted: it could only add a candidate that this search finds anyway, and trusting it to skip a read could hide one.
 *
 * It decides nothing about access, with one exception it proves rather than assumes (below): the filled `bc_id` goes through the
 * unchanged checks (`authorizeTiktokCatalog`): a create needs the Business Center to list the advertiser (re-read at every read of its
 * review), an existing catalog its binding or assignment. The exception is a read of the Business Center's whole catalog list, which
 * the scope check admits (`tiktokBcOwn`) when the search has just read the Business Center's advertiser list to its end and found
 * only advertisers this actor sees on the login: then no catalog in it can be another client's. The other is a read of the regions a
 * Business Center's catalogs can be delivered to (r25-tiktok-catalog-regions): a list of region codes holds no client's data, so the Business
 * Center the search found (it lists this advertiser) is marked for the scope check whoever else it lists, and one the caller named is proven
 * as a create's is (`provesRegionList`) and marked the same way.
 * Only booleans come out of the lists it reads: no other advertiser or catalog is ever returned, stored or named. A Business Center's
 * name is its own text: it appears at `business_center.name` of the answer and in no sentence of AMCP's.
 */
export async function resolveTiktokBusinessCenter(
  plan: CompiledRequest,
  stage: ResolveStage,
): Promise<JsonObject | undefined> {
  // A Business Center the caller named is never searched for; only a read of its regions is proven (above), the rest is for the checks.
  if (!leavesOutBusinessCenter(plan)) return provesRegionList(plan, stage);
  const advertiser = String(plan.accountId),
    bag = (plan.method === 'GET' ? plan.query : plan.body) as JsonObject,
    catalog = bag.catalog_id;
  // A catalog_id that is not one catalog ID is left to the checks that refuse it.
  if (catalog !== undefined && (typeof catalog !== 'string' || !tiktokCatalogIdPattern.test(catalog))) return undefined;
  const details = {account_id: advertiser},
    limit = (message: string) =>
      new MirrorError('ASSET_SYNC_LIMIT', message + ' Name the exact Business Center (bc_id).', details, 409),
    mark = (kind: 'list' | 'advertisers' | 'catalogs'): Partial<CompiledRequest> => ({
      accountId: advertiser,
      tiktokBcMembershipRead: kind,
    }),
    reader = stage.open(centerRead(plan, mark('list'), bcListPath, {page: 1, page_size: tiktokPageCap.bcGet}));
  let reads = 0;
  const request = (p: CompiledRequest) => {
      if (++reads > tiktokResolutionReads)
        throw limit('This search needs more than ' + tiktokResolutionReads + ' reads of TikTok.');
      return reader(p);
    },
    names = new Map<string, string>(),
    mine = await readIds(
      plan,
      request,
      mark('list'),
      bcListPath,
      page => ({page, page_size: tiktokPageCap.bcGet}),
      centersWithNames(names),
    );
  if (!mine)
    denied(
      'TikTok’s list of this login’s Business Centers could not be read, so AMCP cannot find the Business Center of this request. Name it (bc_id).',
      details,
    );
  if (!mine.complete) throw limit('This login belongs to more Business Centers than one search reads.');
  const holders: string[] = [],
    unknown: string[] = [];
  let holdingAdvertiser = 0;
  for (const bc of [...new Set(mine.ids)].filter(id => tiktokCatalogIdPattern.test(id))) {
    const members = await readIds(
      plan,
      request,
      mark('advertisers'),
      bcAssetPath,
      page => ({bc_id: bc, asset_type: 'ADVERTISER', page, page_size: tiktokPageCap.bcAssetGet}),
      bcAdvertisers,
      advertiser,
    );
    if (!members)
      denied(
        'TikTok’s advertiser list of a Business Center of this login could not be read, so AMCP cannot find the Business Center of this request. Name it (bc_id).',
        details,
      );
    if (!members.ids.includes(advertiser)) {
      if (!members.complete) unknown.push(bc);
      continue;
    }
    holdingAdvertiser++;
    if (catalog === undefined) {
      holders.push(bc);
      continue;
    }
    // The rows of both lists name an asset by `asset_id`, whatever its type (TikTok's page of 2026-12-01).
    const catalogs = await readIds(
      plan,
      request,
      mark('catalogs'),
      bcAssetPath,
      page => ({bc_id: bc, asset_type: 'CATALOG', page, page_size: tiktokPageCap.bcAssetGet}),
      bcAdvertisers,
      catalog,
    );
    if (!catalogs)
      denied(
        'TikTok’s catalog list of a Business Center of this login could not be read, so AMCP cannot find the Business Center of this request. Name it (bc_id).',
        details,
      );
    if (catalogs.ids.includes(catalog)) holders.push(bc);
    else if (!catalogs.complete) unknown.push(bc);
  }
  const candidates = holders.map(id => ({id, ...(names.has(id) ? {name: names.get(id)} : {})}));
  if (candidates.length > 1)
    throw new MirrorError(
      'BUSINESS_CENTER_CHOICE_REQUIRED',
      'Advertiser ' +
        advertiser +
        (catalog === undefined ? ' is' : ' and catalog ' + catalog + ' are') +
        ' listed by more than one Business Center of this login: ' +
        // Their IDs only: a name is the Business Center's own text, and stays in details.candidates, which the answer marks as theirs.
        candidates.map(c => c.id).join(', ') +
        '. Ask the user which one this request is for, then name it (bc_id). details.candidates holds the call for each; none is chosen for you.',
      // One call for each candidate and no `next_call` of its own: an agent that follows the refusal's call must not pick a Business
      // Center nobody chose (an agency's Business Centers list the same advertiser).
      {
        ...details,
        field: 'bc_id',
        candidates: candidates.map(c => ({...c, next_call: stage.callWith('bc_id', c.id)})),
      },
      400,
    );
  if (unknown.length)
    throw limit(
      'TikTok lists more advertisers or catalogs in a Business Center of this login than one search reads, so AMCP cannot tell whether it holds this request’s as well.',
    );
  if (!candidates.length)
    denied(
      holdingAdvertiser
        ? 'TikTok lists advertiser ' +
            advertiser +
            ' in a Business Center of this login, but no Business Center that lists it also lists catalog ' +
            catalog +
            '. Check catalog_id, or name the Business Center (bc_id).'
        : 'This TikTok login’s user is not a member of a Business Center that holds advertiser ' +
            advertiser +
            '. TikTok keeps catalogs in Business Centers: add this user to that Business Center in TikTok, or sign in with a user who is, then Sync.',
      details,
    );
  const chosen = candidates[0]!;
  try {
    if (plan.method === 'GET') plan.query = {...plan.query, bc_id: chosen.id};
    else plan.body = {...(plan.body as JsonObject), bc_id: chosen.id};
  } catch {
    /* A frozen plan is refused below. */
  }
  if ((plan.method === 'GET' ? plan.query : (plan.body as JsonObject)).bc_id !== chosen.id)
    denied('This request cannot be completed with the Business Center AMCP found.', details);
  // A read of the Business Center's whole catalog list (no catalog named) shows every catalog of it. It is admitted only when nothing
  // in the Business Center can be another client's: TikTok's advertiser list of it, read to its end (the ten pages), holds no
  // advertiser this actor does not see on the login (not merely the login's own: a member limited to one client sees that one). This
  // read is the search's own, re-made at every such read; a partial list, one foreign advertiser or an unreadable answer keeps the
  // refusal of the scope check, which says where the advertiser's catalogs are shown. It is not counted in `tiktokResolutionReads`.
  let whole = false;
  // The regions of the Business Center the search found hold no client's data, whoever else it lists: nothing more is proven for them.
  if (isRegionRead(plan)) markRegions(plan, chosen.id);
  else if (plan.method === 'GET' && catalog === undefined) {
    const sees = new Set(stage.visible()),
      all = await readIds(
        plan,
        reader,
        mark('advertisers'),
        bcAssetPath,
        page => ({bc_id: chosen.id, asset_type: 'ADVERTISER', page, page_size: tiktokPageCap.bcAssetGet}),
        bcAdvertisers,
      );
    // An empty list from a skipped read proves nothing: the advertiser itself must be in it (a positive hit).
    if (all?.complete && all.ids.includes(advertiser) && all.ids.every(id => sees.has(id))) {
      try {
        plan.tiktokBcOwn = {bc_id: chosen.id};
      } catch {
        /* A frozen plan keeps the refusal. */
      }
      whole = plan.tiktokBcOwn?.bc_id === chosen.id;
    }
  }
  // Business Center names are the Business Center's own text: the sentence names its ID only, and the name stays in `business_center`.
  return {
    business_center: chosen,
    advertiser_id: advertiser,
    ...(catalog === undefined ? {} : {catalog_id: catalog}),
    message:
      'Business Center ' +
      chosen.id +
      ', found automatically: it lists this advertiser' +
      (catalog === undefined ? '' : ' and this catalog') +
      '.' +
      (whole
        ? ' TikTok’s advertiser list of it holds only advertisers you can see, so its whole catalog list is read.'
        : ''),
  };
}
/**
 * The currency of a catalog create that names none (r25-tiktok-catalog-regions, the one-candidate rule of r25-auto): TikTok's list of
 * locations and currencies (`/v1.3/catalog/location_currency/get/`, which holds no client's data) names the currencies of the create's region.
 * Exactly one is filled into the body, before the review's identity is taken, so that a currency that was found and one that was typed are
 * one request to the guard against creating twice; several are refused for the caller to choose from (CURRENCY_CHOICE_REQUIRED, one call
 * for each candidate and none that chooses); none listed, or a list that cannot be read, refuses the create as a missing currency always
 * was. A currency the caller named is never looked for here (the review checks it against the list), and an inspect sends nothing.
 */
export async function fillTiktokCatalogCurrency(
  plan: CompiledRequest,
  stage: ResolveStage,
): Promise<JsonObject | undefined> {
  if (plan.gateway !== gateway || (plan.origin && plan.origin !== origin) || plan.method !== 'POST') return undefined;
  if (!createPath.test(plan.path) || typeof plan.accountId !== 'string' || !plan.accountId) return undefined;
  const body = obj(plan.body) ? plan.body : undefined,
    conf = body && obj(body.catalog_conf) ? body.catalog_conf : undefined;
  // A region that is not one is for the shape check to refuse; a currency that is there, whatever it is, is the caller's.
  if (!body || !conf || conf.currency !== undefined || typeof conf.region_code !== 'string' || !conf.region_code.trim())
    return undefined;
  const advertiser = plan.accountId,
    read = centerRead(plan, {accountId: advertiser}, locationCurrencyPath, {});
  let rows: Map<string, string[]> | undefined;
  try {
    const answer = await stage.open(read)(read),
      envelope = answer.data;
    rows =
      answer.status === 200 && obj(envelope) && envelope.code === 0 ? locationCurrencies(envelope.data) : undefined;
  } catch (e) {
    // TikTok's own failure leaves the currency unfound (refused below, as a missing one is); AMCP's own checks are never swallowed.
    if (!providerFailure(e)) throw e;
  }
  const found = currencyFor(rows, conf.region_code);
  if (found.kind === 'several') {
    // The call keeps the catalog_conf the caller sent: a `country` that only repeats the region is the compiler's (`withCatalogCountry`).
    const {country, ...withoutCountry} = conf,
      asSent = country === conf.region_code ? withoutCountry : conf;
    throw new MirrorError(
      'CURRENCY_CHOICE_REQUIRED',
      currencyChoice(found.region, found.currencies),
      {
        account_id: advertiser,
        field: 'catalog_conf.currency',
        // One call for each candidate and no `next_call` of its own: an agent that follows the refusal's call must not pick a currency
        // nobody chose. Each call is this prepare with that currency in the payload's catalog_conf.
        candidates: found.currencies.map(id => ({
          id,
          next_call: stage.callWith('payload.catalog_conf', {...asSent, currency: id}),
        })),
      },
      400,
    );
  }
  if (found.kind !== 'one') return currencyNotFound(found, conf.region_code);
  try {
    plan.body = {...body, catalog_conf: {...conf, currency: found.currency}};
  } catch {
    /* A frozen plan is refused below. */
  }
  if (!obj(plan.body) || !obj(plan.body.catalog_conf) || plan.body.catalog_conf.currency !== found.currency)
    denied('This request cannot be completed with the currency AMCP found.', {account_id: advertiser});
  return {
    currency: {code: found.currency, region_code: found.region},
    message: foundCurrency(found.currency, found.region),
  };
}
/** What a catalog request leaves out that the login or TikTok's own lists name: its Business Center, then a create's currency. */
export async function resolveTiktokCatalogRequest(
  plan: CompiledRequest,
  stage: ResolveStage,
): Promise<JsonObject | undefined> {
  const center = await resolveTiktokBusinessCenter(plan, stage),
    currency = await fillTiktokCatalogCurrency(plan, stage);
  if (!currency) return center;
  return {
    ...center,
    ...currency,
    message: [center?.message, currency.message].filter(m => typeof m === 'string').join(' '),
  };
}
/**
 * What a review says of a catalog that is also assigned to advertisers this login does not hold: the count, never their IDs
 * (lead decision 2026-12-01; writes stay allowed, as for a Meta catalog shared in). Empty when none.
 */
export function sharedCatalogNote(states: unknown[]): JsonObject {
  const n = states.map(s => (obj(s) ? s.assigned_to_other_advertisers : undefined)).find(v => typeof v === 'number');
  return typeof n === 'number' && n > 0
    ? {
        assigned_to_other_advertisers: n,
        shared_note:
          'This catalog is also assigned to ' +
          n +
          (n === 1 ? ' advertiser' : ' advertisers') +
          ' this login does not hold; a change to it, to its product sets or to its products reaches them too.',
      }
    : {};
}
/** The destructive reason's added sentence for a catalog delete (see `sharedCatalogNote`). */
export function sharedCatalogDeleteCaution(states: unknown[]): string | undefined {
  const n = sharedCatalogNote(states).assigned_to_other_advertisers;
  return typeof n === 'number'
    ? 'This catalog is also assigned to ' +
        n +
        (n === 1 ? ' advertiser' : ' advertisers') +
        ' this login does not hold; deleting it removes it from them.'
    : undefined;
}
/**
 * The scope check of every catalog read and of the writes of the catalog families (`isWrite`): the plan names a Business
 * Center, and a catalog when the route takes one, and both must be bound. Other requests are left to the other checks.
 */
export function authorizeTiktokCatalog(
  p: CompiledRequest,
  c: Connection,
  account: string,
  store: Store,
  isWrite: (p: CompiledRequest) => boolean,
  bcOnly?: (p: CompiledRequest) => boolean,
): boolean {
  if (p.gateway === gateway && (!p.origin || p.origin === origin) && p.path === assignedPath)
    return authorizeAssignmentRead(p, c, account, store);
  if (p.gateway === gateway && (!p.origin || p.origin === origin) && (p.path === bcAssetPath || p.path === bcListPath))
    return authorizeBcMembershipRead(p, account);
  if (p.gateway !== gateway || (p.origin && p.origin !== origin) || !catalogRoute.test(p.path)) return false;
  const read = p.readOnly && p.method === 'GET';
  if (!read && !(p.method === 'POST' && isWrite(p))) return false;
  const a = (read ? p.query : p.body) as JsonObject | undefined,
    bc = a?.bc_id;
  // A route without a Business Center (the locations and currencies list) is left to the other checks.
  if (bc === undefined && read) return false;
  if (p.accountId !== account) denied('Select an explicit account_id for this catalog request.', {account_id: account});
  // A request that names the advertiser has had its Business Center looked for before this check (`resolveTiktokBusinessCenter`).
  if (bc === undefined)
    denied(
      'This catalog request names no Business Center (bc_id). AMCP finds it itself when the request names the advertiser (account_id) and the login’s user is a member of the Business Center that holds it; otherwise name the exact Business Center (bc_id).',
      {field: 'bc_id'},
    );
  if (typeof bc !== 'string' || !tiktokCatalogIdPattern.test(bc))
    denied('bc_id must be the Business Center ID.', {field: 'bc_id'});
  // A route that names no catalog yet (the migration of one into the Business Center) needs the Business Center alone.
  const catalog = !read && bcOnly?.(p) ? undefined : a?.catalog_id;
  if (catalog !== undefined && (typeof catalog !== 'string' || !tiktokCatalogIdPattern.test(catalog)))
    denied('catalog_id must be one catalog ID.', {field: 'catalog_id'});
  const how = tiktokCatalogOrigin(store, c, account, bc, catalog as string | undefined);
  if (how === 'provider_assignment')
    markAssignment(
      p,
      bc,
      catalog as string,
      store.connectionsWithin(c.tenantId).find(x => x.id === c.id)?.accounts ?? c.accounts,
    );
  // Item 9: a catalog create in a Business Center TikTok lists the advertiser in needs no administrator's binding. Only the
  // create and the state read of its own review are admitted this way (the read carries the create's mark); the mark makes
  // every read of the review re-read the Business Center's advertiser list first (`verifyTiktokAssignment`).
  if (!how && catalog === undefined && a?.catalog_id === undefined && membershipAdmits(p, read, bc)) return true;
  // A native read of a Business Center's whole catalog list that the automatic search found the Business Center of, and proved to hold
  // no advertiser this actor does not see (`resolveTiktokBusinessCenter`, which marks it just before this check): nothing in the list
  // can be another client's, so no binding is needed (r25-tiktok-bc-auto, R4). The mark names the one Business Center, and the search
  // re-reads the advertiser list at every such read.
  if (!how && read && catalog === undefined && a?.catalog_id === undefined && p.tiktokBcOwn?.bc_id === bc) return true;
  // The regions a Business Center's catalogs can be delivered to are a list of region codes, no client's data: the read of them is admitted
  // for the one Business Center the search found, or proved the one the caller named, to be the login's and to list this advertiser, with
  // exactly the one parameter it takes (r25-tiktok-catalog-regions; the mark is `resolveTiktokBusinessCenter`'s, which no caller sends).
  if (!how && isRegionRead(p) && p.tiktokBcRegions?.bc_id === bc && Object.keys(a ?? {}).every(key => key === 'bc_id'))
    return true;
  // Where TikTok gives no proof the refusal says what it lacks. The binding panel is an optional override for administrators, never
  // the way in: a create, and a catalog TikTok assigns to the advertiser, need none (r25-tiktok-bc-auto, item 3).
  if (!how)
    denied(
      catalog === undefined
        ? read
          ? isRegionRead(p)
            ? 'TikTok’s lists do not show AMCP that this Business Center is one of this login’s and lists this advertiser, so AMCP does not read its regions. Leave bc_id out and AMCP finds the Business Center of the advertiser itself (the login’s user must be a member of it); an administrator may also bind the Business Center on the website as an optional override.'
            : 'AMCP lists a Business Center’s whole catalog list only for a Business Center it found itself (name the advertiser and leave bc_id out) whose advertiser list, read to its end, holds no advertiser beyond those you can see on this login, or where an administrator bound it: that list otherwise also shows other advertisers’ catalogs, and TikTok cannot filter it to this advertiser. Name a catalog (catalog_id) that TikTok assigns to this advertiser instead (the website lists them under Catalogs on this login); an administrator may also bind the Business Center on the website as an optional override.'
          : 'AMCP changes a Business Center as a whole (a catalog moved into it) only where an administrator bound it on the website: TikTok gives no proof that this advertiser may. A catalog create needs no binding where TikTok lists the advertiser in the Business Center.'
        : 'TikTok gives AMCP no proof that this advertiser may use catalog ' +
            catalog +
            ': TikTok does not assign it to the advertiser, AMCP did not create it on this login and no administrator bound it. Assign the catalog to this advertiser in TikTok Business Center, then Sync; an administrator may also bind it on the website as an optional override.',
      {bc_id: bc, ...(catalog === undefined ? {} : {catalog_id: catalog}), account_id: account},
    );
  return true;
}

const asJson = (b: TiktokCatalogBinding) => b as unknown as JsonObject;
/** What the website's binding routes call (server/resource-binding-routes.ts), through the TikTok hooks. */
export const tiktokCatalogBindingHooks: ResourceBindingHooks = {
  website:
    'If it is a Business Center or a catalog, an administrator binds it on the website: Connections, then Manage on this login, under Business Center and catalog access.',
  // The Business Centers the login sees: its website discovery's `business_centers` kind (src/tiktok-login.ts), which reads
  // GET /v1.3/bc/get/ with the login's own credentials. The tool path's scope guard refuses that read, so it never goes there.
  // An advertiser's own Business Centers are another kind, `business_center_links`, which the automatic run attaches (r25-tiktok-bc-auto).
  centers: {kind: 'business_centers'},
  // The Business Center of a catalog request that names none, found from the login (r25-tiktok-bc-auto), and the currency of a create
  // that names none, found from TikTok's list of locations and currencies (r25-tiktok-catalog-regions).
  resolve: resolveTiktokCatalogRequest,
  list: (store, connection) => listTiktokCatalogBindings(store, connection).map(asJson),
  bind(store, actor, connection, input) {
    const binding = bindTiktokCatalog(store, actor, connection, input);
    auditTiktokCatalogBinding(store, connection.tenantId, 'tiktok_catalog_bound', binding, actor.userId);
    return asJson(binding);
  },
  unbind(store, actor, connection, input) {
    const removed = unbindTiktokCatalog(store, connection, input);
    if (removed)
      auditTiktokCatalogBinding(
        store,
        connection.tenantId,
        'tiktok_catalog_unbound',
        {
          connection_id: connection.id,
          account_id: String(input.account_id),
          bc_id: String(input.bc_id),
          catalog_id: String(input.catalog_id ?? ''),
          origin: 'administrator',
        },
        actor.userId,
      );
    return removed;
  },
  /**
   * The automatic run's catalogs (asset kind `catalogs`, one asset per catalog and advertiser): each becomes a binding of origin
   * `provider_assignment` for an advertiser this login holds, unless an administrator's or a receipt's binding is there. A
   * complete group removes the assignment bindings it no longer shows.
   */
  attach(store, connection, group) {
    if (group.kind !== 'catalogs') return;
    const repo = store.repo(kind, connection.tenantId),
      keep = new Set<string>(),
      at = new Date(group.readAt).toISOString();
    for (const a of group.assets) {
      const {parentId: account, containerId: bc, id: catalog} = a;
      if (
        typeof account !== 'string' ||
        !connection.accounts.includes(account) ||
        typeof bc !== 'string' ||
        !tiktokCatalogIdPattern.test(bc) ||
        typeof catalog !== 'string' ||
        !tiktokCatalogIdPattern.test(catalog)
      )
        continue;
      const id = bindingId(connection.id, account, bc, catalog),
        existing = repo.payload(id);
      keep.add(id);
      if (existing && existing.origin !== 'provider_assignment') continue;
      const binding: TiktokCatalogBinding = {
        connection_id: connection.id,
        account_id: account,
        bc_id: bc,
        catalog_id: catalog,
        origin: 'provider_assignment',
        bound_by: 'provider assignment',
        bound_at: typeof existing?.bound_at === 'string' ? existing.bound_at : at,
        proof: typeof a.proof === 'string' ? a.proof : assignedPath,
        read_at: at,
      };
      repo.put(id, asJson(binding));
      if (!existing)
        auditTiktokCatalogBinding(store, connection.tenantId, 'tiktok_catalog_bound', binding, binding.bound_by);
    }
    if (!group.complete) return;
    for (const row of listTiktokCatalogBindings(store, connection)) {
      const id = bindingId(connection.id, row.account_id, row.bc_id, row.catalog_id);
      // A Business Center TikTok answered cannot hold catalogs shows none, which is no proof that a binding recorded for it is gone: it is kept (S3-4).
      if (group.skippedContainers?.includes(row.bc_id)) continue;
      if (row.origin === 'provider_assignment' && !keep.has(id) && repo.delete(id))
        auditTiktokCatalogBinding(store, connection.tenantId, 'tiktok_catalog_unbound', row, 'provider assignment');
    }
  },
};
