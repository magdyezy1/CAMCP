import type {Alternative, Violation} from './violation-set.js';
import {stable} from './security.js';
import type {JsonObject} from './types.js';
import {catalogEditKeys, catalogKeyChange, catalogPairing, isCatalogAd} from './tiktok-smart-plus-catalog.js';
import {cleanUrl, trackingPartners} from './tiktok-smart-plus-creative-extras.js';

/**
 * Restating the `ad_configuration` of an Upgraded Smart+ ad from its live read (r25-restate-verbatim, theme A; owner 2026-12-02: "do not fix just
 * the issue", and 2026-12-03: the three Noir Cinema Traffic ads whose pixel AMCP refused as "impossible").
 *
 * "Update an Upgraded Smart+ Ad" (https://business-api.tiktok.com/portal/docs/update-an-upgraded-smart-ad/v1.3, read in the browser on 2026-12-03)
 * says "This endpoint supports incremental updates" and says nothing of whether the keys of `ad_configuration` are merged or replaced; it says that
 * `product_info` and `promo_info_list` are replaced in full ("Even if you want to update one field within it, you need to specify all fields").
 * So AMCP never leaves a setting to chance: the review's own read holds the ad's `ad_configuration`, and every documented setting the read returns
 * is sent back at its read value, unless the caller names a value of its own. The review shows each one as "unchanged", and the read-back compares it.
 *
 * What is NOT restated (finding 4 of the plan, "never invent a value"):
 * - a key the read does not return. AMCP sends none for it. The assumption is the page's own sentence, "incremental updates": a key left out keeps
 *   its value. It is a named constant (`omittedKeysKept`) because the lead proves it live on a DNU ad after the release; if TikTok replaces instead,
 *   the rule turns into a refusal naming the key (`unreadKeyViolation`), and nothing else changes.
 * - a key the page does not document for the update (`auto_add_rule` is one: no page of the create, update or get names it, read 2026-12-03).
 *   The ad's `ad_configuration` is then not edited here (fail closed), and the refusal names the key.
 * - what reads as not set (null, an empty text, list or object) and the `null` entries TikTok pads the enhancement list with, which are no value.
 */
// Source: "Update an Upgraded Smart+ Ad" (https://business-api.tiktok.com/portal/docs/update-an-upgraded-smart-ad/v1.3), sentence "This endpoint supports
// incremental updates", read 2026-12-03. Stated in the review as TikTok's documented behaviour; the lead proves it live on a DNU ad before any client ad is
// touched (lead, 2026-12-03), and flips this one constant if the proof fails.
export const omittedKeysKept = true;

/** The keys of `ad_configuration` the update page lists (read 2026-12-03). */
export const documentedConfigurationKeys: readonly string[] = [
  'identity_type',
  'identity_id',
  'identity_authorized_bc_id',
  'dark_post_status',
  'product_specific_type',
  'product_set_id',
  'product_ids',
  'sku_ids',
  'catalog_creative_toggle',
  'catalog_creative_info',
  'catalog_media_settings',
  'catalog_template_video_id',
  'catalog_carousel_settings',
  'creative_auto_add_toggle',
  'creative_auto_enhancement_strategy_list',
  'deeplink_utm_params',
  'end_card_cta',
  'auto_disclaimer_types',
  'utm_params',
  'product_info',
  'promo_info_list',
  'product_info_enabled',
  'call_to_action_id',
  'tracking_info',
];
/** The keys of `tracking_info` the page lists. */
export const documentedTrackingKeys: readonly string[] = [
  'viewability_postbid_partner',
  'viewability_vast_url',
  'brand_safety_postbid_partner',
  'brand_safety_vast_url',
  'impression_tracking_url',
  'click_tracking_url',
  'tracking_app_id',
  'tracking_pixel_id',
  'tracking_offline_event_set_ids',
];
/** The keys of `product_info` the page lists; the update replaces the whole object. */
export const documentedProductInfoKeys: readonly string[] = [
  'product_titles',
  'product_image_list',
  'selling_points',
  'catalog_tag_list',
  'product_card_type',
];
/** The modes of `product_info_enabled` (page, read 2026-12-03). */
export const productInfoModes: readonly string[] = ['UNSET', 'NON_CATALOG', 'CATALOG'];
const productSpecificTypes = ['ALL', 'PRODUCT_SET', 'CUSTOMIZED_PRODUCTS', 'UNSET'];
// CAROUSEL_LABEL is in the enum of create-an-upgraded-smart-ad (read 2026-12-04; r25-smartplus-catalog review S3-5).
const productCardTypes = [
  'PRODUCT_CARD',
  'PRODUCT_TILE',
  'PRODUCT_INFO_CARD',
  'PRODUCT_SHOWCASE_TILE',
  'ANCHOR',
  'CAROUSEL_LABEL',
];
const enhancements = ['TRANSLATE_AND_DUB', 'MUSIC_REFRESH', 'VIDEO_QUALITY', 'IMAGE_QUALITY', 'IMAGE_RESIZE'];

