import {MirrorError} from './errors.js';
import {redactUrlSecrets} from './security.js';
import type {Violation} from './violation-set.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * The remaining creative features of an Upgraded Smart+ ad (package r25-m4b-smartcreative; matrix A4, A6, A10 except end cards, A13, E12).
 * The pure parts of them: what the shape rules say, what the ad group and the state must hold, and what the review says. The shape rules
 * are applied where the contract's own rules run (src/tiktok-smart-plus-ads.ts, src/tiktok-smart-plus-ad-updates.ts), with their `collect` and
 * `invalid`, passed in because this is a leaf: it imports no module of the family.
 *
 * What the pages say (API for Business v1.3, read 2026-12-06; slugs create-an-upgraded-smart-ad, update-an-upgraded-smart-ad,
 * upgraded-smart-ad-creative-combinations-by-identity-and-ad-type and get-portfolios-within-an-ad-account):
 * - A4. `ad_configuration.identity_type` "required when creating non-Spark Ads on non-TikTok placements" with `CUSTOMIZED_USER`, and `identity_id`;
 *   "Non-Spark Ads on the TikTok placement are no longer supported"; "Creating non-Spark Ads using Custom Identities in ad groups that deliver to
 *   Automatic Placement or Select Placement" is no longer supported, and "Ad campaigns that deliver only to TikTok Ad Network or Global App Bundle
 *   placements are not affected". The combinations appendix, for CUSTOMIZED_USER: videos only (1 to 50 `video_info` with cover `image_info`, no
 *   `music_info`, no `tiktok_item_id`), carousels only (1 to 50, each 1 to 35 images and one `music_info`), or both, each with 1 to 5 `ad_text_list`.
 *   `creative_info.aigc_disclosure_type` (SELF_DISCLOSURE, NOT_DECLARED) "valid only when identity_type within ad_configuration is CUSTOMIZED_USER".
 *   The identity and the placement are proved from the reads (the identity read and the ad group's own row), never from the caller's word.
 * - A6. `call_to_action_list`, "Max size: 3", each `{call_to_action}`; "Whether this field is supported varies by ad type", and its values are on
 *   the page "Call-to-action enumeration", which this module does not read: no value is guessed, so a value is shaped (capitals, digits,
 *   underscores) and TikTok's answer decides. A Spark Ad on TikTok uses the dynamic CTA (`call_to_action_id`) only.
 * - A10. `interactive_add_on_list`, "Size range: 0-1", `{card_id}`: the ID of a portfolio of a card or sticker type (the list route returns them:
 *   `creative_portfolio_types` CARD, HOTEL_CARD, FLIGHT_CARD, DESTINATION_CARD, COUNTDOWN_STICKER, GIFTCODE_STICKER, INVENTORY_CARD, ...);
 *   "When you specify both end_card_list and interactive_add_on_list, interactive_add_on_list is ignored". `playable_list`, "Max size: 5",
 *   `{playable_url}`, valid only for app promotion (APP_INSTALL, SINGLE_VIDEO) and Minis campaigns, allowlist-only. `disclaimer`: `disclaimer_type`
 *   TEXT_ONLY or TEXT_LINK, `disclaimer_text.text` (90 characters; required for TEXT_ONLY), `disclaimer_clickable_texts` (at most 3, each `text`
 *   40 characters and `url`, required for TEXT_LINK; the texts together at most 40), valid "when the ad group includes TikTok placement"; "Once
 *   added to your ads, the disclaimer cannot be deleted". The update page: "You can only add a new disclaimer to an ad that does not already have
 *   one" and `disclaimer_type` cannot change. `auto_disclaimer_types`: EMISSION or DISCOUNT, "Max size: 1", valid only for a catalog creative
 *   ad of an Auto-Model catalog.
 * - A13. `tracking_info`: `impression_tracking_url` and `click_tracking_url`; `viewability_postbid_partner` and `brand_safety_postbid_partner`
 *   (DOUBLE_VERIFY, IAS, ZEFR; allowlist-only), each with a `*_vast_url` "Required when ... is IAS"; the update page: the partners and their
 *   VAST URLs can be updated "before the ad passes the review and becomes active". `tracking_offline_event_set_ids` and the pixel were built
 *   before this package (src/tiktok-smart-plus-ads.ts, src/tiktok-smart-plus-pixels.ts).
 */
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
// The page's limits ("Length limit: 90 characters", "40 characters") count characters; no TikTok sentence counts CJK twice here, so code points are counted.
const width = (s: string) => [...s].length;
type Invalid = (field: string, message: string) => never;
type Collect = (found: Violation[], rule: () => void) => boolean;

export const maxCtaList = 3,
  maxPlayables = 5,
  maxClickableTexts = 3;
/** The partners of "Create an Upgraded Smart+ Ad" (`viewability_postbid_partner`, `brand_safety_postbid_partner`), and UNSET as a read returns it. */
export const trackingPartners: readonly string[] = ['DOUBLE_VERIFY', 'IAS', 'ZEFR'];
const urlKeys = ['impression_tracking_url', 'click_tracking_url', 'viewability_vast_url', 'brand_safety_vast_url'];
const partnerPairs: readonly (readonly [string, string])[] = [
  ['viewability_postbid_partner', 'viewability_vast_url'],
  ['brand_safety_postbid_partner', 'brand_safety_vast_url'],
];

/**
 * A tracking URL a caller may set: an absolute URL with a host, no credentials, no whitespace, no fragment. No scheme rule: TikTok's pages state none for
 * these keys (lead decision, 2026-12-06), so TikTok decides whether http is accepted.
 */
export const cleanUrl = (v: unknown): boolean => {
  if (typeof v !== 'string' || v.length > 2048 || /\s/.test(v)) return false;
  try {
    const u = new URL(v);
    return !!u.hostname && !u.username && !u.password && !u.hash && !v.includes('#');
  } catch {
    return false;
  }
};
/** A link of a disclaimer or a playable: an absolute URL with no whitespace or credentials, at most 2048 characters. The pages set no scheme rule for these fields. */
export const plainUrl = (v: unknown): boolean => {
  if (typeof v !== 'string' || v.length > 2048 || /\s/.test(v)) return false;
  try {
    const u = new URL(v);
    return !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
};
/** What the review shows of a link: the advertiser's own URL, with the values of its credential and signing parameters hidden (as the logs hold it). */
const shown = (u: unknown): unknown => (typeof u === 'string' ? redactUrlSecrets(u).value : null);

/**
 * Whether an ad (a request body, or a row a read returned) is a non-Spark ad under a custom identity: its identity is named in
 * `ad_configuration` and its creatives are not the catalog's own (a catalog creative ad with CUSTOMIZED_USER is src/tiktok-smart-plus-catalog.ts's).
 */
export const isCustomIdentityAd = (x: unknown): boolean =>
  obj(x) &&
  obj(x.ad_configuration) &&
  x.ad_configuration.identity_type === 'CUSTOMIZED_USER' &&
  x.ad_configuration.catalog_creative_toggle !== true;

/** The identity rules of a custom identity ad's configuration (A4); the placement and the identity read are the state's. */
export function checkCustomIdentity(b: JsonObject, found: Violation[], collect: Collect, invalid: Invalid): void {
  const ac = b.ad_configuration as JsonObject;
  collect(found, () => {
    if (typeof ac.identity_id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(ac.identity_id))
      invalid(
        'ad_configuration.identity_id',
        'An ad under a custom identity names it in ad_configuration.identity_id: the ID of a custom identity (CUSTOMIZED_USER) of the selected advertiser.',
      );
  });
  collect(found, () => {
    if (ac.identity_authorized_bc_id !== undefined)
      invalid(
        'ad_configuration.identity_authorized_bc_id',
        'identity_authorized_bc_id belongs to a Business Center identity (BC_AUTH_TT); a custom identity has none.',
      );
  });
  collect(found, () => {
    if (ac.dark_post_status !== undefined)
      invalid(
        'ad_configuration.dark_post_status',
        'dark_post_status is valid only for Spark Ads Push, which publish a post of a TikTok account; an ad under a custom identity takes none.',
      );
  });
}

/** `call_to_action_list` of a non-Spark ad (A6): 1 to 3 distinct `{call_to_action}`, each a value of TikTok's enumeration (its answer decides which). */
export function checkCtaList(list: unknown, found: Violation[], collect: Collect, invalid: Invalid): void {
  collect(found, () => {
    const values = Array.isArray(list) ? list.map(c => (obj(c) ? c.call_to_action : undefined)) : [];
    if (
      !Array.isArray(list) ||
      !list.length ||
      list.length > maxCtaList ||
      !list.every(c => obj(c) && Object.keys(c).every(k => k === 'call_to_action')) ||
      !values.every(v => typeof v === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(v)) ||
      new Set(values).size !== values.length
    )
      invalid(
        'call_to_action_list',
        'call_to_action_list holds 1-3 distinct {call_to_action}, each a call-to-action value of TikTok’s enumeration, such as LEARN_MORE.',
      );
  });
}

/** `interactive_add_on_list` (A10): exactly one `{card_id}` ("Size range: 0-1"), and none beside end cards, which TikTok would ignore it for. */
export function checkAddOns(
  list: unknown,
  endCards: unknown,
  found: Violation[],
  collect: Collect,
  invalid: Invalid,
): void {
  collect(found, () => {
    if (
      !Array.isArray(list) ||
      list.length !== 1 ||
      !obj(list[0]) ||
      Object.keys(list[0]).some(k => k !== 'card_id') ||
      !numeric(list[0].card_id)
    )
      invalid(
        'interactive_add_on_list',
        'interactive_add_on_list holds one {card_id}: the ID of a card or sticker portfolio of the selected advertiser.',
      );
  });
  collect(found, () => {
    if (endCards !== undefined)
      invalid(
        'interactive_add_on_list',
        'TikTok ignores interactive_add_on_list when end_card_list is also sent: send the end cards or the add-on, not both.',
      );
  });
}

/** `playable_list` (A10, allowlist-only): 1 to 5 distinct `{playable_url}`, each one https URL (from "Upload playables" or the playable read). */
export function checkPlayables(list: unknown, found: Violation[], collect: Collect, invalid: Invalid): void {
  collect(found, () => {
    const urls = Array.isArray(list) ? list.map(p => (obj(p) ? p.playable_url : undefined)) : [];
    if (
      !Array.isArray(list) ||
      !list.length ||
      list.length > maxPlayables ||
      !list.every(p => obj(p) && Object.keys(p).every(k => k === 'playable_url')) ||
      !urls.every(plainUrl) ||
      new Set(urls).size !== urls.length
    )
      invalid(
        'playable_list',
        'playable_list holds 1-5 distinct {playable_url}, each one link (no spaces or credentials) of a playable of the selected advertiser.',
      );
  });
}

/** `disclaimer` (A10): its type and the text or the clickable texts the type needs, with the page's lengths. */
export function checkDisclaimer(d: unknown, found: Violation[], collect: Collect, invalid: Invalid): void {
  const shaped = collect(found, () => {
    if (
      !obj(d) ||
      Object.keys(d).some(k => !['disclaimer_type', 'disclaimer_text', 'disclaimer_clickable_texts'].includes(k))
    )
      invalid(
        'disclaimer',
        'disclaimer holds disclaimer_type (TEXT_ONLY or TEXT_LINK), disclaimer_text and disclaimer_clickable_texts only. A disclaimer added to an ad cannot be removed (TikTok: "the disclaimer cannot be deleted"), so an empty or null disclaimer is no request.',
      );
  });
  if (!shaped) return;
  const x = d as JsonObject;
  collect(found, () => {
    if (!['TEXT_ONLY', 'TEXT_LINK'].includes(x.disclaimer_type as string))
      invalid('disclaimer.disclaimer_type', 'disclaimer_type is TEXT_ONLY or TEXT_LINK.');
  });
  const text = obj(x.disclaimer_text) ? x.disclaimer_text.text : undefined;
  collect(found, () => {
    if (
      x.disclaimer_text !== undefined &&
      (!obj(x.disclaimer_text) ||
        Object.keys(x.disclaimer_text).some(k => k !== 'text') ||
        typeof text !== 'string' ||
        !text.trim() ||
        width(text) > 90)
    )
      invalid('disclaimer.disclaimer_text', 'disclaimer_text is {text}: a nonblank text of at most 90 characters.');
  });
  collect(found, () => {
    if (x.disclaimer_type === 'TEXT_ONLY' && x.disclaimer_text === undefined)
      invalid('disclaimer.disclaimer_text', 'A TEXT_ONLY disclaimer needs disclaimer_text.');
  });
  const clicks = x.disclaimer_clickable_texts;
  const clicksOk = collect(found, () => {
    if (
      clicks !== undefined &&
      (!Array.isArray(clicks) ||
        !clicks.length ||
        clicks.length > maxClickableTexts ||
        !clicks.every(
          c =>
            obj(c) &&
            Object.keys(c).every(k => k === 'text' || k === 'url') &&
            typeof c.text === 'string' &&
            !!c.text.trim() &&
            width(c.text) <= 40 &&
            (c.url === undefined || plainUrl(c.url)),
        ) ||
        clicks.reduce((n: number, c: JsonObject) => n + width(String(c.text)), 0) > 40)
    )
      invalid(
        'disclaimer.disclaimer_clickable_texts',
        'disclaimer_clickable_texts holds 1-3 {text, url}: texts of at most 40 characters together, each url a link (no spaces or credentials).',
      );
  });
  collect(found, () => {
    if (
      x.disclaimer_type === 'TEXT_LINK' &&
      (clicks === undefined || (clicksOk && !(clicks as JsonObject[]).every(c => c.url !== undefined)))
    )
      invalid(
        'disclaimer.disclaimer_clickable_texts',
        'A TEXT_LINK disclaimer needs disclaimer_clickable_texts, each with its url.',
      );
  });
}

/** `ad_configuration.auto_disclaimer_types` (A10): one of EMISSION and DISCOUNT, with catalog creatives; the Auto-Model catalog is the state's. */
export function checkAutoDisclaimer(
  ac: JsonObject,
  at: string,
  found: Violation[],
  collect: Collect,
  invalid: Invalid,
): void {
  const v = ac.auto_disclaimer_types;
  if (v === undefined) return;
  collect(found, () => {
    if (!Array.isArray(v) || v.length !== 1 || !['EMISSION', 'DISCOUNT'].includes(v[0] as string))
      invalid(at + 'auto_disclaimer_types', 'auto_disclaimer_types holds one of EMISSION and DISCOUNT.');
  });
  collect(found, () => {
    if (ac.catalog_creative_toggle !== true)
      invalid(
        at + 'auto_disclaimer_types',
        'auto_disclaimer_types goes with catalog creatives (catalog_creative_toggle true).',
      );
  });
}

/** The third-party tracking keys of `tracking_info` (A13): absolute URLs (no scheme rule), and the partners with the VAST URL IAS needs. Each is a rule of its own. */
export function checkTrackingExtras(
  t: JsonObject,
  at: string,
  found: Violation[],
  collect: Collect,
  invalid: Invalid,
): void {
  for (const k of urlKeys)
    collect(found, () => {
      if (t[k] !== undefined && !cleanUrl(t[k]))
        invalid(
          at + 'tracking_info.' + k,
          k + ' must be one absolute URL of at most 2048 characters, without spaces, credentials or a fragment.',
        );
    });
  for (const [partner, vast] of partnerPairs) {
    collect(found, () => {
      if (t[partner] !== undefined && t[partner] !== 'UNSET' && !trackingPartners.includes(t[partner] as string))
        invalid(at + 'tracking_info.' + partner, partner + ' is DOUBLE_VERIFY, IAS or ZEFR, or UNSET.');
    });
    collect(found, () => {
      if (t[partner] === 'IAS' && t[vast] === undefined)
        invalid(at + 'tracking_info.' + vast, vast + ' is required when ' + partner + ' is IAS.');
    });
  }
}

/** Whether a configuration names a partner other than UNSET (a paid third-party service; allowlist-only at TikTok). */
export const namesPartner = (ac: unknown): boolean =>
  obj(ac) &&
  obj(ac.tracking_info) &&
  partnerPairs.some(
    ([p]) => (ac.tracking_info as JsonObject)[p] !== undefined && (ac.tracking_info as JsonObject)[p] !== 'UNSET',
  );

/** The add-on cards of a request as the end card read takes them (the same list route: "Get portfolios or end cards within an ad account"). */
export const addOnCards = (list: unknown): JsonObject[] =>
  (Array.isArray(list) ? list : [])
    .filter((e): e is JsonObject => obj(e) && typeof e.card_id === 'string')
    .map(e => ({end_card_id: e.card_id}));

/**
 * The add-on cards are the advertiser's and are no end cards (checked against the state the review read, at prepare and again at execute):
 * a portfolio the list did not return is not the advertiser's. The type of a card is TikTok's to judge, but an END_CARD has its own field.
 */
export function checkAddOnState(list: unknown, data: JsonObject[], invalid: Invalid): void {
  const rows = data.flatMap(d => (Array.isArray(d.end_cards) ? (d.end_cards as JsonObject[]) : []));
  addOnCards(list).forEach(e => {
    const id = e.end_card_id as string,
      row = rows.find(r => r.id === id);
    if (!row)
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'Add-on card ' + id + ' was not returned for the selected advertiser.',
        {
          card_id: id,
        },
      );
    if (row.type === 'END_CARD')
      invalid(
        'interactive_add_on_list',
        'Portfolio ' +
          id +
          ' is an end card: name it in end_card_list; interactive_add_on_list takes a card or sticker.',
      );
  });
}

/**
 * Whether an ad group's own row says it delivers on the TikTok placement: true for automatic placement (the page: leave placement_type and
 * placements unset) and for selected placements that include TikTok, false for selected placements that leave it out, undefined where the row
 * chose placements but lists none (not provable either way).
 */
export function includesTikTokPlacement(group: JsonObject | undefined): boolean | undefined {
  if (!group) return undefined;
  if (group.placement_type !== 'PLACEMENT_TYPE_NORMAL') return true;
  return Array.isArray(group.placements) ? group.placements.includes('PLACEMENT_TIKTOK') : undefined;
}

/**
 * The state rules of a custom identity ad (A4): its ad group does not deliver on the TikTok placement (proved by the ad group's row, never by
 * the caller), and its identity is read for the advertiser, available and no political account.
 */
export function checkCustomIdentityState(b: JsonObject, group: JsonObject, data: JsonObject[], invalid: Invalid): void {
  if (includesTikTokPlacement(group) === true)
    invalid(
      'adgroup_id',
      'Ad group ' +
        String(b.adgroup_id) +
        ' delivers on the TikTok placement (automatic placement, or TikTok among its placements). TikTok no longer accepts new non-Spark ads under a custom identity there: use a Spark Ads identity (TT_USER or BC_AUTH_TT), or an ad group that delivers only on Pangle or the Global App Bundle.',
    );
  const ac = b.ad_configuration as JsonObject,
    info = data
      .map(d => d.identity_info)
      .find(r => obj(r) && String(r.identity_id) === ac.identity_id && r.identity_type === 'CUSTOMIZED_USER') as
      JsonObject | undefined;
  if (!info)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Identity ' + String(ac.identity_id) + ' (CUSTOMIZED_USER) was not returned for the selected advertiser.',
      {identity_id: ac.identity_id},
    );
  // "Get info about an identity" (get-info-about-an-identity, read 2026-12-06): available_status is "only valid for TT_USER and BC_AUTH_TT" and is_gpppa is
  // about Spark Ads, so neither judges a CUSTOMIZED_USER identity: it is found by the read and TikTok decides the rest.
}

