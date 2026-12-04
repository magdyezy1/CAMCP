import type {CompiledRequest, Connection, DeclaredOperation, JsonObject} from './types.js';
import type {TransportResult} from './transport.js';
import type {ReviewedFamily} from './reviewed-family.js';
import type {Store} from './store.js';
import type {CreatedLookup, CreatedLookupContext, StateReadBuilder} from './provider-adapter.js';
import {MirrorError} from './errors.js';
import {assertNoMethodOverride} from './write-common.js';
import {defineFamily, fail, stateReadOf} from './family-kit.js';
import {violationSet} from './violation-set.js';
import {
  auditTiktokCatalogBinding,
  authorizeTiktokCatalog,
  bindTiktokCatalog,
  tiktokCatalogIdPattern,
  sharedCatalogDeleteCaution,
  sharedCatalogNote,
  verifyTiktokAssignment,
} from './tiktok-catalog-scope.js';
import {agrees, lookupKey} from './created-agreement.js';
import {
  assertCatalogPair,
  availableCountryPath,
  availableRegions,
  currencyState,
  locationCurrencies,
  locationCurrencyPath,
  pairNote,
  providerFailure,
  regionState,
} from './tiktok-catalog-regions.js';

/**
 * TikTok catalogs: create, rename and delete one (r25-m4b-catalogs, stage B; the owner's "full coverage", 2026-11-21, and
 * O5, 2026-11-29: test catalogs are created and deleted through AMCP). Pages read 2026-11-29 on business-api.tiktok.com,
 * signed out (the 2026-09 "unreadable" reason of src/withheld-writes.ts no longer holds):
 *  - https://business-api.tiktok.com/portal/docs/create-a-catalog/v1.3 : POST /v1.3/catalog/create/ with `bc_id`, `name`
 *    (at most 128 characters), `catalog_type` (ECOM, HOTEL, FLIGHT, DESTINATION, ENTERTAINMENT, AUTO_VEHICLE, AUTO_MODEL,
 *    MINI_SERIES, GENERIC, ONLINE_TO_OFFLINE; ENTERTAINMENT and MINI_SERIES are allowlist-only) and `catalog_conf`
 *    (`region_code` and `currency`, "Once set, this field cannot be updated"); the answer is `data.catalog_id`.
 *    The page lists `additional_config_list` and `catalog_conf.is_multi_country` too, but its text does not say where the
 *    first sits, and a multi-country catalog needs its own documented steps, so this family leaves both out (REPORT: open
 *    fields). `catalog_conf.channel` (PARTNER or CLIENT, optional, "Once set, this field cannot be updated") is admitted
 *    as given and never filled (r25-tiktok-catalog-country, the lead's decision of 2026-12-01).
 *    `catalog_conf.country`: AMCP sends it equal to `region_code`, because the live create refuses `region_code` alone
 *    (2026-12-01) while get-catalogs answers `country` (src/tiktok-catalog-regions.ts `withCatalogCountry`).
 *  - https://business-api.tiktok.com/portal/docs/update-the-name-of-a-catalog/v1.3 : POST /v1.3/catalog/update/ with `bc_id`,
 *    `catalog_id` and the new `name` (128 characters); answer `data.catalog_id`.
 *  - https://business-api.tiktok.com/portal/docs/delete-a-catalog/v1.3 : POST /v1.3/catalog/delete/ with `bc_id` and
 *    `catalog_id`; answer `data.catalog_id`. The page says only "delete an existing catalog": what a deletion removes is not
 *    documented (DOCS-EVIDENCE section 8 searched for it as well), so a delete is accepted only for a catalog that holds no
 *    product, product set or feed, read first, and it is destructive (allow_deletion, the owner's tier, the read-back).
 *  - https://business-api.tiktok.com/portal/docs/get-catalogs/v1.3 : GET /v1.3/catalog/get/ (`bc_id`, optional `catalog_id`,
 *    `page`, `page_size` 1 to 1,000): `data.list[]` of `catalog_id`, `catalog_name`, `catalog_type`, `catalog_conf`
 *    (`country`, `currency`) and `create_time`, and `data.page_info`. Product sets: GET /v1.3/catalog/set/get/ ->
 *    `data.list`; feeds: GET /v1.3/catalog/feed/get/ -> `data.feed_list`; products: GET /v1.3/catalog/product/get/ ->
 *    `data.list` and `data.page_info.total_number`.
 * Which Business Center and catalog a login may touch is src/tiktok-catalog-scope.ts: the create needs a bound Business
 * Center, every other request a bound catalog, and the create's receipt binds the new catalog (`retain`).
 * A create's region and currency are checked against TikTok's two reference lists (src/tiktok-catalog-regions.ts, r25-tiktok-catalog-regions):
 * the review reads both at prepare and at execute as state reads, refuses a pair TikTok does not list (naming what it lists), and a list
 * that cannot be read never refuses: the review says so and TikTok decides. A currency left out is found when the review is prepared.
 * Not read: the ads that use a catalog (TikTok documents no ad read by catalog), the catalog's event sources, and its
 * videos; a delete says so in its review.
 */
