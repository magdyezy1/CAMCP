import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {assertDV360InventoryGroup} from '../dist/src/dv360-inventory-source-groups.js';
import {assertDV360ListWrite} from '../dist/src/dv360-list-writes.js';
import {assertDV360Sdf} from '../dist/src/dv360-sdf-downloads.js';
import {assertDV360AudienceEdit} from '../dist/src/dv360-audience-edits.js';
import {assertDV360Bidding} from '../dist/src/dv360-custom-bidding.js';
import {assertDV360AdGroup} from '../dist/src/dv360-demand-gen-ad-groups.js';
import {assertDV360Ad} from '../dist/src/dv360-demand-gen-ads.js';
import {assertDV360BiddingFile} from '../dist/src/dv360-custom-bidding-files.js';
import {assertDV360LineItemDuplicate} from '../dist/src/dv360-line-item-duplicate.js';
import {assertDV360AdAsset} from '../dist/src/dv360-ad-assets.js';
import {assertDV360Targeting} from '../dist/src/dv360-line-item-targeting.js';
import {assertDV360Advertiser} from '../dist/src/dv360-advertiser-settings.js';
import {validateDV360TargetingSearch} from '../dist/src/dv360-targeting-search.js';
import {assertCriteoCatalog} from '../dist/src/criteo-catalog-requests.js';
import {assertCriteoTargeting} from '../dist/src/criteo-targeting-writes.js';
import {assertCriteoOverride} from '../dist/src/criteo-budget-overrides.js';
import {assertCriteoPreferred} from '../dist/src/criteo-preferred-line-items.js';
import {assertCriteoLineItem} from '../dist/src/criteo-auction-line-items.js';
import {assertCriteoSegments} from '../dist/src/criteo-audience-segments.js';
import {assertCriteoCampaign} from '../dist/src/criteo-campaign-writes.js';
import {assertCriteoKeywords} from '../dist/src/criteo-line-item-bidding.js';
import {assertGtmWorkflow} from '../dist/src/gtm-workflow-writes.js';
import {assertGtmWorkspace} from '../dist/src/gtm-workspace-writes.js';
import {createConsentPlan, previewConsentPlan} from '../dist/src/gtm-consent-plans.js';
import {gtmDiagnostics} from '../dist/src/gtm-diagnostics.js';
import {assertAppleEntityWrite} from '../dist/src/apple-entity-writes.js';
import {validateApplePlan} from '../dist/src/apple-native.js';

// r25-violations-waves-3c: the DV360, Criteo, Tag Manager and Apple validators. Each answers every broken independent rule at once, each entry
// naming its field, and keeps the old first refusal as the envelope; a rule that reads what another refused does not run on it. Every test
// sends two or more independent violations, so the throw-first mutant of its site answers one.
const caught = fn => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  assert.fail('expected a refusal');
};
const caughtAsync = async fn => {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return assert.fail('expected a refusal');
};
const fieldsOf = e => e.details.violations.map(v => v.field);
const together = (e, code, expected, count, first) => {
  assertRefused(e, code);
  assert.ok(Array.isArray(e.details.violations), 'violations listed: ' + e.message);
  assert.equal(e.details.violations_count, e.details.violations.length);
  for (const f of expected) assert.ok(fieldsOf(e).includes(f), f + ' missing from ' + fieldsOf(e).join(', '));
  if (count !== undefined) assert.equal(e.details.violations_count, count, fieldsOf(e).join(', '));
  // The envelope is the first violation, as the old throw-first code gave it.
  if (first !== undefined) assert.equal(e.details.field, first, 'first refusal');
  assert.ok(e.details.violations.every(v => v.message && v.field !== undefined));
  return e;
};
const alone = (e, code, field) => {
  assertRefused(e, code);
  assert.equal(e.details.violations, undefined, 'one violation, not a list: ' + e.message);
  if (field !== undefined) assert.equal(e.details.field, field);
  return e;
};
// A lone refusal of a rule whose old throw carried no details answers exactly as it did: no field, no other detail (read at base 0ef3bd1b).
const bare = (e, code) => {
  alone(e, code);
  assert.equal(e.details.field, undefined);
  assert.deepEqual(e.details, {});
  return e;
};
const dv = (method, path, body, extra = {}) => ({
  gateway: 'dv360_native_action',
  method,
  path,
  accountId: '123',
  query: {},
  headers: {},
  body,
  ...extra,
});
const criteoPrefix = '/2026-07/retail-media';
const criteo = (method, path, body, extra = {}) => ({
  gateway: 'criteo_native_action',
  method,
  path: criteoPrefix + path,
  accountId: '123',
  query: {},
  headers: {},
  body,
  ...extra,
});
const gtm = (method, action, path, body, extra = {}) => ({
  gateway: 'gtm_native_action',
  origin: 'https://tagmanager.googleapis.com',
  method,
  action,
  path: '/tagmanager/v2/' + path,
  accountId: '1',
  query: {},
  headers: {},
  body,
  ...extra,
});
const apple = (method, action, path, body, extra = {}) => ({
  gateway: 'apple_ads_native_action',
  origin: 'https://api.ads.apple.com',
  method,
  action,
  path,
  accountId: '123',
  query: {},
  headers: {},
  body,
  ...extra,
});

