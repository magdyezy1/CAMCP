import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {violationSet} from '../dist/src/violation-set.js';
import {metaPrefix} from '../dist/src/meta-version.js';
import {assertGoogleCustomerSettings} from '../dist/src/google-customer-settings.js';
import {assertGoogleUserListOperation, assertGoogleUserListRecord} from '../dist/src/google-user-lists.js';
import {assertGoogleAudienceRecord} from '../dist/src/google-audiences.js';
import {assertGoogleCustomerTypes} from '../dist/src/google-user-list-customer-types.js';
import {assertGoogleListingGroups, pmaxCreate} from '../dist/src/google-listing-groups.js';
import {assertGoogleSegmentRecord} from '../dist/src/google-custom-segments.js';
import {assertGoogleCustomerLabels} from '../dist/src/google-customer-labels.js';
import {parseList, parseListingGroupBuild} from '../dist/src/google-listing-group-build.js';
import {assertGoogleConversionAction} from '../dist/src/google-conversion-actions.js';
import {assertLinkedInTracking} from '../dist/src/linkedin-tracking-parameters.js';
import {assertLinkedInThirdParty} from '../dist/src/linkedin-third-party-tracking.js';
import {assertLinkedInEngagement} from '../dist/src/linkedin-engagement-audiences.js';
import {assertLinkedInConversion} from '../dist/src/linkedin-conversion-links.js';
import {assertLinkedInRule} from '../dist/src/linkedin-conversion-rules.js';
import {assertMetaLookalike} from '../dist/src/meta-lookalikes.js';
import {assertMetaProductSet} from '../dist/src/meta-product-sets.js';
import {assertMetaProductFeed} from '../dist/src/meta-product-feeds.js';
import {assertMetaCatalogProduct, assertMetaCatalogProductFields} from '../dist/src/meta-catalog-products.js';
import {assertMetaProductCatalog} from '../dist/src/meta-product-catalogs.js';
import {assertMetaPixel} from '../dist/src/meta-pixels.js';
import {assertMetaCustomerList} from '../dist/src/meta-customer-lists.js';
import {assertMetaOfflineConversion} from '../dist/src/meta-offline-conversions.js';
import {metaCatalogIngestion} from '../dist/src/meta-catalog-ingestion.js';

