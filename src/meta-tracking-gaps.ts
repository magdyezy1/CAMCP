import type {Connection, JsonObject} from './types.js';
import {metaPrefix} from './meta-version.js';
import {bad, obj} from './workspace-core.js';
import {invalid} from './measurement-ledger-core.js';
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
 * Meta's tracking gaps (r25-tracking-gaps). Reads the ad account's ACTIVE ad sets and ads (`effective_status`), in cursor pages.
 * - Ad set: `optimization_goal` and `promoted_object` (AdPromotedObject: pixel_id with custom_event_type, custom_conversion_id, application_id,
 *   offline_conversion_data_set_id; https://developers.facebook.com/docs/marketing-api/reference/ad-promoted-object/, read 2026-12-03). Website
 *   conversion goals (OFFSITE_CONVERSIONS, VALUE) need a pixel with its event or a custom conversion; app install goals need application_id.
 * - Ad: `tracking_specs` (each spec's `fb_pixel`, `application` or `offline_dataset` list). A traffic goal (LINK_CLICKS, LANDING_PAGE_VIEWS)
 *   with no pixel on the ad set is judged by its ads: an ad is tracked only when its tracking_specs name one.
 * Lead goals and awareness goals need no pixel and are counted as skipped.
 */
const adSetFields = 'id,name,campaign_id,effective_status,optimization_goal,promoted_object',
  adFields = 'id,name,adset_id,campaign_id,effective_status,tracking_specs';
export const metaGapPermitted = (c: Connection) => {
  if (!c.scopes.some(s => s === 'ads_read' || s === 'ads_management'))
    bad('Reading Meta ad sets and ads requires ads_read or ads_management.', 'INSUFFICIENT_SCOPE');
};
const conversionGoals = ['OFFSITE_CONVERSIONS', 'VALUE'],
  appGoals = ['APP_INSTALLS', 'APP_INSTALLS_AND_OFFSITE_CONVERSIONS'],
  trafficGoals = ['LINK_CLICKS', 'LANDING_PAGE_VIEWS'];
export type MetaGoalKind = 'conversion' | 'app' | 'traffic' | undefined;
export const metaGoalKind = (goal: unknown): MetaGoalKind =>
  conversionGoals.includes(goal as string)
    ? 'conversion'
    : appGoals.includes(goal as string)
      ? 'app'
      : trafficGoals.includes(goal as string)
        ? 'traffic'
        : undefined;
/** Whether an ad set's promoted_object carries the tracking its goal needs, and the field that says so. */
export function metaAdSetTracking(kind: Exclude<MetaGoalKind, undefined>, promoted: unknown) {
  const p = obj(promoted) ? (promoted as JsonObject) : {},
    // omnichannel_object (website-and-app sales): `app` and `pixel` lists of {application_id | pixel_id, custom_event_type}.
    omni = obj(p.omnichannel_object) ? (p.omnichannel_object as JsonObject) : {},
    entry = (list: unknown, key: string, needsEvent: boolean) =>
      Array.isArray(list) &&
      list.some(
        e => obj(e) && heldId((e as JsonObject)[key]) && (!needsEvent || heldId((e as JsonObject).custom_event_type)),
      ),
    omniApp = entry(omni.app, 'application_id', false),
    omniPixel = entry(omni.pixel, 'pixel_id', true);
  if (kind === 'app')
    return {
      held: heldId(p.application_id) || omniApp,
      field: heldId(p.application_id)
        ? 'promoted_object.application_id'
        : omniApp
          ? 'promoted_object.omnichannel_object.app'
          : 'promoted_object.application_id',
    };
  if (kind === 'conversion') {
    // Documented shapes: pixel_id + custom_event_type; application_id + custom_event_type (app event and app value goals);
    // custom_conversion_id; offline_conversion_data_set_id; omnichannel_object (app and pixel lists).
    const shapes: [boolean, string][] = [
      [!!(heldId(p.pixel_id) && heldId(p.custom_event_type)), 'promoted_object.pixel_id'],
      [!!(heldId(p.application_id) && heldId(p.custom_event_type)), 'promoted_object.application_id'],
      [!!heldId(p.custom_conversion_id), 'promoted_object.custom_conversion_id'],
      [!!heldId(p.offline_conversion_data_set_id), 'promoted_object.offline_conversion_data_set_id'],
      [entry(omni.app, 'application_id', true), 'promoted_object.omnichannel_object.app'],
      [omniPixel, 'promoted_object.omnichannel_object.pixel'],
    ];
    const hit = shapes.find(([ok]) => ok);
    return {held: !!hit, field: hit ? hit[1] : 'promoted_object.pixel_id'};
  }
  return {held: heldId(p.pixel_id), field: 'promoted_object.pixel_id'};
}
/** Whether an ad's tracking_specs name a pixel, an app or an offline dataset. */
export const metaAdTracked = (specs: unknown) =>
  Array.isArray(specs) &&
  specs.some(s => obj(s) && ['fb_pixel', 'application', 'offline_dataset'].some(k => heldId((s as JsonObject)[k])));

async function list(ctx: GapContext, resource: string, edge: string, fields: string) {
  return readPages(ctx, resource, async (_page, cursor) => {
    const request = ctx.plan('AMCP_TRACKING_GAPS', 'GET', metaPrefix + 'act_' + ctx.account + '/' + edge, {
        fields,
        effective_status: '["ACTIVE"]',
        limit: 100,
        ...(cursor ? {after: cursor} : {}),
      }),
      data = await gapRead(ctx, request);
    if (!Array.isArray(data.data) || (data.paging !== undefined && !obj(data.paging)))
      invalid('Meta returned a partial or unrecognized list.');
    const paging = (data.paging ?? {}) as JsonObject,
      more = paging.next !== undefined,
      after = obj(paging.cursors) ? (paging.cursors as JsonObject).after : undefined;
    // A page that announces more without a usable cursor is refused, never treated as the last page.
    if (more && (typeof after !== 'string' || !after)) invalid('Meta announced more rows without a cursor.');
    const rows = (data.data as unknown[]).filter(obj) as JsonObject[];
    if (rows.length !== (data.data as unknown[]).length) invalid('A Meta row is malformed.');
    return {rows, more, ...(more ? {cursor: after as string} : {}), request, data};
  });
}
const entity = (
  level: string,
  row: JsonObject,
  parent: string | null,
  goal: string,
  tracking: GapEntity['tracking'],
  tracked_at: string | null,
  field: string,
  reason: string,
): GapEntity => ({
  level,
  id: idOf(row.id) ?? invalid('A Meta row has no exact ID.'),
  name: nameOf(row.name),
  parent_id: parent,
  goal,
  tracking,
  tracked_at,
  field,
  reason,
});

export async function metaTrackingGaps(ctx: GapContext): Promise<void> {
  const seen = new Set<string>(),
    sets = new Map<string, {tracked: boolean; kind: Exclude<MetaGoalKind, undefined>; goal: string}>();
  const setLevel = await readLevel(ctx, 'ad_set', 'promoted_object', async () => {
    const {rows, complete} = await list(ctx, 'ad_sets', 'adsets', adSetFields);
    const entities: GapEntity[] = [];
    let skipped = 0;
    for (const s of rows) {
      if (s.effective_status !== 'ACTIVE') continue;
      if (idOf(s.id)) seen.add(idOf(s.id)!);
      const kind = metaGoalKind(s.optimization_goal);
      if (!kind) {
        skipped++;
        continue;
      }
      const t = metaAdSetTracking(kind, s.promoted_object),
        goal = String(s.optimization_goal),
        id = idOf(s.id) ?? invalid('A Meta ad set has no exact ID.');
      sets.set(id, {tracked: t.held, kind, goal});
      if (kind === 'traffic' && !t.held) continue;
      entities.push(
        entity(
          'ad_set',
          s,
          idOf(s.campaign_id),
          goal,
          t.held ? 'present' : 'missing',
          t.held ? 'ad_set' : null,
          t.field,
          t.held
            ? 'The ad set carries ' + t.field + ' for its goal.'
            : 'The ad set is on ' + goal + ' and has no ' + t.field + '.',
        ),
      );
    }
    return {rows: rows.length, entities, skipped, complete};
  });
  await readLevel(ctx, 'ad', 'tracking_specs', async () => {
    const {rows, complete} = await list(ctx, 'ads', 'ads', adFields);
    const entities: GapEntity[] = [];
    for (const ad of rows) {
      if (ad.effective_status !== 'ACTIVE') continue;
      const parent = idOf(ad.adset_id),
        set = parent ? sets.get(parent) : undefined;
      if (!set) {
        // An ad whose ad set was not read (a capped or failed ad set list) is listed as unknown, as TikTok does; an ad of a goal that needs no tracking is skipped.
        if (!parent || !seen.has(parent))
          entities.push(
            entity(
              'ad',
              ad,
              parent,
              'unknown',
              'unknown',
              null,
              'tracking_specs',
              'The ad’s ad set was not read, so its goal and tracking are unknown.',
            ),
          );
        continue;
      }
      const own = metaAdTracked(ad.tracking_specs);
      const [tracking, at, reason] = set.tracked
        ? (['present', 'ad_set', 'The ad set carries the tracking for its goal.'] as const)
        : own
          ? (['present', 'ad', 'The ad’s tracking_specs name a pixel, an app or an offline dataset.'] as const)
          : setLevel.state === 'observed'
            ? ([
                'missing',
                null,
                'Neither the ad set nor the ad’s tracking_specs carry tracking for the ' + set.goal + ' goal.',
              ] as const)
            : ([
                'unknown',
                null,
                'The ad set level was not read completely, so the ad set’s tracking is unknown.',
              ] as const);
      entities.push(entity('ad', ad, parent, set.goal, tracking, at, 'tracking_specs', reason));
    }
    return {rows: rows.length, entities, skipped: 0, complete};
  });
}