// ---- DV360 ----

test('DV360 inventory source group: every rule of a create, and of a bulk edit, together; the account scope stands first and alone', () => {
  const create = (extra = {}) =>
    dv('POST', '/v4/inventorySourceGroups', {displayName: ' ', foo: 1}, {query: {advertiserId: '123'}, ...extra});
  together(
    caught(() => assertDV360InventoryGroup(create({headers: {a: '1'}}))),
    'INVALID_DV360_INVENTORY_GROUP',
    ['headers', 'body', 'displayName'],
    3,
    'headers',
  );
  const bulk = body =>
    dv('POST', '/v4/inventorySourceGroups/5/assignedInventorySources:bulkEdit', {advertiserId: '123', ...body});
  together(
    caught(() =>
      assertDV360InventoryGroup(
        bulk({createdAssignedInventorySources: [{inventorySourceId: 'x'}], deletedAssignedInventorySources: ['0']}),
      ),
    ),
    'INVALID_DV360_INVENTORY_GROUP',
    ['createdAssignedInventorySources[0]', 'deletedAssignedInventorySources[0]'],
    2,
    'createdAssignedInventorySources[0]',
  );
  // The repeat rule reads every element: it runs only when they all held.
  bare(
    caught(() =>
      assertDV360InventoryGroup(
        bulk({
          createdAssignedInventorySources: [{inventorySourceId: '1'}, {inventorySourceId: '1'}],
          deletedAssignedInventorySources: [],
        }),
      ),
    ),
    'INVALID_DV360_INVENTORY_GROUP',
  );
  assertRefused(
    caught(() => assertDV360InventoryGroup(create({headers: {a: '1'}, query: {advertiserId: '999'}}))),
    'ACCOUNT_SCOPE_MISMATCH',
    {status: 403},
  );
});

test('DV360 list writes: the query and the name together, every member of a bulk edit, the owner scope first and alone', () => {
  const channel = (body, extra = {}) => dv('POST', '/v4/advertisers/123/channels', body, extra);
  together(
    caught(() => assertDV360ListWrite(channel({displayName: ' '}, {query: {z: '1'}}))),
    'INVALID_VENDOR_BODY',
    ['query', 'displayName'],
    2,
    'query',
  );
  together(
    caught(() =>
      assertDV360ListWrite(
        dv('POST', '/v4/advertisers/123/channels/9/sites:bulkEdit', {
          advertiserId: '123',
          createdSites: [{urlOrAppId: 'bad site'}, {urlOrAppId: 'bad site two'}],
        }),
      ),
    ),
    'INVALID_VENDOR_BODY',
    // r25-error-paths: a nested lone refusal keeps its deepest field (it was the shallow createdSites[0]).
    ['createdSites[0].urlOrAppId', 'createdSites[1].urlOrAppId'],
    2,
    'createdSites[0].urlOrAppId',
  );
  assertRefused(
    caught(() => assertDV360ListWrite(channel({partnerId: '1', displayName: ' '}, {query: {z: '1'}}))),
    'ACCOUNT_SCOPE_MISMATCH',
  );
});

test('DV360 SDF download: every filter rule together; the filters rules read nothing a refused shape holds; the partner scope stands alone', () => {
  const sdf = (body, extra = {}) => dv('POST', '/v4/sdfdownloadtasks', {advertiserId: '123', ...body}, extra);
  together(
    caught(() =>
      assertDV360Sdf(
        sdf({
          version: 'v9',
          idFilter: {campaignIds: ['0']},
          inventorySourceFilter: {inventorySourceIds: 'x'},
        }),
      ),
    ),
    'INVALID_DV360_SDF_DOWNLOAD',
    ['version', 'filters', 'idFilter.campaignIds', 'inventorySourceFilter.inventorySourceIds'],
    4,
    'version',
  );
  // A filter that is no object has no fields to judge.
  bare(
    caught(() => assertDV360Sdf(sdf({version: 'SDF_VERSION_9', idFilter: 'x'}))),
    'INVALID_DV360_SDF_DOWNLOAD',
  );
  assertRefused(
    caught(() => assertDV360Sdf(sdf({partnerId: '1', version: 'v9'}, {query: {z: '1'}}))),
    'ACCOUNT_SCOPE_MISMATCH',
    {status: 403},
  );
});

test('DV360 audience edit: the headers, the name and the description together; the body waits for the mask', () => {
  const edit = (query, body, extra = {}) =>
    dv('PATCH', '/v4/firstPartyAndPartnerAudiences/55', body, {query: {advertiserId: '123', ...query}, ...extra});
  together(
    caught(() =>
      assertDV360AudienceEdit(
        edit({updateMask: 'displayName,description'}, {displayName: ' ', description: 5}, {headers: {a: '1'}}),
      ),
    ),
    'INVALID_DV360_AUDIENCE_EDIT',
    ['headers', 'displayName', 'description'],
    3,
    'headers',
  );
  bare(
    caught(() => assertDV360AudienceEdit(edit({updateMask: 'membershipDurationDays'}, {foo: 1}))),
    'INVALID_DV360_AUDIENCE_EDIT',
  );
  assertRefused(
    caught(() => assertDV360AudienceEdit(edit({updateMask: 'displayName', advertiserId: '9'}, {displayName: ' '}))),
    'ACCOUNT_SCOPE_MISMATCH',
    {status: 403},
  );
});

