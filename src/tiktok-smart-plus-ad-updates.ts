import {assertNoMethodOverride, object} from './write-common.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {MirrorError} from './errors.js';
import {tiktokPortfolioGetPath, tiktokCtaPortfolioCheck} from './tiktok-cta-portfolios.js';
import {tiktokInstantFormRead, tiktokInstantFormCheck} from './tiktok-instant-forms.js';
import {
  tiktokAdPixel,
  tiktokAdPixelImpact,
  tiktokAdPixelListCheck,
  tiktokAdPixelPrerequisites,
  tiktokAdPixelRead,
  tiktokHeldPixel,
  tiktokPixelGroupKind,
  tiktokPixelEditable,
  tiktokPixelProbe,
  tiktokPixelVerified,
  tiktokPixelVerifiedNote,
  tiktokPixelProbeNote,
  tiktokPixelProbeObserved,
  tiktokQuotedId,
  tiktokRefuseEditedPixel,
  tiktokRestatedPixelMeaning,
  tiktokRestatesHeldPixel,
} from './tiktok-smart-plus-pixels.js';
import {
  changedKeyViolations,
  keyName,
  sameValue,
  checkConfigurationEdit,
  leftOut,
  omittedViolations,
  restateConfiguration,
} from './tiktok-smart-plus-restate.js';
import {isCatalogAd} from './tiktok-smart-plus-catalog.js';
import {impossibleRule, routeAlternative} from './violation-set.js';
import type {Alternative} from './violation-set.js';
import {
  tiktokSmartPlusAdGetPath,
  checkSparkCreatives,
  checkAdTexts,
  checkEndCards,
  checkLandingPage,
  assertInstantFormPages,
  assertDeeplinks,
  assertCustomProductPages,
  collect,
  refuse,
  assertUtmMatch,
  sparkReads,
  sparkPrerequisites,
  tiktokSmartPlusAdProjection,
  offlineSetsGroupCheck,
} from './tiktok-smart-plus-ads.js';
import type {Violation} from './tiktok-smart-plus-ads.js';
import {
  adKindMark,
  assetReads,
  creativeKey,
  creativeKind,
  darkPostMeaning,
  identityTypes,
  imagesOf,
  keptMaterials,
  listKind,
  musicOf,
  tiktokMaterialAllowlistNotice,
  videoOf,
  withAllowlistHint,
} from './tiktok-smart-plus-push.js';
import type {AssetRead, Marked, PushRead} from './tiktok-smart-plus-push.js';
import {checkEndCardState, endCardImpact, endCardProjection, endCardReads} from './tiktok-smart-plus-end-cards.js';
import type {EndCardMarked} from './tiktok-smart-plus-end-cards.js';
import {
  allowlistExtras,
  checkAddOnState,
  checkAddOns,
  checkCtaList,
  checkDisclaimer,
  checkPlayables,
  extrasImpact,
  isCustomIdentityAd,
  addOnCards,
  tiktokCustomIdentityEditNote,
} from './tiktok-smart-plus-creative-extras.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {defineFamily} from './family-kit.js';

/**
 * Edits of Upgraded Smart+ Spark Ads, per API for Business v1.3 "Update an Upgraded Smart+ Ad" (checked 2026-09-26, and read again
 * 2026-11-21 by r25-m4b-smartpush): incremental, except that creative_list is replaced in full, so creatives left out are removed;
 * ad_material_id is allowlist-only and makes TikTok ignore creative_info; TRANSLATE_AND_DUB cannot change after creation. Status
 * changes use the Smart+ status family.
 *
 * Since r25-m4b-smartpush (E12) an ad built from uploads (Spark Ads Push) is edited as an ad of posts is: its creatives (all uploads,
 * checked against the library), its ad texts (`ad_text_list`, 1 to 5; the page states no merge rule for the list, so the read-back says
 * what TikTok did with it) and its configuration, `dark_post_status` included. An edit keeps the ad's kind: an ad of uploads takes no
 * posts, and an ad of posts takes no ad texts.
 *
 * Since r25-m4b-smartcreative (E12) an ad under a custom identity (non-Spark: CUSTOMIZED_USER in its ad_configuration, uploads that name no identity)
 * is edited like an ad of uploads, with `call_to_action_list`, and any ad takes an add-on card, playables (allowlist-only), a disclaimer it does
 * not hold yet, and third-party tracking URLs and partners in its configuration (src/tiktok-smart-plus-creative-extras.ts).
 *
 * Since r25-m4b-endcards an edit may replace the end cards an ad holds (`end_card_list`, read 2026-11-22: "You can only use this field to
 * update existing end cards in your ads"), so an ad that holds none is refused with that sentence and is created with its end cards instead.
 * The page says nothing of whether the list is merged or replaced: AMCP sends the whole list the caller names, and the read-back, compared as
 * a set of IDs, shows what TikTok did.
 */
export const tiktokSmartPlusAdUpdatePath = '/v1.3/smart_plus/ad/update/';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const emoji = /\p{Extended_Pictographic}/u;
const width = (s: string) => [...s].reduce((n, c) => n + (/[぀-ヿ㐀-鿿豈-﫿가-힯]/.test(c) ? 2 : 1), 0);
// `ad_configuration_patch` (r25-m4-smartedits, QUESTIONS L4 (a)) is no key of TikTok's request: AMCP merges it into the ad's current
// configuration at review and hands the whole configuration back, so it never reaches TikTok.
const editable = [
  'ad_name',
  'creative_list',
  'ad_text_list',
  // r25-m4b-endcards: "Update an Upgraded Smart+ Ad" (read 2026-11-22) takes `end_card_list` ("You can only use this field to update
  // existing end cards in your ads"): it replaces the end cards an ad holds (src/tiktok-smart-plus-end-cards.ts).
  'end_card_list',
  // r25-m4b-smartcreative (E12, A6, A10; "Update an Upgraded Smart+ Ad", read 2026-12-06): the standard CTA list of a non-Spark ad, its add-on card,
  // its playables (allowlist-only) and a disclaimer an ad does not hold yet (src/tiktok-smart-plus-creative-extras.ts).
  'call_to_action_list',
  'interactive_add_on_list',
  'playable_list',
  'disclaimer',
  'landing_page_url_list',
  // r25-m4b-smartlead (E12): the Instant Form of an Instant Form lead ad. "Update an Upgraded Smart+ Ad" (read 2026-11-29) takes `page_list`
  // ({page_id}, size range 0-3: AMCP sends exactly one), and the form is read published as at create.
  'page_list',
  'ad_configuration',
  'ad_configuration_patch',
  // r25-tracking-gaps item 4 (update-an-upgraded-smart-ad, read 2026-12-03): the deeplink and the iOS custom product page of an app ad.
  'deeplink_list',
  'custom_product_page_list',
];
const content = [
  'creative_list',
  'ad_text_list',
  'end_card_list',
  'call_to_action_list',
  'interactive_add_on_list',
  'playable_list',
  'disclaimer',
  'landing_page_url_list',
  'page_list',
  'ad_configuration',
  'ad_configuration_patch',
  'deeplink_list',
  'custom_product_page_list',
];

export const tiktokSmartPlusAdUpdateKind = (p: CompiledRequest) =>
  p.gateway === 'tiktok_native_action' && p.method === 'POST' && p.path === tiktokSmartPlusAdUpdatePath;

function invalid(field: string, message: string): never {
  throw new MirrorError('INVALID_TIKTOK_SMART_PLUS_AD', message, {field});
}
/**
 * A rule that no argument of this call can meet, with where it can be done instead (r25-restate-first; src/violation-set.ts). Alternatives name
 * another route of AMCP with its next call, or say plainly that the provider's API has none; a provider's page is named only where one is documented.
 */
function impossible(field: string, message: string, alternatives: Alternative[]): never {
  return impossibleRule('INVALID_TIKTOK_SMART_PLUS_AD', field, message, alternatives);
}
/** The alternative of an ad that cannot be changed as asked: a new Smart+ ad in the same ad group, opened with `inspect`. */
const createAnother = (plan: CompiledRequest, row: JsonObject, why: string): Alternative[] => [
  routeAlternative(
    plan,
    'tiktok_smart_plus_ad_create',
    numeric(String(row.adgroup_id)) ? {adgroup_id: String(row.adgroup_id)} : {},
    why + ' (a new ad in the same ad group, tiktok_smart_plus_ad_create).',
  ),
];
/** Where an ad whose edit is outside this contract can still be changed: its name, which needs no state rule. */
const nameOnly: Alternative = {
  kind: 'not_qualified',
  text: 'Under this contract only the name of such an ad is edited: send ad_name alone.',
};
/**
 * Validates the request before review; nothing here reads or contacts TikTok. Every independent rule is run, and an edit that
 * breaks several is refused once with all of them, as a create is (`refuse` in src/tiktok-smart-plus-ads.ts; r25-field-tiktok, #6).
 */