type Role = 'catalogs' | 'sets' | 'feeds' | 'products' | 'regions' | 'currencies';
type State = {
  role: Role;
  bc: string;
  catalog?: string;
  created?: {name: string; before: string[]; id?: string};
  /** The read-back of a delete: the catalog is gone, so TikTok no longer assigns it and there is no assignment to re-read. */
  gone?: true;
  /** The name a create asks for: on the membership-only path the list read answers whether it is taken, not the list (B2). */
  name?: string;
  /** The region and currency a create asks for, which the reads of TikTok's two reference lists (`regions`, `currencies`) check. */
  region?: string;
  currency?: string;
};
type Read = CompiledRequest & {tiktokCatalogState?: State};
type Kind = 'create' | 'update' | 'delete';
const gateway = 'tiktok_native_action',
  pageSize = 100,
  maxPages = 10,
  nameLimit = 128,
  paths: Record<string, Kind> = {
    '/v1.3/catalog/create/': 'create',
    '/v1.3/catalog/update/': 'update',
    '/v1.3/catalog/delete/': 'delete',
  },
  readPath: Record<Role, string> = {
    catalogs: '/v1.3/catalog/get/',
    sets: '/v1.3/catalog/set/get/',
    feeds: '/v1.3/catalog/feed/get/',
    products: '/v1.3/catalog/product/get/',
    regions: availableCountryPath,
    currencies: locationCurrencyPath,
  },
  readAction: Record<Role, string> = {
    catalogs: 'tiktok_catalog_get',
    sets: 'tiktok_catalog_set_get',
    feeds: 'tiktok_catalog_feed_get',
    products: 'tiktok_catalog_product_get',
    regions: 'tiktok_catalog_available_country_get',
    currencies: 'tiktok_catalog_location_currency_get',
  },
  /** The create page's `catalog_conf.channel` values (optional, "Once set, this field cannot be updated"). */
  catalogChannels = ['PARTNER', 'CLIENT'],
  /** The page's `catalog_type` values; the two allowlist-only types are built and gated by TikTok's 40118. */
  catalogTypes = [
    'ECOM',
    'HOTEL',
    'FLIGHT',
    'DESTINATION',
    'ENTERTAINMENT',
    'AUTO_VEHICLE',
    'AUTO_MODEL',
    'MINI_SERIES',
    'GENERIC',
    'ONLINE_TO_OFFLINE',
  ],
  allowed: Record<Kind, string[]> = {
    create: ['bc_id', 'name', 'catalog_type', 'catalog_conf'],
    update: ['bc_id', 'catalog_id', 'name'],
    delete: ['bc_id', 'catalog_id'],
  },
  source = 'https://business-api.tiktok.com/portal/docs/';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const body = (p: CompiledRequest): JsonObject => (obj(p.body) ? p.body : {});
