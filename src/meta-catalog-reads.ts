import type {CompiledRequest, Connection, JsonObject} from './types.js';
import type {Store} from './store.js';
import {metaRoute} from './meta-version.js';

/**
 * Native reads of Meta catalog data (package r25-meta-catalog-reads; the owner's rule of full coverage, 2026-11-29). A product set or
 * catalog read was refused RESOURCE_SCOPE_REQUIRED with nothing to offer, even for a set the account's own creatives use.
 *
 * Ownership is learned from reads the guard itself authorized, and kept under namespaced keys, never the bare ID: ScopeGuard's
 * resource() opens every edge and method under a remembered bare ID (assigned_users, user_tasks, writes), a key such as
 * product_catalogs/{id} can never equal a path's first segment, so it opens only the exact read routes below (the way adspixels/{id} does).
 *   act_{id} read (data.business.id)            -> business/{id}
 *   business owned_product_catalogs list         -> product_catalogs/{id} per row (a row naming another business learns nothing)
 *   business client_product_catalogs list        -> product_catalogs/{id} per row: shared-in catalogs (owner decision, 2026-11-29: every
 *                                                   shared-in catalog; the write families still compare the catalog's business with the account's)
 *   product catalog product_sets list            -> product_sets/{id} per row, of an owned or a shared-in catalog
 * Each learned key lasts the store's five minutes. Only the account's own business path starts the chain; a link that cannot be read
 * learns nothing, so the read stays refused.
 *
 * Edges covered are Meta's reference pages (read 2026-11-29) under https://developers.facebook.com/docs/marketing-api/reference/ :
 * product-catalog/{edge} for each catalog edge below, product-set/{edge}, business/owned_product_catalogs and
 * business/client_product_catalogs. diagnostics, event_stats and categories return diagnostics groups, daily aggregate counts per event
 * and source, and category nodes; check_batch_request_status returns handle, status, warnings and error counts; the three *_batch edges
 * read a batch by its handle (their reference names no person). Nothing covered names a person, another business's account or pixel rows.
 * Excluded, with the reason (they stay refused):
 *   assigned_users, user_tasks                                           people and permission edges
 *   connected_businesses, collaborative_ads_share_settings,
 *   dpa_eligible_ad_accounts, check_marketplace_partner_sellers_status   name other businesses or accounts
 *   data_sources, external_event_sources, smart_pixel_settings           pixel and event-source data, which has its own gate (adspixels/)
 *   da_checks, facets                                                    Meta's reference has no page for either edge (HTTP 404 on every
 *                                                                        URL form tried, 2026-11-29), so nothing shows what they return
 * Every POST and DELETE, and every other business edge, is not claimed.
 */
const gateway = 'meta_native_action';
const businessEdges = ['owned_product_catalogs', 'client_product_catalogs'];
const catalogEdges = [
  'automotive_models',
  'bundle_folders',
  'bundles',
  'catalog_segments',
  'categories',
  'check_batch_request_status',
  'destinations',
  'diagnostics',
  'event_stats',
  'flights',
  'home_listings',
  'hotel_rooms_batch',
  'hotels',
  'local_service_businesses',
  'pricing_variables_batch',
  'product_feeds',
  'product_groups',
  'product_sets',
  'product_sets_batch',
  'products',
  'vehicle_offers',
  'vehicles',
];
const setEdges = [
  'automotive_models',
  'destinations',
  'flights',
  'home_listings',
  'hotels',
  'products',
  'vehicle_offers',
  'vehicles',
];
export type MetaCatalogKind = 'business' | 'catalog' | 'set';
const kinds = {
  business: {action: 'business', edges: businessEdges, key: 'business/', field: 'business_id'},
  catalog: {action: 'product_catalog', edges: catalogEdges, key: 'product_catalogs/', field: 'product_catalog_id'},
  set: {action: 'product_set', edges: setEdges, key: 'product_sets/', field: 'product_set_id'},
} as const;
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const emptyBody = (body: unknown) =>
  body === undefined ||
  (!!body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body as JsonObject).length === 0);
