import {randomUUID} from 'node:crypto';
import {MirrorError} from './errors.js';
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
  page_size: 100,
});
/**
 * Marks a request that only a provider assignment authorizes, so its review re-reads the assignment (`verifyTiktokAssignment`).
 * A plan that cannot carry the mark is refused: the check never admits what it cannot re-verify.
 */
function markAssignment(p: CompiledRequest, bc: string, catalog: string | undefined): void {
  if (catalog === undefined) return denied('A catalog assignment never admits a Business Center request.', {bc_id: bc});
  try {
    p.tiktokCatalogAssignment = {bc_id: bc, catalog_id: catalog};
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
 * qualified catalog: bc_id, asset_type, filtering, keyword, page, page_size; the answer's fields are UNVERIFIED, the page did not
 * render on 2026-12-01): `list` of rows holding `asset_id` (or `advertiser_id`), or of IDs. An unknown shape is undefined.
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
    own = read && p.tiktokBcMembership?.bc_id === bc && !!(p as {tiktokCatalogState?: unknown}).tiktokCatalogState;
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
/**
 * Re-reads that TikTok lists the advertiser in the Business Center of a marked create (item 9), for every read of its review at
 * prepare and at execute: refuses RESOURCE_SCOPE_REQUIRED when the advertiser is not named, the read fails or the shape is unknown.
 */
async function verifyBcMembership(
  read: CompiledRequest,
  request: (p: CompiledRequest) => Promise<TransportResult>,
): Promise<void> {
  const m = read.tiktokBcMembership;
  if (!m) return;
  const details = {bc_id: m.bc_id, account_id: read.accountId};
  for (let page = 1; page <= 10; page++) {
    const plan = {
      ...read,
      tiktokCatalogState: undefined,
      tiktokCatalogKit: undefined,
      tiktokBcMembership: undefined,
      action: 'AMCP_STATE_READ',
      method: 'GET',
      path: bcAssetPath,
      query: {bc_id: m.bc_id, asset_type: 'ADVERTISER', page, page_size: 100},
      body: undefined,
      headers: {},
      readOnly: true,
      destructive: false,
      requiresConfirmation: false,
    } as CompiledRequest;
    const answer = await request(plan),
      envelope = answer.data,
      data = obj(envelope) && envelope.code === 0 && obj(envelope.data) ? envelope.data : undefined,
      ids = answer.status === 200 ? bcAdvertisers(data) : undefined;
    if (!ids)
      denied(
        'TikTok’s advertiser list of this Business Center could not be read, so AMCP does not create a catalog in it.',
        details,
      );
    if (ids.includes(String(read.accountId))) return;
    const pages = obj(data) && obj(data.page_info) ? data.page_info.total_page : undefined;
    if (!(typeof pages === 'number' && pages > page)) break;
  }
  denied(
    'TikTok does not list this advertiser in this Business Center, so AMCP does not create a catalog in it.',
    details,
  );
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
 * anything is sent. An unreadable or unrecognized answer refuses as well. An unmarked request is left alone.
 */
export async function verifyTiktokAssignment(
  read: CompiledRequest,
  request: (p: CompiledRequest) => Promise<TransportResult>,
): Promise<void> {
  await verifyBcMembership(read, request);
  const a = read.tiktokCatalogAssignment;
  if (!a) return;
  for (let page = 1; page <= 10; page++) {
    const plan = {
      ...read,
      tiktokCatalogState: undefined,
      tiktokCatalogKit: undefined,
      tiktokCatalogAssignment: undefined,
      tiktokAssignmentRead: true,
      action: 'AMCP_STATE_READ',
      method: 'GET',
      path: assignedPath,
      query: assignmentQuery(a.bc_id, a.catalog_id, page),
      body: undefined,
      headers: {},
      readOnly: true,
      destructive: false,
      requiresConfirmation: false,
    } as CompiledRequest;
    const answer = await request(plan),
      envelope = answer.data,
      data = obj(envelope) && envelope.code === 0 && obj(envelope.data) ? envelope.data : undefined,
      ids = answer.status === 200 ? assignedAdvertisers(data) : undefined;
    if (!ids)
      denied('TikTok’s assignment of this catalog could not be read, so AMCP does not use it.', {
        bc_id: a.bc_id,
        catalog_id: a.catalog_id,
      });
    if (ids.includes(String(read.accountId))) return;
    const pages = obj(data) && obj(data.page_info) ? data.page_info.total_page : undefined;
    if (!(typeof pages === 'number' && pages > page)) break;
  }
  denied('TikTok no longer assigns this catalog to this advertiser.', {
    bc_id: a.bc_id,
    catalog_id: a.catalog_id,
    account_id: read.accountId,
  });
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
  if (how === 'provider_assignment') markAssignment(p, bc, catalog as string);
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
