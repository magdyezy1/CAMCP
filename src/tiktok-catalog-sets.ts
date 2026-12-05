import type {CompiledRequest, JsonObject} from './types.js';
import type {CreatedLookupContext, StateReadBuilder} from './provider-adapter.js';
import {
  body,
  catalogFamily,
  catalogRole,
  checkIds,
  invalid,
  namedCreated,
  obj,
  requireCatalog,
  same,
  unverified,
  type Role,
  type Route,
} from './tiktok-catalog-kit.js';
import {tiktokCatalogIdPattern} from './tiktok-catalog-scope.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {defineFamily, fail} from './family-kit.js';
import {violationSet} from './violation-set.js';

/**
 * TikTok product sets: create by conditions, update and delete (r25-m4b-catalogs, stage C). Pages read 2026-11-29 on
 * business-api.tiktok.com (/portal/docs/<slug>/v1.3):
 *  - create-a-product-set-by-conditions: POST /v1.3/catalog/set/create/ `bc_id`, `catalog_id`, `product_set_name` (128
 *    characters) and `conditions` { `and` | `or`: [{`field`, `operation`, `value`}] }; at most 1,024 values in all ("a
 *    timeout is likely" beyond it). The answer is `data.product_set_id`, `product_set_name` and `product_count`.
 *  - update-a-product-set: POST /catalog/set/update/ with `product_set_id` and at least a name or conditions.
 *  - delete-product-sets: POST /catalog/set/delete/ `product_set_ids` (1 to 10); the answer is `data.product_set_ids`.
 *  - product-set-operators-and-fields: the 18 operators and, per field, the operators it takes and the values some
 *    take (read for the E-commerce catalog: title, description, availability, brand, item_group_id,
 *    google_product_category, condition, age_group, color, gender, material, pattern, product_type, size, price,
 *    sale_price, the two sale price dates and custom_label_0 to 4). The tables of the hotel, flight and other catalog
 *    types were NOT read, so conditions are accepted for an E-commerce catalog (catalog_type ECOM) only.
 *  - get-product-sets: GET /catalog/set/get/ -> `data.list[]` (`product_set_id`, `product_set_name`, `product_count`).
 * Not built: the product set upload (`/catalog/set/upload/`, multipart/form-data with a CSV file body: AMCP has no file-body
 * path for this route). A delete reads the advertiser's ads first and refuses while an enabled one shows a set being deleted:
 * the Upgraded Smart+ ads (`ad_configuration.product_set_id`, Get Upgraded Smart+ Ads, read 2026-11-30) and the classic ads
 * (`product_set_id`, Get ads, read 2026-11-30); ads of other advertisers are not read. The set's `product_count` is not read
 * (the page advises return_product_count false for big sets); the read-back is the set's existence and name.
 */
const code = 'INVALID_TIKTOK_CATALOG_SET',
  source = 'https://business-api.tiktok.com/portal/docs/',
  maxValues = 1024;
const single = ['EQUAL', 'NOT_EQUAL', 'GT', 'LT', 'GTE', 'LTE'],
  lists = ['CONTAIN', 'I_CONTAIN', 'EXCLUDE', 'I_EXCLUDE'],
  strings = ['WILDCARD', 'I_WILDCARD', 'NOT_WILDCARD', 'I_NOT_WILDCARD', 'PREFIX', 'I_PREFIX'],
  allOperators = [...single, ...lists, ...strings];
const textOps = ['EQUAL', 'NOT_EQUAL', ...strings],
  listOps = [...lists, ...strings],
  enumOps = ['EQUAL', 'NOT_EQUAL'],
  numberOps = ['GT', 'GTE', 'LT', 'LTE', 'EQUAL'],
  labelOps = [...lists, ...strings, 'NOT_EQUAL'];
