import {text, choice, rowsAt, field, lastSegment, withAccountKeys} from './bulk-edit-kit.js';
import type {BulkLevel, BulkTable} from './bulk-edits.js';
import type {JsonObject} from './types.js';

// ---- Google Ads: a mutate of up to 25 updates, each with its update mask.
const googleLevel = (
  label: string,
  gaql: string,
  camel: string,
  plural: string,
  mutate: string,
  named: boolean,
): BulkLevel => {
  const customer = (account: string) => account.replace(/-/g, ''),
    resource = (account: string, id: string) => 'customers/' + customer(account) + '/' + plural + '/' + id;
  return {
    label,
    per: 25,
    readSize: 100,
    fields: {
      status: {
        check: choice(['ENABLED', 'PAUSED'], {ACTIVE: 'ENABLED', ENABLE: 'ENABLED'}),
        current: row => row.status,
      },
      ...(named ? {name: field('name', text('The name', 255))} : {}),
    },
    // Names are unique (doc lines cited by r25-name-uniqueness, 2026-12-04): one name on several would apply the first and refuse the rest.
    ...(named
      ? {
          uniqueName: {
            rule:
              gaql === 'campaign'
                ? 'Google Ads error DUPLICATE_CAMPAIGN_NAME, "the name is already assigned"'
                : 'Google Ads error DUPLICATE_ADGROUP_NAME, "AdGroup with the same name already exists for the campaign"',
            documented: true,
            // An ad group's name is unique within its campaign, which its own read names; a campaign's within the account (no scope function).
            ...(gaql === 'ad_group' ? {within: (row: JsonObject) => lastSegment(row.campaign)} : {}),
          },
        }
      : {}),
    read: (account, ids) => ({
      action: 'google_ads_v23_google_ads_search',
      account_id: account,
      payload: {
        query:
          'SELECT ' +
          gaql +
          '.resource_name, ' +
          gaql +
          '.status' +
          (named ? ', ' + gaql + '.name' : '') +
          (gaql === 'ad_group' ? ', ad_group.campaign' : '') +
          ' FROM ' +
          gaql +
          ' WHERE ' +
          gaql +
          '.resource_name IN (' +
          ids.map(id => "'" + resource(account, id) + "'").join(', ') +
          ')',
      },
    }),
    rows: data => rowsAt(data, 'results', camel),
    idOf: row => lastSegment(row.resourceName),
    part: (account, ids, f, value) => ({
      action: mutate,
      account_id: account,
      payload: {
        operations: ids.map(id => ({update: {resource_name: resource(account, id), [f]: value}, update_mask: f})),
      },
    }),
  };
};
export const googleBulk: BulkTable = withAccountKeys(
  Object.freeze({
    campaign: googleLevel(
      'campaign',
      'campaign',
      'campaign',
      'campaigns',
      'google_ads_v23_campaign_mutate_campaigns',
      true,
    ),
    ad_group: googleLevel(
      'ad group',
      'ad_group',
      'adGroup',
      'adGroups',
      'google_ads_v23_ad_group_mutate_ad_groups',
      true,
    ),
    ad_group_ad: googleLevel(
      'ad',
      'ad_group_ad',
      'adGroupAd',
      'adGroupAds',
      'google_ads_v23_ad_group_ad_mutate_ad_group_ads',
      false,
    ),
  }),
  ['customer_id', 'customerId'],
);
