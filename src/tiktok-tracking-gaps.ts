import type {JsonObject} from './types.js';
import {obj} from './workspace-core.js';
import {MirrorError} from './errors.js';
import {invalid} from './measurement-ledger-core.js';
import {tiktokHeldPixel} from './tiktok-smart-plus-pixels.js';
import {
  gapRead,
  heldId,
  idOf,
  nameOf,
  readLevel,
  readPages,
  type GapContext,
  type GapEntity,
  type LevelRead,
} from './measurement-tracking-gaps-core.js';

/**
 * TikTok's tracking gaps, classic and Upgraded Smart+ (r25-tracking-gaps, item 1 and finding 5). Reads, per advertiser, the ad groups and the ads
 * of each family in bounded pages (page_info is required, so a partial list is never taken for a complete one).
 * - Ad group fields: `pixel_id`, `app_id`, `optimization_goal`, `promotion_type`, `optimization_event`, `operation_status` (TikTok's SDK
 *   specification yml_files/smart_plus_adgroup_get.yml, read 2026-12-03: ad_ref_pixel_id, ad_ref_app_id, external_action; AMCP's own reads of the
 *   classic ad group, src/tiktok-pixel-events.ts `enabledGroups`).
 * - Ad fields: classic `tracking_pixel_id` and `tracking_app_id`; Smart+ `ad_configuration.tracking_info.tracking_pixel_id` ("0" or absent is
 *   none, src/tiktok-smart-plus-pixels.ts) and `tracking_app_id`.
 * - The finding-5 rule (lead, 2026-12-03): a website ad whose ad group carries the pixel is tracked at the ad group, and TikTok shows its own
 *   pixel as "0" by design, so it is `present`, never a gap. A website ad on a click or landing page view goal whose ad group holds no pixel
 *   (TikTok takes no ad group pixel for those goals) is `missing` unless the ad itself holds one.
 * Goals outside the table (reach, video views, instant form leads) need no pixel and are counted as skipped.
 */
type Family = {
  name: string;
  groupPath: string;
  groupAction: string;
  adPath: string;
  adAction: string;
  size: number;
  adId: string;
  adPixel: (ad: JsonObject) => boolean;
  adApp: (ad: JsonObject) => boolean;
  adPixelField: string;
};
const families: Family[] = [
  {
    name: 'classic',
    groupPath: '/v1.3/adgroup/get/',
    groupAction: 'tiktok_adgroup_get',
    adPath: '/v1.3/ad/get/',
    adAction: 'tiktok_ad_get',
    size: 500,
    adId: 'ad_id',
    adPixel: ad => heldId(ad.tracking_pixel_id),
    adApp: ad => heldId(ad.tracking_app_id),
    adPixelField: 'tracking_pixel_id',
  },
  {
    name: 'smart_plus',
    groupPath: '/v1.3/smart_plus/adgroup/get/',
    groupAction: 'tiktok_smart_plus_adgroup_get',
    adPath: '/v1.3/smart_plus/ad/get/',
    adAction: 'tiktok_smart_plus_ad_get',
    size: 100,
    adId: 'smart_plus_ad_id',
    adPixel: ad => tiktokHeldPixel(ad.ad_configuration) !== undefined,
    adApp: ad => {
      const info =
        obj(ad.ad_configuration) && obj(ad.ad_configuration.tracking_info) ? ad.ad_configuration.tracking_info : {};
      return heldId(info.tracking_app_id);
    },
    adPixelField: 'ad_configuration.tracking_info.tracking_pixel_id',
  },
];

export type TiktokGoalKind = 'conversion' | 'traffic' | 'app' | undefined;
const conversionGoals = ['CONVERT', 'VALUE'],
  trafficGoals = ['CLICK', 'TRAFFIC_LANDING_PAGE_VIEW', 'LANDING_PAGE_VIEW'],
  appGoals = ['INSTALL', 'IN_APP_EVENT', 'CONVERT', 'VALUE'];
/** The kind of goal an ad group is on, or undefined when its goal needs no conversion tracking. */
export function tiktokGoalKind(group: JsonObject): TiktokGoalKind {
  const goal = String(group.optimization_goal ?? ''),
    promotion = String(group.promotion_type ?? '');
  if (promotion.startsWith('APP_') || promotion === 'AEO_APK') return appGoals.includes(goal) ? 'app' : undefined;
  if (promotion && promotion !== 'WEBSITE') return undefined;
  if (conversionGoals.includes(goal)) return 'conversion';
  return trafficGoals.includes(goal) ? 'traffic' : undefined;
}
/** Whether the ad group itself carries the tracking its goal needs, and the field that says so. */
export function tiktokGroupTracking(group: JsonObject, kind: Exclude<TiktokGoalKind, undefined>) {
  if (kind === 'app') {
    const event = group.optimization_goal === 'INSTALL' || heldId(group.optimization_event);
    // An app group with its app and no optimization_event is missing the event, not the app.
    return {
      held: heldId(group.app_id) && event,
      field: heldId(group.app_id) && !event ? 'optimization_event' : 'app_id',
    };
  }
  return {held: heldId(group.pixel_id), field: 'pixel_id'};
}