/** The operators of each E-commerce field, and the values an enumerated one takes (the operators page). */
const fields: Record<string, {ops: string[]; values?: string[]}> = {
  title: {ops: textOps},
  description: {ops: textOps},
  availability: {ops: enumOps, values: ['IN_STOCK', 'AVAILABLE_FOR_ORDER', 'PREORDER', 'OUT_OF_STOCK', 'DISCONTINUED']},
  brand: {ops: [...lists, ...strings, 'NOT_EQUAL']},
  item_group_id: {ops: listOps},
  google_product_category: {ops: listOps},
  condition: {ops: enumOps, values: ['NEW', 'REFURBISHED', 'USED']},
  age_group: {ops: enumOps, values: ['NEW_BORN', 'INFANT', 'TODDLER', 'KIDS', 'ADULT']},
  color: {ops: textOps},
  gender: {ops: enumOps, values: ['MALE', 'FEMALE', 'UNISEX']},
  material: {ops: textOps},
  pattern: {ops: textOps},
  product_type: {ops: listOps},
  size: {ops: textOps},
  price: {ops: numberOps},
  sale_price: {ops: numberOps},
  sale_price_effective_start_date: {ops: numberOps},
  sale_price_effective_end_date: {ops: numberOps},
  ...Object.fromEntries([0, 1, 2, 3, 4].map(i => [`custom_label_${i}`, {ops: labelOps}])),
};
const scalar = (v: unknown) => (typeof v === 'string' && v.length > 0) || (typeof v === 'number' && Number.isFinite(v));
const setId = (v: unknown): v is string => typeof v === 'string' && tiktokCatalogIdPattern.test(v);
/** Validates a conditions object; returns the number of values it carries. */
function checkConditions(c: unknown, field: string): number {
  if (!obj(c)) return invalid(code, field, 'conditions must be an object with one "and" or "or" list.');
  const keys = Object.keys(c);
  if (keys.length !== 1 || !['and', 'or'].includes(keys[0]!))
    invalid(code, field, 'conditions must hold exactly one of "and" or "or".');
  const list = c[keys[0]!];
  if (!Array.isArray(list) || !list.length)
    invalid(code, field, 'The "' + keys[0] + '" list needs at least one condition.');
  // r25-violations-waves-2b (#64): every condition's rules are judged and the conditions are refused once with all. A condition that is no
  // object is judged by that alone; the operation rules read a field that held, and the value rules a field and an operation that held; the
  // count of values is judged when every condition held.
  const set = violationSet(code);
  let values = 0,
    all = true;
  (list as unknown[]).forEach((item, i) => {
    const at = field + '.' + keys[0] + '[' + i + ']';
    if (
      !set.rule(at, () => {
        if (!obj(item)) invalid(code, at, 'Each condition must be an object.');
      })
    )
      return void (all = false);
    const o = item as JsonObject;
    let held = true;
    for (const key of Object.keys(o))
      held =
        set.rule(at + '.' + key, () => {
          if (!['field', 'operation', 'value'].includes(key))
            invalid(code, at + '.' + key, '"' + key + '" is not a condition field.');
        }) && held;
    const spec = typeof o.field === 'string' && Object.hasOwn(fields, o.field) ? fields[o.field] : undefined;
    const known = set.rule(at + '.field', () => {
      if (!spec)
        invalid(
          code,
          at + '.field',
          '"' + String(o.field) + '" is not an E-commerce filter field on TikTok’s operators page.',
        );
    });
    const operated = set.rule(at + '.operation', () => {
      if (typeof o.operation !== 'string' || !allOperators.includes(o.operation))
        invalid(
          code,
          at + '.operation',
          'operation must be one of TikTok’s operators: ' + allOperators.join(', ') + '.',
        );
    });
    const fits =
      known &&
      operated &&
      set.rule(at + '.operation', () => {
        if (!spec!.ops.includes(o.operation as string))
          invalid(code, at + '.operation', o.field + ' takes only ' + spec!.ops.join(', ') + ' (the operators page).');
      });
    if (!held || !known || !operated || !fits) return void (all = false);
    const v = o.value,
      many = Array.isArray(v),
      operation = o.operation as string;
    let valued = true;
    valued =
      set.rule(at + '.value', () => {
        if (single.includes(operation) && !scalar(v)) invalid(code, at + '.value', operation + ' takes one value.');
      }) && valued;
    valued =
      set.rule(at + '.value', () => {
        if (lists.includes(operation) && !(many && v.length > 0 && v.every(scalar)))
          invalid(code, at + '.value', operation + ' takes a list of values.');
      }) && valued;
    valued =
      set.rule(at + '.value', () => {
        if (
          strings.includes(operation) &&
          !(typeof v === 'string' && v) &&
          !(many && v.length > 0 && v.every(x => typeof x === 'string' && x))
        )
          invalid(code, at + '.value', operation + ' takes a text or a list of texts.');
      }) && valued;
    valued =
      set.rule(at + '.value', () => {
        for (const x of many ? v : [v])
          if (spec!.values && !spec!.values.includes(String(x)))
            invalid(code, at + '.value', o.field + ' takes ' + spec!.values.join(', ') + '.');
      }) && valued;
    if (!valued) return void (all = false);
    values += many ? v.length : 1;
  });
  if (all)
    set.rule(field, () => {
      if (values > maxValues)
        invalid(
          code,
          field,
          'The conditions carry ' + values + ' values; the page recommends at most ' + maxValues + '.',
        );
    });
  set.done();
  return values;
}