export function assertTiktokSmartPlusAdUpdate(plan: CompiledRequest, body: JsonObject): void {
  const found: Violation[] = [];
  for (const extra of Object.keys(body).filter(k => !['advertiser_id', 'smart_plus_ad_id', ...editable].includes(k)))
    collect(found, () =>
      invalid(
        extra,
        '"' +
          extra +
          '" is outside the qualified Smart+ Spark Ad edit contract' +
          (extra === 'operation_status' ? '; pause or enable the ad through the Smart+ status family.' : '.'),
      ),
    );
  collect(found, () => {
    if (body.advertiser_id !== undefined && String(body.advertiser_id) !== plan.accountId)
      invalid('advertiser_id', 'advertiser_id must equal the selected advertiser.');
  });
  collect(found, () => {
    if (!numeric(body.smart_plus_ad_id))
      invalid('smart_plus_ad_id', 'smart_plus_ad_id must be the numeric ID of an Upgraded Smart+ ad.');
  });
  collect(found, () => {
    if (!editable.some(k => body[k] !== undefined))
      invalid(
        'ad_name',
        'Send at least one of ad_name, creative_list, ad_text_list, end_card_list, call_to_action_list, interactive_add_on_list, playable_list, disclaimer, landing_page_url_list, page_list and ad_configuration.',
      );
  });
  collect(found, () => {
    if (
      body.ad_name !== undefined &&
      (typeof body.ad_name !== 'string' ||
        !body.ad_name.trim() ||
        width(body.ad_name) > 512 ||
        emoji.test(body.ad_name))
    )
      invalid(
        'ad_name',
        'ad_name must be nonempty, at most 512 characters (Chinese and Japanese count twice) and without emoji.',
      );
  });
  // 'defer': a creative that names no identity belongs to an ad under a custom identity, which the ad's own read decides (prerequisites).
  const kind =
    body.creative_list !== undefined ? checkSparkCreatives(body.creative_list, found, true, 'defer') : undefined;
  // r25-m4b-smartcreative (A6, A10): the shape of the extra lists; which ad may carry them is the prerequisites'.
  if (body.call_to_action_list !== undefined) checkCtaList(body.call_to_action_list, found, collect, invalid);
  if (body.interactive_add_on_list !== undefined)
    checkAddOns(body.interactive_add_on_list, body.end_card_list, found, collect, invalid);
  if (body.playable_list !== undefined) checkPlayables(body.playable_list, found, collect, invalid);
  if (body.disclaimer !== undefined) checkDisclaimer(body.disclaimer, found, collect, invalid);
  // The ad texts of an upload; an ad of posts uses the post's own (r25-m4b-smartpush, A5). Which kind the ad is, when no creatives are
  // sent, is the prerequisites': the ad is read there.
  if (body.ad_text_list !== undefined) {
    if (kind === 'pull')
      collect(found, () =>
        invalid(
          'ad_text_list',
          '"ad_text_list" is outside the qualified Smart+ Spark Ad edit contract; Spark Ads from existing posts use the post text.',
        ),
      );
    else checkAdTexts(body.ad_text_list, kind, found, false);
  }
  if (body.end_card_list !== undefined) checkEndCards(body.end_card_list, found);
  if (body.deeplink_list !== undefined) collect(found, () => assertDeeplinks(body.deeplink_list));
  if (body.custom_product_page_list !== undefined)
    collect(found, () => assertCustomProductPages(body.custom_product_page_list));
  // The profile choice is a Push's: an edit that names posts takes ON only, and one that names no creatives leaves it to the ad it edits.
  const darkPost = kind === 'pull' ? 'on' : 'any';
  const url =
    body.landing_page_url_list !== undefined ? checkLandingPage(body.landing_page_url_list, found) : undefined;
  if (body.page_list !== undefined) {
    collect(found, () => assertInstantFormPages(body.page_list));
    if (body.landing_page_url_list !== undefined)
      collect(found, () =>
        invalid('landing_page_url_list', 'An edit names an Instant Form in page_list or a landing page, not both.'),
      );
  }
  if (body.ad_configuration !== undefined)
    checkEdit(body.ad_configuration, url, found, false, darkPost, plan.readRestated === true);
  if (body.ad_configuration_patch !== undefined) {
    collect(found, () => {
      if (body.ad_configuration !== undefined)
        invalid(
          'ad_configuration_patch',
          'Send ad_configuration_patch or ad_configuration, not both: AMCP merges the patch into the ad’s current ad_configuration and hands the whole configuration back.',
        );
    });
    checkEdit(body.ad_configuration_patch, undefined, found, true, darkPost);
  }
  refuse(found);
}
/**
 * The shape of the configuration an edit sends: every key the update page lists, none required, because what the caller leaves out is restated from
 * the ad's read (r25-restate-verbatim; src/tiktok-smart-plus-restate.ts). The UTM parameters still repeat the landing page the edit names.
 */
function checkEdit(
  ac: unknown,
  url: string | undefined,
  found: Violation[],
  patch: boolean,
  darkPost: 'on' | 'any',
  restated = false,
): void {
  const shape: Violation[] = [];
  checkConfigurationEdit(ac, shape, {patch, darkPost, restated});
  found.push(...shape);
  if (url !== undefined && obj(ac) && ac.utm_params !== undefined && !shape.some(v => v.field.endsWith('.utm_params')))
    collect(found, () => assertUtmMatch(ac.utm_params, url));
}

/** The configuration an edit names: the whole one, or the patch of it. The CTA portfolio and the pixel it names are read either way. */
const namedConfiguration = (b: JsonObject): JsonObject | undefined =>
  obj(b.ad_configuration) ? b.ad_configuration : obj(b.ad_configuration_patch) ? b.ad_configuration_patch : undefined;

type Read = {path: string; query: JsonObject; action: string; push?: PushRead; endCards?: true; addOn?: true};
export function tiktokSmartPlusAdUpdateReads(plan: CompiledRequest): Read[] {
  const b = plan.body as JsonObject,
    id = plan.accountId;
  const reads: Read[] = [
    {
      path: tiktokSmartPlusAdGetPath,
      query: {advertiser_id: id, filtering: {smart_plus_ad_ids: [b.smart_plus_ad_id]}, page_size: 100},
      action: 'tiktok_smart_plus_ad_get',
    },
  ];
  // The creatives an edit sends are read as a create's are: each identity and post, and the library of each upload (r25-m4b-smartpush).
  // One kept by its ad_material_id is the ad's own and is not read again (A16).
  if (b.creative_list !== undefined)
    reads.push(...sparkReads(id, b.creative_list as JsonObject[]), ...(assetReads(id, b.creative_list) as AssetRead[]));
  // The end cards an edit names are read as a create's are, from the advertiser's own portfolio list (r25-m4b-endcards).
  // The add-on card of an edit is read in the same list (r25-m4b-smartcreative, A10).
  reads.push(
    ...endCardReads(id, b.end_card_list),
    ...endCardReads(id, addOnCards(b.interactive_add_on_list)).map(r => ({...r, addOn: true as const})),
  );
  // The Instant Form an edit names is read among the advertiser's published forms, as a create's is (r25-m4b-smartlead, E12).
  if (b.page_list !== undefined) reads.push(tiktokInstantFormRead(id));
  // The CTA portfolio the edit names (a patch names one only when it changes it), and the pixel list when it names a pixel (r25-m4-smartedits, T5);
  // the ad's ad group is read after the ad (`followUps`).
  const named = namedConfiguration(b);
  if (named && named.call_to_action_id !== undefined)
    reads.push({
      path: tiktokPortfolioGetPath,
      query: {advertiser_id: id, creative_portfolio_id: named.call_to_action_id},
      action: 'tiktok_creative_portfolio_get',
    });
  const pixel = tiktokAdPixel(named);
  if (pixel !== undefined) reads.push(tiktokAdPixelRead(id, pixel));
  return reads;
}
/**
 * What the review reads once it has the ad (r25-m4-smartedits). A read of this module's own ad only.
 * - The ad's ad group, when the configuration the edit ends with names a pixel (T5): its kind decides where an ad-level pixel is
 *   documented, and its own pixel is the one the ad's must match. It is the ad's PARENT, as for a create (src/tiktok-smart-plus-ads.ts).
 * - For a patch (S3-1 of the lead's review, probe P1), what the patch carries from the ad, because the whole edit it becomes judges both
 *   and a patch is not handed back that its own next call would refuse: the pixel list read of the pixel the ad holds, when the patch names
 *   none, and the CTA portfolio the ad holds, when the patch leaves the CTA.
 */
export function tiktokSmartPlusAdUpdateFollowUp(
  plan: CompiledRequest,
  read: CompiledRequest,
  data: unknown,
): CompiledRequest[] {
  const b = plan.body as JsonObject,
    filtering = read.query?.filtering as JsonObject | undefined;
  // A custom product page is judged against the campaign of the ad's ad group, read after the ad group (r25-tracking-gaps item 4).
  // The pixel of an app catalog ad is judged against its campaign too (r25-smartplus-catalog-4, item 2): an app online-to-offline or app travel ad group is an app promotion
  // one, Sales to an app is not, and only the campaign row tells them apart (`tiktokPixelGroupKind(group, campaign)`, as the create does).
  if (tiktokSmartPlusAdUpdateKind(plan) && read.path === '/v1.3/smart_plus/adgroup/get/') {
    const g = (obj(data) && obj(data.data) && Array.isArray(data.data.list) ? data.data.list : []).find(
      (r: JsonObject) => Object.hasOwn(r ?? {}, 'promotion_type'),
    ) as JsonObject | undefined;
    const appCatalog =
      !!g &&
      ['APP_ANDROID', 'APP_IOS'].includes(String(g.promotion_type)) &&
      catalogGroup(g) &&
      !!namedConfiguration(b);
    if (b.custom_product_page_list === undefined && !appCatalog) return [];
    return g && numeric(String(g.campaign_id))
      ? [
          {
            ...read,
            path: '/v1.3/smart_plus/campaign/get/',
            action: 'tiktok_smart_plus_campaign_get',
            query: {advertiser_id: plan.accountId, filtering: {campaign_ids: [String(g.campaign_id)]}, page_size: 100},
          },
        ]
      : [];
  }
  if (
    !tiktokSmartPlusAdUpdateKind(plan) ||
    read.path !== tiktokSmartPlusAdGetPath ||
    !Array.isArray(filtering?.smart_plus_ad_ids)
  )
    return [];
  const row = (obj(data) && obj(data.data) && Array.isArray(data.data.list) ? data.data.list : []).find(
    (r: JsonObject) => String(r?.smart_plus_ad_id) === b.smart_plus_ad_id,
  ) as JsonObject | undefined;
  // An edit that names a configuration, whole or a patch of it, ends with what the ad holds for every key it leaves out (r25-restate-verbatim:
  // the whole configuration is restated from the read as the patch always was), so the CTA portfolio and the pixel the ad holds are read for it.
  const patch = namedConfiguration(b),
    held = obj(row?.ad_configuration) ? row.ad_configuration : undefined,
    named = tiktokAdPixel(namedConfiguration(b)),
    reads: CompiledRequest[] = [];
  const cta =
    held?.call_to_action_id === undefined || held.call_to_action_id === null ? '' : String(held.call_to_action_id);
  if (patch && patch.call_to_action_id === undefined && numeric(cta))
    reads.push({
      ...read,
      path: tiktokPortfolioGetPath,
      query: {advertiser_id: plan.accountId, creative_portfolio_id: cta},
      action: 'tiktok_creative_portfolio_get',
    });
  // The pixel the edit ends with: the one it names, or, for a patch that names none, the one the ad holds.
  const patchNamesPixel = obj(patch?.tracking_info) && patch.tracking_info.tracking_pixel_id !== undefined,
    kept = patch && !patchNamesPixel ? tiktokHeldPixel(held) : undefined,
    pixel = named ?? (numeric(kept) ? kept : undefined);
  const cpp = b.custom_product_page_list !== undefined,
    // The offline event sets are valid on an app promotion ad group only, so the ad's ad group is read when the edit names them (r25-tiktok-offline-edit).
    offline = obj(patch?.tracking_info) && patch.tracking_info.tracking_offline_event_set_ids !== undefined;
  if (pixel === undefined && !cpp && !offline) return reads;
  if (pixel !== undefined && named === undefined) reads.push({...read, ...tiktokAdPixelRead(plan.accountId, pixel)});
  const group = String(row?.adgroup_id);
  if (numeric(group))
    reads.push({
      ...read,
      path: '/v1.3/smart_plus/adgroup/get/',
      query: {advertiser_id: plan.accountId, filtering: {adgroup_ids: [group]}, page_size: 100},
      action: 'tiktok_smart_plus_adgroup_get',
      stateRole: 'parent',
    });
  return reads;
}
/** The name TikTok gives a carousel the request names none for ("Image carousel X", "Update an Upgraded Smart+ Ad"): no one's choice. */
const automaticName = /^Image carousel \d+$/;
/**
 * A carousel's own name is not lost by an edit (r25-m4b-smartpush; "Update an Upgraded Smart+ Ad", read 2026-11-21): "the system overwrites
 * your custom name with an auto-generated one" when a restated carousel names none, so a carousel the ad has under a custom name of its own
 * must restate it, in `material_name` (an empty one accepts TikTok's). The name is not repeated in the refusal: it is TikTok's data.
 */
