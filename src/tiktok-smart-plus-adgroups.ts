import {normalizeAccount} from './account-id.js';
import {responseData, assertNoMethodOverride, object} from './write-common.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {MirrorError} from './errors.js';
import {scrubSecretError} from './secret-fields.js';
import {tiktokAudienceGetPath} from './tiktok-paths.js';
import {tiktokConversionGetPath, tiktokPixelListPath} from './tiktok-custom-conversions.js';
import {
  validateTiktokTargeting,
  tiktokTargetingProjection,
  assertTiktokOwnedAudiences,
  tiktokNumericId,
} from './tiktok-targeting.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {defineFamily} from './family-kit.js';
import {violationSet} from './violation-set.js';
import {activeUnderServingParent, pausedParentChildStatuses} from './paused-parents.js';
import {tiktokAdvertiserRead} from './tiktok-advertiser-state.js';
import {tiktokSearchKeywordLimit, tiktokSearchKeywordSet, tiktokSearchMatchTypes} from './tiktok-search-keywords.js';
import {
  appCatalogTypes,
  assertCatalogAdgroup,
  assertCatalogManualTargeting,
  assertShoppingRetargeting,
  catalogAdgroupCheck,
  catalogAdgroupReads,
  catalogAppGoals,
  catalogAutomaticTargeting,
  catalogManualTargeting,
  plainAppConfigCheck,
} from './tiktok-smart-plus-catalog.js';
import {
  adgroupSettingsCampaignCheck,
  assertAdgroupSettings,
  assertBudgetStrategy,
  ceilingPolicyAmounts,
  raisingStrategy,
  tiktokSettingsAllowlistNotice,
  withSettingsAllowlistHint,
} from './tiktok-smart-plus-settings.js';

/**
 * Paused Upgraded Smart+ website-conversion and Instant Form lead generation ad groups, per API for Business v1.3
 * "Create an Upgraded Smart+ Ad Group", "Create an Upgraded Smart+ Lead Generation Campaign with Location as Instant
 * Form" and "Get Upgraded Smart+ Ad Groups" (checked 2026-09-26). TikTok silently ignores targeting fields that do not
 * match the targeting mode, so each mode has its own allowlist here. Value-based, deep funnel, zip code, Pangle package and
 * allowlist-only settings are outside this contract, and so is every Search shape but the two below.
 *
 * r25-smartplus-catalog (create-an-upgraded-smart-ad-group, create-upgraded-smart-e-commerce-catalog-ads and create-upgraded-smart-catalog-ads-for-app,
 * read 2026-12-04): an ad group of a catalog campaign names its catalog, `catalog_id`, and the Business Center that holds it,
 * `catalog_authorized_bc_id`; `product_source` (CATALOG) is returned by TikTok and may be sent. A website ad group of a Sales catalog campaign is the
 * website ad group of this contract; the app ad group of a Sales to an app catalog campaign is the app ad group of this contract, also with the goal CLICK
 * and with `targeting_spec.app_targeting_type`. The campaign row decides which of them is right, the catalog is read in the review (the catalog family's own read), and
 * the rules are src/tiktok-smart-plus-catalog.ts.
 *
 * R2.5 M4 (package r25-m4-smartweb), click and landing page view ad groups: TikTok stops creating classic Sales campaigns on 2027-01-01,
 * and a regular Upgraded Smart+ Web Campaign is what replaces them, so its website ad group also optimizes for CLICK and for
 * TRAFFIC_LANDING_PAGE_VIEW. "Create an Upgraded Smart+ Ad Group" (https://business-api.tiktok.com/portal/docs/create-an-upgraded-smart-ad-group/v1.3)
 * and "Create a regular Upgraded Smart+ Web Campaign" (https://business-api.tiktok.com/portal/docs/create-a-regular-upgraded-smart-web-campaign/v1.3)
 * were read in a browser on 2026-11-20 by the lead's documentation session (impl/r25-m4-DOCS-EVIDENCE.md, row 2). They say:
 * - the goals of a regular Smart+ web campaign (objective WEB_CONVERSIONS, sales_destination WEBSITE) are CLICK, CONVERT,
 *   TRAFFIC_LANDING_PAGE_VIEW and VALUE;
 * - billing_event is CPC for CLICK and OCPM for every other goal;
 * - the custom bid (bid_type BID_TYPE_CUSTOM) is bid_price for CLICK and conversion_bid_price for CONVERT, TRAFFIC_LANDING_PAGE_VIEW,
 *   INSTALL and IN_APP_EVENT, the same fields as the update page (src/tiktok-smart-plus-adgroup-updates.ts);
 * - pixel_id is not supported for CLICK, TRAFFIC_LANDING_PAGE_VIEW, INSTALL and IN_APP_EVENT;
 * - no attribution window is documented for CLICK or TRAFFIC_LANDING_PAGE_VIEW: the page that lists the windows covers CONVERT, VALUE,
 *   INSTALL and IN_APP_EVENT only, and says a goal it does not list cannot be given one by hand.
 * So a click or landing page view ad group reads and sends no pixel, optimization event, custom conversion or attribution field (each
 * refused, fail closed), and bills with CPC or OCPM as its goal says. Live acceptance stays with the checks M4 LV-18 (CLICK) and LV-19
 * (landing page views) on the test advertiser; whether TikTok accepts an ad group created ENABLE under a DISABLE campaign is not
 * documented and stays UNVERIFIED until LV-18 (L1-05, src/provider-adapters.ts).
 *
 * R2.5 M4 (package r25-m4-search2), Search: the hub "Create Upgraded Smart+ Search Ads Campaigns" and its Sales/Web non-catalog and Lead
 * Generation Instant Form pages (https://business-api.tiktok.com/portal/docs/create-an-upgraded-smart-non-catalog-search-ads-campaign-for-web/v1.3),
 * as the lead's documentation sessions read them on 2026-11-20 (impl/r25-m4-DOCS-EVIDENCE.md, section 6) and 2026-11-21
 * (impl/r25-m4-search2-DOCS.md, P1 to P6, P14, P15, P17), say that an ad group of a Smart+ Search campaign takes `search_keywords` (1 to 1,000
 * items of `keyword` and `match_type`, the Instant Form shape too) and `automated_keywords_enabled` (off by default, recommended), with the goals
 * CLICK or CONVERT, and that the campaign's account-level negative keywords apply to it. So here: a Search campaign's ad group (website with
 * CLICK or CONVERT, or Instant Form lead generation) needs `search_keywords`, and any other ad group refuses both keys; the match types are the
 * enum the Smart+ pages list; landing page views are refused under Search, because the pages name only CLICK and CONVERT. The text of a keyword
 * is at most 80 characters with no emoji and none of the characters the pages exclude (S3-1, `keywordText`). What the pages leave out stays out
 * of the contract: a keyword has no bid, pacing is not settable (the delivery type is Standard, "N/A"), `search_result_enabled` is no field of
 * the create, and automated keywords alone do not suffice, so keywords are always required. Whether TikTok holds `automated_keywords_enabled`
 * to an allowlist is not stated by the Smart+ pages (the manual page's allowlist is the only mention): TikTok's answer decides (S4-1). The
 * keywords read back as a set of `{keyword, match_type}` pairs, in any order, whatever TikTok adds to each (`audit_status`, and `reject_info`
 * on a rejected one: S2-3, the lead's review of 27528f0e; src/tiktok-search-keywords.ts). The campaign check reads `is_search_campaign` from the
 * campaign row (a missing key is a campaign that is not Search; a UI-made TRAFFIC Search campaign is no qualified shape: the hub offers no
 * Traffic).
 *
 * S2-2 (the lead's review of 27528f0e; the two Search pages, read 2026-11-21, impl/r25-m4-search2-DOCS.md P4 and P6): under a Search campaign
 * the ad group uses custom targeting, `targeting_optimization_mode: MANUAL` (the create's default is AUTOMATIC, so it is sent, and the MANUAL
 * allowlist of targeting keys below applies), and the TikTok search placement alone, `placement_type: PLACEMENT_TYPE_NORMAL` with `placements`
 * exactly `["PLACEMENT_TIKTOK"]`. The state decides it (the campaign row says Search), so the review refuses anything else before any write.
 * S2-1: such a campaign has campaign budget optimization off, so its ad group carries its own `budget_mode` and `budget` (the rules below that
 * apply without optimization); TikTok asks for one budget mode across the ad groups of a campaign, which AMCP does not read the other ad groups
 * for: TikTok's own refusal decides (S4-5).
 */
export const tiktokSmartPlusAdgroupPath = '/v1.3/smart_plus/adgroup/create/';
export const tiktokSmartPlusAdgroupSource =
  'https://business-api.tiktok.com/portal/docs/create-an-upgraded-smart-ad-group/v1.3';
const keys = [
  'advertiser_id',
  'request_id',
  'campaign_id',
  'operation_status',
  'adgroup_name',
  'promotion_type',
  'promotion_target_type',
  'optimization_goal',
  'pixel_id',
  'optimization_event',
  'custom_conversion_id',
  'bid_type',
  'bid_price',
  'conversion_bid_price',
  'click_attribution_window',
  'view_attribution_window',
  'engaged_view_attribution_window',
  'attribution_event_count',
  'billing_event',
  'targeting_optimization_mode',
  'suggestion_audience_enabled',
  'targeting_spec',
  'budget_mode',
  'budget',
  'schedule_type',
  'schedule_start_time',
  'schedule_end_time',
  'dayparting',
  'placement_type',
  'placements',
  'comment_disabled',
  'share_disabled',
  'video_download_disabled',
  'search_keywords',
  'automated_keywords_enabled',
  // r25-m4b-smartlead: the lead destinations' own fields (module comment, "lead destinations").
  'messaging_app_type',
  'zalo_id_type',
  'messaging_app_account_id',
  'message_event_set_id',
  'phone_info',
  'optimization_locations',
  'identity_type',
  'identity_id',
  'identity_authorized_bc_id',
  // r25-tracking-gaps item 4: the app promotion ad group's own fields (module comment, "app promotion").
  'app_id',
  'app_attribution_source',
  'app_data_source',
  // r25-smartplus-app-rest: a Growth Max (MINIS) ad group names its TikTok Mini.
  'minis_id',
  // The VALUE goal's own fields (assertValueFields).
  'deep_bid_type',
  'roas_bid',
  'vbo_window',
  'value_rule_set_id',
  // r25-smartplus-catalog: the catalog of a catalog campaign's ad group (src/tiktok-smart-plus-catalog.ts).
  'catalog_id',
  'catalog_authorized_bc_id',
  'product_source',
  // r25-smartplus-catalog-3a: the apps of a website and app (WEB_AND_APP) catalog campaign's ad group.
  'app_config',
  // r25-m4b-smartsettings (G17, E9; src/tiktok-smart-plus-settings.ts): the sub-placements, the deep funnel of lead generation, the compliance and comment
  // flags and the ad group's budget strategy.
  'tiktok_subplacements',
  'deep_funnel_optimization_status',
  'deep_funnel_event_source',
  'deep_funnel_event_source_id',
  'deep_funnel_optimization_event',
  'organic_comment_disabled',
  'is_hfss',
  'is_lhf_compliance',
  'budget_auto_adjust_strategy',
  'scale_budget_setting',
];
/**
 * App promotion (r25-tracking-gaps item 4, lead 2026-12-03). "Create an Upgraded Smart+ Ad Group" (content_slug create-an-upgraded-smart-ad-group,
 * v1.3, read 2026-12-03; saved under .runtime/wave5-claude/impl/vendor-docs/tiktok) says: under a campaign with objective_type APP_PROMOTION and
 * app_promotion_type APP_INSTALL, `promotion_type` is APP_ANDROID or APP_IOS; `app_id` is required (from /app/list/); `optimization_goal` INSTALL or
 * IN_APP_EVENT or VALUE (assertValueFields); `optimization_event` is required for IN_APP_EVENT and not for INSTALL;
 * `pixel_id` is not supported for INSTALL or IN_APP_EVENT; `conversion_bid_price` is the custom bid, billing is OCPM; and `app_attribution_source` and
 * `app_data_source` are required when the app is eligible (`is_attribution_flex_enable` true in /app/list/ or /app/info/), with values from
 * /tool/available/attribution_source/, and "once set, cannot be updated". The attribution windows depend on /tool/attribution_window/, which AMCP does
 * not read, so a window is the caller's, sent as typed (no read proves it). Nobody types the app or its attribution: they are found from the campaign and the app list
 * (src/tiktok-attached.ts), and the review reads the app list again.
 */
export const tiktokSmartPlusAppAdgroup = (b: JsonObject): boolean =>
  b.promotion_type === 'APP_ANDROID' || b.promotion_type === 'APP_IOS';
const appGoals = ['INSTALL', 'IN_APP_EVENT', 'VALUE'];
/**
 * Growth Max (r25-smartplus-app-rest; guides create-an-upgraded-smart-mini-games-campaign and create-an-upgraded-smart-minis-campaign, v1.3, read
 * 2026-12-04): under an APP_PROMOTION campaign with app_promotion_type MINIS, `promotion_type` is MINI_GAME or MINI_APP and `minis_id` names an
 * active TikTok Mini; the goal is VALUE with optimization_event AD_REVENUE_VALUE (or ACTIVE_PAY, Purchase value), billing OCPM, the placement TikTok only.
 */
export const tiktokSmartPlusMinisAdgroup = (b: JsonObject): boolean =>
  b.promotion_type === 'MINI_GAME' || b.promotion_type === 'MINI_APP';
function assertMinisAdgroup(b: JsonObject): void {
  if (!tiktokNumericId(b.minis_id))
    invalid('minis_id', 'minis_id must be the numeric ID of an active TikTok Mini the advertiser lists (/minis/get/).');
  if (b.optimization_goal !== 'VALUE')
    invalid('optimization_goal', 'A Growth Max ad group optimizes for VALUE (TikTok Growth Max guides).');
  if (!['AD_REVENUE_VALUE', 'ACTIVE_PAY'].includes(b.optimization_event))
    invalid('optimization_event', 'A Growth Max ad group’s optimization_event is AD_REVENUE_VALUE or ACTIVE_PAY.');
  for (const k of ['pixel_id', 'app_id', 'custom_conversion_id', 'app_attribution_source', 'app_data_source'])
    if (b[k] !== undefined) invalid(k, k + ' does not apply to a Growth Max ad group.');
  // The guides: "Set deep_bid_type to VO_MIN_ROAS or VO_HIGHEST_VALUE, and set bid_type to BID_TYPE_NO_BID" (DEFAULT and AEO are the other VALUE ad
  // groups'), and targeting is "AUTOMATIC or not specified", without audience suggestions. The table gives AD_REVENUE_VALUE; its own request example sends
  // ACTIVE_PAY, so both are accepted and TikTok decides.
  if (!['VO_MIN_ROAS', 'VO_HIGHEST_VALUE'].includes(b.deep_bid_type))
    invalid('deep_bid_type', 'A Growth Max ad group’s deep_bid_type is VO_MIN_ROAS or VO_HIGHEST_VALUE.');
  if (b.targeting_optimization_mode !== undefined && b.targeting_optimization_mode !== 'AUTOMATIC')
    invalid('targeting_optimization_mode', 'A Growth Max ad group uses AUTOMATIC targeting (or leaves it out).');
  if (b.suggestion_audience_enabled !== undefined)
    invalid('suggestion_audience_enabled', 'A Growth Max ad group takes no audience suggestions setting.');
  if (
    b.placement_type !== 'PLACEMENT_TYPE_NORMAL' ||
    !Array.isArray(b.placements) ||
    b.placements.length !== 1 ||
    b.placements[0] !== 'PLACEMENT_TIKTOK'
  )
    invalid(
      'placements',
      'A Growth Max ad group runs on TikTok only: send placement_type PLACEMENT_TYPE_NORMAL and placements ["PLACEMENT_TIKTOK"].',
    );
}
/**
 * The VALUE goal (value-based optimization), website and app (same page, read 2026-12-03): `deep_bid_type` is required (DEFAULT, AEO, VO_MIN_ROAS or
 * VO_HIGHEST_VALUE); `roas_bid` is required for VO_MIN_ROAS (0.01 to 1,000); `vbo_window` is SEVEN_DAYS or ZERO_DAY (some combinations are allowlist-only,
 * which TikTok's answer decides); `value_rule_set_id` is a rule set of the advertiser (/smart_plus/value_rule_set/get/) and is refused with
 * special_industries. `conversion_bid_price` is documented for CONVERT, TRAFFIC_LANDING_PAGE_VIEW, INSTALL and IN_APP_EVENT only, and `bid_price` for CLICK,
 * so a VALUE ad group bids with deep_bid_type and sends maximum delivery as its bid type. "Starting at the end of September 2026, you can no longer
 * create non-CBO App Install VBO campaigns via the API" (the campaign page, same slug family): the review refuses that combination.
 */