const roles: Record<string, Role> = {
  catalog: catalogRole,
  // r25-smartplus-catalog: the same read as `catalog`, projected with what an Upgraded Smart+ create checks beside it (get-catalogs, read 2026-12-04:
  // `catalog_conf.is_multi_country` and `bc_info.bc_id`). A role of its own, so the snapshots of this family's writes do not change.
  smart_catalog: {
    ...catalogRole,
    project(data, ctx) {
      const base = catalogRole.project(data, ctx);
      const row = (data.list as unknown[]).filter(obj).find(r => String(r.catalog_id) === String(ctx.catalog));
      const conf = row && obj(row.catalog_conf) ? row.catalog_conf : undefined,
        bc = row && obj(row.bc_info) ? row.bc_info.bc_id : undefined;
      return {
        catalog: {
          ...(base.catalog as JsonObject),
          is_multi_country: typeof conf?.is_multi_country === 'boolean' ? conf.is_multi_country : null,
          bc_id: typeof bc === 'string' || typeof bc === 'number' ? String(bc) : null,
        },
      };
    },
  },
  sets: {
    path: '/v1.3/catalog/set/get/',
    action: 'tiktok_catalog_set_get',
    query: c => ({bc_id: String(c.bc), catalog_id: String(c.catalog), return_product_count: false}),
    project(data) {
      if (!Array.isArray(data.list)) unverified('TikTok did not list the catalog’s product sets.');
      return {
        sets: (data.list as unknown[])
          .filter(obj)
          .map(r => ({
            set_id: String(r.product_set_id),
            name:
              typeof r.product_set_name === 'string' ? r.product_set_name : typeof r.name === 'string' ? r.name : null,
          }))
          .sort((a, b) => a.set_id.localeCompare(b.set_id)),
      };
    },
  },
  // The read-backs project exactly the facts a route expects.
  set: {
    path: '/v1.3/catalog/set/get/',
    action: 'tiktok_catalog_set_get',
    query: c => ({bc_id: String(c.bc), catalog_id: String(c.catalog), return_product_count: false}),
    project(data, c) {
      if (!Array.isArray(data.list)) unverified('TikTok did not list the catalog’s product sets.');
      const row = (data.list as unknown[]).filter(obj).find(r => String(r.product_set_id) === String(c.set));
      if (!row) return {set: {present: false}};
      return {
        set: {
          present: true,
          ...(c.name
            ? {name: typeof row.product_set_name === 'string' ? row.product_set_name : (row.name ?? null)}
            : {}),
        },
      };
    },
  },
  // r25-smartplus-catalog-rest (get-product-sets, read 2026-12-05): "If this field [product_set_id] is passed, the system will only return the specified
  // product set": the Smart+ ad's read of its set asks for that one, a role of its own so the product set family's own read keeps its query.
  smart_set: {
    path: '/v1.3/catalog/set/get/',
    action: 'tiktok_catalog_set_get',
    query: c => ({
      bc_id: String(c.bc),
      catalog_id: String(c.catalog),
      product_set_id: String(c.set),
      return_product_count: false,
    }),
    project(data, c) {
      if (!Array.isArray(data.list)) unverified('TikTok did not list the catalog’s product sets.');
      const row = (data.list as unknown[]).filter(obj).find(r => String(r.product_set_id) === String(c.set));
      return {set: {present: !!row}};
    },
  },
  // r25-smartplus-catalog-rest (get-the-overview-of-a-catalog, read 2026-12-05): the numbers of products by audit status. It informs a review (the
  // counts the catalog formats ask for), so an answer TikTok does not give is "not known", never a refusal.
  overview: {
    path: '/v1.3/catalog/overview/',
    action: 'tiktok_catalog_overview_get',
    query: c => ({bc_id: String(c.bc), catalog_id: String(c.catalog)}),
    // The counts move by themselves and the read may fail at execute, so they live under one key the TikTok review table drops by name
    // (`catalog_counts_read_now`, src/tiktok-adapter.ts): the review shows them and a rule reads them, but they never decide STATE_CHANGED (review S1-1).
    soft: {catalog_counts_read_now: {known: false}},
    project(data) {
      const count = (v: unknown) => {
        const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
        return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null;
      };
      const approved = count(data.approved);
      return {
        catalog_counts_read_now: {
          known: approved !== null,
          approved,
          rejected: count(data.rejected),
          processing: count(data.processing),
        },
      };
    },
  },
  // The advertiser's Upgraded Smart+ ads: a catalog ad names its product set in `ad_configuration.product_set_id` (the Get Upgraded Smart+ Ads
  // page, read 2026-11-30), so an enabled one that names a set about to be deleted is found here (review S2-3).
  smart_ads: {
    path: '/v1.3/smart_plus/ad/get/',
    action: 'tiktok_smart_plus_ad_get',
    query: c => ({advertiser_id: String(c.account), page: 1, page_size: 100}),
    paged: true,
    project(data) {
      return {
        enabled_ads: (data.list as unknown[])
          .filter(obj)
          .filter(
            a =>
              a.operation_status === 'ENABLE' &&
              obj(a.ad_configuration) &&
              a.ad_configuration.product_set_id !== undefined,
          )
          .map(a => ({
            ad_id: String(a.smart_plus_ad_id),
            name: typeof a.ad_name === 'string' ? a.ad_name : null,
            product_set_id: String((a.ad_configuration as JsonObject).product_set_id),
          }))
          .sort((x, y) => x.ad_id.localeCompare(y.ad_id)),
      };
    },
  },
  // The classic ads: the Get ads page (read 2026-11-30) returns `product_set_id` for an ad that shows a product set (re-check R5).
  classic_ads: {
    path: '/v1.3/ad/get/',
    action: 'tiktok_ad_get',
    query: c => ({advertiser_id: String(c.account), page: 1, page_size: 100}),
    paged: true,
    project(data) {
      const setOf = (a: JsonObject) =>
        a.product_set_id ?? (obj(a.ad_configuration) ? a.ad_configuration.product_set_id : undefined);
      return {
        enabled_classic_ads: (data.list as unknown[])
          .filter(obj)
          .filter(a => a.operation_status === 'ENABLE' && setOf(a) !== undefined && setOf(a) !== '')
          .map(a => ({
            ad_id: String(a.ad_id),
            name: typeof a.ad_name === 'string' ? a.ad_name : null,
            product_set_id: String(setOf(a)),
          }))
          .sort((x, y) => x.ad_id.localeCompare(y.ad_id)),
      };
    },
  },
  gone: {
    path: '/v1.3/catalog/set/get/',
    action: 'tiktok_catalog_set_get',
    query: c => ({bc_id: String(c.bc), catalog_id: String(c.catalog), return_product_count: false}),
    project(data, c) {
      if (!Array.isArray(data.list)) unverified('TikTok did not list the catalog’s product sets.');
      const present = new Set((data.list as unknown[]).filter(obj).map(r => String(r.product_set_id)));
      return {still_present: (c.ids as string[]).filter(id => present.has(id)).sort()};
    },
  },
};
const ctx = (b: JsonObject) => ({bc: b.bc_id, catalog: b.catalog_id});
const setsOf = (states: JsonObject[]): {set_id: string; name: string | null}[] => {
  const s = states[1]?.sets;
  if (!Array.isArray(s)) unverified('Missing verified product set state.');
  return s as {set_id: string; name: string | null}[];
};
function ecom(b: JsonObject, states: JsonObject[]): void {
  const c = requireCatalog(b, states);
  if (c.catalog_type !== 'ECOM')
    invalid(
      code,
      'catalog_id',
      'Conditions are built for E-commerce catalogs (ECOM): TikTok’s operators page was read for those fields only, and catalog ' +
        b.catalog_id +
        ' is ' +
        String(c.catalog_type) +
        '.',
    );
}
const baseReads = (b: JsonObject) => [
  {role: 'catalog', ctx: ctx(b)},
  {role: 'sets', ctx: ctx(b)},
];