function carouselNames(row: JsonObject, list: JsonObject[]): void {
  const held = new Map(
    postsOf(row)
      .filter(ci => creativeKind(ci) === 'carousel' || (videoOf(ci) === undefined && imagesOf(ci).length > 0))
      .map(ci => [creativeKey(ci, true), typeof ci.material_name === 'string' ? ci.material_name : ''] as const),
  );
  list.forEach((c, n) => {
    const ci = c.creative_info;
    // A creative kept by its ad_material_id keeps its name with it (A16).
    if (!obj(ci) || creativeKind(ci) !== 'carousel') return;
    const name = held.get(creativeKey(ci));
    if (name && !automaticName.test(name) && ci.material_name === undefined)
      invalid(
        'creative_list[' + n + '].creative_info.material_name',
        'A carousel of this ad has a custom name, which TikTok replaces with an automatic one when a restated carousel names none: restate it in material_name (an empty material_name accepts TikTok’s).',
      );
  });
}
const adOf = (plan: CompiledRequest, values: unknown[]) =>
  values
    .flatMap(v => (obj(v) && obj(v.data) && Array.isArray(v.data.list) ? v.data.list : []))
    .find((r: JsonObject) => String(r?.smart_plus_ad_id) === (plan.body as JsonObject).smart_plus_ad_id) as
    JsonObject | undefined;
const postsOf = (row: JsonObject) =>
  (Array.isArray(row.creative_list) ? row.creative_list : []).map((c: JsonObject) =>
    obj(c) && obj(c.creative_info) ? c.creative_info : {},
  ) as JsonObject[];
/** The creatives an ad holds by their material IDs, as its read returns them (A16): what an update may keep by naming the ID. */
const materialsOf = (row: JsonObject): Map<string, JsonObject> =>
  new Map(
    (Array.isArray(row.creative_list) ? row.creative_list : [])
      .filter(
        (c: JsonObject) =>
          obj(c) &&
          obj(c.creative_info) &&
          c.ad_material_id !== undefined &&
          c.ad_material_id !== null &&
          c.ad_material_id !== '',
      )
      .map((c: JsonObject) => [String(c.ad_material_id), c.creative_info as JsonObject] as const),
  );
const landingPagesOf = (row: JsonObject) => (Array.isArray(row.landing_page_url_list) ? row.landing_page_url_list : []);
/**
 * What an ad's creatives are, as its read shows them (r25-m4b-smartpush): posts of an account or an authorized creator (Spark Ads Pull),
 * or uploads published under a TikTok account (Spark Ads Push: TT_USER or BC_AUTH_TT); undefined for anything else, a custom identity's
 * ad included. The creatives say which: a post names a post and no upload (Spark Ads Pull, as "Create an Upgraded Smart+ Ad" shows its
 * response), an upload names a video or images and no post (Spark Ads Push). The ad texts, which an ad of uploads has and a request for an ad
 * of posts sends none of ("Upgraded Smart+ ad creative combinations by identity and ad type"), are only the tie-break for a creative that
 * carries both kinds of keys, as a read does that also carries the post TikTok generated for an upload: no page says what a read of an ad of
 * posts returns in `ad_text_list`, so a text there is no reason to take an ad of posts for anything else (the lead's review S2-1).
 */
const creativesOf = (row: JsonObject): 'pull' | 'push' | undefined => {
  const infos = postsOf(row);
  if (!infos.length) return undefined;
  const hasUpload = (ci: JsonObject) => videoOf(ci) !== undefined || imagesOf(ci).length > 0,
    uploads = (ci: JsonObject) => hasUpload(ci) && identityTypes.video.includes(ci.identity_type),
    posts = (ci: JsonObject) =>
      typeof ci.tiktok_item_id === 'string' &&
      ci.tiktok_item_id !== '' &&
      identityTypes.pull.includes(ci.identity_type),
    // An upload that names no post: its read has no post ID, or an empty one.
    noPost = (ci: JsonObject) =>
      ci.tiktok_item_id === undefined || ci.tiktok_item_id === null || ci.tiktok_item_id === '';
  // A non-Spark ad under a custom identity (r25-m4b-smartcreative, A4/E12): its creatives are uploads that name no post; the identity is the
  // ad's, in its configuration, so the creatives need no identity of their own.
  if (isCustomIdentityAd(row)) return infos.every(ci => hasUpload(ci) && noPost(ci)) ? 'push' : undefined;
  if (infos.every(ci => posts(ci) && !hasUpload(ci))) return 'pull';
  if (infos.every(ci => uploads(ci) && noPost(ci))) return 'push';
  // A creative with both kinds of keys: the ad texts decide, which only an ad of uploads has.
  if (Array.isArray(row.ad_text_list) && row.ad_text_list.length) return infos.every(uploads) ? 'push' : undefined;
  return infos.every(posts) ? 'pull' : undefined;
};
/**
 * An ad this contract edits beyond its name: Spark creatives and a CTA portfolio, as the create contract makes them (posts, or uploads
 * since r25-m4b-smartpush), and one destination: one landing page (a website ad), or, since r25-m4-smartedits (T5), one Instant Form and
 * no landing page (a lead ad: its read carries `page_list`, and a landing page list that is empty or absent). Before that, every ad
 * had to have a landing page, which an Instant Form ad has none of, so only its name could be edited.
 */
const sparkAd = (row: JsonObject): {dest: 'website' | 'form'; kind: 'pull' | 'push'; custom: boolean} | undefined => {
  const kind = creativesOf(row),
    custom = isCustomIdentityAd(row);
  // A custom identity ad may take its calls to action as a list (A6) or as TikTok's dynamic choice, so it need not name a portfolio.
  if (!(kind && obj(row.ad_configuration) && (custom || !!row.ad_configuration.call_to_action_id))) return undefined;
  const pages = landingPagesOf(row),
    forms = Array.isArray(row.page_list) ? row.page_list : [];
  if (pages.length === 1) return {dest: 'website', kind, custom};
  return pages.length === 0 && forms.length === 1 && obj(forms[0]) && numeric(String(forms[0].page_id))
    ? {dest: 'form', kind, custom}
    : undefined;
};
/**
 * An ad with catalog creatives (r25-smartplus-catalog-4, item 1): its read shows catalog_creative_toggle true, a catalog (product_specific_type ALL, PRODUCT_SET or
 * CUSTOMIZED_PRODUCTS), a CATALOG_CAROUSEL creative and a CTA portfolio, with one landing page or one Instant Form like any ad this contract edits. Its creative_list
 * is the catalog's, so it is never read as posts or uploads (`creativesOf`); a read that does not show all of this is not one (never guessed), and only its name is edited.
 */
const catalogCreativeAd = (row: JsonObject): {dest: 'website' | 'form'; kind: 'pull'; custom: false} | undefined => {
  const ac = row.ad_configuration;
  if (!(
    obj(ac) &&
    ac.catalog_creative_toggle === true &&
    isCatalogAd(ac) &&
    !!ac.call_to_action_id &&
    postsOf(row).some(ci => ci.ad_format === 'CATALOG_CAROUSEL')
  ))
    return undefined;
  const pages = landingPagesOf(row),
    forms = Array.isArray(row.page_list) ? row.page_list : [];
  if (pages.length === 1) return {dest: 'website', kind: 'pull', custom: false};
  return pages.length === 0 && forms.length === 1 && obj(forms[0]) && numeric(String(forms[0].page_id))
    ? {dest: 'form', kind: 'pull', custom: false}
    : undefined;
};
/** The ad group row an ad's pixel is judged against: the row among the review's reads that carries a group's kind (an ad row has none). */
const groupRowOf = (row: JsonObject, values: unknown[]): {id: string; group?: JsonObject} => {
  const id = String(row.adgroup_id);
  return {
    id,
    group: numeric(id)
      ? (values
          .flatMap(v => (obj(v) && obj(v.data) && Array.isArray(v.data.list) ? v.data.list : []))
          .find((r: JsonObject) => String(r?.adgroup_id) === id && Object.hasOwn(r, 'promotion_type')) as
          JsonObject | undefined)
      : undefined,
  };
};
/**
 * The probe of M4 LV-20 (b) (r25-m4-smartedits, QUESTIONS L19) is gone (r25-field3-livefix, item 4): it sent an edit of a website ad's pixel as an
 * experiment, and the live check showed that TikTok accepts `ad_configuration.tracking_info.tracking_pixel_id` on a website Smart+ Spark ad and keeps
 * "0" (checked 2026-11-21; only the read-back caught it). An edit that names a pixel for a website ad is now refused before any request, with the
 * sentence of `tiktokRefuseEditedPixel` (src/tiktok-smart-plus-pixels.ts): TikTok applies an ad-level pixel only to Instant Form lead ads and app
 * promotion ads. An ad group of a catalog campaign keeps the refusal it had, which names the documented scenarios. A website ad that already holds
 * a pixel (one attached in TikTok's UI) stayed editable only if its pixel was restated, which this refusal also refused (S4-3 of the lead's review of
 * smartedits): so a pixel the ad holds, restated unchanged, is accepted since the fix round of this package (the lead's review S3-2 and decision), by a
 * whole configuration or a patch; any other pixel is refused with this sentence, and leaving the pixel out is refused by the guard below.
 *
 * r25-restate-first, item 4: the experiment is back for ONE case, a website ad whose ad group holds NO pixel (a click or traffic goal; the owner set
 * the pixel of two Traffic ads in Ads Manager, and no page of TikTok names the scenario either way). The edit is sent once as a declared probe: the
 * review says the pages name no such scenario (`tiktokPixelProbeNote`), only `tracking_info.tracking_pixel_id` is judged (src/tiktok-smart-plus-pixels.ts,
 * `tiktokPixelProbe`), and the read-back decides: a pixel read back as "0" is a mismatch, reported plainly as an API limit with the Ads Manager
 * alternative (`tiktokPixelProbeObserved`), and nothing is retried. A website ad whose ad group holds a pixel keeps the refusal, now with its
 * alternatives. Since r25-restate-verbatim the ad's other settings are restated from its read (`restateConfiguration`), so only a setting the update
 * page does not list still refuses the edit, and says so in its first answer beside the pixel rule.
 */
