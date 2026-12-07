import {responseData, assertNoMethodOverride, object} from './write-common.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {MirrorError} from './errors.js';
import {collectViolations, refuseViolations, violationSet} from './violation-set.js';
import type {Violation} from './violation-set.js';
import {checkProductInfo} from './tiktok-smart-plus-restate.js';
import {tiktokPortfolioGetPath, tiktokCtaPortfolioCheck} from './tiktok-cta-portfolios.js';
import {tiktokInstantFormRead, tiktokInstantFormCheck} from './tiktok-instant-forms.js';
import {
  assertLeadAdShape,
  leadAdPrerequisites,
  leadAdReads,
  leadAdImpact,
  leadAdProjection,
  leadCtaOnly,
  multiInstantForm,
  tiktokAutoMessageState,
} from './tiktok-smart-plus-lead-ads.js';
import {
  leadSafeError,
  leadSafeOutcome,
  tiktokLeadDestination,
  tiktokLeadGoalsOf,
} from './tiktok-smart-plus-adgroups.js';
import {
  tiktokAdPixel,
  tiktokAdPixelImpact,
  tiktokAdPixelPrerequisites,
  tiktokAdPixelRead,
  tiktokPixelGroupKind,
  tiktokRefuseCreatedPixel,
} from './tiktok-smart-plus-pixels.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {defineFamily} from './family-kit.js';
import {activeUnderServingParent, pausedParentChildStatuses} from './paused-parents.js';
import {
  adKindMark,
  assetAnswer,
  assetReads,
  assetState,
  creativeKey,
  creativeKind,
  darkPostMeaning,
  formatOf,
  identityTypes,
  imageId,
  imagesOf,
  keysOf,
  listKind,
  maxAdTexts,
  maxCarouselImages,
  materialIdPattern,
  maxCreatives,
  maxMaterialName,
  musicIdPattern,
  musicOf,
  pushReadOf,
  uploadKeys,
  videoIdPattern,
  videoOf,
  withAllowlistHint,
} from './tiktok-smart-plus-push.js';
import type {AdKind, AssetRead, ListKind, Marked, PushRead} from './tiktok-smart-plus-push.js';
import {
  checkEndCardState,
  endCardAnswer,
  endCardIdPattern,
  endCardImpact,
  endCardProjection,
  endCardReads,
  endCardState,
  maxEndCards,
} from './tiktok-smart-plus-end-cards.js';
import type {EndCardMarked} from './tiktok-smart-plus-end-cards.js';
import {
  catalogAdFollowReads,
  catalogAdImpact,
  catalogAdPrerequisites,
  catalogAppGoals,
  catalogConfigKeys,
  catalogCreative,
  catalogGroup,
  catalogIdentityRead,
  checkCatalogConfiguration,
  checkCatalogCreatives,
  checkLeadCatalogCreatives,
  leadCreative,
  leadCreativeInfo,
} from './tiktok-smart-plus-catalog.js';
import {
  checkAddOnState,
  checkAutoDisclaimer,
  checkCtaList,
  checkCustomIdentity,
  checkCustomIdentityState,
  checkDisclaimer,
  checkExtrasState,
  checkPlayables,
  checkAddOns,
  checkTrackingExtras,
  extrasImpact,
  includesTikTokPlacement,
  isCustomIdentityAd,
  addOnCards,
  projectExtras,
} from './tiktok-smart-plus-creative-extras.js';

/**
 * r25-m4b-smartcreative (A4, A6, A10 except end cards, A13; "Create an Upgraded Smart+ Ad", read 2026-12-06): a non-Spark ad under a custom identity
 * (`ad_configuration.identity_type` CUSTOMIZED_USER, uploads only, with its ad texts and optionally `call_to_action_list`), refused unless the ad group's
 * own row says it does not deliver on the TikTok placement; add-ons (`interactive_add_on_list`), playables (`playable_list`), disclaimers
 * (`disclaimer`, `auto_disclaimer_types`) and third-party tracking in `tracking_info`. Their rules and sentences are
 * src/tiktok-smart-plus-creative-extras.ts, with the page evidence word for word.
 *
 * r25-smartplus-catalog (create-an-upgraded-smart-ad, create-upgraded-smart-e-commerce-catalog-ads and create-upgraded-smart-catalog-ads-for-app, read 2026-12-04):
 * an ad of a catalog ad group (the ad group row carries a `catalog_id`) is created here too. Its products are chosen by `ad_configuration.product_specific_type`
 * (ALL, PRODUCT_SET with `product_set_id`, CUSTOMIZED_PRODUCTS with `product_ids` or `sku_ids`; UNSET without a catalog); its creatives are either posts or
 * uploads as before (`catalog_creative_toggle` false), or the catalog's own (`catalog_creative_toggle` true: one catalog carousel with music, the identity
 * in `ad_configuration`, and `catalog_creative_info`); `product_info_enabled` CATALOG is the catalog version of product information; and a Sales to an
 * app ad takes a deferred deeplink with `deeplink_utm_params` (allowlist-only: TikTok's answer decides). What the state decides, and the review says, is
 * src/tiktok-smart-plus-catalog.ts; an edit of a catalog ad is not built.
 *
 * Paused Upgraded Smart+ website and Instant Form lead generation Spark Ads from existing TikTok posts, per API for
 * Business v1.3 "Create an Upgraded Smart+ Lead Generation Campaign with Location as Instant Form", "Create an Upgraded
 * Smart+ Ad", "Upgraded Smart+ ad creative combinations by identity and ad type", "Create a regular Upgraded Smart+ Web
 * Campaign", "Get info about an identity", "Get info about TikTok posts" and "Get Upgraded Smart+ Ads" (checked
 * 2026-09-26). Non-Spark ads no longer run on the TikTok placement, Spark identities there need a dynamic CTA portfolio,
 * an ad group holds at most 30 ads, and the automatic creative switches default by allowlist status, so this contract
 * sets them explicitly. Uploads (Spark Ads Push), authorization-code posts and custom identities stay out.
 *
 * The website ad groups this contract creates ads in (r25-field-tiktok, #1; "Create a regular Upgraded Smart+ Web
 * Campaign", https://business-api.tiktok.com/portal/docs/create-a-regular-upgraded-smart-web-campaign/v1.3, and "Get
 * Upgraded Smart+ Ad Groups", checked 2026-11-19): `promotion_type` WEBSITE with the goal CONVERT, CLICK (CPC) or
 * TRAFFIC_LANDING_PAGE_VIEW. TikTok documents no pixel for the last two, and the ad step, `/smart_plus/ad/create/`, asks the
 * same of an ad for every goal (one landing page, optional matching UTM parameters, Spark identities with a dynamic CTA), so
 * no ad-level gate depends on the goal. VALUE is documented too and stays out until someone asks for it. A website ad group
 * whose row carries a `catalog_id` (TikTok returns it only for a catalog campaign) stays out: catalog web campaigns are not
 * qualified.
 *
 * The contract runs every independent rule and refuses once with all a request broke (`collect`, `refuse`: r25-field-tiktok,
 * #6), the first violation as the message and every one in `details.violations`. TikTok returns
 * `ad_configuration.product_info_enabled` (UNSET, NON_CATALOG or CATALOG; "Create an Upgraded Smart+ Ad" and "Get Upgraded
 * Smart+ Ads", checked 2026-11-19) with every ad, UNSET being the default that switches product information off, so a body
 * copied from a read carries it: UNSET is accepted, and the other modes stay outside the contract until they are qualified.
 *
 * The ad-level pixel (r25-m4-smartedits, T5): `ad_configuration.tracking_info.tracking_pixel_id` is documented by TikTok only for app
 * promotion ads and Instant Form lead generation ads, so an Instant Form ad may name one and a website ad takes none of its own (its
 * pixel is its ad group's); the rule is src/tiktok-smart-plus-pixels.ts, and the edit of it src/tiktok-smart-plus-ad-updates.ts. The two
 * keys TikTok returns with every ad at their default, `product_specific_type` UNSET and `dark_post_status` ON, are accepted at that value.
 *
 * End cards (r25-m4b-endcards, matrix A10): `end_card_list`, 1 to 10 `{end_card_id}`, is a top-level key beside `ad_text_list`. The shape is
 * `checkEndCards` here; what the review reads of the end cards, keeps of them and says of them (the allowlist, the TikTok Ad Network, the
 * dated requirement of 2027-02-22) is src/tiktok-smart-plus-end-cards.ts, with the page evidence word for word. `ad_configuration.end_card_cta`,
 * the call to action of an Automotive catalog ad's end card image, is another field and stays outside the contract.
 */
export const tiktokSmartPlusAdPath = '/v1.3/smart_plus/ad/create/';
export const tiktokSmartPlusAdGetPath = '/v1.3/smart_plus/ad/get/';
export const tiktokIdentityVideoInfoPath = '/v1.3/identity/video/info/';
export const tiktokSmartPlusAdSource = 'https://business-api.tiktok.com/portal/docs/create-an-upgraded-smart-ad/v1.3';
const identityInfoPath = '/v1.3/identity/info/';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const emoji = /\p{Extended_Pictographic}/u;
const width = (s: string) => [...s].reduce((n, c) => n + (/[぀-ヿ㐀-鿿豈-﫿가-힯]/.test(c) ? 2 : 1), 0);
const order = (a: unknown, b: unknown) => {
  const x = JSON.stringify(a),
    y = JSON.stringify(b);
  return x < y ? -1 : x > y ? 1 : 0;
};
// A1 (r25-m4b-smartpush): "Create an Upgraded Smart+ Ad" and "Update an Upgraded Smart+ Ad" give creative_list "Size range: 1-50" (read
// 2026-11-21: maxCreatives of src/tiktok-smart-plus-push.ts), where AMCP held 20. "Get info about TikTok posts" takes at most 20 item_ids
// per read, so the posts of one identity are read in chunks of that size.
const maxAds = 30,
  postsPerRead = 20;
/** The optimization goals of the website ad groups this contract creates ads in (the module comment: r25-field-tiktok, #1). */
// r25-tracking-gaps item 4: VALUE (value-based optimization) is a qualified ad group goal, and the ad pages name no goal for an ad (create-an-upgraded-smart-ad,
// read 2026-12-03), so its ads are created like a conversion ad group's.
const websiteGoals = ['CONVERT', 'CLICK', 'TRAFFIC_LANDING_PAGE_VIEW', 'VALUE'];
/** A provider token (a promotion type, a goal) as a message may quote it: capitals, digits and underscores only. */
const token = (v: unknown) => (typeof v === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(v) ? v : undefined);
/** The post type each ad format uses. */
const formats: Record<string, string> = {SINGLE_VIDEO: 'VIDEO', CAROUSEL_ADS: 'CAROUSEL'};
const enhancements = ['TRANSLATE_AND_DUB', 'MUSIC_REFRESH', 'VIDEO_QUALITY', 'IMAGE_QUALITY', 'IMAGE_RESIZE'];
const topKeys = [
  'advertiser_id',
  'adgroup_id',
  'ad_name',
  'operation_status',
  'creative_list',
  'landing_page_url_list',
  'page_list',
  'ad_configuration',
  // r25-m4b-endcards: "Create an Upgraded Smart+ Ad" (read 2026-11-22) lists `end_card_list` among its top-level parameters
  // (src/tiktok-smart-plus-end-cards.ts). It is allowlist-only at TikTok, which decides; `interactive_add_on_list`, which the page says
  // cannot go with it, stays outside the contract.
  'end_card_list',
  // r25-m4b-smartcreative (A10; src/tiktok-smart-plus-creative-extras.ts): add-ons, playables (allowlist-only) and the disclaimer of an ad.
  'interactive_add_on_list',
  'playable_list',
  'disclaimer',
  // r25-m4b-smartlead (src/tiktok-smart-plus-lead-ads.ts): the destination keys of the lead generation ads other than the Instant Form one.
  'auto_message_list',
  'multi_dest_list',
  // r25-tracking-gaps item 4 (create-an-upgraded-smart-ad, read 2026-12-03): the app ad's deeplink and its iOS custom product page.
  'deeplink_list',
  'custom_product_page_list',
];
const configKeys = [
  'call_to_action_id',
  'creative_auto_add_toggle',
  'creative_auto_enhancement_strategy_list',
  'product_info_enabled',
  'product_info',
  'utm_params',
  // r25-m4-smartedits (T5 and the restated read defaults, below): the tracking pixel, and the keys TikTok returns with every ad
  // at their defaults, which a body copied from a read carries.
  'tracking_info',
  'product_specific_type',
  'dark_post_status',
  'catalog_creative_toggle',
];

export const tiktokSmartPlusAdKind = (p: CompiledRequest) =>
  p.gateway === 'tiktok_native_action' && p.method === 'POST' && p.path === tiktokSmartPlusAdPath;

/**
 * The default of a Spark Ad Push, set where the request is compiled (r25-m4b-smartpush; the owner's O1, 2026-11-21): an upload is published as a post
 * of its identity, and dark_post_status ON keeps it off the identity's profile (TikTok's default since 2026-01-27, which the Create Spark Ads
 * guide says it changed from OFF; read 2026-11-21). AMCP sends it, so that "ads only by default" does not depend on TikTok's default. The review
 * then shows it in the request, and only a request that says OFF puts the post on the profile. An ad of posts is left as it was.
 */
export function tiktokSmartPlusAdDefaults(path: string, body: unknown): void {
  // A catalog carousel is no upload: its dark_post_status is the catalog creatives' own (r25-smartplus-catalog).
  // An ad under a custom identity publishes no post (dark_post_status is valid for Spark Ads Push only).
  if (
    path !== tiktokSmartPlusAdPath ||
    !obj(body) ||
    listKind(body.creative_list) !== 'push' ||
    catalogCreative(body) ||
    isCustomIdentityAd(body)
  )
    return;
  if (obj(body.ad_configuration) && body.ad_configuration.dark_post_status === undefined)
    body.ad_configuration = {...body.ad_configuration, dark_post_status: 'ON'};
}

function invalid(field: string, message: string): never {
  throw new MirrorError('INVALID_TIKTOK_SMART_PLUS_AD', message, {field});
}
const webUrl = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length > 2048 || /\s/.test(v)) return false;
  try {
    const u = new URL(v);
    return ['http:', 'https:'].includes(u.protocol) && !!u.hostname;
  } catch {
    return false;
  }
};
const creatives = (b: JsonObject) => infos(b.creative_list as JsonObject[]);
/** The creatives of a catalog creative ad beside its one carousel: single video uploads and posts (r25-smartplus-catalog-3b). */
const catalogSingleVideos = (b: JsonObject): JsonObject[] =>
  (Array.isArray(b.creative_list) ? b.creative_list : []).filter(
    (c: unknown) => obj(c) && obj(c.creative_info) && creativeKind(c.creative_info) !== 'carousel',
  );