async function list(ctx: GapContext, resource: string, action: string, path: string, size: number) {
  let total: number | undefined;
  const out = await readPages(ctx, resource, async page => {
    const request = ctx.plan(action, 'GET', path, {advertiser_id: ctx.account, page, page_size: size}),
      data = await gapRead(ctx, request),
      d = data.data;
    if (data.code !== 0 || !obj(d) || !Array.isArray(d.list))
      invalid('TikTok returned a failed, partial or unrecognized list.');
    const info = obj(d.page_info) ? (d.page_info as JsonObject) : {},
      pages = info.total_page;
    // The page totals are required: without them a partial list could not be told from a complete one.
    if (
      !Number.isSafeInteger(pages) ||
      (pages as number) < 0 ||
      !Number.isSafeInteger(info.total_number) ||
      (page > 1 && info.total_number !== total)
    )
      invalid('TikTok returned an invalid or changing page count.');
    total = info.total_number as number;
    const rows = (d.list as unknown[]).filter(obj) as JsonObject[];
    if (rows.length !== (d.list as unknown[]).length) invalid('A TikTok row is malformed.');
    return {rows, more: page < (pages as number), request, data};
  });
  if (out.complete && out.rows.length !== total) invalid('The native count shows the TikTok list is incomplete.');
  return out;
}

const entity = (
  level: string,
  row: JsonObject,
  id: string | null,
  parent: string | null,
  goal: unknown,
  tracking: GapEntity['tracking'],
  tracked_at: string | null,
  field: string,
  reason: string,
): GapEntity => ({
  level,
  id: id ?? 'unknown',
  name: nameOf(row.adgroup_name ?? row.ad_name),
  parent_id: parent,
  goal: typeof goal === 'string' ? goal : null,
  tracking,
  tracked_at,
  field,
  reason,
});

const UNKNOWN_ROUTE =
  'The campaign list could not be read completely, so it is unknown whether this belongs to an Upgraded Smart+ campaign (judged by the smart_plus levels) or a classic one.';
type GroupState = {tracked: boolean; kind: Exclude<TiktokGoalKind, undefined>; goal: string; observed: boolean};