const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const strings = (v: unknown, max = 1000): v is string[] => Array.isArray(v) && v.length <= max && v.every(text);
const emoji = /\p{Extended_Pictographic}/u;
const width = (s: string) => [...s].reduce((n, c) => n + (/[぀-ヿ㐀-鿿豈-﫿가-힯]/.test(c) ? 2 : 1), 0);
/** What reads as not set: no value, an empty text, list or object. */
export const notSet = (v: unknown) =>
  v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (obj(v) && !Object.keys(v).length);
/** What a message may repeat of a key TikTok returned: a name of its own alphabet, and otherwise words that name none. */
export const keyName = (k: string) => (/^[a-z][a-z0-9_]{0,63}$/.test(k) ? k : 'a key');

/** A rule of the shape: recorded with its field, and the next rule runs. */
function rule(found: Violation[], field: string, message: string, ok: boolean): void {
  if (!ok) found.push({field, message});
}

/** The limits of "Update an Upgraded Smart+ Ad" for `product_info` (read 2026-12-03). */
export function checkProductInfo(info: unknown, at: string, found: Violation[]): void {
  if (!obj(info)) return void found.push({field: at, message: at + ' must be an object (product_info).'});
  for (const k of Object.keys(info).filter(k => !documentedProductInfoKeys.includes(k)))
    found.push({field: at + '.' + k, message: '"' + at + '.' + k + '" is not a key of product_info.'});
  const titles = info.product_titles,
    images = info.product_image_list,
    points = info.selling_points,
    tags = info.catalog_tag_list,
    cards = info.product_card_type;
  rule(
    found,
    at + '.product_titles',
    'product_titles holds at most 1 name of at most 40 characters (Chinese and Japanese count twice), without emoji.',
    titles === undefined ||
      (Array.isArray(titles) &&
        titles.length <= 1 &&
        titles.every(t => typeof t === 'string' && !emoji.test(t) && width(t) <= 40)),
  );
  rule(
    found,
    at + '.product_image_list',
    'product_image_list holds at most 10 {web_uri} images, each the image ID of a library image.',
    images === undefined ||
      (Array.isArray(images) &&
        images.length <= 10 &&
        images.every(i => obj(i) && Object.keys(i).every(k => k === 'web_uri') && text(i.web_uri))),
  );
  rule(
    found,
    at + '.selling_points',
    'selling_points holds at most 15 points of 1 to 25 characters (Chinese and Japanese count twice), without emoji.',
    points === undefined ||
      (Array.isArray(points) &&
        points.length <= 15 &&
        points.every(p => typeof p === 'string' && p !== '' && !emoji.test(p) && width(p) <= 25)),
  );
  rule(found, at + '.catalog_tag_list', 'catalog_tag_list is a list of tags.', tags === undefined || strings(tags));
  rule(
    found,
    at + '.product_card_type',
    'product_card_type is a list of ' + productCardTypes.join(', ') + '.',
    cards === undefined || (Array.isArray(cards) && cards.every(c => productCardTypes.includes(c))),
  );
}