/** The identity type every creative of the ad shares, or undefined where they differ (the scenario of end cards is one custom identity). */
const identityTypeOf = (b: JsonObject) => {
  const types = new Set(creatives(b).map(c => c.identity_type));
  return types.size === 1 ? [...types][0] : undefined;
};
/** The Business Center of a creative's identity, as the review shows it (only a Business Center identity has one). */
const bcOf = (c: JsonObject) =>
  c.identity_authorized_bc_id !== undefined ? {identity_authorized_bc_id: c.identity_authorized_bc_id} : {};
/** The creative_info of each creative of a list; an update's creative that is kept by its ad_material_id has none (A16). */
const infos = (list: JsonObject[]) =>
  list.filter(c => obj(c) && obj(c.creative_info)).map(c => c.creative_info as JsonObject);
type Identity = {type: string; id: string; bc?: string; items: string[]; push: boolean};
/** One entry per identity named by the creatives, with the posts it must own and whether an upload is published under it. */
function identities(list: JsonObject[]): Identity[] {
  const out = new Map<string, Identity>();
  // A creative of an ad under a custom identity names none (its identity is the ad's, in ad_configuration): it has no identity to read.
  for (const c of infos(list).filter(c => typeof c.identity_type === 'string')) {
    const bc = c.identity_authorized_bc_id as string | undefined,
      key = c.identity_type + ':' + c.identity_id + ':' + (bc ?? '');
    const i = out.get(key) ?? {
      type: c.identity_type as string,
      id: c.identity_id as string,
      ...(bc !== undefined ? {bc} : {}),
      items: [],
      push: false,
    };
    if (typeof c.tiktok_item_id === 'string') i.items.push(c.tiktok_item_id);
    else i.push = true;
    out.set(key, i);
  }
  return [...out.values()];
}

/**
 * One rule of the contract that a request breaks: the field it names and AMCP's own sentence (r25-field-tiktok, #6).
 */
export type {Violation};
/**
 * Runs one rule of the contract. A refusal of this family (`invalid`) is recorded and the contract goes on to its next rule, so a
 * request that breaks several rules hears of all of them at once and not one per call (r25-field-tiktok, #6); true when the rule
 * held. Any other error is no rule of the contract and stands. Since r25-restate-first the rule is `collectViolations` of
 * src/violation-set.ts, shared by every family that adopts it.
 */
export const collect = (found: Violation[], rule: () => void): boolean =>
  collectViolations('INVALID_TIKTOK_SMART_PLUS_AD', found, rule);
/**
 * Refuses once with everything a request broke (`refuseViolations`): the impossible rules first, with their alternatives, then the others.
 * One violation is raised as it always was, with its own sentence and field. Several are raised as the first one, with its own sentence
 * as the message (after one sentence that says so, when a rule is impossible) and its field as `details.field`, so that the answer reads
 * as a refusal of that one rule (the lead's review, S3-1). Every violation is in `details.violations`, each with its own sentence, and
 * `details.violations_count` counts them all; that there are more is said by the remedy of this code (src/tiktok-remedies.ts), written for
 * people (r25-field-tiktok, #6).
 */
export const refuse = (found: Violation[]): void => refuseViolations('INVALID_TIKTOK_SMART_PLUS_AD', found);

/**
 * Validates the request before review; nothing here reads or contacts TikTok. Every independent rule is run, and a request that
 * breaks several is refused once with all of them (`refuse`); the rules that need another's answer (the UTM parameters need the
 * landing page) wait for it.
 */
export function assertTiktokSmartPlusAd(plan: CompiledRequest, body: JsonObject): void {
  const found: Violation[] = [],
    // A post-based ad takes no ad texts (it uses the post's own); an upload takes them (r25-m4b-smartpush, A5).
    pull = listKind(body.creative_list) === 'pull',
    // `call_to_action_list` is allowed only as the one fixed call to action of a direct message or phone call ad (r25-m4b-smartlead).
    // r25-m4b-smartcreative (A6): an ad under a custom identity (non-Spark) takes the standard list; Spark Ads on TikTok use the dynamic CTA only.
    custom = isCustomIdentityAd(body),
    staticCta = leadCtaOnly(body.call_to_action_list) !== undefined,
    allowed = [
      ...(pull ? topKeys : [...topKeys, 'ad_text_list']),
      ...(staticCta || custom ? ['call_to_action_list'] : []),
    ];
  for (const extra of Object.keys(body).filter(k => !allowed.includes(k)))
    collect(found, () =>
      invalid(
        extra,
        '"' +
          extra +
          '" is outside the qualified Smart+ Spark Ad contract' +
          (extra === 'ad_text_list'
            ? '; Spark Ads from existing posts use the post text.'
            : extra === 'call_to_action_list'
              ? '; Spark Ads use a dynamic CTA through ad_configuration.call_to_action_id (a direct message ad has [{"call_to_action": "SEND_MESSAGE"}], a phone call ad [{"call_to_action": "CALL_NOW"}]).'
              : '.'),
      ),
    );
  collect(found, () => {
    if (body.advertiser_id !== undefined && String(body.advertiser_id) !== plan.accountId)
      invalid('advertiser_id', 'advertiser_id must equal the selected advertiser.');
  });
  collect(found, () => {
    if (!numeric(body.adgroup_id))
      invalid('adgroup_id', 'adgroup_id must be the numeric ID of an Upgraded Smart+ ad group.');
  });
  // DISABLE, or ENABLE under an ad group or campaign the review reads DISABLE (Q14, owner 2026-11-15; R2.5 M4, L1-05): the paused-parent
  // rule of src/paused-parents.ts decides that on the state it reads, at prepare and again at execute, so this shape check allows what its
  // level does.
  collect(found, () => {
    if (!(pausedParentChildStatuses(plan) ?? ['DISABLE']).includes(body.operation_status))
      invalid(
        'operation_status',
        'Set operation_status to DISABLE, or to ENABLE under a Smart+ ad group or campaign the review reads DISABLE (TikTok defaults to ENABLE).',
      );
  });
  collect(found, () => {
    if (
      typeof body.ad_name !== 'string' ||
      !body.ad_name.trim() ||
      width(body.ad_name) > 512 ||
      emoji.test(body.ad_name)
    )
      invalid(
        'ad_name',
        'ad_name must be nonempty, at most 512 characters (Chinese and Japanese count twice) and without emoji.',
      );
  });
  // The catalog's own creatives (catalog_creative_toggle true) are one catalog carousel; everything else is posts or uploads (r25-smartplus-catalog).
  let kind: ListKind | undefined;
  // A lead generic catalog carousel (r25-smartplus-catalog-3a) names its identity, end card image and music itself.
  const leadCreatives = catalogCreative(body) && leadCreative(body.creative_list);
  if (leadCreatives) checkLeadCatalogCreatives(body.creative_list, found, collect, invalid, body.ad_text_list);
  else if (catalogCreative(body)) checkCatalogCreatives(body.creative_list, found, collect, invalid, body.ad_text_list);
  else kind = checkSparkCreatives(body.creative_list, found, false, custom ? 'custom' : 'spark');
  checkAdTexts(body.ad_text_list, kind, found, true);
  if (custom) checkCustomIdentity(body, found, collect, invalid);
  if (custom && body.call_to_action_list !== undefined && !staticCta)
    checkCtaList(body.call_to_action_list, found, collect, invalid);
  if (body.interactive_add_on_list !== undefined)
    checkAddOns(body.interactive_add_on_list, body.end_card_list, found, collect, invalid);
  if (body.playable_list !== undefined) checkPlayables(body.playable_list, found, collect, invalid);
  if (body.disclaimer !== undefined) checkDisclaimer(body.disclaimer, found, collect, invalid);
  if (body.end_card_list !== undefined) checkEndCards(body.end_card_list, found);
  if (body.deeplink_list !== undefined) collect(found, () => assertDeeplinks(body.deeplink_list));
  if (body.custom_product_page_list !== undefined)
    collect(found, () => assertCustomProductPages(body.custom_product_page_list)); // The profile choice is for Spark Ads Push: an ad of posts takes ON only, as before (a read returns it).
  const darkPost = kind === 'pull' || catalogCreative(body) ? 'on' : 'any';
  assertLeadAdShape(body, fn => collect(found, fn), invalid);
  // A multiple-destination ad names its destinations in `multi_dest_list` and no other (the ad group decides the rest: the prerequisites).
  if (body.multi_dest_list !== undefined)
    for (const k of ['page_list', 'landing_page_url_list'])
      if (body[k] !== undefined)
        collect(found, () =>
          invalid(k, 'A multiple destination ad names its destinations in multi_dest_list and takes no ' + k + '.'),
        );
  if (body.page_list !== undefined) {
    collect(found, () => {
      if (body.landing_page_url_list !== undefined)
        invalid('landing_page_url_list', 'An Instant Form ad takes page_list and no landing_page_url_list.');
    });
    collect(found, () => assertInstantFormPages(body.page_list));
    checkAdConfiguration(
      body.ad_configuration,
      undefined,
      found,
      false,
      darkPost,
      staticCta || custom,
      true,
      leadCreatives,
    );
    collect(found, () => {
      if (obj(body.ad_configuration) && body.ad_configuration.utm_params !== undefined)
        invalid(
          'ad_configuration.utm_params',
          'utm_params record landing page parameters; Instant Form ads have no landing page.',
        );
    });
  } else
    checkAdConfiguration(
      body.ad_configuration,
      // An ad with no landing page is one whose destination is its ad group's (an instant messaging app ad, a direct message, phone call or
      // multiple destination ad, r25-m4b-smartlead): the ad group's kind says whether it needs one (the prerequisites).
      body.landing_page_url_list === undefined ? undefined : checkLandingPage(body.landing_page_url_list, found),
      found,
      false,
      darkPost,
      staticCta || custom,
      true,
      leadCreatives,
    );
  // A custom identity that names no identity_id is no violation of a body that breaks other rules: prepare fills it from the advertiser's identity list
  // once the rest holds (fillCustomIdentity in src/tiktok-attached.ts, which skips a body its shape rules refuse), so listing it would send the caller after a field AMCP finds
  // itself (live finding, gate 53, 2026-12-07). Alone it stays a violation (a body that never went through prepare); a typed, invalid identity_id is judged as before.
  const unnamed =
    custom && obj(body.ad_configuration) && [undefined, null, ''].includes(body.ad_configuration.identity_id as never);
  refuse(unnamed && found.length > 1 ? found.filter(v => v.field !== 'ad_configuration.identity_id') : found);
}
/**
 * The deeplink of an ad ("Create an Upgraded Smart+ Ad", slug create-an-upgraded-smart-ad, read 2026-12-03): `deeplink_list` holds 0 to 1 items of
 * `deeplink` ("the specific location where you want your audience to go if they have your app installed") and `deeplink_type`, required with it:
 * DEFERRED_DEEPLINK or NORMAL. Its own utm parameters are not qualified.
 */
export function assertDeeplinks(list: unknown): void {
  if (!Array.isArray(list) || list.length !== 1 || !obj(list[0]))
    invalid('deeplink_list', 'deeplink_list holds exactly one {deeplink, deeplink_type}.');
  const d = list[0] as JsonObject,
    set = violationSet('INVALID_TIKTOK_SMART_PLUS_AD');
  // Every rule of the one item is judged (r25-violations-waves-1b); none reads another's field.
  set.rule('deeplink_list/extra', () => {
    const extra = Object.keys(d).find(k => !['deeplink', 'deeplink_type'].includes(k));
    if (extra)
      invalid(
        'deeplink_list/' + extra,
        '"' + extra + '" is outside the qualified deeplink: deeplink and deeplink_type only.',
      );
  });
  set.rule('deeplink_list/deeplink', () => {
    if (
      typeof d.deeplink !== 'string' ||
      !d.deeplink.trim() ||
      d.deeplink.length > 2048 ||
      /[\s\u0000-\u001f\u007f]/.test(d.deeplink)
    )
      invalid('deeplink_list/deeplink', 'deeplink must be one link of at most 2048 characters without spaces.');
  });
  set.rule('deeplink_list/deeplink_type', () => {
    if (!['DEFERRED_DEEPLINK', 'NORMAL'].includes(d.deeplink_type as string))
      invalid(
        'deeplink_list/deeplink_type',
        'deeplink_type is DEFERRED_DEEPLINK or NORMAL, and goes with the deeplink.',
      );
  });
  set.done();
}
/**
 * The custom product page of an iOS app retargeting ad (same page): 0 to 1 items of `custom_product_page_url`, "Format: https://apple.com ... /app/
 * {app_name}/id{app_id}?ppid={ppid}", at most 512 characters. Whether the ad group is an iOS app of an app retargeting campaign is the state's.
 */
export function assertCustomProductPages(list: unknown): void {
  // The list and its one object are the guard; the extra-key rule and the link rule read only what they name, so both are judged.
  if (!Array.isArray(list) || list.length !== 1 || !obj(list[0]))
    invalid('custom_product_page_list', 'custom_product_page_list holds exactly one {custom_product_page_url}.');
  const item = list[0] as JsonObject,
    set = violationSet('INVALID_TIKTOK_SMART_PLUS_AD');
  set.rule('custom_product_page_list', () => {
    if (Object.keys(item).some(k => k !== 'custom_product_page_url'))
      invalid('custom_product_page_list', 'custom_product_page_list holds exactly one {custom_product_page_url}.');
  });
  set.rule('custom_product_page_list/custom_product_page_url', () => {
    const url = item.custom_product_page_url;
    let u: URL | undefined;
    try {
      u = typeof url === 'string' && url.length <= 512 ? new URL(url) : undefined;
    } catch {
      u = undefined;
    }
    if (
      !u ||
      u.protocol !== 'https:' ||
      u.hostname !== 'apps.apple.com' ||
      u.username ||
      u.password ||
      !u.searchParams.get('ppid')
    )
      invalid(
        'custom_product_page_list/custom_product_page_url',
        'custom_product_page_url is an App Store link of at most 512 characters with its ppid: https://apps.apple.com/{region}/app/{app_name}/id{app_id}?ppid={ppid}.',
      );
  });
  set.done();
} /** Exactly one Instant Form as the destination of a lead generation ad. */
export function assertInstantFormPages(pages: unknown): string {
  if (
    !Array.isArray(pages) ||
    pages.length !== 1 ||
    !obj(pages[0]) ||
    Object.keys(pages[0]).some(k => k !== 'page_id') ||
    !numeric(pages[0].page_id)
  )
    invalid('page_list', 'page_list must hold exactly one {page_id} of a published Instant Form.');
  return pages[0].page_id;
}
/**
 * A Spark creative list (r25-m4b-smartpush; "Create an Upgraded Smart+ Ad" and "Upgraded Smart+ ad creative combinations by identity and
 * ad type", read 2026-11-21): 1-50 creatives, each naming an existing post (Spark Ads Pull: TT_USER, BC_AUTH_TT or AUTH_CODE), an uploaded
 * video with its cover, or carousel images with music (Spark Ads Push: TT_USER or BC_AUTH_TT). A list is all posts or all uploads: no
 * combination of the appendix mixes them. Every rule of every creative is run, and each violation is recorded in `found` (r25-field-tiktok,
 * #6). Returns what the list is, for the rules that depend on it (the ad texts, the dark-post choice).
 */
