import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {googleImageUsageFixture} from './fixtures/google-image-usage-data.mjs';
import {assertBusinessLocationEdit} from '../dist/src/google-business-location-edits.js';
import {assertBusinessLodging} from '../dist/src/google-business-lodging.js';
import {assertKeywordPlanRecord} from '../dist/src/google-keyword-plan-writes.js';
import {assertGoogleAccess} from '../dist/src/google-user-access.js';
import {assertGoogleExperiments} from '../dist/src/google-experiments.js';
import {assertBusinessAccess} from '../dist/src/google-business-access.js';
import {assertPlaceAction} from '../dist/src/google-place-action-links.js';
import {assertAssetSetRecord} from '../dist/src/google-asset-set-writes.js';
import {assertGoogleSubscriptions} from '../dist/src/google-recommendation-subscriptions.js';
import {assertGoogleUploads} from '../dist/src/google-youtube-uploads.js';
import {assertGoogleAutoAssets} from '../dist/src/google-auto-assets.js';
import {assertBusinessAttribute} from '../dist/src/google-business-location-attributes.js';
import {assertGoogleApply} from '../dist/src/google-recommendation-apply.js';
import {assertGoogleShoppingTree, shoppingCreate, shoppingTree} from '../dist/src/google-shopping-tree.js';
import {assertBusinessNotification} from '../dist/src/google-business-notifications.js';
import {assertGoogleDismissal} from '../dist/src/google-recommendation-dismissal.js';
import {assertGoogleBrandGuidelines} from '../dist/src/google-pmax-brand-guidelines.js';
import {assertTree} from '../dist/src/google-tree.js';
import {validateGoogleGeneration} from '../dist/src/google-generation.js';
import {assertGoogleConfiguration} from '../dist/src/google-configuration-writes.js';
import {buildGooglePmaxRecipe} from '../dist/src/google-pmax-recipe.js';
import {buildGoogleSearchRecipe} from '../dist/src/google-search-recipes.js';
import {googleServingDiagnostics} from '../dist/src/google-serving-diagnostics.js';
import {googleChangeHistory} from '../dist/src/google-change-history.js';
import {syncBusinessConnection} from '../dist/src/google-business-sync.js';
import {assertGoogleAtomicBuild} from '../dist/src/google-atomic-builds.js';
import {assertGoogleLifecycleGoals} from '../dist/src/google-lifecycle-goals.js';
import {assertGooglePortfolio} from '../dist/src/google-portfolio-strategies.js';
import {assertGooglePreview} from '../dist/src/google-preview-writes.js';
import {violationSet} from '../dist/src/violation-set.js';

// r25-violations-waves-3a: the Google wave 3 sites answer every broken independent rule at once, each with its own field; a rule that reads
// another value does not run when that value was refused; the account scope stands first and is never collected; the envelope is the old
// first refusal. Every test sends two or more independent violations, so the throw-first mutant of its site answers one.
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
  assert.fail('expected a refusal');
};
const fieldsOf = e => e.details.violations.map(v => v.field);
const together = (e, code, expected, count) => {
  assertRefused(e, code);
  assert.ok(Array.isArray(e.details.violations), 'violations listed: ' + e.message);
  assert.equal(e.details.violations_count, e.details.violations.length);
  for (const f of expected) assert.ok(fieldsOf(e).includes(f), f + ' missing from ' + fieldsOf(e).join(', '));
  if (count !== undefined) assert.equal(e.details.violations_count, count, fieldsOf(e).join(', '));
  assert.ok(e.details.violations.every(v => v.message && v.field !== undefined));
  return e;
};
// `field` null: the old throw carried no details at all, so the lone refusal answers exactly that (loneAsOld), not even a field.
const alone = (e, code, field) => {
  assertRefused(e, code);
  assert.equal(e.details.violations, undefined, 'one violation, not a list: ' + e.message);
  if (field === null) assert.deepEqual(e.details, {});
  else if (field !== undefined) assert.equal(e.details.field, field);
  return e;
};
// The envelope is the first violation, as the throw-first code answered it.
const first = (e, field) => assert.equal(e.details.field, field);
const base = {query: {}, headers: {}};
const gads = (path, body, extra = {}) => ({
  ...base,
  gateway: 'google_ads_native_action',
  method: 'POST',
  path: '/v23/customers/123' + path,
  accountId: '123',
  body,
  ...extra,
});
const biz = (origin, method, action, path, accountId, body, query = {}) => ({
  ...base,
  gateway: 'google_business_native_action',
  origin,
  method,
  action,
  path,
  accountId,
  body,
  query,
});

