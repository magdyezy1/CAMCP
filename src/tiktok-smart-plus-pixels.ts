import {MirrorError} from './errors.js';
import {tiktokPixelListPath} from './tiktok-custom-conversions.js';
import {impossibleRule, routeAlternative} from './violation-set.js';
import type {Alternative} from './violation-set.js';
import type {JsonObject} from './types.js';
import {catalogGroup} from './tiktok-smart-plus-catalog.js';

/**
 * The tracking pixel of an Upgraded Smart+ ad, `ad_configuration.tracking_info.tracking_pixel_id` (T5, r25-m4-smartedits). API for
 * Business v1.3 "Create an Upgraded Smart+ Ad" and "Update an Upgraded Smart+ Ad" (https://business-api.tiktok.com/portal/docs/create-an-upgraded-smart-ad/v1.3
 * and .../update-an-upgraded-smart-ad/v1.3, read by the lead on 2026-11-20, impl/r25-m4-DOCS-EVIDENCE.md section 3) say that it is
 * "Valid only in any of the following scenarios": the objective is APP_PROMOTION (APP_INSTALL or APP_RETARGETING), or it is
 * LEAD_GENERATION and the ad group's promotion_target_type is not EXTERNAL_WEBSITE (the Instant Form); and that an ad group's own
 * pixel_id, when it has one, "must match it". No scenario names WEB_CONVERSIONS, Sales or TRAFFIC: a website ad's pixel is its ad
 * group's (`pixel_id`, with the CONVERT goal; src/tiktok-smart-plus-adgroups.ts). AMCP has no app promotion contract, and its lead
 * ad groups are INSTANT_PAGE ones, so the Instant Form case is the documented one it qualifies. TikTok reads an ad with no pixel as
 * "0" (the reads of 2026-11-21), which is therefore accepted as "none".
 *
 * The pixel is read from the advertiser's pixel list (it must be returned and not unbound; a shared pixel is reported), and it must
 * match the ad group's pixel when the ad group has one. A review reads the ad group for this: a create already does, and an edit
 * reads the ad's ad group once the edit names a pixel.
 */
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
/** The field every refusal of an ad's pixel names. */
export const tiktokAdPixelField = 'ad_configuration.tracking_info.tracking_pixel_id';

function invalid(field: string, message: string): never {
  throw new MirrorError('INVALID_TIKTOK_SMART_PLUS_AD', message, {field});
}

/** The pixel an `ad_configuration` names: a numeric ID. "0" (none, as TikTok reads it) and no pixel at all are undefined. */
export function tiktokAdPixel(configuration: unknown): string | undefined {
  if (!obj(configuration) || !obj(configuration.tracking_info)) return undefined;
  const id = configuration.tracking_info.tracking_pixel_id;
  return numeric(id) ? id : undefined;
}
/**
 * The pixel an ad holds, as TikTok read it: any value but none ("0", no value, an empty value), however it is written, so that an
 * ad whose pixel is in a form this contract does not know is never read as having none (a restated configuration could clear it).
 */
export function tiktokHeldPixel(configuration: unknown): string | undefined {
  if (!obj(configuration) || !obj(configuration.tracking_info)) return undefined;
  const id = configuration.tracking_info.tracking_pixel_id;
  return id === undefined || id === null || id === '' || id === 0 || id === '0' ? undefined : String(id);
}
/** What a message may repeat of an ID TikTok returned: digits only, and otherwise the words `otherwise`. */
export const tiktokQuotedId = (v: unknown, otherwise: string) =>
  ['string', 'number'].includes(typeof v) && /^[0-9]{1,32}$/.test(String(v)) ? String(v) : otherwise;
/** The advertiser's pixel list read of one pixel, as a review reads it (the Smart+ ad group does the same). */
export const tiktokAdPixelRead = (accountId: string | undefined, pixel: string) => ({
  path: tiktokPixelListPath,
  query: {advertiser_id: accountId, pixel_id: pixel},
  action: 'tiktok_pixel_list_get',
});
const pixelRow = (state: unknown[], pixel: string) =>
  state
    .flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.pixels) ? s.data.pixels : []))
    .find((p: JsonObject) => String(p?.pixel_id) === pixel) as JsonObject | undefined;