const catalogGroup = (group: JsonObject): boolean =>
  group.catalog_id !== undefined && group.catalog_id !== null && !['', '0'].includes(String(group.catalog_id));
/**
 * T5 (r25-m4-smartedits): the pixel of an ad's new `ad_configuration`, at review and again before execution.
 * - A restated configuration never clears the pixel the ad holds. TikTok documents an update as incremental ("Update an Upgraded
 *   Smart+ Ad", read 2026-11-20) and says nothing of whether the keys of `ad_configuration` are merged or replaced, so a
 *   configuration that leaves `tracking_info` out, or names no pixel in it, is refused when the ad has one, as one that leaves out
 *   `utm_params` is. An ad that reads "0" has none, and may restate its configuration freely.
 * - A pixel the edit names is judged against the ad's ad group (read after the ad): the Instant Form lead group AMCP creates is the
 *   documented scenario; any other group is refused, naming the scenarios (src/tiktok-smart-plus-pixels.ts).
 * A patch is judged as the whole configuration it is merged into (S3-1 of the lead's review): it carries the pixel the ad holds, and the
 * review reads that pixel's list entry and the ad's ad group as it does for a pixel an edit names (`tiktokSmartPlusAdUpdateFollowUp`).
 */
function pixelPrerequisites(
  plan: CompiledRequest,
  row: JsonObject,
  config: JsonObject,
  values: unknown[],
  ad: unknown,
  found: Violation[],
): void {
  const held = tiktokHeldPixel(row.ad_configuration),
    pixel = tiktokAdPixel(config);
  if (held !== undefined && pixel === undefined) {
    collect(found, () => {
      if (!obj(config.tracking_info))
        invalid(
          'ad_configuration.tracking_info',
          'Restate tracking_info: ad ' + ad + ' has a tracking pixel, and a new ad_configuration could clear it.',
        );
      invalid(
        'ad_configuration.tracking_info',
        'Ad ' +
          ad +
          ' has ' +
          (tiktokQuotedId(held, '') ? 'tracking pixel ' + held : 'a tracking pixel') +
          ', and this tracking_info would clear it: name a pixel in tracking_pixel_id (removing a pixel is not qualified).',
      );
    });
  }
  if (pixel === undefined) return;
  const {id: groupId, group} = groupRowOf(row, values);
  if (!group)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'The ad group of Smart+ ad ' + ad + ' was not returned for the selected advertiser.',
      {smart_plus_ad_id: ad},
    );
  // The pixel a website ad already holds, restated unchanged, is no edit of its pixel: its configuration stays editable, the pixel list is still checked, and the
  // ad group's pixel is not asked (the ad's is not its ad group's). Any other pixel keeps the refusal below (the lead's review S3-2).
  if (tiktokRestatesHeldPixel(pixel, held, group)) {
    collect(found, () => tiktokAdPixelListCheck(pixel, values));
    return;
  }
  // An app catalog ad group admits the pixel in an app promotion campaign (online-to-offline, travel) and not under Sales to an app; the campaign row tells them
  // apart, read after the ad group (`tiktokSmartPlusAdUpdateFollowUp`; r25-smartplus-catalog-4, item 2), and a campaign that was not read stands alone.
  const campaign = values
    .flatMap(v => (obj(v) && obj(v.data) && Array.isArray(v.data.list) ? v.data.list : []))
    .find(
      (r: JsonObject) =>
        String(r?.campaign_id) === String(group.campaign_id) &&
        r?.objective_type !== undefined &&
        !Object.hasOwn(r, 'adgroup_id'),
    ) as JsonObject | undefined;
  if (!campaign && ['APP_ANDROID', 'APP_IOS'].includes(String(group.promotion_type)) && catalogGroup(group))
    throw new MirrorError('STATE_READ_FAILED', 'The campaign of ad group ' + groupId + ' was not read.', {
      adgroup_id: groupId,
    });
  const kind = tiktokPixelGroupKind(group, campaign);
  // A website ad whose ad group holds no pixel is the declared probe (r25-restate-first, item 4): it is judged by the pixel list alone, and
  // the review and the read-back say what it is. A website ad whose ad group holds a pixel (a CONVERT goal), or a catalog one, stays refused.
  if (tiktokPixelEditable(group)) {
    collect(found, () => tiktokAdPixelListCheck(pixel, values));
    return;
  }
  if (kind !== 'instant_form') {
    collect(found, () =>
      tiktokRefuseEditedPixel(kind === 'website' && catalogGroup(group) ? 'other' : kind, plan, group),
    );
    return;
  }
  collect(found, () => tiktokAdPixelPrerequisites(pixel, group, groupId, values));
}
/**
 * What the checks of an `ad_configuration` an edit sends hold, whether it is the whole configuration or the one a patch was merged
 * into: the CTA portfolio, the membership of TRANSLATE_AND_DUB, the UTM parameters of an Instant Form ad, the settings the ad ends without that
 * its read does not return, and the pixel. The configuration is the one the edit ends with: the caller's keys and the ad's other settings
 * restated from its read (`restateConfiguration`), so no check is skipped for a key the caller leaves out (S3-1 of the lead's review of
 * r25-m4-smartedits, and since r25-restate-verbatim for a whole configuration too). The settings the read holds that AMCP cannot send back
 * (a key the update page does not list) are the violations of `restateConfiguration`, listed first beside the rest.
 */
function configurationPrerequisites(
  plan: CompiledRequest,
  row: JsonObject,
  config: JsonObject,
  values: unknown[],
  ad: unknown,
  spark: {dest: 'website' | 'form'; kind: 'pull' | 'push'; custom: boolean},
  found: Violation[],
): void {
  const current = row.ad_configuration as JsonObject,
    push = spark.kind === 'push';
  // r25-m4b-smartpush: the posts of an ad of uploads are on the identity's profile only with OFF, which "Update an Upgraded Smart+ Ad"
  // gives for Spark Ads Push alone. An OFF the ad holds is restated from its read, so only a caller's OFF on an ad of posts is refused here.
  collect(found, () => {
    if (!push && config.dark_post_status === 'OFF')
      invalid(
        'ad_configuration.dark_post_status',
        'Set dark_post_status to ON or leave it out: ON is its default, and OFF is valid only for an ad built from uploads (Spark Ads Push).',
      );
  });
  // An ad under a custom identity takes no profile choice: a dark_post_status that differs from what its read holds is refused (A4).
  collect(found, () => {
    if (
      spark.custom &&
      config.dark_post_status !== undefined &&
      !sameValue(current.dark_post_status, config.dark_post_status)
    )
      invalid(
        'ad_configuration.dark_post_status',
        'dark_post_status is valid only for Spark Ads Push; an ad under a custom identity takes none.',
      );
  });
  // A custom identity ad may name no portfolio (its calls to action are a list, or TikTok's dynamic choice).
  if (config.call_to_action_id !== undefined || !spark.custom)
    collect(found, () =>
      tiktokCtaPortfolioCheck(config.call_to_action_id as string, values, 'ad_configuration.call_to_action_id'),
    );
  // Whether the ad has TRANSLATE_AND_DUB is known only when its read returns the list (finding 4: no guess about a list the read omits).
  const had =
      Array.isArray(current.creative_auto_enhancement_strategy_list) &&
      current.creative_auto_enhancement_strategy_list.includes('TRANSLATE_AND_DUB'),
    wants = (
      Array.isArray(config.creative_auto_enhancement_strategy_list)
        ? config.creative_auto_enhancement_strategy_list
        : []
    ).includes('TRANSLATE_AND_DUB');
  if (Array.isArray(current.creative_auto_enhancement_strategy_list) && had !== wants)
    collect(found, () =>
      impossible(
        'ad_configuration.creative_auto_enhancement_strategy_list',
        'TRANSLATE_AND_DUB cannot be added or removed after creation; ad ' +
          ad +
          ' ' +
          (had ? 'includes' : 'excludes') +
          ' it.',
        [
          ...createAnother(plan, row, 'A new ad created with the setting as wanted has it from the start.'),
          {
            kind: 'api_limit',
            text: 'API limit: TikTok does not change TRANSLATE_AND_DUB on an ad after it is created.',
          },
        ],
      ),
    );
  // The UTM parameters of an ad are restated from its read; only ones the caller names are refused on an Instant Form ad.
  collect(found, () => {
    // "Named" is judged by difference from the read: the UTM parameters the review restated are the ad's own.
    const named = namedConfiguration(plan.body as JsonObject);
    if (spark.dest === 'form' && named?.utm_params !== undefined && !sameValue(current.utm_params, named.utm_params))
      invalid(
        'ad_configuration.utm_params',
        'utm_params record landing page parameters; Instant Form ads have no landing page.',
      );
  });
  // Settings the read does not return are left out (`omittedKeysKept`); if TikTok did not keep them they would be named here (finding 4).
  found.push(...omittedViolations(config, ad));
  // A key that differs from the read is a change, and only what AMCP qualifies may change (review S1-1); one equal to the read is a restate.
  if (plan.readRestated !== true) found.push(...changedKeyViolations(current, config));
  pixelPrerequisites(plan, row, config, values, ad, found);
  // r25-tiktok-offline-edit (2026-12-07): a change of the offline event sets is judged against the ad's ad group by the create's own rule; the sets the ad
  // already holds, restated, are no change. That the advertiser has each set is the prerequisite lookup's (src/tiktok-offline-sets.ts), which reads what the edit sends.
  const sets = obj(config.tracking_info) ? config.tracking_info.tracking_offline_event_set_ids : undefined,
    held = obj(current.tracking_info) ? current.tracking_info.tracking_offline_event_set_ids : undefined;
  if (sets !== undefined && !sameValue(held, sets)) {
    const {id, group} = groupRowOf(row, values);
    if (!group)
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'The ad group of Smart+ ad ' + ad + ' was not returned for the selected advertiser.',
        {smart_plus_ad_id: ad},
      );
    collect(found, () => offlineSetsGroupCheck(config, id, group));
  }
}

/**
 * The ad_configuration patch (r25-m4-smartedits; QUESTIONS L4 (a), the lead 2026-11-20). TikTok documents "Update an Upgraded Smart+ Ad"
 * as incremental (read 2026-11-20) and says nothing of whether the keys of `ad_configuration` are merged or replaced, so AMCP sends
 * none of it partially: a patch is laid over the ad's current configuration here, at review, and the whole configuration goes back to
 * the caller in `details.fix`, to be sent as an ordinary edit (`handBack`). The merge is `mergedConfiguration`, below.
 */