const same = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();
function invalid(field: string, message: string): never {
  return fail('INVALID_TIKTOK_CATALOG', message, {field});
}
function unverified(message: string): never {
  return fail('INCOMPLETE_STATE', message, {}, 502);
}
export function tiktokCatalogKind(p: CompiledRequest): Kind | undefined {
  if (p.gateway !== gateway || p.method !== 'POST' || p.specialTransport) return;
  return Object.hasOwn(paths, p.path) ? paths[p.path] : undefined;
}
export function assertTiktokCatalog(p: CompiledRequest, gatewayShape: () => void): void {
  const kind = tiktokCatalogKind(p);
  if (!kind) return;
  assertNoMethodOverride(p);
  gatewayShape();
  const b = body(p);
  // r25-violations-waves-2b (#31): every rule of the request is judged and it is refused once with all; the country rule reads a region_code
  // that held, and the conf's own rules run only on an object.
  const set = violationSet('INVALID_TIKTOK_CATALOG');
  for (const key of Object.keys(b))
    set.rule(key, () => {
      if (!allowed[kind].includes(key))
        invalid(
          key,
          // The page puts `channel` inside catalog_conf, so a top-level one is no field of the request (r25-tiktok-catalog-country).
          key === 'channel'
            ? '"channel" is no field of the request: the page puts it inside catalog_conf (catalog_conf.channel, PARTNER or CLIENT).'
            : ['additional_config_list', 'is_multi_country'].includes(key)
              ? '"' +
                key +
                '" is outside the reviewed catalog contract: the page does not say where it sits in the request, or needs its own documented steps.'
              : '"' + key + '" is not a field of this catalog route.',
        );
    });
  // A request that names no Business Center has it found when it is prepared (r25-tiktok-bc-auto; an inspect sends nothing, so it
  // cannot find it); one that reaches the scope check without it is refused there. A bc_id that is given must be one.
  set.rule('bc_id', () => {
    if (b.bc_id !== undefined && (typeof b.bc_id !== 'string' || !tiktokCatalogIdPattern.test(b.bc_id)))
      invalid('bc_id', 'bc_id must be the Business Center ID.');
  });
  set.rule('catalog_id', () => {
    if (kind !== 'create' && (typeof b.catalog_id !== 'string' || !tiktokCatalogIdPattern.test(b.catalog_id)))
      invalid('catalog_id', 'catalog_id must be the catalog ID from /catalog/get/.');
  });
  if (kind === 'delete') return set.done();
  set.rule('name', () => {
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > nameLimit)
      invalid('name', 'name must be 1 to ' + nameLimit + ' characters.');
  });
  if (kind === 'update') return set.done();
  set.rule('catalog_type', () => {
    if (!catalogTypes.includes(b.catalog_type as string))
      invalid('catalog_type', 'catalog_type must be one of ' + catalogTypes.join(', ') + '.');
  });
  const conf = b.catalog_conf;
  if (
    !set.rule('catalog_conf', () => {
      if (!obj(conf)) invalid('catalog_conf', 'catalog_conf must hold region_code and currency.');
    })
  )
    return set.done();
  const c = conf as JsonObject;
  for (const key of Object.keys(c))
    set.rule('catalog_conf.' + key, () => {
      if (!['region_code', 'currency', 'country', 'channel'].includes(key))
        invalid('catalog_conf.' + key, '"' + key + '" is outside the reviewed catalog contract.');
    });
  const held: Record<string, boolean> = {};
  for (const key of ['region_code', 'currency'])
    held[key] = set.rule('catalog_conf.' + key, () => {
      if (typeof c[key] !== 'string' || !(c[key] as string).trim()) {
        // A currency that is left out is found when the review is prepared (r25-tiktok-catalog-regions: the one currency TikTok lists
        // for the region, or a choice), and an inspect sends nothing, so it cannot find it; a review that still lacks one is refused by
        // `prerequisites`. A currency that is given must be one.
        if (key === 'currency' && c[key] === undefined) return;
        invalid('catalog_conf.' + key, 'catalog_conf.' + key + ' is required and cannot be changed after the create.');
      }
    });
  // AMCP sends `country` itself, equal to the region (`withCatalogCountry`, put there by the compiler): one the caller named is admitted
  // only when it is the same text, so that what is typed and what is sent never disagree. The field to set is the region's.
  if (held.region_code)
    set.rule('catalog_conf.country', () => {
      if (c.country !== undefined && c.country !== c.region_code)
        invalid(
          'catalog_conf.country',
          'catalog_conf.country must equal catalog_conf.region_code: AMCP sends country itself, with the region_code value. Set the region in catalog_conf.region_code and leave country out.',
        );
    });
  set.rule('catalog_conf.channel', () => {
    if (c.channel !== undefined && !catalogChannels.includes(c.channel as string))
      invalid(
        'catalog_conf.channel',
        'catalog_conf.channel must be ' +
          catalogChannels.join(' or ') +
          ' (the channel of the catalog; it cannot be changed after the create), or left out.',
      );
  });
  set.done();
}

const read = (p: CompiledRequest, state: State): Read =>
  stateReadOf<Read>(
    p,
    readAction[state.role],
    readPath[state.role],
    // TikTok's list of locations and currencies takes no parameter: it is no Business Center's.
    state.role === 'currencies'
      ? {}
      : {
          bc_id: state.bc,
          ...(state.catalog ? {catalog_id: state.catalog} : {}),
          ...(state.role === 'catalogs' ? {page: 1, page_size: pageSize} : {}),
          ...(state.role === 'sets' ? {return_product_count: false} : {}),
          ...(state.role === 'products' ? {page: 1, page_size: 1} : {}),
        },
    {tiktokCatalogState: state},
  );
export function tiktokCatalogSnapshots(p: CompiledRequest): Read[] {
  const kind = tiktokCatalogKind(p),
    b = body(p),
    bc = String(b.bc_id);
  if (kind === 'create') {
    // The Business Center's catalogs first (its membership is re-read before any other read of the review), then TikTok's two reference
    // lists the region and currency are checked against (r25-tiktok-catalog-regions).
    const conf = obj(b.catalog_conf) ? b.catalog_conf : {},
      region = typeof conf.region_code === 'string' ? conf.region_code : undefined,
      currency = typeof conf.currency === 'string' ? conf.currency : undefined;
    return [
      read(p, {role: 'catalogs', bc, name: String(b.name)}),
      read(p, {role: 'regions', bc, ...(region === undefined ? {} : {region})}),
      read(p, {
        role: 'currencies',
        bc,
        ...(region === undefined ? {} : {region}),
        ...(currency === undefined ? {} : {currency}),
      }),
    ];
  }
  const catalog = String(b.catalog_id);
  return kind === 'update'
    ? [read(p, {role: 'catalogs', bc, catalog})]
    : [
        read(p, {role: 'catalogs', bc, catalog}),
        read(p, {role: 'sets', bc, catalog}),
        read(p, {role: 'feeds', bc, catalog}),
        read(p, {role: 'products', bc, catalog}),
      ];
}
export function isTiktokCatalogRead(p: CompiledRequest): p is Read {
  return p.gateway === gateway && !!(p as Read).tiktokCatalogState;
}
const okEnvelope = (r: TransportResult): JsonObject | undefined =>
  r.status === 200 && obj(r.data) && r.data.code === 0 && obj(r.data.data) ? r.data.data : undefined;
