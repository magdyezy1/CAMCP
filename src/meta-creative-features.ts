import {MirrorError} from './errors.js';
import {metaShopDestinationImpact} from './meta-contracts.js';
import type {CompiledRequest, JsonObject} from './types.js';
// Wave 4c round 6 (w4c-arc6-versions): the creative contract's fields and destination, which its check reads.
import {metaCreativeDestinations, metaCreativeFields, metaShopChangelog} from './creative-validation.js';
import {
  isFormatAutomationFeed,
  metaPlacementAssets,
  metaUncoveredPlacements,
  validateMetaAssetFeedSpec,
  validateMetaSourcingAndContextual,
  validateMetaProductSetCreative,
  validateMetaPageStory,
  metaCreativeCodes,
} from './meta-creative-assets.js';
import {violationSet} from './violation-set.js';

/**
 * Advantage+ creative features chosen one by one (PRV-06 C). Meta's Standard Enhancements page (read by the engineering
 * review on 2026-10-08): from Marketing API v22.0 the standard_enhancements bundle is no longer switched on or off as a
 * whole; a creative opts in to or out of each Advantage+ creative feature in degrees_of_freedom_spec.creative_features_spec,
 * as {<feature>: {enroll_status: OPT_IN | OPT_OUT}}. The page does not say what a creative made through the API gets for
 * a feature it does not list (a hypothesis the owner confirms with Meta), so AMCP never chooses for the user and never
 * adds a feature, or the field, on its own. The review lists each choice; verification reads the creative back and
 * compares every listed choice, and reports what Meta shows for the features the request left out.
 *
 * OPT_OUT is accepted for any lowercase feature name (owner friction F2, 2026-11-30). OPT_IN changes what the ad shows, so
 * it needs a name in metaCreativeOptInFeatures: the fields of AdCreativeFeaturesSpec in Meta's official Python Business SDK
 * at 26.0.2, the release that describes Graph API v26.0 (bundles included). metaCreativeFeatures is the 16 reviewed single
 * features the evidence tool pins. tests/fixtures/meta-creative-features-sdk-v26.json pins both lists, and
 * `node tools/meta-creative-features.mjs --source-dir <the 26.0.2 adobjects files>` checks them against the SDK files and
 * records their hashes. Feature names change between versions, so a request to another Graph API version may not set
 * degrees_of_freedom_spec. Feature customizations and the older transformation fields of degrees_of_freedom_spec stay
 * refused: each needs its own qualified contract. dynamic_partner_content (SDK only, may show partner content) is an
 * OPT_IN the owner decides on.
 */
const maxOptOutNames = 200;
export const metaCreativeFeatureSdkTag = '26.0.2';
const reviewedVersion = 26;
export const metaCreativeFeatures: readonly string[] = Object.freeze([
  'adapt_to_placement',
  'add_text_overlay',
  'audio',
  'description_automation',
  'enhance_cta',
  'image_animation',
  'image_background_gen',
  'image_brightness_and_contrast',
  'image_templates',
  'image_touchups',
  'image_uncrop',
  'inline_comment',
  'reveal_details_over_time',
  'site_extensions',
  'text_optimizations',
  'video_auto_crop',
]);
/**
 * Every field of AdCreativeFeaturesSpec at SDK 26.0.2 (tests/fixtures/meta-creative-features-sdk-v26.json `sdk_features`, hashed
 * from the release file; Meta's reference lists 46 of them at https://developers.facebook.com/docs/marketing-api/reference/ad-creative-features-spec/).
 * A feature outside the 16 reviewed above may be opted in only by name from this list (r25-meta-creative-contract, owner
 * friction F2, 2026-11-30); OPT_OUT takes any name.
 */