/**
 * Since r25-restate-verbatim the merge is `restateConfiguration` (src/tiktok-smart-plus-restate.ts), the one rule for a patch and for a whole
 * configuration: every documented setting the read returns, at its read value, under the caller's keys. A setting the update page does not list
 * (`auto_add_rule`) is not sent, and a setting the read does not return is left out, never guessed (finding 4 of the plan).
 */
function mergedConfiguration(
  current: JsonObject,
  patch: JsonObject,
  ad: unknown,
  push: boolean,
  all: Violation[],
): JsonObject | undefined {
  const {config, violations} = restateConfiguration(current, patch, {ad, push});
  all.push(...violations);
  // The merged configuration is what the next call sends, so it must be one the contract accepts.
  const contract: Violation[] = [];
  checkConfigurationEdit(config, contract, {darkPost: push ? 'any' : 'on'});
  all.push(...contract);
  return violations.length || contract.length ? undefined : config;
}
/**
 * The configuration a whole `ad_configuration` edit ends with: the caller's keys and the ad's other settings restated from the review's read
 * (theme A). The review and the execute that repeats it compute it from the same body and the same read, so a stored plan, which already holds it,
 * restates to itself.
 */
function wholeConfiguration(
  plan: CompiledRequest,
  state: unknown[],
): {config: JsonObject; violations: Violation[]} | undefined {
  const b = plan.body as JsonObject,
    row = adOf(plan, state);
  if (!obj(b.ad_configuration) || !row || !obj(row.ad_configuration)) return undefined;
  return restateConfiguration(row.ad_configuration, b.ad_configuration, {
    ad: b.smart_plus_ad_id,
    push: creativesOf(row) === 'push',
  });
}
/**
 * At prepare, the request becomes the one that is sent: the caller's `ad_configuration` plus the ad's other settings at their read values
 * (src/tiktok-smart-plus-restate.ts), before the review is fingerprinted, so that what the person approves is what TikTok receives. The caller's
 * own arguments stay as it sent them (the body is replaced, not changed), and execute sends the frozen request.
 */
function fillFromRead(plan: CompiledRequest, state: unknown[], preparing: boolean): void {
  if (!preparing || !tiktokSmartPlusAdUpdateKind(plan)) return;
  delete plan.callerFeatures;
  delete plan.heldOfflineSets;
  const filled = wholeConfiguration(plan, state);
  if (filled) {
    // The sets the ad holds are not checked against the advertiser's list (src/tiktok-offline-sets.ts), only the ones this edit adds (r25-tiktok-offline-edit).
    const held = adOf(plan, state)?.ad_configuration as JsonObject | undefined,
      heldSets = obj(held?.tracking_info) ? held.tracking_info.tracking_offline_event_set_ids : undefined;
    plan.heldOfflineSets = Array.isArray(heldSets) ? heldSets.map(String) : [];
    // The allowlist-only features the caller named, before the fill adds the ad's own (a partner restated from the read is not the caller's).
    plan.callerFeatures = allowlistExtras(plan);
    plan.body = {...(plan.body as JsonObject), ad_configuration: filled.config};
    // Execute checks only the structure of what the review filled; the keys that differ from the read are judged again where the read is.
    plan.readRestated = true;
  }
}
/**
 * The answer to a patch that was merged: this family's refusal, with the whole configuration in `details.fix` and the call that prepares it
 * (`details.next_call`). `fix` is a list of `{path, value}`: JSON pointers into the PAYLOAD of this edit (`details.fix_base` says so), for a
 * caller that applies them itself: each sets the field it names, and a `null` value removes it. It is not recover_step's patch (S3-5 of the
 * lead's review), whose pointers start at a step's arguments (`/payload/...`), which names only fields the step already has, and whose `null`
 * sets the field to null (src/campaign-amendment.ts): a plan step is corrected with recover_step and `arguments` equal to the call's own
 * arguments, which `next_call` holds. The hook is given no connection, so the call is without a connection_id, as the route refusal of a
 * classic ad create is (src/tiktok-manual-ad-identities.ts), and none of the other options of the call (S4-6: `creative_edit_confirmed`, the
 * flags) is carried either; `next_call.meaning` says so. Nothing partial is ever sent, and nothing was sent: the second prepare is an
 * ordinary full edit.
 */
function handBack(plan: CompiledRequest, merged: JsonObject): never {
  const {advertiser_id: _advertiser, ad_configuration_patch: _patch, ...rest} = plan.body as JsonObject;
  void _advertiser;
  void _patch;
  throw new MirrorError(
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'AMCP merged ad_configuration_patch into the ad’s current ad_configuration and never sends part of a configuration. Send the merged ad_configuration (details.fix) as ad_configuration instead of the patch; details.next_call is that call. Nothing was sent.',
    {
      field: 'ad_configuration_patch',
      fix_base: 'payload',
      fix: [
        {path: '/ad_configuration', value: merged},
        {path: '/ad_configuration_patch', value: null},
      ],
      next_call: {
        tool: 'amcp_write',
        arguments: {
          action: 'prepare',
          gateway: plan.gateway,
          arguments: {
            action: 'tiktok_smart_plus_ad_update',
            account_id: plan.accountId,
            payload: {...rest, ad_configuration: merged},
          },
        },
        meaning:
          'The same edit with the merged ad_configuration in place of ad_configuration_patch, as an amcp_write prepare. It carries none of the options of this call: add its connection_id and any other it had (creative_edit_confirmed, for one). details.fix holds the same change as JSON pointers into this edit’s payload (details.fix_base is "payload": each sets the field it names, and a null value removes it), for a caller that applies it itself; it is not a recover_step patch, whose pointers start at a step’s arguments. For a plan step, send recover_step with arguments equal to next_call.arguments.arguments.',
      },
    },
  );
}
/** Checked against the state read before review and again before execution. */
/**
 * A custom product page is "valid only when ... objective_type is APP_PROMOTION, app_promotion_type is APP_RETARGETING, is_search_campaign is false;
 * at the ad group level an iOS app is specified" (update-an-upgraded-smart-ad, read 2026-12-03): the ad's ad group and its campaign decide.
 */
