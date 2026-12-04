import {text, choice, single, field, withAccountKeys} from './bulk-edit-kit.js';
import type {BulkLevel, BulkTable} from './bulk-edits.js';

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
// The v1 adAccountId, as Apple's own calls name it. The v5 orgId is a different kind of ID and is not accepted.
export const appleBulk: BulkTable = withAccountKeys(
  Object.freeze({
    campaign: appleLevel('campaign', 'campaign'),
    adgroup: appleLevel('ad group', 'adgroup'),
    ad: appleLevel('ad', 'ad'),
  }),
  ['ad_account_id', 'adAccountId'],
);