/** The catalogs of the Business Center (or the one asked for) in bounded pages, a section's count, or a product total. */
export async function readTiktokCatalogs(
  p: CompiledRequest,
  request: (p: CompiledRequest) => Promise<TransportResult>,
): Promise<TransportResult> {
  const s = (p as Read).tiktokCatalogState;
  if (!s) return request(p);
  // A catalog only TikTok's assignment admits is re-read first, at prepare and at execute (r25-auto-attach). TikTok's list of locations and
  // currencies is no Business Center's, so its read has nothing to re-read first.
  const others = s.gone || s.role === 'currencies' ? undefined : await verifyTiktokAssignment(p, request);
  const out = (data: JsonObject): TransportResult => ({
    status: 200,
    headers: {},
    data: others ? {...data, assigned_to_other_advertisers: others} : data,
  });
  const once = (p2: CompiledRequest) =>
    request({
      ...(p2 as Read),
      tiktokCatalogState: undefined,
      ...(p2.tiktokBcMembership ? {tiktokBcMembership: {...p2.tiktokBcMembership, review: true as const}} : {}),
    } as Read);
  if (s.role === 'regions' || s.role === 'currencies') {
    // TikTok's two reference lists the create's region and currency are checked against (r25-tiktok-catalog-regions). A list that cannot
    // be read, or whose answer is not a shape read here, is "not checked": it never refuses the create. TikTok's own failure is swallowed
    // here; AMCP's checks around the read (the actor, the grants, the scope guard, the login) are not.
    let data: JsonObject | undefined;
    try {
      data = okEnvelope(await once(p));
    } catch (e) {
      if (!providerFailure(e)) throw e;
    }
    return {
      status: 200,
      headers: {},
      data:
        s.role === 'regions'
          ? regionState(availableRegions(data), s.region)
          : currencyState(locationCurrencies(data), s.region, s.currency),
    };
  }
  if (s.role !== 'catalogs') {
    const d = okEnvelope(await once(p));
    const list = s.role === 'feeds' ? d?.feed_list : d?.list;
    if (!d || !Array.isArray(list)) unverified('TikTok did not list the catalog’s ' + s.role + '.');
    if (s.role === 'products') {
      const total = obj(d.page_info) ? d.page_info.total_number : undefined;
      if (typeof total !== 'number' || !Number.isInteger(total) || total < 0)
        unverified('TikTok did not say how many products the catalog holds.');
      return out({role: s.role, count: total});
    }
    return out({role: s.role, count: list.length});
  }
  const rows: JsonObject[] = [];
  let total = 1;
  for (let page = 1; page <= total; page++) {
    if (page > maxPages)
      unverified('The Business Center has more catalogs than one review reads (' + maxPages * pageSize + ').');
    const d = okEnvelope(await once({...p, query: {...p.query, page}} as CompiledRequest));
    if (!d || !Array.isArray(d.list)) unverified('TikTok did not list the catalogs.');
    const n = Number(obj(d.page_info) ? (d.page_info.total_page ?? 1) : 1);
    if (!Number.isInteger(n) || n < 0) unverified('TikTok returned an invalid page count.');
    if (page === 1) total = Math.max(n, 1);
    for (const row of d.list as unknown[]) {
      if (!obj(row) || typeof row.catalog_id !== 'string' || !tiktokCatalogIdPattern.test(row.catalog_id))
        unverified('A catalog row is malformed.');
      rows.push(row);
    }
  }
  const catalogs = rows
    .map(x => {
      const conf = obj(x.catalog_conf) ? x.catalog_conf : {};
      return {
        catalog_id: x.catalog_id as string,
        name: typeof x.catalog_name === 'string' ? x.catalog_name : null,
        catalog_type: typeof x.catalog_type === 'string' ? x.catalog_type : null,
        region_code: typeof conf.country === 'string' ? conf.country : null,
        currency: typeof conf.currency === 'string' ? conf.currency : null,
      };
    })
    .sort((a, b) => a.catalog_id.localeCompare(b.catalog_id));
  if (new Set(catalogs.map(x => x.catalog_id)).size !== catalogs.length) unverified('TikTok listed a catalog twice.');
  if (s.created) {
    const created = catalogs.filter(
      x =>
        same(x.name, s.created!.name) &&
        !s.created!.before.includes(x.catalog_id) &&
        (!s.created!.id || x.catalog_id === s.created!.id),
    );
    return out({role: s.role, created: {count: created.length, catalog_id: created[0]?.catalog_id ?? null}});
  }
  if (s.catalog) {
    const row = catalogs.find(x => x.catalog_id === s.catalog);
    return out({role: s.role, catalog: row ? {present: true, ...row} : {present: false, catalog_id: s.catalog}});
  }
  // B2 (lead decision, 2026-12-01): a create admitted by Business Center membership alone has no right to the Business Center's
  // catalogs (an agency's hold other clients'), so the review keeps how many there are and whether the name is taken.
  if (p.tiktokBcMembership && s.name !== undefined)
    return out({role: s.role, catalog_count: catalogs.length, name_taken: catalogs.some(x => same(x.name, s.name))});
  return out({role: s.role, catalogs});
}
export function validateTiktokCatalogState(p: CompiledRequest, r: TransportResult): void {
  const s = (p as Read).tiktokCatalogState,
    d = r.data;
  if (
    !s ||
    r.status !== 200 ||
    !obj(d) ||
    (s.role === 'regions' || s.role === 'currencies'
      ? typeof d.checked !== 'boolean' || (d.checked && typeof d.listed !== 'boolean')
      : s.role !== 'catalogs'
        ? typeof d.count !== 'number'
        : s.created
          ? !obj(d.created)
          : s.catalog
            ? !obj(d.catalog)
            : !Array.isArray(d.catalogs) && !(typeof d.catalog_count === 'number' && typeof d.name_taken === 'boolean'))
  )
    unverified('Missing verified catalog state.');
}
export function tiktokCatalogPrerequisites(p: CompiledRequest, states: unknown[]): void {
  const kind = tiktokCatalogKind(p);
  if (!kind) return;
  const b = body(p),
    first = states[0];
  if (!obj(first)) unverified('Missing verified catalog state.');
  if (kind === 'create') {
    if (first.name_taken === true)
      fail(
        'CONFIGURATION_EXISTS',
        'A catalog with this name already exists in this Business Center. Choose another name.',
        {},
      );
    const taken = (Array.isArray(first.catalogs) ? (first.catalogs as JsonObject[]) : []).find(x =>
      same(x.name, b.name),
    );
    if (taken)
      fail(
        'CONFIGURATION_EXISTS',
        'The Business Center already has a catalog named "' +
          String(taken.name) +
          '" (' +
          taken.catalog_id +
          '). Reuse it or choose another name.',
        {catalog_id: taken.catalog_id},
      );
    // The region against TikTok's list of regions for this Business Center, the currency against its list of locations and currencies
    // (r25-tiktok-catalog-regions); a list that was not read refuses nothing, at prepare and at execute alike.
    assertCatalogPair(obj(b.catalog_conf) ? b.catalog_conf : {}, states);
    return;
  }
  const catalog = obj(first.catalog) ? first.catalog : undefined;
  if (!catalog) unverified('Missing verified catalog state.');
  if (catalog.present !== true)
    fail('STATE_NOT_FOUND', 'Catalog ' + b.catalog_id + ' is not a catalog of Business Center ' + b.bc_id + '.', {
      catalog_id: b.catalog_id,
    });
  if (kind === 'update') {
    if (catalog.name === b.name) invalid('name', 'Catalog ' + b.catalog_id + ' is already named "' + b.name + '".');
    return;
  }
  const counts = Object.fromEntries(
    states.slice(1).map(s => [obj(s) ? String(s.role) : '', obj(s) && typeof s.count === 'number' ? s.count : NaN]),
  );
  for (const role of ['sets', 'feeds', 'products'])
    if (!Number.isInteger(counts[role])) unverified('Missing verified catalog state.');
  if (counts.sets || counts.feeds || counts.products)
    fail(
      'STATE_TARGET_MISMATCH',
      'Catalog ' +
        b.catalog_id +
        ' still holds ' +
        counts.products +
        ' product(s), ' +
        counts.sets +
        ' product set(s) and ' +
        counts.feeds +
        ' feed(s). TikTok does not document what a catalog delete removes, so AMCP deletes only an empty catalog: delete or move the products, product sets and feeds first (details.next_calls).',
      {
        catalog_id: b.catalog_id,
        products: counts.products,
        product_sets: counts.sets,
        feeds: counts.feeds,
        // The next calls: list what the catalog holds, then remove it with the reviewed families (the lead may revisit this refusal).
        next_calls: [
          'tiktok_native_action tiktok_catalog_product_get {bc_id, catalog_id}, then amcp_write tiktok_catalog_product_delete {bc_id, catalog_id, sku_ids}',
          'tiktok_native_action tiktok_catalog_set_get {bc_id, catalog_id}, then amcp_write tiktok_catalog_set_delete {bc_id, catalog_id, product_set_ids}',
          'tiktok_native_action tiktok_catalog_feed_get {bc_id, catalog_id}, then amcp_write tiktok_catalog_feed_delete {bc_id, catalog_id, feed_id}',
        ],
      },
      409,
    );
}
export function tiktokCatalogImpact(p: CompiledRequest, state: unknown[]): JsonObject | undefined {
  const impact = catalogImpact(p, state);
  return impact && {...impact, ...sharedCatalogNote(state)};
}
function catalogImpact(p: CompiledRequest, state: unknown[]): JsonObject | undefined {
  const kind = tiktokCatalogKind(p);
  if (!kind) return;
  const b = body(p),
    first: JsonObject = obj(state[0]) ? state[0] : {},
    current = obj(first.catalog) ? first.catalog : null;
  const common = {provider: 'tiktok', scope: 'catalog', operation: kind, bc_id: b.bc_id, may_affect_serving: false};
  if (kind === 'create') {
    const channel = obj(b.catalog_conf) ? b.catalog_conf.channel : undefined;
    return {
      ...common,
      catalog_name: b.name,
      catalog_type: b.catalog_type,
      region_code: obj(b.catalog_conf) ? b.catalog_conf.region_code : null,
      // The field AMCP sends beside the region, and why (r25-tiktok-catalog-country, 2026-12-01).
      country: obj(b.catalog_conf) ? b.catalog_conf.country : null,
      currency: obj(b.catalog_conf) ? b.catalog_conf.currency : null,
      // The channel is the caller's alone: AMCP fills none, and shows the one that was named.
      ...(channel === undefined ? {} : {channel}),
      existing_catalogs: Array.isArray(first.catalogs)
        ? first.catalogs.length
        : typeof first.catalog_count === 'number'
          ? first.catalog_count
          : null,
      // A pair TikTok's lists could not be read for says so: nothing was refused, and TikTok decides (r25-tiktok-catalog-regions).
      ...pairNote(state),
      country_note:
        'AMCP sends catalog_conf.country with the same value as region_code: TikTok’s create refused a request that named the region only as region_code (2026-12-01), and its own catalog list calls the field country.',
      effect:
        'Creates an empty catalog in the Business Center. Its region and currency' +
        (channel === undefined ? '' : ', and its channel,') +
        ' cannot be changed afterwards. A catalog TikTok allowlists (entertainment, mini series) is refused by TikTok, with nothing created, for an advertiser without the allowlist: ask TikTok to allowlist this advertiser for that catalog type.',
      binding:
        'The create’s receipt binds the new catalog to this advertiser and login, so AMCP can read, rename and delete it.',
      verification: 'Lists the Business Center’s catalogs again and expects one new catalog with this name.',
      source: source + 'create-a-catalog/v1.3',
    };
  }
  if (kind === 'update')
    return {
      ...common,
      catalog: current,
      new_name: b.name,
      effect: 'Renames the catalog. Its products, product sets, feeds and ads are unchanged.',
      verification: 'Reads the catalog again and compares its name.',
      source: source + 'update-the-name-of-a-catalog/v1.3',
    };
  const count = (role: string) => {
    const s = state.find(x => obj(x) && x.role === role);
    return obj(s) ? s.count : null;
  };
  return {
    ...common,
    catalog: current,
    products: count('products'),
    product_sets: count('sets'),
    feeds: count('feeds'),
    effect:
      'Deletes the catalog. It holds no product, product set or feed. TikTok’s page says only “delete an existing catalog” and does not document what a deletion removes; AMCP does not read which ads use the catalog, bound event sources or catalog videos. A deletion cannot be undone.',
    verification: 'Lists the catalog again and expects it gone.',
    source: source + 'delete-a-catalog/v1.3',
  };
}
const idOf = (r: TransportResult) => (obj(r.data) && obj(r.data.data) ? r.data.data.catalog_id : undefined);
export function tiktokCatalogOutcome(p: CompiledRequest, r: TransportResult): boolean {
  if (r.status !== 200 || !obj(r.data) || r.data.code !== 0) return false;
  const id = idOf(r),
    kind = tiktokCatalogKind(p);
  return typeof id === 'string' && tiktokCatalogIdPattern.test(id) && (kind === 'create' || id === body(p).catalog_id);
}
export function tiktokCatalogVerification(
  p: CompiledRequest,
  result: JsonObject,
  before: unknown[],
): {read: CompiledRequest; expected: JsonObject; id: string}[] {
  const kind = tiktokCatalogKind(p),
    b = body(p),
    bc = String(b.bc_id);
  if (kind === 'update')
    return [
      {
        read: read(p, {role: 'catalogs', bc, catalog: String(b.catalog_id)}),
        expected: {catalog: {present: true, name: b.name}},
        id: 'catalog ' + b.catalog_id,
      },
    ];
  if (kind === 'delete')
    return [
      {
        read: read(p, {role: 'catalogs', bc, catalog: String(b.catalog_id), gone: true}),
        expected: {catalog: {present: false}},
        id: 'catalog ' + b.catalog_id,
      },
    ];
  const first: JsonObject = obj(before[0]) ? before[0] : {},
    id = result.data?.data?.catalog_id,
    ids = Array.isArray(first.catalogs) ? (first.catalogs as JsonObject[]).map(x => String(x.catalog_id)) : [];
  if (typeof id !== 'string' || !tiktokCatalogIdPattern.test(id))
    fail('VERIFICATION_UNSUPPORTED', 'The creation receipt names no valid catalog.');
  return [
    {
      read: read(p, {role: 'catalogs', bc, created: {name: String(b.name), before: ids, id}}),
      expected: {created: {count: 1}},
      id: 'catalog ' + id,
    },
  ];
}
export function tiktokCatalogObserved(_read: CompiledRequest, data: JsonObject): JsonObject {
  if (obj(data.created)) return {created: {count: data.created.count}};
  return {
    catalog: obj(data.catalog)
      ? {present: data.catalog.present, ...(data.catalog.present === true ? {name: data.catalog.name ?? null} : {})}
      : null,
  };
}
/** The create's receipt binds the catalog it made, under the person who prepared it (the website binding is the administrator's). */
export function retainTiktokCatalog(
  p: CompiledRequest,
  response: TransportResult,
  store: Store,
  connection: Connection,
  actor: string,
): void {
  if (tiktokCatalogKind(p) !== 'create' || !tiktokCatalogOutcome(p, response)) return;
  const binding = bindTiktokCatalog(
    store,
    {userId: actor},
    connection,
    {account_id: p.accountId, bc_id: body(p).bc_id, catalog_id: idOf(response)},
    'receipt',
  );
  auditTiktokCatalogBinding(store, connection.tenantId, 'tiktok_catalog_bound', binding, actor);
}