function customProductPagePrerequisite(row: JsonObject, values: unknown[]): void {
  const {id, group} = groupRowOf(row, values);
  if (!group)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'The ad group of Smart+ ad ' + String(row.smart_plus_ad_id) + ' was not returned.',
      {
        adgroup_id: id,
      },
    );
  const campaign = values
    .flatMap(v => (obj(v) && obj(v.data) && Array.isArray(v.data.list) ? v.data.list : []))
    .find(
      (r: JsonObject) =>
        String(r?.campaign_id) === String(group.campaign_id) &&
        r?.objective_type !== undefined &&
        !Object.hasOwn(r, 'adgroup_id'),
    ) as JsonObject | undefined;
  if (!campaign) throw new MirrorError('STATE_READ_FAILED', 'The campaign of ad group ' + id + ' was not read.');
  if (
    group.promotion_type !== 'APP_IOS' ||
    campaign.objective_type !== 'APP_PROMOTION' ||
    campaign.app_promotion_type !== 'APP_RETARGETING' ||
    campaign.is_search_campaign === true
  )
    invalid(
      'custom_product_page_list',
      'A custom product page is valid only for an iOS app ad group (APP_IOS) of an app retargeting campaign that is not a Search campaign; ad group ' +
        id +
        ' is not one.',
    );
}
export function tiktokSmartPlusAdUpdatePrerequisites(plan: CompiledRequest, values: unknown[]): void {
  if (!tiktokSmartPlusAdUpdateKind(plan)) return;
  const b = plan.body as JsonObject,
    row = adOf(plan, values),
    ad = b.smart_plus_ad_id;
  if (!row)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Smart+ ad ' + ad + ' was not returned for the selected advertiser.',
      {smart_plus_ad_id: ad},
    );
  // Every state rule is judged and the edit is refused once with all of them, the impossible ones first and each with where it can be done
  // instead (r25-restate-first, theme C and the A-note). What the read could not return (STATE_TARGET_MISMATCH, STATE_READ_FAILED) stands alone.
  const found: Violation[] = [];
  if (b.custom_product_page_list !== undefined) collect(found, () => customProductPagePrerequisite(row, values));
  if (row.operation_status === 'FROZEN')
    collect(found, () =>
      impossible('smart_plus_ad_id', 'Smart+ ad ' + ad + ' is terminated (FROZEN).', [
        ...createAnother(plan, row, 'A terminated ad is not edited.'),
      ]),
    );
  if (!content.some(k => b[k] !== undefined)) return refuse(found);
  // An ad with catalog creatives (catalog_creative_toggle true: its creative_list is the catalog carousel, not posts or uploads) is edited by its name and its
  // ad_configuration, restated from the live read; its creatives are the catalog's (r25-smartplus-catalog-4).
  const catalogEdit = sparkAd(row) === undefined ? catalogCreativeAd(row) : undefined,
    spark = sparkAd(row) ?? catalogEdit;
  if (catalogEdit && (b.creative_list !== undefined || b.ad_text_list !== undefined))
    collect(found, () =>
      impossible(
        b.creative_list !== undefined ? 'creative_list' : 'ad_text_list',
        'Smart+ ad ' +
          ad +
          ' has catalog creatives (its creative_list is a catalog carousel): its creatives and ad texts are not edited here, and an edit that names none leaves them as they are. Edit its name and its ad_configuration, or create a new ad with the creatives wanted.',
        [
          ...createAnother(plan, row, 'An ad created with the creatives wanted has them from the start.'),
          {
            kind: 'not_qualified',
            text: 'Not qualified yet: change the catalog creatives of an existing ad in TikTok Ads Manager.',
          },
        ],
      ),
    );
  if (!spark) {
    collect(found, () =>
      impossible(
        'smart_plus_ad_id',
        'Smart+ ad ' +
          ad +
          ' is not an ad from existing TikTok posts or uploaded creatives (Spark Ads) with one landing page and a CTA portfolio; only its name can be edited under this contract.',
        [nameOnly],
      ),
    );
    return refuse(found);
  }
  // An Instant Form ad's posts and destination are not edited here (r25-m4-smartedits): only its name and its ad_configuration, where its pixel is
  // (and, for an ad of uploads, its ad texts).
  if (spark.dest === 'form' && (b.creative_list !== undefined || b.landing_page_url_list !== undefined))
    collect(found, () =>
      impossible(
        'smart_plus_ad_id',
        'Smart+ ad ' +
          ad +
          ' collects leads with an Instant Form; under this contract its name, its Instant Form (page_list) and its ad_configuration can be edited, not its posts or a landing page.',
        [
          {
            kind: 'not_qualified',
            text: 'Under this contract an Instant Form ad takes edits of its name, its Instant Form (page_list) and its ad_configuration, not of its posts or a landing page.',
          },
        ],
      ),
    );
  // The form of an Instant Form ad (r25-m4b-smartlead, E12): an ad that collects leads in a form changes its form, one published for the
  // advertiser; a website ad has a landing page and no form to change.
  if (b.page_list !== undefined) {
    if (spark.dest !== 'form')
      collect(found, () =>
        impossible(
          'page_list',
          'Smart+ ad ' +
            ad +
            ' is a website ad with a landing page: page_list changes the Instant Form of an Instant Form lead ad.',
          [
            {
              kind: 'not_qualified',
              text: 'A website ad has a landing page, not a form: change its destination with landing_page_url_list.',
            },
          ],
        ),
      );
    else
      collect(found, () =>
        tiktokInstantFormCheck((b.page_list as JsonObject[])[0]!.page_id as string, values, invalid),
      );
  }
  const push = spark.kind === 'push',
    custom = spark.custom;
  // r25-m4b-smartcreative (A4, A6, A10, E12): the rules that depend on which ad this is, as its read shows it.
  if (b.call_to_action_list !== undefined && !custom)
    collect(found, () =>
      impossible(
        'call_to_action_list',
        'Smart+ ad ' +
          ad +
          ' is a Spark Ad: it takes a call to action portfolio (ad_configuration.call_to_action_id), and call_to_action_list is for a non-Spark ad under a custom identity.',
        [{kind: 'not_qualified', text: 'Name the portfolio in ad_configuration.call_to_action_id instead.'}],
      ),
    );
  if (b.creative_list !== undefined && !catalogEdit)
    (b.creative_list as JsonObject[]).forEach((c, n) => {
      const ci = c.creative_info;
      if (!obj(ci)) return;
      const at = 'creative_list[' + n + '].creative_info.',
        named = ['identity_type', 'identity_id', 'identity_authorized_bc_id'].filter(k => ci[k] !== undefined);
      if (custom)
        for (const k of named)
          collect(found, () =>
            invalid(
              at + k,
              '"' +
                k +
                '" belongs to ad_configuration under a custom identity: a creative of ad ' +
                ad +
                ' names no identity.',
            ),
          );
      else {
        // A Spark ad's creative keeps the sentences and fields it was refused with before this package (the shape check now defers to the ad's read, 'defer' mode).
        const post = (creativeKind(ci) ?? 'pull') === 'pull';
        if (ci.aigc_disclosure_type !== undefined)
          collect(found, () =>
            invalid(
              at + 'aigc_disclosure_type',
              '"aigc_disclosure_type" is outside Spark Ads from posts and uploads: a post takes tiktok_item_id, a video takes video_info and image_info, a carousel takes image_info, music_info and material_name; a custom identity (CUSTOMIZED_USER) goes in ad_configuration, and its creatives name no identity.',
            ),
          );
        if (!named.length) {
          collect(found, () =>
            invalid(
              at + 'identity_type',
              post
                ? 'identity_type must be TT_USER, BC_AUTH_TT or AUTH_CODE for an existing post; a custom identity (CUSTOMIZED_USER) goes in ad_configuration, and its ad is made of uploads, never an existing post.'
                : 'identity_type must be TT_USER or BC_AUTH_TT for an upload (Spark Ads Push); a custom identity (CUSTOMIZED_USER) goes in ad_configuration and its creatives name no identity, and an authorization-code identity names an existing post.',
            ),
          );
          collect(found, () =>
            invalid(
              at + 'identity_id',
              post
                ? 'identity_id must be the TikTok account identity that owns the post.'
                : 'identity_id must be the TikTok account identity the upload is published under.',
            ),
          );
        }
      }
    });
  // update-an-upgraded-smart-ad (read 2026-12-06): a disclaimer can be added to an ad that has none, or its text (and url) updated; its type cannot change.
  // The ad holds one only when its read names a type TikTok defines; an empty or default object is none.
  const heldDisclaimer =
    obj(row.disclaimer) && ['TEXT_ONLY', 'TEXT_LINK'].includes(String(row.disclaimer.disclaimer_type))
      ? String(row.disclaimer.disclaimer_type)
      : undefined;
  if (
    b.disclaimer !== undefined &&
    heldDisclaimer !== undefined &&
    obj(b.disclaimer) &&
    b.disclaimer.disclaimer_type !== heldDisclaimer
  )
    collect(found, () =>
      invalid(
        'disclaimer.disclaimer_type',
        'Smart+ ad ' +
          ad +
          ' holds a ' +
          heldDisclaimer +
          ' disclaimer, and TikTok does not change its disclaimer_type ("nor can you change its disclaimer_type"): send the same type with the new text (and url).',
      ),
    );
  if (b.interactive_add_on_list !== undefined)
    collect(found, () =>
      checkAddOnState(
        b.interactive_add_on_list,
        values.map(v => (obj(v) && obj(v.data) ? v.data : undefined)).filter((d): d is JsonObject => !!d),
        invalid,
      ),
    );
  // An edit keeps the ad's kind (r25-m4b-smartpush): an ad of uploads takes no posts, an ad of posts takes no uploads, and the texts of an
  // ad are an upload's ("Upgraded Smart+ ad creative combinations by identity and ad type": an ad of posts has none).
  // A list that keeps every creative by its material ID names no kind (A16): they are the ad's own.
  const sentKind = b.creative_list !== undefined ? listKind(b.creative_list) : undefined;
  if (!catalogEdit && sentKind !== undefined && sentKind !== spark.kind)
    collect(found, () =>
      impossible(
        'creative_list',
        push
          ? 'Smart+ ad ' +
              ad +
              ' is built from uploads (Spark Ads Push): its creatives stay uploaded videos and carousels, and an edit does not turn it into an ad of posts.'
          : 'Smart+ ad ' +
              ad +
              ' is built from existing posts (Spark Ads Pull): its creatives stay posts, and an edit does not turn it into an ad of uploads.',
        createAnother(plan, row, 'An ad of the other kind of creative is a new ad.'),
      ),
    );
  if (b.ad_text_list !== undefined && !push && !catalogEdit)
    collect(found, () =>
      impossible(
        'ad_text_list',
        'Smart+ ad ' +
          ad +
          ' is built from existing posts (Spark Ads Pull), which use the post text: its ad texts are not edited.',
        [
          {
            kind: 'not_qualified',
            text: 'An ad from existing posts uses each post’s own text, so it has no ad texts to edit.',
          },
        ],
      ),
    );
  if (b.creative_list !== undefined && !catalogEdit) {
    const list = b.creative_list as JsonObject[],
      held = materialsOf(row);
    // A creative kept by its ad_material_id is one the ad holds now (A16); TikTok would otherwise answer for an ID it does not know.
    list.forEach((c, n) => {
      if (c.creative_info === undefined && typeof c.ad_material_id === 'string' && !held.has(c.ad_material_id))
        collect(found, () =>
          invalid(
            'creative_list[' + n + '].ad_material_id',
            'Smart+ ad ' +
              ad +
              ' holds no creative with ad_material_id ' +
              c.ad_material_id +
              ': keep only the creatives the ad holds now, by the ad_material_id its read returns.',
          ),
        );
    });
    // And a creative kept by its ID is not also sent by its content: it would be in the ad twice. (Judged only when every kept ID is one the
    // ad holds: the key of one it does not hold cannot be told.)
    if (!found.some(v => v.field.startsWith('creative_list['))) {
      const keys = list.map(c =>
        c.creative_info === undefined
          ? creativeKey(held.get(String(c.ad_material_id))!, push)
          : creativeKey(c.creative_info as JsonObject),
      );
      if (new Set(keys).size !== keys.length)
        collect(found, () =>
          invalid(
            'creative_list',
            'A creative appears twice in creative_list: once by its ad_material_id and once by its content.',
          ),
        );
    }
    collect(found, () =>
      sparkPrerequisites(
        list,
        values.map(v => (obj(v) && obj(v.data) ? v.data : undefined)).filter((d): d is JsonObject => !!d),
      ),
    );
    if (push) collect(found, () => carouselNames(row, list));
  }
  // The end cards (r25-m4b-endcards): "You can only use this field to update existing end cards in your ads", so an ad that holds none is not
  // given one by an edit; the ones an edit names are the advertiser's and are end cards.
  if (b.end_card_list !== undefined) {
    if (!endCardProjection(row.end_card_list).length)
      collect(found, () =>
        impossible(
          'end_card_list',
          'TikTok’s page for the update says end_card_list can only update the end cards an ad already holds, and this ad holds none: create an ad with its end cards instead.',
          [
            ...createAnother(plan, row, 'An ad created with its end cards holds them.'),
            {kind: 'api_limit', text: 'API limit: TikTok’s update adds no end card to an ad that holds none.'},
          ],
        ),
      );
    else
      collect(found, () =>
        checkEndCardState(
          b.end_card_list,
          values.map(v => (obj(v) && obj(v.data) ? v.data : undefined)).filter((d): d is JsonObject => !!d),
        ),
      );
  }
  const current = row.ad_configuration as JsonObject,
    patch = obj(b.ad_configuration_patch) ? b.ad_configuration_patch : undefined,
    // A whole configuration ends as the caller's keys over the ad's read (theme A): what it leaves out is restated, and what cannot be is a violation.
    whole = obj(b.ad_configuration) ? restateConfiguration(current, b.ad_configuration, {ad, push}) : undefined,
    config = whole ? whole.config : patch ? mergedConfiguration(current, patch, ad, push, found) : undefined;
  // At execute (the request is already filled) a drifted state is the hash check's to refuse, as STATE_CHANGED: what the review judged about the keys is not
  // judged again against a read that has moved, which would blame the caller for a change that is the provider's.
  if (whole && plan.readRestated !== true) found.push(...whole.violations);
  if (config) configurationPrerequisites(plan, row, config, values, ad, spark, found);
  // The UTM parameters in effect must still repeat the landing page in effect.
  const url =
    (b.landing_page_url_list as JsonObject[] | undefined)?.[0]?.landing_page_url ??
    (landingPagesOf(row)[0] as JsonObject | undefined)?.landing_page_url;
  const utm = config ? config.utm_params : current.utm_params;
  if (typeof url === 'string' && Array.isArray(utm) && utm.length) collect(found, () => assertUtmMatch(utm, url));
  refuse(found);
  if (patch && config) handBack(plan, config);
}
/** Whether the pixel an edit names is the one the ad holds, on a website ad (the ad group is among the review's reads), so that the review says it is restated. */
const restatedPixel = (row: JsonObject, pixel: string, state: unknown[]): boolean => {
  const {group} = groupRowOf(row, state);
  return !!group && tiktokRestatesHeldPixel(pixel, tiktokHeldPixel(row.ad_configuration), group);
};
/**
 * Whether the pixel an edit names is a probe (r25-restate-first, item 4): a website ad whose ad group holds no pixel, and that does not hold the
 * pixel already (a restatement is no probe). The review says so, and the read-back decides.
 */