test('Business Profile location edit: every field and period is judged; a refused mask skips the body check; scope stands first', () => {
  const infoOrigin = 'https://mybusinessbusinessinformation.googleapis.com';
  const edit = (body, query = {updateMask: 'websiteUri,labels'}) =>
    biz(infoOrigin, 'PATCH', 'gmb_location_ops/PATCH_LOCATION', '/v1/locations/123', 'locations/123', body, query);
  const e = together(
    caught(() => assertBusinessLocationEdit({...edit({websiteUri: 'not a url', labels: 'x'}), headers: {x: '1'}})),
    'INVALID_BUSINESS_LOCATION_EDIT',
    ['headers', 'websiteUri', 'labels'],
    3,
  );
  first(e, 'headers');
  const p = together(
    caught(() =>
      assertBusinessLocationEdit(edit({regularHours: {periods: [5, {openDay: 'X'}]}}, {updateMask: 'regularHours'})),
    ),
    'INVALID_BUSINESS_LOCATION_EDIT',
    ['regularHours.periods[0]', 'regularHours.periods[1]'],
    2,
  );
  first(p, 'regularHours.periods[0]');
  alone(
    caught(() => assertBusinessLocationEdit(edit({websiteUri: 'https://a.example/'}, {updateMask: 5}))),
    'INVALID_BUSINESS_LOCATION_EDIT',
    null,
  );
  assertRefused(
    caught(() => assertBusinessLocationEdit({...edit({labels: 'x'}), accountId: 'locations/999', headers: {x: '1'}})),
    'ACCOUNT_SCOPE_MISMATCH',
    {status: 403},
  );
});

test('Business Profile lodging: every mask path, list item and key is judged; an unresolved mask skips the walk', () => {
  const lodging = (body, updateMask) =>
    biz(
      'https://mybusinesslodging.googleapis.com',
      'PATCH',
      'gmb_lodging_ops/UPDATE_LODGING',
      '/v1/locations/123/lodging',
      'locations/123',
      {metadata: {updateTime: '2026-01-01T00:00:00Z'}, ...body},
      {updateMask},
    );
  const e = together(
    caught(() =>
      assertBusinessLodging(
        lodging(
          {name: 'wrong', families: {kidsFriendly: 'yes'}, policies: {maxChildAge: 'x'}},
          'families.kidsFriendly,policies.maxChildAge',
        ),
      ),
    ),
    'INVALID_BUSINESS_LODGING_EDIT',
    ['name', 'families.kidsFriendly', 'policies.maxChildAge'],
    3,
  );
  first(e, 'name');
  // The list: each item and each key of an item is its own rule (the nested check).
  together(
    caught(() => assertBusinessLodging(lodging({guestUnits: [{codes: ['a'], label: 'l', foo: 1}, 5]}, 'guestUnits'))),
    'INVALID_BUSINESS_LODGING_EDIT',
    ['guestUnits[0].foo', 'guestUnits[1]'],
    2,
  );
  alone(
    caught(() => assertBusinessLodging(lodging({bogus: 1}, 'bogus'))),
    'INVALID_BUSINESS_LODGING_EDIT',
    null,
  );
});

test('Google keyword plan record: every field is judged; duplicate targets are judged only when each target held', () => {
  const e = together(
    caught(() =>
      assertKeywordPlanRecord(
        'keywordPlanCampaigns',
        {
          cpcBidMicros: 'x',
          keywordPlanNetwork: 'BAD',
          geoTargets: [{geoTargetConstant: 'bad'}, 5],
          languageConstants: ['x', 'y'],
        },
        false,
      ),
    ),
    'INVALID_CONFIGURATION_MUTATION',
    ['cpcBidMicros', 'keywordPlanNetwork', 'geoTargets[0]', 'geoTargets[1]', 'languageConstants'],
    5,
  );
  first(e, 'cpcBidMicros');
  const pair = [{geoTargetConstant: 'bad'}, {geoTargetConstant: 'bad'}];
  together(
    caught(() => assertKeywordPlanRecord('keywordPlanCampaigns', {geoTargets: pair}, false)),
    'INVALID_CONFIGURATION_MUTATION',
    ['geoTargets[0]', 'geoTargets[1]'],
    2,
  );
  const twice = [{geoTargetConstant: 'geoTargetConstants/1'}, {geoTargetConstant: 'geoTargetConstants/1'}];
  alone(
    caught(() => assertKeywordPlanRecord('keywordPlanCampaigns', {geoTargets: twice}, false)),
    'INVALID_CONFIGURATION_MUTATION',
    null,
  );
  alone(
    caught(() => assertKeywordPlanRecord('keywordPlans', {forecastPeriod: 5}, false)),
    'INVALID_CONFIGURATION_MUTATION',
    null,
  );
});