/**
 * `mode` (r25-m4b-smartcreative, A4): `spark` names an identity in each creative as always; `custom` is an ad under a custom identity, whose
 * creatives are uploads that name none (the ad's is in ad_configuration; `aigc_disclosure_type` is theirs); `defer` is an edit, where the ad it
 * edits says which (a creative that names no identity is judged against that ad in the prerequisites).
 */
export type CreativeMode = 'spark' | 'custom' | 'defer';
const identityKeys = ['identity_type', 'identity_id', 'identity_authorized_bc_id'];
export function checkSparkCreatives(
  list: unknown,
  found: Violation[],
  keep = false,
  mode: CreativeMode = 'spark',
): ListKind | undefined {
  const listed = collect(found, () => {
    if (!Array.isArray(list) || !list.length || list.length > maxCreatives)
      invalid(
        'creative_list',
        'creative_list must hold 1-50 creatives: existing TikTok posts, or uploaded videos with their covers and carousels of images with music.',
      );
  });
  if (!listed) return undefined;
  const items = new Set<string>(),
    uploads = new Set<string>(),
    materials = new Set<string>();
  (list as unknown[]).forEach((c: unknown, i: number) => {
    const at = 'creative_list[' + i + '].creative_info',
      material = 'creative_list[' + i + '].ad_material_id',
      byId = obj(c) && Object.hasOwn(c, 'ad_material_id');
    // "Create an Upgraded Smart+ Ad" has no ad_material_id in its request, only in its answer: a create names each creative.
    if (byId && !keep)
      collect(found, () =>
        invalid(
          material,
          'The create request has no ad_material_id (TikTok lists it for an update only): name each creative in creative_info.',
        ),
      );
    // An update may keep a creative the ad holds by its ad_material_id, alone (matrix A16; "Update an Upgraded Smart+ Ad": "either
    // creative_info ... or ad_material_id (if you want to retain the existing material ID)"). It is the ad's own creative, so the rules of
    // a new one do not apply to it; the ad's read decides that the ID is its (src/tiktok-smart-plus-ad-updates.ts).
    if (byId && keep) {
      const id = (c as JsonObject).ad_material_id;
      if (typeof id === 'string' && materialIdPattern.test(id)) {
        const again = materials.has(id);
        materials.add(id);
        if (again) collect(found, () => invalid(material, 'Creative ' + id + ' appears more than once.'));
      } else
        collect(found, () =>
          invalid(
            material,
            'ad_material_id must be the ID of a creative the ad holds, as the ad’s own read returns it.',
          ),
        );
      if (Object.hasOwn(c as JsonObject, 'creative_info'))
        collect(found, () =>
          invalid(
            material,
            'TikTok ignores creative_info when ad_material_id is sent: send a creative as its ad_material_id to keep it, or as creative_info to replace it, not both.',
          ),
        );
      else {
        collect(found, () => {
          if (Object.keys(c as JsonObject).some(k => k !== 'ad_material_id'))
            invalid('creative_list[' + i + ']', 'A creative kept by its material ID is {ad_material_id} alone.');
        });
        return;
      }
    }
    // The material ID is the rules above's: it is not counted again as a stray key of the creative.
    const record = collect(found, () => {
      if (!obj(c) || Object.keys(c).some(k => k !== 'creative_info' && k !== 'ad_material_id') || !obj(c.creative_info))
        invalid(
          'creative_list[' + i + ']',
          'Each creative is {creative_info:{...}} naming an existing TikTok post, an uploaded video with its cover, or carousel images with music.',
        );
    });
    if (!record) return;
    const ci = (c as JsonObject).creative_info as JsonObject,
      named = creativeKind(ci),
      // A creative that names nothing is still held to the identity rules of a post, so that all that it lacks is listed at once.
      kind = named ?? 'pull';
    if (!named)
      collect(found, () =>
        invalid(
          at,
          'A creative names an existing TikTok post (tiktok_item_id), an uploaded video with its cover (video_info and image_info), or carousel images with music (image_info and music_info).',
        ),
      );
    for (const key of Object.keys(ci).filter(
      k =>
        !keysOf[kind].includes(k) &&
        // aigc_disclosure_type is "valid only when identity_type within ad_configuration is CUSTOMIZED_USER": a Spark creative has none; whether an edit's
        // ad is such an ad is the prerequisites' to say. An identity key of a custom creative is refused above, with its own sentence.
        !(k === 'aigc_disclosure_type' && kind !== 'pull' && mode !== 'spark'),
    ))
      collect(found, () =>
        invalid(
          at + '.' + key,
          kind === 'pull' && (uploadKeys as readonly string[]).includes(key)
            ? '"' +
                key +
                '" cannot go with tiktok_item_id: a creative is an existing post (Spark Ads Pull) or an upload (Spark Ads Push), never both.'
            : '"' +
                key +
                '" is outside Spark Ads from posts and uploads: a post takes tiktok_item_id, a video takes video_info and image_info, a carousel takes image_info, music_info and material_name; a custom identity (CUSTOMIZED_USER) goes in ad_configuration, and its creatives name no identity.',
        ),
      );
    if (named)
      collect(found, () => {
        if (kind === 'pull') {
          if (typeof ci.ad_format !== 'string' || !Object.hasOwn(formats, ci.ad_format))
            invalid(
              at + '.ad_format',
              'ad_format must be SINGLE_VIDEO for a video post or CAROUSEL_ADS for a photo post.',
            );
        } else if (ci.ad_format !== formatOf[kind])
          invalid(
            at + '.ad_format',
            kind === 'video'
              ? 'ad_format must be SINGLE_VIDEO for an uploaded video.'
              : 'ad_format must be CAROUSEL_ADS for carousel images.',
          );
      });
    // An ad under a custom identity names its identity once, in ad_configuration; an edit that names none leaves it to the ad (prerequisites).
    const anonymous = mode === 'custom' || (mode === 'defer' && identityKeys.every(k => ci[k] === undefined));
    if (mode === 'custom' && named === 'pull')
      collect(found, () =>
        invalid(
          at + '.tiktok_item_id',
          'An ad under a custom identity (non-Spark) is made of uploaded videos and carousels, never an existing TikTok post.',
        ),
      );
    if (mode === 'custom')
      for (const key of identityKeys.filter(k => ci[k] !== undefined))
        collect(found, () =>
          invalid(
            at + '.' + key,
            '"' +
              key +
              '" belongs to the ad’s ad_configuration under a custom identity: a creative of such an ad names no identity.',
          ),
        );
    if (named && mode !== 'spark' && ci.aigc_disclosure_type !== undefined)
      collect(found, () => {
        if (!['SELF_DISCLOSURE', 'NOT_DECLARED'].includes(ci.aigc_disclosure_type as string))
          invalid(at + '.aigc_disclosure_type', 'aigc_disclosure_type is SELF_DISCLOSURE or NOT_DECLARED.');
      });
    if (!named) {
      // Nothing it names: the sentence above says so, and the rules of a post that follow are the identity's.
    } else if (named === 'pull') {
      const post = collect(found, () => {
        if (!numeric(ci.tiktok_item_id))
          invalid(at + '.tiktok_item_id', 'tiktok_item_id must be the numeric ID of an existing TikTok post.');
      });
      if (post) {
        collect(found, () => {
          if (items.has(ci.tiktok_item_id as string))
            invalid(at + '.tiktok_item_id', 'Post ' + ci.tiktok_item_id + ' appears more than once.');
        });
        items.add(ci.tiktok_item_id as string);
      }
    } else checkUpload(ci, named, at, found, uploads);
    if (!anonymous) {
      collect(found, () => {
        if (typeof ci.identity_type !== 'string' || !identityTypes[kind].includes(ci.identity_type))
          invalid(
            at + '.identity_type',
            kind === 'pull'
              ? 'identity_type must be TT_USER, BC_AUTH_TT or AUTH_CODE for an existing post; a custom identity (CUSTOMIZED_USER) goes in ad_configuration, and its ad is made of uploads, never an existing post.'
              : 'identity_type must be TT_USER or BC_AUTH_TT for an upload (Spark Ads Push); a custom identity (CUSTOMIZED_USER) goes in ad_configuration and its creatives name no identity, and an authorization-code identity names an existing post.',
          );
      });
      collect(found, () => {
        if (typeof ci.identity_id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(ci.identity_id))
          invalid(
            at + '.identity_id',
            kind === 'pull'
              ? 'identity_id must be the TikTok account identity that owns the post.'
              : 'identity_id must be the TikTok account identity the upload is published under.',
          );
      });
      collect(found, () => {
        if (
          (ci.identity_type === 'BC_AUTH_TT') !== (ci.identity_authorized_bc_id !== undefined) ||
          (ci.identity_authorized_bc_id !== undefined && !numeric(ci.identity_authorized_bc_id))
        )
          invalid(
            at + '.identity_authorized_bc_id',
            'identity_authorized_bc_id is the Business Center ID, required for BC_AUTH_TT and only for it.',
          );
      });
    }
  });
  const kind = listKind(list);
  collect(found, () => {
    if (kind === 'mixed')
      invalid(
        'creative_list',
        'creative_list mixes existing posts (Spark Ads Pull) with uploads (Spark Ads Push); TikTok’s combinations are all posts, or uploaded videos and carousels.',
      );
  });
  return kind;
}
/** The video, cover, images and music of an upload (Spark Ads Push), and a repeat of one already in the list. */
function checkUpload(
  ci: JsonObject,
  kind: 'video' | 'carousel',
  at: string,
  found: Violation[],
  seen: Set<string>,
): void {
  const images = Array.isArray(ci.image_info) ? ci.image_info : undefined,
    imagesOk = collect(found, () => {
      const only = (e: unknown) => obj(e) && Object.keys(e).every(k => k === 'web_uri') && imageId(e.web_uri);
      if (kind === 'video') {
        if (!images || images.length !== 1 || !only(images[0]))
          invalid(
            at + '.image_info',
            'A video needs its cover: image_info with exactly one {web_uri}, the ID of an image in the advertiser’s library.',
          );
      } else if (!images || !images.length || images.length > maxCarouselImages || !images.every(only))
        invalid(
          at + '.image_info',
          'A carousel needs 1-35 images: image_info with one {web_uri} each, the ID of an image in the advertiser’s library.',
        );
    });
  if (kind === 'video') {
    const ok = collect(found, () => {
      const v = ci.video_info;
      if (
        !obj(v) ||
        Object.keys(v).some(k => k !== 'video_id') ||
        typeof v.video_id !== 'string' ||
        !videoIdPattern.test(v.video_id)
      )
        invalid(
          at + '.video_info',
          'video_info is {video_id}: the ID of a video in the advertiser’s library (from amcp_media or the library search).',
        );
    });
    if (ok && imagesOk) {
      const key = 'video:' + (ci.video_info as JsonObject).video_id + ':' + (images![0] as JsonObject).web_uri;
      collect(found, () => {
        if (seen.has(key))
          invalid(
            at + '.video_info',
            'Video ' + (ci.video_info as JsonObject).video_id + ' with this cover appears more than once.',
          );
      });
      seen.add(key);
    }
    return;
  }
  const music = collect(found, () => {
    const m = ci.music_info;
    if (
      !obj(m) ||
      Object.keys(m).some(k => k !== 'music_id') ||
      typeof m.music_id !== 'string' ||
      !musicIdPattern.test(m.music_id)
    )
      invalid(at + '.music_info', 'A carousel needs its music: music_info is {music_id}.');
  });
  collect(found, () => {
    const n = ci.material_name;
    if (n !== undefined && (typeof n !== 'string' || width(n) > maxMaterialName))
      invalid(
        at + '.material_name',
        'material_name is the carousel’s own name: at most 255 characters (Chinese and Japanese count twice).',
      );
  });
  if (music && imagesOk) {
    const key =
      'carousel:' +
      (images as JsonObject[]).map(e => e.web_uri).join(',') +
      ':' +
      (ci.music_info as JsonObject).music_id;
    collect(found, () => {
      if (seen.has(key)) invalid(at + '.image_info', 'A carousel of the same images and music appears more than once.');
    });
    seen.add(key);
  }
}
/**
 * The ad texts of a Spark Ad Push ("Create an Upgraded Smart+ Ad", read 2026-11-21): "Required when tiktok_item_id is not specified",
 * "Max size: 5", each `ad_text` a text. The page states no length for an ad text, so none is invented here. A post-based ad takes none
 * ("Do not specify ... ad_text_list"), which `assertTiktokSmartPlusAd` refuses where it refused it before. `required`: a create needs
 * them for an upload, and an edit only checks what it sends.
 */
export function checkAdTexts(texts: unknown, kind: ListKind | undefined, found: Violation[], required: boolean): void {
  if (kind === 'pull') return;
  if (texts === undefined) {
    if (required && kind !== undefined)
      collect(found, () =>
        invalid('ad_text_list', 'An uploaded video or carousel needs ad_text_list: 1-5 ad texts, each {ad_text}.'),
      );
    return;
  }
  collect(found, () => {
    if (
      !Array.isArray(texts) ||
      !texts.length ||
      texts.length > maxAdTexts ||
      !texts.every(
        t =>
          obj(t) &&
          Object.keys(t).every(k => k === 'ad_text') &&
          typeof t.ad_text === 'string' &&
          t.ad_text.trim() !== '',
      )
    )
      invalid('ad_text_list', 'ad_text_list holds 1-5 ad texts, each {ad_text} with a nonblank text.');
  });
}
/**
 * The end cards of an ad (r25-m4b-endcards; "Create an Upgraded Smart+ Ad" and "Update an Upgraded Smart+ Ad", read 2026-11-22):
 * `end_card_list`, "Size range: 1–10", each item `{end_card_id}`, the ID of an end card; "Duplicate end cards are not allowed. Otherwise,
 * an error will occur." What may not go beside them, `interactive_add_on_list`, is outside this contract and refused on its own. That each
 * end card exists, is the advertiser's and is of type END_CARD is the state's (`checkEndCardState`); the allowlist is TikTok's to decide.
 * Every rule is run, and each violation is recorded in `found` (r25-field-tiktok, #6).
 */
