import {MirrorError} from './errors.js';
import type {JsonObject} from './types.js';
import {metaMessengerStoryRemoved} from './meta-contracts.js';
import {violationSet} from './violation-set.js';

/**
 * The two creative fields r25-fr-meta-creatives qualifies (the owner's friction report A1, 2026-11-26; audit L3 M9 and
 * L3-06): `asset_feed_spec` with `asset_customization_rules` (placement asset customization) and `product_set_id` with a
 * bounded `object_story_spec.template_data` (catalog creatives). Meta's Ad Creative reference
 * (https://developers.facebook.com/docs/marketing-api/reference/ad-creative/) and its placement asset customization guide
 * (https://developers.facebook.com/docs/marketing-api/ad-creative/asset-customization-rules/) describe both. The lists
 * below are the allowlist: tests/fixtures/meta-asset-feed-spec-sdk-v26.json pins them and
 * `node tools/meta-asset-feed-spec.mjs --source-dir <the 26.0.2 adobjects files>` checks them against Meta's Python
 * Business SDK 26.0.2, as tools/meta-creative-features.mjs does for the Advantage+ features. Anything else stays refused
 * with WRITE_CONTRACT_UNAVAILABLE and the path of each unsupported field.
 */
export const metaAssetFeedKeys: readonly string[] = Object.freeze([
  'images',
  'videos',
  'bodies',
  'titles',
  'descriptions',
  'link_urls',
  'call_to_action_types',
  'ad_formats',
  'optimization_type',
  'asset_customization_rules',
]);
export const metaAssetItemKeys: Readonly<Record<string, readonly string[]>> = Object.freeze({
  images: Object.freeze(['hash', 'adlabels']),
  videos: Object.freeze(['video_id', 'thumbnail_url', 'adlabels']),
  bodies: Object.freeze(['text', 'adlabels']),
  titles: Object.freeze(['text', 'adlabels']),
  descriptions: Object.freeze(['text', 'adlabels']),
  link_urls: Object.freeze(['website_url', 'display_url', 'adlabels']),
});
/** A rule's label field and the asset list it points at. */
export const metaRuleLabels: Readonly<Record<string, string>> = Object.freeze({
  image_label: 'images',
  video_label: 'videos',
  body_label: 'bodies',
  title_label: 'titles',
  description_label: 'descriptions',
  link_url_label: 'link_urls',
});
export const metaRuleKeys: readonly string[] = Object.freeze([
  'customization_spec',
  'priority',
  ...Object.keys(metaRuleLabels),
]);
/** Placements by publisher platform: Meta's Placements reference. A rule names a position only for a platform it lists. */
export const metaPlacements: Readonly<Record<string, readonly string[]>> = Object.freeze({
  facebook: Object.freeze([
    'feed',
    'right_hand_column',
    'marketplace',
    'video_feeds',
    'story',
    'search',
    'instream_video',
    'facebook_reels',
    'profile_feed',
  ]),
  instagram: Object.freeze([
    'stream',
    'story',
    'explore',
    'reels',
    'shop',
    'profile_feed',
    'ig_search',
    'explore_home',
  ]),
  // `story` was removed by Meta on 2026-10-27 (metaMessengerStoryRemoved, src/meta-contracts.ts).
  messenger: Object.freeze(['sponsored_messages', 'messenger_home']),
  audience_network: Object.freeze(['classic', 'rewarded_video', 'instream_video']),
});
export const metaCustomizationKeys: readonly string[] = Object.freeze([
  'publisher_platforms',
  ...Object.keys(metaPlacements).map(platform => platform + '_positions'),
]);
export const metaAssetAdFormats: readonly string[] = Object.freeze([
  'SINGLE_IMAGE',
  'SINGLE_VIDEO',
  'AUTOMATIC_FORMAT',
  'CAROUSEL',
  // r25-meta-creative-contract (owner friction F1, 2026-11-30): the catalog format-automation shape names COLLECTION.
  'COLLECTION',
]);
// Language optimization stays out: it needs its own qualified contract. FORMAT_AUTOMATION is a value of AdAssetFeedSpec
// optimization_type on Meta's reference page (r25-meta-creative-contract, owner friction F1, 2026-11-30).
export const metaAssetOptimizationTypes: readonly string[] = Object.freeze([
  'PLACEMENT',
  'REGULAR',
  'FORMAT_AUTOMATION',
]);
/**
 * The fields of object_story_spec.template_data a catalog creative may set: template_data is an AdCreativeLinkData, whose 37
 * fields Meta's reference lists (https://developers.facebook.com/docs/marketing-api/reference/ad-creative-link-data/;
 * r25-meta-creative-contract, owner friction F1, 2026-11-30).
 */
export const metaTemplateDataKeys: readonly string[] = Object.freeze([
  'ad_context',
  'additional_image_index',
  'app_link_spec',
  'attachment_style',
  'boosted_product_set_id',
  'branded_content_shared_to_sponsor_status',
  'branded_content_sponsor_page_id',
  'branded_content_sponsor_relationship',
  'call_to_action',
  'caption',
  'child_attachments',
  'collection_thumbnails',
  'customization_rules_spec',
  'description',
  'event_id',
  'force_single_link',
  'format_option',
  'image_crops',
  'image_hash',
  'image_layer_specs',
  'image_overlay_spec',
  'link',
  'message',
  'multi_share_end_card',
  'multi_share_optimized',
  'name',
  'offer_id',
  'page_welcome_message',
  'picture',
  'post_click_configuration',
  'preferred_image_tags',
  'preferred_video_tags',
  'retailer_item_ids',
  'show_multiple_images',
  'sponsorship_info',
  'static_fallback_spec',
  'use_flexible_image_aspect_ratio',
]);
/** The fields of one template_data.child_attachments card: AdCreativeLinkDataChildAttachment (Meta's reference of that name). */
export const metaChildAttachmentKeys: readonly string[] = Object.freeze([
  'call_to_action',
  'caption',
  'caption_ids',
  'description',
  'image_crops',
  'image_hash',
  'link',
  'name',
  'picture',
  'referral_id',
  'static_card',
  'video_id',
]);
/** Positions that show a tall (9:16) or a square (1:1) asset best: Meta's placement specifications (a hint, never a refusal). */
const tallPositions = new Set(['story', 'reels', 'facebook_reels']),
  squarePositions = new Set(['feed', 'stream', 'profile_feed', 'video_feeds']);

const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const numeric = (v: unknown) => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const maxItems = 50,
  maxText = 2000;
const invalid = (field: string, message: string, extra: JsonObject = {}): never => {
  throw new MirrorError('CREATIVE_INPUT_REQUIRED', message, {field, ...extra});
};
/**
 * The documented codes besides CREATIVE_INPUT_REQUIRED that the rules of a creative's contract carry; a violation set of the creative contract
 * names them so that its answer lists every rule with its own code (ACCOUNT_SCOPE_MISMATCH is no creative rule and is never one of them).
 */
export const metaCreativeCodes: readonly string[] = Object.freeze([
  'WRITE_CONTRACT_UNAVAILABLE',
  'DESTINATION_REQUIRED',
  'META_PLACEMENT_UNAVAILABLE',
  'META_ADVANTAGE_CREATIVE_FEATURE_UNAVAILABLE',
  'META_ADVANTAGE_CREATIVE_CHOICE_REQUIRED',
  'CREATIVE_IDENTITY_CONFLICT',
]);
function unsupported(paths: string[], supported: readonly string[], field: string): void {
  if (paths.length)
    throw new MirrorError(
      'WRITE_CONTRACT_UNAVAILABLE',
      'The creative contract qualifies only the listed fields of ' +
        field +
        '; each other field needs its own qualified contract.',
      {unsupported_fields: paths, supported_fields: [...supported], field},
    );
}
function https(value: unknown, field: string): void {
  let url: URL | undefined;
  try {
    url = typeof value === 'string' ? new URL(value) : undefined;
  } catch {
    url = undefined;
  }
  if (!url || url.protocol !== 'https:' || url.username || url.password)
    throw new MirrorError('DESTINATION_REQUIRED', 'Use an HTTPS destination without embedded credentials.', {field});
}
const text = (value: unknown, field: string) => {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > maxText)
    invalid(field, field + ' is a non-empty text of at most ' + maxText + ' bytes.');
};
const labelNames = (item: JsonObject, field: string): string[] => {
  if (item.adlabels === undefined) return [];
  if (!Array.isArray(item.adlabels) || !item.adlabels.length || item.adlabels.length > 10)
    invalid(field + '.adlabels', 'adlabels lists 1 to 10 labels, each {name}.');
  return item.adlabels.map((label: unknown, i: number) => {
    if (!isObject(label) || typeof label.name !== 'string' || !label.name.trim() || label.name.length > 100)
      invalid(field + '.adlabels[' + i + ']', 'A label is {name}, a non-empty text of at most 100 characters.');
    return (label as JsonObject).name as string;
  });
};
const present = (v: unknown) => v !== undefined;

/**
 * The creative's asset_feed_spec (placement asset customization): only the pinned keys, every referenced label carried by
 * an asset of the right kind, at least two rules each with a customization_spec (r25-fr-meta-fix, 2026-11-29: Meta's
 * placement asset customization guide, https://developers.facebook.com/docs/marketing-api/dynamic-creative/placement-asset-customization/,
 * marks customization_spec Required and asks for more than one rule; its asset customization rules page,
 * https://developers.facebook.com/documentation/ads-commerce/marketing-api/ad-creative/asset-feed-spec/asset-customization-rules,
 * says at least two; publisher_platforms is required and each <platform>_positions is required when its platform is
 * listed; a live send with a default rule got code 100 subcode 1487390), only Meta's placements, and https destinations. Whether the images and videos belong to the account is read at
 * review (src/meta-creative-state.ts).
 */