const routes: Record<string, Route> = {
  '/v1.3/catalog/set/create/': {
    kind: 'create',
    operation: 'create',
    entity: 'product set',
    allowed: ['bc_id', 'catalog_id', 'product_set_name', 'conditions'],
    check(b) {
      checkIds(b, code);
      if (typeof b.product_set_name !== 'string' || !b.product_set_name.trim() || b.product_set_name.length > 128)
        invalid(code, 'product_set_name', 'product_set_name must be 1 to 128 characters.');
      checkConditions(b.conditions, 'conditions');
    },
    reads: baseReads,
    prerequisites(b, states) {
      ecom(b, states);
      const taken = setsOf(states).find(s => same(s.name, b.product_set_name));
      if (taken)
        fail(
          'CONFIGURATION_EXISTS',
          'The catalog already has a product set named "' + taken.name + '" (' + taken.set_id + ').',
          {
            product_set_id: taken.set_id,
          },
        );
    },
    impact: (b, states) => ({
      provider: 'tiktok',
      scope: 'product_set',
      operation: 'create',
      catalog_id: b.catalog_id,
      product_set_name: b.product_set_name,
      conditions: b.conditions,
      existing_sets: setsOf(states).length,
      may_affect_serving: false,
      effect:
        'Creates a product set that holds the catalog’s products matching the conditions. TikTok answers with the set and its product count.',
      verification: 'Reads the catalog’s product sets again and expects the new set with this name.',
      source: source + 'create-a-product-set-by-conditions/v1.3',
    }),
    outcome: (_b, d) => setId(d.product_set_id),
    verification: (b, receipt) => [
      {
        role: 'set',
        ctx: {...ctx(b), set: receipt.product_set_id, name: true},
        expected: {set: {present: true, name: b.product_set_name}},
        id: 'product set ' + receipt.product_set_id,
      },
    ],
  },
  '/v1.3/catalog/set/update/': {
    kind: 'update',
    operation: 'update',
    entity: 'product set',
    allowed: ['bc_id', 'catalog_id', 'product_set_id', 'product_set_name', 'conditions'],
    check(b) {
      checkIds(b, code);
      if (!setId(b.product_set_id)) invalid(code, 'product_set_id', 'product_set_id must be the product set ID.');
      if (b.product_set_name === undefined && b.conditions === undefined)
        invalid(code, 'product_set_name', 'Pass at least product_set_name or conditions (TikTok’s page).');
      if (
        b.product_set_name !== undefined &&
        (typeof b.product_set_name !== 'string' || !b.product_set_name.trim() || b.product_set_name.length > 128)
      )
        invalid(code, 'product_set_name', 'product_set_name must be 1 to 128 characters.');
      if (b.conditions !== undefined) checkConditions(b.conditions, 'conditions');
    },
    reads: baseReads,
    prerequisites(b, states) {
      if (b.conditions !== undefined) ecom(b, states);
      else requireCatalog(b, states);
      const sets = setsOf(states);
      if (!sets.some(s => s.set_id === b.product_set_id))
        fail(
          'STATE_NOT_FOUND',
          'Product set ' + b.product_set_id + ' is not a product set of catalog ' + b.catalog_id + '.',
          {
            product_set_id: b.product_set_id,
          },
        );
      const clash = sets.find(s => s.set_id !== b.product_set_id && same(s.name, b.product_set_name));
      if (clash)
        fail(
          'CONFIGURATION_EXISTS',
          'Another product set is already named "' + clash.name + '" (' + clash.set_id + ').',
          {},
        );
    },
    impact: (b, states) => ({
      provider: 'tiktok',
      scope: 'product_set',
      operation: 'update',
      catalog_id: b.catalog_id,
      product_set: setsOf(states).find(s => s.set_id === b.product_set_id) ?? null,
      new_name: b.product_set_name ?? null,
      new_conditions: b.conditions ?? null,
      may_affect_serving: b.conditions !== undefined,
      effect:
        b.conditions === undefined
          ? 'Renames the product set.'
          : 'Replaces the set’s conditions: the products in the set change, and so do the ads that show it.',
      verification: 'Reads the product set again and expects it to exist, with the new name when one is given.',
      source: source + 'update-a-product-set/v1.3',
    }),
    outcome: (b, d) => String(d.product_set_id) === b.product_set_id,
    verification: b => [
      {
        role: 'set',
        ctx: {...ctx(b), set: b.product_set_id, name: b.product_set_name !== undefined},
        expected: {set: {present: true, ...(b.product_set_name !== undefined ? {name: b.product_set_name} : {})}},
        id: 'product set ' + b.product_set_id,
      },
    ],
  },
  '/v1.3/catalog/set/delete/': {
    kind: 'delete',
    operation: 'delete',
    entity: 'product set',
    allowed: ['bc_id', 'catalog_id', 'product_set_ids'],
    check(b) {
      checkIds(b, code);
      const l = b.product_set_ids;
      if (!Array.isArray(l) || !l.length || l.length > 10 || !l.every(setId) || new Set(l).size !== l.length)
        invalid(code, 'product_set_ids', 'product_set_ids must list 1 to 10 unique product set IDs.');
    },
    reads: (b, p) => [
      ...baseReads(b),
      {role: 'smart_ads', ctx: {account: p.accountId}},
      {role: 'classic_ads', ctx: {account: p.accountId}},
    ],
    prerequisites(b, states) {
      requireCatalog(b, states);
      const have = setsOf(states).map(s => s.set_id),
        gone = (b.product_set_ids as string[]).filter(id => !have.includes(id));
      if (gone.length)
        fail('STATE_NOT_FOUND', 'Not product sets of catalog ' + b.catalog_id + ': ' + gone.join(', ') + '.', {
          product_set_ids: gone,
        });
      const ads = states[2]?.enabled_ads;
      if (!Array.isArray(ads)) unverified('Missing verified Smart+ ad state.');
      const classic = states[3]?.enabled_classic_ads;
      if (!Array.isArray(classic)) unverified('Missing verified classic ad state.');
      const using = [...(ads as JsonObject[]), ...(classic as JsonObject[])].filter(a =>
        (b.product_set_ids as string[]).includes(String(a.product_set_id)),
      );
      if (using.length)
        fail(
          'STATE_TARGET_MISMATCH',
          'An enabled ad shows a product set that would be deleted: ' +
            using.map(a => a.ad_id + ' (set ' + a.product_set_id + ')').join(', ') +
            '. Pause or change it first.',
          {ad_ids: using.map(a => a.ad_id), product_set_ids: [...new Set(using.map(a => a.product_set_id))]},
          409,
        );
    },
    impact: (b, states) => ({
      provider: 'tiktok',
      scope: 'product_set',
      operation: 'delete',
      catalog_id: b.catalog_id,
      product_sets: (b.product_set_ids as string[]).map(
        id => setsOf(states).find(s => s.set_id === id) ?? {set_id: id},
      ),
      may_affect_serving: true,
      effect:
        'Deletes the product sets; their products stay in the catalog. No enabled ad of this advertiser, Upgraded Smart+ or classic, shows these sets (both ad lists read first); ads of other advertisers are not read. A deletion cannot be undone.',
      verification: 'Reads the catalog’s product sets again and expects them gone.',
      source: source + 'delete-product-sets/v1.3',
    }),
    outcome: (b, d) =>
      Array.isArray(d.product_set_ids) &&
      [...(d.product_set_ids as unknown[]).map(String)].sort().join() ===
        [...(b.product_set_ids as string[])].sort().join(),
    verification: b => [
      {
        role: 'gone',
        ctx: {...ctx(b), ids: b.product_set_ids},
        expected: {still_present: []},
        id: 'product sets ' + (b.product_set_ids as string[]).join(','),
      },
    ],
    destructive: () => true,
    targets: (b, states) =>
      (b.product_set_ids as string[]).map(id => {
        const s = setsOf(states).find(x => x.set_id === id);
        return {id, ...(s?.name ? {name: s.name} : {})};
      }),
  },
};

