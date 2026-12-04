import {MirrorError} from './errors.js';
import {choice, obj, text} from './bulk-edit-tables.js';
import {microsoftAdTypes} from './microsoft-portfolio.js';
import type {BulkField, BulkLevel, BulkTable} from './bulk-edits.js';
import type {JsonObject} from './types.js';

/**
 * The tables of the other providers (r25-bulk-edits; lead 2026-12-04: full coverage). Each uses the provider's own update route, as the family's tests
 * send it: Google Ads mutates of 25, Microsoft 25 records, X batches of 20, Snapchat and LinkedIn and Reddit and DV360 and Apple one request an entity.
 * Status and name only: budgets, bids and targeting need a spend rule for each part (a follow-up), and deleting is a single review.
 *
 * Parents are never typed: each entity's parent comes from its own read (Snapchat), or from a scan down from the account where the provider has no read
 * by ID (Microsoft). Not tabled, with the reason (in the REPORT too): Amazon Ads (read only) and the providers with no status or name update.
 */
const rowsAt = (data: unknown, key: string, inner?: string): JsonObject[] => {
  const list = obj(data) ? data[key] : undefined;
  if (!Array.isArray(list))
    throw new MirrorError('INCOMPLETE_STATE', 'The provider did not answer with its list of ' + key + '.', {}, 502);
  return list.map(x => (inner && obj(x) ? x[inner] : x)).filter(obj);
};
const single = (data: unknown, wrapper?: string): JsonObject[] => {
  const row = wrapper && obj(data) && obj(data[wrapper]) ? data[wrapper] : data;
  return obj(row) ? [row] : [];
};
const field = (wire: string, check: BulkField['check']): BulkField => ({check, current: row => row[wire]});
const lastSegment = (resource: unknown) => String(resource).split('/').pop()!;

// ---- Google Ads: a mutate of up to 25 updates, each with its update mask.
const googleLevel = (
  label: string,
  gaql: string,
  camel: string,
  plural: string,
  mutate: string,
  named: boolean,
): BulkLevel => {
  const customer = (account: string) => account.replace(/-/g, ''),
    resource = (account: string, id: string) => 'customers/' + customer(account) + '/' + plural + '/' + id;
  return {
    label,
    per: 25,
    readSize: 100,
    fields: {
      status: {
        check: choice(['ENABLED', 'PAUSED'], {ACTIVE: 'ENABLED', ENABLE: 'ENABLED'}),
        current: row => row.status,
      },
      ...(named ? {name: field('name', text('The name', 255))} : {}),
    },
    read: (account, ids) => ({
      action: 'google_ads_v23_google_ads_search',
      account_id: account,
      payload: {
        query:
          'SELECT ' +
          gaql +
          '.resource_name, ' +
          gaql +
          '.status' +
          (named ? ', ' + gaql + '.name' : '') +
          ' FROM ' +
          gaql +
          ' WHERE ' +
          gaql +
          '.resource_name IN (' +
          ids.map(id => "'" + resource(account, id) + "'").join(', ') +
          ')',
      },
    }),
    rows: data => rowsAt(data, 'results', camel),
    idOf: row => lastSegment(row.resourceName),
    part: (account, ids, f, value) => ({
      action: mutate,
      account_id: account,
      payload: {
        operations: ids.map(id => ({update: {resource_name: resource(account, id), [f]: value}, update_mask: f})),
      },
    }),
  };
};
export const googleBulk: BulkTable = Object.freeze({
  campaign: googleLevel(
    'campaign',
    'campaign',
    'campaign',
    'campaigns',
    'google_ads_v23_campaign_mutate_campaigns',
    true,
  ),
  ad_group: googleLevel(
    'ad group',
    'ad_group',
    'adGroup',
    'adGroups',
    'google_ads_v23_ad_group_mutate_ad_groups',
    true,
  ),
  ad_group_ad: googleLevel(
    'ad',
    'ad_group_ad',
    'adGroupAd',
    'adGroupAds',
    'google_ads_v23_ad_group_ad_mutate_ad_group_ads',
    false,
  ),
});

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
      const campaigns =
        kind === 'AdGroups' && parent
          ? [parent]
          : rowsAt(
              await list('GetCampaignsByAccountId', {AccountId: account, CampaignType: 'Search'}),
              'Campaigns',
            ).map(r => String(r.Id));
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
          if (!wanted.size || (parent && String(g.Id) !== parent)) continue;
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
export const microsoftBulk: BulkTable = Object.freeze({
  campaign: microsoftCampaigns,
  ad_group: microsoftBelow('ad group', 'AdGroups'),
  ad: microsoftBelow('ad', 'Ads'),
  keyword: microsoftBelow('keyword', 'Keywords'),
});

