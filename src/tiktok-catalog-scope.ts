import {randomUUID} from 'node:crypto';
import {MirrorError} from './errors.js';
import {stateReadOf} from './family-kit.js';
import {sha256} from './security.js';
import type {ResourceBindingHooks} from './provider-adapter.js';
import type {Store} from './store.js';
import type {TransportResult} from './transport.js';
import type {Actor, CompiledRequest, Connection, JsonObject} from './types.js';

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
  if (typeof bc !== 'string' || !tiktokCatalogIdPattern.test(bc))
    invalid('bc_id must be the Business Center ID.', {field: 'bc_id'});
  if (typeof catalog !== 'string' || (catalog !== '' && !tiktokCatalogIdPattern.test(catalog)))
    invalid('catalog_id must be a catalog ID, or absent to bind the Business Center.', {field: 'catalog_id'});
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
    const plan = stateReadOf(read, 'AMCP_STATE_READ', path, query(page), {
      tiktokCatalogState: undefined,
      tiktokCatalogKit: undefined,
      tiktokBcMembership: undefined,
      tiktokCatalogAssignment: undefined,
      tiktokAssignmentRead: undefined,
      tiktokBcMembershipRead: undefined,
      ...mark,
    } as Partial<CompiledRequest>);
    const answer = await request(plan),
      envelope = answer.data,
      data = obj(envelope) && envelope.code === 0 && obj(envelope.data) ? envelope.data : undefined,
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
      {tiktokBcMembershipRead: 'list'},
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
    {tiktokBcMembershipRead: 'advertisers'},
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
 * The two server-side Business Center reads of `verifyBcMembership`, and only those: GET, read-only, flagged by it (never by a
 * caller), the selected advertiser, and exactly the parameters it sends (the advertiser list asks for asset_type ADVERTISER of one
 * bc_id that the login's own Business Center list held). The same paths asked for by an MCP caller carry no flag and stay refused.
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
    (!list && (q.asset_type !== 'ADVERTISER' || typeof q.bc_id !== 'string' || !tiktokCatalogIdPattern.test(q.bc_id)))
  )
    denied('Only the Business Center membership re-read of a catalog create is admitted here.', {account_id: account});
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
      {tiktokAssignmentRead: true},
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
  if (typeof bc !== 'string' || !tiktokCatalogIdPattern.test(bc))
    denied('Name the exact Business Center (bc_id) of this catalog request.', {field: 'bc_id'});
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
  if (!how)
    denied(
      catalog === undefined
        ? 'An administrator must bind this Business Center (bc_id) to the selected advertiser and login on the website before AMCP reads its catalogs or creates one. Advertiser access alone does not grant access to a Business Center.'
        : 'An administrator must bind this exact Business Center and catalog (bc_id and catalog_id) to the selected advertiser and login on the website. A catalog AMCP created on this login is bound by its receipt. Advertiser access alone does not grant access to a catalog.',
      {bc_id: bc, ...(catalog === undefined ? {} : {catalog_id: catalog}), account_id: account},
    );
  return true;
}

const asJson = (b: TiktokCatalogBinding) => b as unknown as JsonObject;
/** What the website's binding routes call (server/resource-binding-routes.ts), through the TikTok hooks. */
export const tiktokCatalogBindingHooks: ResourceBindingHooks = {
  // The Business Centers the login sees: its website discovery's `business_centers` kind (src/tiktok-login.ts), which reads
  // GET /v1.3/bc/get/ with the login's own credentials. The tool path's scope guard refuses that read, so it never goes there.
  centers: {kind: 'business_centers'},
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
      if (row.origin === 'provider_assignment' && !keep.has(id) && repo.delete(id))
        auditTiktokCatalogBinding(store, connection.tenantId, 'tiktok_catalog_unbound', row, 'provider assignment');
    }
  },
};