const key = (kind: MetaCatalogKind, id: string) => kinds[kind].key + id;

/** The catalog-data read a request is (its kind, object and edge), or undefined for any other request. */
export function metaCatalogRead(p: CompiledRequest): {kind: MetaCatalogKind; id: string; edge: string} | undefined {
  if (
    p.gateway !== gateway ||
    p.method !== 'GET' ||
    !p.readOnly ||
    !emptyBody(p.body) ||
    p.specialTransport ||
    (p.origin && p.origin !== 'https://graph.facebook.com')
  )
    return;
  const m = metaRoute('([1-9][0-9]{0,31})/([a-z_]+)$').exec(p.path);
  if (!m) return;
  for (const kind of Object.keys(kinds) as MetaCatalogKind[])
    if (
      (kinds[kind].edges as readonly string[]).includes(m[2]) &&
      p.action === 'meta_' + kinds[kind].action + '_id_' + m[2] + '_get'
    )
      return {kind, id: m[1], edge: m[2]};
  return;
}
/** True for a catalog-data read of an object this account's reads proved, in the last five minutes. */
export function authorizeMetaCatalogRead(p: CompiledRequest, c: Connection, account: string, store: Store): boolean {
  const read = metaCatalogRead(p);
  return !!read && store.ownsResource(c, account, key(read.kind, read.id));
}
/** Learns the business, catalogs and sets of successful reads the guard authorized (see the table at the top). */
export function observeMetaCatalogs(p: CompiledRequest, c: Connection, account: string, data: unknown, store: Store) {
  if (p.gateway !== gateway || p.method !== 'GET') return;
  const d = data as JsonObject;
  if (!d || typeof d !== 'object' || Array.isArray(d) || d.error !== undefined) return;
  if (p.action === 'meta_ad_account_id_get' && metaRoute('act_[0-9]{1,32}$').test(p.path)) {
    const business = (d.business as JsonObject | undefined)?.id;
    if (numeric(business)) store.rememberResource(c, account, key('business', business));
    return;
  }
  const read = metaCatalogRead(p);
  if (!read || !Array.isArray(d.data) || !store.ownsResource(c, account, key(read.kind, read.id))) return;
  const learn = (kind: MetaCatalogKind, own?: string) => {
    for (const row of d.data as unknown[]) {
      const r = row && typeof row === 'object' ? (row as JsonObject) : {};
      const rowBusiness = (r.business as JsonObject | undefined)?.id;
      if (numeric(r.id) && (own === undefined || rowBusiness === undefined || rowBusiness === own))
        store.rememberResource(c, account, key(kind, r.id));
    }
  };
  if (read.kind === 'business' && read.edge === 'owned_product_catalogs') learn('catalog', read.id);
  else if (read.kind === 'business' && read.edge === 'client_product_catalogs') learn('catalog');
  else if (read.kind === 'catalog' && read.edge === 'product_sets') learn('set');
}
/** What a refused catalog read says (field and message), from its action's route template; undefined for any other route. */
export function metaCatalogRefusal(template: string | undefined): {field: string; message: string} | undefined {
  const m = /^\/v[^/]+\/\{(business_id|product_catalog_id|product_set_id)\}\/([a-z_]+)$/.exec(template ?? '');
  const kind = (Object.keys(kinds) as MetaCatalogKind[]).find(k => kinds[k].field === m?.[1]);
  if (!kind || !(kinds[kind].edges as readonly string[]).includes(m![2])) return;
  return {
    field: kinds[kind].field,
    message:
      kind === 'business'
        ? 'Only the ad account’s own business is readable: read the ad account with fields=id,business{id} first.'
        : 'Only catalogs of the ad account’s business, owned or shared in, and their product sets are readable. Read the ad account with fields=id,business{id}, then the business’s owned_product_catalogs or client_product_catalogs list' +
          (kind === 'set' ? ', then the catalog’s product_sets list' : '') +
          ' (page through it if the ID is not on the first page); each ID it returns is usable for five minutes.',
  };
}
