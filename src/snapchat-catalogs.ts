import type {ReviewedFamily} from './reviewed-family.js';
import {stable} from './security.js';
import {violationSet} from './violation-set.js';
import {restateView} from './plain-update.js';
import type {CompiledRequest, Connection, DeclaredOperation, JsonObject} from './types.js';
import type {TransportResult} from './transport.js';
import type {CreatedLookup, CreatedLookupContext} from './provider-adapter.js';
import {lookupKey} from './created-agreement.js';
import {all} from './snapchat-product-feeds.js';
import {defineFamily, fail, stateReadOf} from './family-kit.js';

/**
 * Snapchat product catalogs, opened by the owner on 2026-09-29. Snapchat's "Dynamic Product Ads" reference (read
 * 2026-09-29): "The permission Organization Admin is required to create, update or delete a Product Catalog." A catalog
 * has name (1-375 characters), organization_id, vertical (UNKNOWN_VERTICAL, COMMERCE, HOTELS, PLACES, FLIGHTS) and
 * event_sources ("List of Pixel IDs and/or the Snap App IDs that reports events for the Catalog"); at most 200 catalogs
 * per organization. POST /v1/organizations/{organization_id}/catalogs creates, PUT on the same path updates ("IMPORTANT!
 * The API expects the entire object when updating any fields. Omitting attributes that have default values will reset
 * those attributes to the default"; name and event_sources can be updated), DELETE /v1/catalogs/{catalog_id} deletes.
 *
 * AMCP writes catalogs of the selected ad account's organization, one at a time: COMMERCE catalogs whose event sources
 * are pixels of the ad account (Snap App IDs stay outside). The reference does not say what deleting a catalog does to
 * its feed, product sets and ads, so AMCP deletes only an empty catalog: no product feed, and no product set but the
 * default one Snapchat maintains.
 *
 * r25-catalog-live-fixes (the lead's live run of 2026-11-30, reference read 2026-11-30): the reference lists `source`
 * (BUSINESS_MANAGER, FEED, WOOCOMMERCE, SHOPIFY) as read-only, "set automatically on creation", and lists only name and
 * event_sources among the attributes an update changes; it names neither `settings` nor `visibility_type`. Snapchat refused an update
 * that left `source` out ("Catalog source cannot be switched."), because it expects the entire object. So an update carries the
 * `source` and `settings` the review read, unchanged (an update that names them must name those values), and the reference's
 * silence on `settings` is UNVERIFIED. The reference gives NOT_FOUND as the error of a missing catalog without its body, so a
 * deletion is read back from the organization's catalog list, whose documented shape is {catalogs: [{catalog}]}.
 */
type Kind = 'create' | 'update' | 'delete';
type State = {kind: Kind; catalog?: string; verify?: boolean};
type Read = CompiledRequest & {snapCatalogState?: State; snapCatalogOrg?: string; snapCatalogId?: string};
const gateway = 'snapchat_native_action',
  origin = 'https://adsapi.snapchat.com',
  marker = 'AMCP_SNAPCHAT_CATALOG_READ',
  perOrganization = 200,
  source = 'https://developers.snap.com/marketing-api/Ads-API/dynamic-product-ads';
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const snapId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v);
const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v === v.trim() && v.length > 0 && [...v].length <= max && !/[\u0000-\u001f\u007f]/.test(v);
function invalid(message: string): never {
  return fail('INVALID_SNAPCHAT_CATALOG', message, {source});
}
function unverified(message: string): never {
  return fail('INCOMPLETE_STATE', message, {}, 502);
}
export function snapCatalogKind(p: CompiledRequest): Kind | undefined {
  if (p.gateway !== gateway || p.specialTransport || (p.origin && p.origin !== origin)) return;
  if (/^\/v1\/organizations\/[A-Za-z0-9-]{1,64}\/catalogs$/.test(p.path))
    return p.method === 'POST' ? 'create' : p.method === 'PUT' ? 'update' : undefined;
  if (p.method === 'DELETE' && /^\/v1\/catalogs\/[A-Za-z0-9-]{1,64}$/.test(p.path)) return 'delete';
}
/** The attributes an update sends back as the catalog has them (finding 1): Snapchat sets them, an update does not change them. */
const carried = ['source', 'settings'];
/** What stands in for an attribute an update leaves out until the review has filled it from its read; valid for every rule (r25-update-shapes). */
const catalogStandIn: JsonObject = {name: 'x', vertical: 'COMMERCE', event_sources: []};
/**
 * The organization of a catalog write that the request leaves out (r25-auto-meta-snap, owner 2026-12-01: nobody types an organization ID the
 * platform proves from the ad account). The compile gives the path this name (src/snapchat-adapter.ts `pathValues`) because it cannot read the
 * account; the review reads the account's organization (`readSnapCatalogs`) and puts it in the path and in the catalog before the review is
 * fingerprinted (`snapCatalogStateChecks`), and execute refuses a plan that still holds the name. Never sent to Snapchat.
 */
