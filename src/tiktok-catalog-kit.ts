import type {CompiledRequest, Connection, DeclaredOperation, JsonObject} from './types.js';
import type {TransportResult} from './transport.js';
import type {Store} from './store.js';
import type {CreatedLookup, CreatedLookupContext, StateReadBuilder} from './provider-adapter.js';
import {assertNoMethodOverride} from './write-common.js';
import {fail, stateReadOf, type FamilyDeclaration} from './family-kit.js';
import {
  auditTiktokCatalogBinding,
  authorizeTiktokCatalog,
  bindTiktokCatalog,
  tiktokCatalogIdPattern,
  sharedCatalogNote,
  verifyTiktokAssignment,
} from './tiktok-catalog-scope.js';
import {lookupKey} from './created-agreement.js';
import {providerFailure} from './tiktok-catalog-regions.js';

/**
 * The shared engine of the TikTok catalog write families beyond the catalog itself (r25-m4b-catalogs, stages C to E and
 * the event sources): feeds, products, product sets, catalog videos, event sources and the catalog migration. Each family
 * declares its routes (what the page lists, what it reads first, what it proves afterwards); this module builds the
 * reviewed family from them, so every family refuses the same way: a field the page does not list is refused, every
 * request needs a bound Business Center and catalog (src/tiktok-catalog-scope.ts), the review reads the state first and
 * again at execute, and the read-back reads what the provider says it did. Provider facts live in each family's module.
 */
export const gateway = 'tiktok_native_action';
export const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
export const body = (p: CompiledRequest): JsonObject => (obj(p.body) ? p.body : {});
export const same = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();
export const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
export function invalid(code: string, field: string, message: string): never {
  return fail(code, message, {field});
}
export function unverified(message: string): never {
  return fail('INCOMPLETE_STATE', message, {}, 502);
}
/** TikTok's envelope: HTTP 200, code 0 and an object `data`. */
export const okData = (r: TransportResult): JsonObject | undefined =>
  r.status === 200 && obj(r.data) && r.data.code === 0 && obj(r.data.data) ? r.data.data : undefined;

/** A state read: where it goes, what it asks, and how its answer is kept (a projection of closed-set facts). */
export interface Role {
  path: string;
  action: string;
  query(ctx: JsonObject): JsonObject;
  project(data: JsonObject, ctx: JsonObject): JsonObject;
  /** The answer is `data.list` in pages with `data.page_info`; `project` gets every row as `data.list`. */
  paged?: true;
  /** The key of the rows in a paged answer, list unless the page names another (the pixel list's pixels). */
  rows?: string;
  /** What an answer TikTok did not give projects to, instead of a refusal: a read that only informs a review (the catalog overview's counts). */
  soft?: JsonObject;
}
export interface Step {
  role: string;
  ctx: JsonObject;
}
export interface Route {
  kind: string;
  operation: DeclaredOperation['operation'];
  entity: string;
  /** The body fields the page lists for this route. */
  allowed: readonly string[];
  /** Validates the body's values (throws the family's refusal). */
  check(b: JsonObject, p: CompiledRequest): void;
  /** The reads taken at prepare and execute. */
  reads(b: JsonObject, p: CompiledRequest): Step[];
  prerequisites?(b: JsonObject, states: JsonObject[]): void;
  impact(b: JsonObject, states: JsonObject[]): JsonObject;
  /** True when the response data confirms the write. */
  outcome(b: JsonObject, data: JsonObject): boolean;
  /** What to read afterwards and what it must show. */
  verification(b: JsonObject, receipt: JsonObject, before: JsonObject[]): (Step & {expected: JsonObject; id: string})[];
  destructive?(b: JsonObject): boolean;
  /** What the write acts on, named from the review's reads, for the summary and the destructive reason. */
  targets?(b: JsonObject, states: JsonObject[]): {id: string; name?: string}[];
  /** Binds a catalog this write made reachable (a migrated one), once the read-back shows it there (review S3-3). */
  bindsReceipt?(b: JsonObject): {catalog_id: string} | undefined;
}
export interface Spec {
  name: string;
  module: string;
  tests: string[];
  code: string;
  roles: Record<string, Role>;
  routes: Record<string, Route>;
  /** True for a route that names no catalog yet (the migration): a Business Center binding is enough. */
  bcOnly?(p: CompiledRequest): boolean;
  created?(plan: CompiledRequest, read: StateReadBuilder, context: CreatedLookupContext): CreatedLookup | undefined;
  /** True for a family scoped by the selected advertiser alone (pixel events): no Business Center or catalog binding. */
  advertiserScoped?: true;
  /** True for a family whose read-back is a log or a list that changes (asynchronous writes): every verify reads again. */
  verifyEveryTime?: true;
  /** Milliseconds a caller should wait before reading an asynchronous write's log again. */
  retryReadAfterMs?: number;
}
type Marker = {family: string; role: string; ctx: JsonObject};
type Read = CompiledRequest & {tiktokCatalogKit?: Marker};
const isId = (v: unknown): v is string => typeof v === 'string' && tiktokCatalogIdPattern.test(v);
/**
 * The IDs every catalog route names, checked before the family's own values. A request that names no Business Center has it found
 * when it is prepared (r25-tiktok-bc-auto; an inspect sends nothing, so it cannot find it), and one that reaches the scope check
 * without it is refused there; a bc_id that is given must be one.
 */
