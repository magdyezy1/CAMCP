import {createHash} from 'node:crypto';
import type {CompiledRequest, DeclaredOperation, JsonObject} from './types.js';
import type {ReviewedFamily, Reader, VerificationRead} from './reviewed-family.js';
import type {TransportResult} from './transport.js';
import {
  createsOnPost,
  defineFamily,
  familyCodeError,
  fail as refuse,
  readOf,
  type OneCodeRefusal,
} from './family-kit.js';
import {redditNextPage} from './reddit-paging.js';
import {stable} from './security.js';
import {violationSet} from './violation-set.js';

/**
 * Reddit product catalogs: the eleven writes of the pinned v3 OpenAPI (.mirror/VENDOR/reddit-v3.json; r25-m8-reddit-catalog-writes, M8, lead rules
 * of 2026-12-08). Create, update and delete a Product Catalog, a Product Feed and a Product Set, and Batch Create (upsert) and Batch Delete
 * Products. All run under adsedit and are reviewed writes; they spend nothing and start no delivery.
 *
 * Ownership is a chain, as the catalog reads prove it (src/reddit-adapter.ts): a profile or the record of an ad account this actor sees proves its
 * business, the business's own catalog list proves a catalog, the catalog's own feed and set lists prove a feed or a set. The review reads each
 * link again, at prepare and at execute, and refuses a write whose parent the list no longer returns.
 *
 * Facts of the pinned schema, quoted where they decide a rule:
 * - Create Product Catalog: name (1 to 200), default_language and default_currency required, event_sources (pixel IDs, optional); the update takes
 *   name and event_sources. The schema says nothing of a catalog name being unique, so a duplicate name is a warning, not a refusal.
 * - Product Feed: url, name, mode (REPLACE or UPDATE), schedule, and username and password for a protected URL. AMCP never fetches the URL and
 *   never carries a login through a review: username and password are refused, and so is a URL with credentials in it.
 * - Product Set: name (1 to 100) and filter. Batch Create Products takes data of 1 to 1000 products (the schema's maxItems), Batch Delete 1 to 1000 IDs.
 */
const fail: OneCodeRefusal = familyCodeError('INVALID_REDDIT_MUTATION');
const gateway = 'reddit_native_action',
  origin = 'https://ads-api.reddit.com',
  source = 'https://ads-api.reddit.com/api/v3/openapi.json (Product Catalogs, Product Feeds, Product Sets, Products)';
/** The schema's maxItems of both batch calls (`ProductsUpsertRequest`, `ProductsIdsList`). */
export const redditBatchLimit = 1000;
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_.-]{1,200}$/.test(v);
const sha = (v: unknown) => createHash('sha256').update(stable(v)).digest('hex').slice(0, 16);

export type CatalogEntity = 'catalog' | 'feed' | 'set' | 'products';
export type CatalogOp = 'create' | 'update' | 'delete' | 'upsert' | 'remove';
export interface CatalogWrite {
  entity: CatalogEntity;
  op: CatalogOp;
  /** The business of a catalog create. */
  business?: string;
  /** The catalog the write is in or on. */
  catalog?: string;
  /** The catalog, feed or set an update or delete names. */
  target?: string;
}
const part = '([A-Za-z0-9_.-]{1,200})';
const route = (method: string, path: string, make: (id: string) => CatalogWrite) =>
  ({method, re: new RegExp('^/api/v3/' + path.replace('{}', part) + '$'), make}) as const;
const routes = [
  route('POST', 'businesses/{}/product_catalogs', id => ({entity: 'catalog', op: 'create', business: id})),
  route('PATCH', 'product_catalogs/{}', id => ({entity: 'catalog', op: 'update', catalog: id, target: id})),
  route('DELETE', 'product_catalogs/{}', id => ({entity: 'catalog', op: 'delete', catalog: id, target: id})),
  route('POST', 'product_catalogs/{}/product_feeds', id => ({entity: 'feed', op: 'create', catalog: id})),
  route('PATCH', 'product_feeds/{}', id => ({entity: 'feed', op: 'update', target: id})),
  route('DELETE', 'product_feeds/{}', id => ({entity: 'feed', op: 'delete', target: id})),
  route('POST', 'product_catalogs/{}/product_sets', id => ({entity: 'set', op: 'create', catalog: id})),
  route('PATCH', 'product_sets/{}', id => ({entity: 'set', op: 'update', target: id})),
  route('DELETE', 'product_sets/{}', id => ({entity: 'set', op: 'delete', target: id})),
  route('POST', 'product_catalogs/{}/products/batch_upsert', id => ({entity: 'products', op: 'upsert', catalog: id})),
  route('POST', 'product_catalogs/{}/products/batch_delete', id => ({entity: 'products', op: 'remove', catalog: id})),
];
export function redditCatalogKind(p: CompiledRequest): CatalogWrite | undefined {
  if (p.gateway !== gateway || (p.origin && p.origin !== origin)) return undefined;
  for (const r of routes) {
    if (p.method !== r.method) continue;
    const m = r.re.exec(p.path);
    if (m) return r.make(m[1]!);
  }
  return undefined;
}
const dataOf = (p: CompiledRequest): unknown => (object(p.body) ? p.body.data : undefined);
const rowsOf = (p: CompiledRequest): JsonObject[] => (Array.isArray(dataOf(p)) ? (dataOf(p) as JsonObject[]) : []);

