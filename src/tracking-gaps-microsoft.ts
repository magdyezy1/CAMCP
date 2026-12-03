import type {JsonObject} from './types.js';
import {MirrorError, providerFactDetails} from './errors.js';
import {obj, type ToolCall} from './workspace-core.js';
import {invalid} from './measurement-ledger-core.js';
import {microsoftCampaignTypes} from './microsoft-portfolio.js';
import {readLevel, type GapContext} from './tracking-gaps-core.js';

/**
 * Microsoft Advertising's tracking gaps (r25-tracking-gaps; the lead's correction of 2026-12-03): an answer at the ACCOUNT level, with the API limit stated.
 * Conversion goals are account (or customer) scoped by default, and AMCP already reads them (src/microsoft-login.ts: ConversionGoals/QueryByIds with
 * null IDs returns all goals of the account). The Campaign Management v13 WSDL (.mirror/VENDOR/microsoft-campaign-management-v13.json, captured
 * 2026-09-17) has AddCampaignConversionGoals and DeleteCampaignConversionGoals but no operation that reads a campaign's goals, and its Campaign has no
 * goal field: which goals one campaign uses cannot be read through the API.
 * - No ACTIVE campaign: nothing is live, so nothing is listed.
 * - Active campaigns and no ACTIVE conversion goal, or only goals whose tag is not recording (TrackingStatus TagInactive or
 *   InactiveDueToTagUnavailable): `missing` at the account.
 * - Otherwise `present` at the account, and the answer says that campaign-level goal selection is not readable.
 * A goal list or campaign list that cannot be read completely leaves the account `unknown`.
 */
const gateway = 'microsoft_ads_native_action',
  goalTypes = 'Url Duration PagesViewedPerVisit Event AppInstall OfflineConversion InStoreTransaction AppDownload',
  campaignLimit = 1000;
const notRecording = ['TagInactive', 'InactiveDueToTagUnavailable'];
export const microsoftGoalUsable = (g: JsonObject) =>
  g.Status === 'Active' && !notRecording.includes(String(g.TrackingStatus));

export async function microsoftTrackingGaps(ctx: GapContext, call: ToolCall): Promise<void> {
  const read = async (action: string, payload: JsonObject): Promise<JsonObject> => {
    const result = await call(
      gateway,
      {action, account_id: ctx.account, connection_id: ctx.connection.id, payload, dry_run: false},
      ctx.actor,
    );
    ctx.budget.check();
    if (result.success !== true)
      throw new MirrorError(
        'MEASUREMENT_LEDGER_INVALID',
        'Microsoft Advertising refused or failed the read.',
        providerFactDetails(result.error),
        502,
      );
    const data = result.data?.data;
    if (!obj(data) || result.data?.truncated || result.data?.dry_run)
      invalid('Microsoft Advertising returned an incomplete or unrecognized response.');
    if ((data as JsonObject).PartialErrors?.length || (data as JsonObject).OperationErrors?.length)
      invalid('Microsoft Advertising reported a partial failure.');
    return data as JsonObject;
  };
  await readLevel(ctx, 'account', 'ConversionGoals', async () => {
    const campaigns = (
      await read('GetCampaignsByAccountId', {
        AccountId: ctx.account,
        CampaignType: microsoftCampaignTypes.join(','),
      })
    ).Campaigns;
    if (!Array.isArray(campaigns)) invalid('Microsoft Advertising did not return the campaigns.');
    ctx.budget.rows('campaigns', (campaigns as unknown[]).length);
    // The campaign read is unpaged: a collection at the limit may be cut, so it is never taken for complete.
    const complete = (campaigns as unknown[]).length < campaignLimit,
      active = (campaigns as unknown[]).filter(c => obj(c) && c.Status === 'Active').length;
    if (!active) return {rows: (campaigns as unknown[]).length, entities: [], skipped: 0, complete};
    const goals = (await read('GetConversionGoalsByIds', {ConversionGoalIds: null, ConversionGoalTypes: goalTypes}))
      .ConversionGoals;
    if (!Array.isArray(goals)) invalid('Microsoft Advertising did not return the conversion goals.');
    ctx.budget.rows('conversion_goals', (goals as unknown[]).length);
    const held = (goals as unknown[]).some(g => obj(g) && microsoftGoalUsable(g));
    return {
      rows: (campaigns as unknown[]).length,
      entities: [
        {
          level: 'account',
          id: ctx.account,
          name: null,
          parent_id: null,
          goal: null,
          tracking: held ? 'present' : 'missing',
          tracked_at: held ? 'account' : null,
          field: 'ConversionGoals (Status, TrackingStatus)',
          reason:
            (held
              ? 'The account has an active conversion goal whose tag is recording or not required.'
              : 'The account has ' + active + ' active campaigns and no active conversion goal with a working tag.') +
            ' Which goals one campaign uses cannot be read through the API (the Campaign Management v13 WSDL can add and delete a campaign’s goals but not read them).',
        },
      ],
      skipped: 0,
      complete,
    };
  });
}
