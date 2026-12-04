import type {CompiledRequest, JsonObject} from './types.js';
import type {NameHolder, NameLookup} from './provider-adapter.js';
import {compileMicrosoft} from './microsoft-native.js';
import {microsoftCampaignTypes} from './microsoft-portfolio.js';
import {object} from './write-common.js';

/**
 * Microsoft Advertising campaign and ad group names (r25-name-uniqueness, 2026-12-04). The pages, read 2026-12-04 at learn.microsoft.com/en-us/
 * advertising/campaign-management-service/ (view bingads-13):
 * - campaign, element Name: "The name must be unique among all active or paused campaigns within the account. The name can contain a maximum of
 *   128 characters. The service performs a case-insensitive comparison when it compares the name to existing campaign names."
 * - adgroup, element Name: "The name must be unique among all active ad groups within the campaign. The name can contain a maximum of 256
 *   characters."
 * The campaign page cites case-insensitivity and "active or paused": a campaign holds its name while it is Active, Paused, BudgetPaused or
 * BudgetAndManualPaused, compared case-insensitively. The ad group page cites neither: following its words (lead 2026-12-04, replacing the earlier
 * rule), an ad group is REFUSED only for an exact-case match on an Active ad group; a paused or expired holder, or a name that differs in case, is
 * listed as a warning (`warn`), never a refusal. Microsoft does not page these lists: a list of a thousand or more is cut and not whole.
 * The read is GetCampaignsByAccountId (every campaign type) or GetAdGroupsByCampaignId. Checked: AddCampaigns, UpdateCampaigns (a Name set),
 * AddAdGroups and UpdateAdGroups (a Name set); the campaign or ad group a rename targets is never its own holder.
 */
const heldCampaign = new Set(['Active', 'Paused', 'BudgetPaused', 'BudgetAndManualPaused']);
// shortcut: Microsoft documents no page for these lists and the portfolio read treats 1000 as its limit; a list that long is called not whole.
const listLimit = 1000;
const same = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();
const claimed = (rows: unknown, update: boolean) =>
  (Array.isArray(rows) ? rows : []).flatMap(row => {
    const r = object(row);
    return typeof r.Name === 'string' && r.Name.trim() && (update ? r.Id !== undefined : true)
      ? [{name: r.Name as string, self: update ? String(r.Id) : undefined}]
      : [];
  });

export function microsoftNameLookup(plan: CompiledRequest): NameLookup | undefined {
  if (!plan.accountId) return undefined;
  const body = object(plan.body),
    verb = /^(Add|Update)(Campaigns|AdGroups)$/.exec(plan.action),
    campaigns = verb?.[2] === 'Campaigns';
  if (!verb) return undefined;
  const claims = claimed(body[verb[2]!], verb[1] === 'Update');
  if (!claims.length) return undefined;
  const campaign = String(body.CampaignId ?? ''),
    read = campaigns
      ? compileMicrosoft({
          action: 'GetCampaignsByAccountId',
          account_id: plan.accountId,
          payload: {AccountId: plan.accountId, CampaignType: microsoftCampaignTypes.join(',')},
        })
      : /^[1-9][0-9]*$/.test(campaign)
        ? compileMicrosoft({
            action: 'GetAdGroupsByCampaignId',
            account_id: plan.accountId,
            campaign_id: campaign,
            payload: {CampaignId: campaign},
          })
        : undefined;
  if (!read) return undefined;
  return {
    reads: [read],
    held(responses) {
      const rows = object(responses[0]?.data)[campaigns ? 'Campaigns' : 'AdGroups'],
        list: JsonObject[] = Array.isArray(rows) ? rows.map(object) : [];
      const holders: NameHolder[] = [];
      for (const claim of claims)
        for (const row of list) {
          if (!same(row.Name, claim.name) || String(row.Id) === claim.self) continue;
          if (campaigns && !heldCampaign.has(String(row.Status))) continue;
          holders.push({
            kind: campaigns ? 'campaign' : 'ad group',
            name: claim.name,
            id: String(row.Id),
            status: typeof row.Status === 'string' ? row.Status : null,
            // An ad group is refused only for an exact-case match on an Active one (the page: "unique among all active ad groups"); any other
            // match, a paused or expired holder or a name that differs in case, is a warning (review S2-2, lead 2026-12-04).
            ...(!campaigns && !(row.Status === 'Active' && row.Name === claim.name) ? {warn: true} : {}),
            // The campaign page cites case, not trimming: a campaign match that differs by more than case (whitespace) is a warning (review S4-1).
            ...(campaigns && String(row.Name).toLowerCase() !== claim.name.toLowerCase() ? {warn: true} : {}),
          });
        }
      return {holders, whole: rows === null || (Array.isArray(rows) && rows.length < listLimit)};
    },
  };
}
