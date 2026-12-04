import {text, choice, rowsAt, field, withAccountKeys} from './bulk-edit-kit.js';
import type {BulkLevel, BulkTable} from './bulk-edits.js';
import type {JsonObject} from './types.js';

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
export const snapchatBulk: BulkTable = withAccountKeys(
  Object.freeze({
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
  }),
  ['ad_account_id'],
);