export type EditShape = {
  /** `ad_configuration_patch`: a subset of the keys, named under that field. */
  patch?: boolean;
  /** `on`: the ad is of posts, so dark_post_status is ON or left out; `any`: ON or OFF (uploads, or an ad not yet known). */
  darkPost?: 'on' | 'any';
  /**
   * The body is the request after the review filled it from the read (`plan.readRestated`): only its structure is checked. Its caller-named keys were
   * judged at prepare, and every key that differs from the read is judged again by `changedKeyViolations` at prepare and at execute, where the read is.
   */
  restated?: boolean;
};
/**
 * The shape of an `ad_configuration` an edit sends, or that AMCP restated into it: every key the update page lists, each by its own rule. Nothing
 * here is required (the settings the caller leaves out are the ad's, restated from its read), so a body copied from a read is accepted whole.
 * Where a pixel may be set, and the CTA portfolio, are the state's (src/tiktok-smart-plus-ad-updates.ts).
 */
export function checkConfigurationEdit(ac: unknown, found: Violation[], shape: EditShape = {}): void {
  const at = shape.patch ? 'ad_configuration_patch' : 'ad_configuration',
    p = at + '.';
  if (!obj(ac) || (shape.patch && !Object.keys(ac).length))
    return void found.push({
      field: at,
      message: shape.patch
        ? 'ad_configuration_patch must be an object naming at least one key to change.'
        : 'ad_configuration must be an object.',
    });
  for (const k of Object.keys(ac).filter(k => !documentedConfigurationKeys.includes(k)))
    found.push({
      field: p + k,
      message:
        '"' + keyName(k) + '" is not a key of ad_configuration on TikTok’s page for the update (read 2026-12-03).',
    });
  if (shape.restated) {
    if (obj(ac.tracking_info))
      for (const k of Object.keys(ac.tracking_info).filter(k => !documentedTrackingKeys.includes(k)))
        found.push({
          field: p + 'tracking_info.' + k,
          message: '"tracking_info.' + keyName(k) + '" is not a key of tracking_info.',
        });
    return;
  }
  rule(
    found,
    p + 'call_to_action_id',
    'call_to_action_id must be the numeric ID of a CTA portfolio.',
    ac.call_to_action_id === undefined || numeric(ac.call_to_action_id),
  );
  rule(
    found,
    p + 'creative_auto_add_toggle',
    'Set creative_auto_add_toggle to true or false; its default depends on allowlist status.',
    ac.creative_auto_add_toggle === undefined || typeof ac.creative_auto_add_toggle === 'boolean',
  );
  const e = ac.creative_auto_enhancement_strategy_list;
  rule(
    found,
    p + 'creative_auto_enhancement_strategy_list',
    'Set creative_auto_enhancement_strategy_list to a list, possibly empty, of ' +
      enhancements.join(', ') +
      '; its default depends on allowlist status.',
    e === undefined || (Array.isArray(e) && e.every(v => enhancements.includes(v)) && new Set(e).size === e.length),
  );
  rule(
    found,
    p + 'product_info_enabled',
    'Set product_info_enabled to ' + productInfoModes.join(', ') + ' or leave it out.',
    ac.product_info_enabled === undefined || productInfoModes.includes(ac.product_info_enabled as string),
  );
  rule(
    found,
    p + 'product_specific_type',
    'Set product_specific_type to ' + productSpecificTypes.join(', ') + ' or leave it out.',
    ac.product_specific_type === undefined || productSpecificTypes.includes(ac.product_specific_type as string),
  );
  const status = ac.dark_post_status;
  rule(
    found,
    p + 'dark_post_status',
    shape.darkPost === 'any'
      ? 'Set dark_post_status to ON (ads only) or OFF (the post also appears on the identity’s profile), or leave it out.'
      : 'Set dark_post_status to ON or leave it out: OFF is valid only for an ad built from uploads (Spark Ads Push).',
    status === undefined || status === 'ON' || (shape.darkPost === 'any' && status === 'OFF'),
  );
  rule(
    found,
    p + 'catalog_creative_toggle',
    'Set catalog_creative_toggle to true or false.',
    ac.catalog_creative_toggle === undefined || typeof ac.catalog_creative_toggle === 'boolean',
  );
  // The catalog, identity and end card keys (product_set_id, product_ids, sku_ids, catalog_*, identity_*, end_card_cta,
  // auto_disclaimer_types) are listed by the page and restated verbatim from a read; their value rules are TikTok's, which answers for them, so
  // AMCP types none of them: a value the read returned must never be refused for a type AMCP guessed.
  for (const k of ['utm_params', 'deeplink_utm_params']) {
    const u = ac[k];
    rule(
      found,
      p + k,
      k + ' holds 1-14 {key,value} pairs (keys up to 100 characters, values up to 600).',
      u === undefined ||
        (Array.isArray(u) &&
          u.length > 0 &&
          u.length <= 14 &&
          u.every(
            q =>
              obj(q) &&
              Object.keys(q).every(x => x === 'key' || x === 'value') &&
              text(q.key) &&
              [...q.key].length <= 100 &&
              typeof q.value === 'string' &&
              [...q.value].length <= 600,
          )),
    );
  }
  if (ac.product_info !== undefined) checkProductInfo(ac.product_info, p + 'product_info', found);
  const promo = ac.promo_info_list;
  rule(
    found,
    p + 'promo_info_list',
    'promo_info_list is a list of promotions, each an object (the update replaces the whole list).',
    promo === undefined || (Array.isArray(promo) && promo.every(obj)),
  );
  if (ac.tracking_info !== undefined) {
    const t = ac.tracking_info;
    if (!obj(t)) return void found.push({field: p + 'tracking_info', message: 'tracking_info must be an object.'});
    for (const k of Object.keys(t).filter(k => !documentedTrackingKeys.includes(k)))
      found.push({
        field: p + 'tracking_info.' + k,
        message:
          '"tracking_info.' +
          keyName(k) +
          '" is not a key of tracking_info on TikTok’s page for the update (read 2026-12-03).',
      });
    rule(
      found,
      p + 'tracking_info.tracking_pixel_id',
      'tracking_pixel_id must be the numeric ID of a pixel, or "0" for none.',
      t.tracking_pixel_id === undefined || t.tracking_pixel_id === '0' || numeric(t.tracking_pixel_id),
    );
    rule(
      found,
      p + 'tracking_info.tracking_offline_event_set_ids',
      offlineSetsMessage,
      t.tracking_offline_event_set_ids === undefined || offlineSetsShape(t.tracking_offline_event_set_ids),
    );
    // The other keys are restated verbatim from a read and typed by TikTok.
  }
}
/** 1 to 50 distinct numeric offline event set IDs: the create's rule and the edit's (r25-tiktok-offline-edit, 2026-12-07; an empty list clears nothing the page documents). */
export const offlineSetsShape = (sets: unknown): boolean =>
  Array.isArray(sets) &&
  sets.length > 0 &&
  sets.length <= 50 &&
  sets.every(numeric) &&
  new Set(sets).size === sets.length;