const probedPixel = (row: JsonObject, pixel: string, state: unknown[]): boolean => {
  const {group} = groupRowOf(row, state);
  return !!group && !restatedPixel(row, pixel, state) && tiktokPixelProbe(group);
};
const tiktokSmartPlusAdUpdateSource = 'https://business-api.tiktok.com/portal/docs/update-an-upgraded-smart-ad/v1.3';
/** Whether a setting is what the read holds: the same value, an ID in either spelling, the `null` entries TikTok pads a list with being no value. */
const sameSetting = sameValue;
/** Whether the pixel an edit names is the supported write of a click (Traffic) ad group that holds no pixel (verified live on 2026-12-03). */
const verifiedPixel = (row: JsonObject, pixel: string, state: unknown[]): boolean => {
  const {group} = groupRowOf(row, state);
  return !!group && !restatedPixel(row, pixel, state) && tiktokPixelVerified(group);
};
export function tiktokSmartPlusAdUpdateImpact(plan: CompiledRequest, state: unknown[], override: boolean): JsonObject {
  const b = plan.body as JsonObject,
    row = adOf(plan, state) ?? {},
    restated: JsonObject = {},
    changes: JsonObject = {},
    // The ad's kind: an ad of uploads is told by its texts when a read also carries a generated post ID (r25-m4b-smartpush).
    push = creativesOf(row) === 'push',
    before = postsOf(row).map(ci => creativeKey(ci, push));
  let removed: string[] = [];
  if (b.ad_name !== undefined) changes.ad_name = {before: row.ad_name ?? null, after: b.ad_name};
  if (b.creative_list !== undefined) {
    // A creative kept by its ad_material_id is the ad's own creative with that ID, as it is (A16).
    const held = materialsOf(row),
      list = b.creative_list as JsonObject[],
      sent = list.map(c => c.creative_info as JsonObject | undefined),
      after = list.map((c, n) =>
        sent[n] ? creativeKey(sent[n]!) : creativeKey(held.get(String(c.ad_material_id)) ?? {}, push),
      ),
      kept = after.filter(i => before.includes(i));
    removed = before.filter(i => !after.includes(i));
    const retained = keptMaterials(list);
    changes.creative_list = {
      kept,
      added: after.filter(i => !before.includes(i)),
      removed,
      // A kept upload under another cover, or a kept carousel under another name (an ad of posts has nothing to change in a kept post).
      ...(push
        ? {
            changed: kept.filter(key => {
              const now = sent.find(ci => ci && creativeKey(ci) === key),
                was = postsOf(row).find(ci => creativeKey(ci, true) === key)!;
              return (
                !!now &&
                JSON.stringify([imagesOf(now), musicOf(now) ?? null, now.material_name ?? '']) !==
                  JSON.stringify([imagesOf(was), musicOf(was) ?? null, was.material_name ?? ''])
              );
            }),
          }
        : {}),
      ...(retained.length ? {retained} : {}),
    };
  }
  // The ad texts as a list, in one order: before and after (TikTok states no rule for merging the list, so the read-back says which it did).
  if (b.ad_text_list !== undefined)
    changes.ad_text_list = {
      before: (Array.isArray(row.ad_text_list) ? row.ad_text_list : [])
        .map((t: JsonObject) => t?.ad_text ?? null)
        .sort(),
      after: (b.ad_text_list as JsonObject[]).map(t => t.ad_text).sort(),
    };
  // The end cards before and after, each as a set of IDs (TikTok states no order for the list; r25-m4b-endcards).
  if (b.end_card_list !== undefined)
    changes.end_card_list = {before: endCardProjection(row.end_card_list), after: endCardProjection(b.end_card_list)};
  if (b.page_list !== undefined)
    changes.instant_form = {
      before: (Array.isArray(row.page_list) ? row.page_list : []).map((p: JsonObject) => String(p?.page_id ?? '')),
      after: (b.page_list as JsonObject[]).map(p => p.page_id),
    };
  if (b.landing_page_url_list !== undefined)
    changes.landing_page_url = {
      before: (row.landing_page_url_list as JsonObject[] | undefined)?.[0]?.landing_page_url ?? null,
      after: (b.landing_page_url_list as JsonObject[])[0]!.landing_page_url,
    };
  if (obj(b.ad_configuration)) {
    const current = obj(row.ad_configuration) ? row.ad_configuration : {},
      after = b.ad_configuration;
    // Each setting the request sends, before and after. One that equals the read is `unchanged`: AMCP restated it from the live read (or the caller
    // sent the value the ad holds), and the read-back compares it like the others (r25-restate-verbatim).
    changes.ad_configuration = Object.fromEntries(
      Object.keys(after).map(k => [
        k,
        {
          before: current[k] ?? null,
          after: after[k],
          ...(sameSetting(current[k], after[k]) ? {unchanged: true} : {}),
        },
      ]),
    );
    const unchanged = Object.keys(after).filter(k => sameSetting(current[k], after[k]));
    if (unchanged.length) {
      restated.restated_unchanged = unchanged;
      restated.restated_meaning =
        'The settings marked unchanged are the ad’s own, at the values its live read returned. AMCP sends every setting of the ad’s ad_configuration that TikTok’s update page lists, so that none depends on TikTok keeping what an edit leaves out, and the read-back compares each one.';
    }
    const unsent = restateConfiguration(current, after, {ad: b.smart_plus_ad_id, push}).unsent;
    if (Object.keys(unsent).length) {
      // Raw keys are what the read-back looks up; the review shows them as a message may (a name of the provider's own alphabet, else "a key").
      restated.not_sent = Object.fromEntries(
        Object.entries(unsent).map(([k, v], i) => [keyName(k) === 'a key' ? 'a key (' + (i + 1) + ')' : k, v]),
      );
      restated.not_sent_meaning =
        'Not sent: TikTok’s live read returns these settings but the update page does not list them. TikTok keeps keys an update leaves out (incremental update, ' +
        tiktokSmartPlusAdUpdateSource +
        ', read 2026-12-03). The values shown are the ad’s own, and the read-back compares each one as it is.';
    }
    const missing = leftOut(after);
    if (missing.length) {
      restated.not_returned_by_read = missing;
      restated.not_returned_meaning =
        'The ad’s read does not return these settings, so AMCP sends none for them and invents no value: TikTok’s page says the update is incremental, so a setting left out keeps its value.';
    }
  }
  const live = row.operation_status === 'ENABLE',
    edits = content.some(k => b[k] !== undefined),
    pixel = tiktokAdPixel(b.ad_configuration),
    offlineSets = (c: unknown) =>
      obj(c) && obj(c.tracking_info) ? c.tracking_info.tracking_offline_event_set_ids : undefined,
    setsAfter = offlineSets(b.ad_configuration),
    setsBefore = offlineSets(row.ad_configuration);
  if (live && removed.length && !override)
    throw new MirrorError(
      'CREATIVE_EDIT_CONFIRMATION_REQUIRED',
      'This edit removes ' +
        removed.length +
        (push ? ' creative(s)' : ' post(s)') +
        ' from enabled ad ' +
        b.smart_plus_ad_id +
        ': ' +
        removed.join(', ') +
        '. Review the list and prepare again with creative_edit_confirmed=true.',
      {smart_plus_ad_id: b.smart_plus_ad_id, removed},
    );
  return {
    provider: 'tiktok',
    scope: 'smart_plus_ad_edits',
    may_affect_serving: live && edits,
    effect: !edits
      ? 'Renames the ad; delivery is unchanged.'
      : live
        ? 'Changes an enabled ad; TikTok reviews the modifications (AD_STATUS_DELIVERY_AND_REAUDIT) before they deliver, and removed ' +
          (push ? 'creatives' : 'posts') +
          ' stop delivering in this ad.'
        : 'Changes a paused ad; nothing delivers until it is enabled.',
    ad: {
      smart_plus_ad_id: b.smart_plus_ad_id,
      adgroup_id: row.adgroup_id ?? null,
      operation_status: row.operation_status ?? null,
    },
    changes,
    ...restated,
    // Keeping a creative by its ad_material_id is TikTok's allowlist-only feature: the review says what TikTok decides (A16).
    ...(keptMaterials(b.creative_list).length ? {allowlist: tiktokMaterialAllowlistNotice} : {}),
    // The end cards the edit names, with their own allowlist sentence and the caveat that every ad this contract edits is a Spark Ad, outside the
    // scenario TikTok documents them for (r25-m4b-endcards, S3-1 of the lead's review; the ad's ad group is not read for an edit, so there is no
    // placement note).
    ...endCardImpact(b.end_card_list),
    // The creative features the edit names (r25-m4b-smartcreative): the standard CTA list, the add-on card, playables, a disclaimer, the
    // tracking URLs (shown with their signing values hidden) and partners; the ad's own identity is the ad's, so a custom ad says so.
    ...extrasImpact(b, {edit: true, read: obj(row.ad_configuration) ? row.ad_configuration : {}}),
    ...(Array.isArray(b.call_to_action_list)
      ? {call_to_action_list: b.call_to_action_list.map((c: unknown) => (obj(c) ? c.call_to_action : null))}
      : {}),
    // An edit reads no ad group: it makes no claim about placements (existing ads "remain unaffected and editable", create-an-upgraded-smart-ad).
    ...(isCustomIdentityAd(row) && !isCustomIdentityAd(b)
      ? {
          custom_identity: {
            identity_id: (row.ad_configuration as JsonObject).identity_id ?? null,
            held: true,
            note: tiktokCustomIdentityEditNote,
          },
        }
      : {}),
    // The pixel the edit names, with whether the advertiser owns it (r25-m4-smartedits, T5; a shared pixel is reported). A website ad's own pixel, restated unchanged,
    // says so, and that the read-back must still show it (r25-field3-livefix, item 4, the lead's review S3-2).
    ...(pixel !== undefined
      ? {
          tracking_pixel: {
            ...tiktokAdPixelImpact(pixel, state),
            ...(restatedPixel(row, pixel, state)
              ? {restated_unchanged: true, meaning: tiktokRestatedPixelMeaning}
              : probedPixel(row, pixel, state)
                ? {probe: true, meaning: tiktokPixelProbeNote}
                : verifiedPixel(row, pixel, state)
                  ? {verified_live: '2026-12-03', meaning: tiktokPixelVerifiedNote}
                  : {}),
          },
        }
      : {}),
    // The offline event sets before and after (r25-tiktok-offline-edit, 2026-12-07); the read-back compares them with the rest of tracking_info.
    ...(setsAfter !== undefined
      ? {
          offline_event_sets: {
            before: Array.isArray(setsBefore) ? setsBefore.map(String) : null,
            after: Array.isArray(setsAfter) ? setsAfter.map(String) : null,
            ...(sameSetting(setsBefore, setsAfter) ? {restated_unchanged: true} : {}),
            meaning:
              'Offline event sets are data the ad reports against: changing them spends nothing, changes no budget or bid and starts or stops no delivery. Each set this edit adds is checked against the advertiser’s own offline event set list; when that list could not be read, the prerequisite notice says so.',
          },
        }
      : {}),
    // The profile choice of an ad of uploads, when the edit names it (the owner's O1).
    ...(push && !isCustomIdentityAd(row) && obj(b.ad_configuration) && b.ad_configuration.dark_post_status !== undefined
      ? {
          dark_post: {
            dark_post_status: b.ad_configuration.dark_post_status,
            meaning: darkPostMeaning(b.ad_configuration.dark_post_status === 'OFF' ? 'OFF' : 'ON'),
          },
        }
      : {}),
    creative_edit_confirmed: override,
    source: 'https://business-api.tiktok.com/portal/docs/update-an-upgraded-smart-ad/v1.3',
  };
}
export function tiktokSmartPlusAdUpdateVerification(plan: CompiledRequest, before: unknown[] = []) {
  const b = plan.body as JsonObject,
    id = b.smart_plus_ad_id as string,
    expected: JsonObject = {smart_plus_ad_id: id};
  if (b.ad_name !== undefined) expected.ad_name = b.ad_name;
  // A creative kept by its ad_material_id is read back as the creative the ad held (A16), and without its ID: the projection of a list that
  // names material IDs would expect each one's status, which no request sent.
  const row = adOf(plan, before) ?? {},
    held = materialsOf(row),
    // The kind of the ad, as its review read it (the lead's review S2-1): the read-back is read as that kind, never by the row's own ad texts.
    kind = creativesOf(row),
    source: JsonObject = Object.fromEntries(content.filter(k => b[k] !== undefined).map(k => [k, b[k]]));
  if (Array.isArray(source.creative_list))
    source.creative_list = source.creative_list
      .map((c: JsonObject) => (c.creative_info !== undefined ? c : {creative_info: held.get(String(c.ad_material_id))}))
      .filter((c: JsonObject) => c.creative_info !== undefined)
      .map((c: JsonObject) => ({creative_info: c.creative_info}));
  // An ad under a custom identity reads back with the identity of its ad_configuration in each creative (as a create's does; UNVERIFIED until LV-43).
  if (Array.isArray(source.creative_list) && isCustomIdentityAd(row)) {
    const ac = row.ad_configuration as JsonObject,
      identity = {
        identity_type: ac.identity_type,
        identity_id: ac.identity_id,
        ...(ac.identity_authorized_bc_id !== undefined
          ? {identity_authorized_bc_id: ac.identity_authorized_bc_id}
          : {}),
      };
    source.creative_list = source.creative_list.map((c: JsonObject) => ({
      creative_info: {...identity, ...(c.creative_info as JsonObject)},
    }));
  }
  Object.assign(expected, tiktokSmartPlusAdProjection(source, kind));
  // Settings the update page does not list are never sent and must read back as they were: a change is a mismatch that names the key.
  if (obj(b.ad_configuration) && obj(row.ad_configuration)) {
    const unsent = restateConfiguration(row.ad_configuration, b.ad_configuration, {
        ad: id,
        push: kind === 'push',
      }).unsent,
      ac: JsonObject = obj(expected.ad_configuration) ? {...expected.ad_configuration} : {};
    for (const [key, value] of Object.entries(unsent)) ac[key] = value;
    if (Object.keys(unsent).length) expected.ad_configuration = ac;
  }
  // A probe of a website ad's pixel (r25-restate-first, item 4): the read-back says plainly whether TikTok kept the pixel. The comparison of the
  // edited keys is unchanged, so "0" is still a mismatch and never a success; this only adds what it means, and nothing is retried.
  const pixel = tiktokAdPixel(b.ad_configuration);
  return [
    {
      path: tiktokSmartPlusAdGetPath,
      query: {advertiser_id: plan.accountId, filtering: {smart_plus_ad_ids: [id]}, page_size: 100},
      expected,
      id,
      kind,
      ...(pixel !== undefined && probedPixel(row, pixel, before)
        ? {observe: (actual: unknown) => tiktokPixelProbeObserved(pixel, actual)}
        : {}),
    },
  ];
}

