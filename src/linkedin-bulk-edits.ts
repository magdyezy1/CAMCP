import {text, choice, single, field, withAccountKeys} from './bulk-edit-kit.js';
import type {BulkTable} from './bulk-edits.js';

// ---- LinkedIn: a REST.li PARTIAL_UPDATE of one campaign.
const linkedinCampaignPath = 'linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_campaign_id';
export const linkedinBulk: BulkTable = withAccountKeys(
  Object.freeze({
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
    // Only the path parameter, which holds the plain number. `account` and `sponsoredAccount` carry the URN, which no shared helper strips from an account_id.
  }),
  ['ad_account_id'],
);