export function checkEndCards(list: unknown, found: Violation[]): void {
  const listed = collect(found, () => {
    if (!Array.isArray(list) || !list.length || list.length > maxEndCards)
      invalid(
        'end_card_list',
        'end_card_list must hold 1-10 end cards, each {end_card_id}: the ID of an end card of the selected advertiser.',
      );
  });
  if (!listed) return;
  const seen = new Set<string>();
  (list as unknown[]).forEach((e, i) => {
    const at = 'end_card_list[' + i + ']',
      record = collect(found, () => {
        if (!obj(e) || Object.keys(e).some(k => k !== 'end_card_id'))
          invalid(at, 'Each end card is {end_card_id} alone.');
      });
    if (!record) return;
    const id = (e as JsonObject).end_card_id;
    const named = collect(found, () => {
      if (typeof id !== 'string' || !endCardIdPattern.test(id))
        invalid(
          at + '.end_card_id',
          'end_card_id must be the numeric ID of an end card, the creative_portfolio_id of a portfolio of type END_CARD.',
        );
    });
    if (!named) return;
    collect(found, () => {
      if (seen.has(id as string))
        invalid(at + '.end_card_id', 'An end card appears more than once: TikTok refuses duplicate end cards.');
    });
    seen.add(id as string);
  });
} /** Exactly one http or https landing page: its URL, or undefined when the list is not that (the violation is recorded in `found`). */
export function checkLandingPage(pages: unknown, found: Violation[]): string | undefined {
  const exact = collect(found, () => {
    if (
      !Array.isArray(pages) ||
      pages.length !== 1 ||
      !obj(pages[0]) ||
      Object.keys(pages[0]).some(k => k !== 'landing_page_url') ||
      !webUrl(pages[0].landing_page_url)
    )
      invalid(
        'landing_page_url_list',
        'landing_page_url_list must hold exactly one {landing_page_url} with an http or https URL.',
      );
  });
  return exact ? ((pages as JsonObject[])[0]!.landing_page_url as string) : undefined;
}
/**
 * The CTA portfolio, both automatic switches and product information; UTM parameters are checked against the landing page when it
 * is known. Every rule is run, and each violation is recorded in `found` (r25-field-tiktok, #6).
 *
 * `patch` (r25-m4-smartedits, the `ad_configuration_patch` of an edit): the object is a subset of these keys that an edit merges into the
 * ad's current configuration, so no key is required, a present key is checked by its own rule, and a violation names its field under
 * `ad_configuration_patch`.
 */
export function checkAdConfiguration(
  ac: unknown,
  url: string | undefined,
  found: Violation[],
  patch = false,
  darkPost: 'on' | 'any' = 'on',
  staticCta = false,
  creating = false,
  leadCreatives = false,
): void {
  const at = patch ? 'ad_configuration_patch.' : 'ad_configuration.';
  const object = collect(found, () => {
    if (patch) {
      if (!obj(ac) || !Object.keys(ac).length)
        invalid(
          'ad_configuration_patch',
          'ad_configuration_patch must be an object naming at least one key to change.',
        );
    } else if (!obj(ac))
      invalid('ad_configuration', 'ad_configuration must set call_to_action_id and both automatic creative switches.');
  });
  if (!object) return;
  const c = ac as JsonObject;
  for (const akey of Object.keys(c).filter(
    k => !configKeys.includes(k) && !(creating && (k === 'phone_info' || catalogConfigKeys.includes(k))),
  ))
    collect(found, () => invalid(at + akey, '"' + akey + '" is outside the qualified Smart+ Spark Ad contract.'));
  collect(found, () => {
    if (
      (!patch || c.call_to_action_id !== undefined) &&
      !(staticCta && c.call_to_action_id === undefined) &&
      !numeric(c.call_to_action_id)
    )
      invalid(
        at + 'call_to_action_id',
        'Spark Ads on TikTok need a dynamic CTA: set call_to_action_id to a CTA portfolio ID.',
      );
  });
  collect(found, () => {
    if ((!patch || c.creative_auto_add_toggle !== undefined) && typeof c.creative_auto_add_toggle !== 'boolean')
      invalid(
        at + 'creative_auto_add_toggle',
        'Set creative_auto_add_toggle to true or false; its default depends on allowlist status.',
      );
  });
  collect(found, () => {
    const e = c.creative_auto_enhancement_strategy_list;
    if (
      (!patch || e !== undefined) &&
      (!Array.isArray(e) || !e.every(v => enhancements.includes(v)) || new Set(e).size !== e.length)
    )
      invalid(
        at + 'creative_auto_enhancement_strategy_list',
        'Set creative_auto_enhancement_strategy_list to a list, possibly empty, of ' +
          enhancements.join(', ') +
          '; its default depends on allowlist status.',
      );
  });
  // Product information (r25-field-tiktok, #6): TikTok returns the mode with every ad (UNSET, NON_CATALOG or CATALOG; UNSET is
  // the default and switches it off), so a body copied from a read carries it. Only UNSET is qualified.
  // r25-restate-verbatim: the non-catalog product information (NON_CATALOG with `product_info`: titles, images, selling points) is supported on
  // create, as "Create an Upgraded Smart+ Ad" documents it (page read 2026-12-03). CATALOG needs a catalog ad group, and catalog web campaigns are
  // outside this contract (a catalog_id ad group is refused), so it stays refused here.
  // r25-smartplus-catalog: a create also takes CATALOG, the catalog version of product information; whether the ad group has a catalog is the state's.
  collect(found, () => {
    if (
      c.product_info_enabled !== undefined &&
      !(creating ? ['UNSET', 'NON_CATALOG', 'CATALOG'] : ['UNSET', 'NON_CATALOG']).includes(
        c.product_info_enabled as string,
      )
    )
      invalid(
        at + 'product_info_enabled',
        creating
          ? 'Set product_info_enabled to UNSET or NON_CATALOG, or leave it out: the catalog version (CATALOG) needs a catalog ad group.'
          : 'Set product_info_enabled to UNSET or NON_CATALOG, or leave it out: the catalog version (CATALOG) needs a catalog ad group, which this contract does not create.',
      );
  });
  if (c.product_info !== undefined) {
    const shape: Violation[] = [];
    checkProductInfo(c.product_info, at + 'product_info', shape);
    found.push(...shape);
  }
  // The two defaults TikTok returns with every ad (r25-m4-smartedits; "Create an Upgraded Smart+ Ad", read 2026-11-20): without a
  // catalog product_specific_type "can only be set to UNSET", and dark_post_status is ON by default. Each is accepted at that value
  // only, so a body copied from a read passes and any other value stays outside the contract.
  collect(found, () => {
    if (!creating && c.product_specific_type !== undefined && c.product_specific_type !== 'UNSET')
      invalid(
        at + 'product_specific_type',
        'Set product_specific_type to UNSET or leave it out: UNSET is its only value without a catalog, and catalogs are outside the qualified Smart+ Spark Ad contract.',
      );
  });
  // r25-m4b-smartpush (A3; the owner's O1, 2026-11-21): ON (ads only: the post is shown through ads and not on the identity's profile) is
  // the default, and OFF (the post also appears on the profile and can earn organic reach) is "Valid only when you create Spark Ads
  // through Spark Ads Push", so it is accepted for an upload when the request states it and for nothing else. `darkPost` is `any` where
  // the creatives are uploads or not yet known (an edit that sends no creatives: the ad it edits decides, in its prerequisites).
  collect(found, () => {
    const status = c.dark_post_status;
    if (status === undefined || status === 'ON' || (darkPost === 'any' && status === 'OFF')) return;
    if (darkPost === 'any')
      invalid(
        at + 'dark_post_status',
        'Set dark_post_status to ON (ads only) or OFF (the post also appears on the identity’s profile), or leave it out.',
      );
    invalid(
      at + 'dark_post_status',
      'Set dark_post_status to ON or leave it out: ON is its default, and other values are outside the qualified Smart+ Spark Ad contract.',
    );
  });
  // catalog_creative_toggle (S3-8, the lead's review; "Create an Upgraded Smart+ Ad", read 2026-11-21): "Whether to enable auto-selection of
  // creatives from your catalog", valid only when catalog_enabled is true at the campaign level, default false. It is accepted at false
  // only, so that a body copied from a read passes and catalogs stay outside the contract.
  // A create's catalog keys have their own rules (r25-smartplus-catalog, src/tiktok-smart-plus-catalog.ts); an edit keeps the earlier ones.
  if (creating) {
    checkCatalogConfiguration(c, at, found, collect, invalid, leadCreatives);
    checkAutoDisclaimer(c, at, found, collect, invalid);
  }
  collect(found, () => {
    if (!creating && c.catalog_creative_toggle !== undefined && c.catalog_creative_toggle !== false)
      invalid(
        at + 'catalog_creative_toggle',
        'Set catalog_creative_toggle to false or leave it out: false is its default, and catalogs are outside the qualified Smart+ Spark Ad contract.',
      );
  });
  // The pixel (T5, r25-m4-smartedits): TikTok documents eleven keys under tracking_info ("Create an Upgraded Smart+ Ad"); only
  // tracking_pixel_id is qualified, and brand_safety_postbid_partner at the UNSET a read returns, so that a body copied from a read
  // passes. Every other key is refused with its own field. Where a pixel is allowed is the state's (src/tiktok-smart-plus-pixels.ts);
  // here it only has to be a pixel ID, or "0" (none, as TikTok reads it).
  if (c.tracking_info !== undefined) {
    const info = c.tracking_info;
    const shaped = collect(found, () => {
      if (!obj(info))
        invalid(
          at + 'tracking_info',
          'tracking_info must be an object with tracking_pixel_id, the only qualified key.',
        );
    });
    if (shaped) {
      const t = info as JsonObject;
      for (const tkey of Object.keys(t).filter(
        k =>
          ![
            'tracking_pixel_id',
            'brand_safety_postbid_partner',
            'tracking_offline_event_set_ids',
            // r25-m4b-smartcreative (A13): third-party tracking URLs and partners (src/tiktok-smart-plus-creative-extras.ts).
            'impression_tracking_url',
            'click_tracking_url',
            'viewability_postbid_partner',
            'viewability_vast_url',
            'brand_safety_vast_url',
            ...(creating ? ['tracking_message_event_set_id'] : []),
          ].includes(k),
      ))
        collect(found, () =>
          invalid(
            at + 'tracking_info.' + tkey,
            '"tracking_info.' + tkey + '" is outside the qualified Smart+ Spark Ad contract.',
          ),
        );
      collect(found, () => {
        if (t.tracking_pixel_id !== undefined && t.tracking_pixel_id !== '0' && !numeric(t.tracking_pixel_id))
          invalid(
            at + 'tracking_info.tracking_pixel_id',
            'tracking_pixel_id must be the numeric ID of a pixel, or "0" for none.',
          );
      });
      // r25-tracking-gaps item 4: the offline event sets of an app promotion ad (create and update "Upgraded Smart+ Ad", read 2026-12-03:
      // "Max size: 50", valid only when the campaign is APP_PROMOTION with APP_INSTALL or APP_RETARGETING); whether the ad group is an app one is the state's.
      collect(found, () => {
        const sets = t.tracking_offline_event_set_ids;
        if (
          sets !== undefined &&
          (!Array.isArray(sets) ||
            !sets.length ||
            sets.length > 50 ||
            !sets.every(s => numeric(s)) ||
            new Set(sets).size !== sets.length)
        )
          invalid(
            at + 'tracking_info.tracking_offline_event_set_ids',
            'tracking_offline_event_set_ids lists 1 to 50 distinct numeric offline event set IDs.',
          );
      });
      // r25-m4b-smartcreative (A13): the partners (allowlist-only at TikTok, which decides) and the tracking URLs, https only.
      checkTrackingExtras(t, at, found, collect, invalid);
    }
  }
  if (c.utm_params !== undefined) {
    const u = c.utm_params;
    const shaped = collect(found, () => {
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
          at + 'utm_params',
          'utm_params holds 1-14 {key,value} pairs (keys up to 100 characters, values up to 600).',
        );
    });
    if (shaped && url !== undefined) collect(found, () => assertUtmMatch(u, url));
  }
}
/** utm_params only record the parameters already in the landing page URL; TikTok does not append them. */
export function assertUtmMatch(utm: unknown, url: string): void {
  const sent = [...new URL(url).searchParams.entries()].map(([key, value]) => key + '=' + value).sort(),
    listed = (Array.isArray(utm) ? utm : []).map((p: JsonObject) => p?.key + '=' + p?.value).sort();
  if (JSON.stringify(listed) !== JSON.stringify(sent))
    invalid(
      'ad_configuration.utm_params',
      'utm_params only record the parameters already in landing_page_url, exactly; TikTok does not append them.',
    );
}

