import {MirrorError} from './errors.js';
import type {JsonObject} from './types.js';
import type {Violation} from './violation-set.js';
import {tiktokCatalogReadSpecs} from './tiktok-catalog-sets.js';
import {imageId, maxAdTexts, maxCreatives, videoIdPattern} from './tiktok-smart-plus-push.js';

/**
 * Upgraded Smart+ catalog ads (package r25-smartplus-catalog; matrix C6, G12, A9, A11; owner 2026-11-21: "i want my tiktok integration to be fully
 * smart+ compatible", and the owner runs a TikTok product catalog). Pages read through the public JSON endpoint on 2026-12-04 (saved under
 * .runtime/wave5-claude/impl/vendor-docs/tiktok, not committed):
 * - create-an-upgraded-smart-campaign: `catalog_enabled`, and `catalog_type` ("Required when objective_type is WEB_CONVERSIONS and catalog_enabled is
 *   true"; WEB_CONVERSIONS takes ECOMMERCE, TRAVEL_ENTERTAINMENT, MINI_SERIES and GENERIC, and sales_destination APP "Set catalog_enabled to true and
 *   catalog_type to ECOMMERCE or TRAVEL_ENTERTAINMENT"; MINI_SERIES is allowlist-only);
 * - create-an-upgraded-smart-ad-group: `catalog_id` ("Required when catalog_enabled is true at the campaign level"), `catalog_authorized_bc_id`
 *   ("The ID of the Business Center that the catalog belongs to") and `product_source` (CATALOG; "Required" only for the app online-to-offline and app
 *   travel campaigns, and returned by the read of a catalog ad group), and for Sales to an app `targeting_spec.app_targeting_type` ("Required and valid
 *   only when ... objective_type is WEB_CONVERSIONS, sales_destination is APP, optimization_goal is CLICK, IN_APP_EVENT, or VALUE": PROSPECT or
 *   RETARGETING) with "suggestion_audience_enabled ... can only [be] false";
 * - create-an-upgraded-smart-ad: `ad_configuration.product_specific_type` (ALL, PRODUCT_SET or CUSTOMIZED_PRODUCTS, "required" under a catalog campaign,
 *   UNSET without one), `product_set_id`, `product_ids` or `sku_ids` (at most 20), `catalog_creative_toggle`, `catalog_creative_info`
 *   (`catalog_media_settings`, `catalog_template_video_id`, `catalog_carousel_settings`), `product_info_enabled`, and for Sales to an app
 *   `deeplink_utm_params` ("Valid only when ... sales_destination is APP ... deeplink_type is DEFERRED_DEEPLINK"; "currently an allowlist-only feature");
 * - create-upgraded-smart-e-commerce-catalog-ads and create-upgraded-smart-catalog-ads-for-app: the steps and the examples of the two shapes built here;
 * - available-product-information-settings-in-upgraded-smart-campaigns: product_info by campaign (below).
 * The pieces below that earlier packages left unbuilt (app, Search, iOS 14, WEB_AND_APP, retargeting, single videos, lead generic creatives and catalog ad edits) are
 * built by r25-smartplus-catalog-rest, -3a and -3b; turning catalog creatives on in an edit stays unbuilt.
 * r25-smartplus-catalog-rest (pages read 2026-12-05: create-upgraded-smart-lead-generic-catalog-ads, create-upgraded-smart-mini-series-catalog-ads,
 * create-upgraded-smart-app-travel-catalog-ads, get-the-overview-of-a-catalog, get-product-sets): lead generic catalogs (the campaign, and the Instant Form ad group
 * and its ads of posts or uploads), the mini series ad's one-series rule, the approved counts of /catalog/overview/ shown before a catalog ad is created, the product
 * set read by its ID, and the rules of the catalog fields as violation sets.
 * r25-smartplus-catalog-3a (pages read through the JSON endpoint on 2026-12-05: create-upgraded-smart-lead-generic-catalog-ads, update-an-upgraded-smart-ad,
 * create-an-upgraded-smart-ad-group, create-an-upgraded-smart-campaign, create-upgraded-smart-catalog-ads-with-website-and-app-optimization): what discovery found
 * when an ad group of a catalog campaign names no catalog (live finding F2), a product_source that waits for discovery (F3), edits of the catalog keys of an ad
 * that its read shows holds a catalog, the WEB_AND_APP sales destination (catalog ECOMMERCE, TRAVEL_ENTERTAINMENT or GENERIC; an ad group of promotion_type
 * WEBSITE with app_config), the ads of lead generic Website and TikTok Direct Message ad groups, and the lead generic catalog creatives (identity, end card
 * image and music in the carousel's creative_info, product_display_field_list, GENERIC_* catalog tags).
 * r25-smartplus-catalog-3b (pages read 2026-12-05: create-an-upgraded-smart-e-commerce-search-ads-campaign-for-web, create-upgraded-smart-non-dc-app-o2o-catalog-ads,
 * create-upgraded-smart-dc-app-o2o-catalog-ads, create-upgraded-smart-app-travel-catalog-ads, create-upgraded-smart-e-commerce-catalog-ads,
 * create-upgraded-smart-mini-series-catalog-ads; create-an-upgraded-smart-ad-group read 2026-12-04 for shopping_ads_retargeting_*): Catalog Search campaigns (sales to
 * a website, e-commerce catalog), app online-to-offline and app travel catalogs (APP_PROMOTION; the iOS 14 dedicated one for online-to-offline), the travel DESTINATION
 * rule, shopping ads retargeting in an ad group's targeting, a single video beside the catalog carousel, and catalog creatives of every catalog type. App catalogs are
 * allowlist-only at TikTok: AMCP never refuses on the allowlist, TikTok's answer decides.
 */
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
type Invalid = (field: string, message: string) => never;
type Rule = (found: Violation[], run: () => void) => boolean;
/** The shape of a catalog, Business Center, product set or product ID (as the catalog scope module's `tiktokCatalogIdPattern`). */
export const catalogIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const musicIdPattern = /^[A-Za-z0-9_-]{1,64}$/;
const idOk = (v: unknown): v is string => typeof v === 'string' && catalogIdPattern.test(v);
const has = (v: unknown, list: readonly string[]) => typeof v === 'string' && list.includes(v);
const uniqueOf = (v: unknown, allowed: readonly string[], min: number, max: number) =>
  Array.isArray(v) &&
  v.length >= min &&
  v.length <= max &&
  v.every(x => has(x, allowed)) &&
  new Set(v).size === v.length;

// ---- The campaign -------------------------------------------------------------------------------------------------------------

/** The catalog types of a catalog campaign by sales destination (create-an-upgraded-smart-campaign, read 2026-12-04). */
export const catalogCampaignTypes: Readonly<Record<string, readonly string[]>> = Object.freeze({
  WEBSITE: Object.freeze(['ECOMMERCE', 'TRAVEL_ENTERTAINMENT', 'MINI_SERIES', 'GENERIC']),
  APP: Object.freeze(['ECOMMERCE', 'TRAVEL_ENTERTAINMENT']),
  // "create-upgraded-smart-catalog-ads-with-website-and-app-optimization" (read 2026-12-05): catalog_type ECOMMERCE, TRAVEL_ENTERTAINMENT or GENERIC.
  WEB_AND_APP: Object.freeze(['ECOMMERCE', 'TRAVEL_ENTERTAINMENT', 'GENERIC']),
});
/**
 * The catalog type a lead generation catalog campaign takes: GENERIC only ("create-upgraded-smart-lead-generic-catalog-ads" and create-an-upgraded-smart-campaign,
 * read 2026-12-05: "When objective_type is LEAD_GENERATION, catalog_enabled is true, and you want to create ... Lead Generic Catalog Ads", catalog_type GENERIC, Search and
 * iOS 14 dedicated campaigns off). Its Instant Form ad groups carry the catalog (the website, direct message and other destinations are not built with one).
 */
export const leadCatalogTypes: readonly string[] = Object.freeze(['GENERIC']);
/**
 * The catalog types of an app promotion catalog campaign (create-upgraded-smart-non-dc-app-o2o-catalog-ads, create-upgraded-smart-dc-app-o2o-catalog-ads and
 * create-upgraded-smart-app-travel-catalog-ads, read 2026-12-05): ONLINE_TO_OFFLINE (the iOS 14 dedicated campaign too) and TRAVEL_ENTERTAINMENT, app install or app
 * retargeting. "Creating App O2O Catalog Ads (App Travel Catalog Ads) is currently an allowlist-only feature": TikTok's answer decides, AMCP never refuses on it.
 */
export const appCatalogTypes: readonly string[] = Object.freeze(['ONLINE_TO_OFFLINE', 'TRAVEL_ENTERTAINMENT']);
/** One rule of a violation set (`set.rule`), or, as `throwing`, the first refusal alone (the call of a unit test or of an older caller). */
export type SetRule = (field: string, check: () => void) => boolean;
const throwing: SetRule = (_field, check) => {
  check();
  return true;
};
/**
 * The shape rules of `catalog_enabled` and `catalog_type` of a campaign create (the sales destination was judged before). Each is a rule of the violation set
 * (r25-smartplus-catalog-rest, review S4): a rule that reads another runs only when that one held, and the order is the earlier first refusal's.
 */
export function assertCatalogCampaign(b: JsonObject, invalid: Invalid, rule: SetRule = throwing): void {
  const typed = rule('catalog_enabled', () => {
    if (b.catalog_enabled !== undefined && typeof b.catalog_enabled !== 'boolean')
      invalid('catalog_enabled', 'catalog_enabled must be true or false.');
  });
  if (!typed) return;
  if (b.catalog_enabled !== true) {
    rule('catalog_type', () => {
      if (b.catalog_type !== undefined) invalid('catalog_type', 'catalog_type goes with catalog_enabled true.');
    });
    return;
  }
  const lead = b.objective_type === 'LEAD_GENERATION',
    appPromo = b.objective_type === 'APP_PROMOTION';
  // The caller (the campaign set) runs this only for an objective that held: WEB_CONVERSIONS, LEAD_GENERATION or APP_PROMOTION, each a catalog objective now, so the
  // earlier inner objective rule was unreachable and is gone (review of 3b). A direct caller with another objective gets no catalog_type rule.
  const objective = b.objective_type === 'WEB_CONVERSIONS' || lead || appPromo;
  // A Search catalog campaign is the sales-to-a-website, e-commerce one (create-an-upgraded-smart-e-commerce-search-ads-campaign-for-web, read 2026-12-05); the lead generic
  // and app pages say Search off.
  rule('is_search_campaign', () => {
    // A MINIS campaign's own rule already says it is no Search campaign: one field is reported once (review S3-4 of 3a).
    if (
      b.is_search_campaign === true &&
      !(appPromo && b.app_promotion_type === 'MINIS') &&
      !(b.objective_type === 'WEB_CONVERSIONS' && b.sales_destination === 'WEBSITE' && b.catalog_type === 'ECOMMERCE')
    )
      invalid(
        'is_search_campaign',
        'A catalog Search campaign is documented for sales to a website with an e-commerce catalog (catalog_type ECOMMERCE): the other catalog campaigns are not Search campaigns.',
      );
  });
  rule('campaign_type', () => {
    if (b.campaign_type === 'IOS14_CAMPAIGN' && !(appPromo && b.catalog_type === 'ONLINE_TO_OFFLINE'))
      invalid(
        'campaign_type',
        'An iOS 14 dedicated catalog campaign is documented for app online-to-offline catalogs only (create-upgraded-smart-dc-app-o2o-catalog-ads); the other catalog campaigns are regular campaigns here.',
      );
  });
  rule('app_promotion_type', () => {
    if (appPromo && b.app_promotion_type === 'MINIS')
      invalid('app_promotion_type', 'A Growth Max (MINIS) campaign takes no catalog.');
  });
  // Reads the objective: judged only when the objective held.
  if (objective)
    rule('catalog_type', () => {
      const types = lead
        ? leadCatalogTypes
        : appPromo
          ? appCatalogTypes
          : Object.hasOwn(catalogCampaignTypes, String(b.sales_destination))
            ? catalogCampaignTypes[String(b.sales_destination)]!
            : [];
      if (!has(b.catalog_type, types))
        invalid(
          'catalog_type',
          lead
            ? 'A lead generation catalog campaign needs catalog_type ' + types.join(', ') + '.'
            : appPromo
              ? 'An app promotion catalog campaign needs catalog_type ' + types.join(' or ') + '.'
              : 'A catalog campaign with sales_destination ' +
                String(b.sales_destination).replace(/[^A-Z_]/g, '') +
                ' needs catalog_type ' +
                types.join(', ') +
                '.',
        );
    });
}
/**
 * The lead ad groups the lead generic guide documents a catalog for (create-upgraded-smart-lead-generic-catalog-ads, read 2026-12-05): Instant Form and Website
 * (both promotion_type LEAD_GENERATION, by promotion_target_type) and TikTok Direct Message. Any other lead ad group that names a catalog is sent with a warning.
 */
export const leadCatalogDestination = (b: JsonObject): boolean =>
  b.promotion_type === 'LEAD_GENERATION' || b.promotion_type === 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE';
/**
 * Whether a campaign row is one whose ad group's catalog may be filled in: a sales catalog campaign of a type its destination takes, or a lead generic one under an
 * Instant Form ad group (the ad group body `b`).
 */
export function catalogFillCampaign(campaign: JsonObject, b: JsonObject): boolean {
  // (No skip for a Search campaign: 3b's Search catalog campaigns are filled too, and the review refuses the shapes that stay unqualified.)
  if (campaign.catalog_enabled !== true) return false;
  if (leadCatalogDestination(b))
    return campaign.objective_type === 'LEAD_GENERATION' && has(campaign.catalog_type, leadCatalogTypes);
  // An app ad group of an app promotion catalog campaign (r25-smartplus-catalog-3b).
  if (campaign.objective_type === 'APP_PROMOTION')
    return (
      (b.promotion_type === 'APP_ANDROID' || b.promotion_type === 'APP_IOS') &&
      has(campaign.catalog_type, appCatalogTypes)
    );
  return (
    campaign.objective_type === 'WEB_CONVERSIONS' &&
    Object.hasOwn(catalogCampaignTypes, String(campaign.sales_destination)) &&
    catalogCampaignTypes[String(campaign.sales_destination)]!.includes(String(campaign.catalog_type))
  );
}
/** The catalog of a campaign create as its review shows it. */
export const catalogCampaignSummary = (b: JsonObject): JsonObject =>
  b.catalog_enabled === true
    ? {catalog: {enabled: true, catalog_type: b.catalog_type, sales_destination: b.sales_destination}}
    : {};
/** What a review of a catalog campaign says of its allowlist and of what comes next. */
const appConfigNotice =
  ' A website and app (WEB_AND_APP) campaign’s ad groups name app_config, one or two apps (an Android app, an iOS app, or both) from the advertiser’s app list: AMCP fills it in when the advertiser lists exactly one app, and offers the apps as a choice when it lists several.';