export function checkIds(b: JsonObject, code: string, catalog = true): void {
  if (b.bc_id !== undefined && !isId(b.bc_id)) invalid(code, 'bc_id', 'bc_id must be the Business Center ID.');
  if (catalog && !isId(b.catalog_id))
    invalid(code, 'catalog_id', 'catalog_id must be the catalog ID from /catalog/get/.');
}

/** The declaration of a spec's family: its module passes it to defineFamily. */
export function catalogFamily(spec: Spec): FamilyDeclaration {
  const route = (p: CompiledRequest): Route | undefined =>
    p.gateway === gateway && p.method === 'POST' && !p.specialTransport && Object.hasOwn(spec.routes, p.path)
      ? spec.routes[p.path]
      : undefined;
  const marker = (p: CompiledRequest): Marker | undefined => {
    const m = (p as Read).tiktokCatalogKit;
    return m?.family === spec.name ? m : undefined;
  };
  const read = (p: CompiledRequest, s: Step): Read => {
    const role = spec.roles[s.role]!;
    return stateReadOf<Read>(p, role.action, role.path, role.query(s.ctx), {
      tiktokCatalogKit: {family: spec.name, role: s.role, ctx: s.ctx},
    });
  };
  const reader = async (p: CompiledRequest, request: (p: CompiledRequest) => Promise<TransportResult>) => {
    const m = marker(p);
    if (!m) return request(p);
    // A catalog only TikTok's assignment admits is re-read first, at prepare and at execute (r25-auto-attach).
    const others = await verifyTiktokAssignment(p, request);
    const role = spec.roles[m.role]!;
    const once = (q: CompiledRequest) => request({...(q as Read), tiktokCatalogKit: undefined} as Read);
    const out = (data: JsonObject): TransportResult => ({
      status: 200,
      headers: {},
      data: others ? {...data, assigned_to_other_advertisers: others} : data,
    });
    if (!role.paged) {
      // A soft read (the overview's counts) that the provider refuses or fails is "not known", like one it does not answer; the scope refusal is not
      // raised here (it comes before the reader), so only the provider's own failure is softened.
      // Only a provider or transport failure is softened (review S3-5, r25-smartplus-catalog-3a): a refusal of AMCP's own (a scope or renewal MirrorError)
      // always stands.
      const d = role.soft
        ? okData(
            await once(p).catch(e => {
              // The shared test of a provider failure (review S3-5 of 3a): AMCP's own checks stand, and a non-MirrorError is a bug, never swallowed.
              if (!providerFailure(e)) throw e;
              return {status: 0, headers: {}, data: undefined};
            }),
          )
        : okData(await once(p));
      if (!d && role.soft) return out(role.soft);
      if (!d) unverified('TikTok did not answer the ' + m.role + ' read.');
      return out(role.project(d, m.ctx));
    }
    const rows: unknown[] = [];
    let total = 1;
    for (let page = 1; page <= total; page++) {
      if (page > 10) unverified('The ' + m.role + ' list has more pages than one review reads.');
      const d = okData(await once({...p, query: {...p.query, page}} as CompiledRequest));
      const key = role.rows ?? 'list';
      if (!d || !Array.isArray(d[key])) unverified('TikTok did not list ' + m.role + '.');
      const n = Number(obj(d.page_info) ? (d.page_info.total_page ?? 1) : 1);
      if (!Number.isInteger(n) || n < 0) unverified('TikTok returned an invalid page count.');
      if (page === 1) total = Math.max(n, 1);
      rows.push(...(d[key] as unknown[]));
    }
    return out(role.project({list: rows}, m.ctx));
  };
  const states = (s: unknown[]): JsonObject[] => s.map(x => (obj(x) ? x : {}));
  function catalogDeclaredOperation(p: CompiledRequest, state?: unknown[]): DeclaredOperation | undefined {
    const r = route(p);
    if (!r) return undefined;
    const targets = state && r.targets ? r.targets(body(p), states(state)) : [];
    return {operation: r.operation, entity: r.entity, ...(targets.length ? {targets} : {})};
  }
  return {
    name: spec.name,
    files: [spec.module, spec.tests],
    kind: p => route(p)?.kind,
    assert(p, gatewayShape) {
      const r = route(p);
      if (!r) return;
      assertNoMethodOverride(p);
      gatewayShape();
      const b = body(p);
      for (const key of Object.keys(b))
        if (!r.allowed.includes(key)) invalid(spec.code, key, '"' + key + '" is not a field of this catalog route.');
      if (b.advertiser_id !== undefined && String(b.advertiser_id) !== p.accountId)
        invalid(spec.code, 'advertiser_id', 'advertiser_id must equal the selected advertiser.');
      r.check(b, p);
    },
    ...(spec.advertiserScoped
      ? {}
      : {
          authorize: (p: CompiledRequest, c: Connection, account: string, store: Store) =>
            authorizeTiktokCatalog(p, c, account, store, q => !!route(q), spec.bcOnly),
        }),
    snapshots: p =>
      route(p)!
        .reads(body(p), p)
        .map(s => read(p, s)),
    isRead: p => p.gateway === gateway && !!marker(p),
    reader,
    validateState(p, r) {
      if (!marker(p) || r.status !== 200 || !obj(r.data)) unverified('Missing verified catalog state.');
    },
    prerequisites: (p, s) => route(p)!.prerequisites?.(body(p), states(s)),
    impact(p, s) {
      const impact = route(p)!.impact(body(p), states(s));
      return impact && {...impact, ...sharedCatalogNote(s)};
    },
    outcome(p, r) {
      const d = okData(r);
      return !!d && route(p)!.outcome(body(p), d);
    },
    verification(p, result, before) {
      const data = obj(result.data) && obj(result.data.data) ? result.data.data : {};
      return route(p)!
        .verification(body(p), data, states(before))
        .map(v => ({read: read(p, v), expected: v.expected, id: v.id}));
    },
    observed: (_r, data) => data,
    destructive: p => !!route(p)?.destructive?.(body(p)),
    operation: catalogDeclaredOperation,
    afterReadBack(p, check, verification) {
      const r = route(p),
        bound = check.consistent ? r?.bindsReceipt?.(body(p)) : undefined;
      if (!bound) return;
      const connection = verification.current(),
        by = 'verified read-back',
        binding = bindTiktokCatalog(
          verification.store,
          {userId: by},
          connection,
          {account_id: p.accountId, bc_id: body(p).bc_id, catalog_id: bound.catalog_id},
          'receipt',
        );
      auditTiktokCatalogBinding(verification.store, connection.tenantId, 'tiktok_catalog_bound', binding, by);
    },
    ...(spec.retryReadAfterMs ? {retryReadAfterMs: spec.retryReadAfterMs} : {}),
    ...(spec.verifyEveryTime ? {verifyEveryTime: true} : {}),
    exemptFromSpendTextMatch: true,
  };
}