/**
 * The state rules of the add-ons that depend on the ad group (A10), for a create: playables are valid only for app promotion and Growth Max
 * ad groups, a disclaimer only where the ad group includes the TikTok placement, automatic disclaimers only for a catalog ad group.
 */
export function checkExtrasState(
  b: JsonObject,
  group: JsonObject,
  kind: {app: boolean; minis: boolean; catalog: boolean},
  invalid: Invalid,
): void {
  const id = String(b.adgroup_id);
  if (b.playable_list !== undefined && !(kind.app || kind.minis))
    invalid(
      'playable_list',
      'Playable ads are valid for app promotion ads (an app install ad group) and Growth Max ad groups; ad group ' +
        id +
        ' is neither.',
    );
  if (b.disclaimer !== undefined && includesTikTokPlacement(group) === false)
    invalid(
      'disclaimer',
      'A disclaimer is valid only where the ad group includes the TikTok placement; ad group ' + id + ' excludes it.',
    );
  const ac = b.ad_configuration as JsonObject;
  if (ac.auto_disclaimer_types !== undefined && !kind.catalog)
    invalid(
      'ad_configuration.auto_disclaimer_types',
      'auto_disclaimer_types are valid only for a catalog ad group (an Auto-Model catalog); ad group ' +
        id +
        ' has no catalog.',
    );
}