export function catalogCampaignNotice(b: JsonObject): JsonObject {
  if (b.catalog_enabled !== true)
    return b.objective_type === 'WEB_CONVERSIONS' && b.sales_destination === 'WEB_AND_APP'
      ? {website_and_app_campaign: appConfigNotice.trim()}
      : {};
  return {
    catalog_campaign:
      'A catalog campaign’s ad groups name a catalog (catalog_id and catalog_authorized_bc_id: AMCP fills them in when the advertiser has exactly one catalog of the matching type) and its ads choose the products (product_specific_type).' +
      (b.sales_destination === 'WEB_AND_APP' ? appConfigNotice : '') +
      (b.catalog_type === 'MINI_SERIES'
        ? ' Mini series catalog ads are allowlist-only at TikTok: an advertiser that is not allowlisted is refused by TikTok and nothing is created.'
        : '') +
      (b.sales_destination === 'APP'
        ? ' Sales to an app needs an app on the ad groups (app_id from the advertiser’s app list).'
        : '') +
      (b.objective_type === 'APP_PROMOTION'
        ? ' App promotion catalogs (online-to-offline and travel) are allowlist-only at TikTok: an advertiser that is not allowlisted is refused by TikTok and nothing is created; AMCP never refuses on the allowlist. Their ad groups name an app (app_id) and product_source CATALOG, which AMCP fills in.'
        : '') +
      (b.is_search_campaign === true
        ? ' A catalog Search campaign’s ad groups need search_keywords, custom (MANUAL) targeting and the TikTok placement alone.'
        : ''),
  };
}

// ---- The ad group -------------------------------------------------------------------------------------------------------------

/** Whether an ad group row (a read) is a catalog ad group: TikTok returns a catalog_id for one (an empty or zero ID is none). */
export const catalogGroup = (row: JsonObject): boolean =>
  row.catalog_id !== undefined && row.catalog_id !== null && !['', '0'].includes(String(row.catalog_id));
/** The goals of a Sales to an app ad group (create-upgraded-smart-catalog-ads-for-app: CLICK, INSTALL, IN_APP_EVENT and VALUE). */
export const catalogAppGoals: readonly string[] = ['CLICK', 'INSTALL', 'IN_APP_EVENT', 'VALUE'];
/** The goals that name an app targeting type ("Required and valid only when ... optimization_goal is CLICK, IN_APP_EVENT, or VALUE"). */
const appTargetingGoals: readonly string[] = ['CLICK', 'IN_APP_EVENT', 'VALUE'];
/** The shape rules of the catalog fields of an ad group create; whether its campaign is a catalog one is the state's (`catalogAdgroupCheck`). */
export function assertCatalogAdgroup(
  b: JsonObject,
  spec: JsonObject,
  invalid: Invalid,
  kind: {minis: boolean; app: boolean},
): void {
  const named = ['catalog_id', 'catalog_authorized_bc_id'].filter(k => b[k] !== undefined);
  if (b.product_source !== undefined && b.product_source !== 'CATALOG')
    invalid('product_source', 'product_source is CATALOG, the only value TikTok lists.');
  // A product_source with no catalog named is not refused here (live finding F3, 2026-12-05): the review finds the catalog of a catalog campaign's ad group
  // first, and `catalogAdgroupCheck` refuses it when the campaign has none to give.
  if (b.app_config !== undefined) {
    // WEB_AND_APP (create-upgraded-smart-catalog-ads-with-website-and-app-optimization, read 2026-12-05): a website ad group with the apps and a catalog.
    // The list holds an Android app, an iOS app, or both ("Max size: 2"); which platform each is, is the app list's.
    const apps = b.app_config;
    if (
      !Array.isArray(apps) ||
      apps.length < 1 ||
      apps.length > 2 ||
      !apps.every(
        a =>
          obj(a) &&
          Object.keys(a).every(k => k === 'app_id') &&
          typeof a.app_id === 'string' &&
          /^[1-9][0-9]{0,31}$/.test(a.app_id),
      ) ||
      new Set(apps.map((a: JsonObject) => a.app_id)).size !== apps.length
    )
      invalid(
        'app_config',
        'app_config lists one or two different apps of the advertiser: [{"app_id": "<an Android app>"}, {"app_id": "<an iOS app>"}] (from /app/list/).',
      );
    if (b.promotion_type !== 'WEBSITE')
      invalid(
        'app_config',
        'app_config belongs to the WEBSITE ad group of a website and app (WEB_AND_APP) campaign: promotion_type is WEBSITE.',
      );
    // No "goes with a catalog" refusal (S3-10, the F3 pattern; and the non-catalog WEB_AND_APP guide, create-upgraded-smart-non-catalog-ads-with-website-and-app-optimization,
    // read 2026-12-06, takes app_config without a catalog): the campaign row says whether the ad group is a website and app one, and `catalogAdgroupCheck` and
    // `plainAppConfigCheck` judge it there, after discovery.
  }
  if (named.length) {
    if (kind.minis)
      invalid(
        named[0]!,
        'A catalog ad group is a website or an app ad group: Growth Max ad groups take no catalog here.',
      );
    if (named.length !== 2)
      invalid(
        named[0] === 'catalog_id' ? 'catalog_authorized_bc_id' : 'catalog_id',
        'catalog_id and catalog_authorized_bc_id are set together: the catalog and the Business Center it belongs to.',
      );
    for (const k of named)
      if (!idOk(b[k]))
        invalid(
          k,
          k + ' must be the ID TikTok gives the ' + (k === 'catalog_id' ? 'catalog' : 'Business Center') + '.',
        );
  }
  const catalog = named.length === 2;
  if (spec.app_targeting_type !== undefined && !(kind.app && catalog))
    invalid(
      'targeting_spec/app_targeting_type',
      'app_targeting_type belongs to the app ad groups of a Sales to an app catalog campaign.',
    );
  // An app ad group that sends product_source CATALOG is a Sales to an app one (which may send it) or an app promotion catalog one (which must): only its campaign
  // says which, so its app targeting rules wait for the review (`catalogAdgroupCheck`; r25-smartplus-catalog-3b).
  if (kind.app && catalog && b.product_source !== 'CATALOG') assertSalesAppTargeting(b, spec, invalid);
}
/** Sales to an app: the app targeting type ("Once set, this field cannot be updated"), and no audience suggestions. */
export function assertSalesAppTargeting(b: JsonObject, spec: JsonObject, invalid: Invalid): void {
  const needed = appTargetingGoals.includes(String(b.optimization_goal));
  if (needed && !has(spec.app_targeting_type, ['PROSPECT', 'RETARGETING']))
    invalid(
      'targeting_spec/app_targeting_type',
      'A Sales to an app ad group that optimizes for ' +
        String(b.optimization_goal).replace(/[^A-Z_]/g, '') +
        ' needs targeting_spec.app_targeting_type: PROSPECT (new customers) or RETARGETING (people who already interacted with the business).',
    );
  if (!needed && spec.app_targeting_type !== undefined)
    invalid('targeting_spec/app_targeting_type', 'An INSTALL ad group takes no app_targeting_type.');
  if (b.suggestion_audience_enabled === true)
    invalid(
      'suggestion_audience_enabled',
      'A Sales to an app catalog ad group can only set suggestion_audience_enabled to false (create-an-upgraded-smart-ad-group).',
    );
}
/**
 * Shopping ads retargeting in an ad group's targeting (create-an-upgraded-smart-ad-group, read 2026-12-04): `shopping_ads_retargeting_type` (LAB1 viewed or added to cart
 * without buying, LAB2 added to cart without buying, LAB3 a custom combination, OFF), `shopping_ads_retargeting_actions_days` ("Required when ... LAB1 or LAB2"),
 * `included_custom_actions` and `excluded_custom_actions` (LAB3: "either ... or"; each {code VIEW_PRODUCT, ADD_TO_CART or PURCHASE, days 1 to 180}) and
 * `shopping_ads_retargeting_custom_audience_relation` (OR or AND; "Valid only when the type is LAB1, LAB2 or LAB3 and audience_ids is specified"). It is valid only in MANUAL
 * targeting of an e-commerce catalog campaign (the campaign half is the review's, `catalogAdgroupCheck`).
 */
export const shoppingRetargetingKeys: readonly string[] = [
  'shopping_ads_retargeting_type',
  'shopping_ads_retargeting_actions_days',
  'included_custom_actions',
  'excluded_custom_actions',
  'shopping_ads_retargeting_custom_audience_relation',
];
const retargetingDays = [1, 2, 3, 7, 14, 30, 60, 90, 180];
// MANUAL only: these keys are in the MANUAL list of a catalog ad group alone (`catalogManualTargeting`), so the shape refuses them under AUTOMATIC targeting.
export function assertShoppingRetargeting(spec: JsonObject, invalid: Invalid, rule: SetRule = throwing) {
  if (!shoppingRetargetingKeys.some(k => spec[k] !== undefined)) return;
  const at = 'targeting_spec/';
  const type = spec.shopping_ads_retargeting_type;
  const typed = rule(at + 'shopping_ads_retargeting_type', () => {
    if (type !== undefined && !has(type, ['LAB1', 'LAB2', 'LAB3', 'OFF']))
      invalid(at + 'shopping_ads_retargeting_type', 'shopping_ads_retargeting_type is LAB1, LAB2, LAB3 or OFF.');
  });
  if (!typed) return;
  rule(at + 'shopping_ads_retargeting_actions_days', () => {
    const days = spec.shopping_ads_retargeting_actions_days;
    if (type === 'LAB1' || type === 'LAB2') {
      if (typeof days !== 'number' || !retargetingDays.includes(days))
        invalid(
          at + 'shopping_ads_retargeting_actions_days',
          'LAB1 and LAB2 need shopping_ads_retargeting_actions_days: ' + retargetingDays.join(', ') + '.',
        );
    } else if (days !== undefined && (typeof days !== 'number' || !retargetingDays.includes(days)))
      // (A value sent with another type is not refused: the page states no rule for it, and TikTok decides; review S2-3.)
      invalid(
        at + 'shopping_ads_retargeting_actions_days',
        'shopping_ads_retargeting_actions_days is one of ' + retargetingDays.join(', ') + '.',
      );
  });
  for (const k of ['included_custom_actions', 'excluded_custom_actions'])
    rule(at + k, () => {
      const list = spec[k];
      if (list === undefined) return;
      // Each item: "code" VIEW_PRODUCT, ADD_TO_CART or PURCHASE, "days" 1-180 (the page's value ranges).
      if (
        !Array.isArray(list) ||
        !list.length ||
        !list.every(
          a =>
            obj(a) &&
            Object.keys(a).every(x => x === 'code' || x === 'days') &&
            has(a.code, ['VIEW_PRODUCT', 'ADD_TO_CART', 'PURCHASE']) &&
            Number.isInteger(a.days) &&
            (a.days as number) >= 1 &&
            (a.days as number) <= 180,
        )
      )
        invalid(at + k, k + ' lists {code, days}: a code of VIEW_PRODUCT, ADD_TO_CART or PURCHASE, and days 1 to 180.');
    });
  rule(at + 'included_custom_actions', () => {
    if (type === 'LAB3' && spec.included_custom_actions === undefined && spec.excluded_custom_actions === undefined)
      invalid(at + 'included_custom_actions', 'LAB3 needs included_custom_actions or excluded_custom_actions.');
  });
  rule(at + 'shopping_ads_retargeting_custom_audience_relation', () => {
    const relation = spec.shopping_ads_retargeting_custom_audience_relation;
    if (relation === undefined) return;
    if (!has(relation, ['OR', 'AND']))
      invalid(at + 'shopping_ads_retargeting_custom_audience_relation', 'The relation is OR or AND.');
    if (!has(type, ['LAB1', 'LAB2', 'LAB3']) || !(Array.isArray(spec.audience_ids) && spec.audience_ids.length))
      invalid(
        at + 'shopping_ads_retargeting_custom_audience_relation',
        'The relation is valid only with LAB1, LAB2 or LAB3 and audience_ids (TikTok’s page).',
      );
  });
}
/** The targeting keys a catalog ad group adds in MANUAL mode: its Search page lists zipcode_ids, spending_power, household_income, saved_audience_id, is_hfss and is_lhf_compliance. */
export const catalogManualTargeting: readonly string[] = [
  ...shoppingRetargetingKeys,
  'zipcode_ids',
  'spending_power',
  'household_income',
  'saved_audience_id',
  'is_hfss',
  'is_lhf_compliance',
  'isp_ids',
  'purchase_intention_keyword_ids',
];
/** What a catalog ad group's automatic targeting adds to the lists of the page (zipcode_ids: "location_ids or zipcode_ids or both" for travel; the app travel guide's suggestions list purchase intention). */
export const catalogAutomaticTargeting: readonly string[] = ['zipcode_ids', 'purchase_intention_keyword_ids'];
export function assertCatalogManualTargeting(spec: JsonObject, invalid: Invalid, rule: SetRule = throwing) {
  const at = 'targeting_spec/';
  for (const k of ['isp_ids', 'purchase_intention_keyword_ids'])
    rule(at + k, () => {
      const v = spec[k];
      if (v !== undefined && (!Array.isArray(v) || !v.length || !v.every(idOk) || new Set(v).size !== v.length))
        invalid(at + k, k + ' lists unique IDs.');
    });
  rule(at + 'zipcode_ids', () => {
    const z = spec.zipcode_ids;
    // "Max size: 3,000. If you provide both location_ids and zipcode_ids, the combined total cannot exceed 3,000 per ad group" (create-an-upgraded-smart-ad-group; review S1-3).
    const located = Array.isArray(spec.location_ids) ? spec.location_ids.length : 0;
    if (
      z !== undefined &&
      (!Array.isArray(z) || !z.length || z.length + located > 3000 || !z.every(idOk) || new Set(z).size !== z.length)
    )
      invalid(at + 'zipcode_ids', 'zipcode_ids lists unique ZIP code IDs, up to 3,000 with location_ids together.');
  });
  rule(at + 'spending_power', () => {
    if (spec.spending_power !== undefined && !has(spec.spending_power, ['ALL', 'HIGH']))
      invalid(at + 'spending_power', 'spending_power is ALL or HIGH.');
  });
  rule(at + 'household_income', () => {
    if (
      spec.household_income !== undefined &&
      !uniqueOf(spec.household_income, ['TOP5', 'TOP10', 'TOP10_25', 'TOP25_50'], 1, 4)
    )
      invalid(at + 'household_income', 'household_income lists TOP5, TOP10, TOP10_25 or TOP25_50.');
  });
  rule(at + 'saved_audience_id', () => {
    if (spec.saved_audience_id !== undefined && !idOk(spec.saved_audience_id))
      invalid(at + 'saved_audience_id', 'saved_audience_id is the ID of a saved audience.');
  });
  for (const k of ['is_hfss', 'is_lhf_compliance'])
    rule(at + k, () => {
      if (spec[k] !== undefined && typeof spec[k] !== 'boolean') invalid(at + k, k + ' is true or false.');
    });
}
/**
 * The targeting settings the shape admits for every catalog ad group (it cannot see the campaign) that TikTok ignores for this campaign type, said in the review and never
 * refused (r25-smartplus-catalog-3b, last look F2; lead 2026-12-05). create-an-upgraded-smart-ad-group (read 2026-12-04): settings that do not match the mode "will be ignored,
 * and no errors will occur"; purchase_intention_keyword_ids is listed for MANUAL and with suggestions only; isp_ids is "Valid only when you specify a valid location ID at the
 * country or region level via location_ids"; with suggestions off a Catalog Ad Group for App lists no operating_systems, and any other ad group no gender or audience_ids;
 * location_ids is required except for travel catalogs and Search (TikTok refuses that one, and its answer decides).
 */