/**
 * Looks a lost create up again (src/tiktok-write-reconciliation.ts): the Business Center's catalog list, matched by name.
 * Prepare refuses a name the Business Center already holds, so one catalog of that name created after the claim is this
 * write's. `create_time` is read as UTC and its zone is unconfirmed, so a row dated outside the claim window, or not at all,
 * is a doubt (undated), never created and never proof of absence.
 */
export function tiktokCatalogCreated(
  plan: CompiledRequest,
  read_: StateReadBuilder,
  context: CreatedLookupContext,
): CreatedLookup | undefined {
  if (tiktokCatalogKind(plan) !== 'create') return undefined;
  const b = body(plan),
    name = typeof b.name === 'string' ? b.name.trim() : '',
    bc = typeof b.bc_id === 'string' && tiktokCatalogIdPattern.test(b.bc_id) ? b.bc_id : '';
  if (!name || !bc) return undefined;
  const skew = 2 * 60000,
    after = 15 * 60000,
    zone = 14 * 3600000,
    from = context.claimedAt - skew,
    to = context.claimedAt + after;
  const list = read_(readPath.catalogs, {bc_id: bc, page: 1, page_size: pageSize});
  list.action = readAction.catalogs;
  const dataOf = (r: {data?: unknown} | undefined) => (obj(r?.data) && obj(r.data.data) ? r.data.data : {});
  const time = (v: unknown) => {
    const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(v) : null;
    return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : undefined;
  };
  return {
    reads: [list],
    keys: [lookupKey('catalog', bc, name)],
    more(responses) {
      const last = dataOf(responses.at(-1)),
        counts = obj(last.page_info) ? last.page_info : {};
      return Array.isArray(last.list) &&
        typeof counts.total_page === 'number' &&
        counts.page === responses.length &&
        responses.length < counts.total_page
        ? [{...list, query: {...list.query, page: responses.length + 1}}]
        : [];
    },
    match(responses) {
      const answers = responses.map(dataOf),
        seen = new Set<string>(),
        rows = answers
          .flatMap(a => (Array.isArray(a.list) ? a.list : []))
          .filter((r: unknown): r is JsonObject => obj(r))
          .filter(r => {
            const key = String(r.catalog_id);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          }),
        pages = obj(answers.at(-1)?.page_info) ? (answers.at(-1)!.page_info as JsonObject) : {};
      const found: JsonObject[] = [],
        undated: JsonObject[] = [];
      for (const row of rows) {
        if (typeof row.catalog_name !== 'string' || row.catalog_name.trim() !== name) continue;
        const at = time(row.create_time),
          id = String(row.catalog_id);
        if (at !== undefined && (at < from - zone || at > to + zone)) continue;
        const requested = {catalog_type: b.catalog_type, ...(obj(b.catalog_conf) ? b.catalog_conf : {})};
        if (
          !agrees(
            requested,
            {
              ...row,
              ...(obj(row.catalog_conf)
                ? {region_code: row.catalog_conf.country, currency: row.catalog_conf.currency}
                : {}),
            },
            [
              ['catalog_type', 'catalog_type'],
              ['region_code', 'region_code'],
              ['currency', 'currency'],
            ],
          )
        ) {
          undated.push({id, name});
          continue;
        }
        if (at !== undefined && at >= from && at <= to)
          found.push({index: found.length, id, name, created_time: row.create_time});
        else undated.push({id, name});
      }
      return {
        found,
        undated,
        expected: 1,
        complete:
          answers.length > 0 &&
          answers.every((a, i) => Array.isArray(a.list) && obj(a.page_info) && a.page_info.page === i + 1) &&
          typeof pages.total_page === 'number' &&
          answers.length === Math.max(1, pages.total_page) &&
          (typeof pages.total_number !== 'number' || pages.total_number <= rows.length),
      };
    },
    receipt: resources => ({code: 0, message: 'OK', data: {catalog_id: String(resources[0]!.id)}}),
  };
}