/**
 * The names a request uses, as the spend rule reads them: every key at any depth (`changedFieldNames` in src/spend-effects.ts, which this
 * module cannot import: that module imports the family registry, and the architecture ratchet refuses the import cycle).
 */
const keyNames = (v: unknown, out: string[] = []): string[] => {
  if (Array.isArray(v)) for (const x of v) keyNames(x, out);
  else if (obj(v))
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      keyNames(x, out);
    }
  return out;
};
/** The words the spend rule matches in a name (`spendWords` in src/spend-effects.ts; a test in tests/tiktok-smart-plus-tracking.test.mjs pins that they are the same). */
const spendWords = /budget|bid|spend/i;
/** The keys whose name the spend rule reads as a bid: "postbid" is no bid. `viewability_postbid_partner` is restated from a read since r25-restate-verbatim. */
const partners = ['brand_safety_postbid_partner', 'viewability_postbid_partner'];
/**
 * Whether an edit sets a partner other than UNSET that the ad's read does not already hold (judged with `sameValue`, key by key). With no read
 * (inspect, a bare plan) every real partner counts as changed: the rule fails closed.
 */
function partnerChanged(plan: CompiledRequest, state?: readonly unknown[]): boolean {
  if (!tiktokSmartPlusAdUpdateKind(plan) || !obj(plan.body)) return false;
  const row = state === undefined ? undefined : adOf(plan, [...state]),
    held =
      obj(row?.ad_configuration) && obj(row.ad_configuration.tracking_info)
        ? row.ad_configuration.tracking_info
        : undefined;
  return [plan.body.ad_configuration, plan.body.ad_configuration_patch].some(
    ac =>
      obj(ac) &&
      obj(ac.tracking_info) &&
      partners.some(k => {
        const v = (ac.tracking_info as JsonObject)[k];
        return v !== undefined && v !== 'UNSET' && !(held && sameSetting(held[k], v));
      }),
  );
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const tiktokSmartPlusAdUpdateFamily: ReviewedFamily = defineFamily({
  name: 'tiktok_smart_plus_ad_edits',
  files: [
    'src/tiktok-smart-plus-ad-updates.ts',
    [
      'tests/tiktok-smart-plus-ad-updates.test.mjs',
      'tests/tiktok-smart-plus-push.test.mjs',
      'tests/tiktok-smart-plus-material-reuse.test.mjs',
      'tests/tiktok-smart-plus-end-cards.test.mjs',
      'tests/tiktok-smart-plus-instant-form-edits.test.mjs',
      'tests/tiktok-smart-plus-custom-identity.test.mjs',
      'tests/tiktok-smart-plus-addons.test.mjs',
      'tests/tiktok-smart-plus-tracking-urls.test.mjs',
      'tests/tiktok-offline-edit.test.mjs',
    ],
  ],
  kind: tiktokSmartPlusAdUpdateKind,
  assert: (plan, gateway) => {
    assertNoMethodOverride(plan);
    gateway();
    assertTiktokSmartPlusAdUpdate(plan, object(plan.body));
  },
  snapshots: (plan, stateRead) =>
    tiktokSmartPlusAdUpdateReads(plan).map(r => {
      const read = stateRead(r.path, r.query);
      read.action = r.action;
      // The library reads and the identity of an upload keep what they compare, never the signed links (r25-m4b-smartpush); so does the end
      // card read (r25-m4b-endcards).
      if (r.push) (read as Marked).tiktokPush = r.push;
      if (r.endCards) (read as EndCardMarked).tiktokEndCards = true;
      if (r.addOn) (read as EndCardMarked).tiktokAddOn = true;
      return read;
    }),
  followUps: (plan, read, data) => tiktokSmartPlusAdUpdateFollowUp(plan, read, data),
  prerequisites: (plan, state) => tiktokSmartPlusAdUpdatePrerequisites(plan, state),
  // At prepare the request becomes the one that is sent: the ad's other settings are filled in from the read (theme A).
  stateChecks: (plan, state, preparing) => fillFromRead(plan, state, preparing),
  impact: (plan, state, review) => tiktokSmartPlusAdUpdateImpact(plan, state, review.creativeEditConfirmed),
  verification: (plan, result, before, verificationRead) =>
    tiktokSmartPlusAdUpdateVerification(plan, before).map(({kind, ...v}) => ({
      ...v,
      // The read-back is read as the kind of ad the edit was of (the lead's review S2-1), never by the row's own ad texts.
      read: {...verificationRead(v.path, v.query), action: 'tiktok_smart_plus_ad_get', ...adKindMark(kind)},
    })),
  creativeEditConfirmation: () => true,
  // TikTok's 40118 on an edit that keeps a creative by its ad_material_id (A16) or uses end cards says what to ask TikTok.
  safeError: withAllowlistHint,
  // An ad edit changes no budget, bid, schedule or status: the contract refuses every such field. But the match of field names against
  // budget, bid and spend (src/spend-effects.ts) read "bid" in brand_safety_postbid_partner, which TikTok returns with every ad and a
  // configuration copied from a read carries, and asked a pixel edit for spend_change_confirmed (r25-m4-smartedits). The exemption is for
  // the two partner names (S3-6 of the lead's review): it holds only for a plan that carries a partner and whose every other name is no budget,
  // bid or spend name, so a key that a later package adds to the contract under such a name still asks, as for every other family.
  // The partner VALUE is judged by `spendConfirmation` below (r25-m4b-smartcreative, S1-1): a partner other than UNSET that the ad's read does not
  // already hold is a paid third-party service and asks for spend_change_confirmed.
  exemptFromSpendTextMatch: plan => {
    const names = keyNames({query: plan.query, body: plan.body});
    return (
      names.some(name => partners.includes(name)) &&
      names.every(name => partners.includes(name) || !spendWords.test(name))
    );
  },
  spendConfirmation: {
    needed: (plan, state) => partnerChanged(plan, state),
    message:
      'A viewability or brand safety partner is a paid third-party service of TikTok’s allowlist. Review the partner and provide spend_change_confirmed=true.',
  },
});