// ---- The shape of each write ---------------------------------------------------------------------------------------------------

const catalogCreateKeys = ['name', 'default_language', 'default_currency', 'event_sources'],
  catalogUpdateKeys = ['name', 'event_sources'],
  feedKeys = ['name', 'url', 'mode', 'schedule'],
  setKeys = ['name', 'filter'];
/** A query parameter that names a secret: a feed URL that carries one is never sent, shown or kept. */
const secretParameter = /(?:token|secret|passw|pwd|signature|^sig$|^key$|api[_-]?key|^auth|credential|session)/i;
/** Why a feed URL is refused, or undefined. The URL itself is never in the sentence. */
export function feedUrlRefusal(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return 'A feed needs the URL of the advertiser’s own file.';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'The feed url is not a valid absolute URL.';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'The feed url must be an http or https URL.';
  if (url.username || url.password || [...url.searchParams.keys()].some(k => secretParameter.test(k)))
    return 'The feed url carries credentials (a user:password@ part or a token-like query parameter). Credentials never pass through AMCP: set them in Reddit Ads Manager, or use a URL the host serves without them.';
  return undefined;
}
const urlParts = (value: unknown) => {
  try {
    const u = new URL(String(value));
    return {url: u.protocol + '//' + u.host + u.pathname, url_has_query: u.search !== ''};
  } catch {
    return {url: null, url_has_query: false};
  }
};
export function assertRedditCatalogWrite(plan: CompiledRequest): void {
  const k = redditCatalogKind(plan)!,
    set = violationSet('INVALID_REDDIT_MUTATION');
  set.rule('request', () => {
    if (Object.keys(plan.query).length || plan.specialTransport || Object.keys(plan.headers).length)
      fail('Only native JSON bodies are qualified for Reddit catalog write reviews.');
  });
  if (k.op === 'delete') {
    set.rule('body', () => {
      if (plan.body !== undefined && !(object(plan.body) && !Object.keys(plan.body).length))
        fail('A deletion takes only the ID in the path, no body.');
    });
    return set.done();
  }
  const b = plan.body;
  if (
    !set.rule('body', () => {
      if (!object(b) || Object.keys(b).some(key => key !== 'data')) fail('Use the native {data: ...} request body.');
    })
  )
    return set.done();
  const d = (b as JsonObject).data;
  if (k.entity === 'products') {
    set.rule('data', () => {
      if (!Array.isArray(d) || !d.length || d.length > redditBatchLimit)
        fail(
          'A batch takes 1 to ' +
            redditBatchLimit +
            ' ' +
            (k.op === 'upsert' ? 'products' : 'product IDs') +
            ' in data (the maxItems of Reddit’s schema).',
        );
    });
    if (Array.isArray(d)) {
      set.rule('data', () => {
        const ids = d.map(row => (k.op === 'upsert' ? (object(row) ? row.id : undefined) : row));
        if (
          ids.some(id => typeof id !== 'string' || !id.trim() || id.includes(',') || id !== id.trim()) ||
          (k.op === 'upsert' && d.some(row => !object(row)))
        )
          fail(
            'Every ' +
              (k.op === 'upsert' ? 'product needs an id' : 'entry must be a product ID') +
              ' (the retailer ID: a nonempty text without a comma or surrounding spaces).',
          );
        if (new Set(ids).size !== ids.length) fail('A product ID appears twice in one batch.');
      });
    }
    return set.done();
  }
  if (
    !set.rule('data', () => {
      if (!object(d) || !Object.keys(d).length) fail('data must name the fields to write.');
    })
  )
    return set.done();
  const keys =
    k.entity === 'catalog'
      ? k.op === 'create'
        ? catalogCreateKeys
        : catalogUpdateKeys
      : k.entity === 'feed'
        ? feedKeys
        : setKeys;
  set.rule('data', () => {
    const extra = Object.keys(d).filter(key => !keys.includes(key));
    if (extra.length)
      fail(
        'These fields cannot be written here: ' +
          extra.join(', ') +
          '. ' +
          (k.entity === 'feed' && extra.some(e => e === 'username' || e === 'password')
            ? 'A feed carries no username or password: credentials never pass through AMCP; set them in Reddit Ads Manager, or use a URL the host serves without them.'
            : 'Allowed: ' + keys.join(', ') + '.'),
      );
  });
  set.rule('data', () => {
    const need =
      k.op === 'create'
        ? k.entity === 'catalog'
          ? catalogCreateKeys.slice(0, 3)
          : k.entity === 'feed'
            ? ['url']
            : ['name']
        : [];
    const missing = need.filter(key => d[key] === undefined);
    if (missing.length) fail('A new ' + k.entity + ' needs ' + missing.join(', ') + '.');
  });
  set.rule('data.name', () => {
    if (d.name !== undefined && d.name !== null && (typeof d.name !== 'string' || !d.name.trim()))
      fail('name must be a nonempty text.');
  });
  if (k.entity === 'feed' && d.url !== undefined)
    set.rule('data.url', () => {
      const why = feedUrlRefusal(d.url);
      if (why) fail(why);
    });
  return set.done();
}

