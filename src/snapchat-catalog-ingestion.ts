import {bad, fingerprint, validate} from './workspace-core.js';
import type {JsonObject} from './types.js';
import {violationSet} from './violation-set.js';
import {catalogDestinations, catalogSourceFields} from './catalog-destinations.js';
import {catalogRequirement} from './catalog-requirements.js';
import {catalogSale} from './supplied-catalog-ingestion.js';

/**
 * Snapchat's catalog destination projection (COM-03), registered with its provider hooks (src/snapchat-adapter.ts);
 * the shared src/catalog-ingestion.ts dispatches to it by gateway, and its comparison reads with it.
 */
const gateway = 'snapchat_native_action';
/**
 * Supplied products for a read-only Snapchat comparison (COM-02 D). Snapchat changes products only through product
 * feeds, so there is no reviewed step and no draft: the projection validates the supplied rows and keeps every price as
 * the exact decimal the source wrote, in "amount CUR" form. allow_upsert has no meaning here and is ignored.
 */
export function snapchatCatalogIngestion(input: JsonObject) {
  const d = catalogDestinations[gateway]!,
    fields = catalogSourceFields(d);
  // r25-violations-waves-2b (#61): the request's rules and every product's are judged and the preview is refused once with all, each with its own
  // documented code (the comparison, the import limit, the sale price, the default). A product that no plain object of known fields is judged by
  // that alone; the length, price and sale rules read the fields the required rule held, the URL and enum rules the plain-text rule.
  const set = violationSet('INVALID_ARGUMENT', [
    'INVALID_SNAPCHAT_CATALOG_COMPARISON',
    'CATALOG_IMPORT_LIMIT',
    'INVALID_CATALOG_SALE',
  ]);
  set.rule('catalog_id', () => {
    if (typeof input.catalog_id !== 'string' || !d.catalogId.test(input.catalog_id))
      bad(
        'Choose an exact Snapchat product catalog ID and selected Snapchat ad account.',
        'INVALID_SNAPCHAT_CATALOG_COMPARISON',
      );
  });
  const listed = set.rule('products', () => {
    if (!Array.isArray(input.products) || !input.products.length || input.products.length > 50)
      bad('Import 1–50 products per reviewed plan.', 'CATALOG_IMPORT_LIMIT');
  });
  set.rule('allow_upsert', () => {
    if (input.allow_upsert !== undefined && typeof input.allow_upsert !== 'boolean')
      bad('Explicitly choose whether existing retailer IDs may be updated.');
  });
  set.rule('retire_retailer_ids', () => {
    if (['retire_retailer_ids', 'retire_availability'].some(k => catalogRequirement(input, k) !== undefined))
      bad(
        'Snapchat products change only through product feeds; retire them in the feed.',
        'INVALID_SNAPCHAT_CATALOG_COMPARISON',
      );
  });
  const seen = new Set<string>(),
    products: JsonObject[] = [];
  if (listed)
    (input.products as JsonObject[]).forEach((p: JsonObject, i: number) => {
      const at = 'products[' + i + ']';
      if (!set.rule(at, () => validate(p, fields, 16384, 'product field'))) return;
      const plain = set.rule(at, () => {
        if (Object.values(p).some(v => typeof v !== 'string' || /[\x00-\x1f\x7f]/.test(v)))
          bad('Product fields must be plain text without control characters.');
      });
      let required = true;
      for (const key of d.sourceFields.required)
        required =
          set.rule(at + '.' + key, () => {
            if (typeof p[key] !== 'string' || !(p[key] as string).trim())
              bad('Product ' + (i + 1) + ' requires ' + key + '.');
          }) && required;
      if (required)
        set.rule(at + '.retailer_id', () => {
          const id = p.retailer_id as string,
            known = seen.has(id);
          seen.add(id);
          if (id.length > 100 || (p.name as string).length > 500 || known)
            bad('Product retailer IDs must be unique and at most 100 characters; names at most 500.');
        });
      // The sale rule compares the sale's currency with the product's, so it waits for a price and a currency that held.
      const priced =
        required &&
        set.rule(at + '.price', () => {
          if (!/^\d{1,12}(\.\d{1,6})?$/.test(p.price as string) || !/^[A-Z]{3}$/.test(p.currency as string))
            bad('Use an explicit currency and a nonnegative decimal price.');
        });
      if (!plain) return;
      for (const key of ['image_url', 'url'])
        set.rule(at + '.' + key, () => {
          if (!p[key]) return;
          let u: URL;
          try {
            u = new URL(p[key] as string);
          } catch {
            return bad('Product ' + key + ' must be an HTTPS URL.');
          }
          if (u.protocol !== 'https:' || u.username || u.password)
            bad('Product URLs must use HTTPS without embedded credentials.');
        });
      set.rule(at + '.availability', () => {
        if (
          p.availability &&
          !['in stock', 'out of stock', 'preorder', 'available for order', 'discontinued'].includes(
            p.availability as string,
          )
        )
          bad('Use a supported product availability.');
      });
      set.rule(at + '.condition', () => {
        if (p.condition && !['new', 'used', 'refurbished'].includes(p.condition as string))
          bad('Use new, used or refurbished condition.');
      });
      let sale = undefined as {amount: string} | undefined;
      const sold =
        priced &&
        set.rule(at + '.sale_price', () => {
          sale = catalogSale(p, i);
          if (sale && !/^\d{1,12}(\.\d{1,6})?$/.test(sale.amount))
            bad(
              'Use a nonnegative decimal sale price, optionally followed by the product currency.',
              'INVALID_CATALOG_SALE',
              {
                field: 'sale_price',
                product: i + 1,
              },
            );
        });
      if (sold) products.push({...p, ...(sale ? {sale_price: sale.amount} : {})});
    });
  set.done();
  return {
    source_hash: fingerprint(input.products),
    item_count: products.length,
    items: products.map((p: JsonObject) => ({
      retailer_id: p.retailer_id,
      name: p.name,
      native_price: p.price + ' ' + p.currency,
      ...(p.sale_price !== undefined ? {native_sale_price: p.sale_price + ' ' + p.currency} : {}),
      currency: p.currency,
      existing_item_policy: 'feed only; compared read-only',
    })),
    // The rows the comparison reads with: the supplied products, a sale price without its currency suffix.
    products,
    plan: null,
    writes: 'feed_only',
    network_requests: 0,
    destructive_deletions: 0,
    destination_limitations: [
      'Snapchat changes catalog products only through product feeds. AMCP compares supplied products read-only and saves no draft; fix differences in the feed.',
      'Feed processing can take time, so a comparison shows current catalog evidence, not the next feed result.',
    ],
    meaning:
      'Preview validates supplied product data for a read-only Snapchat comparison. Exact decimal prices are kept as written. No review, draft or provider change is created.',
  };
}