export function validateMetaAssetFeedSpec(spec: unknown): void {
  if (!isObject(spec)) invalid('asset_feed_spec', 'asset_feed_spec must be a native object.');
  const feed = spec as JsonObject,
    bad: string[] = [];
  for (const key of Object.keys(feed)) if (!metaAssetFeedKeys.includes(key)) bad.push('asset_feed_spec.' + key);
  for (const [kind, keys] of Object.entries(metaAssetItemKeys))
    if (Array.isArray(feed[kind]))
      (feed[kind] as unknown[]).forEach((item, i) => {
        if (!isObject(item)) return;
        for (const key of Object.keys(item))
          if (!keys.includes(key)) bad.push('asset_feed_spec.' + kind + '[' + i + '].' + key);
        if (Array.isArray(item.adlabels))
          item.adlabels.forEach((label: unknown, j: number) => {
            if (isObject(label))
              for (const key of Object.keys(label))
                if (key !== 'name') bad.push('asset_feed_spec.' + kind + '[' + i + '].adlabels[' + j + '].' + key);
          });
      });
  if (Array.isArray(feed.asset_customization_rules))
    feed.asset_customization_rules.forEach((rule: unknown, i: number) => {
      if (!isObject(rule)) return;
      const at = 'asset_feed_spec.asset_customization_rules[' + i + ']';
      for (const key of Object.keys(rule)) if (!metaRuleKeys.includes(key)) bad.push(at + '.' + key);
      if (isObject(rule.customization_spec))
        for (const key of Object.keys(rule.customization_spec))
          if (!metaCustomizationKeys.includes(key)) bad.push(at + '.customization_spec.' + key);
    });
  // r25-violations-waves-1b: every rule of the spec is judged; its refusals carry three documented codes (the set's default and the others
  // of `metaCreativeCodes`), and the first refusal keeps the code the old code threw first. A rule that reads what another refused is gated.
  const set = violationSet('CREATIVE_INPUT_REQUIRED', metaCreativeCodes);
  set.rule('asset_feed_spec', () => unsupported(bad, metaAssetFeedKeys, 'asset_feed_spec'));

  const names: Record<string, Set<string>> = {},
    listed: Record<string, boolean> = {};
  let itemsHeld = true;
  for (const kind of Object.keys(metaAssetItemKeys)) {
    const list = feed[kind];
    names[kind] = new Set();
    listed[kind] = true;
    if (list === undefined) continue;
    const field = 'asset_feed_spec.' + kind;
    // The list's shape is the guard of its items.
    if (
      !(listed[kind] = set.rule(field, () => {
        if (!Array.isArray(list) || !list.length || list.length > maxItems)
          invalid(field, field + ' lists 1 to ' + maxItems + ' items.');
      }))
    ) {
      itemsHeld = false;
      continue;
    }
    (list as unknown[]).forEach((item, i) => {
      const at = field + '[' + i + ']';
      if (
        !set.rule(at, () => {
          if (!isObject(item)) invalid(at, 'Each item of ' + field + ' is a native object.');
        })
      ) {
        itemsHeld = false;
        return;
      }
      const it = item as JsonObject;
      const ok = [
        set.rule(at + '.hash', () => {
          if (kind === 'images' && !(typeof it.hash === 'string' && /^[A-Za-z0-9]{8,64}$/.test(it.hash)))
            invalid(at + '.hash', 'Use the exact image hash Meta returned for this ad account.');
        }),
      ];
      if (kind === 'videos') {
        ok.push(
          set.rule(at + '.video_id', () => {
            if (!numeric(it.video_id))
              invalid(at + '.video_id', 'Use the video ID from this ad account’s library, as text.');
          }),
        );
        if (present(it.thumbnail_url))
          ok.push(set.rule(at + '.thumbnail_url', () => https(it.thumbnail_url, at + '.thumbnail_url')));
      }
      if (['bodies', 'titles', 'descriptions'].includes(kind))
        ok.push(set.rule(at + '.text', () => text(it.text, at + '.text')));
      if (kind === 'link_urls') {
        ok.push(set.rule(at + '.website_url', () => https(it.website_url, at + '.website_url')));
        if (present(it.display_url))
          ok.push(set.rule(at + '.display_url', () => text(it.display_url, at + '.display_url')));
      }
      let labels: string[] = [];
      ok.push(
        set.rule(at + '.adlabels', () => {
          labels = labelNames(it, at);
        }),
      );
      for (const name of labels) names[kind]!.add(name);
      if (!ok.every(Boolean)) itemsHeld = false;
    });
  }
  // The catalog format-automation shape carries ad_formats and no assets (owner friction F1, 2026-11-30). The rule reads both lists, so it
  // runs only when they were well-formed.
  const formatOnly = feed.optimization_type === 'FORMAT_AUTOMATION' && Array.isArray(feed.ad_formats);
  if (listed.images && listed.videos)
    set.rule('asset_feed_spec', () => {
      if (!feed.images?.length && !feed.videos?.length && !formatOnly)
        invalid(
          'asset_feed_spec',
          'asset_feed_spec lists at least one image or video, unless it is {optimization_type: FORMAT_AUTOMATION, ad_formats}.',
        );
    });
  if (present(feed.call_to_action_types))
    set.rule('asset_feed_spec.call_to_action_types', () => {
      const list = feed.call_to_action_types;
      if (
        !Array.isArray(list) ||
        !list.length ||
        list.length > 5 ||
        list.some(v => !/^[A-Z][A-Z_]{0,63}$/.test(String(v)))
      )
        invalid('asset_feed_spec.call_to_action_types', 'call_to_action_types lists 1 to 5 call-to-action codes.');
    });
  if (present(feed.ad_formats))
    set.rule('asset_feed_spec.ad_formats', () => {
      const list = feed.ad_formats;
      if (!Array.isArray(list) || !list.length || list.some(v => !metaAssetAdFormats.includes(v)))
        invalid('asset_feed_spec.ad_formats', 'ad_formats lists only', {allowed: [...metaAssetAdFormats]});
    });
  if (present(feed.optimization_type))
    set.rule('asset_feed_spec.optimization_type', () => {
      if (!metaAssetOptimizationTypes.includes(feed.optimization_type as string))
        invalid('asset_feed_spec.optimization_type', 'optimization_type is one of the qualified values.', {
          allowed: [...metaAssetOptimizationTypes],
        });
    });
  if (feed.asset_customization_rules === undefined) return set.done();
  const rules = feed.asset_customization_rules,
    field = 'asset_feed_spec.asset_customization_rules';
  if (
    !set.rule(field, () => {
      if (!Array.isArray(rules) || rules.length < 2 || rules.length > maxItems)
        invalid(
          field,
          field + ' lists 2 to ' + maxItems + ' rules: Meta refuses an asset_feed_spec with fewer than two.',
        );
    })
  )
    return set.done();
  (rules as unknown[]).forEach((rule, i) => {
    const at = field + '[' + i + ']';
    if (
      !set.rule(at, () => {
        if (!isObject(rule)) invalid(at, 'Each rule is a native object.');
      })
    )
      return;
    const r = rule as JsonObject,
      labels = Object.keys(metaRuleLabels).filter(key => present(r[key]));
    set.rule(at, () => {
      if (!labels.length) invalid(at, 'A rule names the asset it shows with a label (image_label, video_label, …).');
    });
    for (const key of labels) {
      const label = r[key];
      // The label must exist among the assets, which is judged only when the assets' own labels were well-formed.
      const shaped = set.rule(at + '.' + key, () => {
        if (!isObject(label) || Object.keys(label).join() !== 'name' || typeof label.name !== 'string')
          invalid(at + '.' + key, key + ' is {name}.');
      });
      if (shaped && itemsHeld && listed[metaRuleLabels[key]!])
        set.rule(at + '.' + key, () => {
          if (!names[metaRuleLabels[key]!]!.has((label as JsonObject).name as string))
            invalid(
              at + '.' + key,
              'No ' +
                metaRuleLabels[key] +
                ' asset carries the label ' +
                JSON.stringify((label as JsonObject).name) +
                '.',
              {label: (label as JsonObject).name},
            );
        });
    }
    set.rule(at + '.priority', () => {
      if (present(r.priority) && !(Number.isInteger(r.priority) && (r.priority as number) >= 1))
        invalid(at + '.priority', 'priority is a whole number from 1.');
    });
    set.rule(at + '.customization_spec', () => placementSpec(r.customization_spec, at + '.customization_spec'));
  });
  set.done();
}

/** One customization_spec: known platforms, each <platform>_positions required for its platform and known (asset rules and customization_rules_spec). */
function placementSpec(cs: unknown, field: string): void {
  if (!isObject(cs) || !Object.keys(cs).length)
    invalid(field, 'Every rule needs a customization_spec naming the placements it covers.');
  const platforms = (cs as JsonObject).publisher_platforms;
  if (
    !Array.isArray(platforms) ||
    !platforms.length ||
    platforms.some(p => typeof p !== 'string' || !Object.hasOwn(metaPlacements, p))
  )
    invalid(field + '.publisher_platforms', 'publisher_platforms lists known platforms.', {
      allowed: Object.keys(metaPlacements),
    });
  for (const platform of Object.keys(metaPlacements)) {
    const key = platform + '_positions',
      positions = (cs as JsonObject)[key];
    if (positions === undefined) {
      // Meta: each <platform>_positions is required when its platform is in publisher_platforms.
      if (platforms.includes(platform))
        invalid(field + '.' + key, key + ' is required when ' + platform + ' is in publisher_platforms.');
      continue;
    }
    if (!platforms.includes(platform))
      invalid(field + '.' + key, key + ' needs ' + platform + ' in publisher_platforms.');
    if (platform === 'messenger' && Array.isArray(positions) && positions.includes('story'))
      throw metaMessengerStoryRemoved(field + '.' + key);
    if (!Array.isArray(positions) || !positions.length || positions.some(p => !metaPlacements[platform]!.includes(p)))
      invalid(field + '.' + key, key + ' lists known placements.', {allowed: [...metaPlacements[platform]!]});
  }
}