// ---- State reads ---------------------------------------------------------------------------------------------------------------

type Role = 'record' | 'list' | 'products';
interface CatalogState {
  role: Role;
  entity?: 'catalog' | 'feed' | 'set';
  /** A record's ID, or the ID a list is searched for. */
  id?: string;
  /** The business of a catalog list, the catalog of a feed or set list or a products read. */
  parent?: string;
  /** The ID a list must hold (a membership proof). */
  find?: string;
  /** The name a create or rename is checked against. */
  name?: string;
  /** A list read that shows its items (the sets and feeds a catalog delete breaks). */
  items?: boolean;
  /** Product IDs of one products read, and the fields the request sets (a fingerprint of the row's own, at prepare). */
  ids?: string[];
  fields?: string[];
  /** A read-back: what the read must show, and the shape the projection is cut to. */
  expect?: JsonObject;
}
type Read = CompiledRequest & {redditCatalogState?: CatalogState};
const marker = 'AMCP_REDDIT_CATALOG_READ';
const api = '/api/v3/';
const listPath = (entity: 'catalog' | 'feed' | 'set', parent: string) =>
  api +
  (entity === 'catalog'
    ? 'businesses/' + parent + '/product_catalogs'
    : 'product_catalogs/' + parent + (entity === 'feed' ? '/product_feeds' : '/product_sets'));
const recordPath = (entity: 'catalog' | 'feed' | 'set', id: string) =>
  api + (entity === 'catalog' ? 'product_catalogs/' : entity === 'feed' ? 'product_feeds/' : 'product_sets/') + id;
const read = (p: CompiledRequest, path: string, query: JsonObject, state: CatalogState): Read =>
  readOf<Read>(p, {action: marker, path, query}, {redditCatalogState: state, pathTemplate: undefined});
const recordRead = (p: CompiledRequest, entity: 'catalog' | 'feed' | 'set', id: string) =>
  read(p, recordPath(entity, id), {}, {role: 'record', entity, id});
const listRead = (
  p: CompiledRequest,
  entity: 'catalog' | 'feed' | 'set',
  parent: string,
  extra: Partial<CatalogState> = {},
) =>
  read(p, listPath(entity, parent), entity === 'set' ? {'page.size': 1000} : {}, {
    role: 'list',
    entity,
    parent,
    ...extra,
  });
