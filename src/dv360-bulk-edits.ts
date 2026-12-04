import {text, choice, single, field, withAccountKeys} from './bulk-edit-kit.js';
import type {BulkLevel, BulkTable} from './bulk-edits.js';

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
export const dv360Bulk: BulkTable = withAccountKeys(
  Object.freeze({
    campaign: dvLevel('campaign', 'CAMPAIGNS', 'campaignId'),
    insertion_order: dvLevel('insertion order', 'INSERTION_ORDERS', 'insertionOrderId'),
    line_item: dvLevel('line item', 'LINE_ITEMS', 'lineItemId'),
  }),
  ['advertiserId', 'advertiser_id'],
);
