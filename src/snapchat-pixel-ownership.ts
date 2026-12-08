import {MirrorError} from './errors.js';
import {object} from './write-common.js';
import type {PrerequisiteLookup, StateReadBuilder} from './provider-adapter.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * The pixels an ad squad names must be ones its ad account owns: Snapchat refuses the squad otherwise (E2405), but only when the squad is written
 * (R2.5 M13, L4-36: a raw ad squad create failed at execute). The ad account's pixel list is GET /v1/adaccounts/{ad_account_id}/pixels (Snap Pixel,
 * Marketing API v1), answered as {pixels: [{sub_request_status, pixel: {id, name, ...}}], paging}.
 *
 * One refusal serves every caller: the plan preflight (src/snapchat-preflight.ts), a raw create at prepare (the lookup below, the adapter's
 * `writes.prerequisiteLookups`) and the clone (src/snapchat-campaign-clone.ts), so that each names the same pixels the same way.
 */
export const snapchatPixelNotOwned = (missing: string[], owned: Iterable<string>, extra: JsonObject = {}) =>
  new MirrorError(
    'SNAPCHAT_PIXEL_NOT_OWNED',
    'Snapchat accepts only pixels owned by this ad account. Use an owned pixel, or share this pixel to the ad account in Snapchat Business Manager first.',
    {pixel_ids: missing, owned_pixel_ids: [...owned].sort(), ...extra},
  );

/** Snapchat's pixel rows of a list answer, unwrapped; undefined when the answer holds no list. */
export function snapchatPixelRows(answer: unknown): JsonObject[] | undefined {
  const rows = object(answer).pixels;
  return Array.isArray(rows) ? rows.map(w => object(object(w).pixel ?? w)) : undefined;
}

/** The pixels the ad squads of a squad create or replacement name (POST or PUT of /v1/campaigns/{campaign_id}/adsquads), without repeats. */
export function snapchatSquadPixelIds(plan: CompiledRequest): string[] {
  if (!/^\/v1\/campaigns\/[^/]+\/adsquads$/.test(plan.path)) return [];
  const rows = object(plan.body).adsquads;
  return [
    ...new Set(
      (Array.isArray(rows) ? rows : [])
        .map(row => object(row).pixel_id)
        .filter((id): id is string => typeof id === 'string'),
    ),
  ];
}

/**
 * The prerequisite lookup of a raw ad squad create (r25-undecided-prereq: asked at prepare only): the account's pixel list is read once, and a pixel
 * it does not hold refuses the prepare with the owned list. A list that cannot be read, or that says more pages follow while a named pixel is not on
 * the first, proves nothing: the check is undecided, the review says so, and Snapchat decides when the squad is written.
 */
export function snapchatPixelLookups(plan: CompiledRequest, read: StateReadBuilder): PrerequisiteLookup[] {
  const wanted = plan.method === 'POST' ? snapchatSquadPixelIds(plan) : [];
  if (!wanted.length || !plan.accountId) return [];
  const list = read('/v1/adaccounts/' + plan.accountId + '/pixels');
  // The scope guard knows a Snapchat read by the action it names (as for the review's own state reads).
  list.action = 'snapchat_pixel_list';
  return [
    {
      what: 'pixels named in pixel_id',
      reads: [list],
      decide(responses) {
        const answer = object(responses[0]?.data),
          rows = snapchatPixelRows(answer);
        if (!rows || rows.some(row => typeof row.id !== 'string')) throw new Error('unreadable');
        const owned = rows.map(row => row.id as string),
          missing = wanted.filter(id => !owned.includes(id));
        if (!missing.length) return;
        if (object(answer.paging).next_link) throw new Error('unreadable');
        throw snapchatPixelNotOwned(missing, owned);
      },
    },
  ];
}