test('Google user access: the route, the legacy action and every field are judged; a missing operation stops the rest', () => {
  const access = (operation, extra = {}) =>
    gads('/customerUserAccesses:mutate', {operation}, {action: 'UPDATE_CUSTOMER_USER_ACCESS', ...extra});
  const e = together(
    caught(() =>
      assertGoogleAccess(
        access({update: {resourceName: 'bad', accessRole: 'BOSS'}, updateMask: 'x'}, {query: {x: '1'}}),
      ),
    ),
    'INVALID_GOOGLE_ACCESS',
    ['path', 'operation.update.resourceName', 'operation.updateMask', 'operation.update.accessRole'],
    4,
  );
  first(e, 'path');
  alone(
    caught(() => assertGoogleAccess(access(undefined))),
    'INVALID_GOOGLE_ACCESS',
    null,
  );
});

test('Google experiments: every operation field, the action and the envelope are judged; a lifecycle call judges its body', () => {
  const exp = (body, extra = {}) => gads('/experiments:mutate', body, {action: 'CREATE_EXPERIMENT', ...extra});
  const e = together(
    caught(() =>
      assertGoogleExperiments(
        exp({
          operations: [{create: {name: '', type: 'BAD', suffix: 's', status: 'SETUP'}}],
          partialFailure: true,
        }),
      ),
    ),
    'INVALID_GOOGLE_EXPERIMENT',
    ['partialFailure', 'operations[0].create.name', 'operations[0].create.type'],
    3,
  );
  first(e, 'partialFailure');
  together(
    caught(() => assertGoogleExperiments(exp({operations: [5, {create: {}}]}))),
    'INVALID_GOOGLE_EXPERIMENT',
    ['operations[0]', 'operations[1].create.name'],
  );
  const life = caught(() =>
    assertGoogleExperiments(
      gads('/experiments/5:scheduleExperiment', {validateOnly: true, extra: 1}, {action: 'SCHEDULE_EXPERIMENT'}),
    ),
  );
  together(life, 'INVALID_GOOGLE_EXPERIMENT', ['validateOnly', 'body'], 2);
});

test('Business Profile access: every field is judged; the role list is judged after the transfer rule held', () => {
  const accountOrigin = 'https://mybusinessaccountmanagement.googleapis.com';
  const create = (body, extra = {}) => ({
    ...biz(accountOrigin, 'POST', 'gmb_account_ops/CREATE_ACCOUNT_ADMIN', '/v1/accounts/123/admins', '123', body),
    ...extra,
  });
  const e = together(
    caught(() =>
      assertBusinessAccess(create({admin: 'bad', account: 'x', role: 'PRIMARY_OWNER'}, {headers: {h: '1'}})),
    ),
    'INVALID_BUSINESS_ACCESS',
    ['headers', 'admin', 'account', 'role'],
    5,
  );
  first(e, 'headers');
  alone(
    caught(() => assertBusinessAccess(create({admin: 'a@b.example', role: 'PRIMARY_OWNER'}))),
    'INVALID_BUSINESS_ACCESS',
    null,
  );
});

test('Business Profile place action: the query, the destination, the type and the flag are judged at once', () => {
  const link = (body, extra = {}) => ({
    ...biz(
      'https://mybusinessplaceactions.googleapis.com',
      'POST',
      'gmb_engagement_ops/CREATE_PLACE_ACTION_LINK',
      '/v1/locations/123/placeActionLinks',
      'locations/123',
      body,
    ),
    ...extra,
  });
  const e = together(
    caught(() =>
      assertPlaceAction(link({uri: 'not a url', placeActionType: 'NOPE', isPreferred: 'y'}, {headers: {h: '1'}})),
    ),
    'INVALID_PLACE_ACTION',
    ['query', 'uri', 'placeActionType', 'isPreferred'],
    4,
  );
  first(e, 'query');
});

test('Google asset set: the merchant feed fields are judged at once; the required merchantId waits for the merchantId rule', () => {
  const e = together(
    caught(() =>
      assertAssetSetRecord(
        {type: 'MERCHANT_CENTER_FEED', merchantCenterFeed: {merchantId: 'x', feedLabel: 'bad label!'}},
        true,
      ),
    ),
    'INVALID_CONFIGURATION_MUTATION',
    ['merchantCenterFeed.merchantId', 'merchantCenterFeed.feedLabel'],
    2,
  );
  first(e, 'merchantCenterFeed.merchantId');
  alone(
    caught(() => assertAssetSetRecord({type: 'MERCHANT_CENTER_FEED', merchantCenterFeed: {feedLabel: 'OK'}}, true)),
    'INVALID_CONFIGURATION_MUTATION',
    null,
  );
});