function targetingNotes(b: JsonObject, campaign: JsonObject, spec: JsonObject, salesApp: boolean, appPromo: boolean) {
  const automaticOff = b.targeting_optimization_mode !== 'MANUAL' && b.suggestion_audience_enabled !== true,
    ignored = (k: string, why: string) =>
      spec[k] !== undefined ? [k + ': TikTok ignores it here (' + why + ').'] : [];
  const notes = [
    ...(automaticOff
      ? ignored('purchase_intention_keyword_ids', 'listed for MANUAL targeting and audience suggestions only')
      : []),
    ...(spec.location_ids === undefined
      ? ignored('isp_ids', 'valid only with a country or region in location_ids')
      : []),
    ...(automaticOff && salesApp
      ? ignored('operating_systems', 'a Sales to an app catalog ad group without suggestions has no operating_systems')
      : []),
    ...(automaticOff && appPromo
      ? ['gender', 'audience_ids'].flatMap(k =>
          ignored(k, 'an app promotion ad group without suggestions takes the general list, which has no ' + k),
        )
      : []),
    ...(spec.location_ids === undefined &&
    spec.zipcode_ids !== undefined &&
    campaign.catalog_type !== 'TRAVEL_ENTERTAINMENT' &&
    campaign.is_search_campaign !== true
      ? [
          'location_ids: TikTok requires it for this campaign type (ZIP codes alone are documented for travel catalogs and catalog Search); its answer decides.',
        ]
      : []),
  ];
  return notes.length ? {targeting_notes: notes} : {};
}
/** What `catalog_type` of a campaign admits as the `catalog_type` of the catalog itself (/catalog/get/: ECOM, HOTEL, FLIGHT, DESTINATION, ENTERTAINMENT, GENERIC). */
const catalogKinds: Readonly<Record<string, readonly string[]>> = Object.freeze({
  ECOMMERCE: Object.freeze(['ECOM']),
  TRAVEL_ENTERTAINMENT: Object.freeze(['HOTEL', 'FLIGHT', 'DESTINATION', 'ENTERTAINMENT']),
  GENERIC: Object.freeze(['GENERIC']),
  // "get-catalogs" (read 2026-12-04) lists catalog_type MINI_SERIES beside ECOM, HOTEL, FLIGHT, DESTINATION, ENTERTAINMENT, GENERIC, AUTO_* and ONLINE_TO_OFFLINE.
  MINI_SERIES: Object.freeze(['MINI_SERIES']),
  // The O2O guides: "an O2O catalog (catalog_type = ONLINE_TO_OFFLINE)" (create-upgraded-smart-non-dc-app-o2o-catalog-ads, read 2026-12-05).
  ONLINE_TO_OFFLINE: Object.freeze(['ONLINE_TO_OFFLINE']),
});
/** With an RTA ID on a Sales to an app campaign the catalog may be ECOM, ENTERTAINMENT or GENERIC only (create-an-upgraded-smart-campaign, sales_destination APP). */
const rtaKinds = ['ECOM', 'ENTERTAINMENT', 'GENERIC'];
const hasRta = (campaign: JsonObject) =>
  campaign.rta_id !== undefined && campaign.rta_id !== null && !['', '0'].includes(String(campaign.rta_id));
/** The catalog types a campaign admits (its `catalog_type`, narrowed by an RTA ID); undefined for a campaign type the pages do not name. */
export const catalogKindsFor = (campaign: JsonObject): readonly string[] | undefined => {
  const kinds = Object.hasOwn(catalogKinds, String(campaign.catalog_type))
    ? catalogKinds[String(campaign.catalog_type)]
    : undefined;
  return kinds && hasRta(campaign) ? kinds.filter(k => rtaKinds.includes(k)) : kinds;
};
/** The catalog and product set reads of a review, from the projections the catalog family's reader returns (`{catalog: {present, name, catalog_type}}`, `{set: {present}}`). */
export const catalogStateOf = (state: unknown[]) =>
  state.map(s => (obj(s) && obj(s.catalog) ? s.catalog : undefined)).find(c => c !== undefined);
export const productSetStateOf = (state: unknown[]) =>
  state.map(s => (obj(s) && obj(s.set) ? s.set : undefined)).find(c => c !== undefined);
const stateMissing = (message: string, details: JsonObject) =>
  new MirrorError('STATE_TARGET_MISMATCH', message, details);
/**
 * Whether the ad group and its campaign agree on the catalog, and the catalog (read just now, in the review) is the Business Center's and is of the campaign's
 * kind. Undefined for an ad group and a campaign with no catalog. The catalog read itself is the scope check's: a catalog that no binding or TikTok
 * assignment admits is refused before this runs (RESOURCE_SCOPE_REQUIRED).
 */
export function catalogAdgroupCheck(
  b: JsonObject,
  campaign: JsonObject,
  state: unknown[],
  invalid: Invalid,
): JsonObject | undefined {
  const wants = b.catalog_id !== undefined,
    catalogCampaign = campaign.catalog_enabled === true;
  // product_source goes with a catalog: a campaign that is none has nothing to find (live finding F3, 2026-12-05; the shape rule no longer asks for the catalog first).
  if (!wants && !catalogCampaign && b.product_source !== undefined)
    invalid(
      'product_source',
      'product_source goes with a catalog, and Smart+ campaign ' + b.campaign_id + ' is not a catalog campaign.',
    );
  if (!wants && !catalogCampaign) return undefined;
  const type = String(campaign.catalog_type).replace(/[^A-Z_]/g, '');
  const leadDestinationName = typeof b.promotion_type === 'string' && b.promotion_type.startsWith('LEAD_GEN');
  // An undocumented lead destination that names no catalog is sent with a warning, as one that names a catalog is (review S3 of 2026-12-05; owner: never refuse
  // what the platform accepts): TikTok's guide documents a catalog only for Instant Form, Website and TikTok Direct Message ad groups.
  if (catalogCampaign && !wants && leadDestinationName && !leadCatalogDestination(b))
    return {
      catalog_warning:
        'Smart+ campaign ' +
        b.campaign_id +
        ' is a catalog campaign (' +
        type +
        '), and TikTok’s guide documents a catalog only for Instant Form, Website and TikTok Direct Message lead ad groups: this ad group names none, and AMCP does not find one for this destination. TikTok decides whether it accepts it.',
    };
  if (catalogCampaign && !wants)
    invalid(
      'catalog_id',
      'Smart+ campaign ' +
        b.campaign_id +
        ' is a catalog campaign (' +
        type +
        '): its ad groups need catalog_id and catalog_authorized_bc_id. ' +
        // Discovery's own answer (what TikTok lists for this advertiser) is the refusal of `fillCatalog`; this one stands when it could not run (the campaign was not read).
        'AMCP looks for the catalog among those TikTok lists for this advertiser when the ad group is prepared and fills it in when there is exactly one of the matching type: it could not look this time (the campaign was not read, or its kind is one AMCP does not fill), so name catalog_id and catalog_authorized_bc_id.',
    );
  if (!catalogCampaign)
    invalid(
      'catalog_id',
      'Smart+ campaign ' + b.campaign_id + ' is not a catalog campaign: its ad groups take no catalog.',
    );
  // An Instant Form ad group of a lead generic campaign (r25-smartplus-catalog-rest), a sales catalog campaign's website or app ad group otherwise.
  // Any lead ad group is judged against a lead generic campaign; only the three documented destinations are filled and unwarned (`leadCatalogDestination`).
  const lead = leadDestinationName,
    documentedLead = lead && leadCatalogDestination(b);
  const app = b.promotion_type === 'APP_ANDROID' || b.promotion_type === 'APP_IOS',
    // An app ad group of an app promotion catalog campaign (online-to-offline, travel; r25-smartplus-catalog-3b): its campaign row says so.
    appPromo = !lead && app && campaign.objective_type === 'APP_PROMOTION',
    // The Catalog Search campaign: sales to a website with an e-commerce catalog (create-an-upgraded-smart-e-commerce-search-ads-campaign-for-web, read 2026-12-05).
    searchOk = !lead && !app && campaign.sales_destination === 'WEBSITE' && campaign.catalog_type === 'ECOMMERCE';
  if (
    campaign.objective_type !== (lead ? 'LEAD_GENERATION' : appPromo ? 'APP_PROMOTION' : 'WEB_CONVERSIONS') ||
    (campaign.is_search_campaign === true && !searchOk)
  )
    invalid(
      'campaign_id',
      'Smart+ campaign ' +
        b.campaign_id +
        (lead
          ? ' is not a lead generation catalog campaign without Search (the lead generic ad groups built here).'
          : ' is not a sales catalog campaign without Search (a sales to a website campaign with an e-commerce catalog may be Search), nor an app promotion catalog campaign (the catalog ad groups built here).'),
    );
  // A website ad group with `app_config` is the ad group of a website and app (WEB_AND_APP) campaign; without it, of a website one.
  const destination = lead
      ? 'LEAD'
      : appPromo
        ? 'APP_PROMOTION'
        : app
          ? 'APP'
          : b.app_config !== undefined
            ? 'WEB_AND_APP'
            : 'WEBSITE',
    allowed = lead ? leadCatalogTypes : appPromo ? appCatalogTypes : (catalogCampaignTypes[destination] ?? []);
  if (!lead && !app && campaign.sales_destination === 'WEB_AND_APP' && b.app_config === undefined)
    invalid(
      'app_config',
      'Smart+ campaign ' +
        b.campaign_id +
        ' is a website and app (WEB_AND_APP) catalog campaign: its ad groups need app_config, the one or two apps (an Android app, an iOS app, or both) from /app/list/.' +
        appListNote(state),
    );
  if ((!lead && !appPromo && campaign.sales_destination !== destination) || !has(campaign.catalog_type, allowed))
    invalid(
      'campaign_id',
      'Smart+ campaign ' +
        b.campaign_id +
        (lead
          ? ' is not a lead generic catalog campaign (' +
            allowed.join(', ') +
            '): an Instant Form ad group belongs to one.'
          : appPromo
            ? ' is not an app promotion catalog campaign (' +
              allowed.join(', ') +
              '): an app ad group of one belongs to it.'
            : ' is not a catalog campaign with sales_destination ' +
              destination +
              ' (' +
              allowed.join(', ') +
              '): ' +
              (app ? 'an app ad group (APP_ANDROID or APP_IOS)' : 'a website ad group') +
              ' belongs to one.'),
    );
  const spec = obj(b.targeting_spec) ? b.targeting_spec : {};
  if (appPromo) {
    // "product_source: CATALOG" is required for the app online-to-offline and app travel ad groups, and they take no app_targeting_type (the guides, read 2026-12-05).
    if (b.product_source !== 'CATALOG')
      invalid(
        'product_source',
        'An app promotion catalog ad group needs product_source CATALOG (AMCP sets it when it can read the campaign; send it yourself if that read failed).',
      );
    if (spec.app_targeting_type !== undefined)
      invalid(
        'targeting_spec/app_targeting_type',
        'app_targeting_type belongs to the app ad groups of a Sales to an app catalog campaign.',
      );
  } else if (app && b.product_source === 'CATALOG') assertSalesAppTargeting(b, spec, invalid);
  // Shopping ads retargeting: "objective_type is WEB_CONVERSIONS, sales_destination is WEB_AND_APP, WEBSITE, or APP, catalog_type is ECOMMERCE" (create-an-upgraded-smart-ad-group).
  const retargeting = shoppingRetargetingKeys.find(k => spec[k] !== undefined);
  if (retargeting && (lead || appPromo || campaign.catalog_type !== 'ECOMMERCE'))
    invalid(
      'targeting_spec/' + retargeting,
      'Shopping ads retargeting is valid only in the ad groups of a sales campaign with an e-commerce catalog (catalog_type ECOMMERCE).',
    );
  // "you cannot set this field to PURCHASE" under customer_lifecycle_strategy ACQUIRE_NEW_CUSTOMERS (create-an-upgraded-smart-ad-group): judged when the campaign row says it.
  if (
    campaign.customer_lifecycle_strategy === 'ACQUIRE_NEW_CUSTOMERS' &&
    Array.isArray(spec.included_custom_actions) &&
    spec.included_custom_actions.some(a => obj(a) && a.code === 'PURCHASE')
  )
    invalid(
      'targeting_spec/included_custom_actions',
      'Campaign ' +
        b.campaign_id +
        ' acquires new customers (ACQUIRE_NEW_CUSTOMERS): included_custom_actions takes no PURCHASE.',
    );
  const catalog = catalogStateOf(state);
  if (!catalog) throw new MirrorError('STATE_READ_FAILED', 'The catalog of the ad group was not read.', {});
  if (catalog.present !== true)
    throw stateMissing(
      'Catalog ' + b.catalog_id + ' is not a catalog of Business Center ' + b.catalog_authorized_bc_id + '.',
      {
        catalog_id: b.catalog_id,
      },
    );
  // The catalog's own record names its Business Center (get-catalogs: bc_info.bc_id): it must be the ad group's (review S3-6).
  if (
    catalog.bc_id !== null &&
    catalog.bc_id !== undefined &&
    String(catalog.bc_id) !== String(b.catalog_authorized_bc_id)
  )
    throw stateMissing(
      'Catalog ' + b.catalog_id + ' belongs to another Business Center than ' + b.catalog_authorized_bc_id + '.',
      {catalog_id: b.catalog_id},
    );
  const kinds = catalogKindsFor(campaign);
  // A kind that applies and a catalog that names no type cannot be judged (review S2-3): refused as unknown.
  if (kinds && typeof catalog.catalog_type !== 'string')
    throw new MirrorError(
      'STATE_READ_FAILED',
      'TikTok’s record of catalog ' + b.catalog_id + ' names no catalog type.',
      {},
    );
  if (kinds && typeof catalog.catalog_type === 'string' && !kinds.includes(catalog.catalog_type))
    invalid(
      'catalog_id',
      'Catalog ' +
        b.catalog_id +
        ' is a ' +
        catalog.catalog_type.replace(/[^A-Z_]/g, '') +
        ' catalog; a ' +
        type +
        ' campaign takes ' +
        kinds.join(', ') +
        '.',
    );
  // WEB_AND_APP: each app of app_config is one of the advertiser's (the app list of the review), at most one of each platform.
  const app_config = destination === 'WEB_AND_APP' ? appConfigRows(b, state, invalid) : undefined;
  return {
    catalog_id: b.catalog_id,
    catalog_authorized_bc_id: b.catalog_authorized_bc_id,
    name: typeof catalog.name === 'string' ? catalog.name : null,
    catalog_type: typeof catalog.catalog_type === 'string' ? catalog.catalog_type : null,
    campaign_catalog_type: type,
    destination,
    proof: 'read just now: /v1.3/catalog/get/ (the catalog is bound to this advertiser, or TikTok assigns it to it)',
    ...(appPromo
      ? {
          catalog_allowlist:
            'App online-to-offline and app travel catalog ads are allowlist-only at TikTok (live check pending): an advertiser that is not allowlisted is refused by TikTok and nothing is created. AMCP does not judge the allowlist; TikTok’s answer decides.',
        }
      : {}),
    ...(campaign.is_search_campaign === true
      ? {
          search:
            'A catalog Search ad group: search_keywords, MANUAL targeting and the TikTok placement alone (create-an-upgraded-smart-e-commerce-search-ads-campaign-for-web).',
        }
      : {}),
    ...targetingNotes(b, campaign, spec, app && !appPromo, appPromo),
    ...(lead && !documentedLead
      ? {
          catalog_warning:
            'TikTok’s guide documents a catalog only for Instant Form, Website and TikTok Direct Message lead ad groups; TikTok decides whether it accepts one on this ad group.',
        }
      : {}),
    // The lead generic guide's ad group tables say PLACEMENT_TIKTOK (review S3-6, 2026-12-05): another placement is sent, and TikTok decides.
    ...(lead &&
    b.placement_type === 'PLACEMENT_TYPE_NORMAL' &&
    Array.isArray(b.placements) &&
    b.placements.some(p => p !== 'PLACEMENT_TIKTOK')
      ? {
          placement_note:
            'TikTok’s lead generic catalog guide lists PLACEMENT_TIKTOK for these ad groups; the other placements are sent as named and TikTok decides.',
        }
      : {}),
    ...(app_config
      ? {
          apps: app_config,
          // What the guide says that AMCP sends without judging (create-upgraded-smart-catalog-ads-with-website-and-app-optimization, read 2026-12-05): the goals are
          // CONVERT and VALUE (VALUE with optimization_event SHOPPING), the ads’ landing page is a universal link or an Android App Link, and generic catalogs take IMAGE or
          // TEMPLATE_VIDEO media settings. TikTok’s answer decides; a custom identity of a non-Spark ad is qualified, in ad_configuration (r25-m4b-smartcreative).
          website_and_app_note: websiteAndAppNote,
        }
      : {}),
  };
}
const websiteAndAppNote =
  'The website and app guide lists the goals CONVERT, and VALUE with optimization_event SHOPPING; its ads’ landing page is an Apple universal link or an Android App Link, and a generic catalog’s media settings are IMAGE or TEMPLATE_VIDEO. AMCP sends what the request names and TikTok decides (live check pending).';