export const offlineSetsMessage =
  'tracking_offline_event_set_ids lists 1 to 50 distinct numeric offline event set IDs.';

/** Where an ad whose ad_configuration holds a setting AMCP cannot send back can still be edited: everything that sends no ad_configuration. */
export const unreadableAlternatives: Alternative[] = [
  {
    kind: 'api_limit',
    text: 'API limit: TikTok’s page for the update lists no such setting in ad_configuration (read 2026-12-03), so AMCP cannot send it back. An edit that leaves ad_configuration out (the name, creatives, ad texts, landing page) is not affected by it.',
  },
];

/**
 * `unsent`: keys the read returns that the update page does not list (the lead's decision of 2026-12-03: TikTok's live read returns `auto_add_rule` on
 * Smart+ ads, and neither the update nor the Get page names it), by path, with their read values. While `omittedKeysKept` holds they are never sent
 * and never block the edit: TikTok keeps what an incremental update leaves out. The review lists them with their value, and the read-back compares each
 * verbatim (a change is a mismatch that names the key). When it does not hold they are violations, as before.
 */
export type Restated = {config: JsonObject; violations: Violation[]; unsent: JsonObject};
/**
 * The `ad_configuration` an edit ends with: the caller's keys, and for every other documented key the read returns, the read's value, verbatim.
 * `tracking_info` is merged key by key (a caller that names a pixel keeps the ad's other tracking settings). Pure: the same read and the same
 * body always give the same configuration, so the review and the execute that repeats it agree, and a body that already holds the restated
 * keys (the stored plan) restates to itself.
 */