/** What the review's one-line summary says each route does. */
export function tiktokCatalogOperation(plan: CompiledRequest, state?: unknown[]): DeclaredOperation | undefined {
  const kind = tiktokCatalogKind(plan);
  if (!kind) return undefined;
  const first = state?.[0],
    c = obj(first) && obj(first.catalog) ? first.catalog : undefined,
    caution = kind === 'delete' && state ? sharedCatalogDeleteCaution(state) : undefined;
  return {
    operation: kind,
    entity: 'catalog',
    ...(caution ? {caution} : {}),
    ...(kind !== 'create' && body(plan).catalog_id
      ? {targets: [{id: String(body(plan).catalog_id), ...(typeof c?.name === 'string' ? {name: c.name} : {})}]}
      : {}),
  };
}

/**
 * A catalog create TikTok refused with code 40002 carries the Business Center the request named (r25-bind-panel item 5, found live 2026-12-02: TikTok
 * answers a create with 40002, "currency matches the selected country", when the login has no catalog access in that Business Center; the owner
 * confirmed it in TikTok's own Catalogs page). Only the ID the caller sent is added to the details, so that TikTok's remedy (src/tiktok-remedies.ts)
 * can say where to look; TikTok's message stays in the details, marked untrusted, and no code changes. Any other refusal is returned as it is.
 */