/**
 * The reads an Upgraded Smart+ create makes of the catalog and the product set it names (r25-smartplus-catalog): the catalog read and the product set read
 * of this family, built from the same roles and marked as this family's own (`tiktokCatalogKit`), so that its reader, its projection and the re-read of
 * a provider assignment apply to them at prepare and at execute, and the scope check admits them only for a catalog bound to the advertiser.
 */
export function tiktokCatalogReadSpecs(bc: string, catalog: string, set?: string, overview = false) {
  const spec = (key: 'smart_catalog' | 'smart_set' | 'overview', ctx: JsonObject) => ({
    path: roles[key]!.path,
    action: roles[key]!.action,
    query: roles[key]!.query(ctx),
    kit: {family: 'tiktok_catalog_sets', role: key, ctx} as JsonObject,
  });
  return [
    spec('smart_catalog', {bc, catalog}),
    ...(set !== undefined ? [spec('smart_set', {bc, catalog, set})] : []),
    ...(overview ? [spec('overview', {bc, catalog})] : []),
  ];
}
/** The product set read of a catalog (the set list, `/catalog/set/get/`): the same list role the product set family reads. */
export const tiktokCatalogSetListRead = (bc: string, catalog: string) => ({
  path: roles.sets!.path,
  action: roles.sets!.action,
  query: roles.sets!.query({bc, catalog}),
});

