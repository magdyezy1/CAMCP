import type {JsonObject} from './types.js';
import {obj} from './workspace-core.js';
import {invalid} from './measurement-ledger-core.js';
import {
  gapRead,
  idOf,
  nameOf,
  readLevel,
  readPages,
  type GapContext,
  type GapEntity,
} from './measurement-tracking-gaps-core.js';

/**
 * Display & Video 360's tracking gaps (r25-tracking-gaps). Conversion tracking of a line item is its Floodlight activities:
 * `conversionCounting.floodlightActivityConfigs` ("The Floodlight activity configs used to track conversions"; pinned v4 Discovery document,
 * .mirror/VENDOR/dv360-v4.json, captured 2026-09-28). The advertiser's ACTIVE line items are listed in pages (GET /v4/advertisers/{id}/lineItems,
 * filter entityStatus). A line item whose bid strategy optimizes to a cost per action (`maximizeSpendAutoBid` or `performanceGoalAutoBid` with
 * BIDDING_STRATEGY_PERFORMANCE_GOAL_TYPE_CPA) needs at least one Floodlight activity config: `present` when it has one, `missing` when it has none.
 * Other bid strategies need no conversion count and are counted as skipped. The line item is the only level (a campaign or insertion order holds
 * no Floodlight field).
 */
const cpa = 'BIDDING_STRATEGY_PERFORMANCE_GOAL_TYPE_CPA';
/** The performance goal type of a line item's bid strategy, or null. */
export function dv360GoalType(lineItem: JsonObject): string | null {
  const bid = obj(lineItem.bidStrategy) ? (lineItem.bidStrategy as JsonObject) : {};
  for (const key of ['maximizeSpendAutoBid', 'performanceGoalAutoBid']) {
    const s = bid[key];
    if (obj(s) && typeof s.performanceGoalType === 'string') return s.performanceGoalType;
  }
  // YouTube & Partners line items: BiddingStrategy.youtubeAndPartnersBid.type (pinned v4 document); these four count conversions.
  const yt = bid.youtubeAndPartnersBid;
  if (obj(yt) && typeof yt.type === 'string') return ytConversionTypes.includes(yt.type) ? cpa : yt.type;
  return null;
}
const ytConversionTypes = [
  'YOUTUBE_AND_PARTNERS_BIDDING_STRATEGY_TYPE_TARGET_CPA',
  'YOUTUBE_AND_PARTNERS_BIDDING_STRATEGY_TYPE_MAXIMIZE_CONVERSIONS',
  'YOUTUBE_AND_PARTNERS_BIDDING_STRATEGY_TYPE_TARGET_ROAS',
  'YOUTUBE_AND_PARTNERS_BIDDING_STRATEGY_TYPE_MAXIMIZE_CONVERSION_VALUE',
];
export const dv360HasFloodlight = (lineItem: JsonObject) =>
  obj(lineItem.conversionCounting) &&
  Array.isArray(lineItem.conversionCounting.floodlightActivityConfigs) &&
  lineItem.conversionCounting.floodlightActivityConfigs.some(
    c => obj(c) && typeof c.floodlightActivityId === 'string' && c.floodlightActivityId !== '',
  );

export async function dv360TrackingGaps(ctx: GapContext): Promise<void> {
  await readLevel(ctx, 'line_item', 'conversionCounting.floodlightActivityConfigs', async () => {
    const path = '/v4/advertisers/' + ctx.account + '/lineItems';
    const {rows, complete} = await readPages(ctx, 'line_items', async (_page, cursor) => {
      const query = {
          filter: 'entityStatus="ENTITY_STATUS_ACTIVE"',
          pageSize: 100,
          ...(cursor ? {pageToken: cursor} : {}),
        },
        request = ctx.plan('AMCP_TRACKING_GAPS', 'GET', path, query),
        data = await gapRead(ctx, request);
      if (
        (data.lineItems !== undefined && !Array.isArray(data.lineItems)) ||
        (data.nextPageToken !== undefined && typeof data.nextPageToken !== 'string')
      )
        invalid('Display & Video 360 returned a failed or unrecognized list.');
      const token = (data.nextPageToken as string | undefined) || undefined,
        items = ((data.lineItems ?? []) as unknown[]).filter(obj) as JsonObject[];
      if (items.length !== ((data.lineItems ?? []) as unknown[]).length) invalid('A line item row is malformed.');
      return {rows: items, more: token !== undefined, ...(token ? {cursor: token} : {}), request, data};
    });
    const entities: GapEntity[] = [];
    let skipped = 0;
    for (const li of rows) {
      if (li.entityStatus !== 'ENTITY_STATUS_ACTIVE') continue;
      if (dv360GoalType(li) !== cpa) {
        skipped++;
        continue;
      }
      const held = dv360HasFloodlight(li);
      entities.push({
        level: 'line_item',
        id: idOf(li.lineItemId) ?? invalid('A line item has no exact ID.'),
        name: nameOf(li.displayName),
        parent_id: idOf(li.campaignId),
        goal: 'CPA',
        tracking: held ? 'present' : 'missing',
        tracked_at: held ? 'line_item' : null,
        field: 'conversionCounting.floodlightActivityConfigs',
        reason: held
          ? 'The line item counts conversions from a Floodlight activity.'
          : 'The line item optimizes to a cost per action and has no Floodlight activity config.',
      });
    }
    return {rows: rows.length, entities, skipped, complete};
  });
}
