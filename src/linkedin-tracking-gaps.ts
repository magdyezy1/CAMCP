import type {JsonObject} from './types.js';
import {MirrorError, providerFactDetails} from './errors.js';
import {obj, type ToolCall} from './workspace-core.js';
import {invalid} from './measurement-ledger-core.js';
import {linkedinVersion} from './linkedin-version.js';
import {idOf, nameOf, readLevel, readPages, type GapContext, type GapEntity} from './measurement-tracking-gaps-core.js';

/**
 * LinkedIn's tracking gaps (r25-tracking-gaps). Conversion tracking on LinkedIn is the association of a conversion to a campaign
 * ("Find Campaign Conversions by Campaigns": GET /rest/campaignConversions?q=campaigns&campaigns=List(urn:li:sponsoredCampaign:...), elements of
 * `campaign`, `conversion` and `associatedAt`; https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversion-tracking,
 * read 2026-12-03). The ACTIVE campaigns of the account are listed first (`q=search` on `status`), and the associations of those on a website
 * conversion or website visit objective are read in small batches, paged by `start` until a page is shorter than its `count`.
 * A campaign with an association is `present`; one with none is `missing`. Lead generation and awareness objectives need no conversion and are
 * counted as skipped. LinkedIn's campaign is the only level that carries it (the creative has no conversion field).
 */
const objectives = ['WEBSITE_CONVERSION', 'WEBSITE_VISIT'],
  batch = 5,
  count = 100;
export const linkedinNeedsConversion = (objective: unknown) => objectives.includes(objective as string);

export async function linkedinTrackingGaps(ctx: GapContext, call: ToolCall): Promise<void> {
  const read = async (args: JsonObject): Promise<JsonObject> => {
    const request = {
        ...args,
        account_id: ctx.account,
        connection_id: ctx.connection.id,
        api_version: linkedinVersion(),
        aggregate_pages: false,
        dry_run: false,
      },
      result = await call('linkedin_native_action', request, ctx.actor);
    ctx.budget.check();
    if (result.success !== true)
      throw new MirrorError(
        'MEASUREMENT_LEDGER_INVALID',
        'LinkedIn refused or failed the read.',
        providerFactDetails(result.error),
        502,
      );
    const data = result.data?.data;
    if (!obj(data) || result.data?.dry_run || data.serviceErrorCode !== undefined || data.truncated === true)
      invalid('LinkedIn returned an incomplete or unrecognized response.');
    return data as JsonObject;
  };
  const campaigns: JsonObject[] = [];
  await readLevel(ctx, 'campaign', 'campaignConversions', async () => {
    const listed = await readPages(ctx, 'campaigns', async (_page, cursor) => {
      const query = {
          q: 'search',
          search: {status: {values: ['ACTIVE']}},
          pageSize: 100,
          sortOrder: 'ASCENDING',
          ...(cursor ? {pageToken: cursor} : {}),
        },
        data = await read({
          action: 'linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_get',
          path_params: {ad_account_id: ctx.account},
          query,
        });
      if (!Array.isArray(data.elements)) invalid('LinkedIn did not return a campaign page.');
      const next = obj(data.metadata) ? (data.metadata as JsonObject).nextPageToken : undefined,
        more = next !== undefined && next !== null;
      if (more && typeof next !== 'string') invalid('LinkedIn returned an unusable page token.');
      return {
        rows: (data.elements as unknown[]).filter(obj) as JsonObject[],
        more,
        ...(more ? {cursor: next as string} : {}),
        request: ctx.plan(
          'linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_get',
          'GET',
          '/rest/adAccounts/' + ctx.account + '/adCampaigns',
          query as JsonObject,
        ),
        data,
      };
    });
    const live = listed.rows.filter(c => c.status === 'ACTIVE');
    // Each campaign this account lists is the account's for the conversions read that follows (src/linkedin-adapter.ts, linkedinResourceScope).
    for (const c of live)
      if (c.account === 'urn:li:sponsoredAccount:' + ctx.account && idOf(c.id))
        ctx.store.rememberResource(ctx.connection, ctx.account, 'campaigns/' + idOf(c.id));
    let skipped = 0;
    const tracked = new Set<string>(),
      covered = new Set<string>(),
      wanted: string[] = [];
    for (const c of live) {
      if (!linkedinNeedsConversion(c.objectiveType)) {
        skipped++;
        continue;
      }
      campaigns.push(c);
      wanted.push('urn:li:sponsoredCampaign:' + (idOf(c.id) ?? invalid('A LinkedIn campaign has no exact ID.')));
    }
    // The association reads are the campaign level's evidence too: when they cannot be read completely, the whole level stays unknown.
    let complete = listed.complete;
    for (let i = 0; i < wanted.length; i += batch) {
      const urns = wanted.slice(i, i + batch);
      const pages = await readPages(ctx, 'campaign_conversions:' + i, async (page, _cursor) => {
        const start = (page - 1) * count,
          query = {q: 'campaigns', campaigns: urns, start, count},
          data = await read({action: 'linkedin_rest_campaign_conversions_get', query});
        if (!Array.isArray(data.elements)) invalid('LinkedIn did not return campaign conversions.');
        const size =
          obj(data.paging) && Number.isSafeInteger((data.paging as JsonObject).count)
            ? ((data.paging as JsonObject).count as number)
            : count;
        const rows = (data.elements as unknown[]).filter(obj) as JsonObject[];
        return {
          rows,
          more: rows.length >= size && size > 0,
          request: ctx.plan(
            'linkedin_rest_campaign_conversions_get',
            'GET',
            '/rest/campaignConversions',
            query as JsonObject,
          ),
          data,
        };
      });
      if (!pages.complete) complete = false;
      else for (const urn of urns) covered.add(urn);
      for (const row of pages.rows)
        if (typeof row.campaign === 'string' && typeof row.conversion === 'string') tracked.add(row.campaign);
      // Forty association reads is this adapter's own share of the allowance: the campaigns after them stay unknown, never "none".
      if (i / batch >= 39 && i + batch < wanted.length) {
        complete = false;
        break;
      }
    }
    const entities: GapEntity[] = campaigns.map(c => {
      const urn = 'urn:li:sponsoredCampaign:' + String(idOf(c.id)),
        held = tracked.has(urn);
      return {
        level: 'campaign',
        id: String(idOf(c.id)),
        name: nameOf(c.name),
        parent_id: null,
        goal: String(c.objectiveType),
        tracking: held ? 'present' : covered.has(urn) ? 'missing' : 'unknown',
        tracked_at: held ? 'campaign' : null,
        field: 'campaignConversions',
        reason: held
          ? 'The campaign has a conversion associated with it.'
          : covered.has(urn)
            ? 'The campaign is on ' + String(c.objectiveType) + ' and has no associated conversion.'
            : 'The conversion associations were not read completely.',
      };
    });
    return {rows: live.length, entities, skipped, complete};
  });
}