export function restateConfiguration(
  current: JsonObject,
  sent: JsonObject,
  context: {ad: unknown; push: boolean},
  kept: boolean = omittedKeysKept,
): Restated {
  const config: JsonObject = {},
    unsent: JsonObject = {},
    violations: Violation[] = [];
  const cannot = (path: string, why: string) =>
    violations.push({
      field: 'ad_configuration.' + path,
      message:
        'Ad ' +
        context.ad +
        ' has ' +
        path +
        ' in its ad_configuration, ' +
        why +
        ' and an ad_configuration sent without it could clear it: this ad’s ad_configuration is not edited here.',
      kind: 'impossible',
      alternatives: unreadableAlternatives,
    });
  const unlisted =
    'and TikTok’s page for the update lists no such setting (read 2026-12-03), so AMCP cannot send it back,';
  // A key the page does not list: not sent (and no block) while TikTok keeps what an update leaves out, else a violation naming it.
  // The key is kept raw (the read-back looks it up as it is); only a message names it through `keyName`.
  const notListed = (key: string, value: unknown) => {
    if (kept) unsent[key] = value;
    else cannot(keyName(key), unlisted);
  };
  // A catalog ad whose edit changes product_specific_type does not carry the old type's keys back (r25-smartplus-catalog-3a, review S2-2): the page asks for the
  // new type's keys only, and "you don't need to input product_set_id and product_ids" with ALL. The same rule at review and at execute (the stored plan holds
  // the new type, which differs from the read's the same way).
  const switched =
    isCatalogAd(current) &&
    typeof sent.product_specific_type === 'string' &&
    sent.product_specific_type !== current.product_specific_type;
  for (const [key, value] of Object.entries(current)) {
    if (sent[key] !== undefined && key !== 'tracking_info' && key !== 'product_info') continue;
    if (switched && ['product_set_id', 'product_ids', 'sku_ids'].includes(key)) continue;
    if (!documentedConfigurationKeys.includes(key)) {
      if (!notSet(value)) notListed(key, value);
      continue;
    }
    if (key === 'creative_auto_enhancement_strategy_list') {
      // The null entries TikTok pads a UI-made ad's list with are no value.
      if (Array.isArray(value)) config[key] = value.filter(v => v !== null);
      continue;
    }
    // A catalog toggle that reads false is TikTok's default and is valid only with a catalog campaign; dark_post_status is valid only for uploads.
    if (key === 'catalog_creative_toggle' && value === false) continue;
    if (key === 'dark_post_status' && !(context.push || value === 'ON')) continue;
    if (key === 'tracking_info') {
      const info: JsonObject = {};
      if (obj(value))
        for (const [k, v] of Object.entries(value)) {
          if (!documentedTrackingKeys.includes(k)) {
            // The page's "incremental" says nothing of the keys inside tracking_info: until the live proof covers one, it blocks.
            if (!notSet(v)) cannot('tracking_info.' + keyName(k), unlisted);
          } else if (k === 'tracking_pixel_id' ? v !== undefined && v !== null && v !== '' : !notSet(v))
            info[k] = k === 'tracking_pixel_id' ? String(v) : v;
        }
      Object.assign(info, obj(sent.tracking_info) ? sent.tracking_info : {});
      if (Object.keys(info).length) config.tracking_info = info;
      continue;
    }
    if (key === 'product_info') {
      if (obj(value)) {
        for (const k of Object.keys(value).filter(k => !documentedProductInfoKeys.includes(k)))
          if (!notSet(value[k])) cannot('product_info.' + keyName(k), unlisted);
        const images = value.product_image_list;
        if (Array.isArray(images) && images.some(i => !obj(i) || Object.keys(i).some(k => k !== 'web_uri')))
          cannot('product_info.product_image_list', 'with image fields beyond the web_uri the update takes,');
      }
      // A caller's product_info is merged over the read's sub-keys: the update replaces the block in full, so AMCP sends the whole of it, and a
      // sub-key is cleared only by naming it empty.
      if (obj(sent.product_info)) config[key] = {...(obj(value) ? value : {}), ...sent.product_info};
      else if (!notSet(value)) config[key] = value;
      continue;
    }
    if (key === 'call_to_action_id') {
      if (!notSet(value)) config[key] = String(value);
      continue;
    }
    if (!notSet(value)) config[key] = value;
  }
  for (const [key, value] of Object.entries(sent))
    config[key] =
      key === 'tracking_info' && obj(value)
        ? {...(obj(config.tracking_info) ? config.tracking_info : {}), ...value}
        : key === 'product_info' && obj(value) && obj(config.product_info)
          ? config.product_info
          : // The sub-keys of catalog_creative_info a caller leaves out are the read's (r25-smartplus-catalog-4, review S2-3c of 3a): nobody types what the read proves.
            key === 'catalog_creative_info' && obj(value) && obj(current.catalog_creative_info)
            ? mergedCatalogCreativeInfo(current.catalog_creative_info, value)
            : value;
  return {config, violations, unsent};
}

