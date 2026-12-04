import {obj, text, choice, withAccountKeys} from './bulk-edit-kit.js';
import type {BulkLevel, BulkTable} from './bulk-edits.js';

// ---- Meta: a POST to the node, one request an entity.
const metaLevel = (label: string, kind: 'campaign' | 'adset' | 'ad'): BulkLevel => {
  // The catalog names an ad set's path parameter ad_set_id (meta_adset_update: /{ad_set_id}).
  const idKey = kind === 'adset' ? 'ad_set_id' : kind + '_id';
  return {
    label,
    per: 1,
    readSize: 1,
    fields: {
      status: {
        // DELETED is a single review's; ARCHIVED is allowed (it stops delivery and keeps the entity).
        check: choice(['ACTIVE', 'PAUSED', 'ARCHIVED']),
        current: row => row.status,
      },
      name: {check: text('The name', 400), current: row => row.name},
    },
    read: (account, ids) => ({
      action: 'meta_' + kind + '_get',
      account_id: account,
      [idKey]: ids[0],
      query: {fields: 'id,name,status'},
    }),
    rows: data => {
      const row = obj(data) && obj(data.data) && data.data.id !== undefined ? data.data : data;
      return obj(row) && row.id !== undefined ? [row] : [];
    },
    idOf: row => String(row.id),
    part: (account, ids, field, value) => ({
      action: 'meta_' + kind + '_update',
      account_id: account,
      [idKey]: ids[0],
      payload: {[field]: value},
    }),
  };
};
export const metaBulk: BulkTable = withAccountKeys(
  Object.freeze({
    campaign: metaLevel('campaign', 'campaign'),
    adset: metaLevel('ad set', 'adset'),
    ad: metaLevel('ad', 'ad'),
  }),
  ['ad_account_id'],
);