type Read = {path: string; query: JsonObject; action: string; push?: PushRead; endCards?: true; addOn?: true};
export function tiktokSmartPlusAdReads(plan: CompiledRequest): Read[] {
  const b = plan.body as JsonObject,
    id = plan.accountId,
    filtering = {adgroup_ids: [b.adgroup_id]};
  const reads: Read[] = [
    {
      path: '/v1.3/smart_plus/adgroup/get/',
      query: {advertiser_id: id, filtering, page_size: 100},
      action: 'tiktok_smart_plus_adgroup_get',
    },
    {
      path: tiktokSmartPlusAdGetPath,
      query: {advertiser_id: id, filtering, page_size: 100},
      action: 'tiktok_smart_plus_ad_get',
    },
  ];
  // The catalog's own creatives name their identity in ad_configuration (r25-smartplus-catalog); posts and uploads name theirs in each creative.
  // A lead generic carousel names its identity and its end card image itself (r25-smartplus-catalog-3a): the identity is read as a sales one is, and the image is
  // searched in the advertiser's library for is_carousel_usable.
  if (catalogCreative(b) && leadCreative(b.creative_list))
    reads.push(
      {...catalogIdentityRead(id, leadCreativeInfo(b.creative_list) ?? {}), push: 'lead_identity' as const},
      // The single videos beside the carousel are read as any Spark Ad's (r25-smartplus-catalog-4).
      ...sparkReads(
        id,
        catalogSingleVideos(b).filter(c => infos([c])[0]?.identity_type !== undefined),
      ),
      ...(assetReads(id, b.creative_list) as AssetRead[]),
    );
  else if (catalogCreative(b)) {
    reads.push(catalogIdentityRead(id, b.ad_configuration as JsonObject));
    // The single videos beside the carousel are read as any Spark Ad's: their identity (and posts), and the library for an upload (r25-smartplus-catalog-3b).
    const extra = catalogSingleVideos(b);
    reads.push(
      ...sparkReads(
        id,
        extra.filter(c => infos([c])[0]?.identity_type !== undefined),
      ),
      ...(assetReads(id, extra) as AssetRead[]),
    );
  } else if (isCustomIdentityAd(b))
    // An ad under a custom identity: the one identity of ad_configuration (A4), and the library of its uploads.
    reads.push(
      catalogIdentityRead(id, b.ad_configuration as JsonObject),
      ...(assetReads(id, b.creative_list) as AssetRead[]),
    );
  else
    reads.push(...sparkReads(id, b.creative_list as JsonObject[]), ...(assetReads(id, b.creative_list) as AssetRead[]));
  if (b.page_list !== undefined || multiInstantForm(b) !== undefined) reads.push(tiktokInstantFormRead(id));
  reads.push(...leadAdReads(id, b));
  // A direct message or phone call ad has a fixed call to action and no portfolio (r25-m4b-smartlead).
  if ((b.ad_configuration as JsonObject).call_to_action_id !== undefined)
    reads.push({
      path: tiktokPortfolioGetPath,
      query: {advertiser_id: id, creative_portfolio_id: (b.ad_configuration as JsonObject).call_to_action_id},
      action: 'tiktok_creative_portfolio_get',
    });
  // The end cards the ad names (r25-m4b-endcards): each is read from the advertiser's own portfolio list, and none is read when the ad has none.
  // The add-on cards the ad names are read from the same list (r25-m4b-smartcreative, A10), by their IDs.
  reads.push(
    ...endCardReads(id, b.end_card_list),
    ...endCardReads(id, addOnCards(b.interactive_add_on_list)).map(r => ({...r, addOn: true as const})),
  );
  // The pixel list, when the ad names a pixel (r25-m4-smartedits, T5); the ad group it is judged against is read above.
  const pixel = tiktokAdPixel(b.ad_configuration);
  if (pixel !== undefined) reads.push(tiktokAdPixelRead(id, pixel));
  return reads;
}
/** Each identity of a creative list, and its posts (at most `postsPerRead` per read). */
export function sparkReads(accountId: string | undefined, list: JsonObject[]): Read[] {
  return identities(list).flatMap(i => {
    const who = {
      advertiser_id: accountId,
      identity_type: i.type,
      identity_id: i.id,
      ...(i.bc !== undefined ? {identity_authorized_bc_id: i.bc} : {}),
    };
    const items = [...i.items].sort(),
      chunks = Array.from({length: Math.ceil(items.length / postsPerRead)}, (_, n) =>
        items.slice(n * postsPerRead, (n + 1) * postsPerRead),
      );
    return [
      // The identity of an upload also keeps whether it can publish (the review of a post-based ad keeps what it always kept).
      {
        path: identityInfoPath,
        query: who,
        action: 'tiktok_identity_info_get',
        ...(i.push ? {push: 'identity' as const} : {}),
      },
      ...chunks.map(item_ids => ({
        path: tiktokIdentityVideoInfoPath,
        query: {...who, item_ids},
        action: 'tiktok_identity_video_info_get',
      })),
    ];
  });
}
/** The ads of one ad group, read to count them; the status family reads ads by their own IDs instead. */
const adgroupAdsRead = (read: CompiledRequest) =>
  read.gateway === 'tiktok_native_action' &&
  read.path === tiktokSmartPlusAdGetPath &&
  obj(read.query?.filtering) &&
  Array.isArray(read.query.filtering.adgroup_ids) &&
  read.query.filtering.smart_plus_ad_ids === undefined;
export function validateTiktokSmartPlusAdState(
  read: CompiledRequest,
  data: JsonObject,
  sameIds: (actual: unknown[], expected: unknown[]) => void,
): boolean {
  if (adgroupAdsRead(read)) {
    const list = data.data?.list,
      total = data.data?.page_info?.total_number,
      group = String((read.query.filtering as JsonObject).adgroup_ids[0]);
    if (
      data.code !== 0 ||
      !Array.isArray(list) ||
      list.some((r: JsonObject) => String(r?.adgroup_id) !== group) ||
      (total !== undefined && total !== list.length)
    )
      throw new MirrorError('STATE_READ_FAILED', 'TikTok must return every ad of the ad group on one page.');
    return true;
  }
  // The library reads of an upload (r25-m4b-smartpush): every ID asked for comes back, or the asset is not this advertiser's to use.
  const library = assetAnswer(read, data);
  if (library) {
    if (data.code !== 0 || !Array.isArray(data.data?.list))
      throw new MirrorError('STATE_READ_FAILED', 'TikTok must confirm success and list the library assets asked for.');
    const missing = library.requested.filter(id => !library.returned.includes(id));
    if (library.returned.some(id => !library.requested.includes(id)))
      throw new MirrorError('STATE_TARGET_MISMATCH', 'TikTok listed a library asset that was not asked for.');
    if (missing.length)
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        (pushReadOf(read) === 'video' ? 'Video ' : 'Image ') +
          missing.slice(0, 5).join(', ') +
          (missing.length > 5 ? ' and ' + (missing.length - 5) + ' more' : '') +
          (missing.length === 1 ? ' is' : ' are') +
          ' not in the selected advertiser’s library, or cannot be used in ads.',
        {[pushReadOf(read) + '_ids']: missing.slice(0, 20)},
      );
    return true;
  }
  // The end card read of a request (r25-m4b-endcards): TikTok returns each end card asked for. A portfolio it also returns is no matter (the
  // review keeps only the end cards asked for, `endCardState`), and one it does not return is not the advertiser's.
  const cards = endCardAnswer(read, data);
  if (cards) {
    if (data.code !== 0 || !Array.isArray(data.data?.creative_portfolios))
      throw new MirrorError(
        'STATE_READ_FAILED',
        (read as EndCardMarked).tiktokAddOn
          ? 'TikTok must confirm success and list the add-on cards asked for.'
          : 'TikTok must confirm success and list the end cards asked for.',
      );
    const absent = cards.requested.filter(id => !cards.returned.includes(id));
    if (absent.length)
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        // The read of an add-on card is its own (`tiktokAddOn`), so an end card request keeps its sentence and key as they were.
        ((read as EndCardMarked).tiktokAddOn ? 'Add-on card ' : 'End card ') +
          absent.slice(0, 5).join(', ') +
          (absent.length > 5 ? ' and ' + (absent.length - 5) + ' more' : '') +
          (absent.length === 1 ? ' is' : ' are') +
          ' not in the selected advertiser’s account.',
        {[(read as EndCardMarked).tiktokAddOn ? 'card_ids' : 'end_card_ids']: absent.slice(0, 20)},
      );
    return true;
  }
  if (read.gateway === 'tiktok_native_action' && read.path === tiktokIdentityVideoInfoPath) {
    if (data.code !== 0 || !Array.isArray(data.data?.video_details))
      throw new MirrorError('STATE_READ_FAILED', 'TikTok post state must confirm success and contain video_details.');
    sameIds(
      data.data.video_details.map((r: JsonObject) => r?.item_id),
      read.query.item_ids as unknown[],
    );
    return true;
  }
  return false;
}
/**
 * What a review keeps of the ads of the ad group a Smart+ ad is created in (r25-field-tiktok, #7): the ad group, and whether it has
 * room for another ad; a full group also keeps its count, so that the refusal can say how many ads it has. It used to keep the
 * sorted IDs of the ads, so another ad created in the group, by this client's other review or by anyone, changed the hash and made
 * every other prepared create STATE_CHANGED. The create depends on its siblings only through TikTok's limit of 30 ads per ad group,
 * which `tiktokSmartPlusAdPrerequisites` checks on a fresh read at prepare and again at execute, before the states are compared; an
 * identical create that completed since prepare is refused by the guard against creating twice (src/write-duplicates.ts), so the
 * sibling IDs protected nothing. The counter in another form is the one M1's rule leaves out of a review's state.
 */
const adsOfGroup = (adgroup: string, count: number): JsonObject => ({
  adgroup_id: adgroup,
  at_limit: count >= maxAds,
  ...(count >= maxAds ? {ad_count: count} : {}),
});
/** Review state without signed media URLs, which change on every read, so an unchanged post or identity compares equal. */
export function tiktokSmartPlusAdState(read: CompiledRequest, d: JsonObject): JsonObject | undefined {
  const asset = assetState(read, d);
  if (asset) return asset;
  const message = tiktokAutoMessageState(read, d);
  if (message) return message;
  // The end cards a request names keep their IDs and types, never the preview link: no write depends on it, and a review holds no link
  // (r25-m4b-endcards).
  const cards = endCardState(read, d);
  if (cards) return cards;
  if (adgroupAdsRead(read)) {
    const group = String((read.query.filtering as JsonObject).adgroup_ids[0]),
      saved = obj(d.data) && obj(d.data.adgroup_ads) ? d.data.adgroup_ads : undefined;
    // A review prepared before this projection saved the sorted IDs of the ads: it is mapped to the same two facts, so that it
    // still executes after the upgrade (execute projects the saved state again).
    if (saved && Array.isArray(saved.smart_plus_ad_ids))
      return {data: {adgroup_ads: adsOfGroup(String(saved.adgroup_id ?? group), saved.smart_plus_ad_ids.length)}};
    if (saved) return {data: {adgroup_ads: saved}};
    if (!Array.isArray(d.data?.list)) return;
    return {data: {adgroup_ads: adsOfGroup(group, d.data.list.length)}};
  }
  if (read.gateway === 'tiktok_native_action' && read.path === identityInfoPath && obj(d.data?.identity_info)) {
    const i = d.data.identity_info;
    return {
      data: {
        identity_info: {
          identity_id: i.identity_id ?? null,
          identity_type: i.identity_type ?? null,
          identity_authorized_bc_id: i.identity_authorized_bc_id ?? null,
          available_status: i.available_status ?? null,
          can_pull_video: i.can_pull_video ?? null,
          is_gpppa: i.is_gpppa ?? null,
          // Only for an identity an upload is published under (r25-m4b-smartpush; "Get info about an identity", read 2026-11-21).
          ...(pushReadOf(read) === 'identity' ? {can_push_video: i.can_push_video ?? null} : {}),
          // The lead generic ad's identity "must return can_manage_message as true" for a Direct Message ad (create-upgraded-smart-lead-generic-catalog-ads, read
          // 2026-12-05); kept only for the identity read of a lead carousel (its own mark), so that no other review's state changes. Whether /identity/info/
          // returns it is for the live check: a field it does not return is null, and only a known false refuses.
          ...(pushReadOf(read) === 'lead_identity' ? {can_manage_message: i.can_manage_message ?? null} : {}),
        },
      },
    };
  }
  if (
    read.gateway === 'tiktok_native_action' &&
    read.path === tiktokIdentityVideoInfoPath &&
    Array.isArray(d.data?.video_details)
  ) {
    return {
      data: {
        identity_type: String(read.query.identity_type),
        identity_id: String(read.query.identity_id),
        video_details: d.data.video_details
          .map((r: JsonObject) => ({
            item_id: String(r?.item_id),
            item_type: r?.item_type ?? null,
            status: r?.status ?? null,
            // "Get info about TikTok posts" returns `auth_info` only for an AUTH_CODE identity: the authorization the post is used under.
            ...(obj(r?.auth_info) || r?.ad_auth_status !== undefined
              ? {ad_auth_status: (obj(r?.auth_info) ? r.auth_info.ad_auth_status : r.ad_auth_status) ?? null}
              : {}),
          }))
          .sort(order),
      },
    };
  }
}
/** An app promotion ad group (APP_PROMOTION, APP_INSTALL or APP_RETARGETING): APP_ANDROID or APP_IOS with the goal INSTALL or IN_APP_EVENT (a catalog one also CLICK). */
export const tiktokAppAdGroup = (group: JsonObject): boolean =>
  ['APP_ANDROID', 'APP_IOS'].includes(group.promotion_type as string) &&
  (catalogGroup(group) ? catalogAppGoals : ['INSTALL', 'IN_APP_EVENT', 'VALUE']).includes(group.optimization_goal as string);
