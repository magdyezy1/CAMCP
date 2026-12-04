import {MirrorError} from './errors.js';
import type {BulkField, BulkLevel, BulkTable} from './bulk-edits.js';
import type {JsonObject} from './types.js';

/**
 * What each provider's "set field F to V on these entities" takes (r25-bulk-edits, src/bulk-edits.ts). A level names its read, its rows and the
 * ordinary update a part sends; the review of that update (its own state reads, rules, spend check and read-back) is the family's, unchanged.
 *
 * Out of every table, on purpose: budgets, bids and targeting (each part needs a spend rule, a follow-up), and deletion (a single review).
 * Not yet tabled: Google Ads, Microsoft, X, LinkedIn, Reddit, Snapchat and the other providers whose update shape is a record list or a patch; each is
 * one more table here and an entry in the adapter's `writes.bulk`.
 */
export const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const refuse = (message: string, extra: JsonObject = {}): never => {
  throw new MirrorError('INVALID_ARGUMENT', message, {field: 'payload.value', ...extra});
};
export const text =
  (label: string, max: number): BulkField['check'] =>
  value => {
    if (typeof value !== 'string' || !value.trim() || [...value].length > max)
      refuse(label + ' is a nonempty text of at most ' + max + ' characters.');
    return value;
  };
export const choice =
  (allowed: string[], aliases: Record<string, string> = {}): BulkField['check'] =>
  value => {
    const v = typeof value === 'string' ? (aliases[value.toUpperCase()] ?? value.toUpperCase()) : undefined;
    if (!v || !allowed.includes(v))
      refuse(
        'The status is one of: ' +
          [...allowed, ...Object.keys(aliases)].join(', ') +
          '. Deleting is never done in bulk: delete one entity with its own review.',
        {allowed},
      );
    return v;
  };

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
export const metaBulk: BulkTable = Object.freeze({
  campaign: metaLevel('campaign', 'campaign'),
  adset: metaLevel('ad set', 'adset'),
  ad: metaLevel('ad', 'ad'),
});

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
const tiktokStatusLevel = (
  label: string,
  prefix: string,
  idsKey: string,
  idKey: string,
  filter: string,
): BulkLevel => ({
  label,
  per: 20,
  readSize: 100,
  fields: {status: tiktokStatus},
  read: (account, ids) => ({
    action: prefix + '_get',
    account_id: account,
    query: {advertiser_id: account, filtering: {[filter]: ids}, page_size: 100},
  }),
  rows: tiktokRows,
  idOf: row => String(row[idKey]),
  part: (account, ids, _field, value) => ({
    action: prefix + '_status_update',
    account_id: account,
    payload: {advertiser_id: account, [idsKey]: ids, operation_status: value},
  }),
});
const smartAd = 'tiktok_smart_plus_ad';
const configuration = (row: JsonObject): JsonObject => (obj(row.ad_configuration) ? row.ad_configuration : {});
/** A Smart+ ad's field in `ad_configuration`: sent as a patch, which AMCP merges into the ad's own configuration (r25-restate-verbatim). */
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
              ad_configuration_patch:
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
export const tiktokBulk: BulkTable = Object.freeze({
  campaign: tiktokStatusLevel('campaign', 'tiktok_campaign', 'campaign_ids', 'campaign_id', 'campaign_ids'),
  adgroup: tiktokStatusLevel('ad group', 'tiktok_adgroup', 'adgroup_ids', 'adgroup_id', 'adgroup_ids'),
  ad: tiktokStatusLevel('ad', 'tiktok_ad', 'ad_ids', 'ad_id', 'ad_ids'),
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
});
