import {MirrorError} from './errors.js';
import {text, choice, rowsAt, field, withAccountKeys} from './bulk-edit-kit.js';
import {microsoftAdTypes} from './microsoft-portfolio.js';
import type {BulkField, BulkLevel, BulkTable} from './bulk-edits.js';
import type {JsonObject} from './types.js';

// ---- Microsoft Advertising: UpdateCampaigns / UpdateAdGroups take up to 25 native records (a record with only Id and the changed field).
const microsoftStatus: BulkField = {
  check: choice(['Active', 'Paused'], {ACTIVE: 'Active', PAUSED: 'Paused'}),
  current: row => row.Status,
};
// The records' keys are the provider's (`Status`, `Name`, `Id`); a call's field names are lower case.
const microsoftCampaigns: BulkLevel = {
  label: 'campaign',
  per: 25,
  readSize: 100,
  fields: {status: microsoftStatus, name: field('Name', text('The name', 256))},
  // Campaign.Name: "unique among all active or paused campaigns within the account" (Campaign Management API, cited by r25-name-uniqueness, 2026-12-04).
  uniqueName: {
    rule: 'Campaign.Name is unique among all active or paused campaigns within the account',
    documented: true,
  },
  read: (account, ids) => ({
    action: 'GetCampaignsByIds',
    account_id: account,
    payload: {CampaignType: 'Search', CampaignIds: ids},
  }),
  rows: data => rowsAt(data, 'Campaigns'),
  idOf: row => String(row.Id),
  part: (account, ids, f, value) => ({
    action: 'UpdateCampaigns',
    account_id: account,
    payload: {Campaigns: ids.map(id => ({Id: id, [f === 'status' ? 'Status' : 'Name']: value}))},
  }),
};
/**
 * Microsoft reads an ad group only under its campaign, an ad or keyword only under its ad group (and its campaign): there is no read by ID alone.
 * The parents are found by reading down from the account, campaigns first, and the scan stops when every ID is found or after `scanBudget` reads. An
 * ID not found in that bound is reported as not found with the bound, never refused as wrong; `payload.parent_id` (the campaign, or the ad group)
 * narrows the scan to one parent. The parent a part carries is `campaign` for an ad group and `campaign/adgroup` for an ad or a keyword.
 */