/**
 * The catalog_creative_info an edit ends with: the caller's sub-keys over the read's SET sub-keys (never an empty list or an empty ID the read returned, which nobody
 * sent). A template the caller's media no longer lists, and a carousel list when the caller's media drops IMAGE, are not restated (r25-smartplus-catalog-4, review S1-3).
 */
function mergedCatalogCreativeInfo(read: JsonObject, sent: JsonObject): JsonObject {
  const held = Object.fromEntries(
      Object.entries(read).filter(([, v]) => !notSet(v) && !(Array.isArray(v) && v.length === 0)),
    ),
    media = sent.catalog_media_settings;
  if (Array.isArray(media) && sent.catalog_template_video_id === undefined && !media.includes('TEMPLATE_VIDEO'))
    delete held.catalog_template_video_id;
  if (Array.isArray(media) && sent.catalog_carousel_settings === undefined && !media.includes('IMAGE'))
    delete held.catalog_carousel_settings;
  return {...held, ...sent};
}

/** A value as the comparison reads it: numbers as their text (a read may return an ID as a number), the `null` padding of a list dropped. */
const canon = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.filter(x => x !== null).map(canon)
    : obj(v)
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, canon(x)]))
      : typeof v === 'number'
        ? String(v)
        : v;
/** Whether a final value is what the read holds: the same value, an ID in either of its two spellings, null padding no difference. */
export const sameValue = (read: unknown, final: unknown): boolean =>
  read !== undefined && stable(canon(read)) === stable(canon(final));

