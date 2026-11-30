/**
 * The Meta creative contract's fields and destination, which its provider contract states (src/provider-contracts.ts)
 * and its check reads. The check, validateMetaCreative, moved to src/meta-creative-features.ts with the feature checks
 * it calls (ARC-01 wave 4c round 6, w4c-arc6-versions), so that this module imports no Meta module.
 */
export const metaCreativeFields = [
  'name',
  'object_story_spec',
  'object_story_id',
  'source_instagram_media_id',
  'instagram_user_id',
  'url_tags',
  'destination_spec',
  // Advantage+ creative feature choices, one explicit enroll_status per listed feature (PRV-06 C).
  'degrees_of_freedom_spec',
  // Placement asset customization and catalog creatives (r25-fr-meta-creatives, owner friction A1 2026-11-26): their own
  // checks are in src/meta-creative-assets.ts.
  'asset_feed_spec',
  'product_set_id',
  // AdCreative fields of the catalog copy shape (r25-meta-creative-contract, owner friction F1, 2026-11-30): both are typed
  // objects on Meta's Ad Creative reference (AdCreativeContextualMultiAds, AdCreativeSourcingSpec), checked as objects.
  'contextual_multi_ads',
  'creative_sourcing_spec',
];
/**
 * Fields a read of a creative returns that a create does not take: Meta sets them (Ad Creative reference, Fields table;
 * r25-meta-creative-contract, 2026-11-30). Strip them from a read to send the rest back as a create.
 */
export const metaCreativeReadOnlyFields = [
  'id',
  'account_id',
  'status',
  'effective_object_story_id',
  'effective_authorization_category',
  'effective_instagram_media_id',
  'effective_instagram_story_id',
  'thumbnail_url',
  'thumbnail_id',
  'image_url',
  'video_id',
  'created_time',
  'updated_time',
  // The other AdCreative fields SDK 26.0.2 reads and create_ad_creative does not take (lead review S3-5).
  'auto_update',
  'call_to_action_type',
  'enable_direct_install',
  'collaborative_ads_lsb_image_bank_id',
  'photo_album_source_object_story_id',
  'link_deep_link_url',
  'link_destination_display_url',
  'messenger_sponsored_message',
  'object_store_url',
  'product_data',
];
/** Fields Meta adds inside a nested spec of a read (a site link's computed hash). */
const metaCreativeNestedReadOnly = ['site_link_hash'];
const dropNested = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(dropNested)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([k, x]) => x !== null && !metaCreativeNestedReadOnly.includes(k))
            .map(([k, x]) => [k, dropNested(x)]),
        )
      : v;
/** A creative read as a create body: the read without its read-only fields. A name keeps Meta's stored suffix; rename it. */
export const metaCreativeCopyBody = (read: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(read)
      .filter(([key, v]) => v !== null && !metaCreativeReadOnlyFields.includes(key))
      .map(([key, v]) => [key, dropNested(v)]),
  );
/**
 * The one destination a creative may choose (the owner's decision of 2026-09-29). Meta's v26.0 changelog
 * (https://developers.facebook.com/docs/graph-api/changelog/version26.0, read 2026-09-29): "Starting in API v26.0,
 * eligible ad creatives will automatically default to destination_spec.destination_type = WEBSITE_AND_SHOP when the
 * advertiser has a shop. Advertisers can opt out by explicitly setting destination_type to WEBSITE_AND_SHOP_OPT_OUT."
 * Meta's Business SDK types destination_type as a free string at 25.0.3 and 26.0.2, so the value is known from v26.0
 * only: a request at v25.0 (AMCP_META_API_VERSION=v25.0) may not set it. AMCP never sets it on its own.
 */
export const metaCreativeDestinations = ['WEBSITE_AND_SHOP_OPT_OUT'];
export const metaShopChangelog = 'https://developers.facebook.com/docs/graph-api/changelog/version26.0';
