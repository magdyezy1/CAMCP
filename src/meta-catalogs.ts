import {MirrorError} from './errors.js';
import type {CompiledRequest, Connection, DeclaredOperation, JsonObject} from './types.js';
import type {TransportResult} from './transport.js';

/**
 * What Meta catalog families share (meta-product-sets.ts, meta-catalog-products.ts): the permissions they need, Meta's
 * refusals as the transport raises them, reads that may find nothing, and the rule that AMCP changes only catalogs of
 * the selected ad account's business.
 */
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
export function assertMetaCatalogScope(c: Connection, write: boolean, what: string): void {
  const has = (s: string) => c.scopes.includes(s);
  if (write ? !(has('catalog_management') && has('ads_management')) : !(has('ads_read') || has('ads_management')))
    throw new MirrorError(
      'INSUFFICIENT_SCOPE',
      write
        ? what +
            ' need the recorded catalog_management and ads_management permissions. Reconnect the Meta login with reviewed writes allowed and approve catalog management, then retry.'
        : what + ' need ads_read or ads_management. Select a login already authorized for account reads.',
      write ? {required: ['catalog_management', 'ads_management']} : {required_any: ['ads_read', 'ads_management']},
      403,
    );
}
/** Meta's refusal of a read, as the transport raises it: HTTP 400 with the native error in the details. */
export function metaRefusal(e: unknown): JsonObject | undefined {
  if (!(e instanceof MirrorError) || e.code !== 'UPSTREAM_ERROR' || e.status !== 400) return;
  const up = object(e.details?.upstream) ? (e.details.upstream as JsonObject) : {};
  return object(up.error) ? up.error : undefined;
}
/** Meta's own refusal of a read: its native error (HTTP 400), or the permission refusal the transport names for code 10 and 200-299. */
export const metaReadRefused = (e: unknown) =>
  !!metaRefusal(e) || (e instanceof MirrorError && e.code === 'PROVIDER_PERMISSION_MISSING');
/** "Unsupported get request" (code 100, subcode 33): the object does not exist or is not visible. */
export function metaAbsent(e: unknown): boolean {
  const err = metaRefusal(e);
  return (
    (e instanceof MirrorError && (e.status === 404 || e.code === 'NOT_FOUND')) ||
    (!!err && Number(err.code) === 100 && Number(err.error_subcode) === 33)
  );
}
/** A read that may find nothing: the reply's data, or undefined when Meta says the object does not exist. */
export async function optionalMetaRead(
  fetch: (p: CompiledRequest) => Promise<TransportResult>,
  q: CompiledRequest,
  label: string,
): Promise<JsonObject | undefined> {
  let r: TransportResult;
  try {
    r = await fetch(q);
  } catch (e) {
    if (metaAbsent(e)) return undefined;
    throw e;
  }
  if (r.status !== 200 || !object(r.data) || r.data.error)
    throw new MirrorError('INCOMPLETE_STATE', 'Meta did not return the ' + label + '.', {}, 502);
  return r.data as JsonObject;
}
/**
 * Counts are left out: feeds change them all the time, and a review compares its state again before it executes.
 */
export const metaCatalogFields = 'id,name,vertical,business{id}';
/** The catalog as a review shows it, from a read with metaCatalogFields. */
export function metaCatalogView(c: JsonObject | undefined, id: string): JsonObject {
  return c
    ? {
        present: true,
        id: String(c.id),
        name: c.name ?? null,
        vertical: c.vertical ?? null,
        business: object(c.business) && c.business.id !== undefined ? String(c.business.id) : null,
      }
    : {present: false, id};
}
/**
 * A catalog in scope is the account business's own, or one shared in with it: listed in that business's
 * client_product_catalogs (owner decision 2026-11-29, package r25-meta-catalog-writes: every shared-in catalog, the same rule as the
 * reads in src/meta-catalog-reads.ts). The proof is the list read at prepare and again at execute, as `shared_in` in the state.
 */
export type MetaSharedIn = {status: 'shared'; owner: string | null} | {status: 'unreadable' | 'truncated' | 'absent'};
/** Fields of the shared-in list read and its page size; the families tag the read with {business} and authorize exactly this. */
export const metaSharedInFields = 'id',
  metaSharedInPageSize = 100;