/** The creative's template_data and product_set_id: both or neither, an owned set is read at review. */
export function validateMetaProductSetCreative(body: JsonObject, feedHeld = true): void {
  const story = isObject(body.object_story_spec) ? body.object_story_spec : {},
    data = story.template_data,
    set = body.product_set_id;
  if (set === undefined && data === undefined) return;
  // r25-violations-waves-1b: the pairing of set and data, and the data's own rules, are each judged (several documented codes, see
  // `metaCreativeCodes`). Only a missing or non-object template_data stops the rest: every later rule reads it.
  const rules = violationSet('CREATIVE_INPUT_REQUIRED', metaCreativeCodes);
  if (set !== undefined) {
    rules.rule('product_set_id', () => {
      if (!numeric(set)) invalid('product_set_id', 'Use the product set ID, as text.');
    });
  } else
    rules.rule('product_set_id', () =>
      invalid('product_set_id', 'object_story_spec.template_data needs the product_set_id it shows.'),
    );
  if (set !== undefined && data === undefined)
    rules.rule('object_story_spec.template_data', () =>
      invalid(
        'object_story_spec.template_data',
        'A catalog creative needs object_story_spec.template_data with its link.',
      ),
    );
  if (data !== undefined && !isObject(data))
    rules.rule('object_story_spec.template_data', () =>
      invalid('object_story_spec.template_data', 'template_data must be a native object.'),
    );
  if (!isObject(data)) return rules.done();
  const td = data as JsonObject;
  rules.rule('object_story_spec.template_data', () =>
    unsupported(
      Object.keys(td)
        .filter(key => !metaTemplateDataKeys.includes(key) || metaTemplateUncheckedIdKeys.includes(key))
        .map(key => 'object_story_spec.template_data.' + key),
      metaTemplateDataKeys.filter(key => !metaTemplateUncheckedIdKeys.includes(key)),
      'object_story_spec.template_data',
    ),
  );
  rules.rule('object_story_spec', () => {
    if (
      Object.keys(story).some(
        key => !['page_id', 'instagram_user_id', 'instagram_actor_id', 'template_data'].includes(key),
      )
    )
      invalid(
        'object_story_spec',
        'A catalog creative’s story holds the Page, the Instagram account and template_data only.',
      );
  });
  // A catalog creative may carry the format-automation feed (ad_formats, no assets) beside its template_data (owner friction F1, 2026-11-30).
  rules.rule('product_set_id', () => {
    if (
      // A feed that its own check refused is not also called a second source (`feedHeld` is that check's result).
      (feedHeld && body.asset_feed_spec !== undefined && !isFormatAutomationFeed(body.asset_feed_spec)) ||
      body.object_story_id !== undefined ||
      body.source_instagram_media_id !== undefined
    )
      invalid(
        'product_set_id',
        'A catalog creative is its own source: do not combine it with a post, media or asset_feed_spec.',
      );
  });
  rules.rule('object_story_spec.template_data.link', () => {
    if (td.link === undefined)
      invalid('object_story_spec.template_data.link', 'template_data.link is the destination, over https.');
    https(td.link, 'object_story_spec.template_data.link');
  });
  rules.rule('object_story_spec.template_data', () => linkDataValues(td, 'object_story_spec.template_data.', {}));
  rules.done();
}

/** What a call to action may carry beyond {link}: only a Page-story link_data or video_data has the Page (ctx.pageId). */
type LinkCtx = {pageId?: string; rich?: boolean};
/**
 * The values of an AdCreativeLinkData (template_data of a catalog creative, link_data of a Page story): every field is
 * value-checked and the IDs inside it are collected by metaCreativeAssetIds for the ownership reads at review.
 */
function linkDataValues(td: JsonObject, tdAt: string, ctx: LinkCtx): void {
  // r25-violations-waves-1b: every field is judged and the refusal lists each, with its own code where the rule has one (see
  // `metaCreativeCodes`). The fields are independent; only a card's shape is the guard of that card's own fields.
  const set = violationSet('CREATIVE_INPUT_REQUIRED', metaCreativeCodes);
  const rule = (key: string, check: () => void) => set.rule(tdAt + key, check);
  if (td.boosted_product_set_id !== undefined)
    rule('boosted_product_set_id', () => {
      if (!numeric(td.boosted_product_set_id))
        invalid(tdAt + 'boosted_product_set_id', 'Use the product set ID, as text.');
    });
  for (const key of ['automated_product_tags', 'is_local_expansion', 'smart_pse_enabled'])
    if (td[key] !== undefined)
      rule(key, () => {
        if (typeof td[key] !== 'boolean') invalid(tdAt + key, key + ' is true or false.');
      });
  for (const key of ['message', 'name', 'description', 'caption'])
    if (td[key] !== undefined) rule(key, () => text(td[key], tdAt + key));
  for (const key of ['multi_share_end_card', 'multi_share_optimized', 'show_multiple_images', 'force_single_link'])
    if (td[key] !== undefined)
      rule(key, () => {
        if (typeof td[key] !== 'boolean') invalid(tdAt + key, key + ' is true or false.');
      });
  if (td.image_hash !== undefined) rule('image_hash', () => imageHash(td.image_hash, tdAt + 'image_hash'));
  if (td.picture !== undefined) rule('picture', () => https(td.picture, tdAt + 'picture'));
  // Every other accepted field is value-checked here, so none passes by its name alone (lead review S2-3).
  for (const key of ['page_welcome_message', 'ad_context'])
    if (td[key] !== undefined) rule(key, () => text(td[key], tdAt + key));
  if (td.additional_image_index !== undefined)
    rule('additional_image_index', () => {
      if (!integer(td.additional_image_index, 0, 100))
        invalid(tdAt + 'additional_image_index', 'additional_image_index is a whole number from 0 to 100.');
    });
  if (td.use_flexible_image_aspect_ratio !== undefined)
    rule('use_flexible_image_aspect_ratio', () => {
      if (typeof td.use_flexible_image_aspect_ratio !== 'boolean')
        invalid(tdAt + 'use_flexible_image_aspect_ratio', 'use_flexible_image_aspect_ratio is true or false.');
    });
  if (td.format_option !== undefined)
    rule('format_option', () => {
      if (!metaFormatOptions.includes(td.format_option as string))
        invalid(tdAt + 'format_option', 'format_option is one of Meta’s values.', {allowed: metaFormatOptions});
    });
  if (td.attachment_style !== undefined)
    rule('attachment_style', () => {
      if (!(typeof td.attachment_style === 'string' && /^[a-z_]{1,32}$/.test(td.attachment_style)))
        invalid(tdAt + 'attachment_style', 'attachment_style is a lowercase enum value.');
    });
  for (const key of ['retailer_item_ids', 'preferred_image_tags', 'preferred_video_tags'])
    if (td[key] !== undefined) rule(key, () => stringList(td[key], tdAt + key, 100));
  if (td.image_crops !== undefined) rule('image_crops', () => imageCrops(td.image_crops, tdAt + 'image_crops'));
  if (td.image_layer_specs !== undefined)
    rule('image_layer_specs', () => imageLayers(td.image_layer_specs, tdAt + 'image_layer_specs'));
  if (td.static_fallback_spec !== undefined)
    rule('static_fallback_spec', () => staticFallback(td.static_fallback_spec, tdAt + 'static_fallback_spec'));
  if (td.image_overlay_spec !== undefined)
    rule('image_overlay_spec', () => imageOverlay(td.image_overlay_spec, tdAt + 'image_overlay_spec'));
  if (td.post_click_configuration !== undefined)
    rule('post_click_configuration', () => postClick(td.post_click_configuration, tdAt + 'post_click_configuration'));
  if (td.app_link_spec !== undefined)
    rule('app_link_spec', () => appLinkSpec(td.app_link_spec, tdAt + 'app_link_spec'));
  if (td.sponsorship_info !== undefined)
    rule('sponsorship_info', () => sponsorshipInfo(td.sponsorship_info, tdAt + 'sponsorship_info'));
  if (td.customization_rules_spec !== undefined)
    rule('customization_rules_spec', () =>
      customizationRules(td.customization_rules_spec, tdAt + 'customization_rules_spec'),
    );
  if (td.collection_thumbnails !== undefined)
    rule('collection_thumbnails', () =>
      collectionThumbnails(td.collection_thumbnails, tdAt + 'collection_thumbnails', td.child_attachments),
    );
  if (td.child_attachments !== undefined) {
    const at = tdAt + 'child_attachments',
      cards = td.child_attachments;
    if (
      set.rule(at, () => {
        if (!Array.isArray(cards) || !cards.length || cards.length > 10)
          invalid(at, 'child_attachments lists 1 to 10 cards (Meta: 2 to 5, up to 10 with multi_share_optimized).');
      })
    )
      (cards as unknown[]).forEach((item, i) => {
        const here = at + '[' + i + ']';
        // A card that is no object is the guard of its own fields alone.
        if (
          !set.rule(here, () => {
            if (!isObject(item)) invalid(here, 'Each child attachment is a native object.');
          })
        )
          return;
        const card = item as JsonObject,
          cardRule = (key: string, check: () => void) => set.rule(here + '.' + key, check);
        cardRule('keys', () =>
          unsupported(
            Object.keys(card)
              .filter(key => !metaChildAttachmentKeys.includes(key) || metaChildUncheckedIdKeys.includes(key))
              .map(key => here + '.' + key),
            metaChildAttachmentKeys.filter(key => !metaChildUncheckedIdKeys.includes(key)),
            here,
          ),
        );
        if (card.video_id !== undefined)
          cardRule('video_id', () => {
            if (!numeric(card.video_id))
              invalid(here + '.video_id', 'Use the video ID from this ad account’s library, as text.');
          });
        if (card.image_hash !== undefined)
          cardRule('image_hash', () => imageHash(card.image_hash, here + '.image_hash'));
        if (card.image_crops !== undefined)
          cardRule('image_crops', () => imageCrops(card.image_crops, here + '.image_crops'));
        if (card.picture !== undefined) cardRule('picture', () => https(card.picture, here + '.picture'));
        if (card.link !== undefined) cardRule('link', () => https(card.link, here + '.link'));
        for (const key of ['name', 'description', 'caption'])
          if (card[key] !== undefined) cardRule(key, () => text(card[key], here + '.' + key));
        if (card.static_card !== undefined)
          cardRule('static_card', () => {
            if (typeof card.static_card !== 'boolean') invalid(here + '.static_card', 'static_card is true or false.');
          });
        if (card.call_to_action !== undefined)
          cardRule('call_to_action', () => callToAction(card.call_to_action, here + '.call_to_action', ctx));
      });
  }
  if (td.call_to_action !== undefined)
    rule('call_to_action', () => callToAction(td.call_to_action, tdAt + 'call_to_action', ctx));
  set.done();
}

/** The SDK 26.0.2 fields of AdCreativeLinkData that a Page story's link_data may carry (the 37 of template_data and 3 more). */
const metaLinkDataKeys = [...metaTemplateDataKeys, 'automated_product_tags', 'is_local_expansion', 'smart_pse_enabled'];
/** AdCreativeVideoData (SDK 26.0.2 adcreativevideodata.py). `targeting` (a Targeting object with audience IDs) is an API limit: refused by path. */
const metaVideoDataKeys = [
  'additional_image_index',
  'call_to_action',
  'collection_thumbnails',
  'customization_rules_spec',
  'image_hash',
  'image_url',
  'link_description',
  'message',
  'page_welcome_message',
  'post_click_configuration',
  'retailer_item_ids',
  'title',
  'video_id',
];
/** AdCreativePhotoData (SDK 26.0.2 adcreativephotodata.py). */
const metaPhotoDataKeys = ['caption', 'image_hash', 'page_welcome_message', 'url'];
/** The members of object_story_spec a Page story may carry (AdCreativeObjectStorySpec, SDK 26.0.2). */
const metaStoryKeys = [
  'page_id',
  'instagram_user_id',
  'instagram_actor_id',
  'link_data',
  'video_data',
  'photo_data',
  'text_data',
  'template_data',
];
/**
 * The Page-story members link_data, video_data, photo_data and text_data, checked as template_data is: an allow-list of the
 * SDK 26.0.2 fields (adcreativelinkdata.py, adcreativevideodata.py, adcreativephotodata.py, adcreativetextdata.py), every value
 * shape-checked, and every ID collected for an ownership read (metaCreativeAssetIds). Refused by exact path as API limits (no
 * documented read ties them to the advertiser): the branded-content fields, event_id and offer_id, video_data.targeting
 * (audience IDs), object_story_spec.product_data and whats_app_business_phone_number.
 */