const appIdOk = (v: unknown) => /^[1-9][0-9]{0,31}$/.test(String(v));
/** The advertiser's own app list of a review, as the IDs and platforms the refusal names, so that nobody has to look them up (review S3-9 of 3a). */
const appListOf = (state: unknown[]): JsonObject[] =>
  state
    .flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.apps) ? s.data.apps : []))
    .filter((r: JsonObject) => obj(r) && appIdOk(r.app_id)) as JsonObject[];
/** What the refusal of a missing app_config says of the advertiser's apps: the IDs, always (r25-smartplus-catalog-4, S3-9; owner 2026-12-01). */
function appListNote(state: unknown[]): string {
  // The review reads /app/list/ only for an ad group that names app_config; discovery (`fillAppConfig`) reads it otherwise, and says the same words.
  if (!state.some(s => obj(s) && obj(s.data) && Array.isArray(s.data.apps))) return '';
  const rows = appListOf(state).slice(0, 10);
  return rows.length
    ? ' This advertiser lists: ' +
        rows
          .map(
            r =>
              String(r.app_id) + (typeof r.platform === 'string' ? ' (' + r.platform.replace(/[^A-Z]/g, '') + ')' : ''),
          )
          .join(', ') +
        '.'
    : ' TikTok lists no app for this advertiser (read /app/list/): add one in TikTok Events Manager first.';
}
/** The apps of an app_config as the review's app list proves them (each listed; at most one of each platform). */
function appConfigRows(b: JsonObject, state: unknown[], invalid: Invalid): JsonObject[] | undefined {
  if (!Array.isArray(b.app_config)) return undefined;
  const rows = appListOf(state),
    platforms: string[] = [],
    out: JsonObject[] = [];
  for (const a of b.app_config as JsonObject[]) {
    const row = rows.find(r => String(r.app_id) === a.app_id);
    if (!row)
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'App ' + String(a.app_id) + ' was not returned for the selected advertiser.',
        {app_id: a.app_id},
      );
    if (typeof row.platform === 'string') platforms.push(row.platform);
    out.push({app_id: a.app_id, platform: typeof row.platform === 'string' ? row.platform : null});
  }
  if (new Set(platforms).size !== platforms.length)
    invalid(
      'app_config',
      'app_config names two apps of one platform: it holds at most one Android app and one iOS app.',
    );
  return out;
}
/**
 * The website ad group of a website and app (WEB_AND_APP) campaign WITHOUT a catalog (create-upgraded-smart-non-catalog-ads-with-website-and-app-optimization, read
 * 2026-12-06: promotion_type WEBSITE, `app_config` "App IDs for an Android app, an iOS app, or both" from /app/list/, goals CONVERT or VALUE, a pixel). The campaign row says
 * whether app_config belongs; the apps are the advertiser's own, read just now. Undefined for an ad group outside a WEB_AND_APP campaign that names no app_config.
 */
export function plainAppConfigCheck(
  b: JsonObject,
  campaign: JsonObject,
  state: unknown[],
  invalid: Invalid,
): JsonObject | undefined {
  const wa = campaign.objective_type === 'WEB_CONVERSIONS' && campaign.sales_destination === 'WEB_AND_APP';
  if (b.app_config === undefined && !wa) return undefined;
  if (!wa)
    invalid(
      'app_config',
      'app_config belongs to the ad groups of a website and app (WEB_AND_APP) campaign; Smart+ campaign ' +
        b.campaign_id +
        ' is not one.',
    );
  if (b.app_config === undefined)
    invalid(
      'app_config',
      'Smart+ campaign ' +
        b.campaign_id +
        ' is a website and app (WEB_AND_APP) campaign: its ad groups need app_config, the one or two apps (an Android app, an iOS app, or both) from /app/list/.' +
        appListNote(state),
    );
  return {destination: 'WEB_AND_APP', apps: appConfigRows(b, state, invalid), website_and_app_note: websiteAndAppNote};
}
/** The reads of a catalog ad group's review: its catalog (the catalog family's own read, so that the scope check and the assignment re-read apply). */
export function catalogAdgroupReads(b: JsonObject) {
  return b.catalog_id !== undefined && idOk(b.catalog_id) && idOk(b.catalog_authorized_bc_id)
    ? tiktokCatalogReadSpecs(String(b.catalog_authorized_bc_id), String(b.catalog_id))
    : [];
}

// ---- The ad -------------------------------------------------------------------------------------------------------------------

const specificTypes = ['ALL', 'PRODUCT_SET', 'CUSTOMIZED_PRODUCTS', 'UNSET'];
// Verified for generic catalogs (r25-smartplus-catalog-rest, review S4; pages read 2026-12-05): the lead generic guide gives the catalog video from the catalog's product
// video URLs (VIDEO), the Sales to an app guide lists IMAGE and TEMPLATE_VIDEO for GENERIC, and the create-an-upgraded-smart-ad enum names VIDEO, IMAGE and TEMPLATE_VIDEO
// for "E-commerce, entertainment, generic, or online-to-offline" catalogs. MULTI_SHOW belongs to streaming ads and is not built.
const mediaSettings = ['VIDEO', 'IMAGE', 'TEMPLATE_VIDEO'];
const carouselSettings = ['IMAGE_CAROUSEL', 'COLLAGE_CAROUSEL', 'SINGLE_IMAGE'];
/** The catalog tags of an e-commerce catalog's product information (create-an-upgraded-smart-ad, catalog_tag_list scenario 1). */
const ecommerceTags = ['PRICE', 'STRIKETHROUGH_PRICE', 'DISCOUNT', 'FREE_SHIPPING'];
const cardTypes = [
  'PRODUCT_CARD',
  'PRODUCT_TILE',
  'PRODUCT_INFO_CARD',
  'PRODUCT_SHOWCASE_TILE',
  'ANCHOR',
  'CAROUSEL_LABEL',
];
/** The keys of `ad_configuration` that a catalog ad adds to a create (a patch of an edit never takes them). */
export const catalogConfigKeys: readonly string[] = [
  'product_set_id',
  'product_ids',
  'sku_ids',
  'catalog_creative_info',
  'deeplink_utm_params',
  'identity_type',
  'identity_id',
  'identity_authorized_bc_id',
  // The lead generic catalog creatives' product display fields (create-upgraded-smart-lead-generic-catalog-ads, read 2026-12-05).
  'product_display_field_list',
  // r25-m4b-smartcreative (A10): the automatic disclaimers of an Auto-Model catalog ad; their rules are src/tiktok-smart-plus-creative-extras.ts's.
  'auto_disclaimer_types',
];
/** What `product_display_field_list` takes: at most two of these (the lead generic guide's table, read 2026-12-05). */
const productDisplayFields = [
  'RATING',
  'SALE_PRICE',
  'PRICE',
  'DESCRIPTION',
  'ADDRESS_CITY',
  'ADDRESS_REGION',
  'ADDRESS_STREET',
  'CUSTOM_LABEL_0',
  'CUSTOM_LABEL_1',
  'CUSTOM_LABEL_2',
];
/**
 * Whether a catalog creative list is the lead generic kind: its carousel names the identity itself ("For Spark Ads identities, specify values to identity_type
 * and identity_id within the creative_info object"), where a sales catalog carousel's identity is in ad_configuration.
 */
export const leadCreative = (list: unknown): boolean => leadCreativeInfo(list)?.identity_type !== undefined;
/** The catalog carousel's creative_info of a catalog creative list (the entry with ad_format CATALOG_CAROUSEL: a single video beside it is another entry), or undefined. */
export const leadCreativeInfo = (list: unknown): JsonObject | undefined => {
  const one = Array.isArray(list)
    ? list.find(c => obj(c) && obj(c.creative_info) && c.creative_info.ad_format === 'CATALOG_CAROUSEL')
    : undefined;
  return obj(one) && obj(one.creative_info) ? one.creative_info : undefined;
};
/** The end card image ID of a lead generic catalog carousel, or undefined. */
const imagesOfCarousel = (list: unknown): string | undefined => {
  const ci = leadCreativeInfo(list);
  return ci && Array.isArray(ci.image_info) && obj(ci.image_info[0]) && typeof ci.image_info[0].web_uri === 'string'
    ? ci.image_info[0].web_uri
    : undefined;
};
/** Whether the request is a catalog creative ad (`catalog_creative_toggle` true): its creative_list is the catalog carousel, not posts or uploads. */
export const catalogCreative = (b: JsonObject): boolean =>
  obj(b.ad_configuration) && b.ad_configuration.catalog_creative_toggle === true;
/**
 * The creative_list of a catalog creative ad ("Create an Upgraded Smart+ Ad": "If you set this field to true in Upgraded Smart+ Web Ads using the catalog
 * carousel format, you need to provide a creative_info with only music_info", with ad_format CATALOG_CAROUSEL; the guides' examples). One catalog
 * carousel, no identity inside (Spark identities name theirs in ad_configuration for catalog creatives), and, since r25-smartplus-catalog-3b, single videos beside it
 * (create-upgraded-smart-e-commerce-catalog-ads, read 2026-12-05: `{"creative_info": {"ad_format": "SINGLE_VIDEO", "video_info": {"video_id"}, "image_info": [{"web_uri"}]}}`,
 * with `ad_text_list` on the ad). The page names no count for them beside the carousel: the 1 to 50 of a list without the toggle is the cap here, and whether TikTok accepts a
 * Spark identity's upload there is for the live check.
 */
/**
 * A single video beside the catalog carousel (the guides' examples; the lead generic guide too, "Catalog carousel and single video", review S3-7 of 3a): an upload (video_info
 * and one cover, Spark Ads Push) or a video post (tiktok_item_id, Spark Ads Pull), with or without the Spark identity inside the creative ("For Spark Ads identities, specify
 * values for identity_type and identity_id within the creative_info object"); a post needs one. The identity is read by the review as for any Spark Ad (review S1-1 of 3b).
 */