export const snapOwnOrganization = 'account-organization';
/** The writes whose path names the organization: the compile may leave it to the review. */
export const snapCatalogWriteActions: readonly string[] = [
  'snapchat_organizations_organization_id_catalogs_create',
  'snapchat_organizations_organization_id_catalogs_update',
];
/** The writes the review found the organization of, by the plan object of that prepare (the shown review says so; execute reads it as typed). */
const organizationFound = new WeakSet<object>();
const orgOf = (p: CompiledRequest) => p.path.split('/')[3]!;
const catalogOf = (p: CompiledRequest) => p.path.split('/')[3]!;
const item = (p: CompiledRequest): JsonObject =>
  (object(p.body) && Array.isArray(p.body.catalogs) && object(p.body.catalogs[0])
    ? p.body.catalogs[0]
    : {}) as JsonObject;
const sources = (v: unknown): JsonObject[] =>
  (Array.isArray(v) ? (v as JsonObject[]) : [])
    .map(x => ({id: x.id, type: x.type}))
    .sort((a, b) => stable(a).localeCompare(stable(b)));
export function assertSnapCatalog(p: CompiledRequest): void {
  const kind = snapCatalogKind(p);
  if (!kind) return;
  if (!snapId(p.accountId))
    fail('ACCOUNT_REQUIRED', 'Select the ad account whose organization owns the catalog.', {}, 403);
  if (Object.keys(p.query).length || Object.keys(p.headers).length)
    invalid('Catalog writes take no query or header overrides.');
  if (kind === 'delete') {
    if (p.body !== undefined && !(object(p.body) && !Object.keys(p.body).length))
      invalid('Deletion takes only the catalog in the path.');
    return;
  }
  const b = p.body;
  if (!object(b) || Object.keys(b).some(k => k !== 'catalogs') || !Array.isArray(b.catalogs) || b.catalogs.length !== 1)
    invalid('Send {catalogs: [one catalog]}: AMCP writes one catalog at a time.');
  // r25-update-shapes: "The API expects the entire object", so the review puts every attribute an update leaves out back from the catalog's live read
  // (`snapCatalogStateChecks`) and the complete request is checked again (`readRestated`). Until then a stand-in stands for each left-out one, so a record that
  // names only what it changes reaches the review; after the fill nothing stands in.
  const partial = kind === 'update' && p.readRestated !== true,
    c = partial ? {...catalogStandIn, ...item(p)} : item(p),
    fields = ['organization_id', 'name', 'vertical', 'event_sources', ...(kind === 'update' ? ['id', ...carried] : [])];
  // r25-violations-waves-2b (#24): every catalog rule is judged and the write is refused once with all (the shape guards above stay first).
  const set = violationSet('INVALID_SNAPCHAT_CATALOG');
  set.rule('catalogs', () => {
    const extra = Object.keys(item(p)).filter(k => !fields.includes(k));
    if (extra.length) invalid('A catalog takes ' + fields.join(', ') + '; unqualified: ' + extra.join(', ') + '.');
  });
  if (kind === 'update') {
    set.rule('id', () => {
      if (!snapId(c.id)) invalid('id names the catalog to update.');
    });
    // `source` and `settings` are the catalog's own, which the review adds from what it read when the request leaves them out. The organization is the
    // review's to complete from the ad account, so it is not missing.
    for (const k of fields)
      set.rule(k, () => {
        if (c[k] === undefined && !carried.includes(k) && k !== 'organization_id')
          invalid('An update sends the whole catalog: ' + k + ' is missing.');
      });
    set.rule('source', () => {
      if (c.source !== undefined && !text(c.source, 64))
        invalid('source is the catalog source Snapchat set on creation.');
    });
    set.rule('settings', () => {
      if (c.settings !== undefined && !object(c.settings))
        invalid('settings is the catalog settings Snapchat returned.');
    });
  }
  // A catalog that names no organization takes the one in the path, which the review proves is the ad account's (or completes, when the
  // path holds the name for the ad account's own); one that names another is refused as it was (r25-auto-meta-snap).
  set.rule('organization_id', () => {
    if (c.organization_id !== undefined && c.organization_id !== orgOf(p))
      invalid('organization_id is the organization in the path.');
  });
  set.rule('name', () => {
    if (!text(c.name, 375)) invalid('name has 1 to 375 characters without surrounding spaces.');
  });
  set.rule('vertical', () => {
    if (c.vertical !== 'COMMERCE')
      invalid('AMCP writes COMMERCE catalogs (hotel, place and flight catalogs stay outside).');
  });
  set.rule('event_sources', () => {
    if (c.event_sources === undefined) return;
    const list = c.event_sources;
    if (
      !Array.isArray(list) ||
      list.length > 20 ||
      !list.every(x => object(x) && Object.keys(x).length === 2 && snapId(x.id) && x.type === 'PIXEL') ||
      new Set(list.map(x => (x as JsonObject).id)).size !== list.length
    )
      invalid(
        'event_sources lists different pixels of the ad account as {id, type: "PIXEL"} (Snap App IDs stay outside AMCP).',
      );
  });
  set.done();
}
const read = (
  p: CompiledRequest,
  path: string,
  query: Record<string, string | number>,
  extra: Partial<Read> = {},
): Read =>
  stateReadOf<Read>(p, marker, path, query, {
    snapCatalogState: undefined,
    snapCatalogOrg: undefined,
    snapCatalogId: undefined,
    ...extra,
  });