export const tiktokValueDeepBidTypes = ['DEFAULT', 'AEO', 'VO_MIN_ROAS', 'VO_HIGHEST_VALUE'];
export const tiktokValueWindows = ['SEVEN_DAYS', 'ZERO_DAY'];
const deepBidTypes = tiktokValueDeepBidTypes;
function assertValueFields(b: JsonObject): void {
  const value = b.optimization_goal === 'VALUE';
  if (!value) {
    for (const k of ['deep_bid_type', 'roas_bid', 'vbo_window'])
      if (b[k] !== undefined) invalid(k, k + ' belongs to ad groups that optimize for VALUE.');
  } else {
    if (!deepBidTypes.includes(b.deep_bid_type))
      invalid('deep_bid_type', 'A VALUE ad group needs deep_bid_type: ' + deepBidTypes.join(', ') + '.');
    if (b.deep_bid_type === 'VO_MIN_ROAS') {
      if (typeof b.roas_bid !== 'number' || !Number.isFinite(b.roas_bid) || b.roas_bid < 0.01 || b.roas_bid > 1000)
        invalid('roas_bid', 'deep_bid_type VO_MIN_ROAS needs roas_bid: a number from 0.01 to 1000.');
    } else if (b.roas_bid !== undefined) invalid('roas_bid', 'roas_bid is for deep_bid_type VO_MIN_ROAS only.');
    if (b.vbo_window !== undefined && !tiktokValueWindows.includes(b.vbo_window))
      invalid('vbo_window', 'vbo_window is SEVEN_DAYS or ZERO_DAY.');
    for (const k of ['conversion_bid_price', 'bid_price'])
      if (b[k] !== undefined)
        invalid(k, k + ' is not documented for the VALUE goal: its bidding is deep_bid_type (and roas_bid).');
    if (b.bid_type !== 'BID_TYPE_NO_BID')
      invalid(
        'bid_type',
        'A VALUE ad group sends bid_type BID_TYPE_NO_BID: no custom bid price is documented for its goal.',
      );
  }
  if (b.value_rule_set_id !== undefined && !tiktokNumericId(b.value_rule_set_id))
    invalid('value_rule_set_id', 'value_rule_set_id must be the numeric ID of a value rule set of the advertiser.');
}
// zipcode_ids stays a catalog ad group's setting: "When you create other types of Upgraded Smart+ Campaigns, zipcode_ids is not supported"
// (create-an-upgraded-smart-ad-group, read 2026-12-06), so TikTok may ignore it silently and the review would show targeting that is not applied.
const automatic = ['location_ids', 'spc_audience_age', 'languages', 'operating_systems', 'excluded_audience_ids'];
/** A Sales to an app catalog ad group, automatic targeting, suggestions off (create-an-upgraded-smart-ad-group, read 2026-12-04). */
const catalogAppAutomatic = [
  'location_ids',
  'zipcode_ids',
  'spc_audience_age',
  'languages',
  'audience_ids',
  'excluded_audience_ids',
  'gender',
];
const suggestions = [
  ...automatic,
  'age_groups',
  'gender',
  'audience_ids',
  'interest_category_ids',
  'interest_keyword_ids',
  'actions',
];
const manual = [
  'location_ids',
  'age_groups',
  'gender',
  'languages',
  'audience_ids',
  'excluded_audience_ids',
  'interest_category_ids',
  'interest_keyword_ids',
  'actions',
  'operating_systems',
  'min_android_version',
  'min_ios_version',
  'device_model_ids',
  'network_types',
  'carrier_ids',
  'device_price_ranges',
];
/** The targeting keys the create admits for a mode and suggestions setting; the edit of an ad group's targeting judges its restatement by them (r25-m4b-smartsettings). */
export const tiktokSmartPlusModeKeys = (mode: string, suggest: boolean): readonly string[] =>
  mode === 'MANUAL' ? manual : suggest ? suggestions : automatic;
// Pixel standard events usable for optimization (the Custom Conversion event list without PAGE_VIEW, which TikTok documents as not optimizable).
const events = [
  'ADD_BILLING',
  'ON_WEB_CART',
  'ON_WEB_ADD_TO_WISHLIST',
  'APPLICATION_APPROVAL',
  'BUTTON',
  'ON_WEB_REGISTER',
  'CONSULT',
  'CUSTOMIZE_PRODUCT',
  'DOWNLOAD_START',
  'FIND_LOCATION',
  'INITIATE_ORDER',
  'ON_WEB_ORDER',
  'SHOPPING',
  'SCHEDULE',
  'ON_WEB_SEARCH',
  'START_TRIAL',
  'SUBMIT_APPLICATION',
  'ON_WEB_SUBSCRIBE',
  'ON_WEB_DETAIL',
];
const clicks = ['OFF', 'ONE_DAY', 'SEVEN_DAYS', 'FOURTEEN_DAYS', 'TWENTY_EIGHT_DAYS'],
  views = ['OFF', 'ONE_DAY', 'SEVEN_DAYS'];
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const emoji = /\p{Extended_Pictographic}/u;
const amount = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && Math.abs(v * 100 - Math.round(v * 100)) <= 1e-9;
const time = (v: unknown) =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) &&
  !Number.isNaN(Date.parse(v.replace(' ', 'T') + 'Z'));

export const tiktokSmartPlusAdgroupKind = (p: CompiledRequest) =>
  p.gateway === 'tiktok_native_action' && p.method === 'POST' && p.path === tiktokSmartPlusAdgroupPath;
/**
 * Lead generation destinations (r25-m4b-smartlead; matrix G5 to G10). TikTok's guides "Create an Upgraded Smart+ Lead Generation Campaign
 * with Location as Website", "... with optimization location as TikTok direct messages", "... as instant messaging apps", "... as phone call"
 * and "... with multiple location selection", and "Create an Upgraded Smart+ Ad Group" (all https://business-api.tiktok.com/portal/docs/<slug>/v1.3,
 * read 2026-11-29 in the built-in browser) say, for the ad group:
 * - Instant Form: promotion_type LEAD_GENERATION, promotion_target_type INSTANT_PAGE, goal LEAD_GENERATION, no pixel (as before);
 * - website form: LEAD_GENERATION with EXTERNAL_WEBSITE, goal WEBSITE_ENGAGEMENT or CONVERT, a pixel and an optimization_event, OCPM; deep funnel
 *   optimization, custom conversions and the WEBSITE_ENGAGEMENT goal's attribution settings are left out (the page names none for them);
 * - TikTok direct messages: LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE, goal CLICK (CPC, bid_price) or CONVERSATION (OCPM, conversion_bid_price;
 *   optimization_event omitted or MESSAGE), no promotion_target_type, no pixel; choosing the TikTok account at the ad group (identity_type TT_USER or
 *   BC_AUTH_TT, identity_id, identity_authorized_bc_id) is allowlist-only, so TikTok's 40118 answers an advertiser without it;
 * - instant messaging apps: LEAD_GEN_CLICK_TO_SOCIAL_MEDIA_APP_MESSAGE, goal CLICK or CONVERSATION, messaging_app_type MESSENGER (the Facebook
 *   Page ID in messaging_app_account_id), WHATSAPP (phone_info), ZALO (zalo_id_type ZALO_OFFICIAL_ACCOUNT with the account ID, or ZALO_PHONE_ACCOUNT
 *   with phone_info and the CLICK goal only), LINE (account ID, CLICK only) or IM_URL (nothing else, CLICK only, the default for CLICK);
 *   CONVERSATION takes MESSENGER, WHATSAPP and Zalo only; message_event_set_id is for CONVERSATION and is filled in by TikTok when the account
 *   matches one event set. That read (`/ctm/message_event_set/get/`) is one an administrator must bind to the account first (RESOURCE_SCOPE_REQUIRED,
 *   tested 2026-11-30 offline), so a review does not read it and TikTok's own answer decides the event set;
 * - phone call: LEAD_GEN_CLICK_TO_CALL, goal CLICK, CPC with bid_price, no promotion_target_type; the number is the ad's, not the ad group's;
 * - several destinations: LEAD_GENERATION_MULTI_DESTINATION (allowlist-only), goal LEADS, optimization_event FORM, `optimization_locations` of at
 *   least two of the Website, Instant form and TikTok direct messages locations, a pixel when the website one is chosen, OCPM. The page spells
 *   the first location type "LEAD_GENRATION" in its table and "LEAD_GENERATION" in its example and in the ad group's promotion_type enum, and the
 *   ad's destination type for a direct message "TT_DIRECT_MESSAGAE": AMCP sends the first as LEAD_GENERATION and leaves the direct message
 *   location (and its destination) out, because the page's spelling of the second cannot be told from a typo.
 * Every destination's budget, schedule, placement and targeting rules are the ad group's own, below.
 * The business's phone number or messaging account is the advertiser's own contact detail, not a person's (owner's O4, 2026-11-29: yes, lead ads
 * may send them to TikTok). The review shows a number masked but for its last four digits, and no log, audit row or error detail carries it.
 */
export type TiktokLeadDestination = 'instant_form' | 'website' | 'direct_message' | 'im_app' | 'phone' | 'multi';
const leadPromotions: Readonly<Record<string, TiktokLeadDestination | undefined>> = Object.freeze({
  LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE: 'direct_message',
  LEAD_GEN_CLICK_TO_SOCIAL_MEDIA_APP_MESSAGE: 'im_app',
  LEAD_GEN_CLICK_TO_CALL: 'phone',
  LEAD_GENERATION_MULTI_DESTINATION: 'multi',
});
/** The destination of a lead generation ad group (a request body or a read row), or undefined for one that is not a lead ad group. */
export function tiktokLeadDestination(b: JsonObject): TiktokLeadDestination | undefined {
  if (b.promotion_type === 'LEAD_GENERATION')
    return b.promotion_target_type === 'EXTERNAL_WEBSITE' ? 'website' : 'instant_form';
  return typeof b.promotion_type === 'string' ? leadPromotions[b.promotion_type] : undefined;
}
/** Lead generation ad groups, whichever the destination. */
export const tiktokSmartPlusLeadAdgroup = (b: JsonObject) => tiktokLeadDestination(b) !== undefined;
/** The last four digits of a number, as a review shows it; nothing else of it. */
export const maskedPhone = (v: unknown) => {
  const digits = String(v ?? '').replace(/\D/g, '');
  return digits.length >= 4 ? '••••' + digits.slice(-4) : '••••';
};
/** Fields that only website conversion ad groups carry. */
const websiteOnly = [
  'pixel_id',
  'optimization_event',
  'custom_conversion_id',
  'click_attribution_window',
  'view_attribution_window',
  'engaged_view_attribution_window',
  'attribution_event_count',
];
/**
 * The website goals of this contract and what each takes (R2.5 M4; the module comment says where each fact is from): its billing event
 * (CPC for CLICK, OCPM for every other goal), the field of its custom bid, and whether it optimizes for a pixel event.
 */
const websiteGoals: Readonly<Record<string, {billing: string; bid: string; pixel: boolean}>> = Object.freeze({
  CONVERT: {billing: 'OCPM', bid: 'conversion_bid_price', pixel: true},
  // r25-tracking-gaps item 4: VALUE (see assertValueFields); its bid is not a price field, so `bid` names the one the conversion goals use only for the type.
  VALUE: {billing: 'OCPM', bid: 'conversion_bid_price', pixel: true},
  CLICK: {billing: 'CPC', bid: 'bid_price', pixel: false},
  TRAFFIC_LANDING_PAGE_VIEW: {billing: 'OCPM', bid: 'conversion_bid_price', pixel: false},
});
/** The goal's row for a website ad group, or undefined for a lead generation ad group and for a goal outside the contract. */
const websiteGoal = (b: JsonObject) =>
  b.promotion_type === 'WEBSITE' &&
  typeof b.optimization_goal === 'string' &&
  Object.hasOwn(websiteGoals, b.optimization_goal)
    ? websiteGoals[b.optimization_goal]
    : undefined;
/** A lead website ad group that names a catalog: the lead generic guide's Website location, which also takes the CLICK goal. */
const leadWebsiteCatalog = (b: JsonObject) => tiktokLeadDestination(b) === 'website' && b.catalog_id !== undefined;
/** Whether the ad group optimizes for an event of a pixel: a website conversion ad group, and neither a click nor a lead generation one. */
const websiteLocation = (l: unknown) => obj(l) && l.promotion_target_type === 'EXTERNAL_WEBSITE';
const usesPixel = (b: JsonObject) =>
  websiteGoal(b)?.pixel === true ||
  (tiktokLeadDestination(b) === 'website' && !(leadWebsiteCatalog(b) && b.optimization_goal === 'CLICK')) ||
  (tiktokLeadDestination(b) === 'multi' &&
    Array.isArray(b.optimization_locations) &&
    b.optimization_locations.some(websiteLocation));