export function catalogSingleVideoOk(e: unknown, upload?: boolean): boolean {
  const ci =
    obj(e) && Object.keys(e).every(k => k === 'creative_info') && obj(e.creative_info) ? e.creative_info : undefined;
  if (
    !ci ||
    !Object.keys(ci).every(k =>
      [
        'ad_format',
        'video_info',
        'image_info',
        'tiktok_item_id',
        'identity_type',
        'identity_id',
        'identity_authorized_bc_id',
      ].includes(k),
    ) ||
    ci.ad_format !== 'SINGLE_VIDEO'
  )
    return false;
  const named = ['identity_type', 'identity_id', 'identity_authorized_bc_id'].some(k => ci[k] !== undefined);
  if (
    named &&
    !(
      has(ci.identity_type, ['TT_USER', 'BC_AUTH_TT', 'AUTH_CODE']) &&
      typeof ci.identity_id === 'string' &&
      /^[A-Za-z0-9_-]{1,64}$/.test(ci.identity_id) &&
      (ci.identity_type === 'BC_AUTH_TT') === (ci.identity_authorized_bc_id !== undefined) &&
      (ci.identity_authorized_bc_id === undefined || /^[1-9][0-9]{0,31}$/.test(String(ci.identity_authorized_bc_id)))
    )
  )
    return false;
  if (ci.tiktok_item_id !== undefined)
    return (
      upload !== true &&
      named &&
      ci.video_info === undefined &&
      ci.image_info === undefined &&
      /^[1-9][0-9]{0,31}$/.test(String(ci.tiktok_item_id))
    );
  return (
    upload !== false &&
    obj(ci.video_info) &&
    Object.keys(ci.video_info).every(k => k === 'video_id') &&
    typeof ci.video_info.video_id === 'string' &&
    videoIdPattern.test(ci.video_info.video_id) &&
    Array.isArray(ci.image_info) &&
    ci.image_info.length === 1 &&
    obj(ci.image_info[0]) &&
    Object.keys(ci.image_info[0]).every(k => k === 'web_uri') &&
    imageId(ci.image_info[0].web_uri)
  );
}
export function checkCatalogCreatives(
  list: unknown,
  found: Violation[],
  rule: Rule,
  invalid: Invalid,
  texts?: unknown,
): void {
  const carousel = (e: unknown) => {
    const ci =
      obj(e) && Object.keys(e).every(k => k === 'creative_info') && obj(e.creative_info) ? e.creative_info : undefined;
    return (
      !!ci &&
      Object.keys(ci).every(k => k === 'ad_format' || k === 'music_info') &&
      ci.ad_format === 'CATALOG_CAROUSEL' &&
      obj(ci.music_info) &&
      Object.keys(ci.music_info).every(k => k === 'music_id') &&
      typeof ci.music_info.music_id === 'string' &&
      musicIdPattern.test(ci.music_info.music_id)
    );
  };
  const video = catalogSingleVideoOk;
  const listed = rule(found, () => {
    const entries = Array.isArray(list) ? list : [];
    const carousels = entries.filter(carousel).length,
      videos = entries.filter(e => video(e)).length;
    // "Single video: Specify a total of 1 to 50 items" (create-upgraded-smart-e-commerce-catalog-ads): the videos are counted without the carousel (review S2-2).
    if (carousels !== 1 || carousels + videos !== entries.length || videos > maxCreatives)
      invalid(
        'creative_list',
        'With catalog_creative_toggle true, creative_list is one catalog carousel, [{"creative_info": {"ad_format": "CATALOG_CAROUSEL", "music_info": {"music_id": "<a piece of music for catalog carousels>"}}}], and may add single videos: an upload, {"creative_info": {"ad_format": "SINGLE_VIDEO", "video_info": {"video_id": "<a video of the library>"}, "image_info": [{"web_uri": "<its cover>"}]}}, or a video post, {"creative_info": {"ad_format": "SINGLE_VIDEO", "tiktok_item_id": "<a post>", "identity_type", "identity_id"}} (up to ' +
          maxCreatives +
          '); the identity of the catalog creatives is in ad_configuration, and a single video may name its own Spark identity.',
      );
  });
  // The ad texts of the uploaded single videos ("ad_text_list" beside them, 1 to 5; a post uses its own text): their shape is `checkAdTexts`'s; here only that they are there.
  if (listed && Array.isArray(list) && list.some(e => video(e, true)))
    rule(found, () => {
      if (texts === undefined)
        invalid(
          'ad_text_list',
          'Single videos beside the catalog carousel need ad_text_list: 1-' + maxAdTexts + ' ad texts, each {ad_text}.',
        );
    });
}
/**
 * The creative_list of a lead generic catalog creative ad (create-upgraded-smart-lead-generic-catalog-ads, read 2026-12-05, "catalog_creative_toggle true"): the
 * catalog carousel names its Spark identity itself (identity_type, identity_id and, for BC_AUTH_TT, identity_authorized_bc_id), one end card image ("image_info:
 * one end card image ... is_carousel_usable true") and a music ("music_info ... valid for Catalog Carousel Ads"). The guide's example also lists single videos
 * beside the carousel ("video_info ... Optional"), built since r25-smartplus-catalog-4 with the AUTH_CODE identity the Website and Instant Form row lists.
 */
export function checkLeadCatalogCreatives(
  list: unknown,
  found: Violation[],
  rule: Rule,
  invalid: Invalid,
  texts?: unknown,
): void {
  // The carousel is the one entry with ad_format CATALOG_CAROUSEL; single videos beside it are allowed (the guide's combination "Catalog carousel and single video",
  // review S3-7 of 3a; r25-smartplus-catalog-4), as beside a sales carousel (`checkCatalogCreatives`).
  const entries = Array.isArray(list) ? list : [],
    isCarousel = (e: unknown) => obj(e) && obj(e.creative_info) && e.creative_info.ad_format === 'CATALOG_CAROUSEL',
    carousels = entries.filter(isCarousel),
    videos = entries.filter(e => catalogSingleVideoOk(e));
  rule(found, () => {
    const one = carousels.length === 1 && obj(carousels[0]) ? carousels[0] : undefined,
      ci =
        one && Object.keys(one).every(k => k === 'creative_info') && obj(one.creative_info)
          ? one.creative_info
          : undefined;
    const keys = ['ad_format', 'identity_type', 'identity_id', 'identity_authorized_bc_id', 'image_info', 'music_info'];
    if (
      carousels.length + videos.length !== entries.length ||
      videos.length > maxCreatives ||
      !ci ||
      Object.keys(ci).some(k => !keys.includes(k)) ||
      ci.ad_format !== 'CATALOG_CAROUSEL' ||
      !obj(ci.music_info) ||
      Object.keys(ci.music_info).some(k => k !== 'music_id') ||
      typeof ci.music_info.music_id !== 'string' ||
      !musicIdPattern.test(ci.music_info.music_id) ||
      // The end card image is the lead generic guide's ("both image_info and music_info are required"); the website and app guide's carousel has music only, so
      // the shape takes it as optional and the state requires it of a lead ad group (`catalogAdPrerequisites`).
      (ci.image_info !== undefined &&
        (!Array.isArray(ci.image_info) ||
          ci.image_info.length !== 1 ||
          !obj(ci.image_info[0]) ||
          Object.keys(ci.image_info[0]).some(k => k !== 'web_uri') ||
          typeof ci.image_info[0].web_uri !== 'string' ||
          !/^[^\s]{1,256}$/.test(ci.image_info[0].web_uri)))
    )
      invalid(
        'creative_list',
        'With catalog_creative_toggle true and a Spark identity in the carousel (a lead generic or website and app catalog ad), creative_list is one catalog carousel: [{"creative_info": {"ad_format": "CATALOG_CAROUSEL", "identity_type": "TT_USER", "identity_id": "<the TikTok account>", "image_info": [{"web_uri": "<the end card image ID, which a lead generic ad needs>"}], "music_info": {"music_id": "<a piece of music for catalog carousels>"}}}] (a BC_AUTH_TT identity adds identity_authorized_bc_id), and may add single videos beside it (up to ' +
          maxCreatives +
          '): {"creative_info": {"ad_format": "SINGLE_VIDEO", "video_info": {"video_id": "<a video of the library>"}, "image_info": [{"web_uri": "<its cover>"}]}}, or a video post with its identity.',
      );
  });
  // The ad texts of the uploaded single videos (1 to 5; a post uses its own): their shape is `checkAdTexts`'s, here only that they are there.
  if (videos.some(e => catalogSingleVideoOk(e, true)))
    rule(found, () => {
      if (texts === undefined)
        invalid(
          'ad_text_list',
          'Single videos beside the catalog carousel need ad_text_list: 1-' + maxAdTexts + ' ad texts, each {ad_text}.',
        );
    });
  rule(found, () => {
    const ci = leadCreativeInfo(list);
    // AUTH_CODE is listed for the Website and Instant Form identity (the lead generic guide, review S3-7 of 3a); a custom identity of a non-Spark ad sits in ad_configuration.
    if (ci && !has(ci.identity_type, ['TT_USER', 'BC_AUTH_TT', 'AUTH_CODE']))
      invalid(
        'creative_list/identity_type',
        'A catalog carousel with its identity in creative_info runs as a Spark Ad: identity_type is TT_USER, BC_AUTH_TT or AUTH_CODE here (a custom identity of a non-Spark ad is named in ad_configuration).',
      );
  });
  rule(found, () => {
    const ci = leadCreativeInfo(list);
    if (ci && (typeof ci.identity_id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(ci.identity_id)))
      invalid('creative_list/identity_id', 'identity_id must be the TikTok account identity the ad runs as.');
  });
  rule(found, () => {
    const ci = leadCreativeInfo(list);
    if (
      ci &&
      has(ci.identity_type, ['TT_USER', 'BC_AUTH_TT', 'AUTH_CODE']) &&
      ((ci.identity_type === 'BC_AUTH_TT') !== (ci.identity_authorized_bc_id !== undefined) ||
        (ci.identity_authorized_bc_id !== undefined &&
          !/^[1-9][0-9]{0,31}$/.test(String(ci.identity_authorized_bc_id))))
    )
      invalid(
        'creative_list/identity_authorized_bc_id',
        'identity_authorized_bc_id is the Business Center ID, required for BC_AUTH_TT and only for it.',
      );
  });
}
/** The shape rules of the catalog keys of an ad create's `ad_configuration`; the campaign and the catalog decide the rest (`catalogAdPrerequisites`). */
export function checkCatalogConfiguration(
  c: JsonObject,
  at: string,
  found: Violation[],
  rule: Rule,
  invalid: Invalid,
  /** The creatives are the lead generic kind (`leadCreative`): their identity is in the carousel, and product information is the generic one. */
  lead = false,
): void {
  const toggle = c.catalog_creative_toggle === true;
  rule(found, () => {
    if (c.product_specific_type !== undefined && !has(c.product_specific_type, specificTypes))
      invalid(at + 'product_specific_type', 'product_specific_type is ALL, PRODUCT_SET, CUSTOMIZED_PRODUCTS or UNSET.');
  });
  rule(found, () => {
    const kind = c.product_specific_type;
    if (kind === 'PRODUCT_SET') {
      if (!idOk(c.product_set_id))
        invalid(
          at + 'product_set_id',
          'PRODUCT_SET needs product_set_id, the ID of a product set of the catalog (AMCP fills it in when the catalog has exactly one).',
        );
    } else if (c.product_set_id !== undefined)
      invalid(at + 'product_set_id', 'product_set_id goes with product_specific_type PRODUCT_SET.');
    const ids = ['product_ids', 'sku_ids'].filter(k => c[k] !== undefined);
    if (kind === 'CUSTOMIZED_PRODUCTS') {
      const list = ids.length === 1 ? c[ids[0]!] : undefined;
      if (
        !Array.isArray(list) ||
        !list.length ||
        list.length > 20 ||
        !list.every(idOk) ||
        new Set(list).size !== list.length
      )
        invalid(
          at + (ids[0] ?? 'product_ids'),
          'CUSTOMIZED_PRODUCTS needs one list of 1 to 20 unique product IDs: product_ids (single-country catalog) or sku_ids (multi-country catalog).',
        );
    } else if (ids.length) invalid(at + ids[0]!, ids[0] + ' goes with product_specific_type CUSTOMIZED_PRODUCTS.');
  });
  rule(found, () => {
    if (c.catalog_creative_toggle !== undefined && typeof c.catalog_creative_toggle !== 'boolean')
      invalid(at + 'catalog_creative_toggle', 'catalog_creative_toggle must be true or false.');
  });
  // r25-m4b-smartcreative (A4): a non-Spark ad under a custom identity names it in ad_configuration without catalog creatives
  // (src/tiktok-smart-plus-creative-extras.ts holds its rules); a Spark identity there stays refused.
  for (const k of ['identity_type', 'identity_id', 'identity_authorized_bc_id'])
    if ((!toggle || lead) && c[k] !== undefined && !(!toggle && !lead && c.identity_type === 'CUSTOMIZED_USER'))
      rule(found, () =>
        invalid(
          at + k,
          lead
            ? k + ' of a lead generic catalog creative is in its carousel’s creative_info, not in ad_configuration.'
            : k +
                ' goes with catalog creatives (catalog_creative_toggle true): a Spark Ad of posts or uploads names its identity in creative_list.',
        ),
      );
  // The identity of the catalog creatives: one rule for each field (r25-smartplus-catalog-rest, review S4); the Business Center rule reads the type, so it runs
  // only when the type held. The old first refusal (type, then ID, then Business Center) is kept.
  if (toggle && !lead) {
    const typed = rule(found, () => {
      // CUSTOMIZED_USER (a non-Spark identity) is named in ad_configuration (create-upgraded-smart-non-catalog-ads-with-website-and-app-optimization and its catalog
      // guide, read 2026-12-05 and 2026-12-06; r25-smartplus-catalog-4, review S2-4 of 3a): the campaign decides whether TikTok takes it, and its answer stands.
      if (!has(c.identity_type, ['TT_USER', 'BC_AUTH_TT', 'CUSTOMIZED_USER']))
        invalid(
          at + 'identity_type',
          'A catalog creative ad names its identity in ad_configuration: identity_type is TT_USER, BC_AUTH_TT or CUSTOMIZED_USER.',
        );
    });
    rule(found, () => {
      if (typeof c.identity_id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(c.identity_id))
        invalid(at + 'identity_id', 'identity_id must be the TikTok account identity the ad runs as.');
    });
    if (typed)
      rule(found, () => {
        if (
          (c.identity_type === 'BC_AUTH_TT') !== (c.identity_authorized_bc_id !== undefined) ||
          (c.identity_authorized_bc_id !== undefined && !/^[1-9][0-9]{0,31}$/.test(String(c.identity_authorized_bc_id)))
        )
          invalid(
            at + 'identity_authorized_bc_id',
            'identity_authorized_bc_id is the Business Center ID, required for BC_AUTH_TT and only for it.',
          );
      });
  }
  // catalog_creative_info: its rules one by one; the rules that read the media settings run only when they held.
  if (c.catalog_creative_info !== undefined) {
    rule(found, () => {
      if (!toggle)
        invalid(at + 'catalog_creative_info', 'catalog_creative_info goes with catalog_creative_toggle true.');
    });
    const info = c.catalog_creative_info;
    const shaped = rule(found, () => {
      if (
        !obj(info) ||
        Object.keys(info).some(
          k => !['catalog_media_settings', 'catalog_template_video_id', 'catalog_carousel_settings'].includes(k),
        )
      )
        invalid(
          at + 'catalog_creative_info',
          'catalog_creative_info holds catalog_media_settings, catalog_template_video_id and catalog_carousel_settings only.',
        );
    });
    if (shaped && obj(info)) {
      const media = info.catalog_media_settings,
        template = info.catalog_template_video_id,
        carousel = info.catalog_carousel_settings;
      const mediaHeld = rule(found, () => {
        if (media !== undefined && !uniqueOf(media, mediaSettings, 1, 3))
          invalid(
            at + 'catalog_creative_info.catalog_media_settings',
            'catalog_media_settings lists one to three of VIDEO, IMAGE and TEMPLATE_VIDEO.',
          );
      });
      if (mediaHeld) {
        rule(found, () => {
          if (
            template !== undefined &&
            (!idOk(template) || !(Array.isArray(media) && media.includes('TEMPLATE_VIDEO')))
          )
            invalid(
              at + 'catalog_creative_info.catalog_template_video_id',
              'catalog_template_video_id is the ID of a video template of the catalog and goes with TEMPLATE_VIDEO in catalog_media_settings.',
            );
        });
        rule(found, () => {
          if (
            carousel !== undefined &&
            (!uniqueOf(carousel, carouselSettings, 1, 3) || !(Array.isArray(media) && media.includes('IMAGE')))
          )
            invalid(
              at + 'catalog_creative_info.catalog_carousel_settings',
              'catalog_carousel_settings lists one to three of IMAGE_CAROUSEL, COLLAGE_CAROUSEL and SINGLE_IMAGE, and goes with IMAGE in catalog_media_settings.',
            );
        });
      }
    }
  }
  if (c.deeplink_utm_params !== undefined)
    rule(found, () => {
      const u = c.deeplink_utm_params;
      if (
        !Array.isArray(u) ||
        !u.length ||
        u.length > 14 ||
        !u.every(
          p =>
            obj(p) &&
            Object.keys(p).every(k => k === 'key' || k === 'value') &&
            typeof p.key === 'string' &&
            p.key.trim() !== '' &&
            [...p.key].length <= 100 &&
            typeof p.value === 'string' &&
            [...p.value].length <= 600,
        )
      )
        invalid(
          at + 'deeplink_utm_params',
          'deeplink_utm_params holds 1-14 {key,value} pairs (keys up to 100 characters, values up to 600).',
        );
    });
  // The lead generic catalog creatives (create-upgraded-smart-lead-generic-catalog-ads, read 2026-12-05): "product_info_enabled: CATALOG", up to two product display
  // fields, and up to two GENERIC_* catalog tags ("three only if both GENERIC_PRICE and GENERIC_SALE_PRICE are included").
  if (c.product_display_field_list !== undefined)
    rule(found, () => {
      if (!(toggle && lead))
        invalid(
          at + 'product_display_field_list',
          'product_display_field_list goes with lead generic catalog creatives (catalog_creative_toggle true with the carousel’s identity in its creative_info).',
        );
      if (!uniqueOf(c.product_display_field_list, productDisplayFields, 1, 2))
        invalid(
          at + 'product_display_field_list',
          'product_display_field_list lists one or two of ' + productDisplayFields.join(', ') + '.',
        );
    });
  // The product information of the catalog mode, wherever the identity sits (the website and app guide's generic catalog sends CUSTOMIZED_USER in ad_configuration with
  // GENERIC_* tags and product cards; r25-smartplus-catalog-4, review S1-2). The kind of tags and cards the catalog takes is the state's (`productInformation`, by catalog_type).
  if (c.product_info_enabled === 'CATALOG' && obj(c.product_info))
    rule(found, () => {
      const info = c.product_info as JsonObject,
        tags = info.catalog_tag_list,
        listed = Array.isArray(tags) && tags.length > 0,
        // Each path keeps its old default: the lead one is e-commerce only when every tag is an e-commerce tag, any other path is GENERIC only when every tag is a GENERIC_ one
        // (so an e-commerce ad with a bad tag list hears the e-commerce message it always did).
        ecommerceKind = lead
          ? listed && (tags as unknown[]).every(t => has(t, ecommerceTags))
          : !(listed && (tags as unknown[]).every(t => typeof t === 'string' && t.startsWith('GENERIC_'))),
        other = Object.keys(info).find(k => k !== 'catalog_tag_list' && k !== 'product_card_type');
      if (other)
        invalid(
          at + 'product_info.' + (/^[a-z_]{1,64}$/.test(other) ? other : 'key'),
          'The catalog version of product information takes catalog_tag_list and product_card_type only.',
        );
      if (ecommerceKind) {
        if (tags !== undefined && !uniqueOf(tags, ecommerceTags, 1, 4))
          invalid(
            at + 'product_info.catalog_tag_list',
            'catalog_tag_list lists up to four of ' + ecommerceTags.join(', ') + ' for an e-commerce catalog.',
          );
      } else if (
        tags !== undefined &&
        !(
          Array.isArray(tags) &&
          tags.length >= 1 &&
          tags.length <= 3 &&
          new Set(tags).size === tags.length &&
          tags.every(t => typeof t === 'string' && /^GENERIC_[A-Z0-9_]{1,40}$/.test(t)) &&
          (tags.length < 3 || (tags.includes('GENERIC_PRICE') && tags.includes('GENERIC_SALE_PRICE')))
        )
      )
        invalid(
          at + 'product_info.catalog_tag_list',
          'catalog_tag_list lists up to two GENERIC_* tags of the catalog (GENERIC_RATING, GENERIC_PRICE and so on); three only when GENERIC_PRICE and GENERIC_SALE_PRICE are both listed.',
        );
      // After the tags, as both old paths judged them first.
      if (info.product_card_type !== undefined && !uniqueOf(info.product_card_type, cardTypes, 1, cardTypes.length))
        invalid(
          at + 'product_info.product_card_type',
          'product_card_type lists at least one of ' + cardTypes.join(', ') + '.',
        );
    });
}