const productReads = (p: CompiledRequest, catalog: string, ids: string[], extra: Partial<CatalogState> = {}) => {
  const out: Read[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    out.push(
      read(
        p,
        api + 'product_catalogs/' + catalog + '/products',
        {ids: chunk.join(','), 'page.size': 1000},
        {role: 'products', parent: catalog, ids: chunk, ...extra},
      ),
    );
  }
  return out;
};
const requestFields = (p: CompiledRequest): string[] => [
  ...new Set(rowsOf(p).flatMap(row => (object(row) ? Object.keys(row).filter(key => key !== 'id') : []))),
];
export function redditCatalogSnapshots(plan: CompiledRequest): CompiledRequest[] {
  const k = redditCatalogKind(plan)!,
    accountPath = api + 'ad_accounts/' + plan.accountId,
    d = dataOf(plan),
    // The ad account is read as an ACCOUNT, as the other Reddit writes read it (src/reddit-account-state.ts).
    reads: CompiledRequest[] = [
      {
        ...readOf(plan, {action: 'AMCP_STATE_READ', path: accountPath, query: {}, clears: []}),
        stateRole: 'account',
      },
    ];
  if (k.entity === 'catalog' && k.op === 'create')
    reads.push(
      listRead(plan, 'catalog', k.business!, {name: object(d) && typeof d.name === 'string' ? d.name : undefined}),
    );
  else if (k.entity === 'catalog') reads.push(recordRead(plan, 'catalog', k.target!));
  else if (k.op === 'update' || k.op === 'delete') reads.push(recordRead(plan, k.entity as 'feed' | 'set', k.target!));
  else {
    reads.push(recordRead(plan, 'catalog', k.catalog!));
    if (k.entity === 'products') {
      const ids = rowsOf(plan).map(row => (k.op === 'upsert' ? row.id : (row as unknown as string)));
      reads.push(...productReads(plan, k.catalog!, ids, k.op === 'upsert' ? {fields: requestFields(plan)} : {}));
    } else {
      reads.push(
        listRead(plan, k.entity as 'feed' | 'set', k.catalog!, {
          name: object(d) && typeof d.name === 'string' ? d.name : undefined,
        }),
      );
    }
  }
  return reads;
}
/** More reads once a record names its parent: the chain up to the business, and what a catalog delete takes with it. */
export function redditCatalogFollowUps(
  plan: CompiledRequest,
  readRequest: CompiledRequest,
  data: unknown,
): CompiledRequest[] {
  const s = (readRequest as Read).redditCatalogState,
    k = redditCatalogKind(plan);
  if (!s || !k || s.role !== 'record' || !object(data)) return [];
  if (s.entity === 'catalog') {
    const row = data.catalog;
    if (!object(row) || !identifier(row.business_id)) return [];
    return [
      listRead(plan, 'catalog', row.business_id, {find: s.id}),
      ...(k.entity === 'catalog' && k.op === 'delete'
        ? [listRead(plan, 'feed', s.id!, {items: true}), listRead(plan, 'set', s.id!, {items: true})]
        : []),
    ];
  }
  const row = data[s.entity!];
  if (!object(row) || !identifier(row.catalog_id)) return [];
  return [recordRead(plan, 'catalog', row.catalog_id), listRead(plan, s.entity!, row.catalog_id, {find: s.id})];
}
export const isRedditCatalogRead = (r: CompiledRequest): boolean =>
  r.gateway === gateway && r.action === marker && !!(r as Read).redditCatalogState;

// What each answer keeps: allowlists, so a field Reddit adds later is not stored, and never a login or a URL's query.
const scheduleKeys = [
  'is_paused',
  'interval',
  'interval_count',
  'day_of_month',
  'day_of_week',
  'hour',
  'minute',
  'timezone',
];
const sorted = (v: unknown) => (Array.isArray(v) ? [...v].map(String).sort() : []);
const catalogRow = (r: JsonObject): JsonObject => ({
  id: r.id,
  business_id: r.business_id ?? null,
  name: r.name ?? null,
  default_currency: r.default_currency ?? null,
  default_language: r.default_language ?? null,
  event_sources: sorted(r.event_sources),
});
const feedRow = (r: JsonObject): JsonObject => ({
  id: r.id,
  catalog_id: r.catalog_id ?? null,
  name: r.name ?? null,
  mode: r.mode ?? null,
  ...urlParts(r.url),
  schedule: object(r.schedule) ? Object.fromEntries(scheduleKeys.map(key => [key, r.schedule[key] ?? null])) : null,
});
const setRow = (r: JsonObject): JsonObject => ({
  id: r.id,
  catalog_id: r.catalog_id ?? null,
  name: r.name ?? null,
  filter: r.filter ?? null,
});
const rowOf = {catalog: catalogRow, feed: feedRow, set: setRow};
const unreadable = (what: string): never =>
  refuse('STATE_READ_FAILED', 'Reddit did not return a complete ' + what + ' for the review.', {}, 502);