/** The goals each lead destination takes (the guides, above). */
export const tiktokLeadGoals: Readonly<Record<string, string[]>> = Object.freeze({
  instant_form: ['LEAD_GENERATION'],
  website: ['WEBSITE_ENGAGEMENT', 'CONVERT'],
  direct_message: ['CLICK', 'CONVERSATION'],
  im_app: ['CLICK', 'CONVERSATION'],
  phone: ['CLICK'],
  multi: ['LEADS'],
});
/** The goals of one lead ad group (a body or a read row): a Website one that names a catalog also takes CLICK (the lead generic guide, read 2026-12-05). */
export const tiktokLeadGoalsOf = (b: JsonObject): string[] => {
  const d = tiktokLeadDestination(b);
  return d === undefined ? [] : leadWebsiteCatalog(b) ? [...tiktokLeadGoals.website!, 'CLICK'] : tiktokLeadGoals[d]!;
};
/** The pixel events of the website form location and of a multiple-location group's website one (the guides' lists and example). */
const leadEvents = [...events, 'FORM'];
const multiWebsiteEvents = ['ON_WEB_REGISTER', 'CONSULT', 'FORM', 'ON_WEB_SUBSCRIBE'];
const messagingTypes = ['MESSENGER', 'WHATSAPP', 'ZALO', 'LINE', 'IM_URL'];
const phoneParts = ['phone_region_code', 'phone_region_calling_code', 'phone_number'];
/** A business phone as TikTok's pages structure it: the region code, the calling code and the number, as text. Nothing of the number is in a message. */
export function assertTiktokPhoneInfo(
  v: unknown,
  field: string,
  fail: (field: string, message: string) => never,
): void {
  if (
    !obj(v) ||
    Object.keys(v).some(k => !phoneParts.includes(k)) ||
    !phoneParts.every(k => typeof v[k] === 'string' && v[k] !== '')
  )
    fail(field, field + ' must hold phone_region_code, phone_region_calling_code and phone_number, each as text.');
  const p = v as JsonObject;
  // The shapes are the pages' examples ("US", "+1", "12638282"); the pages state no length, so none is checked.
  if (!/^[A-Z]+$/.test(p.phone_region_code as string))
    fail(field + '/phone_region_code', 'phone_region_code is a region code in capitals, such as US.');
  if (!/^\+\d+$/.test(p.phone_region_calling_code as string))
    fail(field + '/phone_region_calling_code', 'phone_region_calling_code is a region calling code such as +1.');
  if (!/^\d+$/.test(p.phone_number as string))
    fail(field + '/phone_number', 'phone_number is digits only, with no symbol.');
}

function invalid(field: string, message: string): never {
  throw new MirrorError('INVALID_TIKTOK_SMART_PLUS_ADGROUP', message, {field});
}
/** Every refusal of a keyword list says the whole rule, once; `field` names the item and the part that broke it. */
function keywordsInvalid(field: string): never {
  invalid(
    field,
    'search_keywords must list 1 to 1,000 different records of a keyword (no surrounding spaces) and a match_type of PRECISE_WORD, PHRASE_WORD or BROAD_WORD.',
  );
}
/** The rule of one keyword's text, in one sentence (S3-1): the part of a keyword that broke it is `field`. */
function keywordTextInvalid(field: string): never {
  invalid(
    field,
    'A keyword is at most 80 characters and has no emoji, no control character and none of ! # $ % & ( ) * - / : ; < > ? @ \\ ^ _ ¥ …',
  );
}
/**
 * What TikTok excludes from the text of a keyword ("Create an Upgraded Smart+ Ad Group" and its update page, P14 and P15, read 2026-11-21): the
 * characters `! # $ % & ( ) * - / : ; < > ? @ \ ^ _ ¥ ……` (the ellipsis is U+2026, the yen sign U+00A5) and emoji. A control character is refused
 * locally as well (line breaks, tabs, NUL and the C1 range: Cc, and the two Unicode line and paragraph separators: Zl and Zp, which a regex
 * literal could not hold as escapes after the build): a keyword is one line of text.
 */