test('DV360 custom bidding: a create and a patch answer every field rule together', () => {
  together(
    caught(() =>
      assertDV360Bidding(
        dv('POST', '/v4/customBiddingAlgorithms', {
          advertiserId: '123',
          displayName: ' ',
          customBiddingAlgorithmType: 'X',
          entityStatus: 'Y',
        }),
      ),
    ),
    'INVALID_DV360_CUSTOM_BIDDING',
    ['displayName', 'customBiddingAlgorithmType', 'entityStatus'],
    3,
    'displayName',
  );
  together(
    caught(() =>
      assertDV360Bidding(
        dv(
          'PATCH',
          '/v4/customBiddingAlgorithms/7',
          {advertiserId: '123', displayName: ' ', entityStatus: 'Y'},
          {query: {updateMask: 'displayName,entityStatus'}},
        ),
      ),
    ),
    'INVALID_DV360_CUSTOM_BIDDING',
    ['displayName', 'entityStatus'],
    2,
    'displayName',
  );
});

test('DV360 Demand Gen ad group: the field rules together after the model, and the product feed rules together', () => {
  const group = extra => ({
    lineItemId: '1',
    adGroupFormat: 'AD_GROUP_FORMAT_DEMAND_GEN',
    displayName: 'g',
    entityStatus: 'ENTITY_STATUS_PAUSED',
    adGroupInventoryControl: {adGroupInventoryStrategy: 'AD_GROUP_INVENTORY_STRATEGY_ALL_GOOGLE_INVENTORY'},
    ...extra,
  });
  together(
    caught(() =>
      assertDV360AdGroup(
        dv('POST', '/v4/advertisers/123/adGroups', group({displayName: ' ', entityStatus: 'ENTITY_STATUS_ARCHIVED'})),
      ),
    ),
    'INVALID_DV360_AD_GROUP',
    ['displayName', 'entityStatus'],
    2,
    'displayName',
  );
  together(
    caught(() =>
      assertDV360AdGroup(
        dv(
          'POST',
          '/v4/advertisers/123/adGroups',
          group({
            productFeedData: {
              productMatchType: 'PRODUCT_MATCH_TYPE_CUSTOM_LABEL',
              productMatchDimensions: [{productOfferId: 'a'}, {productOfferId: 'a'}],
            },
          }),
        ),
      ),
    ),
    'INVALID_DV360_AD_GROUP',
    ['productFeedData.productMatchType', 'productFeedData.productMatchDimensions'],
    2,
    'productFeedData.productMatchType',
  );
});

test('DV360 Demand Gen ad: the ad group, the type, the name and the status together', () => {
  together(
    caught(() =>
      assertDV360Ad(
        dv('POST', '/v4/advertisers/123/adGroupAds', {
          adGroupId: '0',
          displayName: ' ',
          entityStatus: 'ENTITY_STATUS_ARCHIVED',
        }),
      ),
    ),
    'INVALID_DV360_AD',
    ['adGroupId', 'displayName', 'entityStatus'],
  );
});

test('DV360 custom bidding file: the headers and the reference together', () => {
  together(
    caught(() =>
      assertDV360BiddingFile(
        dv(
          'POST',
          '/v4/customBiddingAlgorithms/9/scripts',
          {script: {resourceName: 'bad'}},
          {query: {advertiserId: '123'}, headers: {a: '1'}},
        ),
      ),
    ),
    'INVALID_DV360_CUSTOM_BIDDING_FILE',
    ['headers', 'script.resourceName'],
    2,
    'headers',
  );
});

test('DV360 line item duplicate: the query, the fields, the name and the declaration together', () => {
  together(
    caught(() =>
      assertDV360LineItemDuplicate(
        dv(
          'POST',
          '/v4/advertisers/123/lineItems/9:duplicate',
          {targetDisplayName: ' ', containsEuPoliticalAds: 'x', extra: 1},
          {query: {z: '1'}},
        ),
      ),
    ),
    'INVALID_DV360_LINE_ITEM_DUPLICATE',
    ['query', 'body', 'targetDisplayName', 'containsEuPoliticalAds'],
    4,
    'query',
  );
});

test('DV360 ad assets: every asset is judged, and a repeated video is counted once it is valid', () => {
  const video = 'abcdefghijk';
  together(
    caught(() =>
      assertDV360AdAsset(
        dv('POST', '/v4/advertisers/123/adAssets:bulkCreate', {
          adAssets: [
            {adAssetType: 'AD_ASSET_TYPE_YOUTUBE_VIDEO', youtubeVideoAsset: {youtubeVideoId: 'bad'}},
            {adAssetType: 'AD_ASSET_TYPE_YOUTUBE_VIDEO', youtubeVideoAsset: {youtubeVideoId: video}},
            {adAssetType: 'AD_ASSET_TYPE_YOUTUBE_VIDEO', youtubeVideoAsset: {youtubeVideoId: video}},
          ],
        }),
      ),
    ),
    'INVALID_DV360_AD_ASSET',
    ['adAssets[0].youtubeVideoAsset', 'adAssets[2].youtubeVideoAsset'],
    2,
    'adAssets[0].youtubeVideoAsset',
  );
});