test('Google recommendation subscriptions: the envelope, each operation field and a repeated type are judged', () => {
  const subs = body =>
    gads('/recommendationSubscriptions:mutateRecommendationSubscription', body, {action: 'google_ads_v23_x'});
  const e = together(
    caught(() =>
      assertGoogleSubscriptions(
        subs({
          operations: [
            {create: {type: 'lower', status: 'NOPE'}},
            {create: {type: 'KEYWORD', status: 'ENABLED'}},
            {create: {type: 'KEYWORD', status: 'ENABLED'}},
          ],
          partialFailure: true,
        }),
      ),
    ),
    'INVALID_GOOGLE_RECOMMENDATION_SUBSCRIPTION',
    ['partialFailure', 'operations[0].create.type', 'operations[0].create.status', 'operations[2]'],
    4,
  );
  first(e, 'partialFailure');
});

test('Google YouTube uploads: the mask, the upload object and the privacy are judged; a removal list is judged after its shape', () => {
  const upd = body => gads('/youTubeVideoUploads:update', body);
  const e = together(
    caught(() =>
      assertGoogleUploads(upd({youTubeVideoUpload: {resourceName: 'x', videoPrivacy: 'BAD'}, updateMask: 'wrong'})),
    ),
    'INVALID_GOOGLE_YOUTUBE_UPLOAD',
    ['body', 'youTubeVideoUpload', 'youTubeVideoUpload.videoPrivacy'],
    3,
  );
  first(e, 'body');
  alone(
    caught(() => assertGoogleUploads(gads('/youTubeVideoUploads:remove', {resourceNames: 'x'}))),
    'INVALID_GOOGLE_YOUTUBE_UPLOAD',
    null,
  );
});

test('Google automatic assets: the query and each entry are judged; the repeat rule waits for the entries', () => {
  const ad = (entries, extra = {}) =>
    gads('/adGroupAds/5~6:removeAutomaticallyCreatedAssets', {assetsWithFieldType: entries}, extra);
  const e = together(
    caught(() => assertGoogleAutoAssets(ad([{asset: 'x', assetFieldType: 'HEADLINE'}, 5], {query: {a: '1'}}))),
    'INVALID_GOOGLE_AUTO_ASSET_REMOVAL',
    ['request', 'assetsWithFieldType[0]', 'assetsWithFieldType[1]'],
    3,
  );
  first(e, 'request');
  const same = {asset: 'customers/123/assets/9', assetFieldType: 'HEADLINE'};
  alone(
    caught(() => assertGoogleAutoAssets(ad([same, same]))),
    'INVALID_GOOGLE_AUTO_ASSET_REMOVAL',
    null,
  );
});

test('Business Profile attributes: each attribute is judged for the mask, its value shape and its name', () => {
  const attrs = list =>
    biz(
      'https://mybusinessbusinessinformation.googleapis.com',
      'PATCH',
      'gmb_location_ops/UPDATE_LOCATION_ATTRIBUTES',
      '/v1/locations/123/attributes',
      'locations/123',
      {name: 'locations/123/attributes', attributes: list},
      {attributeMask: 'attributes/a'},
    );
  const e = together(
    caught(() => assertBusinessAttribute(attrs([{name: 'attributes/b', values: [1, 2]}, 5]))),
    'INVALID_BUSINESS_LOCATION_ATTRIBUTE',
    ['attributes[0]', 'attributes[0].values', 'attributes[1]'],
    3,
  );
  first(e, 'attributes[0]');
});

test('Google recommendation apply: the envelope and every operation field are judged at once', () => {
  const apply = body => gads('/recommendations:apply', body, {action: 'APPLY_RECOMMENDATION'});
  const e = together(
    caught(() =>
      assertGoogleApply(
        apply({
          operations: [{resourceName: 'x', keyword: {matchType: 'X', adGroup: 'y'}, campaignBudget: {}}],
          partialFailure: true,
        }),
      ),
    ),
    'INVALID_GOOGLE_RECOMMENDATION_APPLY',
    ['partialFailure', 'operations[0].resourceName', 'operations[0]', 'operations[0].keyword'],
  );
  first(e, 'partialFailure');
  assert.ok(fieldsOf(e).includes('operations[0].campaignBudget'));
});