const keywordText = /[\p{Cc}\p{Zl}\p{Zp}!#$%&()*\-\/:;<>?@\\^_¥…]|\p{Extended_Pictographic}/u;
/** A keyword is at most 80 characters (counted as characters, not as bytes or by width). */
const keywordLength = 80;
/**
 * The shape of a Search ad group's keywords, for the create and for the edit of its keywords (src/tiktok-smart-plus-adgroup-updates.ts, which
 * lifts this refusal into its own): 1 to 1,000 records of exactly a keyword and a match_type, no pair twice. A keyword is sent as it is
 * written, so one with a space at either end is refused rather than trimmed, its match type is one TikTok's pages name, and its text is at most
 * 80 characters without emoji or any of the characters the pages exclude (S3-1, the lead's review of 27528f0e; `keywordText`). Nothing here
 * reads or contacts TikTok.
 */
export function assertTiktokSmartPlusSearchKeywords(list: unknown): void {
  if (!Array.isArray(list) || list.length < 1 || list.length > tiktokSearchKeywordLimit)
    keywordsInvalid('search_keywords');
  const seen = new Set<string>();
  list.forEach((item: unknown, i: number) => {
    const at = 'search_keywords/' + i;
    if (!obj(item) || Object.keys(item).some(k => k !== 'keyword' && k !== 'match_type')) keywordsInvalid(at);
    const {keyword, match_type: matchType} = item as JsonObject;
    if (typeof keyword !== 'string' || !keyword || keyword !== keyword.trim()) keywordsInvalid(at + '/keyword');
    if ([...keyword].length > keywordLength || keywordText.test(keyword)) keywordTextInvalid(at + '/keyword');
    if (!tiktokSearchMatchTypes.includes(matchType)) keywordsInvalid(at + '/match_type');
    const pair = JSON.stringify([keyword, matchType]);
    if (seen.has(pair)) keywordsInvalid(at);
    seen.add(pair);
  });
}
/** The TikTok account of a direct message ad group (allowlist-only). */
const identityFields = ['identity_type', 'identity_id', 'identity_authorized_bc_id'];
/** One destination's own rules (r25-m4b-smartlead; the module comment says where each is from). Every refusal is before any read. */
function assertLeadDestination(b: JsonObject, destination: TiktokLeadDestination): void {
  // Every independent rule of the destination is judged and the ad group is refused once with all that are broken (r25-violations-waves-1).
  const set = violationSet('INVALID_TIKTOK_SMART_PLUS_ADGROUP');
  // The lead generic guide (Website location, read 2026-12-05) takes CONVERT or CLICK for an ad group with a catalog; CLICK bills with CPC and takes no pixel or event.
  const goals = leadWebsiteCatalog(b) ? [...tiktokLeadGoals.website!, 'CLICK'] : tiktokLeadGoals[destination]!;
  const refuseFields = (fields: string[], why: string) => {
    const f = fields.find(k => b[k] !== undefined);
    if (f) invalid(f, '"' + f + '" ' + why);
  };
  // The rules that read the goal are judged only when the goal itself held.
  const goalOk = set.rule('optimization_goal', () => {
    if (destination !== 'instant_form' && !goals.includes(b.optimization_goal as string))
      invalid(
        'optimization_goal',
        'This lead generation destination optimizes for ' + goals.join(' or ') + ', and the page names no other goal.',
      );
  });
  set.rule('optimization_locations', () => {
    if (destination !== 'multi')
      refuseFields(['optimization_locations'], 'belongs to a LEAD_GENERATION_MULTI_DESTINATION ad group.');
  });
  set.rule('identity_type', () => {
    if (destination !== 'direct_message')
      refuseFields(
        identityFields,
        'selects the TikTok account of a direct message ad group; no other destination takes it.',
      );
  });
  set.rule('messaging_app_type', () => {
    if (destination !== 'im_app')
      refuseFields(
        ['messaging_app_type', 'zalo_id_type', 'messaging_app_account_id', 'message_event_set_id'],
        'belongs to an instant messaging app ad group.',
      );
  });
  set.rule('phone_info', () => {
    if (destination !== 'im_app')
      refuseFields(
        ['phone_info'],
        'belongs to a WhatsApp or Zalo ad group; the number of a phone call ad is the ad’s.',
      );
  });
  set.rule('promotion_target_type', () => {
    if (
      destination === 'direct_message' ||
      destination === 'phone' ||
      destination === 'im_app' ||
      destination === 'multi'
    ) {
      if (b.promotion_target_type !== undefined)
        invalid(
          'promotion_target_type',
          'promotion_target_type is not specified for this lead generation destination.',
        );
    }
  });
  set.rule('pixel_id', () => {
    if (destination !== 'website' && destination !== 'multi')
      refuseFields(
        ['pixel_id', 'custom_conversion_id'],
        'belongs to a website lead ad group; this destination uses no pixel.',
      );
  });
  if (destination === 'direct_message' || destination === 'phone' || destination === 'im_app') {
    set.rule('website_fields', () => {
      const web = websiteOnly.find(k => b[k] !== undefined);
      if (web) invalid(web, '"' + web + '" is not specified for a message or phone call lead ad group.');
    });
    set.rule('optimization_event', () => {
      if (
        goalOk &&
        b.optimization_event !== undefined &&
        !(b.optimization_goal === 'CONVERSATION' && b.optimization_event === 'MESSAGE')
      )
        invalid('optimization_event', 'optimization_event is omitted, or MESSAGE for the CONVERSATION goal.');
    });
  }
  if (destination === 'direct_message')
    set.rule('identity_type', () => {
      const given = identityFields.filter(k => b[k] !== undefined);
      if (given.length) {
        if (
          !['TT_USER', 'BC_AUTH_TT'].includes(b.identity_type as string) ||
          !(typeof b.identity_id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(b.identity_id))
        )
          invalid(
            'identity_type',
            'Choosing the TikTok account takes identity_type TT_USER or BC_AUTH_TT and its identity_id (allowlist-only at TikTok).',
          );
        if ((b.identity_type === 'BC_AUTH_TT') !== (b.identity_authorized_bc_id !== undefined))
          invalid(
            'identity_authorized_bc_id',
            'identity_authorized_bc_id goes with identity_type BC_AUTH_TT, and with no other.',
          );
      }
    });
  if (destination === 'website') {
    set.rule('promotion_target_type', () => {
      if (b.promotion_target_type !== 'EXTERNAL_WEBSITE')
        invalid('promotion_target_type', 'A website form ad group has promotion_target_type EXTERNAL_WEBSITE.');
    });
    const click = b.optimization_goal === 'CLICK';
    set.rule('pixel_id', () => {
      if (click) refuseFields(['pixel_id'], 'is not supported for the CLICK goal of a lead website ad group.');
      else if (!tiktokNumericId(b.pixel_id))
        invalid('pixel_id', 'pixel_id must be the numeric ID of the pixel to optimize for.');
    });
    set.rule('optimization_event', () => {
      if (click)
        refuseFields(['optimization_event'], 'is not supported for the CLICK goal of a lead website ad group.');
      else if (!leadEvents.includes(b.optimization_event as string))
        invalid('optimization_event', 'optimization_event must be a pixel event: ' + leadEvents.join(', ') + '.');
    });
    set.rule('custom_conversion_id', () =>
      refuseFields(['custom_conversion_id'], 'is not part of the website form ad group contract.'),
    );
    set.rule('attribution', () => {
      if (goalOk && (b.optimization_goal === 'WEBSITE_ENGAGEMENT' || click)) {
        const w = websiteOnly
          .filter(k => !['pixel_id', 'optimization_event'].includes(k))
          .find(k => b[k] !== undefined);
        // The message names the goal the body has (review S3 of 2026-12-05: a CLICK body was told about WEBSITE_ENGAGEMENT).
        if (w)
          invalid(
            w,
            'The ' +
              (click ? 'CLICK' : 'WEBSITE_ENGAGEMENT') +
              ' goal takes no attribution setting: the page lists none for it.',
          );
      }
    });
  }
  if (destination === 'im_app') set.rule('messaging_app', () => assertMessagingApp(b, goalOk));
  if (destination === 'multi') {
    set.rule('optimization_event', () => {
      if (b.optimization_event !== 'FORM')
        invalid('optimization_event', 'A multiple-location ad group has optimization_event FORM.');
    });
    const places = b.optimization_locations;
    const two = set.rule('optimization_locations', () => {
      if (!Array.isArray(places) || places.length < 2 || places.length > 2)
        invalid(
          'optimization_locations',
          'optimization_locations holds the Website and the Instant form locations: two records.',
        );
    });
    const kinds = new Set<string>();
    let located = two;
    if (Array.isArray(places))
      places.slice(0, 2).forEach((l: unknown, i: number) => {
        const at = 'optimization_locations/' + i;
        located =
          set.rule(at, () => {
            if (
              !obj(l) ||
              Object.keys(l).some(k => !['promotion_type', 'promotion_target_type', 'optimization_event'].includes(k))
            )
              invalid(at, 'Each location holds promotion_type, promotion_target_type and optimization_event.');
            const t = l as JsonObject;
            if (t.promotion_type !== 'LEAD_GENERATION')
              invalid(
                at + '/promotion_type',
                'A location here has promotion_type LEAD_GENERATION: the TikTok direct messages location is not qualified (its ad destination type is spelled TT_DIRECT_MESSAGAE on TikTok’s page).',
              );
            if (t.promotion_target_type === 'EXTERNAL_WEBSITE') {
              if (!multiWebsiteEvents.includes(t.optimization_event as string))
                invalid(
                  at + '/optimization_event',
                  'The website location’s optimization_event is one of ' + multiWebsiteEvents.join(', ') + '.',
                );
            } else if (t.promotion_target_type === 'INSTANT_PAGE') {
              if (t.optimization_event !== 'FORM')
                invalid(at + '/optimization_event', 'The Instant form location’s optimization_event is FORM.');
            } else invalid(at + '/promotion_target_type', 'promotion_target_type is EXTERNAL_WEBSITE or INSTANT_PAGE.');
            kinds.add(t.promotion_target_type as string);
          }) && located;
      });
    // The once-each rule reads the kinds of both locations, so it is judged only when both held.
    if (located)
      set.rule('optimization_locations', () => {
        if (kinds.size !== 2)
          invalid('optimization_locations', 'The two locations are the website and the Instant form, once each.');
      });
    set.rule('pixel_id', () => {
      if (!tiktokNumericId(b.pixel_id))
        invalid('pixel_id', 'The website location needs pixel_id, the numeric ID of the pixel.');
    });
  }
  set.done();
}
/** The shape rules of an app promotion ad group; the campaign, the app list and the app's eligibility are the state's (the impact below). */
function assertAppAdgroup(b: JsonObject): void {
  // Every independent rule is judged and the ad group is refused once with all that are broken (r25-violations-waves-1).
  const set = violationSet('INVALID_TIKTOK_SMART_PLUS_ADGROUP');
  // The rules that read the goal are judged only when the goal itself held.
  const goalOk = set.rule('optimization_goal', () => {
    // A Sales to an app catalog ad group also optimizes for CLICK (create-upgraded-smart-catalog-ads-for-app, read 2026-12-04).
    if (!(b.catalog_id !== undefined ? catalogAppGoals : appGoals).includes(b.optimization_goal as string))
      invalid(
        'optimization_goal',
        'An app promotion ad group optimizes for INSTALL, IN_APP_EVENT or VALUE' +
          (b.catalog_id !== undefined ? ' (CLICK too, for a Sales to an app catalog ad group)' : '') +
          '.',
      );
  });
  set.rule('promotion_target_type', () => {
    if (b.promotion_target_type !== undefined)
      invalid('promotion_target_type', 'promotion_target_type applies to lead generation ad groups only.');
  });
  set.rule('app_id', () => {
    if (!tiktokNumericId(b.app_id))
      invalid('app_id', 'app_id must be the numeric ID of an app the advertiser lists (/app/list/).');
  });
  // "optimization_event is required ... pixel_id is not specified and optimization_goal is IN_APP_EVENT or VALUE"; INSTALL names none.
  if (goalOk)
    set.rule('optimization_event', () => {
      if (b.optimization_goal === 'IN_APP_EVENT' || b.optimization_goal === 'VALUE') {
        if (typeof b.optimization_event !== 'string' || !/^[A-Z][A-Z0-9_]{1,63}$/.test(b.optimization_event))
          invalid(
            'optimization_event',
            'An IN_APP_EVENT or VALUE ad group needs optimization_event: an app event the app supports (/app/optimization_event/).',
          );
      } else if (
        // create-upgraded-smart-catalog-ads-for-app: "INSTALL (with optimization_event as ACTIVE)" for a Sales to an app catalog ad group (review S3-5).
        !(b.catalog_id !== undefined && b.optimization_goal === 'INSTALL' && b.optimization_event === 'ACTIVE') &&
        b.optimization_event !== undefined
      )
        invalid(
          'optimization_event',
          'An ' +
            String(b.optimization_goal).replace(/[^A-Z_]/g, '') +
            ' ad group takes no optimization_event: TikTok requires it for IN_APP_EVENT and VALUE only.',
        );
    });
  set.rule('pixel_id', () => {
    if (b.pixel_id !== undefined)
      invalid(
        'pixel_id',
        'pixel_id is not supported on an app ad group: TikTok does not support a pixel for INSTALL or IN_APP_EVENT.',
      );
  });
  // "custom_conversion_id ... valid only when ... optimization_goal is CONVERT or IN_APP_EVENT" and optimization_event matches (the review reads it).
  set.rule('custom_conversion_id', () => {
    if (b.custom_conversion_id !== undefined) {
      if (goalOk && b.optimization_goal !== 'IN_APP_EVENT')
        invalid(
          'custom_conversion_id',
          'A custom conversion goes with the goal IN_APP_EVENT (or CONVERT, on a pixel).',
        );
      if (!tiktokNumericId(b.custom_conversion_id))
        invalid('custom_conversion_id', 'custom_conversion_id must be a numeric custom conversion ID.');
    }
  });
  // The attribution windows are typed by the caller and judged by TikTok: the allowed combinations come from /tool/attribution_window/, which AMCP's
  // captured catalog does not hold, so the review names them as the caller's values (r25-tracking-gaps, the lead's rule (b)).
  set.rule('app_attribution_source', () => {
    if (b.app_attribution_source !== undefined && !['MMP', 'SAN'].includes(b.app_attribution_source))
      invalid('app_attribution_source', 'app_attribution_source is MMP or SAN.');
  });
  set.rule('app_data_source', () => {
    if (b.app_data_source !== undefined && !['MMP', 'EVENT_SDK', 'EVENT_API'].includes(b.app_data_source))
      invalid('app_data_source', 'app_data_source is MMP, EVENT_SDK or EVENT_API.');
  });
  set.rule('app_data_source', () => {
    if ((b.app_attribution_source === undefined) !== (b.app_data_source === undefined))
      invalid('app_data_source', 'app_attribution_source and app_data_source are set together.');
  });
  set.done();
}
const tiktokNumericIdLike = (v: unknown) => typeof v === 'string' && /^[1-9][0-9]{0,18}$/.test(v);
/** The instant messaging app, account and phone rules of one ad group (the guide and the ad group page: messaging_app_type and its notes). */
function assertMessagingApp(b: JsonObject, goalOk = true): void {
  // The messaging app's type decides which account rules apply; the type rules are judged together with the rest (r25-violations-waves-1).
  const set = violationSet('INVALID_TIKTOK_SMART_PLUS_ADGROUP');
  const goal = b.optimization_goal,
    type = b.messaging_app_type ?? (goal === 'CLICK' ? 'IM_URL' : undefined);
  const known = set.rule('messaging_app_type', () => {
    if (!messagingTypes.includes(type as string))
      invalid(
        'messaging_app_type',
        'messaging_app_type is MESSENGER, WHATSAPP, ZALO, LINE or IM_URL (the CONVERSATION goal needs one of the first three).',
      );
  });
  set.rule('messaging_app_type', () => {
    if (known && goal === 'CONVERSATION' && !['MESSENGER', 'WHATSAPP', 'ZALO'].includes(type as string))
      invalid('messaging_app_type', 'The CONVERSATION goal takes MESSENGER, WHATSAPP or ZALO only.');
  });
  const none = (k: string, why: string) =>
    set.rule(k, () => {
      if (b[k] !== undefined) invalid(k, '"' + k + '" ' + why);
    });
  const account = () =>
    set.rule('messaging_app_account_id', () => {
      if (
        typeof b.messaging_app_account_id !== 'string' ||
        !b.messaging_app_account_id.trim() ||
        /\s/.test(b.messaging_app_account_id)
      )
        invalid(
          'messaging_app_account_id',
          'messaging_app_account_id is the ID of the messaging app account, as text.',
        );
    });
  const phone = () => set.rule('phone_info', () => assertTiktokPhoneInfo(b.phone_info, 'phone_info', invalid));
  if (!known) return set.done();
  if (type === 'MESSENGER') {
    if (account())
      set.rule('messaging_app_account_id', () => {
        if (!/^\d+$/.test(b.messaging_app_account_id as string))
          invalid('messaging_app_account_id', 'A Messenger account is a Facebook Page ID: numbers only.');
      });
    none('zalo_id_type', 'is for Zalo only.');
    none('phone_info', 'is for WhatsApp and Zalo phone accounts only.');
  } else if (type === 'WHATSAPP') {
    phone();
    none('zalo_id_type', 'is for Zalo only.');
    none('messaging_app_account_id', 'is ignored for WhatsApp: TikTok fills it from phone_info.');
  } else if (type === 'ZALO') {
    set.rule('zalo_id_type', () => {
      if (!['ZALO_OFFICIAL_ACCOUNT', 'ZALO_PHONE_ACCOUNT'].includes(b.zalo_id_type as string))
        invalid('zalo_id_type', 'zalo_id_type is ZALO_OFFICIAL_ACCOUNT or ZALO_PHONE_ACCOUNT.');
    });
    if (b.zalo_id_type === 'ZALO_OFFICIAL_ACCOUNT') {
      account();
      none('phone_info', 'is for a Zalo phone account only.');
    } else if (b.zalo_id_type === 'ZALO_PHONE_ACCOUNT') {
      // An unknown zalo_id_type has said its own sentence; the phone account's rules are judged only for the phone account.
      set.rule('zalo_id_type', () => {
        if (goalOk && goal !== 'CLICK') invalid('zalo_id_type', 'ZALO_PHONE_ACCOUNT goes with the CLICK goal only.');
      });
      phone();
      none('messaging_app_account_id', 'is ignored for a Zalo phone account: TikTok fills it from phone_info.');
    }
  } else if (type === 'LINE') {
    account();
    none('zalo_id_type', 'is for Zalo only.');
    none('phone_info', 'is for WhatsApp and Zalo phone accounts only.');
  } else {
    for (const k of ['zalo_id_type', 'messaging_app_account_id', 'phone_info']) none(k, 'is not specified for IM_URL.');
  }
  if (b.message_event_set_id !== undefined) {
    set.rule('message_event_set_id', () => {
      // The goal half is judged only when the goal itself held (the destination's goal rule).
      if (goalOk && goal !== 'CONVERSATION')
        invalid('message_event_set_id', 'message_event_set_id is for the CONVERSATION goal.');
    });
    set.rule('message_event_set_id', () => {
      if (!tiktokNumericIdLike(b.message_event_set_id))
        invalid('message_event_set_id', 'message_event_set_id must be the numeric ID of a message event set.');
    });
  }
  set.done();
}

/** The documented defaults for the targeting mode, applied so review and verification compare what TikTok creates. */
export const tiktokSmartPlusTargetingMode = (b: JsonObject) => ({
  mode: (b.targeting_optimization_mode ?? 'AUTOMATIC') as string,
  suggest: b.suggestion_audience_enabled === true,
});

/** Validates the request before review; nothing here reads or contacts TikTok. */
export function assertTiktokSmartPlusAdgroup(plan: CompiledRequest, body: JsonObject): void {
  // Every independent rule is judged and the ad group is refused once with all that are broken (r25-violations-waves-1). The rules below
  // are grouped by what they read: a group stops at its own first broken rule, never another group's.
  const set = violationSet('INVALID_TIKTOK_SMART_PLUS_ADGROUP');
  set.rule('body', () => {
    const extra = Object.keys(body).find(k => !keys.includes(k));
    if (extra)
      invalid(
        extra,
        '"' +
          extra +
          '" is outside the qualified Smart+ ad group contract (website conversion, value, click and landing page view, app promotion and Instant Form lead generation ad groups).',
      );
  });
  set.rule('advertiser_id', () => {
    if (body.advertiser_id !== undefined && String(body.advertiser_id) !== plan.accountId)
      invalid('advertiser_id', 'advertiser_id must equal the selected advertiser.');
  });
  set.rule('request_id', () => {
    if (
      typeof body.request_id !== 'string' ||
      !/^[1-9][0-9]{0,18}$/.test(body.request_id) ||
      BigInt(body.request_id) > 9223372036854775807n
    )
      invalid(
        'request_id',
        'request_id, when sent, must be a string holding a positive 64-bit integer, which TikTok uses to create the ad group only once; leave it out and AMCP fills one at prepare.',
      );
  });
  set.rule('campaign_id', () => {
    if (!tiktokNumericId(body.campaign_id))
      invalid('campaign_id', 'campaign_id must be the numeric ID of an Upgraded Smart+ campaign.');
  });
  // DISABLE, or ENABLE under a Smart+ campaign the review reads DISABLE (Q14, owner 2026-11-15; R2.5 M4, L1-05): the paused-parent rule of
  // src/paused-parents.ts decides that on the state it reads, at prepare and again at execute, so this shape check allows what its level does.
  set.rule('operation_status', () => {
    if (!(pausedParentChildStatuses(plan) ?? ['DISABLE']).includes(body.operation_status))
      invalid(
        'operation_status',
        'Send operation_status DISABLE, or ENABLE under a Smart+ campaign the review reads DISABLE: TikTok enables new Smart+ ad groups by default.',
      );
  });
  set.rule('adgroup_name', () => {
    const name = body.adgroup_name;
    if (typeof name !== 'string' || !name.trim() || [...name].length > 512 || emoji.test(name))
      invalid('adgroup_name', 'adgroup_name must be nonempty text of at most 512 characters without emoji.');
  });
  const lead = tiktokSmartPlusLeadAdgroup(body),
    destination = tiktokLeadDestination(body),
    app = tiktokSmartPlusAppAdgroup(body),
    minis = tiktokSmartPlusMinisAdgroup(body),
    goal = lead || app || minis ? undefined : websiteGoal(body);
  if (destination) set.rule('destination', () => assertLeadDestination(body, destination));
  if (app) set.rule('app', () => assertAppAdgroup(body));
  else if (minis) set.rule('minis', () => assertMinisAdgroup(body));
  else
    set.rule('app_id', () => {
      for (const k of ['app_id', 'app_attribution_source', 'app_data_source', 'minis_id'])
        if (body[k] !== undefined)
          invalid(
            k,
            k +
              (k === 'minis_id'
                ? ' belongs to Growth Max ad groups (promotion_type MINI_APP or MINI_GAME).'
                : ' belongs to app promotion ad groups (promotion_type APP_ANDROID or APP_IOS).'),
          );
    });
  set.rule('goal', () => {
    if (destination === 'instant_form') {
      if (body.promotion_target_type !== 'INSTANT_PAGE' || body.optimization_goal !== 'LEAD_GENERATION')
        invalid(
          'promotion_target_type',
          'Instant Form lead generation ad groups use promotion_target_type INSTANT_PAGE and optimization_goal LEAD_GENERATION (a website form is promotion_target_type EXTERNAL_WEBSITE).',
        );
      const web = websiteOnly.find(k => body[k] !== undefined);
      if (web)
        invalid(
          web,
          '"' +
            web +
            '" belongs to website conversion ad groups; Instant Form ad groups optimize for form submissions.',
        );
    } else if (lead || app || minis) {
      // Each other destination's own rules were run above (assertLeadDestination, assertAppAdgroup).
    } else {
      if (!goal)
        invalid(
          'optimization_goal',
          'Qualified ad groups are website ad groups (promotion_type WEBSITE) that optimize for CONVERT, VALUE, CLICK or TRAFFIC_LANDING_PAGE_VIEW, app promotion ad groups (promotion_type APP_ANDROID or APP_IOS) that optimize for INSTALL, IN_APP_EVENT or VALUE, Growth Max ad groups (promotion_type MINI_GAME or MINI_APP) that optimize for VALUE, or Instant Form lead generation ad groups (promotion_type LEAD_GENERATION).',
        );
      if (body.promotion_target_type !== undefined)
        invalid('promotion_target_type', 'promotion_target_type applies to lead generation ad groups only.');
      if (goal.pixel) {
        if (!tiktokNumericId(body.pixel_id))
          invalid('pixel_id', 'pixel_id must be the numeric ID of the pixel to optimize for.');
        if (!events.includes(body.optimization_event))
          invalid(
            'optimization_event',
            'optimization_event must be an optimizable pixel event: ' + events.join(', ') + '.',
          );
        if (body.custom_conversion_id !== undefined && !tiktokNumericId(body.custom_conversion_id))
          invalid('custom_conversion_id', 'custom_conversion_id must be a numeric custom conversion ID.');
      } else {
        // TikTok supports no pixel for CLICK or TRAFFIC_LANDING_PAGE_VIEW and documents no attribution window for either (the module
        // comment), so each field a conversion ad group carries is refused on a click or landing page view one.
        const web = websiteOnly.find(k => body[k] !== undefined);
        if (web)
          invalid(
            web,
            'A click or landing page view ad group takes no pixel, optimization event, custom conversion or attribution setting: TikTok does not support them for these goals.',
          );
      }
    }
  });
  // The custom bid is bid_price on a click ad group and conversion_bid_price on every other goal; the other field is refused, so that
  // a bid is never sent in a field its goal does not read.
  // A lead ad group's click goal bids with bid_price and bills with CPC, as a website click one does; every other lead goal bids with
  // conversion_bid_price and bills with OCPM (the guides above).
  const clickBid = goal ? goal.bid === 'bid_price' : (lead || app) && body.optimization_goal === 'CLICK';
  const bid = clickBid ? 'bid_price' : 'conversion_bid_price';
  // The VALUE goal (website or app) bids with deep_bid_type: its own rules (assertValueFields) replace the price rules below.
  set.rule('value', () => assertValueFields(body));
  const isValue = !lead && body.optimization_goal === 'VALUE';
  // The bid and the billing event read the goal, so they are judged only when no rule refused the goal.
  const goalHeld = !set.found.some(v => v.field === 'optimization_goal');
  if (goalHeld)
    set.rule('bid', () => {
      if (isValue) {
        // no bid price field is documented for VALUE
      } else if (bid === 'bid_price') {
        if (body.conversion_bid_price !== undefined)
          invalid(
            'conversion_bid_price',
            'A CLICK ad group sets its custom bid in bid_price, not conversion_bid_price.',
          );
      } else if (body.bid_price !== undefined)
        invalid(
          'bid_price',
          'bid_price is the custom bid of a CLICK ad group; this ad group sets conversion_bid_price.',
        );
      if (isValue) {
        // bid_type is checked by assertValueFields
      } else if (body.bid_type === 'BID_TYPE_CUSTOM') {
        if (!amount(body[bid])) {
          if (bid === 'bid_price')
            invalid(
              'bid_price',
              'A custom bid (BID_TYPE_CUSTOM) on a CLICK ad group needs bid_price: a positive amount with at most two decimals.',
            );
          invalid(
            'conversion_bid_price',
            'Cost cap bidding needs conversion_bid_price: a positive amount with at most two decimals.',
          );
        }
      } else if (body.bid_type === 'BID_TYPE_NO_BID') {
        if (body[bid] !== undefined) {
          if (bid === 'bid_price') invalid('bid_price', 'Maximum delivery (BID_TYPE_NO_BID) takes no bid_price.');
          invalid('conversion_bid_price', 'Maximum delivery (BID_TYPE_NO_BID) takes no conversion_bid_price.');
        }
      } else invalid('bid_type', 'bid_type must be BID_TYPE_NO_BID or BID_TYPE_CUSTOM.');
    });
  if (goalHeld)
    set.rule('billing_event', () => {
      const billing = goal?.billing ?? (clickBid ? 'CPC' : 'OCPM');
      if (body.billing_event !== billing) {
        if (billing === 'CPC') invalid('billing_event', 'Click ad groups bill with CPC.');
        invalid('billing_event', 'Website conversion, landing page view and lead generation ad groups bill with OCPM.');
      }
    });
  set.rule('attribution', () => {
    const windows = ['click_attribution_window', 'view_attribution_window', 'engaged_view_attribution_window'].filter(
      k => body[k] !== undefined,
    );
    if (windows.length && (body.click_attribution_window === undefined || body.view_attribution_window === undefined))
      invalid(
        'click_attribution_window',
        'Attribution windows are set together: click_attribution_window and view_attribution_window, optionally engaged_view_attribution_window.',
      );
    if (body.click_attribution_window !== undefined && !clicks.includes(body.click_attribution_window))
      invalid('click_attribution_window', 'click_attribution_window must be one of ' + clicks.join(', ') + '.');
    for (const k of ['view_attribution_window', 'engaged_view_attribution_window'])
      if (body[k] !== undefined && !views.includes(body[k]))
        invalid(k, k + ' must be one of ' + views.join(', ') + '.');
    if (
      body.attribution_event_count !== undefined &&
      !['UNSET', 'EVERY', 'ONCE'].includes(body.attribution_event_count)
    )
      invalid('attribution_event_count', 'attribution_event_count must be UNSET, EVERY or ONCE.');
  });
  // Search keywords (R2.5 M4, package r25-m4-search2): their shape here; whether the campaign is a Search campaign is the state's, below.
  set.rule('search_keywords', () => {
    if (body.search_keywords !== undefined) assertTiktokSmartPlusSearchKeywords(body.search_keywords);
  });
  set.rule('automated_keywords_enabled', () => {
    if (body.automated_keywords_enabled !== undefined && typeof body.automated_keywords_enabled !== 'boolean')
      invalid('automated_keywords_enabled', 'automated_keywords_enabled must be true or false.');
  });
  set.rule('targeting', () => {
    if (
      body.targeting_optimization_mode !== undefined &&
      !['AUTOMATIC', 'MANUAL'].includes(body.targeting_optimization_mode)
    )
      invalid('targeting_optimization_mode', 'targeting_optimization_mode must be AUTOMATIC or MANUAL.');
    const {mode, suggest} = tiktokSmartPlusTargetingMode(body);
    if (
      body.suggestion_audience_enabled !== undefined &&
      (typeof body.suggestion_audience_enabled !== 'boolean' || mode !== 'AUTOMATIC')
    )
      invalid(
        'suggestion_audience_enabled',
        'suggestion_audience_enabled is a boolean that applies to AUTOMATIC targeting only.',
      );
    const spec = body.targeting_spec;
    if (!obj(spec)) invalid('targeting_spec', 'targeting_spec is required.');
    // Growth Max (S3-1, Opus review of 48224faf): automatic targeting also lists gender and zipcode_ids for a Mini.
    const catalogApp = tiktokSmartPlusAppAdgroup(body) && body.catalog_id !== undefined;
    // An app promotion catalog ad group with audience suggestions (r25-smartplus-catalog-3b): it names product_source CATALOG as a Sales to an app one may, so the
    // suggestion list applies and the review (`catalogAdgroupCheck`) refuses what its campaign does not take.
    const ambiguousApp = catalogApp && body.product_source === 'CATALOG';
    const catalogApp0 = catalogApp && !(ambiguousApp && suggest);
    const base0 =
      mode === 'MANUAL'
        ? // A catalog ad group's custom targeting also lists shopping ads retargeting and the catalog Search page's settings (create-an-upgraded-smart-ad-group, read 2026-12-04).
          body.catalog_id !== undefined
          ? [...manual, ...catalogManualTargeting]
          : manual
        : catalogApp0
          ? // A Sales to an app ad group in automatic mode, suggestions off: the page's own list (create-an-upgraded-smart-ad-group, read 2026-12-04; review S3-3).
            catalogAppAutomatic
          : suggest
            ? suggestions
            : tiktokSmartPlusMinisAdgroup(body)
              ? [...automatic, 'gender', 'zipcode_ids']
              : automatic;
    // A catalog ad group's automatic lists add zipcode_ids and purchase intention (the travel guide); an app group that may be an app promotion one (it sends product_source
    // CATALOG) also takes the operating system of the page's list for app ad groups, and the review judges it against its campaign (r25-smartplus-catalog-3b, review S2-1).
    const base =
      mode !== 'MANUAL' && body.catalog_id !== undefined
        ? [...base0, ...catalogAutomaticTargeting, ...(ambiguousApp ? ['operating_systems'] : [])]
        : base0;
    // Sales to an app names its app targeting type in the targeting (create-an-upgraded-smart-ad-group: "targeting_spec.app_targeting_type").
    const allowed = catalogApp ? [...base, 'app_targeting_type'] : base;
    const ignored = Object.keys(spec).find(k => !allowed.includes(k));
    if (ignored)
      invalid(
        'targeting_spec/' + ignored,
        '"' +
          ignored +
          '" is not used with ' +
          (mode === 'MANUAL'
            ? 'MANUAL targeting'
            : suggest
              ? 'AUTOMATIC targeting with audience suggestions'
              : 'AUTOMATIC targeting without audience suggestions') +
          '; TikTok would silently ignore it.',
      );
    // ALL is allowlist-only and built, gated (r25-m4b-smartsettings, G17): TikTok's 40118 answers an advertiser without it, and the review names the allowlist.
    if (
      spec.spc_audience_age !== undefined &&
      !['ALL', 'OVER_EIGHTEEN', 'OVER_TWENTY_FIVE'].includes(spec.spc_audience_age)
    )
      invalid('targeting_spec/spc_audience_age', 'spc_audience_age must be ALL, OVER_EIGHTEEN or OVER_TWENTY_FIVE.');
    // Only app promotion ad groups may target 13-17 year olds.
    validateTiktokTargeting(spec, invalid, {
      path: 'targeting_spec/',
      maxAges: ['AGE_18_24', 'AGE_25_34', 'AGE_35_44', 'AGE_45_54', 'AGE_55_100'],
      // "location_ids and/or zipcode_ids" (the catalog Search page, read 2026-12-05).
      requireLocations: !(body.catalog_id !== undefined && spec.zipcode_ids !== undefined),
    });
  });
  // The catalog ad group's own targeting settings: each its own rule, so they report with the rest of the targeting (review S3).
  if (obj(body.targeting_spec) && body.catalog_id !== undefined) {
    const spec = body.targeting_spec,
      {mode} = tiktokSmartPlusTargetingMode(body);
    assertCatalogManualTargeting(spec, invalid, set.rule);
    if (mode === 'MANUAL') assertShoppingRetargeting(spec, invalid, set.rule);
  }
  // The catalog of a catalog ad group (r25-smartplus-catalog): its shape, and the app targeting type of Sales to an app. A rule of its own, so that it
  // and the targeting rule report together (review S3-2).
  set.rule('catalog_id', () => {
    const spec = body.targeting_spec;
    if (obj(spec))
      assertCatalogAdgroup(body, spec, invalid, {
        minis: tiktokSmartPlusMinisAdgroup(body),
        app: tiktokSmartPlusAppAdgroup(body),
      });
  });
  set.rule('budget', () => {
    // BUDGET_MODE_DAY is the safe budget increase's mode (SCALE_BUDGET, allowlist-only; r25-m4b-smartsettings).
    if (
      body.budget_mode !== undefined &&
      ![
        'BUDGET_MODE_TOTAL',
        'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
        ...(body.budget_auto_adjust_strategy === 'SCALE_BUDGET' ? ['BUDGET_MODE_DAY'] : []),
      ].includes(body.budget_mode)
    )
      invalid('budget_mode', 'budget_mode must be BUDGET_MODE_TOTAL or BUDGET_MODE_DYNAMIC_DAILY_BUDGET.');
    if ((body.budget_mode === undefined) !== (body.budget === undefined))
      invalid('budget', 'budget_mode and budget are set together, for campaigns without campaign budget optimization.');
    if (body.budget !== undefined && !amount(body.budget))
      invalid('budget', 'budget must be a positive amount with at most two decimals.');
  });
  set.rule('schedule', () => {
    if (!['SCHEDULE_FROM_NOW', 'SCHEDULE_START_END'].includes(body.schedule_type))
      invalid('schedule_type', 'schedule_type must be SCHEDULE_FROM_NOW or SCHEDULE_START_END.');
    if (!time(body.schedule_start_time) || body.schedule_start_time >= '2028-01-01 00:00:00')
      invalid('schedule_start_time', 'schedule_start_time is YYYY-MM-DD HH:MM:SS in UTC, before 2028-01-01 00:00:00.');
    if (body.schedule_type === 'SCHEDULE_START_END') {
      if (
        !time(body.schedule_end_time) ||
        body.schedule_end_time > '2038-01-01 00:00:00' ||
        body.schedule_end_time <= body.schedule_start_time
      )
        invalid(
          'schedule_end_time',
          'schedule_end_time is YYYY-MM-DD HH:MM:SS in UTC, after the start and no later than 2038-01-01 00:00:00.',
        );
    } else if (body.schedule_end_time !== undefined)
      invalid('schedule_end_time', 'SCHEDULE_FROM_NOW takes no end time.');
    if (body.budget_mode === 'BUDGET_MODE_TOTAL' && body.schedule_type !== 'SCHEDULE_START_END')
      invalid('schedule_type', 'A lifetime budget needs SCHEDULE_START_END with an end time.');
    // The converse: a schedule with an end needs a total budget on the campaign or the ad group (R2.5 M4, S2-1, the lead's review of eb0c133f). TikTok's
    // update page allows SCHEDULE_START_END only then (DOCS-EVIDENCE row 4, 2026-11-20; the create page's text is unread, LV-19), so the contract fails
    // closed: an ad group that carries its own dynamic daily budget says so itself, here; one under campaign budget optimization is judged on the
    // campaign's mode, which the review reads (tiktokSmartPlusAdgroupImpact).
    if (body.schedule_type === 'SCHEDULE_START_END' && body.budget_mode === 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET')
      invalid(
        'schedule_type',
        'A schedule with an end (SCHEDULE_START_END) needs a total budget (BUDGET_MODE_TOTAL) on the campaign or the ad group.',
      );
  });
  set.rule('dayparting', () => {
    if (body.dayparting !== undefined && (typeof body.dayparting !== 'string' || !/^[01]{336}$/.test(body.dayparting)))
      invalid('dayparting', 'dayparting is 336 characters of 0 and 1 (48 half hours for each day, Monday first).');
  });
  set.rule('placements', () => {
    if (
      body.placement_type !== undefined &&
      !['PLACEMENT_TYPE_AUTOMATIC', 'PLACEMENT_TYPE_NORMAL'].includes(body.placement_type)
    )
      invalid('placement_type', 'placement_type must be PLACEMENT_TYPE_AUTOMATIC or PLACEMENT_TYPE_NORMAL.');
    const placements = lead
      ? ['PLACEMENT_TIKTOK', 'PLACEMENT_PANGLE', 'PLACEMENT_GLOBAL_APP_BUNDLE']
      : ['PLACEMENT_TIKTOK', 'PLACEMENT_PANGLE'];
    if (body.placement_type === 'PLACEMENT_TYPE_NORMAL') {
      const p = body.placements;
      if (!Array.isArray(p) || !p.length || !p.every(v => placements.includes(v)) || new Set(p).size !== p.length)
        invalid('placements', 'Selected placements are one or more of ' + placements.join(', ') + '.');
    } else if (body.placements !== undefined)
      invalid(
        'placements',
        'placements apply only with PLACEMENT_TYPE_NORMAL; TikTok overwrites them under automatic placement.',
      );
  });
  set.rule('flags', () => {
    for (const k of ['comment_disabled', 'share_disabled', 'video_download_disabled'])
      if (body[k] !== undefined && typeof body[k] !== 'boolean') invalid(k, k + ' must be true or false.');
  });
  // r25-m4b-smartsettings (G17, E9): the sub-placements, the deep funnel, the flags, the ZIP codes of a plain ad group and the ad group's budget strategy.
  // Each independent group of settings is its own rule, so a request that breaks two hears both at once.
  const pick = (keys: string[]) => Object.fromEntries(keys.filter(k => body[k] !== undefined).map(k => [k, body[k]]));
  set.rule('tiktok_subplacements', () =>
    assertAdgroupSettings(pick(['tiktok_subplacements', 'placement_type', 'placements']), invalid),
  );
  set.rule('deep_funnel', () =>
    assertAdgroupSettings(
      pick([
        'promotion_type',
        'deep_funnel_optimization_status',
        'deep_funnel_event_source',
        'deep_funnel_event_source_id',
        'deep_funnel_optimization_event',
      ]),
      invalid,
    ),
  );
  for (const k of ['organic_comment_disabled', 'is_hfss', 'is_lhf_compliance'])
    set.rule(k, () =>
      assertAdgroupSettings(pick([k, 'targeting_optimization_mode', 'placement_type', 'placements']), invalid),
    );
  set.rule('budget_strategy', () => {
    if (body.budget_auto_adjust_strategy !== undefined || body.scale_budget_setting !== undefined)
      assertBudgetStrategy(body, invalid, body.budget_mode, false);
  });
  set.done();
}

export function tiktokSmartPlusAdgroupReads(
  plan: CompiledRequest,
): {path: string; query: JsonObject; action: string; kit?: JsonObject}[] {
  const b = plan.body as JsonObject,
    advertiser_id = plan.accountId,
    spec = b.targeting_spec as JsonObject;
  const audiences = [...new Set<string>([...(spec.audience_ids ?? []), ...(spec.excluded_audience_ids ?? [])])].sort();
  return [
    {
      path: '/v1.3/smart_plus/campaign/get/',
      query: {advertiser_id, filtering: {campaign_ids: [b.campaign_id]}, page_size: 100},
      action: 'tiktok_smart_plus_campaign_get',
    },
    // The catalog of a catalog ad group, read just now with the catalog family's own read (r25-smartplus-catalog): the scope check admits it only for a
    // catalog bound to the advertiser or assigned to it by TikTok, and the assignment is read again first, at prepare and at execute.
    ...catalogAdgroupReads(b),
    // A Growth Max ad group's Mini is one the advertiser's Minis list holds (S3-5; only its `minis_id` is read: the row shape is unverified).
    ...(tiktokSmartPlusMinisAdgroup(b)
      ? [{path: '/v1.3/minis/get/', query: {advertiser_id, page_size: 100}, action: 'tiktok_minis_get'}]
      : []),
    // An app ad group reads the advertiser's app list (r25-tracking-gaps item 4): the app must be listed, and its row says whether attribution applies.
    // (a website and app catalog ad group reads it too: each app of app_config must be listed.)
    ...(tiktokSmartPlusAppAdgroup(b) || Array.isArray(b.app_config)
      ? [{path: '/v1.3/app/list/', query: {advertiser_id}, action: 'tiktok_app_list_get'}]
      : []),
    // The attribution pair is read from TikTok's list for the app ("the exact value you can specify depends on your app"), and must be listed.
    ...(tiktokSmartPlusAppAdgroup(b) && b.app_attribution_source !== undefined
      ? [
          {
            path: '/v1.3/tool/available/attribution_source/',
            query: {
              advertiser_id,
              app_id: b.app_id,
              ...(b.optimization_event !== undefined ? {optimization_event: b.optimization_event} : {}),
            },
            action: 'tiktok_app_attribution_source_get',
          },
        ]
      : []),
    // A value rule set is read from the advertiser's own list (slug get-rule-sets-within-an-ad-account, read 2026-12-03).
    ...(b.value_rule_set_id !== undefined
      ? [
          {
            path: '/v1.3/smart_plus/value_rule_set/get/',
            query: {advertiser_id, value_rule_set_ids: [b.value_rule_set_id]},
            action: 'tiktok_smart_plus_value_rule_set_get',
          },
        ]
      : []),
    // Only a conversion ad group optimizes for a pixel event: a lead generation or click ad group reads no pixel (R2.5 M4).
    ...(usesPixel(b)
      ? [{path: tiktokPixelListPath, query: {advertiser_id, pixel_id: b.pixel_id}, action: 'tiktok_pixel_list_get'}]
      : []),
    ...(b.custom_conversion_id !== undefined && !tiktokSmartPlusAppAdgroup(b)
      ? [
          {
            path: tiktokConversionGetPath,
            query: {
              advertiser_id,
              custom_conversion_id: b.custom_conversion_id,
              event_source_type: 'PIXEL',
              event_source_id: b.pixel_id,
            },
            action: 'tiktok_custom_conversion_get',
          },
        ]
      : []),
    ...(audiences.length
      ? [
          {
            path: tiktokAudienceGetPath,
            query: {advertiser_id, custom_audience_ids: audiences},
            action: 'tiktok_dmp_custom_audience_get',
          },
        ]
      : []),
  ];
}

const lists = (state: unknown[]) =>
  state.flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.list) ? s.data.list : [])) as JsonObject[];