test('DV360 targeting: a bulk edit answers its lists together, and one option answers every field rule together', () => {
  const bulk = body => dv('POST', '/v4/advertisers/123/lineItems:bulkEditAssignedTargetingOptions', body);
  together(
    caught(() =>
      assertDV360Targeting(
        bulk({
          lineItemIds: ['0'],
          deleteRequests: [{targetingType: 'TARGETING_TYPE_AGE_RANGE', assignedTargetingOptionIds: []}],
          createRequests: [
            {targetingType: 'TARGETING_TYPE_URL', assignedTargetingOptions: [{urlDetails: {url: 'a b'}}]},
          ],
        }),
      ),
    ),
    'INVALID_DV360_TARGETING',
    ['lineItemIds', 'deleteRequests'],
  );
  // One option: both app fields are broken, each named by its own path.
  together(
    caught(() =>
      assertDV360Targeting(
        dv('POST', '/v4/advertisers/123/lineItems/9/targetingTypes/TARGETING_TYPE_APP/assignedTargetingOptions', {
          appDetails: {appId: 'a b'},
        }),
      ),
    ),
    'INVALID_DV360_TARGETING',
    ['body.appDetails.appId', 'body.appDetails.appPlatform'],
    2,
    'body.appDetails.appId',
  );
});

test('DV360 advertiser settings: every field rule together; the body waits for the mask', () => {
  const patch = (mask, body, extra = {}) =>
    dv('PATCH', '/v4/advertisers/123', body, {query: {updateMask: mask}, ...extra});
  together(
    caught(() =>
      assertDV360Advertiser(
        patch('displayName,entityStatus,containsEuPoliticalAds', {
          displayName: ' ',
          entityStatus: 'ENTITY_STATUS_DELETED',
          containsEuPoliticalAds: 'X',
        }),
      ),
    ),
    'INVALID_DV360_ADVERTISER_SETTING',
    ['displayName', 'entityStatus', 'containsEuPoliticalAds'],
    3,
    'displayName',
  );
  bare(
    caught(() => assertDV360Advertiser(patch('billing', {foo: 1}))),
    'INVALID_DV360_ADVERTISER_SETTING',
  );
});

test('DV360 targeting search: the query, the terms and the paging together; the advertiser scope first and alone', () => {
  const search = (body, extra = {}) =>
    dv('POST', '/v4/targetingTypes/TARGETING_TYPE_POI/targetingOptions:search', {advertiserId: '123', ...body}, extra);
  together(
    caught(() =>
      validateDV360TargetingSearch(
        search({poiSearchTerms: {poiQuery: ' '}, pageSize: 500, pageToken: 'x'.repeat(5000)}, {query: {z: '1'}}),
      ),
    ),
    'INVALID_DV360_SEARCH',
    ['query', 'poiSearchTerms.poiQuery', 'pageSize', 'pageToken'],
    4,
    'query',
  );
  assertRefused(
    caught(() =>
      validateDV360TargetingSearch(search({advertiserId: '9', poiSearchTerms: {poiQuery: ' '}}, {query: {z: 1}})),
    ),
    'ACCOUNT_SCOPE_MISMATCH',
    {status: 403},
  );
});

// ---- Criteo ----

test('Criteo catalog request: the overrides, the format and the filter together', () => {
  together(
    caught(() =>
      assertCriteoCatalog(
        criteo(
          'POST',
          '/accounts/123/catalogs',
          {data: {type: 'CatalogRequest', attributes: {format: 'xml', brandIdFilter: ['0']}}},
          {headers: {a: '1'}},
        ),
      ),
    ),
    'INVALID_CRITEO_CATALOG_REQUEST',
    ['query', 'format', 'brandIdFilter'],
    3,
    'query',
  );
});

test('Criteo targeting: the type, the scope and the list together', () => {
  together(
    caught(() =>
      assertCriteoTargeting(
        criteo('PUT', '/preferred-line-items/7/targeting/stores', {
          data: {type: '', attributes: {storeIds: 'x', scope: 'bad'}},
        }),
      ),
    ),
    'CRITEO_TARGETING_INVALID',
    ['data.type', 'data.attributes.scope', 'data.attributes.storeIds'],
    3,
    'data.type',
  );
});

test('Criteo budget overrides: the type, the field, the lists and a list entry together', () => {
  together(
    caught(() =>
      assertCriteoOverride(
        criteo('PUT', '/campaigns/5/campaign-budget-overrides', {
          data: {
            type: 3,
            attributes: {
              extra: 1,
              dailyBudgetOverrides: 'x',
              monthlyBudgetOverrides: [{startMonth: 'bad', duration: '1M', maxMonthlySpend: 1}],
            },
          },
        }),
      ),
    ),
    'INVALID_CRITEO_BUDGET_OVERRIDE',
    ['data.type', 'data.attributes', 'monthlyBudgetOverrides'],
    4,
    'data.type',
  );
});

