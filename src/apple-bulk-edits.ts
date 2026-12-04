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
// The account keys of Apple's own calls (the v1 adAccountId, the v5 orgId): a context the login must hold, so a wrong one is refused by the scope check.
export const appleBulk: BulkTable = withAccountKeys(
  Object.freeze({
    campaign: appleLevel('campaign', 'campaign'),
    adgroup: appleLevel('ad group', 'adgroup'),
    ad: appleLevel('ad', 'ad'),
  }),
  ['ad_account_id', 'adAccountId', 'org_id', 'orgId'],
);