const leadLabels: Record<TiktokLeadDestination, string> = {
  instant_form: 'Instant Form lead generation',
  website: 'website form lead generation',
  direct_message: 'TikTok direct message lead generation',
  im_app: 'instant messaging app lead generation',
  phone: 'phone call lead generation',
  multi: 'multiple destination lead generation',
};
const leadOptimization = (b: JsonObject) => {
  const d = tiktokLeadDestination(b);
  return d === 'website'
    ? b.optimization_goal === 'CONVERT'
      ? b.optimization_event
      : b.optimization_goal === 'CLICK'
        ? 'clicks (CPC)'
        : 'website engagement (WEBSITE_ENGAGEMENT)'
    : d === 'multi'
      ? 'leads (LEADS, FORM) across ' + (b.optimization_locations as unknown[]).length + ' destinations'
      : d === 'direct_message' || d === 'im_app'
        ? b.optimization_goal === 'CONVERSATION'
          ? 'conversations (CONVERSATION, OCPM)'
          : 'clicks (CPC)'
        : d === 'phone'
          ? 'clicks to call (CPC)'
          : 'form submissions (LEAD_GENERATION, Instant Form)';
};
/** What a review shows of a lead destination: the choices, and a phone number masked but for its last four digits (never the number). */
function leadReview(b: JsonObject, destination: TiktokLeadDestination): JsonObject {
  const phone = obj(b.phone_info)
    ? {phone: {region: b.phone_info.phone_region_code, number: maskedPhone(b.phone_info.phone_number)}}
    : {};
  return {
    destination,
    ...(destination === 'im_app'
      ? {
          messaging_app_type: b.messaging_app_type ?? 'IM_URL',
          ...(b.zalo_id_type !== undefined ? {zalo_id_type: b.zalo_id_type} : {}),
          ...(b.messaging_app_account_id !== undefined ? {messaging_app_account_id: b.messaging_app_account_id} : {}),
          ...(b.message_event_set_id !== undefined ? {message_event_set_id: b.message_event_set_id} : {}),
          ...phone,
        }
      : {}),
    ...(destination === 'direct_message' && b.identity_type !== undefined
      ? {tiktok_account: {identity_type: b.identity_type, identity_id: b.identity_id}}
      : {}),
    ...(destination === 'multi' ? {locations: b.optimization_locations} : {}),
  };
}
/** Against the normalized review state: a matching Smart+ campaign, a usable pixel and eligible custom conversion for website conversions, owned audiences and a budget and bid that fit the campaign. */
export function tiktokSmartPlusAdgroupImpact(plan: CompiledRequest, state: unknown[]): JsonObject {
  const b = plan.body as JsonObject,
    spec = b.targeting_spec as JsonObject,
    {mode, suggest} = tiktokSmartPlusTargetingMode(b),
    lead = tiktokSmartPlusLeadAdgroup(b),
    app = tiktokSmartPlusAppAdgroup(b),
    minis = tiktokSmartPlusMinisAdgroup(b),
    destination = tiktokLeadDestination(b),
    goal = b.optimization_goal;
  const campaign = lists(state).find(r => String(r.campaign_id) === b.campaign_id && r.objective_type !== undefined);
  if (!campaign)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Smart+ campaign ' + b.campaign_id + ' was not returned for the selected advertiser.',
      {campaign_id: b.campaign_id},
    );
  // A Search campaign is one of these two shapes with is_search_campaign (R2.5 M4, package r25-m4-search2): the campaign row decides.
  const search = campaign.is_search_campaign === true;
  if (lead) {
    // A lead generic catalog campaign takes the Instant Form, Website and TikTok Direct Message ad groups with a catalog (`catalogAdgroupCheck` judges the catalog and the campaign).
    if (campaign.objective_type !== 'LEAD_GENERATION')
      invalid('campaign_id', 'Smart+ campaign ' + b.campaign_id + ' is not a lead generation campaign.');
  } else if (minis) {
    // A Growth Max ad group sits in an APP_PROMOTION campaign of app_promotion_type MINIS that is no Search or catalog campaign (the guides, read 2026-12-04).
    if (
      campaign.objective_type !== 'APP_PROMOTION' ||
      campaign.app_promotion_type !== 'MINIS' ||
      campaign.catalog_enabled === true ||
      campaign.is_search_campaign === true
    )
      invalid(
        'campaign_id',
        'Smart+ campaign ' + b.campaign_id + ' is not a MINIS (Growth Max) campaign without catalog.',
      );
    // The Mini is one of the advertiser's, when the read shows any `minis_id` (S3-5); a read that shows none cannot prove it and leaves it to TikTok.
    const listed = state
      .flatMap(s => (obj(s) && obj(s.data) ? [s.data.list, s.data.minis, s.data.minis_list] : []))
      .flatMap(rows => (Array.isArray(rows) ? rows : []))
      .flatMap((r: JsonObject) => (obj(r) && r.minis_id !== undefined ? [String(r.minis_id)] : []));
    if (listed.length && !listed.includes(String(b.minis_id)))
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'TikTok Mini ' + b.minis_id + ' was not returned for the selected advertiser.',
        {minis_id: b.minis_id},
      );
  } else if (app) {
    // An app ad group sits in an app promotion campaign (APP_INSTALL or APP_RETARGETING, no catalog); the advertiser's app list, read just now, shows
    // the app and says whether the attribution settings are asked for (r25-tracking-gaps item 4; slug create-an-upgraded-smart-ad-group, read 2026-12-03).
    // A Sales to an app catalog ad group sits in a WEB_CONVERSIONS campaign with sales_destination APP (r25-smartplus-catalog): its own check is the catalog's.
    if (
      b.catalog_id === undefined &&
      (campaign.objective_type !== 'APP_PROMOTION' ||
        !['APP_INSTALL', 'APP_RETARGETING'].includes(campaign.app_promotion_type) ||
        // An app promotion catalog campaign (online-to-offline, travel; r25-smartplus-catalog-3b) is judged by `catalogAdgroupCheck`, which also says what its ad group needs.
        (campaign.catalog_enabled === true && !appCatalogTypes.includes(campaign.catalog_type)))
    )
      invalid(
        'campaign_id',
        'Smart+ campaign ' + b.campaign_id + ' is not an app install or app retargeting campaign without catalog.',
      );
    // An iOS 14 dedicated campaign names its app and is iOS only ("app_id Required when ... campaign_type is REGULAR_CAMPAIGN", create-an-upgraded-smart-ad-group;
    // get-upgraded-smart-campaigns returns campaign_type and app_id): its ad group is APP_IOS and for that app (S2-1).
    if (campaign.campaign_type === 'IOS14_CAMPAIGN') {
      if (b.promotion_type !== 'APP_IOS')
        invalid(
          'promotion_type',
          'Campaign ' +
            b.campaign_id +
            ' is an iOS 14 dedicated campaign for app ' +
            campaign.app_id +
            ': its ad groups are APP_IOS.',
        );
      if (campaign.app_id !== undefined && String(campaign.app_id) !== String(b.app_id))
        invalid(
          'app_id',
          'Campaign ' +
            b.campaign_id +
            ' is an iOS 14 dedicated campaign for app ' +
            campaign.app_id +
            ': its ad groups promote that app, not ' +
            b.app_id +
            '.',
        );
    }
    // (INSTALL, and CLICK of a catalog ad group: the O2O retargeting guide lists IN_APP_EVENT and VALUE only; create-upgraded-smart-non-dc-app-o2o-catalog-ads, read 2026-12-05.)
    if (
      campaign.app_promotion_type === 'APP_RETARGETING' &&
      (goal === 'INSTALL' || (goal === 'CLICK' && campaign.objective_type === 'APP_PROMOTION'))
    )
      invalid(
        'optimization_goal',
        'An app retargeting campaign re-engages existing users to take an action in the app: its ad groups optimize for IN_APP_EVENT or VALUE, not ' +
          String(goal) +
          '.',
      );
    // "Starting at the end of September 2026, you can no longer create non-CBO App Install VBO campaigns via the API" (create-an-upgraded-smart-campaign).
    if (goal === 'VALUE' && campaign.app_promotion_type === 'APP_INSTALL' && campaign.budget_optimize_on === false)
      invalid(
        'optimization_goal',
        'TikTok no longer lets the API create an App Install value-based ad group under a campaign without campaign budget optimization (create-an-upgraded-smart-campaign): use a campaign with budget_optimize_on true.',
      );
    const row = state
      .flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.apps) ? s.data.apps : []))
      .find((a: JsonObject) => String(a?.app_id) === b.app_id) as JsonObject | undefined;
    if (!row)
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'App ' + b.app_id + ' was not returned for the selected advertiser.',
        {
          app_id: b.app_id,
        },
      );
    const platform = b.promotion_type === 'APP_ANDROID' ? 'ANDROID' : 'IOS';
    if (row.platform !== undefined && row.platform !== platform)
      invalid(
        'promotion_type',
        'App ' +
          b.app_id +
          ' is an ' +
          String(row.platform).replace(/[^A-Z]/g, '') +
          ' app; promotion_type ' +
          b.promotion_type +
          ' is for ' +
          platform +
          '.',
      );
    const eligible = row.is_attribution_flex_enable === true,
      asked = b.app_attribution_source !== undefined;
    if (eligible && !asked)
      invalid(
        'app_attribution_source',
        'App ' +
          b.app_id +
          ' is eligible for attribution settings, so TikTok requires app_attribution_source and app_data_source (/tool/available/attribution_source/ lists them).',
      );
    if (!eligible && asked)
      invalid(
        'app_attribution_source',
        'App ' +
          b.app_id +
          ' is not eligible for attribution settings: leave app_attribution_source and app_data_source out.',
      );
    if (eligible && asked) {
      const listed = state
        .map(s => (obj(s) && obj(s.data) ? s.data.available_attribution_source_list : undefined))
        .find(Array.isArray) as JsonObject[] | undefined;
      if (!listed)
        throw new MirrorError(
          'STATE_READ_FAILED',
          'TikTok’s list of attribution sources for app ' + b.app_id + ' was not read.',
          {app_id: b.app_id},
        );
      if (
        !listed.some(
          o =>
            obj(o) &&
            o.available_attribution_source === b.app_attribution_source &&
            Array.isArray(o.available_data_source) &&
            o.available_data_source.includes(b.app_data_source),
        )
      )
        invalid(
          'app_attribution_source',
          'TikTok does not list the attribution source ' +
            b.app_attribution_source +
            ' with data source ' +
            b.app_data_source +
            ' for app ' +
            b.app_id +
            ' (/tool/available/attribution_source/ lists what the app can use).',
        );
    }
    // The app's custom conversion is read with the app's platform ID as its event source (get-custom-conversions-associated-with-an-event-source,
    // read 2026-12-03: "When event_source_type is APP, specify the app platform ID"); its event must be the ad group's, and TikTok must call it active.
    if (b.custom_conversion_id !== undefined) {
      const c = state
        .map(s => (obj(s) && obj(s.data) ? s.data : undefined))
        .find(
          d => d !== undefined && d.custom_conversion_id === b.custom_conversion_id && Object.hasOwn(d, 'eligible'),
        );
      if (!c)
        throw new MirrorError('STATE_TARGET_MISMATCH', 'The custom conversion was not returned for this app.', {
          custom_conversion_id: b.custom_conversion_id,
        });
      if (c.event_source_id !== String(row.app_platform_id) || c.optimization_event !== b.optimization_event)
        invalid(
          'custom_conversion_id',
          'Custom conversion ' +
            b.custom_conversion_id +
            ' must belong to app ' +
            b.app_id +
            " and use the ad group's optimization_event " +
            b.optimization_event +
            '.',
        );
      if (c.eligible !== true)
        invalid(
          'custom_conversion_id',
          'Custom conversion ' +
            b.custom_conversion_id +
            ' has no qualifying activity yet; TikTok accepts it only when ACTIVE or NO_RECENT_ACTIVITY.',
        );
    }
  } else if (
    campaign.objective_type !== 'WEB_CONVERSIONS' ||
    // A website and app campaign takes this website ad group with app_config, with a catalog (r25-smartplus-catalog-3a, `catalogAdgroupCheck`) or without one
    // (r25-smartplus-catalog-4: create-upgraded-smart-non-catalog-ads-with-website-and-app-optimization, read 2026-12-06; `plainAppConfigCheck`).
    !(campaign.sales_destination === 'WEBSITE' || campaign.sales_destination === 'WEB_AND_APP')
  )
    invalid('campaign_id', 'Smart+ campaign ' + b.campaign_id + ' is not a website conversion campaign.');
  // A catalog ad group and a catalog campaign go together; the catalog is the one read just now (r25-smartplus-catalog).
  const catalog = catalogAdgroupCheck(b, campaign, state, invalid),
    websiteAndApp = catalog === undefined ? plainAppConfigCheck(b, campaign, state, invalid) : undefined;
  if (search) {
    // Lead Search (r25-m4b-smartlead, matrix C9; the five "Create an Upgraded Smart+ Lead Generation Search Ads Campaign with optimization location
    // as ..." pages, read 2026-11-29): the Instant Form, website (goal CONVERT only), direct message, instant messaging app and phone call forms
    // have a Search page; the multiple location form has none, so it is refused under a Search campaign.
    if (destination === 'multi')
      invalid(
        'promotion_type',
        'Smart+ campaign ' +
          b.campaign_id +
          ' is a Search campaign: TikTok documents no Search page for lead generation with several destinations.',
      );
    if (destination === 'website' && goal !== 'CONVERT')
      invalid(
        'optimization_goal',
        'Smart+ campaign ' +
          b.campaign_id +
          ' is a Search campaign: its website form ad groups optimize for CONVERT, the one goal TikTok documents.',
      );
    // App Search (slug create-an-upgraded-smart-non-dc-app-search-ads-campaign, v1.3, read 2026-12-03): an app install group takes INSTALL or
    // IN_APP_EVENT, an app retargeting group IN_APP_EVENT; the page lists no VALUE goal for Search.
    if (app && goal !== 'INSTALL' && goal !== 'IN_APP_EVENT')
      invalid(
        'optimization_goal',
        'Smart+ campaign ' +
          b.campaign_id +
          ' is a Search campaign: its app ad groups optimize for INSTALL (app install) or IN_APP_EVENT, the goals TikTok documents for Smart+ App Search.',
      );
    // A Catalog Search ad group also takes TRAFFIC_LANDING_PAGE_VIEW (create-an-upgraded-smart-e-commerce-search-ads-campaign-for-web, read 2026-12-05).
    if (
      !lead &&
      !app &&
      goal !== 'CLICK' &&
      goal !== 'CONVERT' &&
      !(catalog !== undefined && goal === 'TRAFFIC_LANDING_PAGE_VIEW')
    )
      invalid(
        'optimization_goal',
        'Smart+ campaign ' +
          b.campaign_id +
          ' is a Search campaign: its website ad groups optimize for CLICK or CONVERT (a catalog Search one also TRAFFIC_LANDING_PAGE_VIEW), the goals TikTok documents for Smart+ Search.',
      );
    if (b.search_keywords === undefined)
      invalid(
        'search_keywords',
        'Smart+ campaign ' + b.campaign_id + ' is a Search campaign: its ad groups need search_keywords.',
      );
    // S2-2 (the lead's review of 27528f0e; both Search pages, impl/r25-m4-search2-DOCS.md P4 and P6): a Search ad group uses custom targeting and the
    // TikTok search placement alone. The create's default targeting mode is AUTOMATIC, so MANUAL is sent, not defaulted; placement_type
    // PLACEMENT_TYPE_NORMAL with exactly ["PLACEMENT_TIKTOK"] (the app bundle and Pangle that a lead group may place on elsewhere are refused here).
    if (b.targeting_optimization_mode !== 'MANUAL')
      invalid(
        'targeting_optimization_mode',
        'A Search ad group uses custom targeting: send targeting_optimization_mode MANUAL, because TikTok’s default is AUTOMATIC.',
      );
    if (b.placement_type !== 'PLACEMENT_TYPE_NORMAL')
      invalid(
        'placement_type',
        'A Search ad group runs on the TikTok search placement only: send placement_type PLACEMENT_TYPE_NORMAL and placements ["PLACEMENT_TIKTOK"].',
      );
    if (!Array.isArray(b.placements) || b.placements.length !== 1 || b.placements[0] !== 'PLACEMENT_TIKTOK')
      invalid(
        'placements',
        'A Search ad group runs on the TikTok search placement only: send placement_type PLACEMENT_TYPE_NORMAL and placements ["PLACEMENT_TIKTOK"].',
      );
    // App Search targeting (the "Available targeting settings" tables of create-an-upgraded-smart-non-dc-app-search-ads-campaign, read 2026-12-03):
    // no interests and no actions; an install campaign takes no included audience (retargeting does).
    if (app) {
      const refusedKeys = [
        'interest_category_ids',
        'interest_keyword_ids',
        'actions',
        ...(campaign.app_promotion_type === 'APP_INSTALL' ? ['audience_ids'] : []),
      ];
      const found = refusedKeys.find(k => spec[k] !== undefined);
      if (found)
        invalid(
          'targeting_spec/' + found,
          'Smart+ campaign ' +
            b.campaign_id +
            ' is an app Search campaign: TikTok documents no ' +
            found +
            ' for it. The documented targeting is location, age, gender, languages, excluded audiences' +
            (campaign.app_promotion_type === 'APP_INSTALL' ? '' : ', included audiences') +
            ', spending power, household income, operating system and version, device model, connection type, carriers, internet service provider and device price.',
        );
    }
  } else
    for (const key of ['search_keywords', 'automated_keywords_enabled'])
      if (b[key] !== undefined)
        invalid(
          key,
          'Smart+ campaign ' +
            b.campaign_id +
            ' is not a Search campaign: ' +
            key +
            ' belongs to the ad groups of Search campaigns.',
        );
  // "When at the campaign level rta_id is specified, [audience_ids and excluded_audience_ids are] not supported" (create-an-upgraded-smart-ad-group, read 2026-12-04).
  if (
    campaign.rta_id !== undefined &&
    campaign.rta_id !== null &&
    String(campaign.rta_id) !== '' &&
    String(campaign.rta_id) !== '0'
  ) {
    const named = ['audience_ids', 'excluded_audience_ids'].find(k => Array.isArray(spec[k]) && spec[k].length);
    if (named)
      invalid(
        'targeting_spec/' + named,
        'Campaign ' + b.campaign_id + ' uses RTA (rta_id): TikTok supports no ' + named + ' for its ad groups.',
      );
  }
  // r25-m4b-smartsettings (G17): the sub-placements, ZIP codes, all-ages targeting and budget strategy against the campaign row.
  adgroupSettingsCampaignCheck(b, spec, campaign, invalid);
  const cbo = campaign.budget_optimize_on !== false;
  if (cbo && b.budget !== undefined)
    invalid(
      'budget',
      'The campaign uses campaign budget optimization, so TikTok ignores ad group budgets. Remove budget_mode and budget.',
    );
  if (!cbo && b.budget === undefined)
    invalid(
      'budget',
      'The campaign does not use campaign budget optimization, so the ad group needs budget_mode and budget.',
    );
  if (!cbo && campaign.budget_mode === 'BUDGET_MODE_DAY' && b.budget_mode !== 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET')
    invalid('budget_mode', 'Under a campaign daily limit, ad groups use BUDGET_MODE_DYNAMIC_DAILY_BUDGET.');
  const dynamic = cbo
    ? campaign.budget_mode === 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET'
    : b.budget_mode === 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET';
  if (b.schedule_type === 'SCHEDULE_FROM_NOW' && !dynamic)
    invalid('schedule_type', 'SCHEDULE_FROM_NOW needs a dynamic daily budget on the campaign or the ad group.');
  // VALUE (r25-tracking-gaps item 4): "You can only set deep_bid_type to VO_MIN_ROAS" under a dynamic daily budget; a value rule set is one the
  // advertiser lists (/smart_plus/value_rule_set/get/), and "value rules are incompatible with special ad categories".
  if (b.deep_bid_type === 'VO_MIN_ROAS' && !dynamic)
    invalid('deep_bid_type', 'VO_MIN_ROAS needs a dynamic daily budget on the campaign or the ad group.');
  if (b.value_rule_set_id !== undefined) {
    const sets = state.flatMap(s =>
      obj(s) && obj(s.data) && Array.isArray(s.data.value_rule_sets) ? s.data.value_rule_sets : [],
    );
    if (!sets.some((r: JsonObject) => String(r?.value_rule_set_id) === b.value_rule_set_id))
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'Value rule set ' + b.value_rule_set_id + ' was not returned for the selected advertiser.',
        {
          value_rule_set_id: b.value_rule_set_id,
        },
      );
    if (Array.isArray(campaign.special_industries) && campaign.special_industries.length)
      invalid(
        'value_rule_set_id',
        'Value rules are incompatible with special ad categories, and campaign ' + b.campaign_id + ' has some.',
      );
  }
  const total = cbo ? campaign.budget_mode === 'BUDGET_MODE_TOTAL' : b.budget_mode === 'BUDGET_MODE_TOTAL';
  if (b.schedule_type === 'SCHEDULE_START_END' && !total)
    invalid(
      'schedule_type',
      'A schedule with an end (SCHEDULE_START_END) needs a total budget (BUDGET_MODE_TOTAL) on the campaign or the ad group.',
    );
  if (lead && b.bid_type === 'BID_TYPE_CUSTOM' && !dynamic)
    invalid('bid_type', 'A target CPA (BID_TYPE_CUSTOM) needs a dynamic daily budget on the campaign or the ad group.');
  const pixel = usesPixel(b)
    ? (state
        .flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.pixels) ? s.data.pixels : []))
        .find((p: JsonObject) => String(p.pixel_id) === b.pixel_id) as JsonObject | undefined)
    : undefined;
  if (usesPixel(b) && !pixel)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Pixel ' + b.pixel_id + ' was not returned for the selected advertiser.',
      {pixel_id: b.pixel_id},
    );
  if (pixel && obj(pixel.asset_ownership) && pixel.asset_ownership.asset_relation_status === 'UNBOUND')
    invalid('pixel_id', 'Pixel ' + b.pixel_id + ' has been unbound from this advertiser.');
  if (b.custom_conversion_id !== undefined && !app) {
    const c = state
      .map(s => (obj(s) && obj(s.data) ? s.data : undefined))
      .find(d => d !== undefined && d.custom_conversion_id === b.custom_conversion_id && Object.hasOwn(d, 'eligible'));
    if (!c)
      throw new MirrorError('STATE_TARGET_MISMATCH', 'The custom conversion was not returned for this pixel.', {
        custom_conversion_id: b.custom_conversion_id,
      });
    if (c.event_source_id !== b.pixel_id || c.optimization_event !== b.optimization_event)
      invalid(
        'custom_conversion_id',
        'Custom conversion ' +
          b.custom_conversion_id +
          ' must belong to pixel ' +
          b.pixel_id +
          " and use the ad group's optimization_event " +
          b.optimization_event +
          '.',
      );
    if (c.eligible !== true)
      invalid(
        'custom_conversion_id',
        'Custom conversion ' +
          b.custom_conversion_id +
          ' has no qualifying pixel activity yet; TikTok accepts it only when ACTIVE or NO_RECENT_ACTIVITY.',
      );
  }
  assertTiktokOwnedAudiences(
    state,
    [...new Set<string>([...(spec.audience_ids ?? []), ...(spec.excluded_audience_ids ?? [])])],
    invalid,
    'Smart+ ad groups',
  );
  // An ad group created ENABLE under a campaign the review reads serving (Q1, owner 2026-11-15; R2.5 M4, r25-m4-smartops) starts serving at
  // once, so execute asks for spend_change_confirmed (src/tiktok-serving-children.ts); under a campaign read paused it delivers nothing.
  const serving = activeUnderServingParent(plan, state);
  return {
    provider: 'tiktok',
    scope: 'smart_plus_adgroups',
    may_affect_serving: serving,
    // An ad group created ENABLE (Q14, L1-05) under a campaign the review read paused delivers nothing until that campaign is turned on; one
    // under a campaign that serves (Q1) serves at once; a prepare or an execute under a campaign it could not read is refused (PARENT_SERVING).
    effect:
      'Creates ' +
      (b.operation_status === 'ENABLE' ? 'an enabled' : 'a paused') +
      ' Upgraded Smart+ ' +
      (lead
        ? leadLabels[tiktokLeadDestination(b)!]
        : minis
          ? 'Growth Max (' + String(b.promotion_type) + ', TikTok Mini ' + String(b.minis_id) + ')'
          : app
            ? 'app promotion (' + String(goal) + ')'
            : goal === 'CLICK'
              ? 'website click'
              : goal === 'TRAFFIC_LANDING_PAGE_VIEW'
                ? 'website landing page view'
                : 'website conversion') +
      (search ? ' Search' : '') +
      (catalog ? ' catalog' : '') +
      ' ad group in campaign ' +
      b.campaign_id +
      (serving
        ? ', which the review reads as serving: it starts serving at once (Q1), so execute needs spend_change_confirmed.'
        : b.operation_status === 'ENABLE'
          ? ', which the review reads paused. Nothing delivers until the campaign is enabled, a separate reviewed status change.'
          : '. Nothing delivers until it has reviewed ads and a reviewed status change turns it on.'),
    adgroup: {
      name: b.adgroup_name,
      ...(catalog ? {catalog} : {}),
      ...(websiteAndApp ? {website_and_app: websiteAndApp} : {}),
      ...(minis
        ? {
            minis: {
              minis_id: b.minis_id,
              proof:
                'checked against /minis/get/ when that list shows Mini IDs; otherwise the ID is the caller’s and TikTok decides',
            },
          }
        : {}),
      ...(app
        ? {
            app: {
              app_id: b.app_id,
              platform: b.promotion_type === 'APP_ANDROID' ? 'ANDROID' : 'IOS',
              attribution: b.app_attribution_source
                ? {attribution_source: b.app_attribution_source, data_source: b.app_data_source}
                : 'not configured: the app is not eligible',
            },
          }
        : {}),
      optimization: lead
        ? leadOptimization(b)
        : app
          ? goal === 'INSTALL'
            ? 'app installs (OCPM)'
            : goal === 'CLICK'
              ? 'clicks (CPC)'
              : 'the in-app event ' + String(b.optimization_event) + ' (OCPM)'
          : goal === 'CLICK'
            ? 'clicks (CPC)'
            : goal === 'TRAFFIC_LANDING_PAGE_VIEW'
              ? 'landing page views (OCPM)'
              : b.optimization_event,
      pixel: pixel
        ? {
            pixel_id: b.pixel_id,
            name: pixel.pixel_name ?? null,
            owned: obj(pixel.asset_ownership) ? pixel.asset_ownership.ownership_status === true : null,
          }
        : null,
      custom_conversion_id: b.custom_conversion_id ?? null,
      ...(destination !== undefined && destination !== 'instant_form'
        ? {lead_destination: leadReview(b, destination)}
        : {}),
      bidding:
        b.bid_type !== 'BID_TYPE_CUSTOM'
          ? 'maximum delivery'
          : goal === 'CLICK'
            ? {cpc_bid: b.bid_price}
            : {cost_cap: b.conversion_bid_price},
      budget: cbo
        ? 'campaign budget (' + campaign.budget_mode + ' ' + campaign.budget + ')'
        : {mode: b.budget_mode, amount: b.budget},
      targeting: {
        mode,
        audience_suggestions: suggest,
        // A catalog ad group may locate by ZIP codes alone (r25-smartplus-catalog-3b, found by the last look F2 test).
        locations: (spec.location_ids as string[] | undefined)?.length ?? 0,
        fields: Object.keys(spec),
      },
      schedule: {type: b.schedule_type, start: b.schedule_start_time, end: b.schedule_end_time ?? null},
      // The keywords of a Search ad group by count and match type; the list itself is in the reviewed request (R2.5 M4, package r25-m4-search2).
      ...(search
        ? {
            search: {
              keywords: (b.search_keywords as JsonObject[]).length,
              by_match_type: Object.fromEntries(
                tiktokSearchMatchTypes.map(type => [
                  type,
                  (b.search_keywords as JsonObject[]).filter(k => k.match_type === type).length,
                ]),
              ),
              automated_keywords_enabled: b.automated_keywords_enabled === true,
            },
          }
        : {}),
    },
    // Allowlisted settings (r25-m4b-smartlead; matrix G7, G10): built and gated, never refused here. An advertiser without the allowlist gets TikTok's
    // 40118 and nothing is created.
    ...(destination === 'multi' || (destination === 'direct_message' && b.identity_type !== undefined)
      ? {
          allowlist:
            destination === 'multi'
              ? 'Lead generation with several destinations is allowlist-only at TikTok: an advertiser that is not allowlisted gets code 40118 with nothing created. Ask TikTok to allowlist this advertiser for multiple location selection.'
              : 'Choosing the TikTok account of a direct message ad group is allowlist-only at TikTok: an advertiser that is not allowlisted gets code 40118 with nothing created. Ask TikTok to allowlist this advertiser for selecting a TikTok account in TikTok Direct Messaging Ads.',
        }
      : {}),
    ...tiktokSettingsAllowlistNotice({...b, targeting_spec: spec}),
    ...(b.automated_keywords_enabled === true
      ? {
          // S4-1: the manual Search page lists an allowlist for automated keywords; the Smart+ pages say none (the option defaults to off and is
          // recommended), so what TikTok answers is what decides.
          automated_keywords:
            'TikTok’s manual Search pages list automated keywords as allowlisted and its Smart+ pages do not say so (the option is off by default and recommended): TikTok’s answer decides, and an advertiser it refuses gets code 40118 with nothing created.',
        }
      : {}),
    source: tiktokSmartPlusAdgroupSource,
  };
}