// ---- X Ads: a batch of up to 20 Update items of one entity kind.
const xLevel = (label: string, kind: 'campaigns' | 'line_items'): BulkLevel => {
  const idKey = kind === 'campaigns' ? 'campaign_id' : 'line_item_id';
  return {
    label,
    per: 20,
    readSize: 1,
    fields: {
      status: {check: choice(['ACTIVE', 'PAUSED']), current: row => row.entity_status},
      name: field('name', text('The name', 255)),
    },
    read: (account, ids) => ({
      action: 'x_accounts_account_id_' + kind + '_' + idKey + '_get',
      account_id: account,
      [idKey]: ids[0],
    }),
    rows: data => single(data, 'data'),
    idOf: row => String(row.id),
    part: (account, ids, f, value) => ({
      action: 'x_batch_accounts_account_id_' + kind + '_post',
      account_id: account,
      payload: ids.map(id => ({
        operation_type: 'Update',
        params: {[idKey]: id, [f === 'status' ? 'entity_status' : 'name']: value},
      })),
    }),
  };
};
export const xBulk: BulkTable = Object.freeze({
  campaign: xLevel('campaign', 'campaigns'),
  line_item: xLevel('line item', 'line_items'),
});

// ---- LinkedIn: a REST.li PARTIAL_UPDATE of one campaign.
const linkedinCampaignPath = 'linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_campaign_id';
export const linkedinBulk: BulkTable = Object.freeze({
  campaign: {
    label: 'campaign',
    per: 1,
    readSize: 1,
    fields: {
      // PENDING_DELETION is a deletion: a single review's.
      status: {check: choice(['ACTIVE', 'PAUSED', 'ARCHIVED']), current: row => row.status},
      name: field('name', text('The name', 255)),
    },
    read: (account, ids) => ({
      action: linkedinCampaignPath + '_get',
      account_id: account,
      path_params: {ad_account_id: account, campaign_id: ids[0]},
    }),
    rows: data => single(data),
    idOf: row => String(row.id),
    part: (account, ids, f, value) => ({
      action: linkedinCampaignPath + '_post',
      account_id: account,
      path_params: {ad_account_id: account, campaign_id: ids[0]},
      restli_method: 'PARTIAL_UPDATE',
      payload: {patch: {$set: {[f]: value}}},
    }),
  },
  // The campaign group's own GET is in the catalog under the path parameter `ad_campaign_groups_id` (its update names it `campaign_group_id`).
  campaign_group: {
    label: 'campaign group',
    per: 1,
    readSize: 1,
    fields: {
      status: {check: choice(['ACTIVE', 'PAUSED', 'ARCHIVED']), current: row => row.status},
      name: field('name', text('The name', 100)),
    },
    read: (account, ids) => ({
      action: 'linkedin_rest_ad_accounts_ad_account_id_ad_campaign_groups_ad_campaign_groups_id_get',
      account_id: account,
      path_params: {ad_account_id: account, ad_campaign_groups_id: ids[0]},
    }),
    rows: data => single(data),
    idOf: row => String(row.id),
    part: (account, ids, f, value) => ({
      action: 'linkedin_rest_ad_accounts_ad_account_id_ad_campaign_groups_campaign_group_id_post',
      account_id: account,
      path_params: {ad_account_id: account, campaign_group_id: ids[0]},
      restli_method: 'PARTIAL_UPDATE',
      payload: {patch: {$set: {[f]: value}}},
    }),
  },
});

// ---- Criteo: the auction line item update is a complete PUT. A part names only the changed attribute: the review restates the rest from the live
// read (r25-restate-verbatim, src/criteo-auction-line-items.ts validateCriteoLineItemPrerequisites), so no read of the full record is needed here; the
// list read below only tells which line items already hold the value.
const criteoState = (status: unknown) =>
  ['active', 'scheduled', 'budgetHit', 'noFunds', 'ended'].includes(String(status)) ? 'active' : status;
