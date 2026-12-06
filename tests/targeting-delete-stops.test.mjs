import assert from 'node:assert/strict';
import test from 'node:test';
import {writeEffects} from '../dist/src/write-effects.js';

// r25-gate49-findings B2, every provider (owner rule: a fix found on one platform applies to all): deleting a targeting setting removes a limit,
// widens delivery and stops none, whatever the platform; it stays destructive and irreversible. Deleting the object that serves still stops it.
const plan = (gateway, method, path, body = {}, action = 'x') => ({
  gateway,
  action,
  method,
  path,
  query: {},
  body,
  headers: {},
  readOnly: false,
  destructive: true,
  requiresConfirmation: true,
  accountId: '123',
  evidence: '',
  warnings: [],
});
const removeOp = r => ({operations: [{remove: r}]});
const google = 'google_ads_native_action',
  dv360 = 'dv360_native_action',
  apple = 'apple_ads_native_action';
const limits = [
  [google, 'POST', '/v23/customers/1/campaignCriteria:mutate', removeOp('customers/1/campaignCriteria/2~3')],
  [google, 'POST', '/v23/customers/1/adGroupCriteria:mutate', removeOp('customers/1/adGroupCriteria/2~3')],
  [
    google,
    'POST',
    '/v23/customers/1/customerNegativeCriteria:mutate',
    removeOp('customers/1/customerNegativeCriteria/3'),
  ],
  [google, 'POST', '/v23/customers/1/sharedCriteria:mutate', removeOp('customers/1/sharedCriteria/2~3')],
  [google, 'POST', '/v23/customers/1/campaignSharedSets:mutate', removeOp('customers/1/campaignSharedSets/2~3')],
  [
    dv360,
    'DELETE',
    '/v4/advertisers/1/lineItems/2/targetingTypes/TARGETING_TYPE_GEO_REGION/assignedTargetingOptions/3',
  ],
  [
    dv360,
    'DELETE',
    '/v4/advertisers/1/insertionOrders/2/targetingTypes/TARGETING_TYPE_GEO_REGION/assignedTargetingOptions/3',
  ],
  [dv360, 'DELETE', '/v4/advertisers/1/targetingTypes/TARGETING_TYPE_CHANNEL/assignedTargetingOptions/3'],
  [dv360, 'DELETE', '/v4/partners/1/targetingTypes/TARGETING_TYPE_CHANNEL/assignedTargetingOptions/3'],
  [dv360, 'POST', '/v4/advertisers/1/lineItems/2:bulkEditAssignedTargetingOptions', {deleteRequests: []}],
  [apple, 'DELETE', '/v5/campaigns/1/adgroups/2/targetingkeywords/3'],
  [apple, 'DELETE', '/v5/campaigns/1/negativekeywords/3'],
  ['x_ads_native_action', 'DELETE', '/12/accounts/1/targeting_criteria/2'],
  // Microsoft: a location, radius, age, gender, device or day-time criterion is a limit (action names the criteria write).
  [
    'microsoft_ads_native_action',
    'DELETE',
    '/CampaignManagement/v13/CampaignCriterions',
    {CampaignId: '1', CampaignCriterionIds: ['2']},
    'DeleteCampaignCriterions',
  ],
  [
    'microsoft_ads_native_action',
    'DELETE',
    '/CampaignManagement/v13/AdGroupCriterions',
    {AdGroupId: '1', AdGroupCriterionIds: ['2']},
    'DeleteAdGroupCriterions',
  ],
];
test('deleting a targeting setting is destructive and irreversible and stops no delivery, on every provider', () => {
  for (const [gateway, method, path, body, action] of limits) {
    const e = writeEffects(plan(gateway, method, path, body, action), []);
    assert.equal(e?.destructive, true, path);
    assert.equal(e?.irreversible, true, path);
    assert.equal(e?.stops_delivery, false, path);
  }
});
test('deleting what serves still stops delivery', () => {
  for (const [gateway, method, path, body] of [
    [google, 'POST', '/v23/customers/1/campaigns:mutate', removeOp('customers/1/campaigns/2')],
    [dv360, 'DELETE', '/v4/advertisers/1/lineItems/2'],
    ['linkedin_native_action', 'DELETE', '/rest/adAccounts/1/adCampaigns/2'],
    ['snapchat_native_action', 'DELETE', '/v1/adsquads/2'],
    ['x_ads_native_action', 'DELETE', '/12/accounts/1/line_items/2'],
  ])
    assert.equal(writeEffects(plan(gateway, method, path, body), [])?.stops_delivery, true, path);
});