export const tiktokSmartPlusAdgroupId = (d: JsonObject) =>
  obj(d.data) && tiktokNumericId(d.data.adgroup_id) ? (d.data.adgroup_id as string) : undefined;
/**
 * Fields of a lead ad group that its read-back is not compared on (r25-m4b-smartlead): the page documents a phone number as the ad's, and the
 * ad group's `phone_info` read as `{}` in its response example; the TikTok account of a direct message group is allowlisted and the pages show no
 * identity in the read; and TikTok ignores the message event set sent when the account matches one and fills in the matched one. A number is
 * never compared and never echoed by a failed comparison.
 */
const notRead = [
  'phone_info',
  'identity_type',
  'identity_id',
  'identity_authorized_bc_id',
  'message_event_set_id',
  'optimization_locations',
  // (The three flags, the sub-placements, the deep funnel and scale_budget_setting are in "Get Upgraded Smart+ Ad Groups", read 2026-12-06: compared.)
];
/** The locations of a multiple-location ad group as a set of their three fields (TikTok states no order). */
const locationSet = (list: unknown) =>
  (Array.isArray(list) ? list : [])
    .map(l => ({
      promotion_type: obj(l) ? (l.promotion_type ?? null) : null,
      promotion_target_type: obj(l) ? (l.promotion_target_type ?? null) : null,
      optimization_event: obj(l) ? (l.optimization_event ?? null) : null,
    }))
    .sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1));