// ---- Edits of a catalog ad ----------------------------------------------------------------------------------------------------

/**
 * Edits of the catalog keys of an ad (r25-smartplus-catalog-3a; "Update an Upgraded Smart+ Ad", update-an-upgraded-smart-ad, read 2026-12-05). The ad's own live read
 * says it holds a catalog: its `product_specific_type` is ALL, PRODUCT_SET or CUSTOMIZED_PRODUCTS (UNSET without a catalog). Every key the read returns is restated
 * at its read value (src/tiktok-smart-plus-restate.ts), and only a key the caller changed is judged here, by the page's own limits: `product_set_id` is "Required
 * when product_specific_type is PRODUCT_SET", `product_ids` and `sku_ids` hold at most 20, "you cannot update catalog_creative_toggle to false", "you cannot update
 * catalog_media_settings to remove the value IMAGE" and "cannot subsequently update catalog_carousel_settings to an empty list". A key the read does not return is never
 * guessed, and the page does not say that an omitted key is cleared, so a type change that would leave the old type's key behind is refused with the keys to change.
 * That a product, set or template exists is TikTok's to say on an edit (the review reads no catalog for it).
 */
export const catalogEditKeys: readonly string[] = [
  'product_specific_type',
  'product_set_id',
  'product_ids',
  'sku_ids',
  'catalog_creative_toggle',
  'catalog_creative_info',
  'product_info_enabled',
];
/** Whether the ad's own read shows a catalog ad (its products are chosen, so its type is not UNSET). */
export const isCatalogAd = (current: JsonObject): boolean =>
  has(current.product_specific_type, ['ALL', 'PRODUCT_SET', 'CUSTOMIZED_PRODUCTS']);
/** The refusal of one changed catalog key of an edit, or undefined when it is qualified. `current` is the ad's read, `config` the configuration the edit ends with. */
export function catalogKeyChange(
  key: string,
  value: unknown,
  current: JsonObject,
  _config: JsonObject,
): Violation | undefined {
  const field = 'ad_configuration.' + key,
    fixable = (message: string): Violation => ({field, message});
  if (key === 'product_specific_type')
    return has(value, ['ALL', 'PRODUCT_SET', 'CUSTOMIZED_PRODUCTS'])
      ? undefined
      : fixable(
          'A catalog ad keeps product_specific_type ALL, PRODUCT_SET or CUSTOMIZED_PRODUCTS (UNSET is for an ad without a catalog).',
        );
  if (key === 'product_set_id')
    return idOk(value) ? undefined : fixable('product_set_id must be the ID of a product set of the catalog.');
  if (key === 'product_ids' || key === 'sku_ids')
    return Array.isArray(value) &&
      value.length >= 1 &&
      value.length <= 20 &&
      value.every(idOk) &&
      new Set(value).size === value.length
      ? undefined
      : fixable(key + ' lists 1 to 20 different product IDs of the catalog (the update page: "Max size: 20").');
  // The catalog creatives of an ad are not edited here (review S2-3, 2026-12-05): a change of the toggle or of catalog_creative_info is refused as not qualified,
  // since the creative_list changes with them and the sub-keys would have to be merged from the read. The one limit the page states is quoted with its condition.
  const notQualified = (message: string, alternatives: Violation['alternatives']): Violation => ({
    field,
    message,
    kind: 'impossible',
    alternatives,
  });
  if (key === 'catalog_creative_toggle') {
    const heldMedia = obj(current.catalog_creative_info)
      ? current.catalog_creative_info.catalog_media_settings
      : undefined;
    return value === false && Array.isArray(heldMedia) && heldMedia.length
      ? notQualified(
          'catalog_creative_toggle cannot be updated to false: TikTok’s update page says "If catalog_media_settings is specified during ad creation, you cannot update catalog_creative_toggle to false" (update-an-upgraded-smart-ad, read 2026-12-05), and this ad holds catalog_media_settings.',
          [
            {
              kind: 'api_limit',
              text: 'API limit: TikTok’s update does not turn the catalog creatives off for an ad created with catalog_media_settings. A new ad created with catalog_creative_toggle false has none.',
            },
          ],
        )
      : // A switch between catalog creatives and posts or uploads changes the kind of ad (its creative_list changes with it): refused with the fix, a new ad (r25-smartplus-catalog-4).
        notQualified(
          'catalog_creative_toggle is not switched in an edit: an ad with catalog creatives and an ad of posts or uploads are two kinds of ad, and the ad’s creative_list changes with the switch.',
          [
            {
              kind: 'not_qualified',
              text:
                'Create a new ad in the same ad group with catalog_creative_toggle ' +
                String(value === true) +
                ' and its own creatives (tiktok_smart_plus_ad_create); the ad that is there stays as it is.',
            },
          ],
        );
  }
  if (key === 'product_info_enabled')
    return value === 'CATALOG' || value === 'UNSET'
      ? undefined
      : fixable('A catalog ad uses product_info_enabled CATALOG or UNSET: NON_CATALOG is for ads without a catalog.');
  if (key === 'catalog_creative_info') return catalogCreativeInfoChange(value, current, field, notQualified);
  return undefined;
}
/**
 * An edit of `catalog_creative_info` of an ad that holds catalog creatives (r25-smartplus-catalog-4, review S2-3 of 3a). The sub-keys the caller leaves out are the read's
 * (`restateConfiguration` merges them), so `value` is the whole object the edit ends with, judged by the update page's conditions (update-an-upgraded-smart-ad, read
 * 2026-12-05) and no broader: "you cannot update catalog_media_settings to remove the value IMAGE" holds "if catalog_carousel_settings is specified during ad creation",
 * and the carousel list "cannot subsequently" be updated to an empty list. A catalog_creative_info on an ad whose read holds no catalog creatives is a switch of kind.
 */
function catalogCreativeInfoChange(
  value: unknown,
  current: JsonObject,
  field: string,
  notQualified: (message: string, alternatives: Violation['alternatives']) => Violation,
): Violation | undefined {
  const fixable = (message: string): Violation => ({field, message});
  if (current.catalog_creative_toggle !== true)
    return notQualified(
      'catalog_creative_info goes with catalog creatives (catalog_creative_toggle true), which this ad does not hold; AMCP does not turn them on in an edit (a different kind of ad).',
      [
        {
          kind: 'not_qualified',
          text: 'Create a new ad in the same ad group with catalog_creative_toggle true and its catalog creatives (tiktok_smart_plus_ad_create).',
        },
      ],
    );
  const held = obj(current.catalog_creative_info) ? current.catalog_creative_info : {},
    info = obj(value) ? value : undefined;
  if (
    !info ||
    Object.keys(info).some(
      k => !['catalog_media_settings', 'catalog_template_video_id', 'catalog_carousel_settings'].includes(k),
    )
  )
    return fixable(
      'catalog_creative_info holds catalog_media_settings, catalog_template_video_id and catalog_carousel_settings only.',
    );
  // Only what the caller changed is judged: the merged value also holds the read's own sub-keys (`restateConfiguration`), which are never re-judged (a value the read
  // returned is never refused), and the update page's two limits on the carousel ("specified during ad creation") are TikTok's to answer: the read does not prove how
  // the ad was created (its defaults "vary based on your account eligibility"), so they are not refused here (review S2-4).
  const changed = (k: string) => info[k] !== undefined && JSON.stringify(info[k]) !== JSON.stringify(held[k]);
  const media = info.catalog_media_settings,
    template = info.catalog_template_video_id,
    carousel = info.catalog_carousel_settings;
  // The page: you cannot update catalog_media_settings to an empty list.
  if (Array.isArray(media) && media.length === 0 && changed('catalog_media_settings'))
    return notQualified(
      'catalog_media_settings cannot be updated to an empty list (update-an-upgraded-smart-ad, read 2026-12-05).',
      [{kind: 'api_limit', text: 'API limit: TikTok’s update does not empty the media settings of an ad.'}],
    );
  // MULTI_SHOW is in the update page's enum (a read may return it); up to four values.
  if (changed('catalog_media_settings') && !uniqueOf(media, [...mediaSettings, 'MULTI_SHOW'], 1, 4))
    return fixable('catalog_media_settings lists one to four of VIDEO, IMAGE, TEMPLATE_VIDEO and MULTI_SHOW.');
  // A value the read returned (restated, not changed) is judged by its pairing only, never by its value (a numeric ID, or a value AMCP does not know, is the read's).
  if (
    (changed('catalog_template_video_id') || (template !== undefined && changed('catalog_media_settings'))) &&
    ((changed('catalog_template_video_id') && !idOk(template)) ||
      !(Array.isArray(media) && media.includes('TEMPLATE_VIDEO')))
  )
    return fixable(
      'catalog_template_video_id is the ID of a video template of the catalog and goes with TEMPLATE_VIDEO in catalog_media_settings.',
    );
  // (the pairing is judged when the media changed too: a carousel that stays needs IMAGE; `restateConfiguration` already drops the one a dropped IMAGE leaves behind)
  if (
    (changed('catalog_carousel_settings') || (carousel !== undefined && changed('catalog_media_settings'))) &&
    ((changed('catalog_carousel_settings') && !uniqueOf(carousel, carouselSettings, 1, 3)) ||
      !(Array.isArray(media) && media.includes('IMAGE')))
  )
    return fixable(
      'catalog_carousel_settings lists one to three of IMAGE_CAROUSEL, COLLAGE_CAROUSEL and SINGLE_IMAGE, and goes with IMAGE in catalog_media_settings.',
    );
  return undefined;
}
/** The pairing of the product keys of the configuration an edit ends with, judged when one of them changed: what the type needs and what it takes. */
export function catalogPairing(config: JsonObject): Violation | undefined {
  const kind = config.product_specific_type,
    ids = ['product_ids', 'sku_ids'].filter(k => config[k] !== undefined),
    field = 'ad_configuration.product_specific_type';
  // Only the page's positive requirements ("Required when product_specific_type is PRODUCT_SET"; product_ids or sku_ids for CUSTOMIZED_PRODUCTS; with ALL "you don't
  // need to input product_set_id and product_ids"): the keys of the old type are not restated when the type changes (`restateConfiguration`), so none is left over.
  if (kind === 'PRODUCT_SET' && config.product_set_id === undefined)
    return {field, message: 'PRODUCT_SET needs product_set_id, the ID of a product set of the catalog.'};
  if (kind === 'CUSTOMIZED_PRODUCTS' && ids.length !== 1)
    return {field, message: 'CUSTOMIZED_PRODUCTS needs one list of products: product_ids or sku_ids.'};
  return undefined;
}

/** The identity read of a catalog creative ad (its identity is in `ad_configuration`, not in a creative). */
export function catalogIdentityRead(accountId: string | undefined, c: JsonObject) {
  return {
    path: '/v1.3/identity/info/',
    query: {
      advertiser_id: accountId,
      identity_type: c.identity_type,
      identity_id: c.identity_id,
      ...(c.identity_authorized_bc_id !== undefined ? {identity_authorized_bc_id: c.identity_authorized_bc_id} : {}),
    } as JsonObject,
    action: 'tiktok_identity_info_get',
  };
}
/** The product set of an ad create, when it names one (the set read follows the ad group's own read, which names the catalog). */
export const productSetOf = (b: JsonObject): string | undefined =>
  obj(b.ad_configuration) &&
  b.ad_configuration.product_specific_type === 'PRODUCT_SET' &&
  idOk(b.ad_configuration.product_set_id)
    ? b.ad_configuration.product_set_id
    : undefined;