export function validateMetaPageStory(story: JsonObject): void {
  const at = 'object_story_spec';
  // Every non-empty story is allow-listed, so product_data, a WhatsApp number or an unknown member is refused even with no link_data.
  if (!Object.keys(story).length) return;
  unsupported(
    Object.keys(story)
      .filter(key => !metaStoryKeys.includes(key))
      .map(key => at + '.' + key),
    metaStoryKeys,
    at,
  );
  const ctx: LinkCtx = {pageId: typeof story.page_id === 'string' ? story.page_id : undefined, rich: true};
  const part = (key: string, keys: readonly string[], unchecked: readonly string[]): JsonObject | undefined => {
    const v = story[key];
    if (v === undefined) return undefined;
    const here = at + '.' + key;
    if (!isObject(v)) invalid(here, key + ' must be a native object.');
    unsupported(
      Object.keys(v as JsonObject)
        .filter(k => !keys.includes(k) || unchecked.includes(k))
        .map(k => here + '.' + k),
      keys.filter(k => !unchecked.includes(k)),
      here,
    );
    return v as JsonObject;
  };
  const link = part('link_data', metaLinkDataKeys, metaTemplateUncheckedIdKeys);
  if (link) {
    // A missing link is reported with the other missing fields by validateMetaCreative (missing_fields), as before.
    if (link.link !== undefined) https(link.link, at + '.link_data.link');
    linkDataValues(link, at + '.link_data.', ctx);
  }
  const video = part('video_data', metaVideoDataKeys, []);
  if (video) {
    const here = at + '.video_data.';
    if (!numeric(video.video_id))
      invalid(here + 'video_id', 'Use the video ID from this ad account’s library, as text.');
    if (video.image_hash !== undefined) imageHash(video.image_hash, here + 'image_hash');
    if (video.image_url !== undefined) https(video.image_url, here + 'image_url');
    for (const key of ['link_description', 'message', 'page_welcome_message', 'title'])
      if (video[key] !== undefined) text(video[key], here + key);
    if (video.additional_image_index !== undefined && !integer(video.additional_image_index, 0, 100))
      invalid(here + 'additional_image_index', 'additional_image_index is a whole number from 0 to 100.');
    if (video.retailer_item_ids !== undefined) stringList(video.retailer_item_ids, here + 'retailer_item_ids', 100);
    if (video.post_click_configuration !== undefined)
      postClick(video.post_click_configuration, here + 'post_click_configuration');
    if (video.customization_rules_spec !== undefined)
      customizationRules(video.customization_rules_spec, here + 'customization_rules_spec');
    // A video story has no cards, so a thumbnail has no card to point at: collection_thumbnails is refused there by its index rule.
    if (video.collection_thumbnails !== undefined)
      collectionThumbnails(video.collection_thumbnails, here + 'collection_thumbnails', undefined);
    if (video.call_to_action !== undefined) callToAction(video.call_to_action, here + 'call_to_action', ctx);
  }
  const photo = part('photo_data', metaPhotoDataKeys, []);
  if (photo) {
    const here = at + '.photo_data.';
    if (photo.image_hash === undefined && photo.url === undefined)
      invalid(here + 'image_hash', 'photo_data needs an image_hash of this ad account or an https url.');
    if (photo.image_hash !== undefined) imageHash(photo.image_hash, here + 'image_hash');
    if (photo.url !== undefined) https(photo.url, here + 'url');
    for (const key of ['caption', 'page_welcome_message']) if (photo[key] !== undefined) text(photo[key], here + key);
  }
  const textData = part('text_data', ['message'], []);
  if (textData && textData.message !== undefined) text(textData.message, at + '.text_data.message');
}
/**
 * Documented fields that name another identity or object (a sponsor Page, an event, an offer, a referral, caption IDs) and
 * that no ownership check covers yet: refused with their path, as the other unqualified fields are (r25-meta-creative-contract,
 * lead review 2026-11-30). The image hashes, videos and product sets in a card are read against the account at review.
 */