export const metaCreativeOptInFeatures: readonly string[] = Object.freeze(
  `adapt_to_placement add_text_overlay ads_with_benefits advantage_plus_creative app_highlights audio auto_promotion_tag biz_ai
carousel_to_video catalog_feed_tag creative_stickers customize_product_recommendation cv_transformation description_automation
dha_optimization dynamic_cta_text dynamic_partner_content enable_ncs_testimonials enhance_cta fb_feed_tag fb_reels_tag
fb_story_tag feed_caption_optimization generate_cta hide_price hyperlink_formatting ig_feed_tag ig_glados_feed ig_reels_tag
ig_stream_tag ig_video_native_subtitle image_animation image_auto_crop image_background_gen image_banner
image_brightness_and_contrast image_end_card image_enhancement image_templates image_text_translation image_touchups
image_uncrop inline_comment local_store_extension media_liquidity_animated_image media_order media_type_automation
multi_creative_post_carousel multi_photo_to_video music_generation pac_genai_recomposition pac_recomposition pac_relaxation
product_browsing product_extensions product_metadata_automation product_tags profile_card profile_extension replace_media_text
reveal_details_over_time show_destination_blurbs show_summary site_extensions standard_enhancements
standard_enhancements_catalog text_extraction_for_headline text_extraction_for_tap_target text_formatting_optimization
text_generation text_optimizations text_overlay_translation text_translation translate_voiceover video_auto_crop
video_filtering video_highlight video_highlights video_to_image video_uncrop video_uncrop_9x16_to_9x18 video_voiceover
wa_mm_image_filtering wa_mm_text_truncation_length`.split(/\s+/),
);
/** Feature bundles: from Marketing API v22.0 Meta takes these choices feature by feature instead. */
export const metaCreativeFeatureBundles: readonly string[] = Object.freeze([
  'advantage_plus_creative',
  'standard_enhancements',
  'standard_enhancements_catalog',
]);
export const metaEnrollStatuses: readonly string[] = Object.freeze(['OPT_IN', 'OPT_OUT']);
export const metaCreativeFeaturesSource =
  'https://developers.facebook.com/documentation/ads-commerce/marketing-api/advantage-catalog-ads/standard-enhancements';
const sdkSource =
  'https://github.com/facebook/facebook-python-business-sdk/blob/26.0.2/facebook_business/adobjects/adcreativefeaturesspec.py';
