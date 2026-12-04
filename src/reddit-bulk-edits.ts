import {text, choice, single, field, withAccountKeys} from './bulk-edit-kit.js';
import type {BulkLevel, BulkTable} from './bulk-edits.js';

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
export const redditBulk: BulkTable = withAccountKeys(
  Object.freeze({
    campaign: redditLevel('campaign', 'CAMPAIGN'),
    ad_group: redditLevel('ad group', 'AD_GROUP'),
    ad: redditLevel('ad', 'AD'),
  }),
  ['ad_account_id'],
);
