import {normalizeAccount} from './account-id.js';
import {object} from './write-common.js';
import {metaAdSetPixel} from './meta-contracts.js';
import {metaPrefix} from './meta-version.js';
import {absentPixels, pixelNotOwned, type ListedPixel, type PixelList} from './pixel-ownership.js';
import type {PrerequisiteLookup, StateReadBuilder} from './provider-adapter.js';
import type {CompiledRequest} from './types.js';

/**
 * The pixel an ad set names must be one the ad account lists (r25-pixel-ownership, 2026-12-08; the owner's rule of 2026-12-02: a fix found on one
 * platform is applied to every provider the API allows; src/pixel-ownership.ts holds the judgement and the refusal every provider shares). The field is
 * `promoted_object.pixel_id` of an ad set create or update, for any optimization goal; before this, only a plan step on OFFSITE_CONVERSIONS or VALUE had
 * the account's list read (src/meta-prerequisites.ts), and a raw ad set write had none.
 *
 * The list is Marketing API "Ad Account Adspixels", GET /act_{ad_account_id}/adspixels (read 2026-12-08): "data (A list of AdsPixel nodes), paging, summary
 * (total_count)", Graph paging with `paging.next` while more follow; the page does not say whether a pixel shared from another business or ad account is
 * returned, and no rule is invented for that: a pixel the list returns is usable, one it does not return is not judged by any business-level list. The page
 * of AdPromotedObject (read 2026-12-08) says the caller "must have permissions for objects you promote, including page_id, application_id, and pixel_id"
 * and documents no error for a pixel the ad account does not hold. One page of 100 is read for the review. A pixel missing while `paging.next` says more
 * follow, a row without a numeric ID and any other shape of the answer are UNDECIDED, never a refusal: the review says the check was not done and Meta
 * decides when the ad set is sent.
 *
 * Not covered: `tracking_specs[].fb_pixel` of an ad create or update, which Meta takes from the same list; it is a second field of a second entity.
 */
const pixelId = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);

/** The ad account's pixels in one answer of the list, or undefined when the answer cannot be read: no list, or a row without a numeric ID. */
export function metaPixelList(answer: unknown): PixelList | undefined {
  const d = object(answer),
    rows = d.data;
  if (!Array.isArray(rows) || d.error !== undefined) return undefined;
  const pixels: ListedPixel[] = [];
  for (const row of rows) {
    const id = object(row).id,
      name = object(row).name;
    if (!pixelId(id)) return undefined;
    pixels.push({id, name: typeof name === 'string' ? name : null});
  }
  return {pixels, more: !!object(d.paging).next};
}

/**
 * The prerequisite lookup of a raw ad set create or update (r25-undecided-prereq: asked at prepare only): the ad account's pixel list is read once, and a
 * pixel it does not hold refuses the prepare with the pixels it lists.
 */
export function metaPixelLookups(plan: CompiledRequest, read: StateReadBuilder): PrerequisiteLookup[] {
  const pixel = metaAdSetPixel(plan);
  if (!pixel || !plan.accountId) return [];
  const list = read(metaPrefix + 'act_' + normalizeAccount(plan.gateway, plan.accountId) + '/adspixels', {
    fields: 'id,name',
    limit: 100,
  });
  return [
    {
      what: 'Meta pixel named in promoted_object.pixel_id',
      reads: [list],
      decide(responses) {
        const pixels = metaPixelList(responses[0]?.data),
          absent = pixels && absentPixels([pixel], pixels);
        if (!pixels || !absent) throw new Error('unreadable');
        if (absent.length)
          throw pixelNotOwned('META_PIXEL_NOT_OWNED', 'ad account', absent, pixels, {
            field: 'promoted_object.pixel_id',
            submission: 'not_sent',
          });
      },
    },
  ];
}
