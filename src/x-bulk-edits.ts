import {text, choice, single, field} from './bulk-edit-kit.js';
import type {BulkLevel, BulkTable} from './bulk-edits.js';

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
