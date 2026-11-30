import type {ReviewedFamily} from './reviewed-family.js';
import type {JsonObject} from './types.js';
import {
  catalogFamily,
  catalogRole,
  checkIds,
  invalid,
  obj,
  requireCatalog,
  unverified,
  type Role,
  type Route,
} from './tiktok-catalog-kit.js';
import {tiktokCatalogIdPattern} from './tiktok-catalog-scope.js';
import {defineFamily, fail} from './family-kit.js';

/**
 * TikTok catalog event sources: bind and unbind a website pixel or a mobile app to a catalog (r25-m4b-catalogs, stage B).
 * Pages read 2026-11-29 on business-api.tiktok.com (/portal/docs/<slug>/v1.3):
 *  - bind-an-event-source-to-a-catalog: POST /v1.3/catalog/eventsource/bind/ `advertiser_id`, `bc_id`, `catalog_id` and at
 *    least one of `app_id` (a mobile application ID) and `pixel_code` (a website pixel code); both may be given. `data` is
 *    empty.
 *  - unbind-an-event-source-from-a-catalog: POST /catalog/eventsource/unbind/, the same fields; no response fields.
 *  - get-event-source-binding-info-of-a-catalog: GET /catalog/eventsource_bind/get/ `bc_id`, `catalog_id` ->
 *    `data.event_sources[]` (`event_source_name`, `app_id`, `pixel_code`).
 * A pixel code is checked against the advertiser's own pixel list (GET /pixel/list/, as the pixel family reads it): only a
 * pixel of the selected advertiser is bound. An app ID is not read (no app read is part of this contract). The read-back is
 * the binding list again.
 */
const code = 'INVALID_TIKTOK_CATALOG_EVENT_SOURCE',
  source = 'https://business-api.tiktok.com/portal/docs/';
const ctx = (b: JsonObject) => ({bc: b.bc_id, catalog: b.catalog_id});
const idOk = (v: unknown): v is string => typeof v === 'string' && tiktokCatalogIdPattern.test(v);

const roles: Record<string, Role> = {
  catalog: catalogRole,
  sources: {
    path: '/v1.3/catalog/eventsource_bind/get/',
    action: 'tiktok_catalog_eventsource_bind_get',
    query: c => ({bc_id: String(c.bc), catalog_id: String(c.catalog)}),
    project(data) {
      if (!Array.isArray(data.event_sources)) unverified('TikTok did not list the catalog’s event sources.');
      return {
        sources: (data.event_sources as unknown[])
          .filter(obj)
          .map(s => ({
            app_id: typeof s.app_id === 'string' || typeof s.app_id === 'number' ? String(s.app_id) : null,
            pixel_code: typeof s.pixel_code === 'string' ? s.pixel_code : null,
            name: typeof s.event_source_name === 'string' ? s.event_source_name : null,
          }))
          .sort(
            (a, b) =>
              (a.app_id ?? '').localeCompare(b.app_id ?? '') || (a.pixel_code ?? '').localeCompare(b.pixel_code ?? ''),
          ),
      };
    },
  },
  bound: {
    path: '/v1.3/catalog/eventsource_bind/get/',
    action: 'tiktok_catalog_eventsource_bind_get',
    query: c => ({bc_id: String(c.bc), catalog_id: String(c.catalog)}),
    project(data, c) {
      if (!Array.isArray(data.event_sources)) unverified('TikTok did not list the catalog’s event sources.');
      const rows = (data.event_sources as unknown[]).filter(obj);
      const has = (key: string, value: unknown) => rows.some(r => String(r[key]) === String(value));
      const wanted = [
        ...(c.app_id ? [has('app_id', c.app_id)] : []),
        ...(c.pixel_code ? [has('pixel_code', c.pixel_code)] : []),
      ];
      return {bound: c.any ? wanted.some(Boolean) : wanted.every(Boolean)};
    },
  },
  pixels: {
    path: '/v1.3/pixel/list/',
    action: 'tiktok_pixel_list_get',
    query: c => ({advertiser_id: String(c.account), page: 1, page_size: 20}),
    paged: true,
    rows: 'pixels',
    project(data) {
      return {
        pixel_codes: (data.list as unknown[])
          .filter(obj)
          .map(p => String(p.pixel_code))
          .sort(),
      };
    },
  },
};
function check(b: JsonObject, p: {accountId?: string}, label: string): void {
  checkIds(b, code);
  if (b.advertiser_id === undefined || String(b.advertiser_id) !== p.accountId)
    invalid(code, 'advertiser_id', 'advertiser_id must be the selected advertiser.');
  if (b.app_id === undefined && b.pixel_code === undefined)
    invalid(code, 'app_id', 'Name the app_id or the pixel_code to ' + label + '.');
  for (const key of ['app_id', 'pixel_code'])
    if (b[key] !== undefined && !idOk(b[key])) invalid(code, key, key + ' must be a plain ID.');
}
const sourcesOf = (states: JsonObject[]) => {
  const s = states[1]?.sources;
  if (!Array.isArray(s)) unverified('Missing verified event source state.');
  return s as {app_id: string | null; pixel_code: string | null; name: string | null}[];
};
const given = (b: JsonObject) => ({
  ...(b.app_id !== undefined ? {app_id: b.app_id} : {}),
  ...(b.pixel_code !== undefined ? {pixel_code: b.pixel_code} : {}),
});
const reads = (b: JsonObject, account: unknown) => [
  {role: 'catalog', ctx: ctx(b)},
  {role: 'sources', ctx: ctx(b)},
  ...(b.pixel_code !== undefined ? [{role: 'pixels', ctx: {account}}] : []),
];