const upgraded = 'UPGRADED_SMART_PLUS';
export async function tiktokTrackingGaps(ctx: GapContext): Promise<void> {
  /**
   * r25-gaps-dedupe (lead's live finding, 2026-12-03): the classic reads also list the ad groups and ads of Upgraded Smart+ campaigns (the
   * ads as per-creative projections with a pixel of "0"), so each of them was judged twice and the classic ad read it wrongly. A Smart+
   * campaign's entities are judged once, by the Smart+ levels. The campaign is known from the row's own `campaign_automation_type`
   * (src/tiktok-manual-ad-identities.ts) or, when the row lacks it, from the campaign list (read once, only when needed).
   */
  let campaigns: Map<string, string> | undefined | null = null;
  const automation = async (
    row: JsonObject,
    parentCampaign?: string | null,
  ): Promise<'smart' | 'classic' | 'unknown'> => {
    if (typeof row.campaign_automation_type === 'string')
      return row.campaign_automation_type === upgraded ? 'smart' : 'classic';
    const campaign = idOf(row.campaign_id) ?? parentCampaign;
    if (!campaign) return 'classic';
    if (campaigns === null) {
      campaigns = undefined;
      try {
        const {rows, complete} = await list(
          ctx,
          'classic_campaigns',
          'tiktok_campaign_get',
          '/v1.3/campaign/get/',
          500,
        );
        if (complete)
          campaigns = new Map(rows.map(r => [idOf(r.campaign_id) ?? '', String(r.campaign_automation_type ?? '')]));
      } catch (error) {
        // The whole-read allowance and the fence end the read; any other failure leaves the rows unknown, never classic.
        if (
          !(error instanceof MirrorError) ||
          error.code === 'REPORT_COLLECTION_LIMIT' ||
          error.code === 'STATE_CHANGED'
        )
          throw error;
      }
    }
    if (!campaigns) return 'unknown';
    const type = campaigns.get(campaign);
    // A campaign the complete list does not hold has no known type: unknown, never classic.
    return type === undefined ? 'unknown' : type === upgraded ? 'smart' : 'classic';
  };
  let smartSkipped = 0;
  for (const f of families) {
    const groups = new Map<string, GroupState>(),
      groupCampaign = new Map<string, string | null>(),
      unjudged = new Set<string>(),
      classic = f.name === 'classic';
    const groupLevel: LevelRead = await readLevel(ctx, f.name + '_ad_group', 'pixel_id, app_id', async () => {
      const {rows, complete} = await list(ctx, f.name + '_ad_groups', f.groupAction, f.groupPath, f.size);
      const entities: GapEntity[] = [];
      let skipped = 0;
      for (const g of rows) {
        if (g.operation_status !== 'ENABLE') continue;
        const id = idOf(g.adgroup_id),
          kind = tiktokGoalKind(g);
        if (!id) invalid('A TikTok ad group row has no exact ID.');
        groupCampaign.set(id!, idOf(g.campaign_id));
        const route = classic ? await automation(g) : 'classic';
        if (route === 'smart') {
          smartSkipped++;
          continue;
        }
        if (route === 'unknown') {
          unjudged.add(id!);
          entities.push(
            entity(
              f.name + '_ad_group',
              g,
              id,
              idOf(g.campaign_id),
              null,
              'unknown',
              null,
              'campaign_automation_type',
              UNKNOWN_ROUTE,
            ),
          );
          continue;
        }
        if (!kind) {
          skipped++;
          continue;
        }
        const t = tiktokGroupTracking(g, kind),
          goal = String(g.optimization_goal);
        groups.set(id!, {tracked: t.held, kind, goal, observed: complete});
        // A traffic ad group with no pixel is judged by its ads; every other kind is judged here.
        if (kind === 'traffic' && !t.held) continue;
        entities.push(
          entity(
            f.name + '_ad_group',
            g,
            id,
            idOf(g.campaign_id),
            goal,
            t.held ? 'present' : 'missing',
            t.held ? 'ad_group' : null,
            t.field,
            t.held
              ? 'The ad group carries ' + t.field + ' for its goal.'
              : 'The ad group is on the ' + goal + ' goal and has no ' + t.field + '.',
          ),
        );
      }
      return {rows: rows.length, entities, skipped, complete};
    });
    await readLevel(ctx, f.name + '_ad', f.adPixelField + ', tracking_app_id', async () => {
      const {rows, complete} = await list(ctx, f.name + '_ads', f.adAction, f.adPath, f.size);
      const entities: GapEntity[] = [];
      for (const ad of rows) {
        if (ad.operation_status !== 'ENABLE') continue;
        const id = idOf(ad[f.adId]),
          parent = idOf(ad.adgroup_id),
          group = parent ? groups.get(parent) : undefined;
        if (!id) invalid('A TikTok ad row has no exact ID.');
        const route = classic ? await automation(ad, groupCampaign.get(parent ?? '')) : 'classic';
        if (route === 'smart') {
          smartSkipped++;
          continue;
        }
        if (route === 'unknown') {
          entities.push(
            entity(f.name + '_ad', ad, id, parent, null, 'unknown', null, 'campaign_automation_type', UNKNOWN_ROUTE),
          );
          continue;
        }
        if (!group) {
          // An ad whose ad group was not read completely cannot be judged: it is unknown, never a gap and never tracked.
          // Also when the group's own campaign type was unknown (the group row is listed unknown, its ad is judged with it).
          if (groupLevel.state !== 'observed' || (parent && unjudged.has(parent)))
            entities.push(
              entity(
                f.name + '_ad',
                ad,
                id,
                parent,
                null,
                'unknown',
                null,
                f.adPixelField,
                'The ad group level was not read completely, so the ad’s goal and its ad group’s tracking are unknown.',
              ),
            );
          continue;
        }
        const own = group.kind === 'app' ? f.adApp(ad) : f.adPixel(ad),
          field = group.kind === 'app' ? 'tracking_app_id' : f.adPixelField;
        const [tracking, at, reason] = group.tracked
          ? ([
              'present',
              'ad_group',
              'The ad group carries the tracking; TikTok shows the ad’s own pixel as "0" by design.',
            ] as const)
          : own
            ? (['present', 'ad', 'The ad carries its own ' + field + '.'] as const)
            : groupLevel.state === 'observed'
              ? ([
                  'missing',
                  null,
                  'Neither the ad group nor the ad carries tracking for the ' + group.goal + ' goal.',
                ] as const)
              : ([
                  'unknown',
                  null,
                  'The ad group level was not read completely, so the ad group’s tracking is unknown.',
                ] as const);
        entities.push(entity(f.name + '_ad', ad, id, parent, group.goal, tracking, at, field, reason));
      }
      return {rows: rows.length, entities, skipped: 0, complete};
    });
  }
  ctx.summary.skipped_upgraded_smart_plus = smartSkipped;
  ctx.summary.upgraded_smart_plus_note =
    'Live ad groups and ads of Upgraded Smart+ campaigns are not judged by the classic levels; the smart_plus levels judge them once.';
}