/** What the review says of the features that only TikTok's allowlist opens: one fixed sentence each (the rule of r25-m4b-COMMON). */
export const tiktokPlayableAllowlistNotice =
  'Playable ads are an allowlist-only feature of TikTok: an advertiser that is not on its allowlist is refused with code 40118, and nothing is created or changed.';
export const tiktokPartnerAllowlistNotice =
  'Viewability and brand safety partners are an allowlist-only feature of TikTok: an advertiser that is not on its allowlist is refused with code 40118, and nothing is created or changed. TikTok accepts a change of a partner only before the ad passes review and becomes active.';
export const tiktokDisclaimerNotice =
  'Once added to an ad, a disclaimer cannot be removed and its type (TEXT_ONLY or TEXT_LINK) cannot change; its text (and url) can be updated.';
export const tiktokTrackingUrlNotice =
  'The tracking URLs are the advertiser’s own and are sent as given; they are shown here, and kept in logs, without the values of their credential and signing parameters.';
export const tiktokCustomIdentityNote =
  'A non-Spark ad under a custom identity: the ad group does not deliver on the TikTok placement, which TikTok no longer accepts for new ads of this kind. TikTok decides the call to action it accepts for this ad type.';
/** The note of a create whose ad group's placements the read could not prove either way (no placement claim), and of an edit (existing ads "remain unaffected and editable"). */
export const tiktokCustomIdentityPlainNote =
  'A non-Spark ad under a custom identity. TikTok decides the call to action it accepts for this ad type.';
