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
 * X Ads' tracking gaps (r25-tracking-gaps; the lead's correction of 2026-12-03). A line item on the website conversions goal carries
 * `primary_web_event_tag`, the ID of one of the account's website tags; AMCP already reads and fills it (src/x-attached.ts, the goal or objective
 * WEBSITE_CONVERSIONS and the account's tags at /12/accounts/{id}/website_tags). Two account-scoped reads in cursor pages:
 * - the account's website tags (`id`, `deleted`);
 * - the line items (GET /12/accounts/{id}/line_items): an ACTIVE one on WEBSITE_CONVERSIONS with no `primary_web_event_tag` is `missing`; one that
 *   names a tag the list no longer has, or marks deleted, is `missing` with that reason; one that names a tag the list has is `present`.
 * The tag list read incompletely leaves a line item that names a tag `unknown`; a line item list that is capped or partial leaves its level unknown.
 * Other goals need no website tag and are counted as skipped. X has no campaign or promoted post field for it, so the line item is the only level.
 */
const conversion = 'WEBSITE_CONVERSIONS';

async function list(ctx: GapContext, resource: string, edge: string, size: number) {
  const path = '/12/accounts/' + ctx.account + '/' + edge;
  return readPages(ctx, resource, async (_page, cursor) => {
    const query = {
        count: size,
        // Line items skip the deleted; tags keep them, so that a deleted tag a line item names is told from one the list never had.
        ...(edge === 'line_items' ? {with_deleted: 'false'} : {}),
        ...(cursor ? {cursor} : {}),
      },
      request = ctx.plan('AMCP_TRACKING_GAPS', 'GET', path, query),
      data = await gapRead(ctx, request);
    if (
      !Array.isArray(data.data) ||
      (data.next_cursor !== undefined && data.next_cursor !== null && typeof data.next_cursor !== 'string')
    )
      invalid('X returned a failed or unrecognized list.');
    const next = typeof data.next_cursor === 'string' && data.next_cursor ? data.next_cursor : undefined,
      rows = (data.data as unknown[]).filter(obj) as JsonObject[];
    if (rows.length !== (data.data as unknown[]).length) invalid('An X row is malformed.');
    return {rows, more: next !== undefined, ...(next ? {cursor: next} : {}), request, data};
  });
}

export async function xTrackingGaps(ctx: GapContext): Promise<void> {
  const tags = new Map<string, boolean>();
  const tagLevel = await readLevel(ctx, 'website_tag', 'website_tags', async () => {
    const {rows, complete} = await list(ctx, 'website_tags', 'website_tags', 200);
    for (const t of rows) {
      const id = idOf(t.id);
      if (id) tags.set(id, t.deleted !== true);
    }
    return {rows: rows.length, entities: [], skipped: 0, complete};
  });
  await readLevel(ctx, 'line_item', 'primary_web_event_tag', async () => {
    const {rows, complete} = await list(ctx, 'line_items', 'line_items', 1000);
    const entities: GapEntity[] = [];
    let skipped = 0;
    for (const li of rows) {
      if (li.entity_status !== 'ACTIVE' || li.deleted === true) continue;
      if (li.goal !== conversion && li.objective !== conversion) {
        skipped++;
        continue;
      }
      const tag = idOf(li.primary_web_event_tag),
        listed = tag ? tags.get(tag) : undefined;
      const [tracking, reason] = !tag
        ? (['missing', 'The line item is on WEBSITE_CONVERSIONS and has no primary_web_event_tag.'] as const)
        : listed === true
          ? (['present', 'The line item’s website tag is one the account lists.'] as const)
          : tagLevel.state !== 'observed' && listed === undefined
            ? ([
                'unknown',
                'The account’s website tags were not read completely, so the line item’s tag is unconfirmed.',
              ] as const)
            : listed === false
              ? (['missing', 'The line item’s website tag is marked deleted.'] as const)
              : (['missing', 'The line item names a website tag the account no longer lists.'] as const);
      entities.push({
        level: 'line_item',
        id: idOf(li.id) ?? invalid('An X line item has no exact ID.'),
        name: nameOf(li.name),
        parent_id: idOf(li.campaign_id),
        goal: conversion,
        tracking,
        tracked_at: tracking === 'present' ? 'line_item' : null,
        field: 'primary_web_event_tag',
        reason,
      });
    }
    return {rows: rows.length, entities, skipped, complete};
  });
}