test('Google Standard Shopping tree review: the query, each operation shape and each create field are judged at once', () => {
  const request = (operations, extra = {}) => gads('/adGroupCriteria:mutate', {operations}, extra);
  const create = {adGroup: 'customers/123/adGroups/5', listingGroup: {type: 'BOGUS'}};
  const e = together(
    caught(() => assertGoogleShoppingTree(request([{create}, 5], {query: {a: '1'}}))),
    'INVALID_SHOPPING_LISTING_GROUP',
    ['query', 'operations[1]', 'operations[0].create.listingGroup.type'],
    3,
  );
  first(e, 'query');
  // The create of one operation: two independent fields, then the same create without a set (a build) refuses the first only.
  const set = violationSet('INVALID_SHOPPING_LISTING_GROUP');
  shoppingCreate('123', {adGroup: 'bad', listingGroup: {type: 'BOGUS'}, negative: 'x'}, 'operations[0]', 0, false, set);
  assert.deepEqual(
    set.found.map(v => v.field),
    ['operations[0].create.adGroup', 'operations[0].create.listingGroup.type', 'operations[0].create.negative'],
  );
  const lone = caught(() => shoppingCreate('123', {adGroup: 'bad', listingGroup: {type: 'BOGUS'}}, 'operations[0]', 0));
  alone(lone, 'INVALID_SHOPPING_LISTING_GROUP', 'operations[0].create.adGroup');
});

test('Business Profile notifications: the mask, the topic and the types are judged; the disable rule waits for both', () => {
  const note = (body, updateMask) =>
    biz(
      'https://mybusinessnotifications.googleapis.com',
      'PATCH',
      'gmb_notification_ops/UPDATE_NOTIFICATION_SETTING',
      '/v1/accounts/123/notificationSetting',
      '123',
      {name: 'accounts/123/notificationSetting', ...body},
      {updateMask},
    );
  const e = together(
    caught(() => assertBusinessNotification(note({pubsubTopic: 'bad', notificationTypes: ['NOPE']}, 'pubsubTopic'))),
    'INVALID_BUSINESS_NOTIFICATION',
    ['updateMask', 'pubsubTopic', 'notificationTypes'],
    3,
  );
  first(e, 'updateMask');
});

test('Google recommendation dismissal: partialFailure does not stop the walk; each operation is judged', () => {
  const dismiss = body => ({...gads('/recommendations:dismiss', body)});
  const e = together(
    caught(() =>
      assertGoogleDismissal(
        dismiss({operations: [{resourceName: 'x'}, {resourceName: 'y', extra: 1}], partialFailure: true}),
      ),
    ),
    'INVALID_RECOMMENDATION_DISMISSAL',
    ['partialFailure', 'operations[0].resourceName', 'operations[1]', 'operations[1].resourceName'],
    4,
  );
  first(e, 'partialFailure');
});

test('Google brand guidelines: the campaign, the brand assets and the colors are judged at once', () => {
  const e = together(
    caught(() =>
      assertGoogleBrandGuidelines(
        gads('/campaigns:enablePMaxBrandGuidelines', {
          operations: [{campaign: 'x', autoPopulateBrandAssets: true, brandAssets: {}, mainColor: '#ffffff'}],
        }),
      ),
    ),
    'INVALID_BRAND_GUIDELINES',
    ['operations[0].campaign', 'operations[0].brandAssets', 'operations[0]'],
    3,
  );
  first(e, 'operations[0].campaign');
});

test('Google tree rules: every node is judged; the path rules wait for the node rules', () => {
  const node = (name, type, parent, caseValue) => ({name, type, parent, caseValue, negative: false});
  const tree = new Map(
    [
      node('r', 'SUBDIVISION', undefined, undefined),
      node('a', 'UNIT', 'r', {productBrand: {value: 'x'}}),
      node('b', 'UNIT', 'a', {productBrand: {value: 'y'}}),
    ].map(n => [n.name, n]),
  );
  const e = together(
    caught(() => assertTree(shoppingTree, tree)),
    'INVALID_SHOPPING_LISTING_GROUP',
    [],
    2,
  );
  assert.deepEqual(e.details.violations.map(v => v.rule).sort(), ['subdivision_children', 'unit_children']);
});

test('Google generation: the inputs of a text request are judged at once; the scope of a context stands first', () => {
  const text = (body, extra = {}) => gads('/assetGenerations:generateText', body, extra);
  const e = together(
    caught(() =>
      validateGoogleGeneration(text({advertisingChannelType: 'BAD', assetFieldTypes: ['X'], freeformPrompt: 5})),
    ),
    'INVALID_VENDOR_BODY',
    ['advertisingChannelType', 'assetFieldTypes', 'finalUrl', 'freeformPrompt'],
  );
  assert.ok(e.details.violations_count >= 4);
  assertRefused(
    caught(() =>
      validateGoogleGeneration(
        text(
          {existingGenerationContext: {existingAssetGroup: 'customers/999/assetGroups/1'}, assetFieldTypes: ['X']},
          {
            query: {x: '1'},
          },
        ),
      ),
    ),
    'ACCOUNT_SCOPE_MISMATCH',
    {status: 403},
  );
});