const field = 'degrees_of_freedom_spec.creative_features_spec';
const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
/** The Graph API major version a Meta path names: 26 for /v26.0/…. */
const pathVersion = (path?: string) => Number(/^\/v(\d+)\.0\//.exec(path ?? '')?.[1] ?? 0);
const creativeCreate = (plan: CompiledRequest) =>
  plan.gateway === 'meta_native_action' &&
  plan.method === 'POST' &&
  /^\/v[^/]+\/act_[^/]+\/adcreatives$/.test(plan.path);
/** The feature choices a request or a read holds, or undefined when it holds none. */
function choices(value: unknown): JsonObject | undefined {
  return isObject(value) && isObject(value.creative_features_spec) ? value.creative_features_spec : undefined;
}

/**
 * The creative contract's check of degrees_of_freedom_spec: only creative_features_spec, only at Graph API v26.0, only
 * an OPT_IN only for a name of the SDK release (any lowercase name for OPT_OUT, at most maxOptOutNames in all), and for each
 * an explicit enroll_status of OPT_IN or OPT_OUT and nothing else.
 */
export function validateMetaCreativeFeatures(value: unknown, path?: string): void {
  if (value === undefined) return;
  if (!isObject(value) || Object.keys(value).join() !== 'creative_features_spec')
    throw new MirrorError(
      'WRITE_CONTRACT_UNAVAILABLE',
      'A reviewed creative may set degrees_of_freedom_spec only to creative_features_spec, with an enroll_status of OPT_IN or OPT_OUT for each listed feature.',
      {
        field: 'degrees_of_freedom_spec',
        ...(isObject(value)
          ? {
              unsupported_fields: Object.keys(value)
                .filter(key => key !== 'creative_features_spec')
                .map(key => 'degrees_of_freedom_spec.' + key),
            }
          : {}),
        allowed: ['creative_features_spec'],
        source: metaCreativeFeaturesSource,
      },
    );
  // r25-violations-waves-1b: the version, the size and the two feature rules are each judged, with the code the old code gave each (the
  // answer's own code is the first one's). The shape above is the guard: every rule reads `creative_features_spec`.
  const rules = violationSet('WRITE_CONTRACT_UNAVAILABLE', [
    'META_ADVANTAGE_CREATIVE_FEATURE_UNAVAILABLE',
    'META_ADVANTAGE_CREATIVE_CHOICE_REQUIRED',
  ]);
  rules.rule('degrees_of_freedom_spec', () => {
    if (pathVersion(path) !== reviewedVersion)
      throw new MirrorError(
        'WRITE_CONTRACT_UNAVAILABLE',
        "Advantage+ creative feature names are reviewed against Meta's SDK 26.0.2, which describes Graph API v26.0; this request goes to another version.",
        {field: 'degrees_of_freedom_spec', sdk_tag: metaCreativeFeatureSdkTag, source: sdkSource},
      );
  });
  const features = value.creative_features_spec;
  // A missing or empty list leaves nothing for the size and feature rules to judge.
  if (
    !rules.rule(field, () => {
      if (!isObject(features) || !Object.keys(features).length)
        throw new MirrorError(
          'WRITE_CONTRACT_UNAVAILABLE',
          'creative_features_spec names at least one Advantage+ creative feature, each with its own enroll_status.',
          {field, supported_features: [...metaCreativeOptInFeatures]},
        );
    })
  )
    return rules.done();
  const allEntries = Object.entries(features as JsonObject);
  // A spec over the size limit is refused with the limit alone: the two rules below echo every key, which the limit bounds.
  const sized = rules.rule(field, () => {
    if (allEntries.length > maxOptOutNames)
      throw new MirrorError(
        'WRITE_CONTRACT_UNAVAILABLE',
        'creative_features_spec lists at most ' + maxOptOutNames + ' features.',
        {field, limit: maxOptOutNames},
      );
  });
  const entries = sized ? allEntries : [];
  // OPT_OUT needs no list: Meta's answer decides (owner friction F2, 2026-11-30). Only OPT_IN, which changes what the ad
  // shows, must name a feature of the pinned SDK release.
  const unknown = entries
    .filter(
      ([key, choice]) =>
        !metaCreativeOptInFeatures.includes(key) &&
        !(isObject(choice) && choice.enroll_status === 'OPT_OUT' && /^[a-z][a-z0-9_]{0,63}$/.test(key)),
    )
    .map(([key]) => key)
    .sort();
  rules.rule(field, () => {
    if (!unknown.length) return;
    const bundles = unknown.filter(key => metaCreativeFeatureBundles.includes(key));
    throw new MirrorError(
      'META_ADVANTAGE_CREATIVE_FEATURE_UNAVAILABLE',
      'The Advantage+ creative feature ' +
        unknown.map(key => JSON.stringify(key)).join(', ') +
        ' is not one this contract knows for OPT_IN (a name of Meta’s SDK 26.0.2 release). OPT_OUT is always accepted for any lowercase feature name.',
      {
        field: field + '.' + unknown[0],
        unsupported_features: unknown,
        ...(bundles.length ? {bundles} : {}),
        supported_features: [...metaCreativeOptInFeatures],
        sdk_tag: metaCreativeFeatureSdkTag,
        source: sdkSource,
      },
    );
  });
  // A feature the rule above refused is not asked for a choice as well.
  const unchosen = entries
    .filter(
      ([key, choice]) =>
        !unknown.includes(key) &&
        (!isObject(choice) ||
          Object.keys(choice).join() !== 'enroll_status' ||
          !metaEnrollStatuses.includes(choice.enroll_status as string)),
    )
    .map(([key]) => key)
    .sort();
  rules.rule(field, () => {
    if (unchosen.length)
      throw new MirrorError(
        'META_ADVANTAGE_CREATIVE_CHOICE_REQUIRED',
        'Each Advantage+ creative feature the request lists needs an explicit choice, {enroll_status: OPT_IN} or {enroll_status: OPT_OUT}, and nothing else.',
        {
          field: field + '.' + unchosen[0] + '.enroll_status',
          features: unchosen,
          allowed: [...metaEnrollStatuses],
          source: metaCreativeFeaturesSource,
          next_action:
            'Ask the user, for each feature in details.features, whether Meta may apply it to this creative: set its enroll_status to OPT_IN or OPT_OUT, or leave the feature out, and prepare a new review. Never choose for them.',
        },
      );
  });
  rules.done();
}

/**
 * What the review of a new creative says about Advantage+ creative features: each choice the request makes, or, at
 * v26.0, that it makes none and how to choose. Undefined for every other request.
 */
export function metaCreativeFeaturesImpact(plan: CompiledRequest): JsonObject | undefined {
  if (!creativeCreate(plan) || pathVersion(plan.path) !== reviewedVersion) return undefined;
  const body = isObject(plan.body) ? plan.body : {},
    features = choices(body.degrees_of_freedom_spec);
  if (!features)
    return {
      chosen: false,
      field,
      note: 'This creative chooses no Advantage+ creative feature, so Meta applies its own setting to each, which Meta does not document for creatives made through the API. To choose, ask the user and set an enroll_status of OPT_IN or OPT_OUT for each feature in degrees_of_freedom_spec.creative_features_spec, then prepare a new review.',
      source: metaCreativeFeaturesSource,
    };
  const by = (status: string) =>
    Object.entries(features)
      .filter(([, choice]) => isObject(choice) && choice.enroll_status === status)
      .map(([key]) => key)
      .sort();
  return {
    chosen: true,
    field,
    opted_in: by('OPT_IN'),
    opted_out: by('OPT_OUT'),
    effect:
      'Meta may apply the opted-in Advantage+ creative features when it shows this creative, and does not apply the opted-out ones.',
    unlisted:
      'A feature the request does not list keeps Meta’s own setting, which Meta does not document for creatives made through the API; verification reports what Meta shows for it.',
    sdk_tag: metaCreativeFeatureSdkTag,
    source: metaCreativeFeaturesSource,
  };
}

/** The creative impact of a new Meta creative: its shop destination and its Advantage+ creative feature choices. */
export function metaCreativeImpact(plan: CompiledRequest, state: unknown[] = []): JsonObject | undefined {
  const shop = metaShopDestinationImpact(plan),
    features = metaCreativeFeaturesImpact(plan),
    body = creativeCreate(plan) && isObject(plan.body) ? plan.body : {},
    rows = isObject(body.asset_feed_spec) ? metaPlacementAssets(body.asset_feed_spec) : undefined,
    uncovered = isObject(body.asset_feed_spec) ? metaUncoveredPlacements(body.asset_feed_spec) : [];
  const base = features ? {...(shop ?? {provider: 'meta'}), creative_features: features} : shop;
  // The other sets the creative shows (boosted_product_set_id, creative_sourcing_spec.associated_product_set_id) and an
  // OPT_IN to contextual multi-advertiser ads, named in the review (lead review S2-2, S3-7).
  const own = state[1],
    source = isObject(own) && isObject(own.creative_source) ? own.creative_source : {},
    assets = isObject(source.assets) ? source.assets : {},
    others = Array.isArray(assets.related_product_sets) ? assets.related_product_sets.filter(isObject) : [],
    template =
      isObject(body.object_story_spec) && isObject(body.object_story_spec.template_data)
        ? body.object_story_spec.template_data
        : {},
    sponsor =
      isObject(template.sponsorship_info) && typeof template.sponsorship_info.sponsor_name === 'string'
        ? template.sponsorship_info.sponsor_name
        : undefined,
    extra: JsonObject = {
      ...(others.length
        ? {
            related_product_sets: others.map(set => ({
              product_set_id: set.id,
              note: isObject(set.shared_in)
                ? 'Its catalog is shared in: it belongs to business ' +
                  String(set.shared_in.owner ?? 'unknown') +
                  ', not to the ad account’s business.'
                : 'Read as belonging to a catalog of the ad account’s business.',
            })),
          }
        : {}),
      // Which proof of the Instagram identity applied (the Page's own link is returned only to a login with instagram_basic).
      ...(source.instagram_user_id !== undefined
        ? {
            instagram_identity:
              'Instagram account ' +
              String(source.instagram_user_id) +
              (source.instagram_proof === 'ad_account_list_and_page_link'
                ? ' is listed for this ad account and Meta returned it as the Page’s Instagram link.'
                : ' is listed for this ad account; Meta did not return the Page’s Instagram link.'),
          }
        : {}),
      // An identity the review took from the ad account's own attachments or list because the request left it out (r25-auto-meta-snap):
      // each as AMCP's sentence, naming the ID only. A lead form is never taken: it would change what the creative is.
      ...(metaIdentityFound.has(plan) ? {found_automatically: metaIdentityFound.get(plan)} : {}),
      // sponsorship_info shows another brand on the ad: the review says whose (r25-meta-creative-coverage addendum).
      ...(sponsor ? {sponsor: 'Sponsor shown on the ad: ' + sponsor} : {}),
      // image_template_id: no read of a template exists; Meta itself refuses one that is not the product set's catalog's.
      ...(isObject(body.creative_sourcing_spec) && isObject(body.creative_sourcing_spec.product_media_metadata_spec)
        ? {
            image_template:
              'Image template ' +
              String(body.creative_sourcing_spec.product_media_metadata_spec.image_template_id) +
              ' is applied to the products of catalog ' +
              String(isObject(assets.product_set) ? assets.product_set.catalog : 'unknown') +
              '; AMCP cannot read a template, Meta checks that it belongs to that catalog and refuses it otherwise.',
          }
        : {}),
      // The apps the creative links, with the Application each was read as (app_link_spec).
      ...(Array.isArray(assets.apps) && assets.apps.length
        ? {
            apps: assets.apps
              .filter(isObject)
              .map(a => String(a.key) + ' is application ' + String(a.application_id) + ' of the ad account'),
          }
        : {}),
      ...(isObject(body.contextual_multi_ads) && body.contextual_multi_ads.enroll_status === 'OPT_IN'
        ? {
            contextual_multi_ads:
              'OPT_IN enrols this ad in contextual multi-advertiser ads, which show it with ads of other advertisers.',
          }
        : {}),
    };
  if (rows)
    return {
      ...(base ?? {provider: 'meta'}),
      ...extra,
      placement_assets: rows,
      placement_note:
        'Each rule shows its assets on the placements it lists. Feed placements show a 1:1 image best and Stories and Reels 9:16; the ratio_hint is advice, not a check.',
      ...(uncovered.length
        ? {
            uncovered_placements: uncovered,
            uncovered_note:
              'Advice, not a check: these placements of the listed platforms are in no rule, and Meta does not document what it shows there.',
          }
        : {}),
    };
  if (body.product_set_id !== undefined) {
    // The set's catalog, when it is shared in with the account's business: the state names the owning business (r25-meta-catalog-writes).
    const set = isObject(assets.product_set) ? assets.product_set : {},
      shared = isObject(set.shared_in) ? set.shared_in : undefined;
    return {
      ...(base ?? {provider: 'meta'}),
      ...extra,
      catalog_creative: {
        product_set_id: body.product_set_id,
        note: shared
          ? 'This creative shows the products of this set. Its catalog is shared in: it belongs to business ' +
            String(shared.owner ?? 'unknown') +
            ', not to the ad account’s business.'
          : 'This creative shows the products of this set; the set was read as belonging to a catalog of the ad account’s business.',
        ...(shared ? {shared_in: {owner_business: shared.owner ?? null}} : {}),
      },
    };
  }
  return Object.keys(extra).length ? {...(base ?? {provider: 'meta'}), ...extra} : base;
}

/**
 * What a creative's read-back shows for the features the request did not list (Meta's own settings), so the review's
 * open question is answered by evidence. Undefined when the request chose no feature or the read shows no other one.
 */
export function metaCreativeFeaturesObserved(expected: JsonObject, actual: unknown): JsonObject | undefined {
  const asked = choices(expected.degrees_of_freedom_spec),
    read = isObject(actual) ? choices(actual.degrees_of_freedom_spec) : undefined;
  if (!asked || !read) return undefined;
  // The read is provider text kept in the receipt: only feature-shaped names and enum-shaped settings are kept.
  const others = Object.keys(read)
    .filter(key => !Object.hasOwn(asked, key) && /^[a-z][a-z0-9_]{0,63}$/.test(key))
    .sort()
    .slice(0, 100)
    .map(key => {
      const choice = read[key],
        status = isObject(choice) ? choice.enroll_status : undefined;
      return [key, typeof status === 'string' && /^[A-Z][A-Z_]{0,31}$/.test(status) ? status : null];
    });
  return others.length
    ? {
        provider_creative_features: Object.fromEntries(others),
        provider_creative_features_note:
          'Meta shows these Advantage+ creative features for the creative although the request did not list them; their settings are Meta’s own.',
      }
    : undefined;
}

// Wave 4c round 6 (w4c-arc6-versions): the creative contract's check, moved from src/creative-validation.ts (which
// keeps the contract's fields, destination and changelog that src/provider-contracts.ts states) so that the shared
// module imports no Meta module; Meta's write shape and preflight call it.
const numeric = (v: unknown) => typeof v === 'string' && /^[1-9][0-9]*$/.test(v);
/**
 * The identities a creative's review filled in from the ad account's own attachments and live lists (r25-auto-meta-snap): the sentences the
 * review shows ("<label> <id>, found automatically: <the read>", the ID only: a name is the platform's text), kept by the plan object of that
 * prepare and never in the review's state, which is read again at execute with the value already in the request and must be the same.
 */
export const metaIdentityFound = new WeakMap<object, string[]>();
/** What a plan's review took from the stored attachments rather than the live list (`page`, `instagram`): a stale one is refused in words that say so. */
export const metaStoredFill = new WeakMap<object, Set<string>>();
/**
 * The one active lead form of a story's Page, kept by the plan of that prepare (r25-auto-meta-snap, the lead's D1, 2026-12-01). It is named in
 * the refusal of a link story that has no destination and asks for a lead form without naming one, never put into the request: naming a form
 * makes the creative a lead ad, which is the person's choice.
 */
export const metaLeadFormHint = new WeakMap<object, string>();
/** That refusal with the form named (ID only), when the review found one; any other refusal as it was. */
export function withLeadFormHint(plan: object, error: unknown): unknown {
  const form = metaLeadFormHint.get(plan);
  if (!form || !(error instanceof MirrorError)) return error;
  // The missing link is on the top level when it is the refusal's own, and on its entry of `violations` when other rules broke too.
  const entries: JsonObject[] = [
    error.details,
    ...(Array.isArray(error.details.violations) ? error.details.violations : []),
  ];
  const asksLink = entries.some(
    d =>
      (d.code ?? error.code) === 'CREATIVE_INPUT_REQUIRED' &&
      Array.isArray(d.missing_fields) &&
      d.missing_fields.includes('object_story_spec.link_data.link'),
  );
  if (!asksLink) return error;
  return new MirrorError(
    error.code,
    error.message +
      ' This Page has one active lead form, ' +
      form +
      ': send it as call_to_action.value.lead_gen_form_id to make a lead ad.',
    {...error.details, lead_form_id: form},
    error.status,
    error.retryable,
  );
}
/**
 * Separate existing Instagram media from Facebook post IDs; never invent an identity. `path` names the Graph version.
 * `fillFromReview` is for the reviewed write (src/meta-write-shape.ts) alone: a Page story that leaves its Page out, and an
 * Instagram post that leaves its Instagram account out, pass this offline check because the review reads the ad account's own list
 * of each and takes the one it lists or refuses (src/meta-creative-state.ts); a creative is never prepared without a verified identity.
 * A plan step's contract check (src/meta-preflight.ts) reads nothing of the account, so it keeps refusing both.
 */
export function validateMetaCreative(body: JsonObject, path?: string, fillFromReview = false) {
  // r25-violations-waves-1b: each rule of the creative contract is judged, with the code the old code gave it (the answer's own code and
  // field are the first rule's). A rule that reads what another refused is gated on it.
  const set = violationSet('CREATIVE_INPUT_REQUIRED', metaCreativeCodes);
  const supported = metaCreativeFields;
  const unsupported = Object.keys(body).filter(key => !supported.includes(key));
  set.rule('request', () => {
    if (unsupported.length)
      throw new MirrorError(
        'WRITE_CONTRACT_UNAVAILABLE',
        'This creative contract supports owned Page stories, exact Facebook posts and existing Instagram media. Additional source/actor overrides and advanced creative fields need their own qualified contract.',
        {unsupported_fields: unsupported, supported_fields: supported},
      );
  });
  // The version rule of destination_spec reads a spec of the right shape.
  const destination = set.rule('destination_spec', () => {
    if (
      body.destination_spec !== undefined &&
      (!body.destination_spec ||
        typeof body.destination_spec !== 'object' ||
        Array.isArray(body.destination_spec) ||
        Object.keys(body.destination_spec).join() !== 'destination_type' ||
        !metaCreativeDestinations.includes(body.destination_spec.destination_type))
    )
      throw new MirrorError(
        'WRITE_CONTRACT_UNAVAILABLE',
        'A reviewed creative may set destination_spec only to {destination_type: WEBSITE_AND_SHOP_OPT_OUT}, which keeps it off the shop.',
        {field: 'destination_spec', allowed: metaCreativeDestinations, source: metaShopChangelog},
      );
  });
  if (destination)
    set.rule('destination_spec', () => {
      if (body.destination_spec !== undefined && Number(/^\/v(\d+)\.0\//.exec(path ?? '')?.[1] ?? 0) < 26)
        throw new MirrorError(
          'WRITE_CONTRACT_UNAVAILABLE',
          "destination_spec WEBSITE_AND_SHOP_OPT_OUT is documented from Graph API v26.0 only (Meta's v26.0 changelog); this request goes to an earlier version.",
          {field: 'destination_spec', source: metaShopChangelog},
        );
    });
  set.rule('degrees_of_freedom_spec', () => validateMetaCreativeFeatures(body.degrees_of_freedom_spec, path));
  set.rule('request', () => validateMetaSourcingAndContextual(body));
  const story =
    body.object_story_spec && typeof body.object_story_spec === 'object' && !Array.isArray(body.object_story_spec)
      ? body.object_story_spec
      : {};
  let feedHeld = true;
  if (body.asset_feed_spec !== undefined) {
    // The two rules below read the spec's own keys, so they run only when the spec held.
    feedHeld = set.rule('asset_feed_spec', () => validateMetaAssetFeedSpec(body.asset_feed_spec));
    if (feedHeld) {
      // The asset-free format-automation feed shows the products of a catalog: without a set it is a creative with no content.
      set.rule('product_set_id', () => {
        if (isFormatAutomationFeed(body.asset_feed_spec) && body.product_set_id === undefined)
          throw new MirrorError(
            'CREATIVE_INPUT_REQUIRED',
            'An asset_feed_spec of {optimization_type: FORMAT_AUTOMATION, ad_formats} needs the product_set_id it shows.',
            {field: 'product_set_id'},
          );
      });
      // The Page (and Instagram account) identify the advertiser; the content is the spec's, never also a story or a post.
      set.rule('object_story_spec', () => {
        if (
          body.object_story_id !== undefined ||
          body.source_instagram_media_id !== undefined ||
          Object.keys(story).some(
            key =>
              !['page_id', 'instagram_user_id', 'instagram_actor_id'].includes(key) &&
              !(
                key === 'template_data' &&
                isFormatAutomationFeed(body.asset_feed_spec) &&
                body.product_set_id !== undefined
              ),
          )
        )
          throw new MirrorError(
            'CREATIVE_INPUT_REQUIRED',
            'With asset_feed_spec the story holds only the Page and the Instagram account: the content is the spec’s.',
            {field: 'object_story_spec'},
          );
      });
    }
  }
  set.rule('product_set_id', () => validateMetaProductSetCreative(body, feedHeld));
  // A Page story's link_data, video_data, photo_data and text_data: allow-listed, value-checked, IDs read at review.
  set.rule('object_story_spec', () => validateMetaPageStory(story));
  const missing: string[] = [];
  set.rule('object_story_spec', () => {
    if (
      body.object_story_spec !== undefined &&
      (typeof body.object_story_spec !== 'object' ||
        body.object_story_spec === null ||
        Array.isArray(body.object_story_spec))
    )
      throw new MirrorError('CREATIVE_INPUT_REQUIRED', 'object_story_spec must be a native object.');
  });
  const identities = [body.instagram_user_id, story.instagram_user_id, story.instagram_actor_id].filter(
    v => v !== undefined,
  );
  if (identities.some(v => !numeric(v))) missing.push('instagram_user_id');
  set.rule('instagram_user_id', () => {
    if (new Set(identities).size > 1 || (body.object_story_id && Object.keys(story).length))
      throw new MirrorError(
        'CREATIVE_IDENTITY_CONFLICT',
        'Use one consistent Instagram identity and one existing post or new Page story.',
      );
  });
  if (body.source_instagram_media_id !== undefined) {
    if (!numeric(body.source_instagram_media_id)) missing.push('source_instagram_media_id');
    if (!numeric(body.instagram_user_id) && !(fillFromReview && body.instagram_user_id === undefined))
      missing.push('instagram_user_id');
    set.rule('source_instagram_media_id', () => {
      if (body.object_story_id || Object.keys(story).length)
        throw new MirrorError(
          'CREATIVE_IDENTITY_CONFLICT',
          'Choose existing Instagram media, a Facebook post, or a new Page story; do not combine these sources.',
        );
    });
  } else {
    if (!body.object_story_id && !Object.keys(story).length)
      missing.push('object_story_spec.page_id or object_story_id');
    if (
      body.object_story_id !== undefined &&
      (typeof body.object_story_id !== 'string' || !/^[1-9][0-9]*_[1-9][0-9]*$/.test(body.object_story_id))
    )
      missing.push('object_story_id (Facebook pageId_postId)');
    if (Object.keys(story).length && !numeric(story.page_id) && !(fillFromReview && story.page_id === undefined))
      missing.push('object_story_spec.page_id');
    if (isObject(story.link_data) && !story.link_data.link) missing.push('object_story_spec.link_data.link');
  }
  set.rule('identity', () => {
    if (missing.length)
      throw new MirrorError(
        'CREATIVE_INPUT_REQUIRED',
        'A Meta creative needs a verified identity: Page story, Facebook post, or existing Instagram media with its Instagram user. Link stories also need a destination URL.',
        {missing_fields: missing},
      );
  });
  set.done();
}
