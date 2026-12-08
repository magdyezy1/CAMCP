import {MirrorError} from './errors.js';
import type {JsonObject} from './types.js';

/**
 * Whether the pixels a write names are ones the ad account lists (r25-pixel-ownership, 2026-12-08; the owner's rule of 2026-12-02: a fix found on one
 * platform is applied to every provider the API allows). The model is the Snapchat package (R2.5 M13, L4-36: a raw ad squad create failed at execute for a
 * pixel its ad account does not own). Each provider reads its own documented account-level list and hands the rows here (src/<provider>-pixel-ownership.ts);
 * this module judges them and words the refusal once, so that every provider's refusal carries the same details.
 *
 * - The list proves a pixel wrong only when it is whole. A pixel that is missing while the provider says more pages follow proves nothing, so that check is
 *   UNDECIDED: the review says it was not done and the provider decides when the write is sent (src/undecided-prerequisite.ts). A list that cannot be read
 *   is undecided the same way. Neither is ever a refusal.
 * - No rule beyond the account's own list is invented: a pixel that list returns counts as usable, whoever owns it (whether Meta's list includes pixels
 *   shared from elsewhere is not documented), and no business-level list is consulted.
 */
export interface ListedPixel {
  readonly id: string;
  readonly name: string | null;
}
export interface PixelList {
  readonly pixels: readonly ListedPixel[];
  /** The provider says that more pixels follow the rows it returned. */
  readonly more: boolean;
}
/** The most pixels a refusal lists, and the longest name it keeps; the details say how many the account holds. */
export const usablePixelCap = 20;
const nameLimit = 100;

/**
 * The pixels the write names that the list does not hold. Undefined when that cannot be told: one is missing and more pages follow, so it may be on a
 * page that was not read (the caller leaves the check undecided).
 */
export function absentPixels(wanted: readonly string[], list: PixelList): string[] | undefined {
  const held = new Set(list.pixels.map(p => p.id)),
    absent = wanted.filter(id => !held.has(id));
  return absent.length && list.more ? undefined : absent;
}

/**
 * The refusal of a write that names pixels the account's list does not hold: nothing was sent. `pixel_ids` are the missing pixels, `owned_pixel_ids` and
 * `owned_pixels` (IDs with their names, third-party text that stays in the details) the usable ones, sorted and at most `usablePixelCap`, which a plan
 * step's amendment offers as its choices (src/campaign-amendment.ts). `extra` adds the refusal's own facts (the field, that nothing was sent).
 */
export function pixelNotOwned(
  code: string,
  holder: string,
  absent: readonly string[],
  list: PixelList,
  extra: JsonObject = {},
): MirrorError {
  const usable = [...list.pixels]
      .sort((a, b) => a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, usablePixelCap),
    named = absent.slice(0, 5).join(', ') + (absent.length > 5 ? ' and ' + (absent.length - 5) + ' more' : '');
  return new MirrorError(
    code,
    (absent.length === 1 ? 'Pixel ' + named + ' is' : 'Pixels ' + named + ' are') +
      ' not among the pixels of this ' +
      holder +
      '. ' +
      (usable.length
        ? 'It lists ' +
          list.pixels.length +
          ' (the details name ' +
          (list.pixels.length > usable.length ? 'the first ' + usable.length : 'them') +
          '): use one of those or leave the pixel out.'
        : 'It lists no pixel: leave the pixel out, or add one to it first.') +
      ' Nothing was sent.',
    {
      pixel_ids: absent.slice(0, usablePixelCap),
      owned_pixel_ids: usable.map(p => p.id),
      owned_pixels: usable.map(p => ({id: p.id, name: p.name === null ? null : p.name.slice(0, nameLimit)})),
      ...(list.pixels.length > usable.length ? {owned_pixel_total: list.pixels.length} : {}),
      ...extra,
    },
  );
}
