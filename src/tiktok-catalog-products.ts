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
import {violationSet} from './violation-set.js';
import {sha256, stable} from './security.js';

/**
 * TikTok catalog products: upload (JSON), update (JSON), file upload (CSV by URL) and removal (r25-m4b-catalogs, stage D).
 * Pages read 2026-11-29 on business-api.tiktok.com (/portal/docs/<slug>/v1.3):
 *  - upload-products-via-a-json-schema: POST /v1.3/catalog/product/upload/ `bc_id`, `catalog_id`, optional `feed_id` and
 *    `products` (E-commerce: "Max size: 5,000"; `sku_id` unique, 100 characters; `title`, `description`, `availability`
 *    (IN_STOCK, AVAILABLE_FOR_ORDER, PREORDER, OUT_OF_STOCK, DISCONTINUED), `brand`, `image_url` required). The page lists
 *    the product fields of ten catalog types; the answer is `data.feed_log_id`.
 *  - update-products: POST /catalog/product/update/, the same fields, only the id required, "Max size: 5,000"; the answer
 *    is `data.feed_log_id`.
 *  - upload-products-via-a-file-url: POST /catalog/product/file/ `feed_id` (required for a country feed), `file_url` (a CSV,
 *    under 20 million lines) and `update_mode` (INCREMENTAL default, or OVERWRITE: "Any existing products that are not in
 *    your new data feed will be removed"); the answer is `data.feed_log_id`.
 *  - remove-products: POST /catalog/product/delete/ with one list of the catalog type's IDs (`sku_ids` 1,000, `hotel_ids`
 *    1,000, `flight_ids` 1,000, `destination_ids` 1,000, `vehicle_ids` 1,000, `series_ids` 1,000, `item_ids` 10,000,
 *    `listing_ids` 10,000) and an optional `feed_id`; the answer is `data.feed_log_id`.
 *  - get-the-product-handling-log: GET /catalog/product/log/ `feed_log_id` -> `data.product_feed_log.process_status`
 *    (WAITING, PROCESSING, SUCCESS, FAILED) and the add, update, delete, error and warning counts.
 * Every write is asynchronous: its outcome is the handling log, read again by the check read (Q2). The review's impact keeps the IDs
 * and a digest of the products, not their fields; the audit rows still hold the request itself, with its signature parameters redacted (review S3-6, left open). Product fields are the page's: the product
 * object may carry only the field names TikTok's pages list, and one identifier. Left out (names not read on a page, or
 * not documented): the generic and online-to-offline catalogs' product fields, and the flight identifier of an upload.
 * The 5,000 limit is the page's E-commerce figure, applied to every type as the only documented number.
 */
const code = 'INVALID_TIKTOK_CATALOG_PRODUCT',
  source = 'https://business-api.tiktok.com/portal/docs/',
  maxProducts = 5000;