test('Criteo preferred line item: the wrapper, every field and the page together; the page lists wait for their type', () => {
  together(
    caught(() =>
      assertCriteoPreferred(
        criteo('POST', '/campaigns/5/preferred-line-items', {
          data: {
            type: 'Wrong',
            attributes: {
              name: ' ',
              startDate: 'x',
              endDate: 'y',
              pacing: 'z',
              budget: -1,
              targetRetailerId: '1',
              page: {pageType: 'search', categories: [{categoryId: 'a'}]},
            },
          },
        }),
      ),
    ),
    'INVALID_CRITEO_PREFERRED_LINE_ITEM',
    // r25-error-paths: the page's own refusal names its deepest field (it was `page`).
    ['data.type', 'name', 'startDate', 'budget', 'pacing', 'page.categories'],
    6,
    'data.type',
  );
});

test('Criteo auction line item: the name, the dates, the pacing, the strategy and the bid together', () => {
  together(
    caught(() =>
      assertCriteoLineItem(
        criteo(
          'POST',
          '/campaigns/5/auction-line-items',
          {
            data: {
              type: 'SponsoredProductsLineItem',
              attributes: {
                name: 'x',
                startDate: '2030-01-01',
                endDate: null,
                budget: -1,
                monthlyPacing: null,
                dailyPacing: null,
                isAutoDailyPacing: true,
                bidStrategy: 'manual',
                optimizationStrategy: 'nope',
                targetBid: null,
                maxBid: null,
                flightSchedule: null,
                targetRetailerId: '1',
              },
            },
          },
          {action: 'criteo_line_item_ops/CREATE_AUCTION_LINE_ITEM'},
        ),
      ),
    ),
    'INVALID_CRITEO_LINE_ITEM',
    ['name', 'startDate', 'budget', 'isAutoDailyPacing', 'optimizationStrategy', 'targetBid'],
    6,
    'name',
  );
});

test('Criteo audience segments: every entry and every field of an entry together', () => {
  together(
    caught(() =>
      assertCriteoSegments(
        criteo('POST', '/accounts/123/audience-segments/create', {
          data: [
            {
              type: 'x',
              attributes: {name: ' ', retailerId: 'bad', events: {shopperActivity: 'Nope', lookbackDays: 'Last7Days'}},
            },
            5,
          ],
        }),
      ),
    ),
    'INVALID_CRITEO_AUDIENCE_SEGMENT',
    [
      'data[0].attributes.name',
      'data[0].attributes.retailerId',
      'data[0].attributes.events.shopperActivity',
      'data[1]',
    ],
    4,
    'data[0].attributes.name',
  );
});

test('Criteo campaign: the wrapper, the limits, the dates, the attribution and the creation type together', () => {
  together(
    caught(() =>
      assertCriteoCampaign(
        criteo(
          'POST',
          '/accounts/123/campaigns',
          {
            data: {
              type: 'Wrong',
              attributes: {
                name: 'n',
                budget: 1,
                dailyPacing: 1,
                monthlyPacing: 1,
                isAutoDailyPacing: true,
                startDate: 'bad',
                endDate: 'bad',
                clickAttributionWindow: '1D',
                viewAttributionWindow: 'none',
                clickAttributionScope: 'sameSku',
                viewAttributionScope: 'sameSku',
                companyName: null,
                onBehalfCompanyName: 5,
                type: 'draft',
                drawableBalanceIds: ['1'],
              },
            },
          },
          {action: 'criteo_campaign_ops/CREATE_CAMPAIGNS_BY_ACCOUNT_ID'},
        ),
      ),
    ),
    'CRITEO_CAMPAIGN_INVALID',
    ['data.type', 'name', 'startDate', 'clickAttributionWindow', 'onBehalfCompanyName', 'data.attributes.type'],
    6,
    'data.type',
  );
});

test('Criteo keywords: the envelope answers the account, the id and the type together', () => {
  together(
    caught(() =>
      assertCriteoKeywords(
        criteo(
          'POST',
          '/line-items/7/keywords/add-remove',
          {data: {id: '8', type: 'Wrong', attributes: {keywords: []}}},
          {action: 'criteo_catalog_ops/ADD_REMOVE_KEYWORDS', headers: {a: '1'}},
        ),
      ),
    ),
    'INVALID_CRITEO_KEYWORDS',
    ['request', 'data.id', 'data.type'],
    3,
    'request',
  );
});

// ---- Tag Manager ----

test('Tag Manager workflow: the query, the fingerprint, the fields and the name together; the binding stands first and alone', () => {
  const account = (body, extra = {}) =>
    gtm('PUT', 'tagmanager/UPDATE_ACCOUNT', 'accounts/1', body, {query: {z: '1', fingerprint: ''}, ...extra});
  together(
    caught(() => assertGtmWorkflow(account({name: ' ', shareData: 'x', bogus: 1}))),
    'INVALID_GTM_REQUEST',
    ['query', 'fingerprint', 'body', 'name'],
    4,
    'query',
  );
  assertRefused(
    caught(() => assertGtmWorkflow(account({accountId: '999', name: 'n', shareData: true}))),
    'ACCOUNT_SCOPE_MISMATCH',
  );
});

