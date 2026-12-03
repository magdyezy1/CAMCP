import type {Connection, JsonObject} from './types.js';
import {bad, obj} from './workspace-core.js';
import {invalid} from './measurement-ledger-core.js';
import {snapchatScope} from './provider-grants.js';
import {snapchatContinuation} from './snapchat-paging.js';
import {
  gapRead,
  heldId,
  idOf,
  nameOf,
  readLevel,
  readPages,
  type GapContext,
  type GapEntity,
} from './measurement-tracking-gaps-core.js';

/**
 * Snapchat's tracking gaps (r25-tracking-gaps). Reads the ad account's ACTIVE ad squads in cursor pages (GET /v1/adaccounts/{id}/adsquads,
 * the "snapchat_adsquad_list" action of AMCP's vendored catalog; src/snapchat-nested-updates.ts keeps `pixel_id` as an ad squad field).
 * - An ad squad on a pixel goal (`optimization_goal` PIXEL_PURCHASE, PIXEL_SIGNUP, PIXEL_ADD_CART, PIXEL_PAGE_VIEW and the other PIXEL_ goals)
 *   or LANDING_PAGE_VIEW needs `pixel_id`: present when it holds one, missing when it does not. Doc source (read 2026-12-03):
 *   https://developers.snap.com/api/marketing-api/Ads-API/ad-squads, the ad squad's optimization_goal list (PIXEL_PAGE_VIEW, PIXEL_ADD_TO_CART, PIXEL_PURCHASE,
 *   PIXEL_SIGNUP, LANDING_PAGE_VIEW, APP_* goals) and its spend_guidance table, which lists LANDING_PAGE_VIEW with the PIXEL signal type.
 * - Other goals (impressions, swipes, video views, app goals) need no pixel field AMCP can read and are counted as skipped.
 * - Snapchat's ad carries no pixel field, so the ad level is `unavailable`: an ad is tracked by its ad squad.
 */
const origin = 'https://adsapi.snapchat.com';
export const snapchatGapPermitted = (c: Connection) => {
  if (!c.scopes.includes(snapchatScope))
    bad('Reading Snapchat ad squads requires the snapchat-marketing-api permission.', 'INSUFFICIENT_SCOPE');
};
export const snapchatNeedsPixel = (goal: unknown) =>
  typeof goal === 'string' && (goal === 'LANDING_PAGE_VIEW' || /^PIXEL_[A-Z0-9_]{1,48}$/.test(goal));

export async function snapchatTrackingGaps(ctx: GapContext): Promise<void> {
  await readLevel(ctx, 'ad_squad', 'pixel_id', async () => {
    const path = '/v1/adaccounts/' + ctx.account + '/adsquads';
    const {rows, complete} = await readPages(ctx, 'ad_squads', async (_page, cursor) => {
      const query = {limit: 500, ...(cursor ? {cursor} : {})},
        request = {...ctx.plan('snapchat_adsquad_list', 'GET', path, query), origin},
        data = await gapRead(ctx, request);
      if (String(data.request_status).toUpperCase() !== 'SUCCESS' || !Array.isArray(data.adsquads))
        invalid('Snapchat returned a failed or unrecognized ad squad list.');
      const next = snapchatContinuation(data, path, {limit: 500});
      if (next.refused) invalid('Snapchat’s paging was refused (' + next.refused + '), so the list is incomplete.');
      const rows = (data.adsquads as unknown[]).map(item => {
        if (!obj(item) || String(item.sub_request_status).toUpperCase() !== 'SUCCESS' || !obj(item.adsquad))
          invalid('Snapchat returned a failed or malformed ad squad.');
        return item.adsquad as JsonObject;
      });
      return {rows, more: next.token !== undefined, ...(next.token ? {cursor: next.token} : {}), request, data};
    });
    const entities: GapEntity[] = [];
    let skipped = 0;
    for (const s of rows) {
      if (s.status !== 'ACTIVE') continue;
      if (!snapchatNeedsPixel(s.optimization_goal)) {
        skipped++;
        continue;
      }
      const held = heldId(s.pixel_id),
        goal = String(s.optimization_goal);
      entities.push({
        level: 'ad_squad',
        id: idOf(s.id) ?? invalid('A Snapchat ad squad has no exact ID.'),
        name: nameOf(s.name),
        parent_id: idOf(s.campaign_id),
        goal,
        tracking: held ? 'present' : 'missing',
        tracked_at: held ? 'ad_squad' : null,
        field: 'pixel_id',
        reason: held
          ? 'The ad squad carries pixel_id for its goal.'
          : 'The ad squad is on ' + goal + ' and has no pixel_id.',
      });
    }
    return {rows: rows.length, entities, skipped, complete};
  });
  ctx.levels.push({
    level: 'ad',
    state: 'unavailable',
    reason: 'no_ad_level_field',
    field: 'none',
    rows: 0,
  });
}