const scanBudget = 40;
type Kind = 'AdGroups' | 'Ads' | 'Keywords';
const microsoftBelow = (label: string, kind: Kind): BulkLevel => {
  const rowKey = kind,
    listAction =
      kind === 'AdGroups' ? 'GetAdGroupsByCampaignId' : kind === 'Ads' ? 'GetAdsByAdGroupId' : 'GetKeywordsByAdGroupId';
  const level: BulkLevel = {
    label,
    per: 25,
    readSize: 100,
    parent: kind === 'AdGroups' ? 'campaign_id' : 'ad_group_id',
    placeholder: kind === 'AdGroups' ? '1' : '1/1',
    // The ad group or campaign a call names is compared with the one the scan found.
    sameParent: (given, found) => given === found || found.endsWith('/' + given),
    fields:
      kind === 'AdGroups'
        ? {status: microsoftStatus, name: field('Name', text('The name', 256))}
        : {status: microsoftStatus},
    ...(kind === 'AdGroups'
      ? {
          // AdGroup.Name: "unique among all active ad groups within the campaign" (r25-name-uniqueness, 2026-12-04).
          uniqueName: {
            rule: 'AdGroup.Name is unique among all active ad groups within the campaign',
            documented: true,
            // The campaign the scan found the ad group under.
            within: (_row: JsonObject, parent?: string) => 'campaign ' + String(parent),
          },
        }
      : {}),
    // Microsoft has no read by ID below a campaign: the scan starts at the account and stops after its bound.
    scanNote:
      'Microsoft has no read by ID for it: the scan from the account stops after ' +
      scanBudget +
      ' reads, so name its parent as payload.parent_id (the campaign for an ad group, the ad group or "campaign/ad group" for an ad or keyword) if it is deeper.',
    read: () => {
      throw new MirrorError('INVALID_ARGUMENT', 'A Microsoft ' + label + ' is found by reading down from its account.');
    },
    rows: () => [],
    idOf: row => String(row.Id),
    async locate({account, ids, parent}, read) {
      let reads = 0;
      const wanted = new Set(ids),
        found = new Map<string, {row: JsonObject; parent?: string}>(),
        list = async (action: string, payload: JsonObject, campaign?: string) => {
          if (reads >= scanBudget) return undefined;
          reads++;
          const answer = await read({
            action,
            account_id: account,
            payload,
            ...(campaign ? {campaign_id: campaign} : {}),
          });
          if (answer.status !== 200)
            throw new MirrorError(
              'STATE_READ_FAILED',
              'Microsoft answered HTTP ' + answer.status + ' to ' + action + '.',
            );
          return answer.data;
        };
      // A named parent narrows the scan: the campaign of an ad group; for an ad or keyword the ad group, or "campaign/ad group" which also names the campaign.
      const [namedCampaign, namedGroup] =
        kind === 'AdGroups' ? [parent, undefined] : parent?.includes('/') ? parent.split('/') : [undefined, parent];
      const campaigns = namedCampaign
        ? [namedCampaign]
        : rowsAt(await list('GetCampaignsByAccountId', {AccountId: account, CampaignType: 'Search'}), 'Campaigns').map(
            r => String(r.Id),
          );
      for (const campaign of campaigns ?? []) {
        if (!wanted.size) break;
        const groupsData = await list('GetAdGroupsByCampaignId', {CampaignId: campaign}, campaign);
        if (!groupsData) break;
        const groups = rowsAt(groupsData, 'AdGroups');
        if (kind === 'AdGroups') {
          for (const g of groups)
            if (wanted.has(String(g.Id))) {
              found.set(String(g.Id), {row: g, parent: campaign});
              wanted.delete(String(g.Id));
            }
          continue;
        }
        for (const g of groups) {
          if (!wanted.size || (namedGroup && String(g.Id) !== namedGroup)) continue;
          const data = await list(
            listAction,
            {AdGroupId: g.Id, ...(kind === 'Ads' ? {AdTypes: [...microsoftAdTypes]} : {})},
            campaign,
          );
          if (!data) break;
          for (const r of rowsAt(data, rowKey))
            if (wanted.has(String(r.Id))) {
              found.set(String(r.Id), {row: r, parent: campaign + '/' + g.Id});
              wanted.delete(String(r.Id));
            }
        }
      }
      return found;
    },
    // AMCP's own write family takes ResponsiveSearch ads only (src/microsoft-native.ts assertMicrosoftWrite: "Other ad formats need a qualified contract"):
    // an AMCP gap, not Microsoft's, so the other types are not_qualified (a follow-up in the REPORT), never impossible.
    ...(kind === 'Ads'
      ? {
          unsupported: (row: JsonObject) =>
            row.Type === 'ResponsiveSearch'
              ? undefined
              : 'is a ' +
                String(row.Type ?? 'unknown type') +
                ' ad, and AMCP has not qualified the update of that type yet (not a Microsoft limit).',
        }
      : {}),
    part: (account, ids, f, value, parent, rows) => {
      const [campaign, adGroup] = (parent ?? '').split('/'),
        key = f === 'status' ? 'Status' : 'Name';
      if (kind === 'AdGroups')
        return {
          action: 'UpdateAdGroups',
          account_id: account,
          payload: {CampaignId: parent, AdGroups: ids.map(id => ({Id: id, [key]: value}))},
        };
      return {
        action: 'Update' + kind,
        account_id: account,
        campaign_id: campaign,
        payload: {
          AdGroupId: adGroup,
          // An ad is sent with the Type its own read names, never an assumed one.
          [kind]: ids.map((id, i) => ({Id: id, ...(kind === 'Ads' ? {Type: rows?.[i]?.Type} : {}), [key]: value})),
        },
      };
    },
  };
  return level;
};
export const microsoftBulk: BulkTable = withAccountKeys(
  Object.freeze({
    campaign: microsoftCampaigns,
    ad_group: microsoftBelow('ad group', 'AdGroups'),
    ad: microsoftBelow('ad', 'Ads'),
    keyword: microsoftBelow('keyword', 'Keywords'),
  }),
  ['AccountId', 'CustomerAccountId'],
);