/** The app IDs of an `app_config`, sorted (TikTok states no order). */
const appIds = (list: unknown): string[] =>
  (Array.isArray(list) ? list : []).map(a => (obj(a) ? String(a.app_id ?? '') : '')).sort();
/** The sent configuration with documented defaults, in the form the ad group read compares. */
export function tiktokSmartPlusAdgroupVerification(plan: CompiledRequest, result: JsonObject) {
  const d = obj(result.data) ? result.data : {},
    id = tiktokSmartPlusAdgroupId(d),
    b = plan.body as JsonObject,
    {mode} = tiktokSmartPlusTargetingMode(b);
  if (!id) throw new MirrorError('VERIFICATION_UNSUPPORTED', 'The creation receipt has no ad group ID.');
  const expected: JsonObject = {adgroup_id: id};
  for (const k of keys)
    if (
      !['advertiser_id', 'request_id', 'targeting_spec', 'placements', 'app_config', ...notRead].includes(k) &&
      b[k] !== undefined
    )
      expected[k] = b[k];
  // The apps of a website and app ad group are a set of IDs ("Returned when sales_destination is WEB_AND_APP": get-upgraded-smart-ad-groups).
  if (b.app_config !== undefined) expected.app_config = appIds(b.app_config);
  if (b.optimization_locations !== undefined) expected.optimization_locations = locationSet(b.optimization_locations);
  expected.targeting_optimization_mode = mode;
  expected.targeting_spec = tiktokTargetingProjection(b.targeting_spec, Object.keys(b.targeting_spec as JsonObject));
  if (b.placements !== undefined) expected.placements = [...(b.placements as string[])].sort();
  // The keywords are a set: TikTok states no order and adds a review status to each (R2.5 M4, package r25-m4-search2).
  if (b.search_keywords !== undefined)
    expected.search_keywords = tiktokSearchKeywordSet(b.search_keywords as unknown[]);
  return [
    {
      path: '/v1.3/smart_plus/adgroup/get/',
      query: {advertiser_id: plan.accountId, filtering: {adgroup_ids: [id]}, page_size: 100},
      expected,
      id,
    },
  ];
}
/** The ad group read in comparable form: targeting sets and price ranges normalized, placements as a set. */
export function tiktokSmartPlusAdgroupProjection(row: unknown): JsonObject | undefined {
  if (!obj(row)) return undefined;
  const spec = obj(row.targeting_spec) ? row.targeting_spec : {};
  return {
    ...row,
    targeting_spec: tiktokTargetingProjection(spec, Object.keys(spec)),
    ...(Array.isArray(row.placements) ? {placements: [...row.placements].map(String).sort()} : {}),
    ...(Array.isArray(row.search_keywords) ? {search_keywords: tiktokSearchKeywordSet(row.search_keywords)} : {}),
    ...(Array.isArray(row.app_config) ? {app_config: appIds(row.app_config)} : {}),
    ...(Array.isArray(row.optimization_locations)
      ? {optimization_locations: locationSet(row.optimization_locations)}
      : {}),
  };
}