export const criteoBulk: BulkTable = Object.freeze({
  line_item: {
    label: 'line item',
    per: 1,
    readSize: 40,
    fields: {
      status: {
        // Criteo derives every other status itself: only active and paused are set.
        check: value => {
          const v = typeof value === 'string' ? value.toLowerCase() : '';
          if (v === 'enable' || v === 'enabled') return 'active';
          if (!['active', 'paused'].includes(v))
            throw new MirrorError(
              'INVALID_ARGUMENT',
              'The status is active or paused; Criteo sets every other status itself.',
              {
                field: 'payload.value',
                allowed: ['active', 'paused'],
              },
            );
          return v;
        },
        // A running line item (scheduled, budget hit, ended) reads as active: it is not restated as paused-to-active by a no-op.
        current: row => criteoState(row.status),
      },
      name: field('name', text('The name', 255)),
    },
    read: (account, ids) => ({
      operation: 'criteo_line_item_ops',
      arguments: {
        action: 'GET_LINE_ITEMS_BY_ACCOUNT_ID',
        account_id: account,
        params: {limitToId: ids, limitToType: 'Auction', pageIndex: 0, pageSize: 40},
      },
    }),
    // A row of the list is {id, attributes}; the attributes are flattened beside the id.
    rows: data => rowsAt(data, 'data').map(r => ({...(obj(r.attributes) ? r.attributes : {}), id: r.id})),
    idOf: row => String(row.id),
    part: (account, ids, f, value) => ({
      operation: 'criteo_line_item_ops',
      arguments: {
        action: 'UPDATE_AUCTION_LINE_ITEM',
        account_id: account,
        params: {lineItemId: ids[0]},
        payload: {data: {type: 'SponsoredProductsLineItem', attributes: {[f]: value}}},
      },
    }),
  },
});

// ---- Reddit: PATCH of one entity, through its operation tool (a delegated gateway: the call is {operation, arguments}).
const redditLevel = (label: string, kind: 'CAMPAIGN' | 'AD_GROUP' | 'AD'): BulkLevel => {
  const param = kind.toLowerCase() + '_id';
  return {
    label,
    per: 1,
    readSize: 1,
    fields: {
      status: {check: choice(['ACTIVE', 'PAUSED']), current: row => row.configured_status},
      name: field('name', text('The name', 255)),
    },
    read: (account, ids) => ({
      operation: 'reddit_campaign_ops',
      arguments: {action: 'GET_' + kind, account_id: account, params: {[param]: ids[0]}},
    }),
    rows: data => single(data, 'data'),
    idOf: row => String(row.id),
    part: (account, ids, f, value) => ({
      operation: 'reddit_campaign_ops',
      arguments: {
        action: 'UPDATE_' + kind,
        account_id: account,
        payload: {data: {[f === 'status' ? 'configured_status' : 'name']: value}},
        params: {[param]: ids[0]},
      },
    }),
  };
};
export const redditBulk: BulkTable = Object.freeze({
  campaign: redditLevel('campaign', 'CAMPAIGN'),
  ad_group: redditLevel('ad group', 'AD_GROUP'),
  ad: redditLevel('ad', 'AD'),
});