export const tiktokCustomIdentityEditNote =
  'A non-Spark ad under a custom identity; the identity is kept as the ad’s read holds it. TikTok decides the call to action it accepts for this ad type.';

/** The features of a request that only an allowlist opens, as the allowlist refusal names them (end cards and kept creatives are src/tiktok-smart-plus-push.ts's). */
export function allowlistExtras(plan?: CompiledRequest): string[] {
  if (plan?.callerFeatures) return plan.callerFeatures;
  if (!plan || !obj(plan.body)) return [];
  const b = plan.body,
    named = [
      obj(b.ad_configuration) ? b.ad_configuration : undefined,
      obj(b.ad_configuration_patch) ? b.ad_configuration_patch : undefined,
    ];
  return [
    ...(b.playable_list !== undefined ? ['playable_list (playable ads)'] : []),
    ...(named.some(namesPartner) ? ['a viewability or brand safety partner in tracking_info'] : []),
  ];
}
/** The refusal 40118 of a request that uses allowlist features, with all of them named. */
export const tiktokExtrasAllowlistRefusal = (features: string[]): string =>
  'TikTok refused this request with code 40118: the advertiser is not on its allowlist for a feature the request uses, and nothing was created or changed. The request uses ' +
  features.join(', ') +
  ', which TikTok opens to allowlisted advertisers only: ask TikTok to allowlist this advertiser for the ones the request uses.';