/** The identifier of each product type whose upload fields the pages list. */
const idKeys = ['sku_id', 'hotel_id', 'destination_id', 'media_title_id', 'vehicle_id', 'series_id'];
/** Product fields TikTok's pages list (the captured field list of both routes, read against the pages on 2026-11-29). */
const productKeys = new Set(
  (
    'sku_id,title,availability,brand,image_url,additional_image_urls,video_url,item_group_id,google_product_category,' +
    'global_trade_item_number,manufacturer_part_number,product_detail,condition,age_group,color,gender,material,pattern,' +
    'product_category,shipping,shipping_weight,size,tax,price_info,price,currency,sale_price,sale_price_effective_date,' +
    'landing_page,landing_page_url,ios_url,ios_app_store_id,ios_app_name,iphone_app_store_id,iphone_app_name,' +
    'ipad_app_store_id,ipad_app_name,android_url,android_package,android_app_name,extra_info,custom_label_0,custom_label_1,' +
    'custom_label_2,custom_label_3,custom_label_4,hotel_id,name,hotel_category,hotel_retailer_id,address,secondary_address,' +
    'tertiary_address,city,region,country,neighborhood,postal_code,latitude,longitude,margin_level,loyalty_program,' +
    'guest_ratings,rating_system,max_score,score,number_of_reviewers,star_rating,room_type,priority,internal_label_0,' +
    'internal_label_1,origin_airport,destination_airport,origin_city,destination_city,cabin_class,airline_company,' +
    'destination_id,destination_name,types,media_title_id,genres,qid,vehicle_id,offer_type,term_length,' +
    'offer_term_qualifier,amount_price,amount_percentage,amount_qualifier,downpayment,downpayment_qualifier,' +
    'offer_disclaimer,offer_disclaimer_url,emission_disclaimer,emission_disclaimer_url,emission_overlay_disclaimer,' +
    'emission_image_link,state_of_vehicle,vehicle_type,make,model,trim,year,vin,mileage,value,unit,body_style,' +
    'exterior_color,interior_color,transmission,drivetrain,fuel_type,dealer,dealer_id,dealer_name,dealer_phone,' +
    'stock_number,date_first_on_lot,days_on_lot,series_id,series_name,target_config,region_code,recharge,type,' +
    'purchase_unit,cost,company_type,copyright_holder_name,app_id,minis_id,total_episodes,initial_paid_episodes,' +
    'per_episode_duration,spoken_language,subtitle_language,production_type,target_audience,characters,' +
    'historical_context,actors,description'
  ).split(','),
);
/** The delete route's ID lists and their page limits. */
const deleteLists: Record<string, number> = {
  sku_ids: 1000,
  hotel_ids: 1000,
  flight_ids: 1000,
  destination_ids: 1000,
  vehicle_ids: 1000,
  series_ids: 1000,
  item_ids: 10000,
  listing_ids: 10000,
};
const availability = ['IN_STOCK', 'AVAILABLE_FOR_ORDER', 'PREORDER', 'OUT_OF_STOCK', 'DISCONTINUED'];
const logId = (v: unknown): v is string => typeof v === 'string' && tiktokCatalogIdPattern.test(v);
const clean = (v: unknown): boolean =>
  typeof v === 'string'
    ? !/[\u0000-\u001f\u007f]/.test(v)
    : Array.isArray(v)
      ? v.every(clean)
      : obj(v)
        ? Object.values(v).every(clean)
        : v === null || typeof v === 'number' || typeof v === 'boolean';
const ctx = (b: JsonObject) => ({bc: b.bc_id, catalog: b.catalog_id});