/** How an ad group admits an ad-level pixel: the Instant Form lead group AMCP creates, a website group (its pixel is the group's), or neither. */
export type TiktokPixelGroupKind = 'instant_form' | 'website' | 'other';
export function tiktokPixelGroupKind(group: JsonObject, campaign?: JsonObject): TiktokPixelGroupKind {
  if (group.promotion_type === 'LEAD_GENERATION' && group.promotion_target_type === 'INSTANT_PAGE')
    return 'instant_form';
  // r25-tracking-gaps item 4 (lead, 2026-12-03): scenario 1 of "Create an Upgraded Smart+ Ad" and "Update an Upgraded Smart+ Ad" (read 2026-12-03,
  // content_slug create-an-upgraded-smart-ad and update-an-upgraded-smart-ad, v1.3): `tracking_pixel_id` is valid when the campaign is
  // APP_PROMOTION with app_promotion_type APP_INSTALL or APP_RETARGETING, whose ad groups are APP_ANDROID or APP_IOS ones. They admit an ad-level pixel as the Instant Form does.
  // r25-smartplus-catalog (review S2-2): a Sales to an app catalog ad group (its row has a catalog_id) is in neither documented scenario (slug
  // create-an-upgraded-smart-ad, read 2026-12-04: tracking_pixel_id is "Valid only in" app promotion and lead generation), so it admits none.
  if (
    ['APP_ANDROID', 'APP_IOS'].includes(group.promotion_type) &&
    ['INSTALL', 'IN_APP_EVENT', 'VALUE'].includes(group.optimization_goal) &&
    // r25-smartplus-catalog-3b (review S1-2): an app online-to-offline or app travel catalog ad group is an app promotion one, whose ad-level pixel both pages document
    // ("tracking_pixel_id: Specify a valid value or not specified"); the campaign row tells it from Sales to an app (WEB_CONVERSIONS).
    (!catalogGroup(group) || campaign?.objective_type === 'APP_PROMOTION')
  )
    return 'instant_form';
  // The direct message, instant messaging app and phone call guides list `tracking_pixel_id` (optional) among the ad's tracking, and scenario 2
  // above holds for them (their promotion_target_type is not EXTERNAL_WEBSITE: r25-m4b-smartlead, pages read 2026-11-29). The multiple location
  // guide lists none, so such a group stays `other`.
  if (
    group.promotion_type === 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE' ||
    group.promotion_type === 'LEAD_GEN_CLICK_TO_SOCIAL_MEDIA_APP_MESSAGE' ||
    group.promotion_type === 'LEAD_GEN_CLICK_TO_CALL'
  )
    return 'instant_form';
  return group.promotion_type === 'WEBSITE' ? 'website' : 'other';
}

type Route = {gateway: string; accountId?: string};
/**
 * Where a website ad's pixel can be set instead (r25-restate-first, the A-note). The ad group's pixel is set when the ad group is created: the
 * Smart+ ad group update has no `pixel_id` (its native field list, generated/registry.json, and AMCP's own edit list), so that of an existing
 * group cannot change through any route AMCP knows. The Ads Manager path is the lead's wording of 2026-12-02, from the owner's own attach of a
 * pixel to two Traffic ads there; no TikTok page in the repo names it, so it is offered as where the owner did it, not as documented.
 */
const adsManagerPixel: Alternative = {
  kind: 'provider_ui',
  text: 'In TikTok Ads Manager, open the ad, then Tracking settings, then Website events (where the owner attached a pixel to Traffic ads).',
};
const pixelIsTheGroups = (route: Route): Alternative[] => [
  routeAlternative(
    route,
    'tiktok_smart_plus_adgroup_create',
    {},
    'A new ad group created with pixel_id on a CONVERT goal carries the pixel for the ads in it; the ad is then created in that ad group.',
  ),
  {
    kind: 'api_limit',
    text: 'API limit: the pixel of an existing Smart+ ad group cannot be changed (the Smart+ ad group update takes no pixel_id), and TikTok’s API does not apply an ad-level pixel to a website ad.',
  },
];
/** A website ad takes no pixel of its own at creation (its pixel is the ad group's), and no other ad group has a documented scenario. */
export function tiktokRefuseCreatedPixel(kind: TiktokPixelGroupKind, route: Route): void {
  if (kind === 'website')
    impossibleRule(
      'INVALID_TIKTOK_SMART_PLUS_AD',
      tiktokAdPixelField,
      'A website ad takes no tracking pixel of its own: its pixel is the ad group’s (pixel_id on a CONVERT ad group), and TikTok documents no ad-level pixel for a website ad.',
      pixelIsTheGroups(route),
    );
  if (kind === 'other') tiktokRefuseUndocumentedGroup();
}
/**
 * What an edit that names a pixel is refused with, by the kind of ad group the ad is in (r25-field3-livefix, item 4). TikTok applies an ad-level
 * pixel only to Instant Form lead ads and app promotion ads. The live check LV-20 (b) of 2026-11-21 sent `ad_configuration.tracking_info.
 * tracking_pixel_id` for a website Smart+ ad: TikTok answered code 0 and kept "0", and only the read-back caught it. Until then an edit of a website
 * ad's pixel was sent as a probe (`websitePixelProbe`); it is refused before any request, as the create of a website ad with a pixel has been.
 * Since r25-restate-first the refusal is for a website ad whose ad group HOLDS a pixel (a CONVERT goal), whose pixel is the group's; a website ad
 * whose ad group holds none is the probe again (`tiktokPixelProbe`). An Instant Form ad's pixel is the documented scenario and is not refused
 * here. The refusal is `impossible`, with where it can be done instead.
 */