async function pages(first: CompiledRequest, next: Reader): Promise<JsonObject[]> {
  const rows: JsonObject[] = [],
    seen = new Set<string>();
  let current: CompiledRequest | null = first;
  for (let n = 0; current && n < 50; n++) {
    const key = stable(current.query);
    if (seen.has(key)) unreadable('list (its page cursor repeated)');
    seen.add(key);
    const response: TransportResult = await next(current),
      d = response.data as JsonObject;
    if (response.status !== 200 || !object(d) || !Array.isArray(d.data) || d.data.some(row => !object(row)))
      unreadable('list');
    rows.push(...d.data);
    if (rows.length > 20000) unreadable('list (more than 20,000 rows)');
    current = redditNextPage(current, d, structuredClone(current));
  }
  if (current) unreadable('list (more than 50 pages)');
  return rows;
}
/** Performs and projects the family's marked reads; every other read goes to `next`. */
export async function readRedditCatalogs(readRequest: CompiledRequest, next: Reader): Promise<TransportResult> {
  const s = (readRequest as Read).redditCatalogState;
  if (!s) return next(readRequest);
  const out = (data: JsonObject): TransportResult => ({status: 200, headers: {}, data});
  if (s.role === 'record') {
    const response = await next(readRequest),
      d = object(response.data) ? response.data.data : undefined;
    if (response.status !== 200 || !object(d) || d.id !== s.id)
      refuse('STATE_TARGET_MISMATCH', 'Reddit did not return the exact ' + s.entity + ' the review names.', {}, 502);
    return out({[s.entity!]: rowOf[s.entity!](d)});
  }
  const rows = await pages(readRequest, next);
  if (s.role === 'list') {
    const parentKey = s.entity === 'catalog' ? 'business_id' : 'catalog_id',
      // A row that names another business or catalog is no evidence for this list (as src/reddit-adapter.ts reads it).
      mine = rows
        .filter(r => identifier(r.id) && (r[parentKey] === undefined || r[parentKey] === s.parent))
        .map(r => rowOf[s.entity!](r)),
      found = s.find ? mine.find(r => r.id === s.find) : undefined;
    return out({
      listed: {
        entity: s.entity,
        parent: s.parent,
        ...(s.find ? {find: s.find, present: !!found, row: found ?? null} : {}),
        ...(s.name !== undefined
          ? {same_name: mine.filter(r => r.name === s.name).map(r => ({id: r.id, name: r.name}))}
          : {}),
        ...(s.items ? {items: mine.map(r => ({id: r.id, name: r.name}))} : {}),
      },
    });
  }
  const byId = new Map(rows.filter(r => typeof r.id === 'string').map(r => [r.id as string, r]));
  const products: JsonObject = {};
  for (const id of s.ids ?? []) {
    const row = byId.get(id);
    if (!row) {
      products[id] = {present: false};
      continue;
    }
    const {reddit: _approval, created_at: _created, modified_at: _modified, ...fields} = row;
    // A prepare keeps a fingerprint of the fields the request sets; a read-back keeps the row, cut to what it expects.
    products[id] = s.expect
      ? {present: true, ...fields}
      : {present: true, fingerprint: sha(Object.fromEntries((s.fields ?? []).map(key => [key, fields[key] ?? null])))};
  }
  return out({products});
}
export function validateRedditCatalogState(readRequest: CompiledRequest, result: TransportResult): void {
  if (!(readRequest as Read).redditCatalogState || result.status !== 200 || !object(result.data))
    refuse('STATE_READ_FAILED', 'The catalog state is incomplete.', {}, 502);
}
/** The answer of a read-back cut to the shape of its expected fields: a field Reddit does not show reads as null, so a difference is named. */
const restrict = (actual: unknown, expected: unknown): unknown =>
  object(expected)
    ? Object.fromEntries(
        Object.keys(expected).map(key => [key, restrict(object(actual) ? (actual[key] ?? null) : null, expected[key])]),
      )
    : actual;
export function redditCatalogObserved(
  readRequest: CompiledRequest,
  data: JsonObject,
  gateway: () => JsonObject,
): JsonObject {
  const s = (readRequest as Read).redditCatalogState;
  return s?.expect ? (restrict(data, s.expect) as JsonObject) : gateway();
}
/** What a review shows of a batch: the counts and the first rows, not every one (the stored state keeps them all). */
export function redditCatalogShownState(_plan: CompiledRequest, state: unknown[]): unknown[] {
  const isProducts = (v: unknown) => object(v) && object(v.products),
    rows = state.filter(isProducts).flatMap(
      v =>
        Object.entries((v as JsonObject).products as JsonObject).map(([id, r]) => ({
          id,
          ...(r as JsonObject),
        })) as JsonObject[],
    );
  if (!rows.length) return state;
  return [
    ...state.filter(v => !isProducts(v)),
    {products: {requested: rows.length, present: rows.filter(r => r.present).length, first: rows.slice(0, 5)}},
  ];
}

// ---- Prerequisites: the chain, then the write's own rules --------------------------------------------------------------

const chainRead: Record<string, string> = {
  catalog: 'LIST_PRODUCT_CATALOGS (reddit_catalog_ops) with the business_id',
  feed: 'LIST_PRODUCT_FEEDS (reddit_catalog_ops) with the catalog_id',
  set: 'LIST_PRODUCT_SETS (reddit_catalog_ops) with the catalog_id',
};
const chainBroken = (what: string, entity: string): never =>
  refuse(
    'STATE_TARGET_MISMATCH',
    what + ' Read ' + chainRead[entity] + ' to see where it is, then prepare again. Nothing was sent.',
    {remedy_read: chainRead[entity]},
    409,
  );