test('Google configuration records: the fields of a label are judged at once', () => {
  const e = together(
    caught(() =>
      assertGoogleConfiguration(
        gads(
          '/labels:mutate',
          {operations: [{create: {name: '', textLabel: {backgroundColor: 'red', description: 5}}}]},
          {action: 'CREATE_LABEL'},
        ),
      ),
    ),
    'INVALID_CONFIGURATION_MUTATION',
    ['name', 'textLabel.backgroundColor', 'textLabel.description'],
    3,
  );
  first(e, 'name');
  // S1-2: the asset-set variant refusal is a code of the contract; a bad name before it keeps the old first refusal.
  const variant = caught(() =>
    assertGoogleConfiguration(
      gads(
        '/assetSets:mutate',
        {operations: [{create: {name: '', type: 'LOCATION_SYNC'}}]},
        {action: 'CREATE_ASSET_SET'},
      ),
    ),
  );
  first(variant, 'name');
});

test('Google Performance Max recipe: every broken input of the brief is judged at once, with its own code', () => {
  const e = caught(() => buildGooglePmaxRecipe({account_id: 'abc', name: 'n'}));
  assert.ok(Array.isArray(e.details.violations), e.message);
  for (const f of ['account_id', 'business_name']) assert.ok(fieldsOf(e).includes(f), f + ' in ' + fieldsOf(e));
  first(e, 'account_id');
  assert.ok(
    e.details.violations.every(v => v.code),
    'mixed codes: every entry names one',
  );
});

test('S1-4 recipes: a brief with every list missing is refused by its fields, never read as undefined', () => {
  for (const build of [
    () => buildGooglePmaxRecipe({account_id: '1234567890', name: 'n'}),
    () => buildGoogleSearchRecipe('google_search', {account_id: '1234567890', name: 'n'}),
  ]) {
    const e = caught(build);
    assert.ok(!(e instanceof TypeError), String(e));
    assert.ok(e.code && Array.isArray(e.details.violations), e.message);
  }
});

test('Google Search recipe: the brief is judged at once, with its own codes', () => {
  const e = caught(() => buildGoogleSearchRecipe('google_search', {account_id: '1', name: 'n'}));
  assert.ok(Array.isArray(e.details.violations), e.message);
  assert.ok(e.details.violations_count >= 2);
});

test('Google serving diagnostics: the options, the gateway and the account are judged before any connection is read', async () => {
  const e = await caughtAsync(() =>
    googleServingDiagnostics(undefined, undefined, undefined, {
      options: {levels: ['x'], limit: 0},
      gateway: 'other',
      account_id: 5,
    }),
  );
  together(e, 'INVALID_ARGUMENT', ['options.levels', 'options.limit', 'gateway', 'account_id'], 4);
  first(e, 'options.levels');
});

test('Google change history: the gateway, the account, the dates, the limit and the types are judged at once', async () => {
  const e = await caughtAsync(() =>
    googleChangeHistory(undefined, undefined, undefined, {
      gateway: 'other',
      account_id: 'abc',
      requirements: {date_from: 'bad', date_to: 'bad', limit: 0, resource_types: 'x'},
    }),
  );
  together(
    e,
    'INVALID_ARGUMENT',
    ['gateway', 'account_id', 'requirements.date_from', 'requirements.limit', 'requirements.resource_types'],
    5,
  );
  first(e, 'gateway');
});

test('Google business sync: the input and the connection id are judged at once after the administrator check', async () => {
  const store = {assertActorActive() {}};
  const e = await caughtAsync(() =>
    syncBusinessConnection(store, undefined, undefined, {action: 'x', connection_id: 5}, {role: 'admin'}, 'r'),
  );
  together(e, 'INVALID_ARGUMENT', ['input', 'connection_id'], 2);
  first(e, 'input');
  const denied = await caughtAsync(() =>
    syncBusinessConnection(store, undefined, undefined, {action: 'x', connection_id: 5}, {role: 'reader'}, 'r'),
  );
  assertRefused(denied, 'FORBIDDEN', {status: 403});
});

test('Google atomic build envelope: validate_only, other keys and partial_failure are judged at once', () => {
  const plan = body => ({
    ...gads('/googleAds:mutate', body),
    action: 'google_ads_v23_google_ads_mutate',
  });
  const e = together(
    caught(() =>
      assertGoogleAtomicBuild(
        plan({validate_only: true, foo: 1, partial_failure: true}),
        () => {},
        () => {},
      ),
    ),
    'INVALID_GOOGLE_BUILD',
    ['validate_only', 'foo', 'partial_failure'],
    3,
  );
  first(e, 'validate_only');
});