// ---- Snapchat: a PATCH of one entity (a JSON Patch of one replace). A PUT needs every field of the record restated; the patch does not.
const snapchatLevel = (
  label: string,
  kind: 'campaign' | 'adsquad' | 'ad',
  list: string,
  parent?: string,
  pathOf?: (account: string, id: string, parent?: string) => JsonObject,
  parentKey?: string,
): BulkLevel => ({
  label,
  per: 1,
  readSize: 1,
  ...(parent
    ? {
        parent,
        // The parent is the one the entity's own read names; the access checks read an update of the account's own campaign (its path starts at the account).
        parentOf: (row: JsonObject) => (row[parentKey!] === undefined ? undefined : String(row[parentKey!])),
        shell: (account: string, ids: string[], f: string, value: unknown) => ({
          action: 'snapchat_campaign_update',
          account_id: account,
          path_params: {ad_account_id: account, campaign_id: ids[0]},
          payload: [{op: 'replace', path: '/' + f, value}],
        }),
      }
    : {}),
  fields: {
    status: {check: choice(['ACTIVE', 'PAUSED']), current: row => row.status},
    name: field('name', text('The name', 375)),
  },
  read: (account, ids) => ({
    action: 'snapchat_' + kind + '_get',
    account_id: account,
    [kind === 'adsquad' ? 'ad_squad_id' : kind + '_id']: ids[0],
  }),
  rows: data => rowsAt(data, list, kind),
  idOf: row => String(row.id),
  part: (account, ids, f, value, p) => ({
    action: 'snapchat_' + kind + '_update',
    account_id: account,
    path_params: pathOf!(account, ids[0]!, p),
    payload: [{op: 'replace', path: '/' + f, value}],
  }),
});
export const snapchatBulk: BulkTable = Object.freeze({
  campaign: snapchatLevel('campaign', 'campaign', 'campaigns', undefined, (account, id) => ({
    ad_account_id: account,
    campaign_id: id,
  })),
  adsquad: snapchatLevel(
    'ad squad',
    'adsquad',
    'adsquads',
    'campaign_id',
    (_a, id, p) => ({campaign_id: p!, ad_squad_id: id}),
    'campaign_id',
  ),
  ad: snapchatLevel('ad', 'ad', 'ads', 'ad_squad_id', (_a, id, p) => ({ad_squad_id: p!, ad_id: id}), 'ad_squad_id'),
});

// ---- DV360: a PATCH with an update mask, one entity a request.
const dvLevel = (label: string, plural: string, idKey: string): BulkLevel => ({
  label,
  per: 1,
  readSize: 1,
  fields: {
    status: {
      check: choice(['ENTITY_STATUS_ACTIVE', 'ENTITY_STATUS_PAUSED', 'ENTITY_STATUS_ARCHIVED'], {
        ACTIVE: 'ENTITY_STATUS_ACTIVE',
        PAUSED: 'ENTITY_STATUS_PAUSED',
        ARCHIVED: 'ENTITY_STATUS_ARCHIVED',
      }),
      current: row => row.entityStatus,
    },
    name: field('displayName', text('The name', 240)),
  },
  read: (account, ids) => ({
    // The account is the advertiser: DV360 takes it as the path parameter, not as account_id.
    action: 'DV360_ADVERTISERS_' + plural + '_GET',
    params: {advertiserId: account, [idKey]: ids[0]},
  }),
  rows: data => single(data),
  idOf: row => String(row[idKey]),
  part: (account, ids, f, value) => {
    const wire = f === 'status' ? 'entityStatus' : 'displayName';
    return {
      action: 'DV360_ADVERTISERS_' + plural + '_PATCH',
      params: {advertiserId: account, [idKey]: ids[0], updateMask: wire},
      body: {[wire]: value},
    };
  },
});
export const dv360Bulk: BulkTable = Object.freeze({
  campaign: dvLevel('campaign', 'CAMPAIGNS', 'campaignId'),
  insertion_order: dvLevel('insertion order', 'INSERTION_ORDERS', 'insertionOrderId'),
  line_item: dvLevel('line item', 'LINE_ITEMS', 'lineItemId'),
});

// ---- Apple Ads: a PUT of the fields named, one entity a request (the family's own partial update).
const appleLevel = (label: string, kind: 'campaign' | 'adgroup' | 'ad'): BulkLevel => ({
  label,
  per: 1,
  readSize: 1,
  fields: {
    status: {check: choice(['ENABLED', 'PAUSED'], {ACTIVE: 'ENABLED', ENABLE: 'ENABLED'}), current: row => row.status},
    name: field('name', text('The name', 200)),
  },
  read: (account, ids) => ({action: 'apple_ads_v1_' + kind + '_get', account_id: account, path_params: {id: ids[0]}}),
  rows: data => single(data, 'result'),
  idOf: row => String(row.id),
  part: (account, ids, f, value) => ({
    action: 'apple_ads_v1_' + kind + '_update',
    account_id: account,
    path_params: {id: ids[0]},
    payload: {[f]: value},
  }),
});
export const appleBulk: BulkTable = Object.freeze({
  campaign: appleLevel('campaign', 'campaign'),
  adgroup: appleLevel('ad group', 'adgroup'),
  ad: appleLevel('ad', 'ad'),
});