/**
 * The review's part for the creative features of a request (what the request names, as the review shows it): one key per feature, only for the
 * ones the request uses, so that a request that uses none is reviewed exactly as before.
 */
export function extrasImpact(
  b: JsonObject,
  how: {edit?: boolean; offTikTok?: boolean; read?: JsonObject} = {},
): JsonObject {
  const out: JsonObject = {},
    ac = obj(b.ad_configuration) ? b.ad_configuration : obj(b.ad_configuration_patch) ? b.ad_configuration_patch : {};
  // The placement sentence only where the ad group's row proved it (`offTikTok`); an edit reads no ad group and makes no placement claim.
  if (isCustomIdentityAd(b))
    out.custom_identity = {
      identity_id: ac.identity_id,
      note: how.edit
        ? tiktokCustomIdentityEditNote
        : how.offTikTok
          ? tiktokCustomIdentityNote
          : tiktokCustomIdentityPlainNote,
    };
  if (Array.isArray(b.call_to_action_list) && isCustomIdentityAd(b))
    out.call_to_action_list = b.call_to_action_list.map(c => (obj(c) ? c.call_to_action : null));
  if (Array.isArray(b.interactive_add_on_list))
    out.interactive_add_ons = {card_ids: addOnCards(b.interactive_add_on_list).map(e => e.end_card_id)};
  if (Array.isArray(b.playable_list))
    out.playables = {
      count: b.playable_list.length,
      playable_urls: b.playable_list.map(p => (obj(p) ? shown(p.playable_url) : null)),
      allowlist: tiktokPlayableAllowlistNotice,
    };
  if (obj(b.disclaimer)) {
    const text = obj(b.disclaimer.disclaimer_text) ? b.disclaimer.disclaimer_text.text : null;
    out.disclaimer = {
      disclaimer_type: b.disclaimer.disclaimer_type ?? null,
      text,
      clickable_texts: (Array.isArray(b.disclaimer.disclaimer_clickable_texts)
        ? b.disclaimer.disclaimer_clickable_texts
        : []
      ).map(c => (obj(c) ? {text: c.text ?? null, url: shown(c.url)} : null)),
      note: tiktokDisclaimerNotice,
    };
  }
  if (Array.isArray(ac.auto_disclaimer_types)) out.auto_disclaimer_types = ac.auto_disclaimer_types;
  const t = obj(ac.tracking_info) ? ac.tracking_info : {};
  // An edit restates what the ad's read holds (r25-restate-verbatim): a URL or partner equal to the read is kept as read, not a change and not a request.
  const was = obj(how.read) && obj(how.read.tracking_info) ? how.read.tracking_info : {},
    kept = (k: string) => how.read !== undefined && JSON.stringify(t[k]) === JSON.stringify(was[k]),
    urlSet = urlKeys.filter(k => t[k] !== undefined),
    partnerSet = partnerPairs.map(([p]) => p).filter(p => t[p] !== undefined && t[p] !== 'UNSET'),
    urls = Object.fromEntries(urlSet.filter(k => !kept(k)).map(k => [k, shown(t[k])])),
    partners = Object.fromEntries(partnerSet.filter(p => !kept(p)).map(p => [p, t[p]])),
    keptAsRead = Object.fromEntries([
      ...urlSet.filter(kept).map(k => [k, shown(t[k])]),
      ...partnerSet.filter(kept).map(p => [p, t[p]]),
    ]);
  if (Object.keys(urls).length || Object.keys(partners).length || Object.keys(keptAsRead).length)
    out.third_party_tracking = {
      ...urls,
      ...partners,
      ...(Object.keys(keptAsRead).length ? {kept_as_read: keptAsRead} : {}),
      ...(urlSet.length ? {urls_note: tiktokTrackingUrlNotice} : {}),
      ...(Object.keys(partners).length ? {allowlist: tiktokPartnerAllowlistNotice} : {}),
    };
  return out;
}