test('Tag Manager workspace: every change is read, then every change is judged', () => {
  together(
    caught(() =>
      assertGtmWorkspace(
        gtm('POST', 'tagmanager/BULK_UPDATE_WORKSPACE', 'accounts/1/containers/2/workspaces/3/bulk_update', {
          changes: [{tag: {tagId: '1', name: 't'}, changeStatus: 'bogus'}, {trigger: 5}],
        }),
      ),
    ),
    'INVALID_GTM_REQUEST',
    ['changes[1]', 'changes[0].changeStatus'],
    undefined,
    'changes[1]',
  );
});

test('Tag Manager consent preview selection: the requirements together, with the custom-type code kept', async () => {
  const store = {assertActorActive() {}};
  const preview = requirements =>
    previewConsentPlan(
      store,
      undefined,
      {role: 'admin'},
      {
        gateway: 'gtm_native_action',
        account_id: 'a1',
        connection_id: 'c1',
        requirements,
      },
    );
  const e = await caughtAsync(() =>
    preview({container_id: 'bad id', workspace_id: 'w', tag_ids: [], required_types: ['ad_storage']}),
  );
  together(e, 'INVALID_ARGUMENT', ['container_id', 'tag_ids'], 2, 'container_id');
  const mixed = await caughtAsync(() =>
    preview({
      container_id: 'bad id',
      workspace_id: 'w',
      tag_ids: ['t1'],
      required_types: ['analytic_storage'],
    }),
  );
  together(mixed, 'INVALID_ARGUMENT', ['container_id', 'custom_types_acknowledged'], 2, 'container_id');
  assert.equal(mixed.details.violations[1].code, 'CONSENT_CUSTOM_TYPES_UNACKNOWLEDGED');
});

test('Tag Manager diagnostics: the IDs and their hierarchy together, with the missing-parameter code kept', async () => {
  const e = await caughtAsync(() =>
    gtmDiagnostics(
      {assertActorActive() {}},
      undefined,
      undefined,
      undefined,
      'gtm_audit_ops',
      {account_id: 'a b', workspace_id: 5},
      {},
    ),
  );
  together(e, 'INVALID_ARGUMENT', ['account_id', 'workspace_id', 'container_id'], 3, 'account_id');
  assert.equal(e.details.violations[2].code, 'MISSING_PARAMETER');
});