/**
 * TikTok's 40118 on a lead create that uses an allowlist-only setting says what to ask TikTok (the rule of r25-m4b-COMMON: built and gated, never
 * refused locally; 40118 is one of the nine definitive refusals, so nothing was created). Multiple location selection (the ad group, and the ad's
 * `multi_dest_list`) and choosing the TikTok account of a direct message ad group are the allowlist-only settings of this package. Any other error, and a
 * 40118 of a request that uses neither, is returned as it came.
 */
export function leadAllowlistHint(e: unknown, plan?: CompiledRequest): unknown {
  if (!(e instanceof MirrorError) || e.details?.provider_code !== 40118 || e.details?.allowlist !== undefined) return e;
  const b = plan && obj(plan.body) ? plan.body : {};
  const feature =
    b.promotion_type === 'LEAD_GENERATION_MULTI_DESTINATION' || b.multi_dest_list !== undefined
      ? 'multiple location selection in lead generation'
      : b.promotion_type === 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE' && b.identity_type !== undefined
        ? 'selecting a TikTok account in TikTok Direct Messaging Ads'
        : undefined;
  if (!feature) return e;
  return new MirrorError(
    e.code,
    e.message,
    {
      ...e.details,
      allowlist:
        'TikTok refused this request with code 40118: the advertiser is not on its allowlist for ' +
        feature +
        ', and nothing was created. Ask TikTok to allowlist this advertiser for ' +
        feature +
        '.',
    },
    e.status,
    e.retryable,
  );
}

/** Every business phone number a request carries (its `phone_info` objects, at any depth). */
function phoneNumbersOf(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) phoneNumbersOf(x, out);
  else if (obj(v))
    for (const [k, x] of Object.entries(v)) {
      if (k === 'phone_info' && obj(x) && typeof x.phone_number === 'string' && x.phone_number) out.add(x.phone_number);
      phoneNumbersOf(x, out);
    }
  return out;
}
/**
 * The outcome of a lead create without the business phone number TikTok echoes in its answer (`phone_info.phone_number`): masked but for the last
 * four digits, as the review shows it (the owner's O4, 2026-11-29). A request with no number returns its outcome as it is.
 */
export function leadSafeOutcome(outcome: JsonObject, plan: CompiledRequest): JsonObject {
  const numbers = phoneNumbersOf(plan.body);
  if (!numbers.size) return outcome;
  const mask = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(mask);
    if (!obj(v)) return v;
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        k,
        k === 'phone_info' && obj(x) && x.phone_number !== undefined
          ? {...x, phone_number: maskedPhone(x.phone_number)}
          : mask(x),
      ]),
    );
  };
  return mask(outcome) as JsonObject;
}
/** A refusal that echoes the business phone number (a provider sentence may quote it) is returned with the number hidden. */
export function leadSafeError(e: unknown, plan?: CompiledRequest): unknown {
  const hinted = leadAllowlistHint(e, plan),
    numbers = plan ? phoneNumbersOf(plan.body) : new Set<string>();
  return numbers.size ? scrubSecretError(hinted, numbers) : hinted;
}
/** The read of an app ad group's custom conversion, after the app list read that names the app's platform ID. */
export function tiktokSmartPlusAppFollowUps(
  plan: CompiledRequest,
  read: CompiledRequest,
  data: unknown,
): CompiledRequest[] {
  const b = plan.body as JsonObject;
  if (!tiktokSmartPlusAdgroupKind(plan) || !tiktokSmartPlusAppAdgroup(b) || b.custom_conversion_id === undefined)
    return [];
  if (read.path !== '/v1.3/app/list/') return [];
  const row = (obj(data) && obj(data.data) && Array.isArray(data.data.apps) ? data.data.apps : []).find(
    (a: JsonObject) => String(a?.app_id) === b.app_id,
  ) as JsonObject | undefined;
  if (!row || !/^[1-9][0-9]{0,31}$/.test(String(row.app_platform_id))) return [];
  return [
    {
      ...read,
      path: tiktokConversionGetPath,
      action: 'tiktok_custom_conversion_get',
      query: {
        advertiser_id: plan.accountId,
        custom_conversion_id: b.custom_conversion_id,
        event_source_type: 'APP',
        event_source_id: String(row.app_platform_id),
      },
    },
  ];
}
/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const tiktokSmartPlusAdgroupFamily: ReviewedFamily = defineFamily({
  name: 'tiktok_smart_plus_adgroups',
  files: [
    'src/tiktok-smart-plus-adgroups.ts',
    [
      'tests/tiktok-smart-plus-adgroups.test.mjs',
      'tests/tiktok-smart-plus-lead-adgroups.test.mjs',
      'tests/tiktok-smart-plus-click-adgroups.test.mjs',
      'tests/tiktok-smart-plus-enable-children.test.mjs',
      'tests/tiktok-serving-parent-children.test.mjs',
      'tests/tiktok-smart-plus-reconcile.test.mjs',
      'tests/tiktok-smart-plus-search.test.mjs',
      'tests/tiktok-smart-plus-lead-destinations.test.mjs',
      'tests/smartplus-app-rest.test.mjs',
      'tests/smartplus-catalog.test.mjs',
      'tests/smartplus-catalog-service.test.mjs',
      'tests/smartplus-catalog-rest.test.mjs',
      'tests/smartplus-catalog-3a.test.mjs',
      'tests/smartplus-catalog-4.test.mjs',
      'tests/smartplus-catalog-3b.test.mjs',
      'tests/tiktok-smart-plus-settings.test.mjs',
    ],
  ],
  kind: tiktokSmartPlusAdgroupKind,
  assert: (plan, gateway) => {
    assertNoMethodOverride(plan);
    gateway();
    assertTiktokSmartPlusAdgroup(plan, object(plan.body));
  },
  snapshots: (plan, stateRead) => {
    const id = normalizeAccount(plan.gateway, plan.accountId!);
    return [
      tiktokAdvertiserRead(stateRead, id),
      ...tiktokSmartPlusAdgroupReads(plan).map(r => {
        const read = stateRead(r.path, r.query);
        read.action = r.action;
        // The catalog read is the catalog family's own (its reader, its projection and the assignment re-read): r25-smartplus-catalog.
        if (r.kit) (read as CompiledRequest & {tiktokCatalogKit?: JsonObject}).tiktokCatalogKit = r.kit;
        // The Smart+ campaign an ad group is created in is its PARENT (R2.5 M1, S3-5): metadata for the review's ordering and
        // the rotation harness; its state is the family's own projection.
        if (r.path === '/v1.3/smart_plus/campaign/get/') read.stateRole = 'parent';
        return read;
      }),
    ];
  },
  // An app custom conversion is read with the app's platform ID, which only the app list read (before it) says (r25-tracking-gaps item 4).
  followUps: (plan, read, data) => tiktokSmartPlusAppFollowUps(plan, read, data),
  impact: tiktokSmartPlusAdgroupImpact,
  // 40118 on multiple location selection or on choosing the TikTok account of a direct message group says what to ask TikTok (r25-m4b-smartlead).
  safeError: (e, plan) => leadSafeError(withSettingsAllowlistHint(leadAllowlistHint(e, plan), plan), plan),
  safeOutcome: leadSafeOutcome,
  // The ad group's own budget strategy raises a day's budget on its own: its ceiling or worst case counts, and the account needs a spending policy.
  requiresSpendPolicy: plan => raisingStrategy(plan.body as JsonObject),
  policyAmounts: plan => {
    const b = plan.body as JsonObject;
    return raisingStrategy(b) && b.budget !== undefined
      ? ceilingPolicyAmounts('adgroup', 'new', b, undefined, true)
      : undefined;
  },
  outcome: (plan, result) => {
    const d = responseData(result);
    return d.code === 0 && !!tiktokSmartPlusAdgroupId(d);
  },
  verification: (plan, result, before, verificationRead) =>
    tiktokSmartPlusAdgroupVerification(plan, result).map(v => ({
      ...v,
      read: {...verificationRead(v.path, v.query), action: 'tiktok_smart_plus_adgroup_get'},
    })),
});