const accountRead = (p: CompiledRequest, state: State) =>
  read(p, '/v1/adaccounts/' + p.accountId, {}, {snapCatalogState: state});
export function snapCatalogSnapshots(p: CompiledRequest): Read[] {
  const kind = snapCatalogKind(p)!;
  return [
    accountRead(p, {
      kind,
      ...(kind === 'delete' ? {catalog: catalogOf(p)} : kind === 'update' ? {catalog: String(item(p).id)} : {}),
    }),
  ];
}
export function isSnapCatalogRead(p: CompiledRequest): p is Read {
  return p.gateway === gateway && !!(p as Read).snapCatalogState;
}
/** Writes after validation. Internal reads: the account and its pixels, its organization's catalogs, and one catalog. */
export function authorizeSnapCatalog(p: CompiledRequest, _c: Connection, account: string): boolean {
  if (p.gateway !== gateway) return false;
  if (snapCatalogKind(p)) {
    assertSnapCatalog(p);
    if (p.accountId !== account)
      fail('ACCOUNT_SCOPE_MISMATCH', 'Select the ad account whose organization owns the catalog.', {}, 403);
    return true;
  }
  if (p.action !== marker || p.method !== 'GET' || !p.readOnly || p.body !== undefined || p.accountId !== account)
    return false;
  const r = p as Read,
    id = p.path.split('/')[3];
  if (
    (p.path === '/v1/adaccounts/' + account || p.path === '/v1/adaccounts/' + account + '/pixels') &&
    !r.snapCatalogOrg
  )
    return true;
  // Each marker is set only by readSnapCatalogs from the account or organization just read.
  if (/^\/v1\/organizations\/[A-Za-z0-9-]{1,64}\/catalogs$/.test(p.path) && r.snapCatalogOrg === id) return true;
  if (/^\/v1\/catalogs\/[A-Za-z0-9-]{1,64}(\/product_sets|\/product_feeds)?$/.test(p.path) && r.snapCatalogId === id)
    return true;
  return fail('RESOURCE_SCOPE_REQUIRED', 'Unqualified internal catalog read.', {}, 403);
}
const catalogView = (c: JsonObject): JsonObject => ({
  id: String(c.id),
  organization_id: c.organization_id ?? null,
  name: c.name ?? null,
  vertical: c.vertical ?? null,
  event_sources: sources(c.event_sources),
  default_product_set_id: c.default_product_set_id ?? null,
  // What an update sends back unchanged (finding 1); null where Snapchat returned none.
  source: c.source ?? null,
  settings: c.settings ?? null,
});
/** The account's organization, its catalogs and pixels, and for a deletion the catalog's feeds and product sets. */
export async function readSnapCatalogs(
  p: CompiledRequest,
  fetch: (p: CompiledRequest) => Promise<TransportResult>,
): Promise<TransportResult> {
  const s = (p as Read).snapCatalogState;
  if (!s) return fetch(p);
  const account = p.accountId!,
    a = await fetch({...(p as Read), snapCatalogState: undefined} as Read),
    ad = a.data;
  const row =
    object(ad) &&
    String(ad.request_status).toUpperCase() === 'SUCCESS' &&
    Array.isArray(ad.adaccounts) &&
    object(ad.adaccounts[0])
      ? ad.adaccounts[0].adaccount
      : undefined;
  if (a.status !== 200 || !object(row) || row.id !== account || !snapId(row.organization_id))
    unverified('Snapchat did not return the selected ad account with its organization.');
  const org = String(row.organization_id);
  const catalogs = (
    await all(
      read(p, '/v1/organizations/' + org + '/catalogs', {limit: 100}, {snapCatalogOrg: org}),
      'catalogs',
      'catalog',
      fetch,
    )
  )
    .map(catalogView)
    .sort((x, y) => String(x.id).localeCompare(String(y.id)));
  // The read-back of a write is the organization's catalog list, whatever the write did: the list is the documented read that answers
  // for a catalog that is gone, where a read of the one catalog answered Snapchat's unsuccessful result (finding 4).
  if (s.verify) {
    const c = catalogs.find(x => x.id === s.catalog);
    return {status: 200, headers: {}, data: {catalog: c ? {present: true, ...c} : {present: false, id: s.catalog}}};
  }
  const out: JsonObject = {ad_account_id: account, organization_id: org, catalogs};
  if (s.kind !== 'delete')
    out.pixels = (await all(read(p, '/v1/adaccounts/' + account + '/pixels', {}), 'pixels', 'pixel', fetch))
      .map(x => String(x.id))
      .sort();
  if (s.kind === 'delete' && catalogs.some(c => c.id === s.catalog)) {
    const tag = {snapCatalogId: s.catalog};
    out.feeds = (
      await all(
        read(p, '/v1/catalogs/' + s.catalog + '/product_feeds', {}, tag),
        'product_feeds',
        'product_feed',
        fetch,
      )
    ).map(f => String(f.id));
    out.product_sets = (
      await all(
        read(p, '/v1/catalogs/' + s.catalog + '/product_sets', {limit: 50}, tag),
        'product_sets',
        'product_set',
        fetch,
      )
    ).map(x => String(x.id));
  }
  return {status: 200, headers: {}, data: out};
}
export function validateSnapCatalogState(p: CompiledRequest, r: TransportResult): void {
  const s = (p as Read).snapCatalogState,
    d = r.data;
  if (!s || r.status !== 200 || !object(d) || (s.verify ? !object(d.catalog) : !Array.isArray(d.catalogs)))
    unverified('Missing verified catalog state.');
}
export function snapCatalogPrerequisites(p: CompiledRequest, states: unknown[]): void {
  const kind = snapCatalogKind(p);
  if (!kind) return;
  const s = states[0];
  if (!object(s) || !Array.isArray(s.catalogs)) unverified('Missing verified catalog state.');
  const catalogs = s.catalogs as JsonObject[];
  if (kind === 'delete') {
    const c = catalogs.find(x => x.id === catalogOf(p));
    if (!c)
      fail(
        'STATE_TARGET_MISMATCH',
        'Catalog ' + catalogOf(p) + " is not a catalog of the ad account's organization.",
        {},
        409,
      );
    const feeds = s.feeds as string[],
      sets = ((s.product_sets as string[]) ?? []).filter(x => x !== c.default_product_set_id);
    if (!Array.isArray(s.feeds) || !Array.isArray(s.product_sets))
      unverified('Missing the feed and product sets of the catalog.');
    if (feeds.length || sets.length)
      fail(
        'CATALOG_NOT_EMPTY',
        'Catalog ' +
          catalogOf(p) +
          ' still has ' +
          [
            ...(feeds.length ? ['its product feed'] : []),
            ...(sets.length ? [sets.length + ' product set(s)'] : []),
          ].join(' and ') +
          ". Snapchat's reference does not say what deleting a catalog does to them and the ads using them: delete them first, each with its own review.",
        {product_feeds: feeds, product_sets: sets},
        409,
      );
    return;
  }
  // A refusal never names the account's organization: in an agency's organization it is the agency's own (r25-auto-meta-snap, the owner's
  // rule that a refusal never lists another client's assets). A request that names none takes the ad account's own at prepare.
  const own = orgOf(p) === snapOwnOrganization;
  if (own ? !snapId(s.organization_id) : orgOf(p) !== s.organization_id)
    fail(
      'STATE_TARGET_MISMATCH',
      own
        ? 'Snapchat returned no organization for the selected ad account, and a catalog belongs to an organization.'
        : 'The organization in the request is not the ad account’s organization. Leave organization_id out and AMCP uses the ad account’s own.',
      {},
      409,
    );
  const c = item(p);
  if (!Array.isArray(s.pixels)) unverified('Missing the pixels of the ad account.');
  // An event source the catalog already holds is restated, not chosen (the review S2-A): prepare judged the caller's own sources before the fill, and execute
  // sees the filled request, so both skip the sources the updated catalog holds now (they are its own, and unchanged by this write).
  const heldCatalog = kind === 'update' ? catalogs.find(x => x.id === c.id) : undefined,
    ownSources = new Set(sources(heldCatalog?.event_sources).map(x => String(x.id)));
  const foreign = sources(c.event_sources).filter(
    x => !ownSources.has(String(x.id)) && !(s.pixels as string[]).includes(String(x.id)),
  );
  if (foreign.length)
    fail(
      'STATE_TARGET_MISMATCH',
      'Pixel ' + foreign.map(x => String(x.id)).join(', ') + ' is not a pixel of the ad account.',
      {},
      409,
    );
  if (kind === 'create') {
    if (catalogs.length >= perOrganization)
      fail(
        'CONFIGURATION_LIMIT',
        'The organization already has ' + perOrganization + ' catalogs, the most Snapchat allows.',
        {},
        409,
      );
    return;
  }
  const before = catalogs.find(x => x.id === c.id);
  if (!before)
    fail('STATE_NOT_FOUND', 'Catalog ' + String(c.id) + " is not a catalog of the ad account's organization.", {}, 404);
  // What the update leaves out is the catalog's own (the review restates it, `snapCatalogStateChecks`), so it is judged as the whole catalog it sends.
  const whole = {
    ...c,
    ...Object.fromEntries(
      ['name', 'vertical', 'event_sources']
        .filter(k => c[k] === undefined && before[k] != null)
        .map(k => [k, before[k]]),
    ),
  };
  if (before.vertical !== whole.vertical) invalid('A catalog keeps its vertical; only name and event_sources change.');
  // The reference lists source as read-only and an update changes name and event_sources: naming another source or other settings is refused.
  for (const k of carried)
    if (c[k] !== undefined && stable(c[k]) !== stable(before[k]))
      invalid(
        'A catalog keeps its ' +
          k +
          ' (' +
          stable(before[k]) +
          '): Snapchat sets it, and an update changes only name and event_sources. Leave ' +
          k +
          ' out and AMCP sends the current one unchanged.',
      );
  if (before.name === whole.name && stable(before.event_sources) === stable(sources(whole.event_sources)))
    invalid('Catalog ' + String(c.id) + ' already has these values.');
}
/**
 * An update sends the whole catalog (finding 1): the `source` and `settings` the review read go into the request as they are, unless the
 * request already names them (the prerequisites refused a different value). Runs at prepare, so the fingerprint, the review's rows
 * (shown as unchanged) and the request that is sent all hold them.
 */