/**
 * The lookup of a lost create by name, for the creates whose list read names each object but dates none (feeds, product
 * sets): the review froze the names the list already held (`existing`), and one object of the new name beyond them is this
 * write's. Prepare refuses a name already in use, so the frozen set never holds one.
 */
export function namedCreated(
  plan: CompiledRequest,
  read_: StateReadBuilder,
  context: CreatedLookupContext,
  o: {
    entity: string;
    list: {path: string; action: string; query: JsonObject};
    rows(data: JsonObject): unknown[];
    idKey: string;
    nameKey: string;
    name: string;
    parent: string;
    receipt(id: string): JsonObject;
  },
): CreatedLookup {
  const list = read_(o.list.path, o.list.query);
  list.action = o.list.action;
  const rowsOf = (responses: {data?: unknown}[]): JsonObject[] =>
    obj(responses[0]?.data) && obj(responses[0].data.data) ? o.rows(responses[0].data.data).filter(obj) : [];
  const whole = (responses: {data?: unknown}[]) =>
    obj(responses[0]?.data) &&
    responses[0].data.code === 0 &&
    obj(responses[0].data.data) &&
    !!o.rows(responses[0].data.data);
  const older = new Set(context.existing?.whole ? context.existing.ids : []),
    blind = context.existing !== undefined && !context.existing.whole;
  return {
    reads: [list],
    keys: [lookupKey(o.entity, o.parent, o.name)],
    existing: responses => ({ids: rowsOf(responses).map(r => String(r[o.idKey])), whole: whole(responses)}),
    match(responses) {
      const named = rowsOf(responses).filter(r => same(r[o.nameKey], o.name) && !older.has(String(r[o.idKey])));
      return {
        expected: 1,
        complete: whole(responses),
        found: !blind && named.length === 1 ? [{index: 0, id: String(named[0]![o.idKey]), name: o.name}] : [],
        undated: blind || named.length > 1 ? named.map(r => ({id: String(r[o.idKey]), name: o.name})) : [],
      };
    },
    receipt: resources => ({code: 0, message: 'OK', data: o.receipt(String(resources[0]!.id))}),
  };
}