export function tiktokRefuseEditedPixel(kind: TiktokPixelGroupKind, route: Route, group?: JsonObject): void {
  if (kind === 'website') {
    // r25-tracking-gaps item 3 (lead, 2026-12-03): a pixel AMCP cannot set is refused before sending, and an ad group that holds the pixel
    // already tracks the ad. TikTok shows the ad-level pixel of such an ad as "0" by design.
    const own = group?.pixel_id,
      held = own !== undefined && own !== null && !['', '0'].includes(String(own)) ? tiktokQuotedId(own, '') : '';
    impossibleRule(
      'INVALID_TIKTOK_SMART_PLUS_AD',
      tiktokAdPixelField,
      'TikTok applies an ad-level pixel only to Instant Form lead ads and app promotion ads: on a website ad it accepts tracking_pixel_id and keeps "0" (checked live on 2026-11-21). A website ad’s pixel is its ad group’s: set pixel_id on a CONVERT ad group. ' +
        (own !== undefined && own !== null && !['', '0'].includes(String(own))
          ? 'This ad’s ad group already holds ' +
            (held ? 'pixel ' + held : 'a pixel') +
            ', and that pixel already tracks the ad; the ad-level "0" is how TikTok shows it. '
          : '') +
        'Nothing was sent.',
      [...pixelIsTheGroups(route), adsManagerPixel],
    );
  }
  if (kind === 'other') tiktokRefuseUndocumentedGroup();
}
export function tiktokRefuseUndocumentedGroup(): never {
  return impossibleRule(
    'INVALID_TIKTOK_SMART_PLUS_AD',
    tiktokAdPixelField,
    'TikTok documents tracking_pixel_id only for app promotion ads and for Instant Form lead generation ads; this ad’s ad group is neither, so an ad-level pixel is not qualified for it.',
    [
      {
        kind: 'api_limit',
        text: 'API limit: TikTok’s documentation names an ad-level pixel only for app promotion and Instant Form lead ads, and no route of AMCP sets one on this kind of ad.',
      },
    ],
  );
}
/**
 * The edit of a website ad's pixel whose ad group holds none (a click or landing page view goal, no catalog): the only website ad whose ad-level pixel
 * AMCP sends. A website ad whose ad group holds a pixel (CONVERT, VALUE) keeps its refusal: its pixel is the group's (LV-20 (b) of 2026-11-21).
 * - CLICK (the Traffic objective) is a supported write, verified live on 2026-12-03 (lead; production f2dac425): TikTok kept the ad-level
 *   `tracking_pixel_id` on a test ad and on three Traffic ads, each read back independently. It is sent like any edit, and the read-back must show it.
 * - TRAFFIC_LANDING_PAGE_VIEW is unproven, so it stays a declared probe: sent once, and the read-back decides (r25-restate-first, item 4).
 * (r25-tracking-gaps item 3 refused a CONVERT or VALUE ad group's edit before sending and made the Traffic case a switch; the live result replaced the switch.)
 */
export function tiktokPixelEditable(group: JsonObject): boolean {
  const pixel = group.pixel_id,
    catalog = group.catalog_id,
    none = (v: unknown) => v === undefined || v === null || ['', '0'].includes(String(v));
  return (
    tiktokPixelGroupKind(group) === 'website' &&
    none(catalog) &&
    none(pixel) &&
    !['CONVERT', 'VALUE'].includes(group.optimization_goal)
  );
}
/** The one edit that is still an experiment: a landing page view ad group (the click goal is proven, `tiktokPixelEditable`). */
export const tiktokPixelProbe = (group: JsonObject): boolean =>
  tiktokPixelEditable(group) && group.optimization_goal !== 'CLICK';
/** The edit that is a supported write: a click (Traffic) ad group that holds no pixel. */
export const tiktokPixelVerified = (group: JsonObject): boolean =>
  tiktokPixelEditable(group) && group.optimization_goal === 'CLICK';
/** What the review of a supported edit says: where the proof is, and that the read-back must still show the pixel. */
export const tiktokPixelVerifiedNote =
  'TikTok keeps an ad-level pixel on a website ad whose ad group is on the click (Traffic) goal and holds no pixel: verified live on 2026-12-03 (a test ad and three Traffic ads, each read back). The read-back must still show this pixel: a read-back of "0" is a mismatch, never a success.';
/** What the review of a probe says, in AMCP’s words (no provider text): the pages name no such scenario, and the read-back decides. */
export const tiktokPixelProbeNote =
  'TikTok’s pages name no scenario for an ad-level pixel on a website ad whose ad group holds no pixel (they name app promotion and Instant Form lead ads only), and the click goal was proven live but the landing page view goal was not, so this edit is sent once as an experiment. If the read-back shows "0", TikTok did not apply the pixel: that is reported as an API limit with the Ads Manager alternative, and nothing is retried.';