const urlKeys = ['viewability_vast_url', 'brand_safety_vast_url', 'impression_tracking_url', 'click_tracking_url'];
const partnerKeys = ['viewability_postbid_partner', 'brand_safety_postbid_partner'];
// A tracking URL a caller may set (an absolute URL, no credentials, no scheme rule) is `cleanUrl` of src/tiktok-smart-plus-creative-extras.ts (r25-m4b-smartcreative).
/**
 * The keys of the configuration an edit ends with that DIFFER from the read, judged by what AMCP qualifies (r25-restate-verbatim, review S1-1): a key equal
 * to the read is a restate, exempt from any typing; a key that differs is a change, and the page listing it does not make it qualified. Qualified, at the
 * values the earlier contract took: the CTA portfolio, the two automatic switches, the UTM parameters, `product_info_enabled` UNSET or NON_CATALOG (CATALOG
 * needs a catalog ad group), `product_info` (with the limits of its page), `product_specific_type` UNSET, `catalog_creative_toggle` false, `dark_post_status`
 * (its own rule), and in `tracking_info` the pixel, a partner (DOUBLE_VERIFY, IAS, ZEFR or UNSET) and a tracking URL (any absolute URL without credentials; no https rule). A wrong
 * value of those is a plain value error. Every other key that differs is refused as not qualified, naming it. Judged at prepare and at execute, where the read is.
 */
export function changedKeyViolations(current: JsonObject, config: JsonObject): Violation[] {
  const found: Violation[] = [],
    refuse = (path: string, why: string) =>
      found.push({
        field: 'ad_configuration.' + path,
        message:
          'ad_configuration.' +
          path +
          ' ' +
          why +
          ' TikTok’s page for the update lists it, but AMCP qualifies no change of it: it is sent back unchanged, or the edit leaves it out.',
        kind: 'impossible',
        alternatives: [
          {
            kind: 'not_qualified',
            text: 'Not qualified yet: change it in TikTok Ads Manager, or edit what AMCP qualifies.',
          },
        ],
      });
  // TikTok's own limit, not AMCP's: the catalog lives on a catalog ad group, so an edit cannot give an ad one. Impossible, with the route that works.
  const noCatalog = (path: string, why: string) =>
    found.push({
      field: 'ad_configuration.' + path,
      message: 'ad_configuration.' + path + ' ' + why,
      kind: 'impossible',
      alternatives: [
        {
          kind: 'amcp_route',
          text: 'A catalog ad is created in a catalog ad group (the Smart+ catalog workflow); an edit cannot give an ad a catalog.',
        },
      ],
    });
  // A value error of a key AMCP does qualify: the sentence names the allowed values, and nothing says the key is unqualified.
  const wrongValue = (path: string, why: string) =>
    found.push({field: 'ad_configuration.' + path, message: 'ad_configuration.' + path + ' ' + why});
  const free = [
    'call_to_action_id',
    'creative_auto_add_toggle',
    'creative_auto_enhancement_strategy_list',
    'utm_params',
    'product_info',
    'dark_post_status',
    'tracking_info',
  ];
  // An ad whose read shows a catalog (its products are chosen) may change its catalog keys by the page's own limits (r25-smartplus-catalog-3a); any other ad keeps
  // the refusal of them.
  const catalog = isCatalogAd(current);
  let productKeyChanged = false;
  for (const [key, value] of Object.entries(config)) {
    // An empty value for a key the read omits is a change too (it could clear a setting the read did not show): judged like any other.
    if (sameValue(current[key], value)) continue;
    if (catalog && catalogEditKeys.includes(key)) {
      if (['product_specific_type', 'product_set_id', 'product_ids', 'sku_ids'].includes(key)) productKeyChanged = true;
      const v = catalogKeyChange(key, value, current, config);
      if (v) found.push(v);
    } else if (key === 'product_info_enabled') {
      if (!['UNSET', 'NON_CATALOG'].includes(value as string))
        noCatalog(key, 'cannot be set to ' + String(value) + ': the catalog version needs a catalog ad group.');
    } else if (key === 'product_specific_type') {
      if (value !== 'UNSET') noCatalog(key, 'can only be UNSET without a catalog.');
    } else if (key === 'catalog_creative_toggle') {
      if (value !== false)
        noCatalog(key, 'can only be false without a catalog: the catalog creatives need a catalog ad group.');
    } else if (key === 'tracking_info') {
      const before = obj(current.tracking_info) ? current.tracking_info : {};
      for (const [k, v] of Object.entries(obj(value) ? value : {})) {
        if (sameValue(before[k], v)) continue;
        if (k === 'tracking_pixel_id') continue;
        // r25-tiktok-offline-edit (2026-12-07): the offline event sets are qualified. Their shape (1 to 50 distinct numeric IDs; an empty list is refused, the page
        // documents no clear) is checkConfigurationEdit's, the app promotion ad group is `offlineSetsGroupCheck` (src/tiktok-smart-plus-ads.ts), and that the
        // advertiser has each set is the prerequisite lookup's (src/tiktok-offline-sets.ts).
        if (k === 'tracking_offline_event_set_ids') continue;
        if (partnerKeys.includes(k)) {
          // r25-m4b-smartcreative (A13): DOUBLE_VERIFY, IAS and ZEFR are the page's partners (allowlist-only: TikTok's answer decides).
          if (v !== 'UNSET' && !trackingPartners.includes(v as string))
            wrongValue('tracking_info.' + k, 'can only be DOUBLE_VERIFY, IAS, ZEFR or UNSET.');
        } else if (urlKeys.includes(k)) {
          if (!cleanUrl(v)) wrongValue('tracking_info.' + k, 'must be an absolute URL without credentials.');
        } else refuse('tracking_info.' + keyName(k), 'cannot be changed.');
      }
    } else if (!free.includes(key)) refuse(keyName(key), 'cannot be changed.');
  }
  if (catalog && productKeyChanged) {
    const v = catalogPairing(config);
    if (v) found.push(v);
  }
  return found;
}
/** Whether every postbid partner a body names is UNSET (what the spend field-name match may let through for a request that has not been through the review). */
export function partnersUnset(v: unknown): boolean {
  if (Array.isArray(v)) return v.every(partnersUnset);
  if (!obj(v)) return true;
  return Object.entries(v).every(([k, x]) => (partnerKeys.includes(k) ? x === 'UNSET' : partnersUnset(x)));
}