test('review fixes: a refused input is never read by a dependent rule, and no element crashes a rule', async () => {
  // S1-2: a path segment that is no algorithm ID is refused alone; the reference is not compared with it.
  bare(
    caught(() =>
      assertDV360BiddingFile(
        dv(
          'POST',
          '/v4/customBiddingAlgorithms/(/scripts',
          {script: {resourceName: 'customBiddingAlgorithms/1/scriptRef/r'}},
          {query: {advertiserId: '123'}},
        ),
      ),
    ),
    'INVALID_DV360_CUSTOM_BIDDING_FILE',
  );
  // S1-3: a null product dimension is refused, not a crash; the query rule stays first.
  const group = {
    lineItemId: '1',
    adGroupFormat: 'AD_GROUP_FORMAT_DEMAND_GEN',
    displayName: 'g',
    entityStatus: 'ENTITY_STATUS_PAUSED',
    adGroupInventoryControl: {adGroupInventoryStrategy: 'AD_GROUP_INVENTORY_STRATEGY_ALL_GOOGLE_INVENTORY'},
  };
  const nullDim = caught(() =>
    assertDV360AdGroup(
      dv(
        'POST',
        '/v4/advertisers/123/adGroups',
        {
          ...group,
          productFeedData: {
            productMatchDimensions: [null, {productOfferId: 'a', customLabel: {key: 'CUSTOM_LABEL_KEY_0', value: 'v'}}],
          },
        },
        {query: {x: '1'}},
      ),
    ),
  );
  assertRefused(nullDim, 'INVALID_DV360_AD_GROUP');
  assert.equal(nullDim.details.field, 'query');
  // S2-5: two outer rules of the ad group (the query and the name) together.
  together(
    caught(() =>
      assertDV360AdGroup(dv('POST', '/v4/advertisers/123/adGroups', {...group, displayName: ' '}, {query: {z: '1'}})),
    ),
    'INVALID_DV360_AD_GROUP',
    ['query', 'displayName'],
    2,
    'query',
  );
  // S2-2: a masked field that was never sent is refused once, not judged again.
  bare(
    caught(() =>
      assertDV360Ad(
        dv('PATCH', '/v4/advertisers/123/adGroupAds/9', {displayName: 'x'}, {query: {updateMask: 'entityStatus'}}),
      ),
    ),
    'INVALID_DV360_AD',
  );
  // S1-4: a null grant is refused, not a crash; the query rule stays first.
  const grant = caught(() =>
    assertGtmWorkflow(
      gtm(
        'POST',
        'tagmanager/CREATE_USER_PERMISSION',
        'accounts/1/user_permissions',
        {
          emailAddress: 'a@b.co',
          accountAccess: {permission: 'user'},
          containerAccess: [null],
        },
        {query: {z: '1'}},
      ),
    ),
  );
  assertRefused(grant, 'INVALID_GTM_REQUEST');
  assert.equal(grant.details.field, 'query');
  // S2-3: a field the route refuses is refused once.
  bare(
    caught(() =>
      assertCriteoCatalog(criteo('POST', '/accounts/123/brand-catalog-export', {data: {attributes: {format: 'csv'}}})),
    ),
    'INVALID_CRITEO_CATALOG_REQUEST',
  );
  bare(
    caught(() =>
      assertGtmWorkflow(
        gtm(
          'POST',
          'tagmanager/SET_LATEST_CONTAINER_VERSION',
          'accounts/1/containers/2/versions/3:set_latest',
          undefined,
          {query: {fingerprint: ''}},
        ),
      ),
    ),
    'INVALID_GTM_REQUEST',
  );
  // S2-6: an omitted advertiser keeps its 400; a named foreign one answers 403.
  bare(
    caught(() => assertDV360InventoryGroup(dv('POST', '/v4/inventorySourceGroups', {displayName: 'g'}))),
    'INVALID_DV360_INVENTORY_GROUP',
  );
  // S2-5: an outer rule of the auction line item (the wrapper type) beside a rule of its attributes.
  const line = {
    name: 'x',
    startDate: '2030-01-01T00:00:00Z',
    endDate: null,
    budget: 10,
    monthlyPacing: null,
    dailyPacing: null,
    isAutoDailyPacing: false,
    bidStrategy: 'manual',
    optimizationStrategy: 'clicks',
    targetBid: 1,
    maxBid: null,
    flightSchedule: null,
    targetRetailerId: '1',
  };
  together(
    caught(() =>
      assertCriteoLineItem(
        criteo(
          'POST',
          '/campaigns/5/auction-line-items',
          {data: {type: 'Wrong', attributes: line}},
          {action: 'criteo_line_item_ops/CREATE_AUCTION_LINE_ITEM'},
        ),
      ),
    ),
    'INVALID_CRITEO_LINE_ITEM',
    ['data.type', 'data.attributes.name'],
    2,
    'data.type',
  );
  // S1-5: the live access check never stands ahead of the two preview rules.
  let reads = 0;
  const store = {
    assertActorActive() {},
    sessionIdentity: () => 'other',
    document: () => ({
      id: 'p1',
      user_id: 'u',
      actor_role: 'admin',
      session_id: null,
      preview_hash: 'h',
      binding: {scope: {gateway: 'gtm_native_action', account_id: 'a1', connection_id: 'c1'}},
    }),
    resolveConnection() {
      reads++;
      throw new Error('the access check must not run');
    },
  };
  const e = await caughtAsync(() =>
    createConsentPlan(
      store,
      undefined,
      {role: 'admin', userId: 'v', tenantId: 't'},
      {
        confirmed: true,
        preview_id: 'p1',
        preview_hash: 'x',
        requirements: {},
      },
    ),
  );
  together(e, 'CONSENT_PREVIEW_CHANGED', ['requirements', 'preview_hash'], 2, 'requirements');
  assert.equal(reads, 0);
});

// ---- Apple ----

test('Apple entity write: the query, the model, the parent, the status and the time together', () => {
  const e = caught(() =>
    assertAppleEntityWrite(
      apple(
        'POST',
        'apple_ads_v1_adgroup_create',
        '/v1/adgroups',
        {campaignId: 'x', status: 'RUNNING', startTime: 'bad', bogusField: 1},
        {query: {a: '1'}},
      ),
    ),
  );
  together(e, 'INVALID_APPLE_REQUEST', ['query', 'campaignId', 'status', 'startTime'], undefined, 'query');
  assert.equal(e.details.violations.find(v => v.field === 'status').code, 'PAUSED_CREATION_REQUIRED');
});

test('Apple report, query and search: every rule of each together; a dependent rule waits for its value', () => {
  const plan = (action, path, body, extra = {}) =>
    apple(body === undefined ? 'GET' : 'POST', action, path, body, extra);
  together(
    caught(() =>
      validateApplePlan(
        plan('apple_ads_v1_reports_apps_campaigns', '/v1/reports/apps/campaigns/query', {
          pagination: {offset: -1},
          timeRange: {start: '2026-02-30', end: 'x', timeZone: 'Z', granularity: 'YEARLY'},
          fields: [1],
        }),
      ),
    ),
    'INVALID_APPLE_REQUEST',
    ['pagination', 'timeRange.start', 'timeRange.end', 'timeRange.timeZone', 'timeRange.granularity', 'fields'],
    6,
    'pagination',
  );
  together(
    caught(() =>
      validateApplePlan(
        plan('apple_ads_v1_apps_search', '/v1/search/apps', undefined, {
          query: {query: ' ', limit: '0', offset: '-1', bogus: '1'},
        }),
      ),
    ),
    'INVALID_APPLE_REQUEST',
    ['query', 'query.query', 'query.limit', 'query.offset'],
    4,
    'query',
  );
  together(
    caught(() =>
      validateApplePlan(
        plan('apple_ads_v1_campaigns_query', '/v1/campaigns/query', {
          pagination: {offset: -1, bogus: 1},
          filters: [{field: 'x', operator: 'NOPE'}, 5],
          sorting: [{field: 'x', order: 'UP'}],
        }),
      ),
    ),
    'INVALID_APPLE_REQUEST',
    ['pagination', 'filters[0].operator', 'filters[1]', 'sorting[0].order'],
  );
});