/** Offline event sets are valid only on the ads of app promotion ad groups: the create's and the update's one rule (r25-tiktok-offline-edit, 2026-12-07). */
export function offlineSetsGroupCheck(config: unknown, groupId: unknown, group: JsonObject): void {
  const info = obj(config) ? config.tracking_info : undefined;
  if (!tiktokAppAdGroup(group) && obj(info) && info.tracking_offline_event_set_ids !== undefined)
    invalid(
      'ad_configuration.tracking_info.tracking_offline_event_set_ids',
      'Offline event sets are valid only on the ads of app promotion ad groups (APP_INSTALL or APP_RETARGETING); ad group ' +
        groupId +
        ' is not one.',
    );
}
/** Checked against the state read before review and again before execution. */
export function tiktokSmartPlusAdPrerequisites(plan: CompiledRequest, values: unknown[]): void {
  if (!tiktokSmartPlusAdKind(plan)) return;
  const b = plan.body as JsonObject,
    data = values.map(v => (obj(v) && obj(v.data) ? v.data : undefined)).filter((d): d is JsonObject => !!d);
  const group = data
    .flatMap(d => (Array.isArray(d.list) ? d.list : []))
    .find((r: JsonObject) => String(r?.adgroup_id) === b.adgroup_id && Object.hasOwn(r, 'promotion_type')) as
    JsonObject | undefined;
  if (!group)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Smart+ ad group ' + b.adgroup_id + ' was not returned for the selected advertiser.',
      {adgroup_id: b.adgroup_id},
    );
  // A row that carries a catalog is a catalog campaign's (an empty or zero catalog_id is none). Its website and app ad groups are qualified
  // (r25-smartplus-catalog; a catalog app ad group is Sales to an app, which also optimizes for CLICK); the other kinds take no catalog.
  const catalog = catalogGroup(group),
    website = group.promotion_type === 'WEBSITE' && websiteGoals.includes(group.optimization_goal as string),
    // r25-tracking-gaps item 4: an app promotion ad group (APP_PROMOTION, APP_INSTALL or APP_RETARGETING; "Create an Upgraded Smart+ Ad Group", read 2026-12-03) is
    // APP_ANDROID or APP_IOS with the goal INSTALL or IN_APP_EVENT. Its ads take the creative fields every Spark Ad takes and no landing page or form.
    app = tiktokAppAdGroup(group),
    // r25-smartplus-app-rest: a Growth Max (MINIS) ad group (MINI_GAME or MINI_APP, goal VALUE); its ads' destination is a TikTok Minis URL in
    // landing_page_url_list ("create-an-upgraded-smart-mini-games-campaign", ad table, read 2026-12-04: "Specify a valid TikTok Minis URL").
    minis =
      ['MINI_GAME', 'MINI_APP'].includes(group.promotion_type as string) &&
      group.optimization_goal === 'VALUE' &&
      !catalog,
    lead =
      group.promotion_type === 'LEAD_GENERATION' &&
      group.promotion_target_type === 'INSTANT_PAGE' &&
      group.optimization_goal === 'LEAD_GENERATION',
    // The other lead generation destinations (r25-m4b-smartlead): the ad group's own promotion type and goal, as its guide gives them.
    leadDestination = tiktokLeadDestination(group),
    // A lead ad group that names a catalog is judged as the others are (r25-smartplus-catalog-3a); a Website one with a catalog also takes CLICK.
    otherLead =
      leadDestination !== undefined &&
      leadDestination !== 'instant_form' &&
      tiktokLeadGoalsOf(group).includes(group.optimization_goal as string);
  if (minis) {
    if (b.landing_page_url_list === undefined)
      invalid(
        'landing_page_url_list',
        'Ad group ' +
          b.adgroup_id +
          ' is a Growth Max ad group; its ads need landing_page_url_list with the TikTok Minis URL.',
      );
    if (b.page_list !== undefined)
      invalid('page_list', 'Ad group ' + b.adgroup_id + ' is a Growth Max ad group; its ads take no Instant Form.');
  }
  if (!website && !lead && !otherLead && !app && !minis)
    invalid(
      'adgroup_id',
      'adgroup_id ' +
        b.adgroup_id +
        ' is not an ad group these Spark Ads can be created in. The qualified kinds are a website ad group (WEBSITE) that optimizes for ' +
        websiteGoals.join(', ').replace(/, ([A-Z_]+)$/, ' or $1') +
        ' (with or without a catalog), an app promotion ad group (APP_ANDROID or APP_IOS, INSTALL, IN_APP_EVENT or VALUE, and CLICK with a catalog), a Growth Max ad group (MINI_GAME or MINI_APP, VALUE), an Instant Form lead generation ad group (LEAD_GENERATION, INSTANT_PAGE), and the other lead generation destinations (website form, TikTok direct messages, instant messaging apps, phone call and several destinations; a Website or Direct Message one may have a catalog); this one is ' +
        (token(group.promotion_type) ?? 'of an unknown kind') +
        (token(group.promotion_target_type) ? ' (' + token(group.promotion_target_type) + ')' : '') +
        (token(group.optimization_goal) ? ' with the goal ' + token(group.optimization_goal) : '') +
        (catalog ? ', and has a catalog (its row has a catalog_id)' : '') +
        '.',
    );
  // The catalog of the ad group and the products, creatives, product information and deeplink of the ad (r25-smartplus-catalog). The campaign row is the
  // one read after the ad group (`tiktokSmartPlusAdFollowUps`).
  catalogAdPrerequisites(
    b,
    group,
    data
      .flatMap(d => (Array.isArray(d.list) ? d.list : []))
      .find(
        (r: JsonObject) =>
          String(r?.campaign_id) === String(group.campaign_id) &&
          r?.objective_type !== undefined &&
          !Object.hasOwn(r, 'adgroup_id'),
      ) as JsonObject | undefined,
    values,
    data,
    invalid,
  );
  // A custom product page (create-an-upgraded-smart-ad, read 2026-12-03): "Valid only when ... objective_type is APP_PROMOTION, app_promotion_type
  // is APP_RETARGETING, is_search_campaign is false; at the ad group level an iOS app is specified". The campaign row is read after the ad group's.
  // App Search (create-an-upgraded-smart-non-dc-app-search-ads-campaign, read 2026-12-03): an install ad takes no landing page, an iOS ad none either,
  // and a deeplink is NORMAL only. The campaign row says whether it is a Search campaign, so it is read for an app ad that names any of these.
  const appCampaignFields = ['custom_product_page_list', 'landing_page_url_list', 'deeplink_list'].some(
    k => b[k] !== undefined,
  );
  if (b.custom_product_page_list !== undefined || (app && appCampaignFields)) {
    const campaign = data
      .flatMap(d => (Array.isArray(d.list) ? d.list : []))
      .find(
        (r: JsonObject) =>
          String(r?.campaign_id) === String(group.campaign_id) &&
          r?.objective_type !== undefined &&
          !Object.hasOwn(r, 'adgroup_id'),
      ) as JsonObject | undefined;
    if (!campaign)
      throw new MirrorError('STATE_READ_FAILED', 'The campaign of ad group ' + b.adgroup_id + ' was not read.');
    if (
      b.custom_product_page_list !== undefined &&
      (group.promotion_type !== 'APP_IOS' ||
        campaign.objective_type !== 'APP_PROMOTION' ||
        campaign.app_promotion_type !== 'APP_RETARGETING' ||
        campaign.is_search_campaign === true)
    )
      invalid(
        'custom_product_page_list',
        'A custom product page is valid only for an iOS app ad group (APP_IOS) of an app retargeting campaign that is not a Search campaign; ad group ' +
          b.adgroup_id +
          ' is not one.',
      );
    if (app && campaign.is_search_campaign === true) {
      if (
        b.landing_page_url_list !== undefined &&
        (group.promotion_type === 'APP_IOS' || campaign.app_promotion_type === 'APP_INSTALL')
      )
        invalid(
          'landing_page_url_list',
          'Ad group ' +
            b.adgroup_id +
            ' is in an app Search campaign: its ads take no landing_page_url_list when the campaign is an install campaign or the app is an iOS app (TikTok documents no landing page for them).',
        );
      const type = Array.isArray(b.deeplink_list)
        ? (b.deeplink_list[0] as JsonObject | undefined)?.deeplink_type
        : undefined;
      if (type !== undefined && type !== 'NORMAL')
        invalid(
          'deeplink_list/deeplink_type',
          'Ad group ' +
            b.adgroup_id +
            ' is in an app Search campaign: its deeplink_type is NORMAL only (TikTok documents no other).',
        );
    }
  }
  if (app && b.page_list !== undefined)
    invalid('page_list', 'Ad group ' + b.adgroup_id + ' is an app promotion ad group; its ads take no Instant Form.');
  offlineSetsGroupCheck(b.ad_configuration as JsonObject, b.adgroup_id, group);
  if (website && b.page_list !== undefined)
    invalid(
      'page_list',
      'Ad group ' + b.adgroup_id + ' is a website ad group; its ads need landing_page_url_list, not an Instant Form.',
    );
  if (website && b.landing_page_url_list === undefined)
    invalid(
      'landing_page_url_list',
      'Ad group ' + b.adgroup_id + ' is a website ad group; its ads need landing_page_url_list with one landing page.',
    );
  if (lead && b.page_list === undefined)
    invalid(
      'page_list',
      'Ad group ' +
        b.adgroup_id +
        ' collects leads with an Instant Form; its ads need page_list with the form, not a landing page.',
    );
  if (otherLead) leadAdPrerequisites(b, group, data, invalid);
  else {
    // A website or Instant Form ad has none of the other destinations' keys (r25-m4b-smartlead).
    for (const key of ['auto_message_list', 'multi_dest_list', 'call_to_action_list'])
      // The standard list is a non-Spark ad's (r25-m4b-smartcreative, A6), judged by its own shape rule.
      if (b[key] !== undefined && !(key === 'call_to_action_list' && isCustomIdentityAd(b)))
        invalid(key, 'Ad group ' + b.adgroup_id + ' is not a lead ad group of the destination that takes ' + key + '.');
    const ac = b.ad_configuration as JsonObject;
    if (ac.phone_info !== undefined)
      invalid(
        'ad_configuration.phone_info',
        'Ad group ' + b.adgroup_id + ' is not a phone call ad group: its ads take no phone_info.',
      );
    if (obj(ac.tracking_info) && ac.tracking_info.tracking_message_event_set_id !== undefined)
      invalid(
        'ad_configuration.tracking_info.tracking_message_event_set_id',
        'tracking_message_event_set_id belongs to the ads of instant messaging app ad groups.',
      );
  }
  // T5 (r25-m4-smartedits): an Instant Form lead ad may name a pixel; a website ad takes none of its own, as its pixel is its ad group's.
  const pixel = tiktokAdPixel(b.ad_configuration);
  if (pixel !== undefined)
    tiktokRefuseCreatedPixel(
      tiktokPixelGroupKind(
        group,
        data
          .flatMap(d => (Array.isArray(d.list) ? d.list : []))
          .find(
            (r: JsonObject) =>
              String(r?.campaign_id) === String(group.campaign_id) &&
              r?.objective_type !== undefined &&
              !Object.hasOwn(r, 'adgroup_id'),
          ) as JsonObject | undefined,
      ),
      plan,
    );
  if (
    !isCustomIdentityAd(b) &&
    group.placement_type === 'PLACEMENT_TYPE_NORMAL' &&
    !(Array.isArray(group.placements) && group.placements.includes('PLACEMENT_TIKTOK'))
  )
    invalid(
      'adgroup_id',
      'Ad group ' + b.adgroup_id + ' excludes the TikTok placement; the Spark Ads in this contract deliver on TikTok.',
    );
  // r25-m4b-smartcreative (A4): an ad under a custom identity needs the opposite, proved by the ad group's own row and the identity's read.
  if (isCustomIdentityAd(b)) checkCustomIdentityState(b, group, data, invalid);
  checkExtrasState(b, group, {app, minis, catalog}, invalid);
  const ads = data.find(d => obj(d.adgroup_ads))?.adgroup_ads as JsonObject | undefined;
  if (!ads) throw new MirrorError('STATE_READ_FAILED', 'The ads of ad group ' + b.adgroup_id + ' were not read.');
  if (ads.at_limit === true)
    invalid(
      'adgroup_id',
      'Ad group ' +
        b.adgroup_id +
        ' already has ' +
        ads.ad_count +
        ' ads; an Upgraded Smart+ ad group holds at most ' +
        maxAds +
        '.',
    );
  if (!catalogCreative(b)) sparkPrerequisites(b.creative_list as JsonObject[], data);
  else
    sparkPrerequisites(
      catalogSingleVideos(b).filter(c => infos([c])[0]?.identity_type !== undefined),
      data,
    );
  if (b.page_list !== undefined)
    tiktokInstantFormCheck((b.page_list as JsonObject[])[0]!.page_id as string, values, invalid);
  if (multiInstantForm(b) !== undefined) tiktokInstantFormCheck(multiInstantForm(b) as string, values, invalid);
  if ((b.ad_configuration as JsonObject).call_to_action_id !== undefined)
    tiktokCtaPortfolioCheck(
      (b.ad_configuration as JsonObject).call_to_action_id as string,
      values,
      'ad_configuration.call_to_action_id',
    );
  // The end cards the request names are the advertiser's and are of type END_CARD (r25-m4b-endcards).
  checkEndCardState(b.end_card_list, data);
  // The add-on cards the request names are the advertiser's and are no end cards (r25-m4b-smartcreative, A10).
  checkAddOnState(b.interactive_add_on_list, data, invalid);
  if (pixel !== undefined) tiktokAdPixelPrerequisites(pixel, group, b.adgroup_id as string, values);
}
/** Each identity is available, may use its posts, is not a political account and is in the stated Business Center; each post is its own, of the matching type. */
export function sparkPrerequisites(list: JsonObject[], data: JsonObject[]): void {
  for (const i of identities(list)) {
    const info = data
        .map(d => d.identity_info)
        .find((r: JsonObject) => obj(r) && String(r.identity_id) === i.id && r.identity_type === i.type) as
        JsonObject | undefined,
      field = 'creative_list.identity_id';
    if (!info)
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'Identity ' + i.id + ' (' + i.type + ') was not returned for the selected advertiser.',
        {identity_id: i.id},
      );
    if (i.bc !== undefined && String(info.identity_authorized_bc_id) !== i.bc)
      invalid(
        field,
        'Identity ' + i.id + ' belongs to Business Center ' + info.identity_authorized_bc_id + ', not ' + i.bc + '.',
      );
    // "Get info about an identity" (read 2026-11-21): available_status and can_pull_video are valid for TT_USER and BC_AUTH_TT only, so an
    // authorization-code identity is judged by the authorization of its posts (below). An upload needs can_push_video, not can_pull_video.
    if (i.type !== 'AUTH_CODE') {
      if (info.available_status !== 'AVAILABLE')
        invalid(field, 'Identity ' + i.id + ' is not available (' + (info.available_status ?? 'no status') + ').');
      if (i.items.length && info.can_pull_video !== true)
        invalid(field, 'Identity ' + i.id + ' cannot use its existing posts in ads (can_pull_video is not true).');
      if (i.push && info.can_push_video !== true)
        invalid(field, 'Identity ' + i.id + ' cannot publish uploads in ads (can_push_video is not true).');
    }
    if (info.is_gpppa === true)
      invalid(
        field,
        'Identity ' + i.id + ' is a government, politician or political party account, which cannot run Spark Ads.',
      );
    // The posts of one identity may be read in several chunks (A1: up to 50 posts, 20 per read).
    const posts = data
      .filter(d => d.identity_id === i.id && d.identity_type === i.type && Array.isArray(d.video_details))
      .flatMap(d => d.video_details as JsonObject[]);
    for (const c of infos(list).filter(
      c => c.identity_id === i.id && c.identity_type === i.type && typeof c.tiktok_item_id === 'string',
    )) {
      const post = posts.find(p => p.item_id === c.tiktok_item_id);
      if (!post)
        throw new MirrorError(
          'STATE_TARGET_MISMATCH',
          'Post ' + c.tiktok_item_id + ' was not returned for identity ' + i.id + '.',
          {tiktok_item_id: c.tiktok_item_id},
        );
      if (post.item_type !== formats[c.ad_format as string])
        invalid(
          'creative_list.ad_format',
          'Post ' +
            c.tiktok_item_id +
            ' is a ' +
            (post.item_type ?? 'unknown') +
            ' post; ' +
            c.ad_format +
            ' needs a ' +
            formats[c.ad_format as string] +
            ' post.',
        );
      // An authorization-code post is used under the authorization its post read carries (P12: auth_info, AUTH_CODE only).
      if (i.type === 'AUTH_CODE' && post.ad_auth_status !== 'AUTHORIZED')
        invalid(
          'creative_list.tiktok_item_id',
          'Post ' +
            c.tiktok_item_id +
            ' is not authorized to this advertiser (authorization status ' +
            (typeof post.ad_auth_status === 'string' && /^[A-Z_]{1,32}$/.test(post.ad_auth_status)
              ? post.ad_auth_status
              : 'unknown') +
            ').',
        );
    }
  }
  // A carousel image TikTok marks unusable in a carousel ("Search for images": is_carousel_usable false) is refused with the carousel it is in.
  const usable = new Map<string, unknown>();
  for (const d of data)
    for (const r of Array.isArray(d.images) ? d.images : []) if (obj(r)) usable.set(String(r.id), r.is_carousel_usable);
  list.forEach((c, n) => {
    const flat =
      creativeKind(c.creative_info) === 'carousel'
        ? imagesOf(c.creative_info).filter(id => usable.get(id) === false)
        : [];
    if (flat.length)
      invalid(
        'creative_list[' + n + '].creative_info.image_info',
        'Image ' +
          flat.slice(0, 3).join(', ') +
          (flat.length === 1 ? ' is' : ' are') +
          ' not usable in a carousel (is_carousel_usable is false in the advertiser’s library).',
      );
  });
}
export function tiktokSmartPlusAdImpact(plan: CompiledRequest, state: unknown[]): JsonObject {
  const b = plan.body as JsonObject,
    ac = b.ad_configuration as JsonObject,
    data = state.map(v => (obj(v) && obj(v.data) ? v.data : undefined));
  const group = data
    .flatMap(d => (Array.isArray(d?.list) ? d.list : []))
    .find((r: JsonObject) => String(r?.adgroup_id) === b.adgroup_id) as JsonObject | undefined;
  const ads = data.find(d => obj(d?.adgroup_ads))?.adgroup_ads as JsonObject | undefined;
  // What the ad is made of (r25-m4b-smartpush): existing posts as before, or uploads published as posts of the identity (Spark Ads Push).
  const catalogCreatives = catalogCreative(b),
    // An ad under a custom identity (r25-m4b-smartcreative, A4) publishes no post, so it has no profile choice to show.
    custom = isCustomIdentityAd(b),
    push = listKind(b.creative_list) === 'push' && !catalogCreatives && !custom,
    dark = ac.dark_post_status === 'OFF' ? 'OFF' : 'ON',
    what = custom
      ? creatives(b).length +
        ' uploaded creative(s) under custom identity ' +
        String(ac.identity_id) +
        ' (a non-Spark ad)'
      : catalogCreatives
        ? 'the catalog’s own creatives (a catalog carousel, Spark Ad under identity ' +
          String(leadCreative(b.creative_list) ? leadCreativeInfo(b.creative_list)?.identity_id : ac.identity_id) +
          ')'
        : push
          ? creatives(b).length + ' uploaded creative(s) (Spark Ads Push)'
          : creatives(b).length + ' existing TikTok post(s)',
    // The post of an upload is published under the identity: ads only keeps it off the profile, and OFF puts it there too (the owner's O1).
    profile = push
      ? dark === 'OFF'
        ? ' The posts will also appear on the identity’s TikTok profile and can earn organic views (dark_post_status OFF).'
        : ' The posts are shown through ads only, not on the identity’s TikTok profile (dark_post_status ON).'
      : '';
  return {
    provider: 'tiktok',
    scope: 'smart_plus_ads',
    // An ad created ENABLE under an ad group and campaign the review reads serving (Q1, owner 2026-11-15; R2.5 M4, r25-m4-smartops) starts
    // serving at once, so execute asks for spend_change_confirmed (src/tiktok-serving-children.ts).
    may_affect_serving: activeUnderServingParent(plan, state),
    // An ad created ENABLE (Q14, L1-05) under an ad group or campaign the review read paused delivers nothing until that ad group is
    // enabled, or, when the ad group serves, until its campaign is. Under parents that serve it serves at once (Q1); under a parent the
    // review could not read it is refused before this is shown (PARENT_SERVING).
    effect: activeUnderServingParent(plan, state)
      ? 'Creates an enabled Upgraded Smart+ ad from ' +
        what +
        ' in an ad group and campaign the review reads as serving: it starts serving at once (Q1), so execute needs spend_change_confirmed.' +
        profile
      : b.operation_status === 'ENABLE'
        ? 'Creates an enabled Upgraded Smart+ ad from ' +
          what +
          '; nothing delivers until ' +
          (group?.operation_status === 'DISABLE' ? 'its ad group' : 'the campaign') +
          ' is enabled.' +
          profile
        : 'Creates a paused Upgraded Smart+ ad from ' + what + '; nothing delivers until the ad is enabled.' + profile,
    ad_group: {
      adgroup_id: b.adgroup_id,
      operation_status: group?.operation_status ?? null,
      placement_type: group?.placement_type ?? null,
      // Whether the ad group has room for this ad (the review keeps that, not the number of its ads: r25-field-tiktok, #7).
      at_limit: typeof ads?.at_limit === 'boolean' ? ads.at_limit : null,
      limit: maxAds,
    },
    // A post is shown as it always was; an upload by what it is made of (its video and cover, or its images and music).
    creatives: creatives(b).map(c => {
      // A single video beside the catalog carousel (r25-smartplus-catalog-3b; live check: the page names no read-back for it).
      if (catalogCreatives)
        return creativeKind(c) === 'video'
          ? {
              kind: 'video',
              ad_format: c.ad_format,
              video_id: videoOf(c),
              cover_image_id: imagesOf(c)[0],
              ...(c.identity_type !== undefined
                ? {identity_type: c.identity_type, identity_id: c.identity_id, ...bcOf(c)}
                : {}),
            }
          : creativeKind(c) === 'pull'
            ? {
                kind: 'post',
                ad_format: c.ad_format,
                tiktok_item_id: c.tiktok_item_id,
                identity_type: c.identity_type,
                identity_id: c.identity_id,
                ...bcOf(c),
              }
            : {kind: 'catalog_carousel', ad_format: c.ad_format, music_id: musicOf(c)};
      const kind = creativeKind(c),
        who = {ad_format: c.ad_format, identity_type: c.identity_type, identity_id: c.identity_id};
      return kind === 'video'
        ? {kind, video_id: videoOf(c), cover_image_id: imagesOf(c)[0], ...who, ...bcOf(c)}
        : kind === 'carousel'
          ? {
              kind,
              image_count: imagesOf(c).length,
              image_ids: imagesOf(c),
              music_id: musicOf(c),
              ...(typeof c.material_name === 'string' && c.material_name !== ''
                ? {material_name: c.material_name}
                : {}),
              ...who,
              ...bcOf(c),
            }
          : {tiktok_item_id: c.tiktok_item_id, ...who};
    }),
    ...((catalogCreatives || custom) && Array.isArray(b.ad_text_list)
      ? {ad_texts: (b.ad_text_list as JsonObject[]).map(t => (obj(t) ? t.ad_text : undefined))}
      : {}),
    ...(push
      ? {
          ad_texts: (b.ad_text_list as JsonObject[]).map(t => t.ad_text),
          // The owner's O1 (2026-11-21): ads only unless the request says otherwise.
          dark_post: {
            dark_post_status: dark,
            meaning: darkPostMeaning(dark),
          },
        }
      : {}),
    // The end cards the request names, with the allowlist sentence, the caveat that a Spark Ad is outside the scenario TikTok documents them for
    // and, where the ad group does not deliver to the TikTok Ad Network, what the page documents (r25-m4b-endcards; S3-1 of the lead's review).
    ...endCardImpact(b.end_card_list, group, custom ? 'CUSTOMIZED_USER' : identityTypeOf(b)),
    // Add-ons, playables, disclaimers, the custom identity and third-party tracking, as the request names them (r25-m4b-smartcreative).
    ...extrasImpact(b, {offTikTok: includesTikTokPlacement(group) === false}),
    destination:
      leadAdImpact(b) ??
      (b.page_list !== undefined
        ? {instant_form: (b.page_list as JsonObject[])[0]!.page_id}
        : Array.isArray(b.landing_page_url_list)
          ? {landing_page_url: (b.landing_page_url_list as JsonObject[])[0]!.landing_page_url}
          : {
              app:
                'The app of ad group ' +
                b.adgroup_id +
                ' (no landing page: an app promotion ad opens the app or its store page).',
            }),
    ...(ac.call_to_action_id !== undefined
      ? {call_to_action_id: ac.call_to_action_id}
      : {call_to_action: leadCtaOnly(b.call_to_action_list) ?? null}),
    automatic_creative: {
      creative_auto_add_toggle: ac.creative_auto_add_toggle,
      creative_auto_enhancement_strategy_list: ac.creative_auto_enhancement_strategy_list,
      fixed_after_creation:
        'TRANSLATE_AND_DUB cannot be added or removed later (' +
        ((ac.creative_auto_enhancement_strategy_list as string[]).includes('TRANSLATE_AND_DUB')
          ? 'included'
          : 'excluded') +
        ').',
    },
    // The catalog of the ad group, the products the ad chooses, its catalog creatives and the allowlist-only settings it uses (r25-smartplus-catalog).
    ...catalogAdImpact(b, group, state),
    // The non-catalog product information the request turns on (r25-restate-verbatim): its mode and the information, as sent.
    ...(ac.product_info_enabled === 'NON_CATALOG'
      ? {
          product_information: {
            product_info_enabled: 'NON_CATALOG',
            product_info: ac.product_info ?? null,
            meaning:
              'The ad is created with product information on: the titles, images and selling points are used in ad variations, and TikTok reviews the ad again when they change.',
          },
        }
      : {}),
    source: tiktokSmartPlusAdSource,
  };
}
export const tiktokSmartPlusAdId = (d: JsonObject) =>
  obj(d.data) && numeric(d.data.smart_plus_ad_id) ? d.data.smart_plus_ad_id : undefined;