const roles: Record<string, Role> = {
  catalog: catalogRole,
  // The E-commerce products named by SKU: which of them the catalog already holds.
  named: {
    path: '/v1.3/catalog/product/get/',
    action: 'tiktok_catalog_product_get',
    query: c => ({
      bc_id: String(c.bc),
      catalog_id: String(c.catalog),
      sku_ids: c.ids as string[],
      page: 1,
      page_size: 100,
    }),
    project(data) {
      if (!Array.isArray(data.list)) unverified('TikTok did not list the named products.');
      return {
        named: (data.list as unknown[])
          .filter(obj)
          .map(r => String(r.sku_id))
          .sort(),
      };
    },
  },
  log: {
    path: '/v1.3/catalog/product/log/',
    action: 'tiktok_catalog_product_log_get',
    query: c => ({bc_id: String(c.bc), catalog_id: String(c.catalog), feed_log_id: String(c.log)}),
    project(data) {
      const l = data.product_feed_log;
      if (!obj(l) || typeof l.process_status !== 'string')
        unverified('TikTok did not return the product handling log.');
      return {
        log: {process_status: l.process_status, error_count: typeof l.error_count === 'number' ? l.error_count : null},
      };
    },
  },
};
const logStep = (b: JsonObject, receipt: JsonObject) => ({
  role: 'log',
  ctx: {...ctx(b), log: receipt.feed_log_id},
  expected: {log: {process_status: 'SUCCESS', error_count: 0}},
  id: 'product handling ' + receipt.feed_log_id,
});
function checkProducts(b: JsonObject, requireAll: boolean): string[] {
  // r25-violations-waves-2b (#65): every rule of the request and of each product is judged and the write is refused once with all. A product
  // that is no object is judged by that alone; the identifier rules read the one identifier a product has, and the duplicate rule runs when every
  // product held.
  const set = violationSet(code);
  set.rule('request', () => checkIds(b, code));
  set.rule('feed_id', () => {
    if (b.feed_id !== undefined && !logId(b.feed_id)) invalid(code, 'feed_id', 'feed_id must be a feed ID.');
  });
  const list = b.products;
  if (
    !set.rule('products', () => {
      if (!Array.isArray(list) || !list.length || list.length > maxProducts)
        invalid(code, 'products', 'products must list 1 to ' + maxProducts + ' products.');
    })
  ) {
    set.done();
    return [];
  }
  const ids: string[] = [];
  let all = true;
  (list as unknown[]).forEach((p, i) => {
    const at = 'products[' + i + ']';
    if (
      !set.rule(at, () => {
        if (!obj(p)) invalid(code, at, 'Each product must be an object.');
      })
    )
      return void (all = false);
    const o = p as JsonObject;
    for (const key of Object.keys(o))
      all =
        set.rule(at + '.' + key, () => {
          if (!productKeys.has(key))
            invalid(code, at + '.' + key, '"' + key + '" is not a product field TikTok’s pages list.');
        }) && all;
    const given = idKeys.filter(k => o[k] !== undefined);
    const one = set.rule(at, () => {
      if (given.length !== 1)
        invalid(code, at, 'Each product needs exactly one identifier of ' + idKeys.join(', ') + '.');
    });
    if (one) {
      const id = o[given[0]!];
      if (
        set.rule(at + '.' + given[0], () => {
          if (typeof id !== 'string' || !id.trim() || id.length > 100)
            invalid(code, at + '.' + given[0], 'The identifier must be a text of 1 to 100 characters.');
        })
      )
        ids.push(given[0] + ':' + id);
      else all = false;
    } else all = false;
    all =
      set.rule(at, () => {
        if (!clean(o)) invalid(code, at, 'A product field holds a control character or an unsupported value.');
      }) && all;
    all =
      set.rule(at + '.availability', () => {
        if (o.availability !== undefined && !availability.includes(o.availability as string))
          invalid(code, at + '.availability', 'availability must be ' + availability.join(', ') + '.');
      }) && all;
    if (one && requireAll && given[0] === 'sku_id')
      for (const need of ['title', 'description', 'availability', 'brand', 'image_url'])
        set.rule(at + '.' + need, () => {
          if (o[need] === undefined)
            invalid(code, at + '.' + need, need + ' is required for a new E-commerce product.');
        });
  });
  if (all)
    set.rule('products', () => {
      if (new Set(ids).size !== ids.length)
        invalid(code, 'products', 'Duplicate product identifiers are not supported.');
    });
  set.done();
  return ids;
}
const skus = (ids: string[]) => ids.filter(i => i.startsWith('sku_id:')).map(i => i.slice(7));
const summary = (b: JsonObject, ids: string[]) => ({
  count: ids.length,
  identifiers: ids.slice(0, 20),
  more: Math.max(ids.length - 20, 0),
  digest: sha256(stable(b.products)),
  note: 'The impact keeps the identifiers and a digest of the products, not their fields; the exact request below holds them.',
});
const readsFor = (b: JsonObject, ids: string[]) => [
  {role: 'catalog', ctx: ctx(b)},
  ...(skus(ids).length && skus(ids).length <= 100 ? [{role: 'named', ctx: {...ctx(b), ids: skus(ids)}}] : []),
];
const namedOf = (states: JsonObject[]) =>
  Array.isArray(states[1]?.named) ? (states[1]!.named as string[]) : undefined;
const feedLog = (_b: JsonObject, d: JsonObject) => logId(d.feed_log_id);
const idsOfBody = (b: JsonObject): string[] =>
  Array.isArray(b.products)
    ? (b.products as unknown[]).filter(obj).map(p => {
        const k = idKeys.find(x => p[x] !== undefined) ?? '';
        return k + ':' + String(p[k]);
      })
    : [];