// ---- A lone refusal answers exactly as the old throw did ----
// Each rule below threw through `invalid(message)` or `fail(code, message)` at base 0ef3bd1b: no field and no other detail. The set gives it a
// field of its own only when several rules break, so a request that breaks one rule answers as before.
test('a lone refusal of a rule that carried no details answers with none', () => {
  const apple1 = (action, path, body, extra) => apple(body === undefined ? 'GET' : 'POST', action, path, body, extra);
  const group = {
    lineItemId: '1',
    adGroupFormat: 'AD_GROUP_FORMAT_DEMAND_GEN',
    displayName: 'g',
    entityStatus: 'ENTITY_STATUS_PAUSED',
    adGroupInventoryControl: {adGroupInventoryStrategy: 'AD_GROUP_INVENTORY_STRATEGY_ALL_GOOGLE_INVENTORY'},
  };
  bare(
    caught(() =>
      assertDV360LineItemDuplicate(
        dv(
          'POST',
          '/v4/advertisers/123/lineItems/9:duplicate',
          {targetDisplayName: 'x', containsEuPoliticalAds: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING'},
          {query: {z: '1'}},
        ),
      ),
    ),
    'INVALID_DV360_LINE_ITEM_DUPLICATE',
  );
  bare(
    caught(() => assertDV360AdGroup(dv('POST', '/v4/advertisers/123/adGroups', group, {query: {z: '1'}}))),
    'INVALID_DV360_AD_GROUP',
  );
  bare(
    caught(() =>
      assertDV360BiddingFile(
        dv(
          'POST',
          '/v4/customBiddingAlgorithms/9/scripts',
          {script: {resourceName: 'customBiddingAlgorithms/9/scriptRef/r'}},
          {query: {advertiserId: '123'}, headers: {a: '1'}},
        ),
      ),
    ),
    'INVALID_DV360_CUSTOM_BIDDING_FILE',
  );
  bare(
    caught(() =>
      assertDV360Bidding(
        dv('POST', '/v4/customBiddingAlgorithms', {
          advertiserId: '123',
          displayName: ' ',
          customBiddingAlgorithmType: 'SCRIPT_BASED',
        }),
      ),
    ),
    'INVALID_DV360_CUSTOM_BIDDING',
  );
  bare(
    caught(() =>
      assertDV360ListWrite(dv('POST', '/v4/advertisers/123/channels', {displayName: 'x'}, {query: {z: '1'}})),
    ),
    'INVALID_VENDOR_BODY',
  );
  bare(
    caught(() =>
      assertCriteoCatalog(
        criteo(
          'POST',
          '/accounts/123/catalogs',
          {data: {type: 'CatalogRequest', attributes: {format: 'json-newline'}}},
          {headers: {a: '1'}},
        ),
      ),
    ),
    'INVALID_CRITEO_CATALOG_REQUEST',
  );
  bare(
    caught(() =>
      assertCriteoKeywords(
        criteo(
          'POST',
          '/line-items/7/keywords/add-remove',
          {data: {id: '7', type: 'RetailMediaKeywordAddRemove', attributes: {keywords: []}}},
          {action: 'criteo_catalog_ops/ADD_REMOVE_KEYWORDS', headers: {a: '1'}},
        ),
      ),
    ),
    'INVALID_CRITEO_KEYWORDS',
  );
  bare(
    caught(() =>
      assertGtmWorkflow(
        gtm('PUT', 'tagmanager/UPDATE_ACCOUNT', 'accounts/1', {name: 'n', shareData: true}, {query: {z: '1'}}),
      ),
    ),
    'INVALID_GTM_REQUEST',
  );
  bare(
    caught(() =>
      validateApplePlan(apple1('apple_ads_v1_apps_search', '/v1/search/apps', undefined, {query: {query: ' '}})),
    ),
    'INVALID_APPLE_REQUEST',
  );
  bare(
    caught(() =>
      validateApplePlan(apple1('apple_ads_v1_campaigns_query', '/v1/campaigns/query', {pagination: {offset: -1}})),
    ),
    'INVALID_APPLE_REQUEST',
  );
  bare(
    caught(() =>
      validateApplePlan(
        apple1('apple_ads_v1_reports_apps_campaigns', '/v1/reports/apps/campaigns/query', {
          timeRange: {start: '2026-01-01', end: '2026-01-02', granularity: 'YEARLY'},
        }),
      ),
    ),
    'INVALID_APPLE_REQUEST',
  );
});