export function redditCatalogPrerequisites(plan: CompiledRequest, state: unknown[], reads: CompiledRequest[]): void {
  const k = redditCatalogKind(plan);
  if (!k) return;
  const rows = reads.map((r, i) => ({s: (r as Read).redditCatalogState, v: state[i]})).filter(x => x.s) as {
      s: CatalogState;
      v: JsonObject;
    }[],
    record = (entity: string) => rows.find(x => x.s.role === 'record' && x.s.entity === entity)?.v?.[entity],
    listed = (entity: string, id?: string) =>
      rows.find(x => x.s.role === 'list' && x.s.entity === entity && (id === undefined || x.s.find === id))?.v?.listed;
  if (k.entity === 'catalog' && k.op === 'create') return;
  let catalog = k.catalog;
  if (k.entity === 'feed' || k.entity === 'set') {
    if (k.op === 'update' || k.op === 'delete') {
      const row = record(k.entity);
      if (!object(row) || row.id !== k.target)
        return chainBroken('Reddit does not return this ' + k.entity + '.', k.entity);
      catalog = String(row.catalog_id);
      if (!listed(k.entity, k.target)?.present)
        return chainBroken(
          'The ' + k.entity + ' list of catalog ' + catalog + ' does not return ' + k.target + '.',
          k.entity,
        );
    }
  }
  const row = record('catalog');
  if (!object(row) || row.id !== catalog)
    return chainBroken('Reddit does not return catalog ' + catalog + '.', 'catalog');
  if (!listed('catalog', catalog)?.present)
    return chainBroken(
      'The catalog list of business ' + row.business_id + ' does not return catalog ' + catalog + '.',
      'catalog',
    );
}

// ---- The review ----------------------------------------------------------------------------------------------------------------

const names: Record<CatalogEntity, string> = {
  catalog: 'product catalog',
  feed: 'product feed',
  set: 'product set',
  products: 'products',
};
const effects: Record<string, string> = {
  'catalog:create':
    'Creates an empty product catalog for the business. It holds no product until a feed or a batch fills it.',
  'catalog:update': 'Changes the catalog’s name or attached pixels (event_sources).',
  'catalog:delete':
    'Permanently deletes the catalog. Reddit’s reference does not say what happens to its feeds, sets and products, or to ads that use them: treat them as lost.',
  'feed:create':
    'Creates a feed that Reddit itself fetches from the advertiser’s URL on its schedule. AMCP never fetches the URL.',
  'feed:update': 'Changes the feed’s name, URL, mode or schedule. Reddit fetches the URL itself.',
  'feed:delete': 'Deletes the feed. Reddit’s reference does not say whether the products it imported stay.',
  'set:create': 'Creates a product set: a named filter over the catalog’s products.',
  'set:update': 'Changes the set’s name or filter; ads that use the set show the products of the new filter.',
  'set:delete': 'Deletes the product set; ads that use it break.',
  'products:upsert': 'Creates the products that are new and updates those whose retailer ID exists, in one call.',
  'products:remove': 'Deletes the products with these retailer IDs from the catalog.',
};
export function redditCatalogImpact(plan: CompiledRequest, state: unknown[]): JsonObject | undefined {
  const k = redditCatalogKind(plan);
  if (!k) return undefined;
  const find = (key: string): any => state.map(s => (object(s) ? s[key] : undefined)).find(v => v !== undefined),
    d = dataOf(plan),
    listedAll = state.map(s => (object(s) && object(s.listed) ? s.listed : undefined)).filter(object) as JsonObject[],
    own = listedAll.find(l => l.entity === (k.entity === 'products' ? 'catalog' : k.entity)),
    before = k.op === 'update' || k.op === 'delete' ? (find(k.entity) ?? own?.row ?? null) : null,
    warnings: string[] = [];
  const same = (own?.same_name ?? []) as JsonObject[];
  if (k.op === 'create' && same.length)
    warnings.push(
      'A ' +
        names[k.entity] +
        ' with the same name already exists (' +
        same
          .map(r => r.id)
          .slice(0, 5)
          .join(', ') +
        '). Reddit’s reference does not say names are unique, so this create goes on.',
    );
  if (k.entity === 'catalog' && k.op === 'delete') {
    const sets = listedAll.find(l => l.entity === 'set')?.items ?? [],
      feeds = listedAll.find(l => l.entity === 'feed')?.items ?? [];
    warnings.push(
      'Deleting the catalog breaks its ' +
        sets.length +
        ' product set(s) and ' +
        feeds.length +
        ' feed(s), and any ad that uses them. AMCP cannot read which ads use a product set (Reddit has no read for that), so check the ads before you confirm.',
    );
  }
  if (k.entity === 'set' && k.op === 'delete')
    warnings.push(
      'Ads that use this product set break. AMCP cannot read which ads use it (Reddit has no read for that).',
    );
  if (k.entity === 'feed' && object(d) && (d.mode ?? 'REPLACE') === 'REPLACE')
    warnings.push(
      'The feed mode is REPLACE (Reddit’s default). Reddit does not document whether products missing from the file are removed: treat REPLACE as able to remove them.',
    );
  const shown =
      k.entity !== 'products' && object(d)
        ? Object.fromEntries(
            Object.entries(d).flatMap(([key, v]) => (key === 'url' ? Object.entries(urlParts(v)) : [[key, v]])),
          )
        : undefined,
    batch = k.entity === 'products' ? rowsOf(plan) : undefined,
    productRows = state.flatMap(s =>
      object(s) && object(s.products) ? Object.values(s.products as JsonObject) : [],
    ) as JsonObject[];
  return {
    provider: 'reddit',
    scope: 'product_catalog',
    entity: names[k.entity],
    operation: k.op,
    spend: 'none',
    may_affect_serving:
      (k.entity === 'catalog' || k.entity === 'set' || k.entity === 'products') &&
      (k.op === 'delete' || k.op === 'remove'),
    effect: (effects[k.entity + ':' + k.op] ?? '') + ' It spends nothing and starts no delivery.',
    // A feed's URL is shown as host and path only (the query may hold what the advertiser would not want repeated).
    ...(k.op === 'create' && shown ? {creating: shown} : {}),
    ...(before !== null ? {before} : {}),
    ...(k.op === 'update' && shown ? {after: shown} : {}),
    ...(batch
      ? {
          count: batch.length,
          limit: {per_call: redditBatchLimit, source: 'maxItems of Reddit’s schema'},
          present_before: productRows.filter(r => r.present).length,
          first_rows: batch.slice(0, 5),
        }
      : {}),
    ...(warnings.length ? {warnings} : {}),
    verification:
      k.entity === 'products'
        ? 'Reads the products back by retailer ID' +
          (k.op === 'upsert' ? ' and compares the fields sent.' : ' and expects them gone.')
        : k.op === 'delete'
          ? 'Lists the parent again and expects this one gone.'
          : 'Lists the parent again and compares the fields sent.',
    source,
  };
}

