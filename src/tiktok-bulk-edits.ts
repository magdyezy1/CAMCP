import {MirrorError} from './errors.js';
import {obj, refuse, text, choice, withAccountKeys} from './bulk-edit-kit.js';
import type {BulkField, BulkLevel, BulkTable} from './bulk-edits.js';
import type {JsonObject} from './types.js';

// ---- TikTok: the status routes take 1-20 IDs; the Smart+ ad update takes one ad.
const tiktokRows = (data: unknown): JsonObject[] => {
  if (!obj(data) || data.code !== 0 || !obj(data.data) || !Array.isArray(data.data.list))
    throw new MirrorError('INCOMPLETE_STATE', 'TikTok did not confirm success with its native list.', {}, 502);
  const pages = obj(data.data.page_info) ? Number(data.data.page_info.total_page ?? 1) : 1;
  if (!Number.isInteger(pages) || pages > 1)
    throw new MirrorError('INCOMPLETE_STATE', 'TikTok listed more than one page; name fewer IDs.', {}, 502);
  return (data.data.list as unknown[]).filter(obj);
};
const tiktokStatus: BulkField = {
  // ENABLE starts delivery (the group asks spend_change_confirmed for it); DELETE is a single review's.
  check: choice(['ENABLE', 'DISABLE'], {ACTIVE: 'ENABLE', PAUSED: 'DISABLE'}),
  current: row => row.operation_status,
};
/**
 * A rename is one update an entity (campaign_name, adgroup_name, ad_name on the family's update route, r25-bulk-edits-rest): the family restates what the
 * classic ad group's full replacement needs (src/tiktok-adgroup-updates.ts), and a rename to a held name is the family's own warning (`name_check`,
 * src/tiktok-name-lookup.ts), never a refusal, so no `uniqueName` is set here. The status list stays 20 ids a request.
 */