export function withCatalogAccessHint(e: unknown, plan?: CompiledRequest): unknown {
  const bc = plan && tiktokCatalogKind(plan) === 'create' ? body(plan).bc_id : undefined;
  if (
    !(e instanceof MirrorError) ||
    e.details?.provider_code !== 40002 ||
    typeof bc !== 'string' ||
    !tiktokCatalogIdPattern.test(bc)
  )
    return e;
  return new MirrorError(
    e.code,
    e.localization?.key ?? e.message,
    {...e.details, catalog_create_bc_id: bc},
    e.status,
    e.retryable,
    e.localization?.values,
  );
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const tiktokCatalogFamily: ReviewedFamily = defineFamily({
  name: 'tiktok_catalogs',
  files: ['src/tiktok-catalogs.ts', ['tests/tiktok-catalogs.test.mjs']],
  kind: tiktokCatalogKind,
  assert: assertTiktokCatalog,
  authorize: (plan, connection, account, store) =>
    authorizeTiktokCatalog(plan, connection, account, store, p => !!tiktokCatalogKind(p)),
  snapshots: tiktokCatalogSnapshots,
  isRead: isTiktokCatalogRead,
  reader: readTiktokCatalogs,
  validateState: validateTiktokCatalogState,
  prerequisites: tiktokCatalogPrerequisites,
  impact: tiktokCatalogImpact,
  outcome: tiktokCatalogOutcome,
  retain: (plan, response, result, submission) => {
    if (result.success === true)
      retainTiktokCatalog(plan, response, submission.store, submission.connection, 'review ' + submission.reviewId);
  },
  verification: tiktokCatalogVerification,
  // A create whose answer was lost and accepted by reconciliation never reached `retain`: its read-back binds the catalog it found (review S3-1).
  afterReadBack(plan, check, verification) {
    const id =
      obj(verification.result.data) && obj(verification.result.data.data)
        ? verification.result.data.data.catalog_id
        : undefined;
    if (
      tiktokCatalogKind(plan) !== 'create' ||
      !check.consistent ||
      typeof id !== 'string' ||
      !tiktokCatalogIdPattern.test(id)
    )
      return;
    const connection = verification.current(),
      binding = bindTiktokCatalog(
        verification.store,
        {userId: 'verified read-back'},
        connection,
        {account_id: plan.accountId, bc_id: body(plan).bc_id, catalog_id: id},
        'receipt',
      );
    auditTiktokCatalogBinding(
      verification.store,
      connection.tenantId,
      'tiktok_catalog_bound',
      binding,
      'verified read-back',
    );
  },
  safeError: withCatalogAccessHint,
  observed: tiktokCatalogObserved,
  destructive: plan => tiktokCatalogKind(plan) === 'delete',
  operation: tiktokCatalogOperation,
  exemptFromSpendTextMatch: true,
});