/**
 * The extra lists of a read-back as the comparison reads them (the sent request goes through the same function): the card IDs and the
 * playable URLs as sorted sets, the disclaimer by its type, text and clickable texts. Keys the ad's read does not carry are left alone.
 */
export function projectExtras(out: JsonObject, row: JsonObject): void {
  if (Array.isArray(row.interactive_add_on_list))
    out.interactive_add_on_list = row.interactive_add_on_list
      .map((e: unknown) => String(obj(e) ? (e.card_id ?? '') : e))
      .sort();
  if (Array.isArray(row.playable_list))
    out.playable_list = row.playable_list.map((p: unknown) => String(obj(p) ? (p.playable_url ?? '') : p)).sort();
  if (obj(row.disclaimer)) {
    const d = row.disclaimer;
    out.disclaimer = {
      disclaimer_type: d.disclaimer_type ?? null,
      text: obj(d.disclaimer_text) ? (d.disclaimer_text.text ?? null) : null,
      clickable_texts: (Array.isArray(d.disclaimer_clickable_texts) ? d.disclaimer_clickable_texts : [])
        .map((c: unknown) => (obj(c) ? {text: c.text ?? null, url: c.url ?? null} : null))
        .sort((p: unknown, q: unknown) => (JSON.stringify(p) < JSON.stringify(q) ? -1 : 1)),
    };
  }
}