test('Google lifecycle goals: the envelope, the block and the identity fields are judged at once', () => {
  const e = caught(() =>
    assertGoogleLifecycleGoals(
      gads('/CampaignGoalConfigs:mutate', {
        partialFailure: true,
        operations: [
          {
            create: {
              campaign: 'x',
              goal: 'y',
              campaign_new_customer_acquisition_settings: {
                target_option: 'BAD',
                value_settings_override: {value_multiplier: 'x'},
              },
            },
          },
        ],
      }),
    ),
  );
  together(e, 'INVALID_GOOGLE_LIFECYCLE_GOAL', [
    'partial_failure',
    'operations[0].create.campaign',
    'operations[0].create.goal',
  ]);
  first(e, 'partial_failure');
  assert.ok(
    fieldsOf(e).some(f => f.endsWith('.target_option')),
    fieldsOf(e).join(', '),
  );
  assert.ok(
    fieldsOf(e).some(f => f.endsWith('.value_multiplier')),
    fieldsOf(e).join(', '),
  );
});

test('Google portfolio strategy: the name and every field of the scheme are judged at once', () => {
  const e = caught(() =>
    assertGooglePortfolio(
      gads('/biddingStrategies:mutate', {
        operations: [{create: {name: '', targetCpa: {targetCpaMicros: 'x', foo: 1}}}],
      }),
    ),
  );
  together(e, 'INVALID_PORTFOLIO_STRATEGY', ['name', 'targetCpa', 'targetCpa.targetCpaMicros']);
});

test('Google shareable previews: the route, each preview and its resource are judged at once', () => {
  const e = together(
    caught(() =>
      assertGooglePreview(
        gads(
          ':generateShareablePreviews',
          {
            operation: {
              shareablePreviews: [
                {assetGroup: 'x', previewType: 'UI_PREVIEW'},
                {adGroupAd: 'y', previewType: 'UI_PREVIEW'},
              ],
            },
          },
          {path: '/v25/customers/123:generateShareablePreviews'},
        ),
      ),
    ),
    'INVALID_PREVIEW_REQUEST',
    [
      'operation.shareablePreviews[0].assetGroup',
      'operation.shareablePreviews[1].previewType',
      'operation.shareablePreviews[1].adGroupAd',
    ],
    3,
  );
  first(e, 'operation.shareablePreviews[0].assetGroup');
});

// The pre-review fixes: every dependent rule runs only after its input passed, so each of these is exactly one violation.
test('S1-1 generation: a Discovery refusal stops the checks; the bidding rules wait for the strategy', () => {
  const rec = (body, path = '/v23/customers/123/recommendations:generate') =>
    gads('/recommendations:generate', body, {path, action: 'GENERATE_RECOMMENDATIONS'});
  const v25 = caught(() =>
    validateGoogleGeneration(
      rec(
        {advertisingChannelType: 'SEARCH', recommendationTypes: ['CAMPAIGN_BUDGET'], positiveLocationsIds: {length: 1}},
        '/v25/customers/123/recommendations:generate',
      ),
    ),
  );
  assertRefused(v25, 'INVALID_VENDOR_BODY');
  assert.equal(v25.details.violations, undefined, v25.message);
  alone(
    caught(() =>
      validateGoogleGeneration(
        rec({
          advertisingChannelType: 'SEARCH',
          recommendationTypes: ['SET_TARGET_CPA'],
          conversionTrackingStatus: 'CONVERSION_TRACKING_MANAGED_BY_SELF',
          biddingInfo: {biddingStrategyType: 'UNSPECIFIED', targetCpaMicros: '1000'},
        }),
      ),
    ),
    'INVALID_VENDOR_BODY',
    'biddingInfo.biddingStrategyType',
  );
});

test('S1-2 / S1-3 configuration and Search recipe keep the old first refusal', () => {
  const lists = caught(() =>
    buildGoogleSearchRecipe('google_search', {
      account_id: '1',
      name: 'n',
      country_criterion_ids: ['abc'],
      language_criterion_ids: ['1000'],
      start_date: '2026-02-30',
    }),
  );
  const f = fieldsOf(lists);
  assert.ok(f.includes('country_criterion_ids') && f.includes('start_date'), f.join(', '));
  assert.ok(f.indexOf('country_criterion_ids') < f.indexOf('start_date'), f.join(', '));
  const bid = caught(() =>
    buildGoogleSearchRecipe('google_search_target_cpa', {account_id: '1', name: 'n', target_cpa: true}),
  );
  assert.equal(fieldsOf(bid).filter(x => x === 'target_cpa').length, 1, fieldsOf(bid).join(', '));
});

