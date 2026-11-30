import {randomUUID} from 'node:crypto';
import {MirrorError} from './errors.js';
import {sha256} from './security.js';
import type {ResourceBindingHooks} from './provider-adapter.js';
import type {Store} from './store.js';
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
 * A Business Center binding authorizes the reads of the Business Center's catalog list and the creation of a catalog; any
 * read or write that names a catalog needs that catalog's own binding.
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
  origin: 'administrator' | 'receipt';
  bound_by: string;
  bound_at: string;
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
  if (existing) return existing as unknown as TiktokCatalogBinding;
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
  const bound = isTiktokCatalogBound(store, c, account, bc, catalog as string | undefined);
  if (!bound)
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
  // The Business Centers the login sees: GET /v1.3/bc/get/, whose list holds {bc_info: {bc_id, name}} rows. UNVERIFIED against
  // TikTok's page in this package (no network): a row that names its id one level up is read as well.
  centers: {
    action: 'tiktok_bc_get',
    read(answer) {
      const d = (answer as JsonObject | undefined)?.data,
        list = (d as JsonObject | undefined)?.data ?? d,
        rows = (list as JsonObject | undefined)?.list;
      return (Array.isArray(rows) ? rows : []).flatMap((r: unknown) => {
        const row = r as JsonObject,
          info = (row?.bc_info ?? row) as JsonObject,
          id = info?.bc_id;
        return typeof id === 'string' && /^\d{1,32}$/.test(id)
          ? [{id, ...(typeof info.name === 'string' ? {name: info.name} : {})}]
          : [];
      });
    },
  },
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
};
