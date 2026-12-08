import type {JsonObject} from './types.js';
import {impossibleRule, type Alternative} from './violation-set.js';

/**
 * The ad an ad group ad holds is changed with AdService, never through the ad group ad (r25-google-ad-edits-mixed, the owner's friction of 2026-12-08: an
 * ad's final URL could not be edited in place). The pinned v25 document marks `AdGroupAd.ad` "Immutable" and gives AdService.MutateAds an `AdOperation` of
 * `update` and `update_mask` (.mirror/VENDOR/google-ads-v25.json). So an update of an ad group ad whose mask names `ad` or `ad.<field>` is refused with the
 * call that does it, and the legacy compiler (src/google-legacy.ts) maps the same change to AdService where the request is only that change. A leaf: it reads
 * no request, state or store, and imports only what the refusal format needs.
 */
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
/** Whether a path of an update mask names the ad an ad group ad holds: `ad` or `ad.<field>`, in either spelling of the field. */
export const isAdPath = (path: string): boolean => path === 'ad' || path.startsWith('ad.');
/** The paths of an update mask as sent: a comma-separated string, or a list. */
export const maskList = (mask: unknown): string[] =>
  (Array.isArray(mask) ? mask : typeof mask === 'string' ? mask.split(',') : [])
    .filter((p): p is string => typeof p === 'string')
    .map(p => p.trim())
    .filter(Boolean);
/** Every leaf of a record by its path (a list or a scalar is one leaf): the mask of an update that sets the whole record. */
const leafPaths = (value: JsonObject, prefix = ''): string[] =>
  Object.entries(value).flatMap(([k, v]) => (object(v) ? leafPaths(v, prefix + k + '.') : [prefix + k]));
/** The mask AdService takes for the paths that name the ad: each without its `ad.` prefix, and `ad` itself as the leaves of the record it sets. */
const movedPaths = (paths: string[], ad: JsonObject | undefined): string[] =>
  paths.filter(isAdPath).flatMap(p => (p === 'ad' ? (ad ? leafPaths(ad) : []) : [p.slice('ad.'.length)]));
/** The ad of an ad group ad (`customers/C/adGroupAds/G~A`), by the name AdService knows it as (`customers/C/ads/A`). */
const adOf = (name: unknown): {customer: string; name: string} | undefined => {
  const m = /^customers\/(\d+)\/adGroupAds\/\d+~(\d+)$/.exec(typeof name === 'string' ? name : '');
  return m ? {customer: m[1]!, name: 'customers/' + m[1] + '/ads/' + m[2]} : undefined;
};

/**
 * The legacy `UPDATE_AD` of an ad written as GAQL names it (`resource: {ad: {...}}`, mask `ad.final_urls`), as the update AdService takes: the ad's own record, the
 * ad's name where the ad group ad's was given, and the mask without its `ad.` prefix. Undefined where the request is more than that one change (a status or any
 * other field beside the ad, a path of the mask that is not the ad's, no mask at all), which the legacy compiler judges as it always did.
 */
export function adAsAdService(resource: JsonObject, mask: unknown): {resource: JsonObject; mask: string[]} | undefined {
  const paths = maskList(mask),
    ad = resource.ad;
  if (!object(ad) || !paths.length || !paths.every(isAdPath)) return undefined;
  if (Object.keys(resource).some(k => k !== 'ad' && k !== 'resource_name')) return undefined;
  const name = resource.resource_name;
  return {
    resource: {...ad, ...(name === undefined ? {} : {resource_name: adOf(name)?.name ?? name})},
    mask: movedPaths(paths, ad),
  };
}

/**
 * The refusal of an update of an ad group ad whose mask names the ad (`INVALID_UPDATE_MASK`, impossible through this route): it names the field, says what the pinned
 * document says, and carries the call that makes the same change on AdService with the ad's own resource name and the mask moved from `ad.final_urls` to
 * `final_urls`. Where the update carries the ad's values and the ad group ad's full name, the call is complete; otherwise the sentence names what to fill in.
 */
export function refuseAdMask(update: JsonObject, mask: unknown, field: string): never {
  const paths = maskList(mask),
    own = paths.filter(isAdPath),
    rest = paths.filter(p => !isAdPath(p)),
    ad = object(update.ad) ? update.ad : undefined,
    named = adOf(update.resource_name ?? update.resourceName),
    moved = movedPaths(paths, ad),
    sentMask = moved.join(',') || '<the ad fields>',
    call: Alternative['next_call'] =
      named && ad && moved.length
        ? {
            tool: 'amcp_write',
            arguments: {
              action: 'prepare',
              gateway: 'google_ads_native_action',
              arguments: {
                action: 'google_ads_v23_ad_mutate_ads',
                account_id: named.customer,
                payload: {operations: [{update: {...ad, resource_name: named.name}, update_mask: sentMask}]},
              },
            },
            meaning:
              'Prepares the same change on the ad itself (AdService, ' +
              named.name +
              '), its mask without the ad. prefix. Review it, then execute it.',
          }
        : undefined;
  impossibleRule(
    'INVALID_UPDATE_MASK',
    field,
    'The update_mask names ' +
      own.join(', ') +
      ', which changes the ad that this ad group ad holds. The pinned Google Ads v25 document marks AdGroupAd.ad as Immutable, so this route cannot do it. An ad is updated with AdService (google_ads_v23_ad_mutate_ads), on the ad itself (customers/<customer>/ads/<ad id>), with the mask ' +
      sentMask +
      ', or, in an atomic build, with an ad_operation update.' +
      (rest.length ? ' ' + rest.join(', ') + ' stays on the ad group ad, as its own update.' : ''),
    [
      {
        kind: 'amcp_route',
        text:
          'Update the ad itself with AdService: google_ads_v23_ad_mutate_ads, update.resource_name customers/<customer>/ads/<ad id> (the number after ~ in the ad group ad name), update_mask ' +
          sentMask +
          '.',
        ...(call ? {next_call: call} : {}),
      },
    ],
  );
}