test('S2 dependent rules: one violation where the input of the next rule was refused', () => {
  alone(
    caught(() =>
      assertGoogleExperiments(
        gads('/experiments/5:scheduleExperiment', {campaignBudgetMappings: [{}]}, {action: 'GRADUATE_EXPERIMENT'}),
      ),
    ),
    'INVALID_GOOGLE_EXPERIMENT',
    null,
  );
  const lodging = (body, updateMask) =>
    biz(
      'https://mybusinesslodging.googleapis.com',
      'PATCH',
      'gmb_lodging_ops/UPDATE_LODGING',
      '/v1/locations/123/lodging',
      'locations/123',
      {metadata: {updateTime: '2026-01-01T00:00:00Z'}, ...body},
      {updateMask},
    );
  alone(
    caught(() =>
      assertBusinessLodging(lodging({services: {languagesSpoken: [{languageCode: 5}]}}, 'services.languagesSpoken')),
    ),
    'INVALID_BUSINESS_LODGING_EDIT',
    null,
  );
  alone(
    caught(() => assertBusinessLodging(lodging({}, '*'))),
    'INVALID_BUSINESS_LODGING_EDIT',
    null,
  );
  const parent = caught(() =>
    assertBusinessLodging(lodging({policies: {checkinTime: {hours: 99}}}, 'policies,policies.checkinTime')),
  );
  together(parent, 'INVALID_BUSINESS_LODGING_EDIT', ['updateMask'], 2);
  alone(
    caught(() =>
      assertBusinessAttribute(
        biz(
          'https://mybusinessbusinessinformation.googleapis.com',
          'PATCH',
          'gmb_location_ops/UPDATE_LOCATION_ATTRIBUTES',
          '/v1/locations/123/attributes',
          'locations/123',
          {name: 'locations/123/attributes', attributes: [{name: 'attributes/a', values: [true]}]},
          {},
        ),
      ),
    ),
    'INVALID_BUSINESS_LOCATION_ATTRIBUTE',
    null,
  );
  const node = (name, type, parent, caseValue) => ({name, type, parent, caseValue, negative: false});
  const tree = new Map(
    [
      node('r', 'SUBDIVISION', undefined, undefined),
      node('a', 'UNIT', 'r', {productBrand: {value: 'x'}}),
      node('b', 'UNIT', 'r', {productBrand: {}}),
      node('s', 'SUBDIVISION', 'r', {productBrand: {value: 'z'}}),
    ].map(n => [n.name, n]),
  );
  const empty = caught(() => assertTree(shoppingTree, tree));
  assertRefused(empty, 'INVALID_SHOPPING_LISTING_GROUP');
  assert.equal(empty.details.rule, 'subdivision_children');
  const set = violationSet('INVALID_SHOPPING_LISTING_GROUP');
  shoppingCreate(
    '123',
    {adGroup: 'bad', resourceName: 'bad', listingGroup: {type: 'SUBDIVISION'}},
    'operations[0]',
    0,
    false,
    set,
  );
  assert.deepEqual(
    set.found.map(v => v.field),
    ['operations[0].create.adGroup'],
  );
  const goal = (settings, id = 'x') =>
    caught(() =>
      assertGoogleLifecycleGoals(
        gads('/CampaignGoalConfigs:mutate', {
          operations: [
            {
              create: {
                campaign: 'customers/123/campaigns/1',
                goal: 'customers/123/goals/2',
                campaign_retention_settings: settings,
              },
            },
          ],
        }),
      ),
    );
  alone(goal({value_settings: {foo: 1}}), 'INVALID_GOOGLE_LIFECYCLE_GOAL');
  alone(
    caught(() =>
      assertGooglePortfolio(
        gads('/biddingStrategies:mutate', {
          operations: [{create: {name: 'n', targetCpa: {targetCpaMicros: '1000', foo: 'x'}}}],
        }),
      ),
    ),
    'INVALID_PORTFOLIO_STRATEGY',
    null,
  );
  alone(
    caught(() => assertKeywordPlanRecord('keywordPlans', {forecastPeriod: {dateInterval: 'NEXT_WEEK', foo: 1}}, false)),
    'INVALID_CONFIGURATION_MUTATION',
    null,
  );
  alone(
    caught(() =>
      assertAssetSetRecord(
        {type: 'STATIC_LOCATION_GROUP', locationGroupParentAssetSetId: '1', merchantCenterFeed: {merchantId: 'x'}},
        true,
      ),
    ),
    'INVALID_CONFIGURATION_MUTATION',
    null,
  );
});

test('Google image usage: the view, the asset and the limit are judged at once', async t => {
  const f = googleImageUsageFixture(t);
  f.asset.media_id = 'bad';
  f.store.putDocument(f.actor.tenantId, 'workspace_asset', 'asset-143', f.asset);
  const r = await f.call({reference_view: 'nope', limit: 1001});
  assert.equal(r.success, false);
  assert.equal(r.error.code, 'INVALID_ARGUMENT');
  assert.deepEqual(
    r.error.details.violations.map(v => v.field),
    ['reference_view', 'asset_id', 'limit'],
  );
  assert.equal(f.requests.length, 0);
});