// ---- Submission, outcome, read-back ----------------------------------------------------------------------------------------------

export function redditCatalogOutcome(plan: CompiledRequest, result: TransportResult): boolean {
  const k = redditCatalogKind(plan);
  if (!k) return false;
  const d = (result.data as JsonObject | undefined)?.data,
    b = dataOf(plan);
  if (k.op === 'delete') return result.status === 204 || result.status === 200;
  if (k.op === 'upsert')
    return (
      result.status === 201 &&
      Array.isArray(d) &&
      d.length === rowsOf(plan).length &&
      d.every(x => object(x) && x.status !== 'INVALID' && ['CREATED', 'UPDATED', 'UNCHANGED'].includes(x.status))
    );
  if (k.op === 'remove')
    return (
      result.status === 200 && object(d) && (b as string[]).every(id => d[id] === 'DELETED' || d[id] === 'NOT_FOUND')
    );
  if (result.status !== (k.op === 'create' ? 201 : 200) || !object(d) || !identifier(d.id) || !object(b)) return false;
  if (k.op === 'update' && d.id !== k.target) return false;
  if (k.entity === 'feed' && d.catalog_id !== undefined && k.op === 'create' && d.catalog_id !== k.catalog)
    return false;
  if (k.entity === 'catalog' && k.op === 'create' && d.business_id !== undefined && d.business_id !== k.business)
    return false;
  const same = ['name', 'default_currency', 'default_language', 'mode', 'filter'].filter(key => b[key] !== undefined);
  return (
    same.every(key => d[key] === b[key]) &&
    (b.event_sources === undefined || stable(sorted(d.event_sources)) === stable(sorted(b.event_sources)))
  );
}
export function redditCatalogReceipt(plan: CompiledRequest, result: TransportResult): JsonObject {
  const k = redditCatalogKind(plan),
    d = (result.data as JsonObject | undefined)?.data,
    statuses =
      k?.op === 'upsert' && Array.isArray(d)
        ? d.map(x => (object(x) ? x.status : 'UNKNOWN'))
        : k?.op === 'remove' && object(d)
          ? Object.values(d)
          : undefined;
  if (!statuses) return {};
  const counts: JsonObject = {};
  for (const s of statuses) counts[String(s)] = (counts[String(s)] ?? 0) + 1;
  return {product_statuses: counts};
}
const expectedFields = (b: JsonObject): JsonObject => {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(b)) {
    if (key === 'url') Object.assign(out, urlParts(value));
    else if (key === 'event_sources') out[key] = sorted(value);
    else if (key === 'schedule' && object(value))
      out[key] = Object.fromEntries(Object.keys(value).map(s => [s, value[s] ?? null]));
    else out[key] = value ?? null;
  }
  return out;
};
const listedParent = (before: unknown[], entity: string): string | undefined =>
  before
    .map(s => (object(s) && object(s.listed) ? s.listed : undefined))
    .find(l => l && l.entity === entity && typeof l.parent === 'string')?.parent;