/**
 * The reads of a catalog ad, once its ad group names the catalog: the catalog, the product set the ad names (read by its ID) and the catalog's overview, the counts of
 * its products by audit status (get-the-overview-of-a-catalog, read 2026-12-05), which the review shows before the ad is created.
 */
export function catalogAdFollowReads(b: JsonObject, row: JsonObject) {
  return catalogGroup(row) && idOk(row.catalog_id) && idOk(row.catalog_authorized_bc_id)
    ? tiktokCatalogReadSpecs(String(row.catalog_authorized_bc_id), String(row.catalog_id), productSetOf(b), true)
    : [];
}
/** The catalog overview of a review (`{catalog_counts_read_now: {known, approved, rejected, processing}}`), when it was read. */
export const overviewStateOf = (state: unknown[]) =>
  state
    .map(s => (obj(s) && obj(s.catalog_counts_read_now) ? s.catalog_counts_read_now : undefined))
    .find(c => c !== undefined);
/** The number of approved products a review's overview knows, or undefined (not read, or TikTok gave no count). */
const approvedOf = (state: unknown[]): number | undefined => {
  const o = overviewStateOf(state);
  return o && o.known === true && typeof o.approved === 'number' ? o.approved : undefined;
};

const knownSales = (campaign: JsonObject) =>
  has(campaign.catalog_type, catalogCampaignTypes[String(campaign.sales_destination)] ?? []);
/** The product information of a catalog ad by the campaign's catalog (the table of available-product-information-settings-in-upgraded-smart-campaigns). */
function productInformation(ac: JsonObject, campaign: JsonObject, invalid: Invalid, leadCreativesIn = false): void {
  // The kind of product information follows the campaign's catalog_type wherever the identity sits: a lead generic ad, and a website and app ad (the guide's generic
  // catalog sends CUSTOMIZED_USER in ad_configuration; r25-smartplus-catalog-4, review S1-2). The other destinations keep the table's rules.
  const leadCreatives =
      leadCreativesIn || (campaign.sales_destination === 'WEB_AND_APP' && ac.catalog_creative_toggle === true),
    mode = ac.product_info_enabled,
    // A website and app campaign's ads are website ads too (the guide's ad has a landing page), so product cards are left to TikTok there.
    web = campaign.sales_destination !== 'APP',
    ecommerce = campaign.catalog_type === 'ECOMMERCE';
  if (mode === 'NON_CATALOG')
    invalid(
      'ad_configuration.product_info_enabled',
      'The non-catalog version of product information (NON_CATALOG) is for ads without a catalog: a catalog ad uses CATALOG, or leaves it out.',
    );
  // The lead generic catalog creatives take the generic catalog version ("product_info_enabled: CATALOG"; the guide's table, read 2026-12-05).
  if (mode === 'CATALOG' && !ecommerce && !leadCreatives)
    invalid(
      'ad_configuration.product_info_enabled',
      'The catalog version of product information (CATALOG) is built for e-commerce catalog campaigns (the product-information table lists no other); for a ' +
        String(campaign.catalog_type).replace(/[^A-Z_]/g, '') +
        ' catalog campaign it is not built (the ad page lists generic catalog tags, which conflict with that table).',
    );
  if (ac.product_info !== undefined && mode !== 'CATALOG')
    invalid(
      'ad_configuration.product_info_enabled',
      'product_info on a catalog ad needs product_info_enabled CATALOG.',
    );
  // Carousel creatives with their identity inside (lead generic, website and app): the tags are the catalog's kind, GENERIC_* for a generic catalog and the e-commerce tags
  // (with product cards) for an e-commerce one (r25-smartplus-catalog-4, review S2-4 of 3a).
  if (mode === 'CATALOG' && obj(ac.product_info) && (leadCreatives || ecommerce)) {
    const tags = Array.isArray(ac.product_info.catalog_tag_list) ? ac.product_info.catalog_tag_list : [],
      genericTags = tags.some(t => String(t).startsWith('GENERIC_'));
    if (tags.length && ecommerce && genericTags)
      invalid(
        'ad_configuration.product_info.catalog_tag_list',
        'An e-commerce catalog’s product information lists ' + ecommerceTags.join(', ') + ', not GENERIC_* tags.',
      );
    if (tags.length && !ecommerce && !genericTags)
      invalid(
        'ad_configuration.product_info.catalog_tag_list',
        'A ' +
          String(campaign.catalog_type).replace(/[^A-Z_]/g, '') +
          ' catalog’s product information lists GENERIC_* tags (up to two; three with GENERIC_PRICE and GENERIC_SALE_PRICE), not the e-commerce ones.',
      );
    // A generic catalog's product cards: ["PRODUCT_CARD"] or ["PRODUCT_CARD", "CAROUSEL_LABEL"] (the website and app guide, read 2026-12-05).
    const cards = ac.product_info.product_card_type;
    if (
      !ecommerce &&
      cards !== undefined &&
      !(
        Array.isArray(cards) &&
        cards.includes('PRODUCT_CARD') &&
        cards.length <= 2 &&
        cards.every(t => t === 'PRODUCT_CARD' || t === 'CAROUSEL_LABEL')
      )
    )
      invalid(
        'ad_configuration.product_info.product_card_type',
        'A generic catalog’s product cards are ["PRODUCT_CARD"] or ["PRODUCT_CARD", "CAROUSEL_LABEL"].',
      );
  }
  if (obj(ac.product_info) && !web && ac.product_info.product_card_type !== undefined)
    invalid(
      'ad_configuration.product_info.product_card_type',
      'Product cards are documented for e-commerce catalog ads for a website: an app destination takes catalog_tag_list only.',
    );
}
/**
 * What the state decides of a catalog ad (and of an ad without one): the ad group's catalog, the campaign's kind, the product set read just now, the Spark
 * identity of the catalog creatives, the product information and the deeplink of a Sales to an app ad. `group` is the ad group row and `campaign` its
 * campaign row (read after it); `data` is the review's reads (`catalogStateOf`, `productSetStateOf`, the identity).
 */