/**
 * Pages the account business's client_product_catalogs (`first`, a read the family built and tagged) for `catalog`, which is
 * not the business's own. Fails closed: a refused list is `unreadable`, one that runs out of pages or lacks a cursor `truncated`,
 * one that ends without the catalog `absent`. Only Meta's own refusal is folded in; any other error stays the caller's.
 */
export async function readMetaSharedIn(
  fetch: (p: CompiledRequest) => Promise<TransportResult>,
  first: CompiledRequest,
  catalog: JsonObject,
  maxPages: number,
): Promise<MetaSharedIn> {
  let q = first;
  for (let page = 0; ; page++) {
    if (page >= maxPages) return {status: 'truncated'};
    let r: TransportResult;
    try {
      r = await fetch(q);
    } catch (e) {
      if (metaReadRefused(e)) return {status: 'unreadable'};
      throw e;
    }
    const d = r.data;
    if (r.status !== 200 || !object(d) || d.error || !Array.isArray(d.data)) return {status: 'unreadable'};
    if (d.data.some(row => object(row) && String(row.id) === String(catalog.id)))
      return {status: 'shared', owner: typeof catalog.business === 'string' ? catalog.business : null};
    if (!(object(d.paging) && d.paging.next)) return {status: 'absent'};
    const after = object(d.paging.cursors) ? d.paging.cursors.after : undefined;
    if (typeof after !== 'string' || !after) return {status: 'truncated'};
    q = {...q, query: {...q.query, after}};
  }
}
/**
 * What a catalog-family deletion declares of its target (r25-meta-catalog-answers): id and name, never a status. A catalog, feed or
 * product set has no serving status, and the reason once took `shared_in.status` ("shared", the catalog's proof) for it.
 */
export function metaCatalogDeleteOperation(entity: string, id: string, node: unknown): DeclaredOperation {
  const name = object(node) && node.present !== false ? node.name : undefined;
  return {
    operation: 'delete',
    entity,
    ...(object(node) && node.present !== false
      ? {targets: [{id, ...(typeof name === 'string' && name ? {name} : {})}]}
      : {}),
  };
}
/** The business-mismatch case of a read catalog: the proof to keep in the state, or undefined when no proof is asked for. */
export const metaNeedsSharedIn = (business: string | null, catalog: JsonObject) =>
  business !== null && catalog.present !== false && catalog.business !== business;
/** What a review says of a shared-in catalog (names the owning business); {} for an owned one. */
export function metaSharedInImpact(shared: unknown): JsonObject {
  if (!object(shared) || shared.status !== 'shared') return {};
  return {
    shared_in: {
      owner_business: shared.owner ?? null,
      note:
        'This catalog is shared in: it belongs to business ' +
        String(shared.owner ?? 'unknown') +
        ', not to the selected ad account’s business. Meta’s share permission decides what this change may do.',
    },
  };
}
/** Whether the state proves the catalog is the account business's own, or shared in with it. */
export const metaCatalogInScope = (state: JsonObject, catalog: JsonObject) =>
  state.business !== null &&
  state.business !== undefined &&
  (catalog.business === state.business || (object(state.shared_in) && state.shared_in.status === 'shared'));
/**
 * The catalog must exist and be in scope: the selected ad account's business's own, or shared in (state.shared_in).
 * `field` names the request field that holds the catalog, for the refusal.
 */
export function assertMetaCatalogOfBusiness(
  state: JsonObject,
  requested: string | null,
  field = 'product_catalog_id',
): void {
  const catalog = state.catalog;
  if (!object(catalog) || catalog.present === false)
    throw new MirrorError('STATE_NOT_FOUND', 'The catalog was not found.', {catalog_id: requested}, 404);
  if (!metaCatalogInScope(state, catalog)) {
    const why = object(state.shared_in) ? String(state.shared_in.status) : undefined;
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Catalog ' +
        String(catalog.id) +
        " does not belong to the selected ad account's business" +
        (state.business ? ' (' + String(state.business) + ')' : '') +
        (why === 'unreadable' || why === 'truncated'
          ? ', and that business’s shared-in catalogs could not be read' +
            (why === 'truncated' ? ' to the end' : '') +
            ' to show it is shared in'
          : state.business
            ? ' and is not shared in with it'
            : '') +
        '; AMCP changes only catalogs of that business, owned or shared in.',
      {
        field,
        catalog_id: String(catalog.id),
        business: (state.business as string | null) ?? null,
        ...(why ? {shared_in: why} : {}),
      },
      409,
    );
  }
}