export function snapCatalogStateChecks(p: CompiledRequest, state: unknown[], preparing: boolean): void {
  const written = snapCatalogKind(p);
  // The organization a write leaves out is the ad account's own (r25-auto-meta-snap, owner 2026-12-01): in the path when the request left
  // it to the compile, and in the catalog when the catalog left it out. Execute sends neither unfilled.
  if (written === 'create' || written === 'update') {
    const unnamed = orgOf(p) === snapOwnOrganization,
      first = item(p);
    if (unnamed || first.organization_id === undefined) {
      if (!preparing) unverified('This review names no organization: prepare it again.');
      const s = state[0],
        organization = object(s) && snapId(s.organization_id) ? String(s.organization_id) : undefined;
      if (!organization) unverified('Missing verified catalog state.');
      if (unnamed) p.path = '/v1/organizations/' + organization + '/catalogs';
      p.body = {...(p.body as JsonObject), catalogs: [{...first, organization_id: organization}]};
      if (unnamed) organizationFound.add(p);
    }
  }
  if (!preparing || written !== 'update') return;
  const s = state[0],
    c = item(p),
    before = object(s) && Array.isArray(s.catalogs) ? (s.catalogs as JsonObject[]).find(x => x.id === c.id) : undefined;
  // From here the request is the one that is sent: no stand-in applies, so a catalog the read cannot complete is refused (`assertSnapCatalog`).
  p.readRestated = true;
  if (!before) return assertSnapCatalog(p);
  // The whole catalog is sent ("the entire object"): every attribute the update leaves out is put back at the value of the catalog's live read, verbatim
  // (r25-update-shapes, the restate rule of r25-restate-verbatim), and the complete request is checked with no stand-in. A catalog the read cannot
  // complete is refused, never sent partial.
  const add = Object.fromEntries(
    [...carried, 'name', 'vertical', 'event_sources']
      .filter(k => c[k] === undefined && before[k] != null)
      .map(k => [k, before[k]]),
  );
  if (Object.keys(add).length) p.body = {...(p.body as JsonObject), catalogs: [{...c, ...add}]};
  assertSnapCatalog(p);
}
export function snapCatalogImpact(p: CompiledRequest, state: unknown[]): JsonObject | undefined {
  const kind = snapCatalogKind(p);
  if (!kind) return;
  const s: JsonObject = object(state[0]) ? state[0] : {},
    catalogs = (Array.isArray(s.catalogs) ? s.catalogs : []) as JsonObject[],
    c = item(p);
  const before = catalogs.find(x => x.id === (kind === 'delete' ? catalogOf(p) : c.id));
  const after =
    kind === 'delete'
      ? null
      : {
          name: c.name,
          vertical: c.vertical,
          event_sources: sources(c.event_sources),
          ...(kind === 'update' ? {source: c.source ?? null, settings: c.settings ?? null} : {}),
        };
  const dropped =
    kind === 'update' && before
      ? (before.event_sources as JsonObject[]).filter(x => !sources(c.event_sources).some(y => y.id === x.id))
      : [];
  return {
    provider: 'snapchat',
    scope: 'catalog',
    operation: kind,
    organization_id: s.organization_id ?? null,
    ...(organizationFound.has(p)
      ? {
          organization_found_automatically:
            'Organization ' +
            String(s.organization_id) +
            ', found automatically: the ad account’s own organization (Snapchat’s read of the ad account).',
        }
      : {}),
    ...(kind === 'create' ? {creating: after} : kind === 'update' ? {before, after} : {deleting: before}),
    ...(dropped.length
      ? {
          warning:
            'The update drops event source(s) ' +
            dropped.map(x => String(x.id)).join(', ') +
            ': the whole catalog is sent, and what it leaves out is removed.',
        }
      : {}),
    // What the approver sees of an update the review filled: each attribute `restated_unchanged` (with its value) or `changed` (r25-update-shapes).
    ...(kind === 'update' && p.readRestated === true && before
      ? restateView(Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'organization_id')), before)
      : {}),
    may_affect_serving: kind === 'update' && dropped.length > 0,
    effect:
      kind === 'create'
        ? 'Creates an empty COMMERCE catalog in the organization; a product feed fills it.'
        : kind === 'update'
          ? 'Replaces the catalog\'s name and event sources with the ones sent ("the entire object"); its source and settings are sent back unchanged.'
          : 'Deletes the empty catalog: it has no product feed and no product set but its default.',
    note: 'Snapchat requires Organization Admin for catalog changes; it refuses them for other members.',
    verification:
      kind === 'delete'
        ? 'Reads the catalog again and expects it to be gone.'
        : 'Reads the catalog again and compares name, vertical and event sources.',
    source,
  };
}
export function snapCatalogOutcome(p: CompiledRequest, r: TransportResult): boolean {
  const d = r.data;
  if (r.status !== 200 || !object(d) || String(d.request_status).toUpperCase() !== 'SUCCESS') return false;
  if (snapCatalogKind(p) === 'delete') return true;
  const x = Array.isArray(d.catalogs) ? (d.catalogs as unknown[])[0] : undefined;
  return (
    object(x) && String(x.sub_request_status).toUpperCase() === 'SUCCESS' && object(x.catalog) && snapId(x.catalog.id)
  );
}
export function snapCatalogVerification(
  p: CompiledRequest,
  result: JsonObject,
): {read: CompiledRequest; expected: JsonObject; id: string}[] {
  const kind = snapCatalogKind(p)!,
    x = Array.isArray(result.data?.catalogs) ? result.data.catalogs[0] : undefined,
    id = kind === 'delete' ? catalogOf(p) : String(object(x) && object(x.catalog) ? x.catalog.id : '');
  if (!snapId(id)) fail('VERIFICATION_UNSUPPORTED', 'The receipt names no catalog.');
  const c = item(p),
    expected: JsonObject =
      kind === 'delete'
        ? {catalog: {present: false}}
        : {
            catalog: {
              present: true,
              organization_id: c.organization_id,
              name: c.name,
              vertical: c.vertical,
              event_sources: sources(c.event_sources),
              ...Object.fromEntries(carried.filter(k => kind === 'update' && c[k] !== undefined).map(k => [k, c[k]])),
            },
          };
  return [{read: accountRead(p, {kind, catalog: id, verify: true}), expected, id: 'catalog ' + id}];
}
/** What the review's summary and destructive reason say (owner, 2026-11-30): one catalog, named by its name and ID, not by its route. */
export function snapCatalogOperation(p: CompiledRequest, state?: unknown[]): DeclaredOperation | undefined {
  const kind = snapCatalogKind(p);
  if (!kind) return undefined;
  if (kind === 'create')
    return {
      operation: 'create',
      entity: 'catalog',
      count: object(p.body) && Array.isArray(p.body.catalogs) ? p.body.catalogs.length : 1,
    };
  const id = kind === 'delete' ? catalogOf(p) : String(item(p).id),
    first = state?.[0],
    row =
      object(first) && Array.isArray(first.catalogs)
        ? (first.catalogs as JsonObject[]).find(x => x.id === id)
        : undefined;
  return {
    operation: kind,
    entity: 'catalog',
    count: 1,
    targets: [{id, ...(typeof row?.name === 'string' ? {name: row.name} : {})}],
  };
}
/** The receipt Snapchat answers an update or a deletion with, for the reconciliation of a write whose answer was lost (finding 3). */
export function snapCatalogNamedTargets(p: CompiledRequest): JsonObject | undefined {
  const kind = snapCatalogKind(p);
  if (!kind || kind === 'create') return undefined;
  return {
    data: {
      request_status: 'SUCCESS',
      catalogs: kind === 'delete' ? [] : [{sub_request_status: 'SUCCESS', catalog: {id: String(item(p).id)}}],
    },
  };
}
/**
 * Looks a lost create up again (finding 3): the organization's catalogs, as the review read them, matched by name, vertical and event
 * sources. Snapchat's catalogs carry no creation time, so a catalog is this write's when it is not among the ones the review froze
 * at prepare; where the review froze none, a match is a doubt (undated), never created.
 */
