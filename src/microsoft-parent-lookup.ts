import {MirrorError} from './errors.js';
import {foundAutomatically} from './attached-candidates.js';
import {microsoftCriterionWrite} from './microsoft-campaign-criteria.js';
import {compileMicrosoft, microsoftGateway} from './microsoft-native.js';
import type {ResolveStage} from './provider-adapter.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * The campaign that holds the ad group of a Microsoft write (r25-gate50-findings; owner 2026-12-01 and 2026-12-02: nobody types an ID the platform
 * proves). Microsoft reads an ad group, and so an ad, a keyword, an ad group criterion or an ad extension association of an ad group, only under
 * its campaign (GetAdGroupsByIds, GetAdsByAdGroupId and the others take CampaignId), and there is no read by ad group ID alone. When a write names its
 * ad group and no campaign_id, a prepare finds the campaign by reading down from the account: GetCampaignsByAccountId (Search campaigns, the only
 * type these reviewed writes cover), then GetAdGroupsByCampaignId for each campaign until every ad group named is found. The same scan as the bulk
 * edits (src/microsoft-bulk-edits.ts), with the same bound of 40 reads. A typed campaign_id is never touched, and the review still reads and checks
 * the campaign and ad group by ID as before.
 *
 * It refuses, saying why, only when it cannot know: the read failed, the ad group is in no Search campaign of the account, the ad groups named
 * sit in different campaigns (one write names one campaign), or the account holds more campaigns than the bound lets it read.
 */
export const microsoftParentScanBudget = 40;
/**
 * The campaign types scanned: Search only, because every covered family is Search-only today (checked 2026-12-07): criteria say "Search campaign" and
 * read the parent with CampaignType Search; ads are ResponsiveSearch only ("Other ad formats need a qualified contract"); keywords, and ad group
 * associations (microsoftAssociationSnapshots reads GetCampaignsByIds with CampaignType Search). Widen this with the families.
 */
const scannedTypes = 'Search';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]*$/.test(v);
const proof = 'GetCampaignsByAccountId, GetAdGroupsByCampaignId';

/** The ad groups a write names: an ad group criterion's, an ad's or keyword's (body.AdGroupId) and an ad group association's EntityIds. */
function adGroupsOf(plan: CompiledRequest): string[] | undefined {
  const b = plan.body;
  if (!obj(b)) return undefined;
  let named: unknown[] = [];
  if (microsoftCriterionWrite(plan)) {
    if (!plan.action.includes('AdGroup')) return undefined;
    named =
      plan.method === 'DELETE'
        ? [b.AdGroupId]
        : Array.isArray(b.AdGroupCriterions)
          ? b.AdGroupCriterions.map(r => (obj(r) ? r.AdGroupId : undefined))
          : [];
  } else if (b.AdGroupId !== undefined) named = [b.AdGroupId];
  else if (b.AssociationType === 'AdGroup' && Array.isArray(b.AdExtensionIdToEntityIdAssociations))
    named = b.AdExtensionIdToEntityIdAssociations.map(r => (obj(r) ? r.EntityId : undefined));
  const ids = [...new Set(named)];
  // A value that is not an ID is left to the write's own checks, which refuse it in their words.
  return ids.length && ids.every(numeric) ? (ids as string[]) : undefined;
}

export async function resolveMicrosoftParent(
  plan: CompiledRequest,
  stage: ResolveStage,
): Promise<JsonObject | undefined> {
  if (plan.gateway !== microsoftGateway || plan.readOnly || !plan.accountId || plan.scopeContext?.campaignId)
    return undefined;
  const wanted = adGroupsOf(plan);
  if (!wanted) return undefined;
  const account = plan.accountId,
    compile = (action: string, payload: JsonObject, campaign?: string) =>
      compileMicrosoft({action, account_id: account, payload, ...(campaign ? {campaign_id: campaign} : {})}),
    first = compile('GetCampaignsByAccountId', {AccountId: account, CampaignType: scannedTypes}),
    send = stage.open(first);
  let reads = 0;
  const list = async (request: CompiledRequest, key: string): Promise<JsonObject[]> => {
    reads++;
    const answer = await send(request);
    if (answer.status !== 200 || !obj(answer.data))
      throw new MirrorError(
        'STATE_READ_FAILED',
        'Microsoft answered HTTP ' +
          answer.status +
          ' to ' +
          request.action +
          ', so AMCP could not find the campaign of the ad group. Send campaign_id yourself.',
        {field: 'campaign_id'},
      );
    const rows = answer.data[key];
    return Array.isArray(rows) ? rows.filter(obj) : [];
  };
  const campaigns = (await list(first, 'Campaigns')).map(c => String(c.Id)).filter(numeric),
    where = new Map<string, string>();
  let scanned = 0;
  for (const campaign of campaigns) {
    if (where.size === wanted.length) break;
    if (reads >= microsoftParentScanBudget) break;
    scanned++;
    for (const g of await list(compile('GetAdGroupsByCampaignId', {CampaignId: campaign}, campaign), 'AdGroups'))
      if (wanted.includes(String(g.Id))) where.set(String(g.Id), campaign);
  }
  const missing = wanted.filter(id => !where.has(id));
  if (missing.length && scanned < campaigns.length)
    throw new MirrorError(
      'INVALID_MICROSOFT_REQUEST',
      'AMCP could not find the campaign of ad group ' +
        missing.join(', ') +
        ' within its bound: it read ' +
        scanned +
        ' of this account’s ' +
        campaigns.length +
        ' Search campaigns (at most ' +
        microsoftParentScanBudget +
        ' reads). Send campaign_id with the campaign that holds the ad group.',
      {field: 'campaign_id', ad_group_ids: missing, campaigns_read: scanned, campaigns_total: campaigns.length},
    );
  if (missing.length)
    throw new MirrorError(
      'STATE_NOT_FOUND',
      'Ad group ' +
        missing.join(', ') +
        ' is not in any Search campaign of this Microsoft account (read ' +
        proof +
        '), so there is no campaign to write under. Check the ad group ID.',
      {field: 'ad_group_ids', ad_group_ids: missing},
      404,
    );
  const holders = [...new Set(where.values())];
  if (holders.length !== 1)
    throw new MirrorError(
      'INVALID_MICROSOFT_REQUEST',
      'The ad groups named are in different campaigns (' +
        holders.join(', ') +
        '), and one write names one campaign. Send one request for each campaign.',
      {field: 'ad_group_ids', campaign_ids: holders},
    );
  const campaign = holders[0]!;
  plan.scopeContext = {...plan.scopeContext, campaignId: campaign};
  return {
    campaign: {id: campaign},
    message: foundAutomatically('Microsoft campaign of the ad group', {id: campaign, proof}),
  };
}