export function catalogAdPrerequisites(
  b: JsonObject,
  group: JsonObject,
  campaign: JsonObject | undefined,
  state: unknown[],
  data: JsonObject[],
  invalid: Invalid,
): void {
  const ac = b.ad_configuration as JsonObject,
    isCatalog = catalogGroup(group);
  if (!isCatalog) {
    // An ad of an ad group without a catalog: UNSET only, no catalog creatives (the earlier contract's rules, now the state's).
    const kind = ac.product_specific_type;
    if (kind !== undefined && kind !== 'UNSET')
      invalid(
        'ad_configuration.product_specific_type',
        'Ad group ' + b.adgroup_id + ' has no catalog: product_specific_type is UNSET, or left out.',
      );
    if (ac.catalog_creative_toggle === true)
      invalid(
        'ad_configuration.catalog_creative_toggle',
        'Ad group ' + b.adgroup_id + ' has no catalog: catalog_creative_toggle is false, or left out.',
      );
    for (const k of ['catalog_creative_info', 'product_set_id', 'product_ids', 'sku_ids'])
      if (ac[k] !== undefined)
        invalid(
          'ad_configuration.' + k,
          k + ' belongs to the ads of a catalog ad group; ad group ' + b.adgroup_id + ' has no catalog.',
        );
    if (ac.product_info_enabled === 'CATALOG')
      invalid(
        'ad_configuration.product_info_enabled',
        'The catalog version of product information (CATALOG) needs a catalog ad group; ad group ' +
          b.adgroup_id +
          ' has none.',
      );
    if (ac.deeplink_utm_params !== undefined)
      invalid(
        'ad_configuration.deeplink_utm_params',
        'deeplink_utm_params belong to the ads of a Sales to an app catalog ad group (allowlist-only at TikTok); ad group ' +
          b.adgroup_id +
          ' is not one.',
      );
    return;
  }
  if (!campaign)
    throw new MirrorError(
      'STATE_READ_FAILED',
      'The campaign of catalog ad group ' + b.adgroup_id + ' was not read.',
      {},
    );
  if (!idOk(group.catalog_authorized_bc_id))
    throw new MirrorError(
      'STATE_READ_FAILED',
      'TikTok’s read of ad group ' +
        b.adgroup_id +
        ' names no Business Center for its catalog, so the catalog was not read.',
      {},
    );
  const app = group.promotion_type === 'APP_ANDROID' || group.promotion_type === 'APP_IOS',
    // An ad group of a lead generic campaign (r25-smartplus-catalog-rest, and Website and Direct Message since r25-smartplus-catalog-3a): the destinations the guide
    // does not document a catalog for are sent with a warning at the ad group, and their ads are judged here as the others are.
    leadGroup = typeof group.promotion_type === 'string' && group.promotion_type.startsWith('LEAD_GEN'),
    // An app ad group of an app promotion catalog campaign (online-to-offline, travel; r25-smartplus-catalog-3b).
    appPromo = app && campaign.objective_type === 'APP_PROMOTION',
    // A Catalog Search campaign: sales to a website, e-commerce catalog (create-an-upgraded-smart-e-commerce-search-ads-campaign-for-web, read 2026-12-05).
    searchOk = !app && !leadGroup && campaign.sales_destination === 'WEBSITE' && campaign.catalog_type === 'ECOMMERCE';
  if (
    campaign.catalog_enabled !== true ||
    (campaign.is_search_campaign === true && !searchOk) ||
    !(leadGroup
      ? campaign.objective_type === 'LEAD_GENERATION' && has(campaign.catalog_type, leadCatalogTypes)
      : appPromo
        ? has(campaign.catalog_type, appCatalogTypes)
        : campaign.objective_type === 'WEB_CONVERSIONS' &&
          knownSales(campaign) &&
          (campaign.sales_destination === 'WEB_AND_APP'
            ? !app
            : campaign.sales_destination === (app ? 'APP' : 'WEBSITE')))
  )
    invalid(
      'adgroup_id',
      'Catalog ad group ' +
        b.adgroup_id +
        ' is not in a sales catalog campaign (website, app, or website and app destination; Search only for a website with an e-commerce catalog), an app promotion catalog one (online-to-offline, travel) or a lead generic one: these ads are not built for it.',
    );
  const catalog = catalogStateOf(state);
  if (!catalog)
    throw new MirrorError('STATE_READ_FAILED', 'The catalog of ad group ' + b.adgroup_id + ' was not read.', {});
  if (catalog.present !== true)
    throw stateMissing(
      'Catalog ' + group.catalog_id + ' is not a catalog of Business Center ' + group.catalog_authorized_bc_id + '.',
      {
        catalog_id: group.catalog_id,
      },
    );
  if (
    catalog.bc_id !== null &&
    catalog.bc_id !== undefined &&
    String(catalog.bc_id) !== String(group.catalog_authorized_bc_id)
  )
    throw stateMissing(
      'Catalog ' +
        group.catalog_id +
        ' belongs to another Business Center than ' +
        group.catalog_authorized_bc_id +
        '.',
      {catalog_id: group.catalog_id},
    );
  const kind = ac.product_specific_type;
  // product_ids is for single-country catalogs (and multi-country mini series ones), sku_ids for multi-country e-commerce, hotel, flight and destination
  // catalogs (create-an-upgraded-smart-ad); the catalog's `catalog_conf.is_multi_country` says which (review S3-4). Unknown: either list, TikTok decides.
  if (kind === 'CUSTOMIZED_PRODUCTS' && typeof catalog.is_multi_country === 'boolean') {
    const wants = catalog.is_multi_country && campaign.catalog_type !== 'MINI_SERIES' ? 'sku_ids' : 'product_ids',
      other = wants === 'sku_ids' ? 'product_ids' : 'sku_ids';
    if (ac[other] !== undefined)
      invalid(
        'ad_configuration.' + other,
        'Catalog ' +
          group.catalog_id +
          ' is a ' +
          (catalog.is_multi_country ? 'multi-country' : 'single-country') +
          ' catalog: its customized products are ' +
          wants +
          ', not ' +
          other +
          '.',
      );
  }
  if (kind === undefined || kind === 'UNSET')
    invalid(
      'ad_configuration.product_specific_type',
      'Ad group ' +
        b.adgroup_id +
        ' has a catalog: product_specific_type is required, ALL (every product), PRODUCT_SET (a product set of the catalog) or CUSTOMIZED_PRODUCTS (up to 20 products).',
    );
  // "For destination catalogs, use ... All products; Product set" (create-upgraded-smart-app-travel-catalog-ads, read 2026-12-05): no customized products. The web guides list
  // sku_ids for multi-country destination catalogs, so the rule is the app promotion campaign's only.
  if (appPromo && catalog.catalog_type === 'DESTINATION' && kind === 'CUSTOMIZED_PRODUCTS')
    invalid(
      'ad_configuration.product_specific_type',
      'Catalog ' +
        String(group.catalog_id) +
        ' is a destination catalog: an app travel ad uses ALL or PRODUCT_SET, not CUSTOMIZED_PRODUCTS.',
    );
  if (kind === 'PRODUCT_SET') {
    const set = productSetStateOf(state);
    if (!set) throw new MirrorError('STATE_READ_FAILED', 'The product set of the ad was not read.', {});
    if (set.present !== true)
      throw stateMissing(
        'Product set ' + ac.product_set_id + ' is not a product set of catalog ' + group.catalog_id + '.',
        {
          product_set_id: ac.product_set_id,
        },
      );
  }
  // A mini series catalog ad names one series ("Specific series: Select one mini series": product_specific_type CUSTOMIZED_PRODUCTS, one product in product_ids,
  // product_set_id not passed; create-upgraded-smart-mini-series-catalog-ads, read 2026-12-05).
  if (
    campaign.catalog_type === 'MINI_SERIES' &&
    (kind !== 'CUSTOMIZED_PRODUCTS' || !Array.isArray(ac.product_ids) || ac.product_ids.length !== 1)
  )
    invalid(
      'ad_configuration.product_specific_type',
      'A mini series catalog ad names one series: product_specific_type CUSTOMIZED_PRODUCTS with exactly one product in product_ids (and no product_set_id).',
    );
  const ecommerce = campaign.catalog_type === 'ECOMMERCE',
    generic = campaign.catalog_type === 'GENERIC',
    media = obj(ac.catalog_creative_info) ? ac.catalog_creative_info : {},
    approved = approvedOf(state),
    lead = leadCreative(b.creative_list);
  if (ac.catalog_creative_toggle === true) {
    // The lead generic creative guide (read 2026-12-05) puts the identity inside the carousel's creative_info; a sales catalog carousel's is in ad_configuration.
    // The creative list's shape says which kind the request is (`leadCreative`), and the ad group's campaign says which kind it must be.
    // A website and app campaign's carousel may name its Spark identity in creative_info too (create-upgraded-smart-catalog-ads-with-website-and-app-optimization,
    // read 2026-12-05: "For Spark Ads identities ... specify values to identity_type and identity_id" in creative_info), as a lead generic one must.
    const websiteAndApp = campaign.sales_destination === 'WEB_AND_APP';
    if (leadGroup && !lead)
      invalid(
        'creative_list',
        'Ad group ' +
          b.adgroup_id +
          ' is a lead generation ad group: its catalog carousel names its identity, end card image and music in its creative_info (the lead generic guide), not in ad_configuration.',
      );
    if (lead && !leadGroup && !websiteAndApp)
      invalid(
        'creative_list',
        'A sales catalog carousel of a website or app campaign has its identity in ad_configuration: identity_type and identity_id inside the creative are for lead generic and website and app catalog ads (the campaign of ad group ' +
          b.adgroup_id +
          ' is neither).',
      );
    if (leadGroup && leadCreativeInfo(b.creative_list)?.image_info === undefined)
      invalid(
        'creative_list/image_info',
        'A lead generic catalog carousel needs its end card image: image_info [{"web_uri": "<an image of the advertiser’s library>"}] (the guide: "both image_info and music_info are required").',
      );
    if (leadGroup && ac.product_info_enabled !== 'CATALOG')
      invalid(
        'ad_configuration.product_info_enabled',
        'A lead generic catalog creative ad needs product_info_enabled CATALOG (the guide’s table).',
      );
    // "To ensure successful delivery, use the COLLAGE_CAROUSEL value only when your catalog contains at least eight products ... If you set this field to
    // ["COLLAGE_CAROUSEL"] when the catalog has fewer than eight products, an error will occur" (create-an-upgraded-smart-ad, read 2026-12-04): the count is the
    // catalog overview's `approved`, read for this review (get-the-overview-of-a-catalog, read 2026-12-05). A count TikTok did not give is not a reason to refuse,
    // and only the one-element list is the documented error (a mixed list is noted in the review, review S2-1). Judged after the rules of the catalog's type
    // (review S3-1, 2026-12-05): an ad that is refused for its type is not told to add products first.
    if (
      Array.isArray(media.catalog_carousel_settings) &&
      media.catalog_carousel_settings.length === 1 &&
      media.catalog_carousel_settings[0] === 'COLLAGE_CAROUSEL' &&
      approved !== undefined &&
      approved < 8
    )
      invalid(
        'ad_configuration.catalog_creative_info.catalog_carousel_settings',
        'COLLAGE_CAROUSEL needs at least eight approved products: catalog ' +
          String(group.catalog_id) +
          ' has ' +
          approved +
          ' (/catalog/overview/).',
      );
    // The creatives of the other catalog types (app travel and online-to-offline: IMAGE and TEMPLATE_VIDEO, a carousel and single videos; mini series and web travel: not
    // described with the toggle true) are sent and TikTok decides, with a note in the review (r25-smartplus-catalog-3b; live check).
    if (media.catalog_carousel_settings !== undefined && !ecommerce)
      invalid(
        'ad_configuration.catalog_creative_info.catalog_carousel_settings',
        'catalog_carousel_settings is documented for e-commerce catalog campaigns only.',
      );
    // "In Upgraded Smart+ Generic Catalog Ads using the WEB_CONVERSIONS objective ... you need to set creative_auto_enhancement_strategy_list to []".
    if (
      generic &&
      media.catalog_media_settings !== undefined &&
      !(
        Array.isArray(ac.creative_auto_enhancement_strategy_list) &&
        ac.creative_auto_enhancement_strategy_list.length === 0
      )
    )
      invalid(
        'ad_configuration.creative_auto_enhancement_strategy_list',
        'A generic catalog ad with catalog_media_settings needs creative_auto_enhancement_strategy_list set to [] (create-an-upgraded-smart-ad).',
      );
    // The identity of the catalog creatives: the identity read of the review (available, not a political account, in the stated Business Center).
    // (A lead generic carousel names its identity in its own creative_info, in the field `creative_list/…`.)
    const who = lead ? (leadCreativeInfo(b.creative_list) ?? {}) : ac,
      at = lead ? 'creative_list/' : 'ad_configuration.';
    const info = data
      .map(d => d.identity_info)
      .find(r => obj(r) && String(r.identity_id) === who.identity_id && r.identity_type === who.identity_type) as
      JsonObject | undefined;
    if (!info)
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'Identity ' +
          String(who.identity_id) +
          ' (' +
          String(who.identity_type) +
          ') was not returned for the selected advertiser.',
        {identity_id: who.identity_id},
      );
    if (
      who.identity_authorized_bc_id !== undefined &&
      String(info.identity_authorized_bc_id) !== String(who.identity_authorized_bc_id)
    )
      invalid(
        at + 'identity_authorized_bc_id',
        'Identity ' +
          String(who.identity_id) +
          ' belongs to Business Center ' +
          String(info.identity_authorized_bc_id) +
          ', not ' +
          String(who.identity_authorized_bc_id) +
          '.',
      );
    // A custom identity (CUSTOMIZED_USER): available_status is "only valid for TT_USER and BC_AUTH_TT" and is_gpppa is about Spark Ads
    // (get-info-about-an-identity, read 2026-12-06), so neither judges it (r25-m4b-smartcreative, S2-2); TikTok decides.
    const spark = who.identity_type !== 'CUSTOMIZED_USER';
    if (spark && info.available_status !== 'AVAILABLE')
      invalid(
        at + 'identity_id',
        'Identity ' +
          String(who.identity_id) +
          ' is not available (' +
          String(info.available_status ?? 'no status') +
          ').',
      );
    if (spark && info.is_gpppa === true)
      invalid(
        at + 'identity_id',
        'Identity ' +
          String(who.identity_id) +
          ' is a government, politician or political party account, which cannot run Spark Ads.',
      );
    if (lead) {
      // A Direct Message ad needs an identity that may manage messages ("Check can_manage_message before use"): refused only when TikTok says false.
      if (group.promotion_type === 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE' && info.can_manage_message === false)
        invalid(
          'creative_list/identity_id',
          'Identity ' +
            String(who.identity_id) +
            ' cannot manage messages (can_manage_message is false), which a TikTok Direct Message ad needs.',
        );
      // The end card image must be usable in a carousel ("is_carousel_usable must be true"): refused only when the advertiser's library says false.
      const image = imagesOfCarousel(b.creative_list);
      const row = data
        .flatMap(d => (Array.isArray(d.images) ? d.images : []))
        .find((r: JsonObject) => obj(r) && String(r.id) === image) as JsonObject | undefined;
      if (row && row.is_carousel_usable === false)
        invalid(
          'creative_list/image_info',
          'Image ' + image + ' is not usable in a carousel (is_carousel_usable is false in the advertiser’s library).',
        );
    }
  }
  productInformation(ac, campaign, invalid, lead && ac.catalog_creative_toggle === true);
  // Sales to an app: no landing page, no Instant Form ("Do not specify landing_page_url_list and page_list"); a deferred deeplink may carry parameters.
  if (app) {
    for (const k of ['landing_page_url_list', 'page_list'])
      if (b[k] !== undefined)
        invalid(
          k,
          'A Sales to an app ad opens the app or its store page: it takes no ' +
            k +
            ' (create-upgraded-smart-catalog-ads-for-app).',
        );
    const deeplink = Array.isArray(b.deeplink_list) && obj(b.deeplink_list[0]) ? b.deeplink_list[0] : undefined;
    if (deeplink && deeplink.deeplink_type !== 'DEFERRED_DEEPLINK')
      invalid(
        'deeplink_list/deeplink_type',
        'A Sales to an app catalog ad takes a deferred deeplink: deeplink_type DEFERRED_DEEPLINK.',
      );
    if (ac.deeplink_utm_params !== undefined && appPromo)
      invalid(
        'ad_configuration.deeplink_utm_params',
        'deeplink_utm_params are valid for Sales to an app (sales_destination APP) only; ad group ' +
          String(b.adgroup_id) +
          ' is in an app promotion campaign.',
      );
    if (ac.deeplink_utm_params !== undefined && !appPromo) {
      if (!deeplink)
        invalid(
          'ad_configuration.deeplink_utm_params',
          'deeplink_utm_params need the deferred deeplink they build on (deeplink_list).',
        );
      // As utm_params: a deeplink that already carries parameters is matched exactly ("ensure that deeplink_utm_params exactly matches").
      // Compared as written (no decoding): a value sent as %20 or + is the same text in both lists (review S4).
      const text = String(deeplink!.deeplink),
        at = text.indexOf('?'),
        sentPairs =
          at < 0
            ? []
            : text
                .slice(at + 1)
                .split('#')[0]!
                .split('&')
                .filter(Boolean);
      const listed = (ac.deeplink_utm_params as JsonObject[]).map(p => p.key + '=' + p.value).sort(),
        sent = sentPairs.sort();
      if (sent.length && JSON.stringify(listed) !== JSON.stringify(sent))
        invalid(
          'ad_configuration.deeplink_utm_params',
          'The deeplink already carries URL parameters: deeplink_utm_params must match them exactly (TikTok does not append them again).',
        );
    }
  } else {
    if (ac.deeplink_utm_params !== undefined || b.deeplink_list !== undefined)
      invalid(
        b.deeplink_list !== undefined ? 'deeplink_list' : 'ad_configuration.deeplink_utm_params',
        'A deeplink belongs to the ads of app ad groups; catalog ad group ' +
          b.adgroup_id +
          (leadGroup ? ' is a lead generation ad group.' : ' is a website ad group.'),
      );
  }
}
/** What a catalog ad's review says of it, or nothing for an ad without a catalog. */
export function catalogAdImpact(b: JsonObject, group: JsonObject | undefined, state: unknown[]): JsonObject {
  const ac = b.ad_configuration as JsonObject;
  if (!group || !catalogGroup(group)) return {};
  const catalog = catalogStateOf(state),
    set = productSetStateOf(state),
    media = obj(ac.catalog_creative_info) ? ac.catalog_creative_info : {};
  const carousel = Array.isArray(media.catalog_carousel_settings) ? media.catalog_carousel_settings : [];
  // The counts of products by audit status, read for this review (get-the-overview-of-a-catalog, read 2026-12-05), shown before the ad is created.
  const overview = overviewStateOf(state),
    approved = approvedOf(state);
  const counts =
    overview && approved !== undefined
      ? {approved, rejected: overview.rejected ?? null, processing: overview.processing ?? null}
      : 'not known: TikTok gave no count for this catalog (/catalog/overview/)';
  const needsTwo =
    ac.catalog_creative_toggle === true &&
    Array.isArray(media.catalog_media_settings) &&
    media.catalog_media_settings.includes('IMAGE') &&
    approved !== undefined &&
    approved < 2;
  const campaign = state
    .flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.list) ? s.data.list : []))
    .find(
      (r: JsonObject) =>
        obj(r) &&
        String(r.campaign_id) === String(group.campaign_id) &&
        r.objective_type !== undefined &&
        !Object.hasOwn(r, 'adgroup_id'),
    ) as JsonObject | undefined;
  const typeNote =
    ac.catalog_creative_toggle === true &&
    campaign &&
    !['ECOMMERCE', 'GENERIC'].includes(String(campaign.catalog_type));
  return {
    catalog_ad: {
      catalog_id: group.catalog_id,
      catalog_name: catalog && typeof catalog.name === 'string' ? catalog.name : null,
      approved_products: counts,
      products: {
        product_specific_type: ac.product_specific_type,
        ...(ac.product_set_id !== undefined ? {product_set_id: ac.product_set_id, present: set?.present === true} : {}),
        ...(ac.product_ids !== undefined ? {product_ids: ac.product_ids} : {}),
        ...(ac.sku_ids !== undefined ? {sku_ids: ac.sku_ids} : {}),
      },
      creatives:
        ac.catalog_creative_toggle === true
          ? {
              catalog_creative_toggle: true,
              catalog_media_settings: media.catalog_media_settings ?? 'TikTok’s default',
              ...(media.catalog_template_video_id !== undefined
                ? {catalog_template_video_id: media.catalog_template_video_id}
                : {}),
              ...(media.catalog_carousel_settings !== undefined
                ? {catalog_carousel_settings: media.catalog_carousel_settings}
                : {}),
              identity: leadCreative(b.creative_list)
                ? {
                    identity_type: leadCreativeInfo(b.creative_list)?.identity_type,
                    identity_id: leadCreativeInfo(b.creative_list)?.identity_id,
                    where: 'in the carousel’s creative_info (lead generic)',
                  }
                : {identity_type: ac.identity_type, identity_id: ac.identity_id},
              ...(leadCreative(b.creative_list)
                ? {
                    end_card_image: imagesOfCarousel(b.creative_list),
                    ...(ac.product_display_field_list !== undefined
                      ? {product_display_field_list: ac.product_display_field_list}
                      : {}),
                  }
                : {}),
            }
          : {catalog_creative_toggle: false, creatives: 'posts or uploads bound to the catalog'},
      product_information: ac.product_info_enabled ?? 'UNSET',
    },
    ...(typeNote
      ? {
          catalog_creative_type_note:
            'The catalog creatives of a ' +
            String(campaign!.catalog_type).replace(/[^A-Z_]/g, '') +
            ' catalog campaign are described by TikTok’s guides for app travel and online-to-offline catalogs (IMAGE and TEMPLATE_VIDEO, a carousel and single videos) and not for mini series ones: AMCP sends them and TikTok’s answer decides (live check pending).',
        }
      : {}),
    ...(needsTwo
      ? {
          catalog_carousel_count:
            'The catalog carousel needs at least two approved products (the e-commerce and lead generic catalog guides: "should be at least two"): this catalog has ' +
            approved +
            '. AMCP does not refuse it; TikTok’s answer decides.',
        }
      : {}),
    ...(carousel.includes('SINGLE_IMAGE')
      ? {
          catalog_single_image:
            'Catalog single image is allowlist-only at TikTok: an advertiser that is not allowlisted is refused by TikTok and nothing is created.' +
            // "SINGLE_IMAGE with ALL needs approved exactly 1" (the e-commerce guide: "Ensure ... for delivery", so a note and no refusal; review S3-2).
            (ac.product_specific_type === 'ALL' && approved !== undefined && approved !== 1
              ? ' The e-commerce guide asks for exactly one approved product with ALL for delivery: this catalog has ' +
                approved +
                '.'
              : ''),
        }
      : {}),
    ...(carousel.includes('COLLAGE_CAROUSEL')
      ? {
          catalog_collage:
            'The collage carousel needs at least eight approved products in the catalog (TikTok: "If you set this field to [COLLAGE_CAROUSEL] when the catalog has fewer than eight products, an error will occur"): ' +
            (approved !== undefined
              ? 'this catalog has ' + approved + ' (read just now).'
              : 'TikTok gave no count, so AMCP does not judge it and TikTok’s answer decides.'),
        }
      : {}),
    ...(ac.deeplink_utm_params !== undefined
      ? {
          deeplink_allowlist:
            'Deeplink URL parameters are allowlist-only at TikTok: an advertiser that is not allowlisted is refused, with nothing created. TikTok’s answer decides.',
        }
      : {}),
  };
}