export function redditCatalogVerification(
  plan: CompiledRequest,
  result: JsonObject,
  before: unknown[],
): VerificationRead[] {
  const k = redditCatalogKind(plan)!,
    b = dataOf(plan);
  if (k.entity === 'products') {
    const rows = rowsOf(plan),
      ids = rows.map(row => (k.op === 'upsert' ? String(row.id) : (row as unknown as string)));
    const expect = (id: string): JsonObject =>
      k.op === 'upsert'
        ? {
            present: true,
            ...expectedFields(
              Object.fromEntries(Object.entries(rows.find(r => r.id === id) ?? {}).filter(([key]) => key !== 'id')),
            ),
          }
        : {present: false};
    const out: VerificationRead[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100),
        want = {products: Object.fromEntries(chunk.map(id => [id, expect(id)]))},
        r = productReads(plan, k.catalog!, chunk, {expect: want})[0]!;
      out.push({
        read: r,
        expected: want,
        id: 'products ' + chunk[0] + (chunk.length > 1 ? ' and ' + (chunk.length - 1) + ' more' : ''),
      });
    }
    return out;
  }
  const entity = k.entity as 'catalog' | 'feed' | 'set',
    id = k.op === 'create' ? (result.data?.data?.id as unknown) : k.target,
    parent = k.op === 'create' ? (entity === 'catalog' ? k.business : k.catalog) : listedParent(before, entity);
  if (!identifier(id) || !identifier(parent))
    refuse(
      'STATE_READ_FAILED',
      'The original ' +
        names[entity] +
        ' receipt has no exact identity to read back. Preserve the original receipt; no mutation is repeated.',
      {},
      502,
    );
  const expected = {
    listed: k.op === 'delete' ? {present: false} : {present: true, row: {id, ...expectedFields(object(b) ? b : {})}},
  };
  return [
    {
      read: listRead(plan, entity, parent as string, {find: id as string, expect: expected}),
      expected,
      id: names[entity] + ' ' + String(id),
    },
  ];
}
/** The catalog, feed or set a create made is readable for the account at once, so its read-back is authorized. */
export function redditCatalogCreated(plan: CompiledRequest, response: JsonObject): string[] {
  const k = redditCatalogKind(plan),
    id = response?.data?.id;
  if (!k || k.op !== 'create' || !identifier(id)) return [];
  return [
    (k.entity === 'catalog' ? 'product_catalogs/' : k.entity === 'feed' ? 'product_feeds/' : 'product_sets/') + id,
  ];
}
export const redditCatalogOperation = (plan: CompiledRequest): DeclaredOperation | undefined => {
  const k = redditCatalogKind(plan);
  if (!k) return undefined;
  // A batch of no rows is refused by the shape check; the summary of one never reads "0" (the count is at least 1).
  const count = Math.max(1, rowsOf(plan).length);
  // An upsert creates the rows that are new and updates those that exist; the summary reads as the change of that many products, and the
  // review's own text says which (the shared review tests read a batch route that is no vendor "Create" as an update).
  if (k.op === 'upsert') return {operation: 'update', count, entity: 'product'};
  if (k.op === 'remove') return {operation: 'delete', count, entity: 'product'};
  return createsOnPost(plan);
};

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const redditCatalogFamily: ReviewedFamily = defineFamily({
  name: 'reddit_catalogs',
  files: ['src/reddit-catalog-writes.ts', ['tests/reddit-catalog-writes.test.mjs']],
  kind: redditCatalogKind,
  operation: redditCatalogOperation,
  snapshots: redditCatalogSnapshots,
  isRead: isRedditCatalogRead,
  reader: readRedditCatalogs,
  validateState: validateRedditCatalogState,
  followUps: redditCatalogFollowUps,
  prerequisites: redditCatalogPrerequisites,
  shownState: redditCatalogShownState,
  impact: redditCatalogImpact,
  outcome: redditCatalogOutcome,
  receipt: redditCatalogReceipt,
  verification: redditCatalogVerification,
  observed: redditCatalogObserved,
  created: redditCatalogCreated,
  // Spends nothing and starts no delivery (the lead's rule 5): the text match of a price or a status would only add a false flag.
  exemptFromSpendTextMatch: true,
  exemptFromActivationScan: true,
  activates: () => false,
  destructive: plan => ['delete', 'remove'].includes(redditCatalogKind(plan)?.op ?? ''),
});
