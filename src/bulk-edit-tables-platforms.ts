import {MirrorError} from './errors.js';
import {choice, obj, text} from './bulk-edit-tables.js';
import type {BulkField, BulkLevel, BulkTable} from './bulk-edits.js';
import type {JsonObject} from './types.js';

/**
 * The tables of the other providers (r25-bulk-edits; lead 2026-12-04: full coverage). Each uses the provider's own update route, as the family's tests
 * send it: Google Ads mutates of 25, Microsoft 25 records, X batches of 20, Snapchat and LinkedIn and Reddit and DV360 and Apple one request an entity.
 * Status and name only: budgets, bids and targeting need a spend rule for each part (a follow-up), and deleting is a single review.
 *
 * Not tabled, with the reason (in the REPORT too): Criteo (its line item update is a complete PUT whose full record only an internal state read holds,
 * not a catalogued read), LinkedIn campaign groups (no read action in the catalog), Microsoft ads and keywords (two parents), Amazon Ads (read only).
 */
const rowsAt = (data: unknown, key: string, inner?: string): JsonObject[] => {
  const list = obj(data) ? data[key] : undefined;
  if (!Array.isArray(list)) throw new MirrorError('INCOMPLETE_STATE', 'The provider did not answer with its list of ' + key + '.', {}, 502);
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
      status: {check: choice(['ENABLED', 'PAUSED'], {ACTIVE: 'ENABLED', ENABLE: 'ENABLED'}), current: row => row.status},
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
      payload: {operations: ids.map(id => ({update: {resource_name: resource(account, id), [f]: value}, update_mask: f}))},
    }),
  };
};
export const googleBulk: BulkTable = Object.freeze({
  campaign: googleLevel('campaign', 'campaign', 'campaign', 'campaigns', 'google_ads_v23_campaign_mutate_campaigns', true),
  ad_group: googleLevel('ad group', 'ad_group', 'adGroup', 'adGroups', 'google_ads_v23_ad_group_mutate_ad_groups', true),
  ad_group_ad: googleLevel('ad', 'ad_group_ad', 'adGroupAd', 'adGroupAds', 'google_ads_v23_ad_group_ad_mutate_ad_group_ads', false),
});

// ---- Microsoft Advertising: UpdateCampaigns / UpdateAdGroups take up to 25 native records (a record with only Id and the changed field).
const microsoftStatus: BulkField = {check: choice(['Active', 'Paused'], {ACTIVE: 'Active', PAUSED: 'Paused'}), current: row => row.Status};
const microsoftLevel = (label: string, kind: 'Campaigns' | 'AdGroups'): BulkLevel => {
  const one = kind.slice(0, -1);
  return {
    label,
    per: 25,
    readSize: 100,
    ...(kind === 'AdGroups' ? {parent: 'campaign_id'} : {}),
    fields: {status: microsoftStatus, name: field('Name', text('The name', 256))},
    read: (account, ids, parent) => ({
      action: 'Get' + kind + 'ByIds',
      account_id: account,
      payload: {
        ...(kind === 'AdGroups' ? {CampaignId: parent} : {CampaignType: 'Search'}),
        [one + 'Ids']: ids,
      },
    }),
    // The case here is the provider's: `Status`, `Name`, `Id`. The `field` name of a call is lower case, the record key is not.
    rows: data => rowsAt(data, kind),
    idOf: row => String(row.Id),
    part: (account, ids, f, value, parent) => ({
      action: 'Update' + kind,
      account_id: account,
      payload: {
        ...(kind === 'AdGroups' ? {CampaignId: parent} : {}),
        [kind]: ids.map(id => ({Id: id, [f === 'status' ? 'Status' : 'Name']: value})),
      },
    }),
  };
};
export const microsoftBulk: BulkTable = Object.freeze({
  campaign: microsoftLevel('campaign', 'Campaigns'),
  ad_group: microsoftLevel('ad group', 'AdGroups'),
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
    read: (account, ids) => ({action: 'x_accounts_account_id_' + kind + '_' + idKey + '_get', account_id: account, [idKey]: ids[0]}),
    rows: data => single(data, 'data'),
    idOf: row => String(row.id),
    part: (account, ids, f, value) => ({
      action: 'x_batch_accounts_account_id_' + kind + '_post',
      account_id: account,
      payload: ids.map(id => ({operation_type: 'Update', params: {[idKey]: id, [f === 'status' ? 'entity_status' : 'name']: value}})),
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
): BulkLevel => ({
  label,
  per: 1,
  readSize: 1,
  ...(parent ? {parent} : {}),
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
  adsquad: snapchatLevel('ad squad', 'adsquad', 'adsquads', 'campaign_id', (_a, id, p) => ({
    campaign_id: p!,
    ad_squad_id: id,
  })),
  ad: snapchatLevel('ad', 'ad', 'ads', 'ad_squad_id', (_a, id, p) => ({ad_squad_id: p!, ad_id: id})),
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
    action: 'DV360_ADVERTISERS_' + plural + '_GET',
    account_id: account,
    params: {advertiserId: account, [idKey]: ids[0]},
  }),
  rows: data => single(data),
  idOf: row => String(row[idKey]),
  part: (account, ids, f, value) => {
    const wire = f === 'status' ? 'entityStatus' : 'displayName';
    return {
      action: 'DV360_ADVERTISERS_' + plural + '_PATCH',
      account_id: account,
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