/** A lost set create is looked up in the catalog's set list by name (the list dates no set). */
export function tiktokSetCreated(plan: CompiledRequest, read_: StateReadBuilder, context: CreatedLookupContext) {
  const b = body(plan);
  if (plan.path !== '/v1.3/catalog/set/create/' || typeof b.product_set_name !== 'string') return undefined;
  if (typeof b.bc_id !== 'string' || typeof b.catalog_id !== 'string') return undefined;
  return namedCreated(plan, read_, context, {
    entity: 'product_set',
    list: {
      path: '/v1.3/catalog/set/get/',
      action: 'tiktok_catalog_set_get',
      query: {bc_id: b.bc_id, catalog_id: b.catalog_id, return_product_count: false},
    },
    rows: d =>
      Array.isArray(d.list) ? d.list.map(r => (obj(r) ? {...r, name: r.product_set_name ?? r.name} : r)) : [],
    idKey: 'product_set_id',
    nameKey: 'name',
    name: b.product_set_name.trim(),
    parent: b.catalog_id,
    receipt: id => ({product_set_id: id}),
  });
}

export const tiktokCatalogSetFamily: ReviewedFamily = defineFamily(
  catalogFamily({
    name: 'tiktok_catalog_sets',
    module: 'src/tiktok-catalog-sets.ts',
    tests: ['tests/tiktok-catalog-sets.test.mjs'],
    code,
    roles,
    routes,
  }),
);