// r25-violations-waves-2a: the Google, LinkedIn and Meta audiences, conversions, pixels, catalogs and feeds answer every broken
// independent rule at once, each with its own field; a rule that reads another field's value does not run when that value was refused
// (one test per family: a mistyped discriminator is exactly one violation); the envelope is the old first refusal. Every test sends two or
// more independent violations, so the throw-first mutant of its site answers one.
const caught = fn => {
  try {
    fn();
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
const alone = (e, code, field) => {
  assertRefused(e, code);
  assert.equal(e.details.violations, undefined, 'one violation, not a list: ' + e.message);
  if (field !== undefined) assert.equal(e.details.field, field);
  return e;
};
// The envelope is the first violation, as the throw-first code answered it.
const first = (e, field, pattern) => {
  assert.equal(e.details.field, field);
  if (pattern) assert.match(e.message, pattern);
};
const base = {query: {}, headers: {}};

// --- Google ---------------------------------------------------------------------------------------------------------------------
const customer = '1234567890';
const gads = (path, body, extra = {}) => ({
  ...base,
  gateway: 'google_ads_native_action',
  method: 'POST',
  path: '/v23/customers/' + customer + path,
  accountId: customer,
  body,
  ...extra,
});

test('Google customer settings: every setting is judged; a refused mask or operation stops the rules that read it', () => {
  const settings = operation => () => assertGoogleCustomerSettings(gads(':mutate', {operation}));
  const e = together(
    caught(
      settings({
        update: {
          resourceName: 'customers/' + customer,
          trackingUrlTemplate: 'http://x.example/',
          finalUrlSuffix: '?a=1',
        },
        updateMask: 'trackingUrlTemplate,finalUrlSuffix',
      }),
    ),
    'INVALID_GOOGLE_CUSTOMER_SETTING',
    ['operation.update.trackingUrlTemplate', 'operation.update.finalUrlSuffix'],
    2,
  );
  first(e, 'operation.update.trackingUrlTemplate', /lpurl/);
  alone(
    caught(() => assertGoogleCustomerSettings(gads(':mutate', {operation: 5}))),
    'INVALID_GOOGLE_CUSTOMER_SETTING',
    'operation',
  );
  alone(
    caught(settings({update: {resourceName: 'customers/' + customer}, updateMask: 'bogus'})),
    'INVALID_GOOGLE_CUSTOMER_SETTING',
    'operation.updateMask',
  );
});

test('Google user lists: record, rule items and operation rules are all judged', () => {
  const e = together(
    caught(() =>
      assertGoogleUserListRecord(
        'userLists',
        {description: 'a\nb', membershipStatus: 'CLOSED', ruleBasedUserList: 5},
        true,
      ),
    ),
    'INVALID_GOOGLE_USER_LIST',
    ['description', 'membershipStatus', 'ruleBasedUserList'],
    3,
  );
  first(e, 'description');
  const operand = {
    lookbackWindowDays: 0,
    rule: {ruleItemGroups: [{ruleItems: [{name: '1bad', stringRuleItem: {operator: 'X', value: ''}}]}]},
  };
  const at = 'inclusiveOperands[0].rule.ruleItemGroups[0].ruleItems[0]';
  together(
    caught(() =>
      assertGoogleUserListRecord(
        'userLists',
        {ruleBasedUserList: {flexibleRuleUserList: {inclusiveRuleOperator: 'AND', inclusiveOperands: [operand]}}},
        true,
      ),
    ),
    'INVALID_GOOGLE_USER_LIST',
    [
      'inclusiveOperands[0].lookbackWindowDays',
      at + '.name',
      at + '.stringRuleItem.operator',
      at + '.stringRuleItem.value',
    ],
    4,
  );
  // A refused operand list is one violation: the operands are not walked.
  alone(
    caught(() =>
      assertGoogleUserListRecord(
        'userLists',
        {ruleBasedUserList: {flexibleRuleUserList: {inclusiveRuleOperator: 'AND', inclusiveOperands: 'x'}}},
        true,
      ),
    ),
    'INVALID_GOOGLE_USER_LIST',
    'flexibleRuleUserList.inclusiveOperands',
  );
  const o = together(
    caught(() =>
      assertGoogleUserListOperation('userLists', {remove: 'x', create: {basicUserList: {}, membershipLifeSpan: 5}}),
    ),
    'INVALID_GOOGLE_USER_LIST',
    ['remove', 'create', 'membershipLifeSpan'],
    3,
  );
  first(o, 'remove', /removal is not qualified/);
});

test('Google audiences: scope, dimensions and segments together; an unknown dimension is one violation', () => {
  const e = together(
    caught(() =>
      assertGoogleAudienceRecord(
        {
          scope: 'ASSET_GROUP',
          assetGroup: 'x',
          dimensions: [{age: {ageRanges: [{minAge: 99}]}}, {gender: {genders: ['X']}}],
        },
        false,
        customer,
      ),
    ),
    'INVALID_GOOGLE_AUDIENCE',
    ['scope', 'assetGroup', 'dimensions[0].age.ageRanges[0].minAge', 'dimensions[1].gender.genders'],
    4,
  );
  first(e, 'scope');
  alone(
    caught(() => assertGoogleAudienceRecord({dimensions: [{bogus: {}}]}, false, customer)),
    'INVALID_GOOGLE_AUDIENCE',
    'dimensions[0]',
  );
  together(
    caught(() =>
      assertGoogleAudienceRecord(
        {exclusionDimension: {exclusions: [{userList: {userList: 'customers/9/userLists/1'}}, 5]}},
        false,
        customer,
      ),
    ),
    'INVALID_GOOGLE_AUDIENCE',
    ['exclusionDimension.exclusions[0].userList.userList', 'exclusionDimension.exclusions[1]'],
    2,
  );
});

test('Google customer types: the envelope, every operation, and a keyed operation only when its values held', () => {
  const types = body => () => assertGoogleCustomerTypes(gads('/userListCustomerTypes:mutate', body));
  const list = 'customers/' + customer + '/userLists/5';
  const e = together(
    caught(
      types({
        partialFailure: true,
        operations: [{create: {userList: list, customerTypeCategory: 'NOPE'}}, {remove: 'bad'}],
      }),
    ),
    'INVALID_GOOGLE_CUSTOMER_TYPE',
    ['partialFailure', 'operations[0].create.customerTypeCategory', 'operations[1].remove'],
    3,
  );
  first(e, 'partialFailure');
  alone(caught(types({operations: 'x'})), 'INVALID_GOOGLE_CUSTOMER_TYPE', 'operations');
  alone(
    caught(types({operations: [{create: {userList: 'nope', customerTypeCategory: 'PURCHASERS'}}]})),
    'INVALID_GOOGLE_CUSTOMER_TYPE',
    'operations[0].create.userList',
  );
});

test('Google listing groups: request rules together, a create judges each of its rules, a refused name is not "unnamed"', () => {
  const e = together(
    caught(() =>
      assertGoogleListingGroups({
        ...gads('/assetGroupListingGroupFilters:mutate', {operations: [], validateOnly: true}),
        query: {a: '1'},
      }),
    ),
    'INVALID_LISTING_GROUP',
    ['query', 'validateOnly'],
    2,
  );
  first(e, 'query');
  const group = 'customers/' + customer + '/assetGroups/5';
  const create =
    (r, set = violationSet('INVALID_LISTING_GROUP')) =>
    () => {
      pmaxCreate(customer, r, 'operations[0]', 0, false, set);
      set.done();
    };
  const t = together(
    caught(create({assetGroup: group, type: 'BOGUS', listingSource: 'WEB'})),
    'INVALID_LISTING_GROUP',
    ['operations[0].create.type', 'operations[0].create.listingSource'],
    2,
  );
  first(t, 'operations[0].create.type');
  alone(
    caught(create({assetGroup: group, type: 'SUBDIVISION', listingSource: 'SHOPPING', resourceName: 'junk'})),
    'INVALID_LISTING_GROUP',
    'operations[0].create.resourceName',
  );
  // The keys stop the create alone, as the throw-first code did.
  alone(caught(create({assetGroup: group, bogus: 1})), 'INVALID_LISTING_GROUP', 'operations[0].create');
});

test('Google custom segments: description, type, status and each member together; an empty create list is one violation', () => {
  const e = together(
    caught(() =>
      assertGoogleSegmentRecord(
        'customInterests',
        {
          description: 'a\u0001',
          type: 'AUTO',
          status: 'PAUSED',
          members: [{memberType: 'KEYWORD', keyword: ' '}],
        },
        true,
      ),
    ),
    'INVALID_CUSTOM_SEGMENT',
    ['description', 'type', 'status', 'members[0]'],
    4,
  );
  first(e, 'description');
  alone(
    caught(() => assertGoogleSegmentRecord('customInterests', {members: []}, true)),
    'INVALID_CUSTOM_SEGMENT',
    'members',
  );
});

test('Google customer labels: each operation is judged; a duplicate needs held names', () => {
  const labels = operations => () =>
    assertGoogleCustomerLabels({
      ...gads('/customerLabels:mutate', {operations}),
      path: '/v25/customers/' + customer + '/customerLabels:mutate',
    });
  const ok = 'customers/' + customer + '/customerLabels/1';
  together(
    caught(labels([{remove: 'bad'}, {remove: ok, extra: 1}])),
    'INVALID_CUSTOMER_LABEL_REMOVAL',
    ['operations[0].remove', 'operations[1]'],
    2,
  );
  alone(caught(labels([{remove: ok}, {remove: ok}])), 'INVALID_CUSTOMER_LABEL_REMOVAL', 'operations');
});

test('Google listing group build: every argument rule and the list rules together; no payload is one violation', () => {
  const call = args => () =>
    parseListingGroupBuild({
      gateway: 'google_ads_native_action',
      bogus: 1,
      arguments: {action: 'AMCP_MATCH_LISTING_GROUPS', ...args},
    });
  const e = together(
    caught(
      call({
        account_id: 'abc',
        payload: {targets: [{ad_group_id: '1'}, 5], list: {item_ids: ['a', '*']}, cpc_bid_micros: 'x'},
      }),
    ),
    'INVALID_ARGUMENT',
    ['bogus', 'arguments.account_id', 'payload.targets', 'payload.list', 'payload.cpc_bid_micros'],
    5,
  );
  first(e, 'bogus');
  alone(
    caught(() =>
      parseListingGroupBuild({
        gateway: 'google_ads_native_action',
        arguments: {action: 'AMCP_MATCH_LISTING_GROUPS', account_id: '123', payload: 'x'},
      }),
    ),
    'INVALID_ARGUMENT',
    'arguments.payload',
  );
  const set = violationSet('INVALID_ARGUMENT');
  parseList({item_ids: [' ', '*']}, set);
  together(
    caught(() => set.done()),
    'INVALID_ARGUMENT',
    ['payload.list'],
    2,
  );
});

test('Google conversion actions: each field of a row is judged; a refused nested value has no leaves to judge', () => {
  const mutate = operations => () => assertGoogleConversionAction(gads('/conversionActions:mutate', {operations}));
  const e = together(
    caught(mutate([{create: {name: ' ', category: 'NOPE', type: 'WEBPAGE', status: 'ENABLED'}}])),
    'INVALID_CONVERSION_ACTION',
    ['operations[0].create.name', 'operations[0].create.category', 'operations[0].create'],
    3,
  );
  first(e, 'operations[0].create.name');
  alone(
    caught(
      mutate([
        {
          update: {resourceName: 'customers/' + customer + '/conversionActions/5', valueSettings: 5},
          updateMask: 'valueSettings.defaultValue',
        },
      ]),
    ),
    'INVALID_CONVERSION_ACTION',
    'operations[0].update.valueSettings',
  );
});

// --- LinkedIn -------------------------------------------------------------------------------------------------------------------
const li = (method, path, body, extra = {}) => ({
  ...base,
  gateway: 'linkedin_native_action',
  method,
  path,
  body,
  accountId: '507',
  headers: {'LinkedIn-Version': '202605', 'X-Restli-Protocol-Version': '2.0.0', ...(extra.headers ?? {})},
  ...(extra.query ? {query: extra.query} : {}),
});
const campaignKey = '(adEntity:(sponsoredCampaign:urn:li:sponsoredCampaign:123))';

test('LinkedIn tracking parameters: headers and every parameter together; a refused map is one violation', () => {
  const put = (body, extra) => li('PUT', '/rest/adTrackingParameters/' + encodeURIComponent(campaignKey), body, extra);
  const e = together(
    caught(() =>
      assertLinkedInTracking(
        put(
          {
            dynamicValueParameters: {utm_content: 'CREATIVE_NAME', other: 'NOPE'},
            customValueParameters: {a: ''},
          },
          {headers: {'X-Foo': '1'}},
        ),
      ),
    ),
    'INVALID_LINKEDIN_TRACKING',
    ['headers', 'dynamicValueParameters.utm_content', 'dynamicValueParameters.other', 'customValueParameters.a'],
    4,
  );
  first(e, 'headers');
  alone(
    caught(() => assertLinkedInTracking(put({dynamicValueParameters: 'x', customValueParameters: {a: 'b'}}))),
    'INVALID_LINKEDIN_TRACKING',
    'dynamicValueParameters',
  );
});

test('LinkedIn third-party tags: every field of the tag together; a body that is no object is one violation', () => {
  const create = (body, extra) => li('POST', '/rest/thirdPartyTrackingTags', body, extra);
  const e = together(
    caught(() =>
      assertLinkedInThirdParty(
        create({entity: 'bad', event: 'NOPE', platform: 'X', trackingUrl: 'http://a.example/x'}, {query: {q: 1}}),
      ),
    ),
    'INVALID_LINKEDIN_THIRD_PARTY_TAG',
    ['query', 'entity', 'event', 'platform', 'trackingUrl'],
    5,
  );
  first(e, 'query');
  alone(
    caught(() => assertLinkedInThirdParty(create('x'))),
    'INVALID_LINKEDIN_THIRD_PARTY_TAG',
    'body',
  );
});

test('LinkedIn engagement audiences: every rule and field together; a refused trigger has no lookback to judge', () => {
  const rules = elements =>
    assertLinkedInEngagement(
      li('POST', '/rest/dmpSegments/123/engagementRules', {elements}, {headers: {'X-RestLi-Method': 'BATCH_CREATE'}}),
    );
  const e = together(
    caught(() => rules([{engagementSource: 'bad', engagementTrigger: 'bad', timeFrame: {}}, 5])),
    'INVALID_LINKEDIN_ENGAGEMENT_AUDIENCE',
    ['rules[0].engagementSource', 'rules[0].engagementTrigger', 'rules[1]'],
    3,
  );
  first(e, 'rules[0].engagementSource');
  assert.ok(!fieldsOf(e).includes('rules[0].timeFrame'), 'the lookback reads the trigger that was refused');
  const c = together(
    caught(() =>
      assertLinkedInEngagement(
        li('POST', '/rest/dmpSegments', {
          name: ' ',
          type: 'X',
          sourcePlatform: 'BOGUS',
          destinations: [],
          account: 'urn:li:sponsoredAccount:1',
        }),
      ),
    ),
    'INVALID_LINKEDIN_ENGAGEMENT_AUDIENCE',
    ['account', 'type', 'sourcePlatform', 'destinations', 'name'],
    5,
  );
  first(c, 'account');
});

test('LinkedIn conversion links: headers, query and body together; a refused id list is one violation', () => {
  const pair = '(campaign:urn:li:sponsoredCampaign:1,conversion:urn:lla:llaPartnerConversion:2)';
  const e = together(
    caught(() =>
      assertLinkedInConversion(
        li(
          'PUT',
          '/rest/campaignConversions/' + encodeURIComponent(pair),
          {campaign: 'urn:li:sponsoredCampaign:9', conversion: 'urn:lla:llaPartnerConversion:2'},
          {headers: {'X-Foo': '1'}, query: {z: 1}},
        ),
      ),
    ),
    'INVALID_CONVERSION_LINK',
    ['headers', 'query', 'body'],
    3,
  );
  first(e, 'headers');
  alone(
    caught(() => assertLinkedInConversion(li('PUT', '/rest/campaignConversions', {entities: {}}, {query: {ids: []}}))),
    'INVALID_CONVERSION_LINK',
    'ids',
  );
});

test('LinkedIn conversion rules: headers and every field of the rule together', () => {
  const e = together(
    caught(() => assertLinkedInRule(li('POST', '/rest/conversions', {name: '', type: 'X'}, {headers: {'X-Foo': '1'}}))),
    'INVALID_CONVERSION_RULE',
    ['headers', 'name', 'type'],
    3,
  );
  first(e, 'headers');
});

// --- Meta -----------------------------------------------------------------------------------------------------------------------
const meta = (action, method, path, body, extra = {}) => ({
  ...base,
  gateway: 'meta_native_action',
  action,
  method,
  path: metaPrefix + path,
  accountId: '123',
  body,
  ...extra,
});

test('Meta lookalikes: every field together; a starting ratio does not read a refused ratio', () => {
  const e = together(
    caught(() =>
      assertMetaLookalike({
        name: '',
        subtype: 'X',
        origin_audience_id: 'abc',
        lookalike_spec: {ratio: 0.5, country: 'usa'},
      }),
    ),
    'INVALID_META_LOOKALIKE',
    ['subtype', 'name', 'origin_audience_id', 'lookalike_spec/ratio', 'lookalike_spec/country'],
    5,
  );
  first(e, 'subtype');
  alone(
    caught(() =>
      assertMetaLookalike({
        name: 'n',
        subtype: 'LOOKALIKE',
        origin_audience_id: '123',
        lookalike_spec: {ratio: 0.5, starting_ratio: 0.1, country: 'US'},
      }),
    ),
    'INVALID_META_LOOKALIKE',
    'lookalike_spec/ratio',
  );
});

test('Meta product sets: fields and every filter rule together; an unparsable filter is one violation', () => {
  const update = body => () => assertMetaProductSet(meta('meta_product_set_id_update', 'POST', '123', body));
  const e = together(
    caught(
      update({
        name: ' ',
        retailer_id: '',
        shop: 1,
        filter: {and: [{x: {bogus: 1}}, {price: {lt: 'a'}}]},
      }),
    ),
    'INVALID_META_PRODUCT_SET',
    ['body', 'name', 'retailer_id', 'filter.and[0]', 'filter.and[1]'],
    5,
  );
  first(e, 'body');
  alone(caught(update({name: 'a', filter: 'x{'})), 'INVALID_META_PRODUCT_SET', 'filter');
});

test('Meta product feeds: fields and both schedules together; a weekday does not read a refused interval', () => {
  const e = together(
    caught(() =>
      assertMetaProductFeed(
        meta('meta_product_feed_id_update', 'POST', '123', {
          name: ' ',
          deletion_enabled: 'yes',
          schedule: {url: 'http://x.example', interval: 'weekly', day_of_week: 'MONDAY'},
          bogus: 1,
        }),
      ),
    ),
    'INVALID_META_PRODUCT_FEED',
    ['body', 'name', 'deletion_enabled', 'schedule.url', 'schedule.interval'],
    5,
  );
  first(e, 'body');
  assert.ok(!fieldsOf(e).includes('schedule.day_of_week'), 'the weekday reads the interval that was refused');
});

test('Meta catalog products: fields together, in a native review and in an import preview', () => {
  const product = {retailer_id: 'r', name: 'n', price: 100, currency: 'USD', image_url: 'https://a.example/i.png'};
  const e = together(
    caught(() =>
      assertMetaCatalogProductFields({
        ...product,
        name: ' ',
        price: -1,
        currency: 'usd',
        image_url: 'http://x',
        bogus: 1,
      }),
    ),
    'INVALID_META_CATALOG_PRODUCT',
    ['body', 'name', 'image_url', 'price', 'currency'],
    5,
  );
  first(e, 'body');
  alone(
    caught(() =>
      assertMetaCatalogProductFields({
        ...product,
        sale_price: 50,
        sale_price_start_date: 'x',
        sale_price_end_date: '2020-01-01T00:00:00Z',
      }),
    ),
    'INVALID_META_CATALOG_PRODUCT',
    'sale_price_start_date',
  );
  together(
    caught(() =>
      assertMetaCatalogProduct(
        meta('meta_product_catalog_id_products_create', 'POST', '123/products', 'x', {query: {x: '1'}}),
      ),
    ),
    'INVALID_META_CATALOG_PRODUCT',
    ['headers', 'body'],
    2,
  );
});

test('Meta product catalogs: credentials, name, vertical and display settings together', () => {
  const e = together(
    caught(() =>
      assertMetaProductCatalog(
        meta('meta_business_id_owned_product_catalogs_create', 'POST', '123/owned_product_catalogs', {
          name: ' ',
          vertical: 'retail',
          da_display_settings: {},
          partner_integration: {},
        }),
      ),
    ),
    'INVALID_META_PRODUCT_CATALOG',
    ['partner_integration', 'name', 'vertical', 'da_display_settings'],
    4,
  );
  first(e, 'partner_integration');
});

test('Meta pixels: customer-data fields, other fields and the name together', () => {
  const e = together(
    caught(() =>
      assertMetaPixel(
        meta('meta_ad_account_id_adspixels_create', 'POST', 'act_123/adspixels', {
          name: ' ',
          enable_automatic_matching: true,
          foo: 1,
        }),
      ),
    ),
    'INVALID_META_PIXEL',
    ['name'],
    3,
  );
  assert.match(e.message, /customer data/);
  assert.match(e.details.violations[1].message, /takes only name, not foo/);
});

test('Meta customer lists: every list field together; the people rules carry their own codes', () => {
  const e = together(
    caught(() =>
      assertMetaCustomerList(
        meta('meta_ad_account_id_customaudiences_create', 'POST', 'act_123/customaudiences', {
          subtype: 'CUSTOM',
          name: ' ',
          description: 5,
          customer_file_source: 'X',
          foo: 1,
        }),
      ),
    ),
    'INVALID_META_CUSTOMER_LIST',
    ['body', 'name', 'description', 'customer_file_source'],
    4,
  );
  first(e, 'body');
  const people = together(
    caught(() =>
      assertMetaCustomerList(
        meta('meta_custom_audience_id_users_create', 'POST', '123/users', {payload: {}}, {query: {x: '1'}}),
      ),
    ),
    'INVALID_META_CUSTOMER_LIST',
    ['headers', 'people'],
    2,
  );
  assert.deepEqual(
    people.details.violations.map(v => v.code),
    ['INVALID_META_CUSTOMER_LIST', 'PERSONAL_DATA_REQUIRED'],
  );
});

test('Meta offline conversions: the request rule and the missing people together, each with its own code', () => {
  const e = together(
    caught(() =>
      assertMetaOfflineConversion(
        meta('meta_pixel_id_events_create', 'POST', '123/events', {data: []}, {query: {x: '1'}}),
      ),
    ),
    'INVALID_ARGUMENT',
    ['headers', 'people'],
    2,
  );
  assert.deepEqual(
    e.details.violations.map(v => v.code),
    ['INVALID_ARGUMENT', 'PERSONAL_DATA_REQUIRED'],
  );
});

test('Meta catalog import: the request rules and each product together', () => {
  const product = {retailer_id: 'a', name: 'n', price: '1', currency: 'USD', image_url: 'https://a.example/i.png'};
  const e = together(
    caught(() =>
      metaCatalogIngestion({
        gateway: 'meta_native_action',
        catalog_id: 'abc',
        products: [{...product, price: 'x'}, {name: 'only'}],
      }),
    ),
    'INVALID_ARGUMENT',
    ['catalog_id', 'allow_upsert', 'products[0]', 'products[1]'],
    4,
  );
  first(e, 'catalog_id');
});

// --- Review fixes (the Opus review of 24869fbf) -----------------------------------------------------------------------------------
// S1: a code the set does not collect never replaces the old first refusal; one broken rule answers the old envelope.
test('S1-1 Google customer labels: a create stands after the rules before it, and alone it is WRITE_CONTRACT_UNAVAILABLE', () => {
  const path = '/v25/customers/' + customer + '/customerLabels:mutate';
  const labels =
    (operations, extra = {}) =>
    () =>
      assertGoogleCustomerLabels({...gads('/customerLabels:mutate', {operations}, extra), path});
  const removal = /removes one customer label/;
  const e = caught(labels([5, {create: {}}]));
  assertRefused(e, 'INVALID_CUSTOMER_LABEL_REMOVAL', {status: 400, message: removal});
  assert.equal(e.details.violations, undefined);
  assertRefused(caught(labels([{create: {}}], {query: {x: '1'}})), 'INVALID_CUSTOMER_LABEL_REMOVAL', {
    status: 400,
    message: /exact customer route/,
  });
  const create = caught(labels([{create: {}}]));
  assertRefused(create, 'WRITE_CONTRACT_UNAVAILABLE', {status: 400});
  assert.equal(create.details.operation, 'create');
});

test('S1-2 LinkedIn conversion rules: an unparsable ids is INVALID_RESTLI_QUERY, and an earlier broken rule stays the first refusal', () => {
  const batch = (headers = {}) =>
    assertLinkedInRule(
      li(
        'POST',
        '/rest/conversions',
        {entities: {}},
        {
          headers: {'X-RestLi-Method': 'BATCH_PARTIAL_UPDATE', ...headers},
          query: {account: 'urn:li:sponsoredAccount:507', ids: 'List(1'},
        },
      ),
    );
  const e = together(
    caught(() => batch({'X-Foo': '1'})),
    'INVALID_CONVERSION_RULE',
    ['headers', 'body'],
    2,
  );
  first(e, 'headers', /versioned REST\.li 2\.0/);
  assert.equal(e.status, 400);
  assert.deepEqual(
    e.details.violations.map(v => v.code),
    ['INVALID_CONVERSION_RULE', 'INVALID_RESTLI_QUERY'],
  );
  const lone = caught(() => batch());
  assertRefused(lone, 'INVALID_RESTLI_QUERY', {status: 400, message: /REST\.li List/});
  assert.equal(lone.details.violations, undefined);
});

test('S1-3 LinkedIn conversion links: an unparsable value is INVALID_RESTLI_QUERY, and an earlier broken rule stays the first refusal', () => {
  const pair = {campaign: 'urn:li:sponsoredCampaign:1', conversion: 'urn:lla:llaPartnerConversion:2'};
  const put = (body, ids, headers = {}) =>
    assertLinkedInConversion(li('PUT', '/rest/campaignConversions', body, {headers, query: {ids}}));
  const e = together(
    caught(() => put({entities: {'(campaign:': {}}}, [pair], {'X-Foo': '1'})),
    'INVALID_CONVERSION_LINK',
    ['headers', 'body.entities'],
    2,
  );
  first(e, 'headers', /native versioned REST\.li 2\.0/);
  assert.equal(e.status, 400);
  assert.deepEqual(
    e.details.violations.map(v => v.code),
    ['INVALID_CONVERSION_LINK', 'INVALID_RESTLI_QUERY'],
  );
  const second = together(
    caught(() => put({entities: {}}, [{campaign: 'x'}, '(campaign:'])),
    'INVALID_CONVERSION_LINK',
    ['ids[0]', 'ids[1]'],
    2,
  );
  first(second, 'ids[0]', /exact campaign and conversion URN pair/);
  assertRefused(
    caught(() => put({entities: {}}, ['(campaign:'])),
    'INVALID_RESTLI_QUERY',
    {status: 400},
  );
});

test('S1-4 Meta catalog import: a bad sale price does not replace the allow_upsert refusal', () => {
  const product = {retailer_id: 'a', name: 'n', price: '10', currency: 'USD', image_url: 'https://a.example/i.png'};
  const e = together(
    caught(() =>
      metaCatalogIngestion({
        gateway: 'meta_native_action',
        catalog_id: '1',
        products: [{...product, sale_price: 'zz'}],
      }),
    ),
    'INVALID_ARGUMENT',
    ['allow_upsert', 'sale_price'],
    2,
  );
  first(e, 'allow_upsert', /Explicitly choose/);
  assert.equal(e.status, 400);
  assert.deepEqual(
    e.details.violations.map(v => v.code),
    ['INVALID_ARGUMENT', 'INVALID_CATALOG_SALE'],
  );
});

// S2
test('S2-1 Meta catalog import: a refused allow_upsert is one violation, not judged again for each product', () => {
  const product = {retailer_id: 'a', name: 'n', price: '10', currency: 'USD', image_url: 'https://a.example/i.png'};
  for (const allow_upsert of ['yes', null])
    alone(
      caught(() =>
        metaCatalogIngestion({gateway: 'meta_native_action', catalog_id: '1', allow_upsert, products: [product]}),
      ),
      'INVALID_ARGUMENT',
      'allow_upsert',
    );
});

test('S2-2 Meta catalog products: a missing currency is "Required", not also "not an ISO code"', () => {
  const e = caught(() =>
    assertMetaCatalogProductFields({retailer_id: 'r', name: 'n', price: 100, image_url: 'https://a.example/i.png'}),
  );
  assertRefused(e, 'INVALID_META_CATALOG_PRODUCT', {status: 400, message: /Required: currency/});
  assert.equal(e.details.violations, undefined);
  assert.deepEqual(e.details.fields, ['currency']);
});

test('S2-3 Google listing group build: a mixed-kind target list does not read its kind', () => {
  const build = (action, payload) => () =>
    parseListingGroupBuild({gateway: 'google_ads_native_action', arguments: {action, account_id: '123', payload}});
  const mixed = [{asset_group_id: '1'}, {ad_group_id: '2'}];
  const a = alone(
    caught(build('AMCP_MATCH_LISTING_GROUPS', {targets: mixed, list: {item_ids: ['a']}, cpc_bid_micros: '100'})),
    'INVALID_ARGUMENT',
    'payload.targets',
  );
  assert.match(a.message, /never both/);
  const b = alone(
    // S4-1 of the 2a review: the source is an ad group, so the pre-fix kind (the first target's, an asset group) differs from its kind, and
    // only the fix keeps "The source and the targets are of one kind" out of the answer.
    caught(build('AMCP_COPY_LISTING_GROUPS', {targets: mixed, source: {ad_group_id: '3'}})),
    'INVALID_ARGUMENT',
    'payload.targets',
  );
  assert.match(b.message, /never both/);
});

test('S2-4 Google list: a refused header or a blank cell is said once, and the rows are not read by a refused header', () => {
  const parsed = value => () => {
    const set = violationSet('INVALID_ARGUMENT');
    parseList(value, set);
    set.done();
  };
  const header = alone(caught(parsed({csv: 'name,code\n,123'})), 'INVALID_ARGUMENT', 'payload.list.csv');
  assert.match(header.message, /more than one column/);
  const blank = alone(caught(parsed({csv: 'item_id,title\n,x'})), 'INVALID_ARGUMENT', 'payload.list.csv');
  assert.match(blank.message, /has no item id/);
});

test('S2-5 Google conversion actions: two creates without a name are not the same name twice', () => {
  const row = {type: 'WEBPAGE', status: 'ENABLED', category: 'PURCHASE'};
  const e = together(
    caught(() =>
      assertGoogleConversionAction(
        gads('/conversionActions:mutate', {operations: [{create: row}, {create: {...row}}]}),
      ),
    ),
    'INVALID_CONVERSION_ACTION',
    ['operations[0].create', 'operations[1].create'],
    2,
  );
  assert.ok(!e.details.violations.some(v => /only once/.test(v.message)), 'no name, so no duplicate name');
});

test('S2-6 size limits refuse alone: conversion actions, build targets and list rows are not read past their limit', () => {
  const creates = Array.from({length: 26}, (_, i) => ({
    create: {name: 'n' + i, category: i === 25 ? 'NOPE' : 'PURCHASE', type: 'WEBPAGE', status: 'ENABLED'},
  }));
  const ops = alone(
    caught(() => assertGoogleConversionAction(gads('/conversionActions:mutate', {operations: creates}))),
    'INVALID_CONVERSION_ACTION',
    'operations',
  );
  assert.match(ops.message, /1–25/);
  const targets = [...Array.from({length: 40}, (_, i) => ({ad_group_id: String(i + 1)})), 5];
  const build = alone(
    caught(() =>
      parseListingGroupBuild({
        gateway: 'google_ads_native_action',
        arguments: {
          action: 'AMCP_MATCH_LISTING_GROUPS',
          account_id: '123',
          payload: {targets, list: {item_ids: ['a']}},
        },
      }),
    ),
    'INVALID_ARGUMENT',
    'payload.targets',
  );
  assert.match(build.message, /at most 40 targets/);
  const csv = Array.from({length: 20001}, (_, i) => 'a' + i).join('\n');
  const set = violationSet('INVALID_ARGUMENT');
  parseList({csv}, set);
  const rows = alone(
    caught(() => set.done()),
    'INVALID_ARGUMENT',
    'payload.list.csv',
  );
  assert.match(rows.message, /at most 20000 lines/);
});

test('S2-7 Google listing groups: the group limit is said once, by the operation that passed it', () => {
  const name = (group, node) => 'customers/' + customer + '/assetGroupListingGroupFilters/' + group + '~' + node;
  const operations = [...Array.from({length: 11}, (_, i) => ({remove: name(i + 1, 1)})), {remove: name(1, 2)}];
  const e = alone(
    caught(() =>
      assertGoogleListingGroups(
        gads(
          '/assetGroupListingGroupFilters:mutate',
          {operations},
          {
            path: '/v25/customers/' + customer + '/assetGroupListingGroupFilters:mutate',
          },
        ),
      ),
    ),
    'INVALID_LISTING_GROUP',
    'operations[10].remove',
  );
  assert.match(e.message, /asset group number 11/);
});

// S2-8: the paths no test sent a mutant through.
test('S2-8 Google listing groups: two broken operations are both judged by the review', () => {
  const create = group => ({
    create: {
      assetGroup: 'customers/' + customer + '/assetGroups/' + group,
      type: 'UNIT_INCLUDED',
      listingSource: 'SHOPPING',
      resourceName: 'junk',
    },
  });
  together(
    caught(() =>
      assertGoogleListingGroups(
        gads(
          '/assetGroupListingGroupFilters:mutate',
          {operations: [create(5), create(6)]},
          {
            path: '/v25/customers/' + customer + '/assetGroupListingGroupFilters:mutate',
          },
        ),
      ),
    ),
    'INVALID_LISTING_GROUP',
    ['operations[0].create.resourceName', 'operations[1].create.resourceName'],
    2,
  );
});

test('S2-8 Google conversion actions: the rules a type adds are judged with the row', () => {
  const row = {
    name: 'n',
    category: 'PURCHASE',
    type: 'AD_CALL',
    status: 'ENABLED',
    primaryForGoal: true,
    countingType: 'ONE_PER_CLICK',
    clickThroughLookbackWindowDays: 30,
    phoneCallDurationSeconds: 60,
    viewThroughLookbackWindowDays: 5,
    valueSettings: {defaultValue: 1, defaultCurrencyCode: 'USD', alwaysUseDefaultValue: false},
    attributionModelSettings: {attributionModel: 'GOOGLE_ADS_LAST_CLICK'},
  };
  together(
    caught(() => assertGoogleConversionAction(gads('/conversionActions:mutate', {operations: [{create: row}]}))),
    'INVALID_CONVERSION_ACTION',
    ['operations[0].create.viewThroughLookbackWindowDays', 'operations[0].create.valueSettings.alwaysUseDefaultValue'],
    2,
  );
});

test('S2-8 Meta catalog products: a review judges the headers and every field of a product object together', () => {
  const product = {retailer_id: 'r', name: ' ', price: 100, currency: 'usd', image_url: 'https://a.example/i.png'};
  together(
    caught(() =>
      assertMetaCatalogProduct(
        meta('meta_product_catalog_id_products_create', 'POST', '123/products', product, {query: {x: '1'}}),
      ),
    ),
    'INVALID_META_CATALOG_PRODUCT',
    ['headers', 'name', 'currency'],
    3,
  );
});

test('S2-8 Meta catalog import: the import limit, a product field rule and a sale rule are collected with their own codes', () => {
  const product = {retailer_id: 'a', name: 'n', price: '10', currency: 'USD', image_url: 'https://a.example/i.png'};
  const limit = together(
    caught(() =>
      metaCatalogIngestion({gateway: 'meta_native_action', catalog_id: 'abc', allow_upsert: true, products: []}),
    ),
    'INVALID_ARGUMENT',
    ['catalog_id', 'products'],
    2,
  );
  assert.deepEqual(
    limit.details.violations.map(v => v.code),
    ['INVALID_ARGUMENT', 'CATALOG_IMPORT_LIMIT'],
  );
  const products = together(
    caught(() =>
      metaCatalogIngestion({
        gateway: 'meta_native_action',
        catalog_id: '1',
        allow_upsert: true,
        products: [
          {...product, description: 'x'.repeat(5001)},
          {...product, retailer_id: 'b', sale_price: 'zz'},
        ],
      }),
    ),
    'INVALID_META_CATALOG_PRODUCT',
    // r25-violations-waves-3b (2a last look S3-1): a product's entry carries its product path, as X's do.
    ['products[0].description', 'sale_price'],
    2,
  );
  assert.deepEqual(
    products.details.violations.map(v => v.code),
    ['INVALID_META_CATALOG_PRODUCT', 'INVALID_CATALOG_SALE'],
  );
});

test('S2-8 LinkedIn tracking: a foreign account stands first, before a broken header', () => {
  const key = '(adEntity:(sponsoredAccount:urn:li:sponsoredAccount:999))';
  const e = caught(() =>
    assertLinkedInTracking(
      li(
        'PUT',
        '/rest/adTrackingParameters/' + encodeURIComponent(key),
        {customValueParameters: {a: 'b'}},
        {
          headers: {'X-Foo': '1'},
        },
      ),
    ),
  );
  assertRefused(e, 'ACCOUNT_SCOPE_MISMATCH', {status: 403});
});