/**
 * The refusal of a key the read does not return, for the day the live check shows that TikTok replaces `ad_configuration` and does not keep what is
 * left out (`omittedKeysKept` false): AMCP cannot restate a value it was not given, and says so, naming the key. Never a guess.
 */
export function unreadKeyViolation(key: string, ad: unknown): Violation {
  return {
    field: 'ad_configuration.' + key,
    message:
      'The read of ad ' +
      ad +
      ' does not return ' +
      key +
      ', and TikTok does not keep a setting an ad_configuration leaves out, so AMCP cannot restate it: name it in ad_configuration, or edit without ad_configuration.',
    kind: 'fixable',
  };
}
/** The two settings a UI-made ad's read leaves out: the ones the earlier rule demanded of every edit. */
export const switchKeys: readonly string[] = ['creative_auto_add_toggle', 'creative_auto_enhancement_strategy_list'];
/** The settings the edit ends without that the read did not return either (their omission is `omittedKeysKept`'s assumption). */
export function leftOut(config: JsonObject): string[] {
  return switchKeys.filter(k => config[k] === undefined);
}
/** The violations of a configuration that leaves out settings the read does not return, when TikTok would not keep them. */
export function omittedViolations(config: JsonObject, ad: unknown, kept = omittedKeysKept): Violation[] {
  return kept ? [] : leftOut(config).map(k => unreadKeyViolation(k, ad));
}

/** Whether the shape rules of a configuration hold, as a list of violations (a helper for tests and for callers that collect). */
export function configurationShape(ac: unknown, shape: EditShape = {}): Violation[] {
  const found: Violation[] = [];
  checkConfigurationEdit(ac, found, shape);
  return found;
}