export const metaTemplateUncheckedIdKeys: readonly string[] = Object.freeze([
  // Another identity: a sponsor Page, an event, an offer.
  'branded_content_shared_to_sponsor_status',
  'branded_content_sponsor_page_id',
  'branded_content_sponsor_relationship',
  'event_id',
  'offer_id',
  // app_link_spec and sponsorship_info are open since the owner's decision of 2026-11-30 ("If they can be open open them"): the
  // app is read against the ad account's advertisable_applications; the sponsor carries no ID and is named in the review.
]);
export const metaChildUncheckedIdKeys: readonly string[] = Object.freeze(['caption_ids', 'referral_id']);
const metaFormatOptions = [
  'carousel_ar_effects',
  'carousel_images_multi_items',
  'carousel_images_single_item',
  'carousel_slideshows',
  'collection_video',
  'single_image',
];
/** AdCreativeLinkDataImageLayerSpec (SDK 26.0.2 adcreativelinkdataimagelayerspec.py), without `content`, an opaque Object. */
const metaImageLayerKeys = [
  'blending_mode',
  'frame_auto_show_enroll_status',
  'frame_image_hash',
  'frame_source',
  'image_source',
  'layer_type',
  'opacity',
  'overlay_position',
  'overlay_shape',
  'scale',
  'shape_color',
  'text_color',
  'text_font',
];
/** AdCreativeStaticFallbackSpec (SDK 26.0.2 adcreativestaticfallbackspec.py). */
const metaStaticFallbackKeys = ['call_to_action', 'description', 'image_hash', 'link', 'message', 'name'];
const integer = (v: unknown, min: number, max: number) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const stringList = (value: unknown, field: string, max: number) => {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > max ||
    value.some(v => typeof v !== 'string' || !/^[^\u0000-\u001f]{1,100}$/.test(v))
  )
    invalid(field, field + ' lists 1 to ' + max + ' texts of at most 100 characters.');
};
/** AdsImageCrops: {"<w>x<h>": [[x, y], [x, y]]} (Meta's image crops reference). */
function imageCrops(value: unknown, field: string): void {
  if (!isObject(value) || !Object.keys(value).length || Object.keys(value).length > 10)
    invalid(field, 'image_crops is {"<width>x<height>": [[x, y], [x, y]]}.');
  for (const [key, box] of Object.entries(value as JsonObject))
    if (
      !/^\d{1,4}x\d{1,4}$/.test(key) ||
      !Array.isArray(box) ||
      box.length !== 2 ||
      box.some(point => !Array.isArray(point) || point.length !== 2 || point.some(n => !integer(n, 0, 20000)))
    )
      invalid(field + '.' + key, 'image_crops is {"<width>x<height>": [[x, y], [x, y]]}.');
}
function imageLayers(value: unknown, field: string): void {
  if (!Array.isArray(value) || !value.length || value.length > 10) invalid(field, field + ' lists 1 to 10 layers.');
  (value as unknown[]).forEach((item, i) => {
    const at = field + '[' + i + ']';
    if (!isObject(item)) invalid(at, 'Each layer is a native object.');
    const layer = item as JsonObject;
    unsupported(
      Object.keys(layer)
        .filter(key => !metaImageLayerKeys.includes(key))
        .map(key => at + '.' + key),
      metaImageLayerKeys,
      at,
    );
    // The frame image is read against the account at review (metaCreativeAssetIds).
    if (layer.frame_image_hash !== undefined) imageHash(layer.frame_image_hash, at + '.frame_image_hash');
    for (const key of [
      'blending_mode',
      'frame_source',
      'image_source',
      'layer_type',
      'overlay_position',
      'overlay_shape',
      'text_font',
    ])
      if (layer[key] !== undefined && !lowerEnum(layer[key]))
        invalid(at + '.' + key, key + ' is a lowercase enum value.');
    for (const key of ['opacity', 'scale'])
      if (layer[key] !== undefined && !integer(layer[key], 0, 1000))
        invalid(at + '.' + key, key + ' is a whole number.');
    for (const key of ['shape_color', 'text_color'])
      if (layer[key] !== undefined && !/^#?[0-9A-Fa-f]{3,8}$/.test(String(layer[key])))
        invalid(at + '.' + key, key + ' is a hex colour.');
    if (
      layer.frame_auto_show_enroll_status !== undefined &&
      !['OPT_IN', 'OPT_OUT'].includes(String(layer.frame_auto_show_enroll_status))
    )
      invalid(at + '.frame_auto_show_enroll_status', 'enroll status is OPT_IN or OPT_OUT.');
  });
}
/**
 * AdCreativeLinkDataAppLinkSpec (SDK 26.0.2 adcreativelinkdataapplinkspec.py): android (AndroidAppLink: app_name, class, package,
 * url) and ios, ipad, iphone (IosAppLink: app_name, app_store_id, url). Every app_store_id and package must name an app of the ad
 * account's advertisable_applications (SDK 26.0.2 AdAccount edge /advertisable_applications, Application.object_store_urls),
 * read at review, so each item needs one. A url may be https or an app's own scheme, never javascript:, data:, vbscript:,
 * file: or plain http (r25-meta-creative-coverage addendum, owner 2026-11-30).
 */
const metaAppLinkPlatforms = ['android', 'ios', 'ipad', 'iphone'];
const metaIosAppKeys = ['app_name', 'app_store_id', 'url'],
  metaAndroidAppKeys = ['app_name', 'class', 'package', 'url'];
function appUrl(value: unknown, field: string): void {
  const v = typeof value === 'string' ? value.trim() : '';
  if (/^https:/i.test(v)) return https(v, field);
  // Whitespace or control characters inside the value let a browser read a different scheme than the one checked.
  if (
    !/^[a-z][a-z0-9+.-]{0,31}:[^\s\u0000-\u001f]{1,2000}$/i.test(v) ||
    /^(javascript|data|vbscript|file|http):/i.test(v)
  )
    throw new MirrorError(
      'DESTINATION_REQUIRED',
      'Use an https link or the app’s own scheme (for example myapp://path).',
      {field},
    );
}
function appLinkSpec(value: unknown, field: string): void {
  if (!isObject(value)) invalid(field, 'app_link_spec must be a native object.');
  const spec = value as JsonObject;
  unsupported(
    Object.keys(spec)
      .filter(key => !metaAppLinkPlatforms.includes(key))
      .map(key => field + '.' + key),
    metaAppLinkPlatforms,
    field,
  );
  for (const platform of metaAppLinkPlatforms) {
    const list = spec[platform];
    if (list === undefined) continue;
    const here = field + '.' + platform,
      keys = platform === 'android' ? metaAndroidAppKeys : metaIosAppKeys;
    if (!Array.isArray(list) || !list.length || list.length > 10) invalid(here, here + ' lists 1 to 10 app links.');
    (list as unknown[]).forEach((item, i) => {
      const at = here + '[' + i + ']';
      if (!isObject(item)) invalid(at, 'Each app link is a native object.');
      const link = item as JsonObject;
      unsupported(
        Object.keys(link)
          .filter(key => !keys.includes(key))
          .map(key => at + '.' + key),
        keys,
        at,
      );
      if (link.app_name !== undefined) text(link.app_name, at + '.app_name');
      if (link.url !== undefined) appUrl(link.url, at + '.url');
      // The app is read against the account at review (metaCreativeAssetIds), so each link names its store identity.
      if (platform === 'android') {
        if (
          typeof link.package !== 'string' ||
          !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(link.package) ||
          link.package.length > 255
        )
          invalid(
            at + '.package',
            'Use the Android package name of an app of this ad account, for example com.example.app.',
          );
        if (
          link.class !== undefined &&
          !(typeof link.class === 'string' && /^[A-Za-z][A-Za-z0-9_.$]{0,254}$/.test(link.class))
        )
          invalid(at + '.class', 'class is an Android class name.');
      } else if (!(typeof link.app_store_id === 'string' && /^[0-9]{5,15}$/.test(link.app_store_id)))
        invalid(at + '.app_store_id', 'Use the numeric App Store ID of an app of this ad account, as text.');
    });
  }
}
/**
 * The store identities one Application of /advertisable_applications carries: "ios:<App Store ID>" from its object_store_urls
 * `itunes` and `itunes_ipad`, "android:<package>" from `google_play` (the documented keys of that object:
 * https://developers.facebook.com/docs/marketing-api/reference/application-object-store-urls/, read 2026-11-30). Other keys are
 * not looked at. The URL formats are not documented, so the match is exact on an App Store `/id<digits>` segment and a Play
 * `id=<package>` parameter; those formats are UNVERIFIED until a live check.
 */
export function metaAppStoreKeys(row: unknown): string[] {
  const urls = isObject(row) && isObject(row.object_store_urls) ? row.object_store_urls : {},
    keys: string[] = [];
  for (const [name, platform] of [
    ['itunes', 'ios'],
    ['itunes_ipad', 'ios'],
    ['google_play', 'android'],
  ] as const) {
    let url: URL;
    try {
      url = new URL(String(urls[name]));
    } catch {
      continue;
    }
    if (platform === 'ios') {
      const id = /\/id([0-9]{5,15})(?:[/?#]|$)/.exec(url.pathname);
      if (/(^|\.)apple\.com$/.test(url.hostname) && id) keys.push('ios:' + id[1]);
    } else {
      const pkg = url.searchParams.get('id');
      if (url.hostname === 'play.google.com' && pkg) keys.push('android:' + pkg);
    }
  }
  return keys;
}
/**
 * AdCreativeLinkDataSponsorshipInfoSpec (SDK 26.0.2 adcreativelinkdatasponsorshipinfospec.py: sponsor_name and
 * sponsor_image_url; the live link-data page lists sponsorship_info, "Details of the sponsor for the event ad", read
 * 2026-11-30, but no type page is reachable), no IDs. The review names the sponsor (metaCreativeImpact).
 */
function sponsorshipInfo(value: unknown, field: string): void {
  if (!isObject(value)) invalid(field, 'sponsorship_info must be a native object.');
  const s = value as JsonObject;
  unsupported(
    Object.keys(s)
      .filter(key => !['sponsor_image_url', 'sponsor_name'].includes(key))
      .map(key => field + '.' + key),
    ['sponsor_image_url', 'sponsor_name'],
    field,
  );
  text(s.sponsor_name, field + '.sponsor_name');
  https(s.sponsor_image_url, field + '.sponsor_image_url');
}
/**
 * AdCreativePromotionMetadataSpec (SDK 26.0.2 adcreativepromotionmetadataspec.py): dates as unix seconds, two enum-like
 * strings, a number and the code text are checked. `id` stays refused by path, an API limit: SDK 26.0.2 has no read of a
 * promotion by ID, and none on AdAccount, Page or ProductCatalog that ties one to the advertiser.
 */
const metaPromotionKeys = [
  'end_date',
  'promotion_source',
  'promotion_type',
  'promotion_value',
  'required_code',
  'start_date',
];
function promotionMetadata(value: unknown, field: string): void {
  if (!Array.isArray(value) || !value.length || value.length > 50) invalid(field, field + ' lists 1 to 50 promotions.');
  (value as unknown[]).forEach((item, i) => {
    const at = field + '[' + i + ']';
    if (!isObject(item)) invalid(at, 'Each promotion is a native object.');
    const p = item as JsonObject;
    unsupported(
      Object.keys(p)
        .filter(key => !metaPromotionKeys.includes(key))
        .map(key => at + '.' + key),
      metaPromotionKeys,
      at,
    );
    for (const key of ['start_date', 'end_date'])
      if (p[key] !== undefined && !integer(p[key], 0, 4102444800))
        invalid(at + '.' + key, key + ' is a unix time in seconds.');
    for (const key of ['promotion_source', 'promotion_type'])
      if (
        p[key] !== undefined &&
        !(
          typeof p[key] === 'string' &&
          /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(p[key] as string) &&
          !/[0-9]{6,}/.test(p[key] as string) &&
          !/[0-9a-f]{16,}/i.test(p[key] as string)
        )
      )
        invalid(at + '.' + key, key + ' is an enum value.');
    if (
      p.promotion_value !== undefined &&
      !(
        typeof p.promotion_value === 'number' &&
        Number.isFinite(p.promotion_value) &&
        p.promotion_value >= 0 &&
        p.promotion_value <= 1e9
      )
    )
      invalid(at + '.promotion_value', 'promotion_value is a number.');
    if (p.required_code !== undefined) text(p.required_code, at + '.required_code');
  });
}

/** AdCreativeLinkDataImageOverlaySpec (SDK 26.0.2 adcreativelinkdataimageoverlayspec.py): 8 fields, no IDs. */
const metaImageOverlayKeys = [
  'custom_text_type',
  'float_with_margin',
  'overlay_template',
  'position',
  'text_font',
  'text_template_tags',
  'text_type',
  'theme_color',
];
function imageOverlay(value: unknown, field: string): void {
  if (!isObject(value)) invalid(field, 'image_overlay_spec must be a native object.');
  const s = value as JsonObject;
  unsupported(
    Object.keys(s)
      .filter(key => !metaImageOverlayKeys.includes(key))
      .map(key => field + '.' + key),
    metaImageOverlayKeys,
    field,
  );
  for (const key of ['custom_text_type', 'overlay_template', 'position', 'text_font', 'text_type', 'theme_color'])
    if (s[key] !== undefined && !lowerEnum(s[key])) invalid(field + '.' + key, key + ' is a lowercase enum value.');
  if (s.float_with_margin !== undefined && typeof s.float_with_margin !== 'boolean')
    invalid(field + '.float_with_margin', 'float_with_margin is true or false.');
  if (s.text_template_tags !== undefined) stringList(s.text_template_tags, field + '.text_template_tags', 100);
}
/** AdCreativePostClickConfiguration (SDK 26.0.2): two texts, no IDs. */
const metaPostClickKeys = ['post_click_item_description', 'post_click_item_headline'];
function postClick(value: unknown, field: string): void {
  if (!isObject(value)) invalid(field, 'post_click_configuration must be a native object.');
  const s = value as JsonObject;
  unsupported(
    Object.keys(s)
      .filter(key => !metaPostClickKeys.includes(key))
      .map(key => field + '.' + key),
    metaPostClickKeys,
    field,
  );
  for (const key of metaPostClickKeys) if (s[key] !== undefined) text(s[key], field + '.' + key);
}
/**
 * AdCustomizationRuleSpec (SDK 26.0.2): the image hash and the video are read against the account at review
 * (metaCreativeAssetIds). The SDK types video_id as an int, so a whole number is accepted as well as text. template_url_spec
 * (per-platform URL templates) stays refused by path.
 */
const metaCustomizationRuleKeys = [
  'caption',
  'customization_spec',
  'description',
  'image_hash',
  'link',
  'message',
  'name',
  'priority',
  'video_id',
];
/** A video ID as text, from a numeric string or a whole number (SDK int). */
const videoIdText = (v: unknown): string | undefined =>
  numeric(v) ? (v as string) : typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? String(v) : undefined;
function customizationRules(value: unknown, field: string): void {
  if (!Array.isArray(value) || !value.length || value.length > maxItems)
    invalid(field, field + ' lists 1 to ' + maxItems + ' rules.');
  (value as unknown[]).forEach((item, i) => {
    const at = field + '[' + i + ']';
    if (!isObject(item)) invalid(at, 'Each rule is a native object.');
    const r = item as JsonObject;
    unsupported(
      Object.keys(r)
        .filter(key => !metaCustomizationRuleKeys.includes(key))
        .map(key => at + '.' + key),
      metaCustomizationRuleKeys,
      at,
    );
    if (r.image_hash !== undefined) imageHash(r.image_hash, at + '.image_hash');
    if (r.video_id !== undefined && videoIdText(r.video_id) === undefined)
      invalid(at + '.video_id', 'Use the video ID from this ad account’s library, as text or a whole number.');
    if (r.link !== undefined) https(r.link, at + '.link');
    for (const key of ['caption', 'description', 'message', 'name'])
      if (r[key] !== undefined) text(r[key], at + '.' + key);
    if (r.priority !== undefined && !integer(r.priority, 1, 1000))
      invalid(at + '.priority', 'priority is a whole number from 1.');
    if (isObject(r.customization_spec))
      unsupported(
        Object.keys(r.customization_spec)
          .filter(key => !metaCustomizationKeys.includes(key))
          .map(key => at + '.customization_spec.' + key),
        metaCustomizationKeys,
        at + '.customization_spec',
      );
    placementSpec(r.customization_spec, at + '.customization_spec');
  });
}
/**
 * AdCreativeCollectionThumbnailInfo (SDK 26.0.2): element_child_index points at one of the creative's own cards, element_crops
 * is an image-crops map, and element_id must name a product of the product set's catalog (read at review, filtered by id;
 * what element_id means is UNVERIFIED until the lead's live check on a real collection creative).
 */
const metaThumbnailKeys = ['element_child_index', 'element_crops', 'element_id'];
function collectionThumbnails(value: unknown, field: string, cards: unknown): void {
  if (!Array.isArray(value) || !value.length || value.length > 10) invalid(field, field + ' lists 1 to 10 thumbnails.');
  (value as unknown[]).forEach((item, i) => {
    const at = field + '[' + i + ']';
    if (!isObject(item)) invalid(at, 'Each thumbnail is a native object.');
    const t = item as JsonObject;
    unsupported(
      Object.keys(t)
        .filter(key => !metaThumbnailKeys.includes(key))
        .map(key => at + '.' + key),
      metaThumbnailKeys,
      at,
    );
    const count = Array.isArray(cards) ? cards.length : 0;
    if (
      t.element_child_index !== undefined &&
      !(integer(t.element_child_index, 0, 9) && (t.element_child_index as number) < count)
    )
      invalid(
        at + '.element_child_index',
        'element_child_index is the position of one of this creative’s child_attachments.',
        {
          cards: count,
        },
      );
    if (t.element_crops !== undefined) imageCrops(t.element_crops, at + '.element_crops');
    if (t.element_id !== undefined && !numeric(t.element_id))
      invalid(at + '.element_id', 'Use the product ID from the product set’s catalog, as text.');
  });
}
function staticFallback(value: unknown, field: string): void {
  if (!isObject(value)) invalid(field, 'static_fallback_spec must be a native object.');
  const s = value as JsonObject;
  unsupported(
    Object.keys(s)
      .filter(key => !metaStaticFallbackKeys.includes(key))
      .map(key => field + '.' + key),
    metaStaticFallbackKeys,
    field,
  );
  if (s.image_hash !== undefined) imageHash(s.image_hash, field + '.image_hash');
  if (s.link !== undefined) https(s.link, field + '.link');
  for (const key of ['message', 'name', 'description']) if (s[key] !== undefined) text(s[key], field + '.' + key);
  // The same call to action as the card's: {type, value: {link}} with an https link, never a Page, form or app.
  if (s.call_to_action !== undefined) callToAction(s.call_to_action, field + '.call_to_action');
}
/**
 * An undocumented sub-spec (every sub-type of creative_sourcing_spec is typed Object in SDK 26.0.2, and 9 have no reference
 * page): lowercase keys, depth 4 or less, 50 leaves or fewer, and every leaf a boolean, a small whole number, an
 * enum-shaped string or an https URL. Anything else, an ID-shaped string above all, is refused with its path
 * (lead review 2026-11-30, the opaque-spec rule).
 */
function opaqueSpec(value: unknown, field: string): void {
  let leaves = 0;
  const walk = (v: unknown, at: string, depth: number): void => {
    if (depth > 4) invalid(at, at + ' is nested deeper than 4 levels.');
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, at + '[' + i + ']', depth + 1));
    if (isObject(v)) {
      for (const [key, x] of Object.entries(v)) {
        // A key may not look like an ID or a hash either (a 6-digit run, or 16 or more lowercase-hex characters).
        if (!lowerEnum(key) || /[0-9]{6,}/.test(key) || /[0-9a-f]{16,}/.test(key))
          invalid(at + '.' + key, 'Use a lowercase field name.');
        walk(x, at + '.' + key, depth + 1);
      }
      return;
    }
    if (++leaves > 50) invalid(field, field + ' has more than 50 values.');
    if (typeof v === 'boolean' || integer(v, 0, 10000)) return;
    if (enumLike(v)) return;
    if (typeof v === 'string' && /^[a-z][a-z0-9+.-]*:/i.test(v)) return https(v, at);
    invalid(
      at,
      'Only true or false, a small whole number, an enum such as OPT_IN, or an https URL; an ID is checked only where its field is qualified.',
    );
  };
  walk(value, field, 0);
}
/** An enum-shaped value: uppercase, and not a hash or an ID in disguise (an uppercase-hex run of 16 or more anywhere in the string, or 6 or more digits in a row; r25-meta-creative-coverage S3). */
/** A lowercase enum value, and only a string (an array or a boolean is refused, never coerced). */
const lowerEnum = (v: unknown): boolean => typeof v === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(v);
const enumLike = (v: unknown): boolean =>
  typeof v === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(v) && !/[0-9]{6,}/.test(v) && !/[0-9A-F]{16,}/.test(v);
const metaOpaqueSourcingKeys = [
  'ad_extensions_relevancy_spec',
  'destination_screenshot_spec',
  'dynamic_site_links_spec',
  'intent',
  'pca_spec',
  'site_links_data_consented',
  'website_media_spec',
  'website_summary_spec',
  // SDK 26.0.2 only (adcreativesourcingspec.py), typed Object:
  'brand',
  'featured_offering_spec',
  'ncs_testimonial',
];
const metaSiteLinkKeys = [
  'is_site_link_sticky',
  'site_link_image_hash',
  'site_link_image_url',
  'site_link_title',
  'site_link_url',
];
/**
 * creative_sourcing_spec (Meta's AdCreativeSourcingSpec reference,
 * https://developers.facebook.com/docs/marketing-api/reference/ad-creative-sourcing-spec/, and SDK 26.0.2
 * adcreativesourcingspec.py, 19 fields). Per field:
 * - associated_product_set_id: read against the account's business at review (like product_set_id).
 * - site_links_spec (AdCreativeSiteLinksSpec): its image hash is read against the account, URLs are https, the title is text;
 *   site_link_hash is Meta-computed and refused (metaCreativeCopyBody strips it).
 * - duplication_source: an enum-shaped string. selected_video_id: read against the account's videos. source_url: https.
 * - the sub-specs above: the opaque-spec rule. enable_social_feedback_preservation: false only, since true could carry a
 *   post's likes and comments into another creative.
 * - product_media_metadata_spec {image_template_id} (https://developers.facebook.com/docs/marketing-api/reference/ad-creative-product-media-metadata-spec/):
 *   open only with an owner-checked product_set_id. API limit: Meta documents no read of an image template. The check is Meta's
 *   own server rule (https://developers.facebook.com/documentation/ads-commerce/marketing-api/advantage-catalog-ads/image-templates):
 *   the template must belong to the catalog that supplies the ad's products (error 100 "You do not have access to the catalog
 *   that owns image_template_id."), and AMCP proves that catalog is the advertiser's. The review names the catalog.
 * - promotion_metadata_spec[].id: refused by path, an API limit. The live reference page
 *   (https://developers.facebook.com/docs/marketing-api/reference/ad-creative-sourcing-spec/, v27.0, read 2026-11-30) does not
 *   list promotion_metadata_spec at all (the SDK 26.0.2 pin has it), and no page documents what the id references or a read for
 *   it. The other 6 promotion fields are checked.
 * Meta's SDK 26.0.2 AdCreativeContextualMultiAds has one field, enroll_status (adcreativecontextualmultiads.py).
 */
export const metaSourcingSpecKeys: readonly string[] = Object.freeze([
  'associated_product_set_id',
  'duplication_source',
  'site_links_spec',
  'selected_video_id',
  'source_url',
  'enable_social_feedback_preservation',
  'promotion_metadata_spec',
  'product_media_metadata_spec',
  ...metaOpaqueSourcingKeys,
]);
export function validateMetaSourcingAndContextual(body: JsonObject): void {
  const spec = body.creative_sourcing_spec;
  if (spec !== undefined) {
    if (!isObject(spec)) invalid('creative_sourcing_spec', 'creative_sourcing_spec must be a native object.');
    const s = spec as JsonObject,
      at = 'creative_sourcing_spec';
    unsupported(
      Object.keys(s)
        .filter(key => !metaSourcingSpecKeys.includes(key))
        .map(key => at + '.' + key),
      metaSourcingSpecKeys,
      at,
    );
    if (s.associated_product_set_id !== undefined && !numeric(s.associated_product_set_id))
      invalid(at + '.associated_product_set_id', 'Use the product set ID, as text.');
    if (s.duplication_source !== undefined && !enumLike(s.duplication_source))
      invalid(at + '.duplication_source', 'duplication_source is an enum such as OPT_IN; an ID is refused.');
    if (s.selected_video_id !== undefined && !numeric(s.selected_video_id))
      invalid(at + '.selected_video_id', 'Use the video ID from this ad account’s library, as text.');
    if (s.source_url !== undefined) https(s.source_url, at + '.source_url');
    if (s.enable_social_feedback_preservation !== undefined && s.enable_social_feedback_preservation !== false)
      invalid(
        at + '.enable_social_feedback_preservation',
        'enable_social_feedback_preservation true would carry a post’s likes and comments into this creative; only false is accepted.',
      );
    for (const key of metaOpaqueSourcingKeys) if (s[key] !== undefined) opaqueSpec(s[key], at + '.' + key);
    if (s.product_media_metadata_spec !== undefined) {
      const m = s.product_media_metadata_spec,
        here = at + '.product_media_metadata_spec';
      if (!isObject(m)) invalid(here, 'product_media_metadata_spec must be a native object.');
      unsupported(
        Object.keys(m as JsonObject)
          .filter(key => key !== 'image_template_id')
          .map(key => here + '.' + key),
        ['image_template_id'],
        here,
      );
      if (!numeric((m as JsonObject).image_template_id))
        invalid(here + '.image_template_id', 'Use the image template ID, as text.');
      if (!numeric(body.product_set_id))
        invalid(
          here + '.image_template_id',
          'image_template_id needs the product_set_id whose catalog owns the template: Meta applies a template only from the catalog that supplies the ad’s products.',
        );
    }
    if (s.promotion_metadata_spec !== undefined)
      promotionMetadata(s.promotion_metadata_spec, at + '.promotion_metadata_spec');
    if (s.site_links_spec !== undefined) {
      const links = s.site_links_spec,
        here = at + '.site_links_spec';
      if (!Array.isArray(links) || !links.length || links.length > 50)
        invalid(here, 'site_links_spec lists 1 to 50 site links.');
      (links as unknown[]).forEach((item, i) => {
        const one = here + '[' + i + ']';
        if (!isObject(item)) invalid(one, 'Each site link is a native object.');
        const link = item as JsonObject;
        unsupported(
          Object.keys(link)
            .filter(key => !metaSiteLinkKeys.includes(key))
            .map(key => one + '.' + key),
          metaSiteLinkKeys,
          one,
        );
        if (link.is_site_link_sticky !== undefined && typeof link.is_site_link_sticky !== 'boolean')
          invalid(one + '.is_site_link_sticky', 'is_site_link_sticky is true or false.');
        if (link.site_link_image_hash !== undefined)
          imageHash(link.site_link_image_hash, one + '.site_link_image_hash');
        for (const key of ['site_link_image_url', 'site_link_url'])
          if (link[key] !== undefined) https(link[key], one + '.' + key);
        if (link.site_link_title !== undefined) text(link.site_link_title, one + '.site_link_title');
      });
    }
  }
  const multi = body.contextual_multi_ads;
  if (multi !== undefined) {
    if (!isObject(multi)) invalid('contextual_multi_ads', 'contextual_multi_ads must be a native object.');
    const m = multi as JsonObject;
    unsupported(
      Object.keys(m)
        .filter(key => key !== 'enroll_status')
        .map(key => 'contextual_multi_ads.' + key),
      ['enroll_status'],
      'contextual_multi_ads',
    );
    if (m.enroll_status !== 'OPT_IN' && m.enroll_status !== 'OPT_OUT')
      invalid('contextual_multi_ads.enroll_status', 'enroll_status is OPT_IN or OPT_OUT.');
  }
}
/**
 * Every image hash, video ID and product set ID a creative names, each with the paths that name it, read against the
 * account at review: `paths` is keyed "hash:<id>", "video:<id>", "set:<id>", "element:<id>" (a collection thumbnail's product) or
 * "app:ios:<App Store ID>" / "app:android:<package>" (the refusal names the exact path).
 */
export function metaCreativeAssetIds(body: JsonObject): {
  hashes: string[];
  videos: string[];
  sets: string[];
  elements: string[];
  apps: string[];
  forms: string[];
  paths: Record<string, string[]>;
} {
  const out = {
    hashes: [] as string[],
    videos: [] as string[],
    sets: [] as string[],
    elements: [] as string[],
    apps: [] as string[],
    forms: [] as string[],
    paths: {} as Record<string, string[]>,
  };
  const add = (kind: 'hash' | 'video' | 'set' | 'element' | 'app' | 'form', value: unknown, path: string) => {
    if (value === undefined) return;
    const id = String(value),
      key = kind + ':' + id,
      group =
        kind === 'hash'
          ? out.hashes
          : kind === 'video'
            ? out.videos
            : kind === 'set'
              ? out.sets
              : kind === 'element'
                ? out.elements
                : kind === 'app'
                  ? out.apps
                  : out.forms;
    if (!group.includes(id)) group.push(id);
    (out.paths[key] ??= []).push(path);
  };
  const feed = isObject(body.asset_feed_spec) ? body.asset_feed_spec : {},
    story = isObject(body.object_story_spec) ? body.object_story_spec : {},
    td = isObject(story.template_data) ? story.template_data : {},
    at = 'object_story_spec.template_data',
    sourcing = isObject(body.creative_sourcing_spec) ? body.creative_sourcing_spec : {};
  (Array.isArray(feed.images) ? feed.images : []).forEach(
    (x, i) => isObject(x) && add('hash', x.hash, 'asset_feed_spec.images[' + i + '].hash'),
  );
  (Array.isArray(feed.videos) ? feed.videos : []).forEach(
    (x, i) => isObject(x) && add('video', x.video_id, 'asset_feed_spec.videos[' + i + '].video_id'),
  );
  // The IDs of one AdCreativeLinkData-shaped object (template_data of a catalog creative, link_data of a Page story).
  const linkData = (d: JsonObject, here: string) => {
    add('hash', d.image_hash, here + '.image_hash');
    (Array.isArray(d.child_attachments) ? d.child_attachments : []).forEach((c, i) => {
      if (!isObject(c)) return;
      add('hash', c.image_hash, here + '.child_attachments[' + i + '].image_hash');
      add('video', c.video_id, here + '.child_attachments[' + i + '].video_id');
      callToActionIds(c.call_to_action, here + '.child_attachments[' + i + '].call_to_action');
    });
    if (isObject(d.static_fallback_spec))
      add('hash', d.static_fallback_spec.image_hash, here + '.static_fallback_spec.image_hash');
    customizationAndThumbnails(d, here);
    // An app is named "ios:<App Store ID>" or "android:<package>" (ipad and iphone are iOS).
    if (isObject(d.app_link_spec))
      for (const platform of metaAppLinkPlatforms)
        (Array.isArray(d.app_link_spec[platform]) ? (d.app_link_spec[platform] as unknown[]) : []).forEach((l, i) => {
          if (!isObject(l)) return;
          const android = platform === 'android';
          add(
            'app',
            (android ? 'android:' : 'ios:') + String(android ? l.package : l.app_store_id),
            here + '.app_link_spec.' + platform + '[' + i + '].' + (android ? 'package' : 'app_store_id'),
          );
        });
    (Array.isArray(d.image_layer_specs) ? d.image_layer_specs : []).forEach(
      (l, i) => isObject(l) && add('hash', l.frame_image_hash, here + '.image_layer_specs[' + i + '].frame_image_hash'),
    );
    add('set', d.boosted_product_set_id, here + '.boosted_product_set_id');
    callToActionIds(d.call_to_action, here + '.call_to_action');
  };
  // A call to action's lead form and application (a Page story's; a catalog creative's holds {link} only).
  function callToActionIds(cta: unknown, here: string) {
    const value = isObject(cta) && isObject(cta.value) ? cta.value : {};
    add('form', value.lead_gen_form_id, here + '.value.lead_gen_form_id');
    add(
      'app',
      value.application === undefined ? undefined : 'application:' + String(value.application),
      here + '.value.application',
    );
  }
  function customizationAndThumbnails(d: JsonObject, here: string) {
    (Array.isArray(d.customization_rules_spec) ? d.customization_rules_spec : []).forEach((r, i) => {
      if (!isObject(r)) return;
      const one = here + '.customization_rules_spec[' + i + ']';
      add('hash', r.image_hash, one + '.image_hash');
      add('video', videoIdText(r.video_id) ?? r.video_id, one + '.video_id');
    });
    (Array.isArray(d.collection_thumbnails) ? d.collection_thumbnails : []).forEach(
      (t, i) => isObject(t) && add('element', t.element_id, here + '.collection_thumbnails[' + i + '].element_id'),
    );
  }
  // product_set_id first: the review names the first path that names a set.
  add('set', body.product_set_id, 'product_set_id');
  linkData(td, at);
  if (isObject(story.link_data)) linkData(story.link_data, 'object_story_spec.link_data');
  if (isObject(story.video_data)) {
    const here = 'object_story_spec.video_data';
    add('video', story.video_data.video_id, here + '.video_id');
    add('hash', story.video_data.image_hash, here + '.image_hash');
    customizationAndThumbnails(story.video_data, here);
    callToActionIds(story.video_data.call_to_action, here + '.call_to_action');
  }
  if (isObject(story.photo_data)) add('hash', story.photo_data.image_hash, 'object_story_spec.photo_data.image_hash');
  (Array.isArray(sourcing.site_links_spec) ? sourcing.site_links_spec : []).forEach(
    (l, i) =>
      isObject(l) &&
      add('hash', l.site_link_image_hash, 'creative_sourcing_spec.site_links_spec[' + i + '].site_link_image_hash'),
  );
  add('video', sourcing.selected_video_id, 'creative_sourcing_spec.selected_video_id');
  add('set', sourcing.associated_product_set_id, 'creative_sourcing_spec.associated_product_set_id');
  return out;
}
/** An asset_feed_spec of {optimization_type: FORMAT_AUTOMATION, ad_formats} with no asset list. */
export const isFormatAutomationFeed = (feed: unknown): boolean =>
  isObject(feed) &&
  feed.optimization_type === 'FORMAT_AUTOMATION' &&
  Array.isArray(feed.ad_formats) &&
  !['images', 'videos', 'asset_customization_rules'].some(key => feed[key] !== undefined);
const imageHash = (value: unknown, field: string) => {
  if (!(typeof value === 'string' && /^[A-Za-z0-9]{8,64}$/.test(value)))
    invalid(field, 'Use the exact image hash Meta returned for this ad account.');
};
function callToAction(cta: unknown, at: string, ctx: LinkCtx = {}): void {
  if (
    !isObject(cta) ||
    Object.keys(cta).some(k => !['type', 'value'].includes(k)) ||
    !/^[A-Z][A-Z_]{0,63}$/.test(String(cta.type))
  )
    invalid(at, 'call_to_action is {type, value: {link}} with a call-to-action code.');
  const value = (cta as JsonObject).value;
  if (value === undefined) return;
  if (ctx.rich) return richCtaValue(value, at + '.value', String((cta as JsonObject).type), ctx);
  if (!isObject(value) || Object.keys(value).join() !== 'link')
    invalid(at + '.value', 'call_to_action.value is {link}.');
  https((value as JsonObject).link, at + '.value.link');
}
/**
 * The value of a Page story's call to action (AdCreativeLinkDataCallToActionValue, SDK 26.0.2). Checked per key: link (https, or
 * a tel: number for CALL_NOW), texts, enums, urls; `page` must be the story's own Page (read through the login's promote_pages),
 * `lead_gen_form_id` must be a form of that Page and `application` an application of the ad account (both read at review).
 * API limits, refused by exact path: event_id, whatsapp_number, land_on_whatsapp_catalog and land_on_whatsapp_profile (SDK
 * 26.0.2 has no read that ties an event, a WhatsApp number or a WhatsApp catalog or profile to the advertiser).
 */
const metaCtaValueKeys = [
  'android_url',
  'app_destination',
  'app_link',
  'application',
  'ios_url',
  'lead_gen_form_id',
  'link',
  'link_caption',
  'link_format',
  'object_store_urls',
  'page',
  'product_link',
];
function richCtaValue(value: unknown, at: string, type: string, ctx: LinkCtx): void {
  if (!isObject(value)) invalid(at, 'call_to_action.value must be a native object.');
  const v = value as JsonObject;
  // r25-violations-waves-1b: every key of the value is judged, each refusal with its own code (see `metaCreativeCodes`).
  const set = violationSet('CREATIVE_INPUT_REQUIRED', metaCreativeCodes);
  set.rule(at, () =>
    unsupported(
      Object.keys(v)
        .filter(key => !metaCtaValueKeys.includes(key))
        .map(key => at + '.' + key),
      metaCtaValueKeys,
      at,
    ),
  );
  if (v.link !== undefined)
    set.rule(at + '.link', () => {
      if (type === 'CALL_NOW' && typeof v.link === 'string' && /^tel:\+?[0-9]{5,20}$/.test(v.link)) {
        // a phone number to dial
      } else https(v.link, at + '.link');
    });
  if (v.link_caption !== undefined) set.rule(at + '.link_caption', () => text(v.link_caption, at + '.link_caption'));
  for (const key of ['link_format', 'app_destination'])
    if (v[key] !== undefined)
      set.rule(at + '.' + key, () => {
        if (!(
          typeof v[key] === 'string' &&
          /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(v[key] as string) &&
          !/[0-9]{6,}/.test(v[key] as string)
        ))
          invalid(at + '.' + key, key + ' is an enum value.');
      });
  for (const key of ['app_link', 'android_url', 'ios_url'])
    if (v[key] !== undefined) set.rule(at + '.' + key, () => appUrl(v[key], at + '.' + key));
  if (v.product_link !== undefined) set.rule(at + '.product_link', () => https(v.product_link, at + '.product_link'));
  if (v.object_store_urls !== undefined) {
    const listAt = at + '.object_store_urls';
    // The list's shape is the guard of its links.
    if (
      set.rule(listAt, () => {
        if (!Array.isArray(v.object_store_urls) || !v.object_store_urls.length || v.object_store_urls.length > 10)
          invalid(listAt, 'object_store_urls lists 1 to 10 https store links.');
      })
    )
      (v.object_store_urls as unknown[]).forEach((u, i) =>
        set.rule(listAt + '[' + i + ']', () => https(u, listAt + '[' + i + ']')),
      );
  }
  if (v.page !== undefined)
    set.rule(at + '.page', () => {
      if (!numeric(v.page) || v.page !== ctx.pageId)
        invalid(at + '.page', 'A call to action may name only this creative’s own Page (object_story_spec.page_id).');
    });
  if (v.lead_gen_form_id !== undefined)
    set.rule(at + '.lead_gen_form_id', () => {
      if (!numeric(v.lead_gen_form_id))
        invalid(at + '.lead_gen_form_id', 'Use the lead form ID of this creative’s Page, as text.');
    });
  if (v.application !== undefined)
    set.rule(at + '.application', () => {
      if (!numeric(v.application)) invalid(at + '.application', 'Use the application ID of this ad account, as text.');
    });
  set.done();
}
const list = (v: unknown): JsonObject[] => (Array.isArray(v) ? v.filter(isObject) : []);
const names = (item: JsonObject): string[] =>
  list(item.adlabels)
    .map(label => String(label.name))
    .sort();
const one = (values: string[]): string | string[] | undefined => (values.length > 1 ? values : values[0]);
/** What an asset of the spec shows, by the label a rule names. */
const assetOf = (feed: JsonObject, label: string, name: string): string[] => {
  const kind = metaRuleLabels[label]!,
    pick = kind === 'images' ? 'hash' : kind === 'videos' ? 'video_id' : kind === 'link_urls' ? 'website_url' : 'text';
  return list(feed[kind])
    .filter(item => names(item).includes(name))
    .map(item => String(item[pick]));
};
const assetField: Record<string, string> = {
  image_label: 'image_hash',
  video_label: 'video_id',
  body_label: 'body',
  title_label: 'title',
  description_label: 'description',
  link_url_label: 'link_url',
};

/**
 * The review's placement-to-asset table of a validated spec: one row per rule with the placements it covers (or the
 * default), the assets its labels pick, and the shape that placement shows best as a hint (Feed 1:1, Stories and Reels
 * 9:16; Meta's placement specifications). The hint is never a refusal.
 */
export function metaPlacementAssets(feed: JsonObject): JsonObject[] | undefined {
  if (!Array.isArray(feed.asset_customization_rules)) return undefined;
  return list(feed.asset_customization_rules).map((rule, i) => {
    const cs = isObject(rule.customization_spec) ? rule.customization_spec : undefined,
      placements: string[] = [],
      positions: string[] = [];
    for (const platform of Array.isArray(cs?.publisher_platforms) ? (cs!.publisher_platforms as string[]) : []) {
      const own = Array.isArray(cs![platform + '_positions']) ? (cs![platform + '_positions'] as string[]) : [];
      if (!own.length) placements.push(platform + ':all');
      for (const position of own) {
        placements.push(platform + ':' + position);
        positions.push(position);
      }
    }
    const assets: JsonObject = {};
    for (const [label, field] of Object.entries(assetField))
      if (isObject(rule[label])) {
        const value = one(assetOf(feed, label, String(rule[label].name)));
        if (value !== undefined) assets[field] = value;
      }
    const hint =
      positions.length && positions.every(p => tallPositions.has(p))
        ? '9:16'
        : positions.length && positions.every(p => squarePositions.has(p))
          ? '1:1'
          : undefined;
    return {
      rule: i + 1,
      placements,
      assets,
      ...(rule.priority !== undefined ? {priority: rule.priority} : {}),
      ...(hint ? {ratio_hint: hint} : {}),
    };
  });
}

/**
 * Documented placements of the platforms the rules list that no rule covers, as `platform:position`. Advice only: Meta
 * does not document coverage as mandatory (r25-fr-meta-fix, 2026-11-29).
 */
export function metaUncoveredPlacements(feed: JsonObject): string[] {
  const covered = new Set<string>(),
    platforms = new Set<string>();
  for (const rule of list(feed.asset_customization_rules)) {
    const cs = isObject(rule.customization_spec) ? rule.customization_spec : {};
    for (const platform of Array.isArray(cs.publisher_platforms) ? (cs.publisher_platforms as string[]) : []) {
      platforms.add(platform);
      for (const position of Array.isArray(cs[platform + '_positions'])
        ? (cs[platform + '_positions'] as string[])
        : [])
        covered.add(platform + ':' + position);
    }
  }
  return [...platforms].flatMap(platform =>
    (metaPlacements[platform] ?? []).map(position => platform + ':' + position).filter(p => !covered.has(p)),
  );
}

const storedNameSuffix = /^([\s\S]*) \d{4}-\d{2}-\d{2}-[0-9a-f]{32}$/;
/**
 * Meta stores a creative's name with one  YYYY-MM-DD-<32 lowercase hex> suffix appended (the lead's live check of
 * 2026-11-29: sent "<name>", read back "<name> 2026-11-28-<hex>"; every creative of the account carries it). A read-back name
 * equal to the sent name plus exactly one such suffix is the sent name; anything else is returned as read, so a different
 * prefix or suffix shape stays a mismatch, and so does a second suffix on a sent name that already ends in one.
 */
export function metaCreativeStoredName(sent: unknown, read: unknown): unknown {
  if (typeof sent !== 'string' || typeof read !== 'string' || storedNameSuffix.test(sent)) return read;
  const m = storedNameSuffix.exec(read);
  return m && m[1] === sent ? sent : read;
}

/** Whether two URLs differ only by an empty path against "/" (RFC 3986 6.2.3, http and https); equal URLs are not "differ". */
const emptyPathOnly = (a: string, b: string): boolean => {
  try {
    const x = new URL(a),
      y = new URL(b);
    if (!/^https?:$/.test(x.protocol) || x.protocol !== y.protocol) return false;
    const bare = (u: string, url: URL) => url.pathname === '/' && !u.slice(url.origin.length).startsWith('/');
    return (
      x.origin === y.origin &&
      x.search === y.search &&
      x.hash === y.hash &&
      (bare(a, x) ? y.pathname === '/' : bare(b, y) && x.pathname === '/')
    );
  } catch {
    return false;
  }
};
/**
 * Meta reads a bare-origin link back with a "/" (the lead's live check of 2026-11-29: "https://a.com" came back
 * "https://a.com/"). In a creative's story links (link, and call_to_action.value.link, of template_data, link_data and
 * video_data) a read-back link that differs from the sent one only by that is returned as sent; any other difference stays.
 */
export function metaCreativeStoredLinks(sent: unknown, read: unknown): unknown {
  if (!isObject(sent) || !isObject(read)) return read;
  const same = (s: unknown, r: unknown) =>
    typeof s === 'string' && typeof r === 'string' && emptyPathOnly(s, r) ? s : r;
  const out: JsonObject = {...read};
  for (const part of ['template_data', 'link_data', 'video_data']) {
    const s = sent[part],
      r = read[part];
    if (!isObject(s) || !isObject(r)) continue;
    const p: JsonObject = {...r};
    if (Object.hasOwn(r, 'link')) p.link = same(s.link, r.link);
    const sv = isObject(s.call_to_action) && isObject(s.call_to_action.value) ? s.call_to_action.value : undefined,
      rc = r.call_to_action;
    if (sv && isObject(rc) && isObject(rc.value) && Object.hasOwn(rc.value, 'link'))
      p.call_to_action = {...rc, value: {...rc.value, link: same(sv.link, rc.value.link)}};
    out[part] = p;
  }
  return out;
}
/** Every image hash and video ID the spec names, for the ownership reads. */
export function metaFeedAssetIds(feed: JsonObject): {hashes: string[]; videos: string[]} {
  return {
    hashes: [...new Set(list(feed.images).map(item => String(item.hash)))],
    videos: [...new Set(list(feed.videos).map(item => String(item.video_id)))],
  };
}

const sorted = (values: unknown): unknown[] | undefined =>
  Array.isArray(values) ? values.map(String).sort() : undefined;
const byJson = (rows: JsonObject[]) => rows.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
const compact = (o: JsonObject): JsonObject => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
/**
 * The part of an asset_feed_spec the verification compares, in a fixed order: Meta may reorder lists and add its own ids
 * and fields to labels and assets, which are not what was reviewed. Applied to what was sent and to what is read back.
 */
export function canonicalAssetFeedSpec(spec: unknown): JsonObject {
  const feed = isObject(spec) ? spec : {};
  const assets = (kind: string, pick: string) =>
    Array.isArray(feed[kind])
      ? byJson(
          list(feed[kind]).map(item =>
            compact({[pick]: item[pick] === undefined ? undefined : String(item[pick]), labels: names(item)}),
          ),
        )
      : undefined;
  return compact({
    images: assets('images', 'hash'),
    videos: assets('videos', 'video_id'),
    bodies: assets('bodies', 'text'),
    titles: assets('titles', 'text'),
    descriptions: assets('descriptions', 'text'),
    link_urls: assets('link_urls', 'website_url'),
    call_to_action_types: sorted(feed.call_to_action_types),
    ad_formats: sorted(feed.ad_formats),
    optimization_type: feed.optimization_type,
    asset_customization_rules: Array.isArray(feed.asset_customization_rules)
      ? byJson(
          list(feed.asset_customization_rules).map(rule => {
            const cs = isObject(rule.customization_spec) ? rule.customization_spec : undefined;
            return compact({
              customization_spec: cs
                ? Object.fromEntries(
                    metaCustomizationKeys.filter(k => cs[k] !== undefined).map(k => [k, sorted(cs[k])]),
                  )
                : undefined,
              priority: rule.priority,
              ...Object.fromEntries(
                Object.keys(metaRuleLabels)
                  .filter(k => isObject(rule[k]))
                  .map(k => [k, String((rule[k] as JsonObject).name)]),
              ),
            });
          }),
        )
      : undefined,
  });
}