export function snapCatalogCreated(p: CompiledRequest, context?: CreatedLookupContext): CreatedLookup | undefined {
  if (snapCatalogKind(p) !== 'create') return undefined;
  const c = item(p),
    first = context?.state?.[0],
    frozen =
      object(first) && Array.isArray(first.catalogs)
        ? new Set((first.catalogs as JsonObject[]).map(x => String(x.id)))
        : undefined;
  if (typeof c.name !== 'string') return undefined;
  return {
    reads: [snapCatalogSnapshots(p)[0]!],
    keys: [lookupKey('catalog', orgOf(p), c.name)],
    match(responses) {
      const d = responses.at(-1)?.data,
        rows = object(d) && Array.isArray(d.catalogs) ? (d.catalogs as JsonObject[]) : undefined,
        same = (rows ?? []).filter(
          r =>
            r.name === c.name &&
            r.vertical === c.vertical &&
            stable(r.event_sources) === stable(sources(c.event_sources)),
        );
      const mine = same.filter(r => frozen && !frozen.has(String(r.id)));
      return {
        found: mine.map((r, index) => ({id: String(r.id), index})),
        undated: frozen ? [] : same.map(r => ({id: String(r.id)})),
        expected: 1,
        complete: rows !== undefined,
      };
    },
    receipt: found => ({
      data: {
        request_status: 'SUCCESS',
        catalogs: found.map(f => ({sub_request_status: 'SUCCESS', catalog: {id: String(f.id)}})),
      },
    }),
  };
}
export function snapCatalogObserved(_read: CompiledRequest, data: JsonObject): JsonObject {
  const x = object(data.catalog) ? data.catalog : {};
  return x.present ? {catalog: x} : {catalog: {present: false}};
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const snapCatalogFamily: ReviewedFamily = defineFamily({
  name: 'snapchat_catalogs',
  files: ['src/snapchat-catalogs.ts', ['tests/snapchat-catalogs.test.mjs']],
  kind: snapCatalogKind,
  assert: plan => assertSnapCatalog(plan),
  authorize: authorizeSnapCatalog,
  snapshots: snapCatalogSnapshots,
  isRead: isSnapCatalogRead,
  reader: readSnapCatalogs,
  validateState: validateSnapCatalogState,
  prerequisites: snapCatalogPrerequisites,
  stateChecks: snapCatalogStateChecks,
  operation: snapCatalogOperation,
  namedTargets: snapCatalogNamedTargets,
  impact: snapCatalogImpact,
  outcome: snapCatalogOutcome,
  verification: snapCatalogVerification,
  observed: snapCatalogObserved,
  destructive: plan => snapCatalogKind(plan) === 'delete',
});