const tiktokStatusLevel = (
  label: string,
  prefix: string,
  idsKey: string,
  idKey: string,
  filter: string,
  rename: {wire: string; edit?: (id: string, value: string, row: JsonObject | undefined) => JsonObject} = {
    wire: idKey.replace(/_id$/, '_name'),
  },
): BulkLevel => ({
  label,
  per: 20,
  perField: {name: 1},
  readSize: 100,
  fields: {
    status: tiktokStatus,
    name: {check: text('The ' + label + ' name', 512), current: row => row[rename.wire]},
  },
  read: (account, ids) => ({
    action: prefix + '_get',
    account_id: account,
    query: {advertiser_id: account, filtering: {[filter]: ids}, page_size: 100},
  }),
  rows: tiktokRows,
  idOf: row => String(row[idKey]),
  part: (account, ids, field, value, _parent, rows) =>
    field === 'name'
      ? {
          action: prefix + '_update',
          account_id: account,
          payload: {
            advertiser_id: account,
            ...(rename.edit
              ? rename.edit(ids[0]!, value as string, rows?.[0])
              : {[idKey]: ids[0], [rename.wire]: value as string}),
          },
        }
      : {
          action: prefix + '_status_update',
          account_id: account,
          payload: {advertiser_id: account, [idsKey]: ids, operation_status: value},
        },
});
// The classic ad update in TikTok's own shape: the ad's ad group from its read, incremental (`patch_update`), the one creative naming the ad (the family
// takes ad_name in that shape, tests/tiktok-ad-update-native.test.mjs).
const classicAdRename = (id: string, value: string, row: JsonObject | undefined): JsonObject => {
  // No row is the build's shell (the review's access checks, before any read): the ad group stands as a placeholder there.
  if (row !== undefined && (row.adgroup_id === undefined || row.adgroup_id === null))
    refuse('The ad ' + id + ' did not name its ad group in the read, so it cannot be renamed here.', {
      field: 'payload.ids',
    });
  return {adgroup_id: row ? String(row.adgroup_id) : '0', patch_update: true, creatives: [{ad_id: id, ad_name: value}]};
};
const smartAd = 'tiktok_smart_plus_ad';
const configuration = (row: JsonObject): JsonObject => (obj(row.ad_configuration) ? row.ad_configuration : {});
/** A Smart+ ad's field in `ad_configuration`: only the changed key is named; the review restates the rest from the read (r25-restate-verbatim). */
const smartAdConfiguration = (check: BulkField['check'], current: BulkField['current']) => ({check, current});
const tiktokSmartAd: BulkLevel = {
  label: 'Smart+ ad',
  per: 1,
  readSize: 100,
  fields: {
    status: tiktokStatus,
    name: {check: text('The ad name', 512), current: row => row.ad_name},
    call_to_action_id: smartAdConfiguration(text('call_to_action_id', 64), row => configuration(row).call_to_action_id),
    utm_params: smartAdConfiguration(
      value => {
        if (!Array.isArray(value) || !value.length || !value.every(p => obj(p) && typeof p.key === 'string'))
          refuse('utm_params is a list of {key, value} pairs.');
        return value;
      },
      row => configuration(row).utm_params,
    ),
    // The pixel keeps its rules: a website ad's pixel is its ad group's, and each part's review refuses an ad it cannot be set on, with the reason.
    tracking_pixel_id: smartAdConfiguration(text('tracking_pixel_id', 32), row =>
      obj(configuration(row).tracking_info)
        ? (configuration(row).tracking_info as JsonObject).tracking_pixel_id
        : undefined,
    ),
    landing_page_url_list: {
      check: value => {
        if (
          !Array.isArray(value) ||
          !value.length ||
          !value.every(u => obj(u) && typeof u.landing_page_url === 'string')
        )
          refuse('landing_page_url_list is a list of {landing_page_url} objects.');
        return value;
      },
      current: () => undefined,
    },
  },
  read: (account, ids) => ({
    action: smartAd + '_get',
    account_id: account,
    query: {advertiser_id: account, filtering: {smart_plus_ad_ids: ids}, page_size: 100},
  }),
  rows: tiktokRows,
  idOf: row => String(row.smart_plus_ad_id),
  part: (account, ids, field, value) => {
    if (field === 'status')
      return {
        action: smartAd + '_status_update',
        account_id: account,
        payload: {advertiser_id: account, smart_plus_ad_ids: ids, operation_status: value},
      };
    const edit: JsonObject =
      field === 'name'
        ? {ad_name: value as string}
        : field === 'landing_page_url_list'
          ? {landing_page_url_list: value as JsonObject[]}
          : {
              // The whole-configuration form, naming only the changed key: the review restates every other key from the ad's live read at prepare
              // (r25-restate-verbatim, `fillFromRead`; tracking_info merged key by key). `ad_configuration_patch` is always handed back, never prepared
              // (review S2-1).
              ad_configuration:
                field === 'tracking_pixel_id'
                  ? {tracking_info: {tracking_pixel_id: value as string}}
                  : {[field]: value as JsonObject},
            };
    return {
      action: smartAd + '_update',
      account_id: account,
      payload: {advertiser_id: account, smart_plus_ad_id: ids[0], ...edit},
    };
  },
};
export const tiktokBulk: BulkTable = withAccountKeys(
  Object.freeze({
    campaign: tiktokStatusLevel('campaign', 'tiktok_campaign', 'campaign_ids', 'campaign_id', 'campaign_ids'),
    adgroup: tiktokStatusLevel('ad group', 'tiktok_adgroup', 'adgroup_ids', 'adgroup_id', 'adgroup_ids'),
    ad: tiktokStatusLevel('ad', 'tiktok_ad', 'ad_ids', 'ad_id', 'ad_ids', {wire: 'ad_name', edit: classicAdRename}),
    smart_plus_campaign: tiktokStatusLevel(
      'Smart+ campaign',
      'tiktok_smart_plus_campaign',
      'campaign_ids',
      'campaign_id',
      'campaign_ids',
    ),
    smart_plus_adgroup: tiktokStatusLevel(
      'Smart+ ad group',
      'tiktok_smart_plus_adgroup',
      'adgroup_ids',
      'adgroup_id',
      'adgroup_ids',
    ),
    smart_plus_ad: tiktokSmartAd,
  }),
  ['advertiser_id'],
);