/** The read-back of a probe: whether TikTok kept the pixel, and, when it did not, the plain statement and where else it can be done. */
export function tiktokPixelProbeObserved(pixel: string, actual: unknown): JsonObject {
  const info = obj(actual) && obj(actual.ad_configuration) ? actual.ad_configuration.tracking_info : undefined,
    read = obj(info) ? info.tracking_pixel_id : undefined;
  if (read !== undefined && String(read) === pixel)
    return {
      pixel_probe: {applied: true, meaning: 'TikTok applied the pixel to this website ad: the read-back shows it.'},
    };
  return {
    pixel_probe: {
      applied: false,
      read_back: read === undefined || read === null ? null : tiktokQuotedId(read, 'a value'),
      meaning:
        'API limit: TikTok accepted the pixel and did not apply it to this website ad (the read-back does not show it). Nothing was retried.',
      alternatives: [
        {kind: 'api_limit', text: 'API limit: TikTok’s API does not apply an ad-level pixel to this website ad.'},
        adsManagerPixel,
      ],
    },
  };
}
/**
 * What the ad group and the pixel list say of an ad's pixel, checked at review and again before execution: the ad group's own pixel,
 * when it has one other than "0", is the ad's ("must match it"); the pixel is returned for the advertiser and is not unbound.
 */
export function tiktokAdPixelPrerequisites(pixel: string, group: JsonObject, groupId: string, state: unknown[]): void {
  const own = group.pixel_id;
  if (own !== undefined && own !== null && String(own) !== '' && String(own) !== '0' && String(own) !== pixel)
    invalid(
      tiktokAdPixelField,
      'Ad group ' +
        groupId +
        ' uses ' +
        (tiktokQuotedId(own, '') ? 'pixel ' + tiktokQuotedId(own, '') : 'another pixel') +
        '; the ad’s pixel must match it (tracking_pixel_id ' +
        pixel +
        ').',
    );
  tiktokAdPixelListCheck(pixel, state);
}
/**
 * The check of the advertiser's pixel list alone: the pixel is returned for the advertiser and is not unbound. A pixel a website ad already holds and an edit restates
 * unchanged (`tiktokRestatesHeldPixel`) is judged by this only: the ad group's pixel is not its (r25-field3-livefix, item 4, the lead's review S3-2).
 */
export function tiktokAdPixelListCheck(pixel: string, state: unknown[]): void {
  const row = pixelRow(state, pixel);
  if (!row)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Pixel ' + pixel + ' was not returned for the selected advertiser.',
      {
        pixel_id: pixel,
      },
    );
  if (obj(row.asset_ownership) && row.asset_ownership.asset_relation_status === 'UNBOUND')
    invalid(tiktokAdPixelField, 'Pixel ' + pixel + ' has been unbound from this advertiser.');
}
/**
 * Whether an edit of a website ad (an ad group of kind `website`, with no catalog) names, in its configuration, the very pixel the ad already holds (a pixel attached in
 * TikTok's UI): a restatement, which keeps the ad's configuration editable, not an edit of its pixel (r25-field3-livefix, item 4, the lead's review S3-2 and decision). The
 * live check LV-20 (b) is about sending a pixel to a website ad, which TikTok accepts and keeps as "0"; it says nothing against keeping the one the ad has. The read-back
 * must still show it: a read-back of "0" is a mismatch, as for any edit of the configuration.
 */
export function tiktokRestatesHeldPixel(
  named: string | undefined,
  held: string | undefined,
  group: JsonObject,
): boolean {
  return (
    named !== undefined &&
    named === held &&
    tiktokPixelGroupKind(group) === 'website' &&
    !(group.catalog_id !== undefined && group.catalog_id !== null && !['', '0'].includes(String(group.catalog_id)))
  );
}
/** What a review says of a pixel an edit restates unchanged (`tracking_pixel.meaning`), and that the read-back must still show it. */
export const tiktokRestatedPixelMeaning =
  'The ad already holds this pixel, and the edit restates it unchanged. TikTok keeps "0" on a website ad when a pixel is sent to it, so the read-back must still show this pixel: a read-back that shows "0" is never reported as a success.';
/** The pixel as a review shows it: its ID and name, and whether the advertiser owns it (a shared pixel is reported, as for an ad group). */
export function tiktokAdPixelImpact(pixel: string, state: unknown[]): JsonObject {
  const row = pixelRow(state, pixel);
  return {
    pixel_id: pixel,
    name: row?.pixel_name ?? null,
    owned: obj(row?.asset_ownership) ? row.asset_ownership.ownership_status === true : null,
  };
}