function route(kind: 'bind' | 'unbind'): Route {
  const bind = kind === 'bind';
  return {
    kind,
    operation: 'update',
    entity: 'catalog event source',
    allowed: ['advertiser_id', 'bc_id', 'catalog_id', 'app_id', 'pixel_code'],
    check: (b, p) => check(b, p, bind ? 'bind' : 'unbind'),
    reads: b => reads(b, b.advertiser_id),
    prerequisites(b, states) {
      requireCatalog(b, states);
      const rows = sourcesOf(states);
      if (bind && b.pixel_code !== undefined) {
        const codes = states[2]?.pixel_codes;
        if (!Array.isArray(codes)) unverified('Missing verified pixel state.');
        if (!codes.includes(b.pixel_code))
          fail('STATE_NOT_FOUND', 'Pixel ' + b.pixel_code + ' is not a pixel of the selected advertiser.', {
            pixel_code: b.pixel_code,
          });
      }
      for (const key of ['app_id', 'pixel_code'] as const) {
        if (b[key] === undefined) continue;
        const present = rows.some(r => r[key] === b[key]);
        if (bind && present)
          fail(
            'STATE_TARGET_MISMATCH',
            key + ' ' + b[key] + ' is already bound to catalog ' + b.catalog_id + '.',
            {[key]: b[key]},
            409,
          );
        if (!bind && !present)
          fail('STATE_NOT_FOUND', key + ' ' + b[key] + ' is not bound to catalog ' + b.catalog_id + '.', {
            [key]: b[key],
          });
      }
    },
    impact: (b, states) => ({
      provider: 'tiktok',
      scope: 'catalog_event_source',
      operation: kind,
      catalog_id: b.catalog_id,
      event_source: given(b),
      bound_now: sourcesOf(states).length,
      may_affect_serving: !bind,
      effect: bind
        ? 'Binds the event source to the catalog, so catalog ads can optimise on its events.'
        : 'Unbinds the event source: catalog ads that optimise on its events lose them. It can be bound again.',
      verification: 'Reads the catalog’s event source bindings again.',
      source: source + (bind ? 'bind-an-event-source-to-a-catalog/v1.3' : 'unbind-an-event-source-from-a-catalog/v1.3'),
    }),
    outcome: () => true,
    // An unbind removes what catalog ads optimise on: allow_deletion and the owner's tier cover it, as for the other unbinds (review S3-2).
    destructive: () => !bind,
    targets: b => [{id: String(b.pixel_code ?? b.app_id)}],
    verification: b => [
      {
        role: 'bound',
        ctx: {...ctx(b), ...given(b)},
        expected: {bound: bind},
        id: 'event source ' + Object.values(given(b)).join('+'),
      },
    ],
  };
}

export const tiktokCatalogEventSourceFamily: ReviewedFamily = defineFamily(
  catalogFamily({
    name: 'tiktok_catalog_event_sources',
    module: 'src/tiktok-catalog-event-sources.ts',
    tests: ['tests/tiktok-catalog-event-sources.test.mjs'],
    code,
    roles,
    routes: {
      '/v1.3/catalog/eventsource/bind/': route('bind'),
      '/v1.3/catalog/eventsource/unbind/': route('unbind'),
    },
  }),
);