/** The catalog a write names, read by its ID (get-catalogs, read 2026-11-29): whether it exists, its type and name. */
export const catalogRole: Role = {
  path: '/v1.3/catalog/get/',
  action: 'tiktok_catalog_get',
  query: ctx => ({bc_id: String(ctx.bc), catalog_id: String(ctx.catalog), page: 1, page_size: 10}),
  project(data, ctx) {
    if (!Array.isArray(data.list)) unverified('TikTok did not list the catalog.');
    const row = (data.list as unknown[]).filter(obj).find(r => String(r.catalog_id) === String(ctx.catalog));
    return {
      catalog: row
        ? {
            present: true,
            name: typeof row.catalog_name === 'string' ? row.catalog_name : null,
            catalog_type: typeof row.catalog_type === 'string' ? row.catalog_type : null,
          }
        : {present: false},
    };
  },
};
/** The refusal every route gives for a catalog the Business Center does not hold. */
export function requireCatalog(b: JsonObject, states: JsonObject[], index = 0): JsonObject {
  const c = obj(states[index]?.catalog) ? (states[index]!.catalog as JsonObject) : undefined;
  if (!c) unverified('Missing verified catalog state.');
  if (c.present !== true)
    fail('STATE_NOT_FOUND', 'Catalog ' + b.catalog_id + ' is not a catalog of Business Center ' + b.bc_id + '.', {
      catalog_id: b.catalog_id,
    });
  return c;
}
/** A read-back that reads the catalog again and expects it present (the migration) or absent. */
export const catalogStep = (b: JsonObject): Step => ({role: 'catalog', ctx: {bc: b.bc_id, catalog: b.catalog_id}});