const blank = (v: unknown) => (v === undefined || v === null || v === '' ? null : String(v));
/**
 * The Business Center of a creative's identity as a read-back shows it: "Create an Upgraded Smart+ Ad" (read 2026-11-21) returns
 * `identity_authorized_bc_id` "0" for an identity that is not a Business Center one (TT_USER, AUTH_CODE), where the request sent none.
 * "0" is no Business Center (an ID AMCP sends starts with 1 to 9), so it reads as none, on the sent side and on the read side alike.
 */
const businessCenterOf = (v: unknown) => {
  const id = blank(v);
  return id === '0' ? null : id;
};
/** The ad in comparable form: selected posts, landing pages and UTM parameters as sets. Other fields stay for status checks. */
/** A creative in comparable form: a post by its ID, an upload by its video, images (a set) and music. */
function projectCreative(ci: JsonObject, uploads: boolean | undefined): JsonObject {
  // (`uploads` is what the ad is, where the request knows it; otherwise the creative's own keys say.)
  const video = blank(videoOf(ci)),
    images = imagesOf(ci),
    item = blank(ci.tiktok_item_id),
    who = {
      ad_format: ci.ad_format ?? null,
      identity_type: ci.identity_type ?? null,
      identity_id: blank(ci.identity_id),
      identity_authorized_bc_id: businessCenterOf(ci.identity_authorized_bc_id),
    };
  return (uploads ?? (item === null && (video !== null || images.length > 0)))
    ? {...who, video_id: video, image_ids: [...images].sort(), music_id: blank(musicOf(ci))}
    : {...who, tiktok_item_id: item};
}
export function tiktokSmartPlusAdProjection(row: unknown, kind?: AdKind): JsonObject | undefined {
  if (!obj(row)) return;
  const out: JsonObject = {...row};
  // Each explicitly selected creative's status, by ad material ID, for creative status checks.
  if (
    Array.isArray(row.creative_list) &&
    row.creative_list.some((c: JsonObject) => obj(c) && c.ad_material_id !== undefined)
  )
    out.material_statuses = Object.fromEntries(
      row.creative_list
        .filter((c: JsonObject) => obj(c) && c.ad_material_id !== undefined)
        .map((c: JsonObject) => [String(c.ad_material_id), c.material_operation_status ?? null]),
    );
  // What an ad of uploads is (r25-m4b-smartpush; "Create an Upgraded Smart+ Ad", response example, read 2026-11-21): its creatives read with
  // `video_info`, `image_info` and `music_info` and no `tiktok_item_id`, and a request for it sends ad texts, which a request for an ad of
  // posts does not. The kind of ad the request was for says which it is, so that a read-back that also carries a generated post ID, or an
  // ad of posts that carries the post's own video, or a text no request sent, is still read as the ad it is (the lead's review S2-1). Where
  // the request does not say (a read with no request behind it), the row's ad texts say, and where it has none, the creative's own keys do.
  const uploads =
    kind !== undefined ? kind === 'push' : Array.isArray(row.ad_text_list) ? row.ad_text_list.length > 0 : undefined;
  if (Array.isArray(row.creative_list)) {
    out.creative_list = row.creative_list
      .map((c: JsonObject) => projectCreative(obj(c) && obj(c.creative_info) ? c.creative_info : {}, uploads))
      .sort(order);
    // The carousels' own names, by carousel: the read-back of one the request did not name carries a name of TikTok's, which is never compared.
    const names = Object.fromEntries(
      row.creative_list
        .map((c: JsonObject) => (obj(c) && obj(c.creative_info) ? c.creative_info : {}))
        .filter(
          (ci: JsonObject) =>
            creativeKind(ci) === 'carousel' && typeof ci.material_name === 'string' && ci.material_name !== '',
        )
        .map((ci: JsonObject) => [creativeKey(ci), ci.material_name]),
    );
    if (Object.keys(names).length) out.material_names = names;
  }
  // The ad texts as a set: TikTok returns lists in its own order.
  if (Array.isArray(row.ad_text_list))
    out.ad_text_list = row.ad_text_list
      .map((t: JsonObject) => blank(obj(t) ? t.ad_text : undefined))
      .filter((t: string | null) => t !== null)
      .sort();
  // The end cards as a set of IDs (r25-m4b-endcards): the pages state no order, and TikTok returns each as {end_card_id}.
  if (Array.isArray(row.end_card_list)) out.end_card_list = endCardProjection(row.end_card_list);
  if (Array.isArray(row.landing_page_url_list))
    out.landing_page_url_list = row.landing_page_url_list
      .map((p: JsonObject) => (obj(p) ? (p.landing_page_url ?? null) : null))
      .sort();
  // The deeplink and custom product page as the request names them (TikTok's read adds deeplink_utm_params and others, never compared).
  if (Array.isArray(row.deeplink_list))
    out.deeplink_list = row.deeplink_list.map((d: JsonObject) =>
      obj(d) ? {deeplink: d.deeplink ?? null, deeplink_type: d.deeplink_type ?? null} : null,
    );
  if (Array.isArray(row.custom_product_page_list))
    out.custom_product_page_list = row.custom_product_page_list.map((p: JsonObject) =>
      obj(p) ? {custom_product_page_url: p.custom_product_page_url ?? null} : null,
    );
  if (Array.isArray(row.page_list))
    out.page_list = row.page_list.map((p: JsonObject) => (obj(p) ? blank(p.page_id) : null)).sort();
  if (obj(row.ad_configuration)) {
    const ac: JsonObject = {...row.ad_configuration};
    // The entries that are not null (S3-2, r25-m4-smartedits): TikTok pads the list of a UI-made ad with null, and the list a merged patch
    // sends has none, so a padded read-back would compare unequal to what was sent.
    if (Array.isArray(ac.creative_auto_enhancement_strategy_list))
      ac.creative_auto_enhancement_strategy_list = ac.creative_auto_enhancement_strategy_list
        .filter((v: unknown) => v !== null)
        .sort();
    if (Array.isArray(ac.utm_params))
      ac.utm_params = ac.utm_params
        .map((p: JsonObject) => ({key: p?.key ?? null, value: p?.value ?? null}))
        .sort(order);
    // The catalog settings as sets (r25-smartplus-catalog): TikTok states no order for the lists of a catalog ad.
    for (const k of ['product_ids', 'sku_ids'])
      if (Array.isArray(ac[k])) ac[k] = (ac[k] as unknown[]).map(String).sort();
    if (Array.isArray(ac.deeplink_utm_params))
      ac.deeplink_utm_params = ac.deeplink_utm_params
        .map((p: JsonObject) => ({key: p?.key ?? null, value: p?.value ?? null}))
        .sort(order);
    if (obj(ac.catalog_creative_info))
      ac.catalog_creative_info = Object.fromEntries(
        Object.entries(ac.catalog_creative_info).map(([k, v]) => [k, Array.isArray(v) ? [...v].map(String).sort() : v]),
      );
    if (obj(ac.product_info))
      ac.product_info = Object.fromEntries(
        Object.entries(ac.product_info).map(([k, v]) => [
          k,
          ['catalog_tag_list', 'product_card_type'].includes(k) && Array.isArray(v) ? [...v].map(String).sort() : v,
        ]),
      );
    if (ac.call_to_action_id !== undefined) ac.call_to_action_id = blank(ac.call_to_action_id);
    // The pixel as a string, "0" for none (r25-m4-smartedits, T5): TikTok reads an ad with no pixel as "0", and its read of an ID is
    // compared with the one sent whatever its type. The other tracking_info keys of a read are compared only when they were sent.
    if (obj(ac.tracking_info) && ac.tracking_info.tracking_pixel_id !== undefined)
      ac.tracking_info = {...ac.tracking_info, tracking_pixel_id: blank(ac.tracking_info.tracking_pixel_id) ?? '0'};
    // TikTok's read drops catalog_creative_toggle: false (its default) after an update (observed live on 2026-12-03), so absent and false are one value.
    if (ac.catalog_creative_toggle === false) delete ac.catalog_creative_toggle;
    out.ad_configuration = ac;
  }
  leadAdProjection(out, row);
  projectExtras(out, row);
  return out;
}
export function tiktokSmartPlusAdVerification(plan: CompiledRequest, result: JsonObject) {
  const id = tiktokSmartPlusAdId(obj(result.data) ? result.data : {}),
    b = plan.body as JsonObject;
  if (!id) throw new MirrorError('VERIFICATION_UNSUPPORTED', 'The creation receipt has no Smart+ ad ID.');
  // The kind of ad the request was for is the kind its read-back is read as (the lead's review S2-1): the creatives of the request name it.
  const kind = adKindMark(listKind(b.creative_list)).tiktokAdKind;
  // A catalog carousel reads back with the identity of ad_configuration (create-upgraded-smart-e-commerce-catalog-ads, response example: the creative_info
  // carries identity_type, identity_id and identity_authorized_bc_id), which the request names there and not in the creative (r25-smartplus-catalog).
  // (A lead generic carousel names its identity itself, which the read-back carries as sent.)
  // An ad under a custom identity reads back as the catalog's does (r25-m4b-smartcreative, A4; UNVERIFIED until the live check LV-43): the identity of
  // ad_configuration is in each creative_info, which the request names there and not in the creative.
  const creativeList =
    (catalogCreative(b) && !leadCreative(b.creative_list)) || isCustomIdentityAd(b)
      ? (b.creative_list as JsonObject[]).map(c => ({
          ...c,
          creative_info: {
            identity_type: (b.ad_configuration as JsonObject).identity_type,
            identity_id: (b.ad_configuration as JsonObject).identity_id,
            ...((b.ad_configuration as JsonObject).identity_authorized_bc_id !== undefined
              ? {identity_authorized_bc_id: (b.ad_configuration as JsonObject).identity_authorized_bc_id}
              : {}),
            // A single video that names its own Spark identity keeps it.
            ...(c.creative_info as JsonObject),
          },
        }))
      : b.creative_list;
  const sent = tiktokSmartPlusAdProjection(
    {
      creative_list: creativeList,
      ...(b.ad_text_list !== undefined ? {ad_text_list: b.ad_text_list} : {}),
      ...(b.end_card_list !== undefined ? {end_card_list: b.end_card_list} : {}),
      ...(b.interactive_add_on_list !== undefined ? {interactive_add_on_list: b.interactive_add_on_list} : {}),
      ...(b.playable_list !== undefined ? {playable_list: b.playable_list} : {}),
      ...(b.disclaimer !== undefined ? {disclaimer: b.disclaimer} : {}),
      ...(b.page_list !== undefined
        ? {page_list: b.page_list}
        : b.landing_page_url_list !== undefined
          ? {landing_page_url_list: b.landing_page_url_list}
          : {}),
      ...(b.auto_message_list !== undefined ? {auto_message_list: b.auto_message_list} : {}),
      ...(b.call_to_action_list !== undefined ? {call_to_action_list: b.call_to_action_list} : {}),
      ...(b.multi_dest_list !== undefined ? {multi_dest_list: b.multi_dest_list} : {}),
      ...(b.deeplink_list !== undefined ? {deeplink_list: b.deeplink_list} : {}),
      ...(b.custom_product_page_list !== undefined ? {custom_product_page_list: b.custom_product_page_list} : {}),
      ad_configuration: b.ad_configuration,
    },
    kind,
  )!;
  const expected: JsonObject = {
    smart_plus_ad_id: id,
    adgroup_id: b.adgroup_id,
    ad_name: b.ad_name,
    // The status that was sent: DISABLE, or ENABLE under a parent read paused (Q14, L1-05); the read-back compares it as sent.
    operation_status: b.operation_status,
    ...sent,
  };
  return [
    {
      path: tiktokSmartPlusAdGetPath,
      query: {advertiser_id: plan.accountId, filtering: {smart_plus_ad_ids: [id]}, page_size: 100},
      expected,
      id,
      kind,
    },
  ];
}

