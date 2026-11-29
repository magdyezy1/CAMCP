import type {CompiledRequest, Connection, JsonObject} from './types.js';
import type {Store} from './store.js';
import {MirrorError} from './errors.js';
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
 * and source, and category nodes; da_checks returns DACheck nodes (action_uri, description, key, result, title, user_message: Meta's DACheck reference); check_batch_request_status returns handle, status, warnings and error counts; the three *_batch edges
 * read a batch by its handle (their reference names no person). Nothing covered names a person, another business's account or pixel rows.
 * Excluded, with the reason (they stay refused):
 *   assigned_users, user_tasks                                           people and permission edges
 *   connected_businesses, collaborative_ads_share_settings,
 *   dpa_eligible_ad_accounts, check_marketplace_partner_sellers_status   name other businesses or accounts
 *   data_sources, external_event_sources, smart_pixel_settings           pixel and event-source data, which has its own gate (adspixels/)
 *   facets                                                               no return type in Meta's reference (no page, not in the Product Catalog edges
 *                                                                        table, not in the pinned SDK or the vendor mirror), so nothing shows what it returns
 * Every POST and DELETE, and every other business edge, is not claimed.
 *
 * Graph returns an edge inline when it is named as a field (fields=id,assigned_users) and nests further with {...} or .limit(n), so a
 * covered read may name only plain field identifiers, none of them an excluded edge: any other `fields` is refused INVALID_ARGUMENT
 * before ownership is looked at, as the pixel reads refuse theirs (src/meta-dataset-scope.ts).
 */
const gateway = 'meta_native_action';
/**
 * Every excluded edge of the table above, and the Product Catalog edge agencies that no action routes; a field of this name would return it inline.
 * Meta's Fields and Edges tables (read 2026-11-29): https://developers.facebook.com/docs/marketing-api/reference/product-catalog/ (fields id,
 * business, checkout_urls, da_display_settings, default_image_url, fallback_image_url, feed_count, is_catalog_segment, is_local_catalog, name,
 * product_count, vertical: none names a person; edges agencies, assigned_users, collaborative_ads_share_settings, data_sources,
 * external_event_sources are excluded here) and https://developers.facebook.com/docs/marketing-api/reference/product-item/ (85 fields, none a
 * person but capabilities_disabled_by_user; product_catalog and product_feed return nodes with their default fields). The Product Set page
 * has no reachable reference (HTTP 404), so a name pattern backs the list (personOrAccountField).
 * business and owner_business stay readable: other businesses' catalog ownership is visible by the owner's acceptance.
 */
export const metaCatalogExcludedEdges: readonly string[] = Object.freeze([
  'agencies',
  'assigned_users',
  'user_tasks',
  'connected_businesses',
  'collaborative_ads_share_settings',
  'dpa_eligible_ad_accounts',
  'check_marketplace_partner_sellers_status',
  'data_sources',
  'external_event_sources',
  'smart_pixel_settings',
  'facets',
]);
const businessEdges = ['owned_product_catalogs', 'client_product_catalogs'];
const catalogEdges = [
  'automotive_models',
  'bundle_folders',
  'bundles',
  'catalog_segments',
  'categories',
  'check_batch_request_status',
  'da_checks',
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

/** The catalog-data route a request is (its kind, object and edge), whatever it asks for, or undefined for any other request. */
export function metaCatalogRoute(p: CompiledRequest): {kind: MetaCatalogKind; id: string; edge: string} | undefined {
  if (
    p.gateway !== gateway ||
    p.method !== 'GET' ||
    !p.readOnly ||
    !emptyBody(p.body) ||
    p.specialTransport ||
    (p.origin && p.origin !== 'https://graph.facebook.com')
  )
    return;
  const [, id = '', edge = ''] = metaRoute('([1-9][0-9]{0,31})/([a-z_]+)$').exec(p.path) ?? [];
  if (!id) return;
  for (const kind of Object.keys(kinds) as MetaCatalogKind[])
    if (
      (kinds[kind].edges as readonly string[]).includes(edge) &&
      p.action === 'meta_' + kinds[kind].action + '_id_' + edge + '_get'
    )
      return {kind, id, edge};
  return;
}
/** Belt and braces: a field whose name suggests a user, agency, ad account, share settings, permission or access is refused, listed or not. */
const personOrAccountField = /user|agenc|ad_account|share_setting|permission|access/i;
/** True when `fields`, if sent, is a comma-separated list of plain identifiers, none an excluded edge or matching the pattern above. */
const plainFields = (fields: unknown) =>
  fields === undefined ||
  (typeof fields === 'string' &&
    fields
      .split(',')
      .every(
        f =>
          /^[A-Za-z_][A-Za-z0-9_]*$/.test(f) &&
          !metaCatalogExcludedEdges.includes(f.toLowerCase()) &&
          !personOrAccountField.test(f),
      ));
/** The catalog-data read a request is: its route, with no field that would return another edge inline. */
export function metaCatalogRead(p: CompiledRequest): {kind: MetaCatalogKind; id: string; edge: string} | undefined {
  return plainFields(p.query.fields) ? metaCatalogRoute(p) : undefined;
}
/**
 * True for a catalog-data read of an object this account's reads proved, in the last five minutes. A read whose `fields` could return
 * an excluded edge or nest is refused INVALID_ARGUMENT before the ownership is looked at and before any request, owned or not.
 */
export function authorizeMetaCatalogRead(p: CompiledRequest, c: Connection, account: string, store: Store): boolean {
  const route = metaCatalogRoute(p);
  if (!route) return false;
  if (!plainFields(p.query.fields))
    throw new MirrorError(
      'INVALID_ARGUMENT',
      'A catalog read names only plain fields: comma-separated names, with no braces, parentheses or dots, and none of the people, permission, other-business or pixel edges (' +
        metaCatalogExcludedEdges.join(', ') +
        ').',
      {field: 'fields'},
    );
  return store.ownsResource(c, account, key(route.kind, route.id));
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
  const [, param, edge = ''] =
    /^\/v[^/]+\/\{(business_id|product_catalog_id|product_set_id)\}\/([a-z_]+)$/.exec(template ?? '') ?? [];
  const kind = (Object.keys(kinds) as MetaCatalogKind[]).find(k => kinds[k].field === param);
  if (!kind || !(kinds[kind].edges as readonly string[]).includes(edge)) return;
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
