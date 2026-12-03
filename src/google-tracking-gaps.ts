import type {JsonObject} from './types.js';
import {obj} from './workspace-core.js';
import {invalid} from './measurement-ledger-core.js';
import {googleAdsCustomers} from './google-version.js';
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
 * Google Ads' tracking gaps (r25-tracking-gaps). Google Ads has no pixel on a campaign or ad: tracking is the conversion goals the campaign bids
 * on (pinned Google Ads v25 document, .mirror/VENDOR/google-ads-v25.json). Four account-scoped GAQL reads:
 * - `campaign` (ENABLED campaigns and `bidding_strategy_type`);
 * - `conversion_goal_campaign_config.goal_config_level` (CAMPAIGN or CUSTOMER: whose goal list a campaign uses);
 * - `campaign_conversion_goal.biddable` and `customer_conversion_goal.biddable`.
 * A campaign bids on conversions when its strategy is MAXIMIZE_CONVERSIONS, MAXIMIZE_CONVERSION_VALUE, TARGET_CPA, TARGET_ROAS or MANUAL_CPA;
 * such a campaign needs at least one biddable goal at the level it uses (`present`), and has none otherwise (`missing`). Any other strategy
 * needs no conversion tracking and is counted as skipped. One failed read leaves the whole campaign level `unknown`.
 */
const conversionBidding = [
  'MAXIMIZE_CONVERSIONS',
  'MAXIMIZE_CONVERSION_VALUE',
  'TARGET_CPA',
  'TARGET_ROAS',
  'MANUAL_CPA',
];
export type GoogleLevel = 'CAMPAIGN' | 'CUSTOMER';
/** The goal level a campaign uses: its own list only when its config says CAMPAIGN. */
export const googleGoalLevel = (config: unknown): GoogleLevel => (config === 'CAMPAIGN' ? 'CAMPAIGN' : 'CUSTOMER');

async function search(ctx: GapContext, resource: string, query: string) {
  const path = googleAdsCustomers + ctx.account + '/googleAds:search';
  const out = await readPages(ctx, resource, async (_page, cursor) => {
    const request = ctx.plan('AMCP_TRACKING_GAPS', 'POST', path, {}, {query, ...(cursor ? {pageToken: cursor} : {})}),
      data = await gapRead(ctx, request);
    if (
      (data.results !== undefined && !Array.isArray(data.results)) ||
      (data.nextPageToken !== undefined && typeof data.nextPageToken !== 'string')
    )
      invalid('Google Ads returned a failed, partial or unrecognized response.');
    const rows = ((data.results ?? []) as unknown[]).map(item => {
      const row = obj(item) ? (item as JsonObject)[resource] : undefined;
      if (!obj(row)) invalid('A Google Ads row was incomplete or mixed with another resource.');
      return row as JsonObject;
    });
    const token = (data.nextPageToken as string | undefined) || undefined;
    return {rows, more: token !== undefined, ...(token ? {cursor: token} : {}), request, data};
  });
  if (!out.complete) invalid('A Google Ads collection exceeded the pages one read takes.');
  return out.rows;
}

export async function googleTrackingGaps(ctx: GapContext): Promise<void> {
  await readLevel(ctx, 'campaign', 'campaign_conversion_goal.biddable, customer_conversion_goal.biddable', async () => {
    const campaigns = await search(
      ctx,
      'campaign',
      "SELECT campaign.id, campaign.name, campaign.status, campaign.bidding_strategy_type FROM campaign WHERE campaign.status = 'ENABLED'",
    );
    const configs = await search(
      ctx,
      'conversionGoalCampaignConfig',
      'SELECT conversion_goal_campaign_config.campaign, conversion_goal_campaign_config.goal_config_level FROM conversion_goal_campaign_config',
    );
    const goals = await search(
      ctx,
      'campaignConversionGoal',
      'SELECT campaign_conversion_goal.campaign, campaign_conversion_goal.biddable FROM campaign_conversion_goal',
    );
    const customerGoals = await search(
      ctx,
      'customerConversionGoal',
      'SELECT customer_conversion_goal.biddable FROM customer_conversion_goal',
    );
    const customerBiddable = customerGoals.some(g => g.biddable === true),
      level = new Map(configs.map(c => [String(c.campaign), googleGoalLevel(c.goalConfigLevel)])),
      own = new Set(goals.filter(g => g.biddable === true).map(g => String(g.campaign)));
    const entities: GapEntity[] = [];
    let skipped = 0;
    for (const c of campaigns) {
      if (c.status !== 'ENABLED') continue;
      if (!conversionBidding.includes(String(c.biddingStrategyType))) {
        skipped++;
        continue;
      }
      const resource = 'customers/' + ctx.account + '/campaigns/' + String(c.id),
        uses = level.get(resource) ?? 'CUSTOMER',
        held = uses === 'CAMPAIGN' ? own.has(resource) : customerBiddable,
        field = uses === 'CAMPAIGN' ? 'campaign_conversion_goal.biddable' : 'customer_conversion_goal.biddable';
      entities.push({
        level: 'campaign',
        id: idOf(c.id) ?? invalid('A Google Ads campaign has no exact ID.'),
        name: nameOf(c.name),
        parent_id: null,
        goal: String(c.biddingStrategyType),
        tracking: held ? 'present' : 'missing',
        tracked_at: held ? (uses === 'CAMPAIGN' ? 'campaign' : 'account') : null,
        field,
        reason: held
          ? 'The campaign bids on conversions and uses a biddable conversion goal of its ' +
            (uses === 'CAMPAIGN' ? 'own list.' : 'account.')
          : 'The campaign bids on conversions and its ' +
            (uses === 'CAMPAIGN' ? 'own' : 'account') +
            ' goal list has no biddable goal.',
      });
    }
    return {rows: campaigns.length, entities, skipped, complete: true};
  });
}