/** The campaign read of a custom product page, after the ad group read that names the campaign. */
export function tiktokSmartPlusAdFollowUps(
  plan: CompiledRequest,
  read: CompiledRequest,
  data: unknown,
): CompiledRequest[] {
  const b = plan.body as JsonObject;
  if (!tiktokSmartPlusAdKind(plan) || read.path !== '/v1.3/smart_plus/adgroup/get/') return [];
  const row = (obj(data) && obj(data.data) && Array.isArray(data.data.list) ? data.data.list : []).find(
    (r: JsonObject) => String(r?.adgroup_id) === b.adgroup_id,
  ) as JsonObject | undefined;
  // An app ad that names a landing page or a deeplink needs the campaign too: the app Search rules are its (S2-5).
  const appNames =
    ['APP_ANDROID', 'APP_IOS'].includes(row?.promotion_type as string) &&
    (b.landing_page_url_list !== undefined || b.deeplink_list !== undefined);
  // A catalog ad group's campaign decides the kind of catalog, and the catalog and the product set are read with the catalog family's own reads (r25-smartplus-catalog).
  const catalog = row !== undefined && catalogGroup(row);
  if (b.custom_product_page_list === undefined && !appNames && !catalog) return [];
  if (!row || !/^[1-9][0-9]{0,31}$/.test(String(row.campaign_id))) return [];
  // The ad group read's own role (its parent mark) is not the catalog reads' or the campaign's.
  const base: CompiledRequest = {...read, stateRole: undefined};
  return [
    {
      ...read,
      path: '/v1.3/smart_plus/campaign/get/',
      action: 'tiktok_smart_plus_campaign_get',
      query: {advertiser_id: plan.accountId, filtering: {campaign_ids: [String(row.campaign_id)]}, page_size: 100},
    },
    ...catalogAdFollowReads(b, row).map(s => ({
      ...base,
      path: s.path,
      action: s.action,
      query: s.query,
      tiktokCatalogKit: s.kit,
    })),
  ] as CompiledRequest[];
}
/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const tiktokSmartPlusAdFamily: ReviewedFamily = defineFamily({
  name: 'tiktok_smart_plus_ads',
  files: [
    'src/tiktok-smart-plus-ads.ts',
    [
      'tests/tiktok-smart-plus-ads.test.mjs',
      'tests/tiktok-smart-plus-lead-ads.test.mjs',
      'tests/tiktok-smart-plus-enable-children.test.mjs',
      'tests/tiktok-serving-parent-children.test.mjs',
      'tests/tiktok-smart-plus-reconcile.test.mjs',
      'tests/tiktok-smart-plus-push.test.mjs',
      'tests/tiktok-smart-plus-end-cards.test.mjs',
      'tests/tiktok-smart-plus-lead-destinations.test.mjs',
      'tests/smartplus-app-rest.test.mjs',
      'tests/smartplus-catalog.test.mjs',
      'tests/smartplus-catalog-service.test.mjs',
      'tests/smartplus-catalog-rest.test.mjs',
      'tests/smartplus-catalog-3a.test.mjs',
      'tests/smartplus-catalog-4.test.mjs',
      'tests/smartplus-catalog-3b.test.mjs',
      'tests/tiktok-smart-plus-custom-identity.test.mjs',
      'tests/tiktok-smart-plus-addons.test.mjs',
      'tests/tiktok-smart-plus-tracking-urls.test.mjs',
    ],
  ],
  kind: tiktokSmartPlusAdKind,
  // The campaign of an ad group that a custom product page is judged against (r25-tracking-gaps item 4).
  followUps: (plan, read, data) => tiktokSmartPlusAdFollowUps(plan, read, data),
  assert: (plan, gateway) => {
    assertNoMethodOverride(plan);
    gateway();
    assertTiktokSmartPlusAd(plan, object(plan.body));
  },
  snapshots: (plan, stateRead) =>
    tiktokSmartPlusAdReads(plan).map(r => {
      const read = stateRead(r.path, r.query);
      read.action = r.action;
      // The library reads and the identity of an upload keep what they compare, never the signed links (r25-m4b-smartpush); so does the
      // end card read (r25-m4b-endcards).
      if (r.push) (read as Marked).tiktokPush = r.push;
      if (r.endCards) (read as EndCardMarked).tiktokEndCards = true;
      if (r.addOn) (read as EndCardMarked).tiktokAddOn = true;
      // The ad group a Smart+ ad is created in is its PARENT (R2.5 M1, S3-5): metadata for the review's ordering and the
      // rotation harness; its state is the family's own projection.
      if (r.path === '/v1.3/smart_plus/adgroup/get/') read.stateRole = 'parent';
      return read;
    }),
  prerequisites: (plan, state) => tiktokSmartPlusAdPrerequisites(plan, state),
  // The catalog overview's counts reach the rules whole (a state read keeps what the volatile table drops, so the rule reads the count); the
  // hash drops them by name afterwards, so a count that moved, or a read that failed at execute, is never a changed state (review S1-1).
  snapshotValue: (plan, read, data) =>
    (read as {tiktokCatalogKit?: {role?: string}}).tiktokCatalogKit?.role === 'overview' ? data : undefined,
  // The pixel an Instant Form ad names, with whether the advertiser owns it, beside the review of the create (r25-m4-smartedits, T5; a shared
  // pixel is reported).
  impact: (plan, state) => {
    const pixel = tiktokAdPixel((plan.body as JsonObject).ad_configuration);
    return {
      ...tiktokSmartPlusAdImpact(plan, state),
      ...(pixel !== undefined ? {tracking_pixel: tiktokAdPixelImpact(pixel, state)} : {}),
    };
  },
  outcome: (plan, result) => {
    const d = responseData(result);
    return d.code === 0 && !!tiktokSmartPlusAdId(d);
  },
  // TikTok's 40118 on a create that uses end cards says what to ask TikTok (r25-m4b-endcards; any other refusal is returned as it is). A create
  // that uses none has no allowlist-gated feature of its own (it has no ad_material_id), and `withAllowlistHint` answers it as TikTok gave it.
  safeError: (e, plan) => leadSafeError(withAllowlistHint(e, plan), plan),
  safeOutcome: leadSafeOutcome,
  verification: (plan, result, before, verificationRead) =>
    tiktokSmartPlusAdVerification(plan, result).map(({kind, ...v}) => ({
      ...v,
      // The read-back is read as the kind of ad the request was for (the lead's review S2-1), never by the row's own ad texts.
      read: {...verificationRead(v.path, v.query), action: 'tiktok_smart_plus_ad_get', ...adKindMark(kind)},
    })),
});
