import type {JsonObject} from './types.js';
import {obj} from './workspace-core.js';
import {invalid} from './measurement-ledger-core.js';
import {redditNextToken} from './reddit-paging.js';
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
 * Reddit's tracking gaps (r25-tracking-gaps). Reads the ad account's campaigns and ad groups in pages (GET /api/v3/ad_accounts/{id}/campaigns and
 * /ad_groups; the pinned Reddit Ads API v3 OpenAPI document, .mirror/VENDOR/reddit-v3.json, captured 2026-09-05).
 * - The ad group's pixel is `conversion_pixel_id` ("The ad group's Pixel ID", required for all ad groups from 2026-07-13). A budget-optimized
 *   ad group (`is_campaign_budget_optimization`) takes the campaign's `conversion_pixel_id` when it holds none of its own.
 * - Goals: the conversion goals (PAGE_VISIT, VIEW_CONTENT, SEARCH, ADD_TO_CART, ADD_TO_WISHLIST, PURCHASE, LEAD, SIGN_UP) and CLICKS need the
 *   pixel; MOBILE_CONVERSION_ goals need `app_id`; video view goals need neither. An ad group with no goal of its own takes its campaign's.
 * Reddit's ad carries no pixel field, so the ad level is `unavailable`.
 */
const pixelGoals = [
  'PAGE_VISIT',
  'VIEW_CONTENT',
  'SEARCH',
  'ADD_TO_CART',
  'ADD_TO_WISHLIST',
  'PURCHASE',
  'LEAD',
  'SIGN_UP',
  'CLICKS',
];
export type RedditGoalKind = 'pixel' | 'app' | undefined;
export const redditGoalKind = (goal: unknown): RedditGoalKind =>
  typeof goal !== 'string'
    ? undefined
    : pixelGoals.includes(goal)
      ? 'pixel'
      : goal.startsWith('MOBILE_CONVERSION_')
        ? 'app'
        : undefined;

async function list(ctx: GapContext, resource: string, edge: string) {
  const path = '/api/v3/ad_accounts/' + ctx.account + '/' + edge,
    size = {'page.size': 500};
  return readPages(ctx, resource, async (_page, cursor) => {
    const query = {...size, ...(cursor ? {'page.token': cursor} : {})},
      request = ctx.plan('AMCP_TRACKING_GAPS', 'GET', path, query),
      data = await gapRead(ctx, request);
    if (!Array.isArray(data.data)) invalid('Reddit returned a failed or unrecognized list.');
    const token = redditNextToken(path, size, data),
      rows = (data.data as unknown[]).filter(obj) as JsonObject[];
    if (rows.length !== (data.data as unknown[]).length) invalid('A Reddit row is malformed.');
    return {rows, more: token !== null, ...(token ? {cursor: token} : {}), request, data};
  });
}

export async function redditTrackingGaps(ctx: GapContext): Promise<void> {
  const campaigns = new Map<string, JsonObject>();
  const campaignLevel = await readLevel(ctx, 'campaign', 'conversion_pixel_id', async () => {
    const {rows, complete} = await list(ctx, 'campaigns', 'campaigns');
    for (const c of rows) {
      const id = idOf(c.id);
      if (id) campaigns.set(id, c);
    }
    return {rows: rows.length, entities: [], skipped: 0, complete};
  });
  await readLevel(ctx, 'ad_group', 'conversion_pixel_id', async () => {
    const {rows, complete} = await list(ctx, 'ad_groups', 'ad_groups');
    const entities: GapEntity[] = [];
    let skipped = 0;
    for (const g of rows) {
      if (g.configured_status !== 'ACTIVE') continue;
      const parent = idOf(g.campaign_id),
        campaign = parent ? campaigns.get(parent) : undefined,
        goal = g.optimization_goal ?? campaign?.optimization_goal,
        kind = redditGoalKind(goal);
      if (!kind) {
        // A group with no goal of its own whose campaign was not read has a goal nobody saw: unknown, never a goal that needs no tracking.
        if (goal === undefined && !campaign)
          entities.push({
            level: 'ad_group',
            id: idOf(g.id) ?? invalid('A Reddit ad group has no exact ID.'),
            name: nameOf(g.name),
            parent_id: parent,
            goal: 'unknown',
            tracking: 'unknown',
            tracked_at: null,
            field: 'conversion_pixel_id',
            reason:
              'The ad group has no goal of its own and its campaign was not read, so its goal and tracking are unknown.',
          });
        else skipped++;
        continue;
      }
      const inherits = g.is_campaign_budget_optimization === true,
        own =
          kind === 'app'
            ? heldId(g.app_id) || (inherits && heldId(campaign?.app_id))
            : heldId(g.conversion_pixel_id) || (inherits && heldId(campaign?.conversion_pixel_id)),
        field = kind === 'app' ? 'app_id' : 'conversion_pixel_id',
        // A budget-optimized group with none of its own is judged by its campaign, which must have been read completely.
        known = own || !inherits || campaignLevel.state === 'observed',
        id = idOf(g.id) ?? invalid('A Reddit ad group has no exact ID.');
      entities.push({
        level: 'ad_group',
        id,
        name: nameOf(g.name),
        parent_id: parent,
        goal: String(goal),
        tracking: own ? 'present' : known ? 'missing' : 'unknown',
        tracked_at: own ? (heldId(kind === 'app' ? g.app_id : g.conversion_pixel_id) ? 'ad_group' : 'campaign') : null,
        field,
        reason: own
          ? 'The ' +
            (heldId(kind === 'app' ? g.app_id : g.conversion_pixel_id) ? 'ad group' : 'campaign') +
            ' carries ' +
            field +
            ' for its goal.'
          : known
            ? 'The ad group is on ' + String(goal) + ' and neither it nor its campaign has ' + field + '.'
            : 'The campaign level was not read completely, so the inherited ' + field + ' is unknown.',
      });
    }
    return {rows: rows.length, entities, skipped, complete};
  });
  ctx.levels.push({level: 'ad', state: 'unavailable', reason: 'no_ad_level_field', field: 'none', rows: 0});
}