const routes: Record<string, Route> = {
  '/v1.3/catalog/product/upload/': {
    kind: 'upload',
    operation: 'update',
    entity: 'catalog products',
    allowed: ['bc_id', 'catalog_id', 'feed_id', 'products'],
    check: b => void checkProducts(b, true),
    reads: b => readsFor(b, idsOfBody(b)),
    prerequisites: (b, states) => void requireCatalog(b, states),
    impact(b, states) {
      const ids = idsOfBody(b),
        named = namedOf(states);
      return {
        provider: 'tiktok',
        scope: 'catalog_products',
        operation: 'upload',
        catalog_id: b.catalog_id,
        feed_id: b.feed_id ?? null,
        products: summary(b, ids),
        already_in_catalog: named ? named.length : 'not read (more than 100 SKUs, or not E-commerce)',
        may_affect_serving: false,
        effect:
          'Adds the products to the catalog, or replaces those with the same identifier. TikTok handles the upload asynchronously.',
        verification: 'Reads the product handling log and expects it to end SUCCESS with no error.',
        source: source + 'upload-products-via-a-json-schema/v1.3',
      };
    },
    outcome: feedLog,
    verification: (b, receipt) => [logStep(b, receipt)],
  },
  '/v1.3/catalog/product/update/': {
    kind: 'update',
    operation: 'update',
    entity: 'product update',
    allowed: ['bc_id', 'catalog_id', 'feed_id', 'products'],
    check: b => void checkProducts(b, false),
    reads: b => readsFor(b, idsOfBody(b)),
    prerequisites(b, states) {
      requireCatalog(b, states);
      const named = namedOf(states),
        wanted = skus(idsOfBody(b));
      if (named && wanted.some(s => !named.includes(s)))
        fail(
          'STATE_NOT_FOUND',
          'Some of the products are not in the catalog: ' +
            wanted
              .filter(s => !named.includes(s))
              .slice(0, 10)
              .join(', ') +
            '.',
          {
            catalog_id: b.catalog_id,
          },
        );
    },
    impact(b, states) {
      const ids = idsOfBody(b),
        named = namedOf(states);
      return {
        provider: 'tiktok',
        scope: 'catalog_products',
        operation: 'update',
        catalog_id: b.catalog_id,
        products: summary(b, ids),
        already_in_catalog: named ? named.length : 'not read (more than 100 SKUs, or not E-commerce)',
        may_affect_serving: false,
        effect: 'Changes the given fields of the listed products. TikTok handles the update asynchronously.',
        verification: 'Reads the product handling log and expects it to end SUCCESS with no error.',
        source: source + 'update-products/v1.3',
      };
    },
    outcome: feedLog,
    verification: (b, receipt) => [logStep(b, receipt)],
  },
  '/v1.3/catalog/product/file/': {
    kind: 'file',
    operation: 'update',
    entity: 'catalog products',
    allowed: ['bc_id', 'catalog_id', 'feed_id', 'file_url', 'update_mode'],
    check(b) {
      checkIds(b, code);
      if (b.feed_id !== undefined && !logId(b.feed_id)) invalid(code, 'feed_id', 'feed_id must be a feed ID.');
      let url: URL | undefined;
      try {
        url = new URL(String(b.file_url));
      } catch {
        /* refused below */
      }
      if (
        typeof b.file_url !== 'string' ||
        !url ||
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password
      )
        invalid(
          code,
          'file_url',
          'file_url must be the http or https address of the CSV file, without a user name or password.',
        );
      if (b.update_mode !== undefined && !['INCREMENTAL', 'OVERWRITE'].includes(b.update_mode as string))
        invalid(code, 'update_mode', 'update_mode must be INCREMENTAL or OVERWRITE.');
    },
    reads: b => [{role: 'catalog', ctx: ctx(b)}],
    prerequisites: (b, states) => void requireCatalog(b, states),
    impact: b => ({
      provider: 'tiktok',
      scope: 'catalog_products',
      operation: 'file_upload',
      catalog_id: b.catalog_id,
      feed_id: b.feed_id ?? null,
      file_url: b.file_url,
      update_mode:
        b.update_mode === 'OVERWRITE'
          ? 'OVERWRITE: products the file lacks are removed from the catalog.'
          : 'INCREMENTAL: products are added or updated; others stay.',
      may_affect_serving: false,
      effect: 'TikTok downloads the CSV file once and changes the catalog’s products from it, asynchronously.',
      verification: 'Reads the product handling log and expects it to end SUCCESS with no error.',
      source: source + 'upload-products-via-a-file-url/v1.3',
    }),
    outcome: feedLog,
    verification: (b, receipt) => [logStep(b, receipt)],
    destructive: b => b.update_mode === 'OVERWRITE',
  },
  '/v1.3/catalog/product/delete/': {
    kind: 'delete',
    operation: 'delete',
    entity: 'catalog product',
    allowed: ['bc_id', 'catalog_id', 'feed_id', ...Object.keys(deleteLists)],
    check(b) {
      checkIds(b, code);
      if (b.feed_id !== undefined && !logId(b.feed_id)) invalid(code, 'feed_id', 'feed_id must be a feed ID.');
      const given = Object.keys(deleteLists).filter(k => b[k] !== undefined);
      if (given.length !== 1)
        invalid(code, 'products', 'Name exactly one list of IDs: ' + Object.keys(deleteLists).join(', ') + '.');
      const key = given[0]!,
        list = b[key];
      if (
        !Array.isArray(list) ||
        !list.length ||
        list.length > deleteLists[key]! ||
        !list.every(x => typeof x === 'string' && x.trim() && x.length <= 150) ||
        new Set(list).size !== list.length
      )
        invalid(code, key, key + ' must list 1 to ' + deleteLists[key] + ' unique IDs.');
    },
    reads(b) {
      const list = Array.isArray(b.sku_ids) ? (b.sku_ids as string[]) : [];
      return [
        {role: 'catalog', ctx: ctx(b)},
        ...(list.length && list.length <= 100 ? [{role: 'named', ctx: {...ctx(b), ids: list}}] : []),
      ];
    },
    prerequisites(b, states) {
      requireCatalog(b, states);
      const named = namedOf(states);
      if (named && Array.isArray(b.sku_ids)) {
        const gone = (b.sku_ids as string[]).filter(s => !named.includes(s));
        if (gone.length)
          fail('STATE_NOT_FOUND', 'These SKUs are not in the catalog: ' + gone.slice(0, 10).join(', ') + '.', {
            catalog_id: b.catalog_id,
          });
      }
    },
    impact(b, states) {
      const key = Object.keys(deleteLists).find(k => b[k] !== undefined)!,
        list = b[key] as string[];
      return {
        provider: 'tiktok',
        scope: 'catalog_products',
        operation: 'delete',
        catalog_id: b.catalog_id,
        feed_id: b.feed_id ?? null,
        id_list: key,
        count: list.length,
        identifiers: list.slice(0, 20),
        more: Math.max(list.length - 20, 0),
        existing_checked: namedOf(states)
          ? namedOf(states)!.length
          : 'not read (more than 100 SKUs, or not E-commerce)',
        may_affect_serving: false,
        effect:
          'Removes the listed products from the catalog (or from the feed named). TikTok handles it asynchronously and a deletion cannot be undone; ads that use a removed product may stop serving it.',
        verification: 'Reads the product handling log and expects it to end SUCCESS with no error.',
        source: source + 'remove-products/v1.3',
      };
    },
    outcome: feedLog,
    verification: (b, receipt) => [logStep(b, receipt)],
    destructive: () => true,
    targets(b) {
      const key = Object.keys(deleteLists).find(k => b[k] !== undefined);
      return key ? (b[key] as string[]).slice(0, 20).map(id => ({id})) : [];
    },
  },
};

export const tiktokCatalogProductFamily: ReviewedFamily = defineFamily(
  catalogFamily({
    name: 'tiktok_catalog_products',
    module: 'src/tiktok-catalog-products.ts',
    tests: ['tests/tiktok-catalog-products.test.mjs'],
    code,
    roles,
    routes,
    retryReadAfterMs: 5000,
    verifyEveryTime: true,
  }),
);
