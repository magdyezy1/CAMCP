import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {assertSnapProductFeed} from '../dist/src/snapchat-product-feeds.js';
import {assertSnapCatalog} from '../dist/src/snapchat-catalogs.js';
import {assertSnapEvent} from '../dist/src/snapchat-event-details.js';
import {assertSnapConversion} from '../dist/src/snapchat-custom-conversions.js';
import {assertSnapPixelName} from '../dist/src/snapchat-pixel-names.js';
import {assertSnapProductSet} from '../dist/src/snapchat-product-sets.js';
import {snapchatCatalogIngestion} from '../dist/src/snapchat-catalog-ingestion.js';
import {assertTiktokCustomConversion} from '../dist/src/tiktok-custom-conversions.js';
import {assertTiktokLookalike} from '../dist/src/tiktok-lookalikes.js';
import {assertTiktokCatalog} from '../dist/src/tiktok-catalogs.js';
import {assertTiktokConversionEdit} from '../dist/src/tiktok-conversion-edits.js';
import {assertTiktokPixel} from '../dist/src/tiktok-pixels.js';
import {assertCatalogPair} from '../dist/src/tiktok-catalog-regions.js';
import {assertTiktokSavedAudience} from '../dist/src/tiktok-saved-audiences.js';
import {tiktokCatalogFeedFamily} from '../dist/src/tiktok-catalog-feeds.js';
import {tiktokCatalogSetFamily} from '../dist/src/tiktok-catalog-sets.js';
import {tiktokCatalogProductFamily} from '../dist/src/tiktok-catalog-products.js';
import {bindTiktokCatalog} from '../dist/src/tiktok-catalog-scope.js';
import {assertXCatalogProductFields} from '../dist/src/x-catalog-products.js';
import {assertXAudience} from '../dist/src/x-custom-audiences.js';
import {assertXProductSet} from '../dist/src/x-product-sets.js';
import {assertXCatalog} from '../dist/src/x-product-catalogs.js';
import {assertXScheduledFeed} from '../dist/src/x-scheduled-feeds.js';
import {assertXTrackingTag} from '../dist/src/x-tracking-tags.js';
import {validateXAudienceEstimate} from '../dist/src/x-audience-estimate.js';
import {catalogInventoryRequested, listedSelectionRequested} from '../dist/src/x-catalog-selection-inventory.js';
import {xCatalogIngestion} from '../dist/src/x-catalog-ingestion.js';

// r25-violations-waves-2b: the audience, conversion, pixel, catalog and feed sites of Snapchat, TikTok and X. Each family answers every
// broken independent rule at once, each entry naming its field, and keeps the old first refusal as the envelope; a rule that reads what
// another refused does not run on it. Every test sends two or more independent violations, so the throw-first mutant of its site answers one.
const caught = fn => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  assert.fail('expected a refusal');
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
const base = {query: {}, headers: {}};
const snap = (method, path, body) => ({
  ...base,
  gateway: 'snapchat_native_action',
  method,
  path,
  accountId: 'acc1',
  body,
});
const tt = (path, body) => ({...base, gateway: 'tiktok_native_action', method: 'POST', path, accountId: 'adv1', body});
const x = (method, path, body) => ({...base, gateway: 'x_ads_native_action', method, path, accountId: 'acc1', body});

test('Snapchat product feed: every feed rule and every schedule rule together; the table rules need the interval', () => {
  const feed = schedule => ({
    product_feeds: [{catalog_id: 'cat1', name: ' ', default_currency: 'usd', schedule}],
  });
  const path = '/v1/catalogs/cat1/product_feeds';
  together(
    caught(() =>
      assertSnapProductFeed(
        snap('POST', path, feed({url: 'http://a.example/f.csv', interval_type: 'HOURLY', minute: 99, bogus: 1})),
      ),
    ),
    'INVALID_SNAPCHAT_PRODUCT_FEED',
    ['name', 'default_currency', 'schedule.url', 'schedule', 'schedule.minute'],
    5,
    'name',
  );
  // A schedule that is no object is one violation of its own; an unknown interval leaves the table rules unjudged.
  const ok = {catalog_id: 'cat1', name: 'n', default_currency: 'USD'};
  alone(
    caught(() => assertSnapProductFeed(snap('POST', path, {product_feeds: [{...ok, schedule: 'x'}]}))),
    'INVALID_SNAPCHAT_PRODUCT_FEED',
    'schedule',
  );
  alone(
    caught(() =>
      assertSnapProductFeed(
        snap('POST', path, {
          product_feeds: [{...ok, schedule: {url: 'https://a.example/f.csv', interval_type: 'YEARLY', hour: 99}}],
        }),
      ),
    ),
    'INVALID_SNAPCHAT_PRODUCT_FEED',
    'schedule.interval_type',
  );
});

test('Snapchat catalog: unknown key, name, vertical and event sources together', () => {
  together(
    caught(() =>
      assertSnapCatalog(
        snap('POST', '/v1/organizations/org1/catalogs', {
          catalogs: [{name: ' ', vertical: 'HOTEL', event_sources: 'x', foo: 1}],
        }),
      ),
    ),
    'INVALID_SNAPCHAT_CATALOG',
    ['catalogs', 'name', 'vertical', 'event_sources'],
    4,
    'catalogs',
  );
});

test('Snapchat event details: each event judged; a bad start leaves the time and duplicate rules unjudged', () => {
  const path = '/v1/adaccounts/acc1/event_details';
  together(
    caught(() =>
      assertSnapEvent(
        snap('POST', path, {
          event_details: [{ad_account_id: 'other', event_name: ' ', event_start_time: 'nope'}, 5],
        }),
      ),
    ),
    'INVALID_SNAPCHAT_EVENT_DETAILS',
    [
      'event_details[0].ad_account_id',
      'event_details[0].event_name',
      'event_details[0].event_start_time',
      'event_details[1]',
    ],
    4,
    'event_details[0].ad_account_id',
  );
  alone(
    caught(() =>
      assertSnapEvent(
        snap('POST', path, {event_details: [{ad_account_id: 'acc1', event_name: 'n', event_start_time: 'nope'}]}),
      ),
    ),
    'INVALID_SNAPCHAT_EVENT_DETAILS',
    'event_details[0].event_start_time',
  );
});

test('Snapchat custom conversions: item, rule and value rules together; comparison needs a held key and operator', () => {
  const path = '/v1/pixels/px1/custom_conversions';
  together(
    caught(() =>
      assertSnapConversion(
        snap('POST', path, {
          custom_conversions: [{name: ' ', event_type: 'x', rules: [{key: 'nope', operator: 'EQUAL_TO', values: []}]}],
        }),
      ),
    ),
    'INVALID_SNAPCHAT_CUSTOM_CONVERSION',
    [
      'custom_conversions[0].name',
      'custom_conversions[0].event_type',
      'custom_conversions[0].rules[0].key',
      'custom_conversions[0].rules[0].values',
    ],
    4,
    'custom_conversions[0].name',
  );
  alone(
    caught(() =>
      assertSnapConversion(
        snap('POST', path, {
          custom_conversions: [
            {name: 'n', event_type: 'PURCHASE', rules: [{key: 'price', operator: 'EQUAL_TO', values: ['1']}]},
          ],
        }),
      ),
    ),
    'INVALID_SNAPCHAT_CUSTOM_CONVERSION',
    'custom_conversions[0].rules[0].operator',
  );
});

test('Snapchat pixel names: owner, name and a duplicate id together', () => {
  together(
    caught(() =>
      assertSnapPixelName(
        snap('PUT', '/v1/adaccounts/acc1/pixels', {
          pixels: [
            {id: 'p1', name: ' ', ad_account_id: 'other'},
            {id: 'p1', name: 'ok', ad_account_id: 'acc1'},
          ],
        }),
      ),
    ),
    'INVALID_SNAPCHAT_PIXEL_NAME',
    ['pixels[0].ad_account_id', 'pixels[0].name', 'pixels[1].id'],
    3,
    'pixels[0].ad_account_id',
  );
});

test('Snapchat product sets: the set rules and every filter condition together; a nested operator is not judged as a condition', () => {
  together(
    caught(() =>
      assertSnapProductSet(
        snap('POST', '/v1/catalogs/cat1/product_sets', {
          product_sets: [{name: 'ab', filter: {AND: [{FOO: {EQ: 'x'}}, {AND: []}]}}],
        }),
      ),
    ),
    'INVALID_SNAPCHAT_PRODUCT_SET',
    ['product_sets[0].name', 'product_sets[0].filter.AND[0]', 'product_sets[0].filter.AND[1]'],
    3,
    'product_sets[0].name',
  );
});

test('Snapchat catalog ingestion: the request rules answer together, each with its own code', () => {
  const e = together(
    caught(() => snapchatCatalogIngestion({catalog_id: 'bad id!', products: []})),
    'INVALID_SNAPCHAT_CATALOG_COMPARISON',
    ['catalog_id', 'products'],
    2,
    'catalog_id',
  );
  assert.deepEqual(
    e.details.violations.map(v => v.code),
    ['INVALID_SNAPCHAT_CATALOG_COMPARISON', 'CATALOG_IMPORT_LIMIT'],
  );
  // A product missing required fields is judged beside the request's own rule, one entry per missing field, and the price rule that reads a
  // present price does not repeat them.
  const e2 = caught(() => snapchatCatalogIngestion({catalog_id: 'bad id!', products: [{retailer_id: 'r1'}]}));
  assert.ok(fieldsOf(e2).includes('catalog_id'));
  assert.ok(fieldsOf(e2).some(f => f.startsWith('products[0].')));
  assert.ok(fieldsOf(e2).filter(f => f === 'products[0].price').length <= 1);
});

test('TikTok custom conversion: request and rule rules together; the standard-event rule reads a name that held', () => {
  const rule = {parameter: 'PRICE', operator: 'CONTAIN', values: ['1', '1']};
  together(
    caught(() =>
      assertTiktokCustomConversion(tt('/v1.3/custom_conversion/create/', {}), {
        name: '1bad',
        event_source_type: 'APP',
        event_source_id: 'x',
        optimization_event: 'NOPE',
        rules: [rule],
      }),
    ),
    'INVALID_TIKTOK_CUSTOM_CONVERSION',
    ['name', 'event_source_type', 'event_source_id', 'optimization_event', 'rules/0/operator', 'rules/0/values'],
    6,
    'name',
  );
  alone(
    caught(() =>
      assertTiktokCustomConversion(tt('/v1.3/custom_conversion/create/', {}), {
        name: 'Purchase',
        event_source_type: 'PIXEL',
        event_source_id: '123',
        optimization_event: 'SHOPPING',
        rules: [{parameter: 'BRAND', operator: 'EQUAL', values: ['a']}],
      }),
    ),
    'INVALID_TIKTOK_CUSTOM_CONVERSION',
    'name',
  );
});

test('TikTok lookalike: the name and every spec rule together; a spec that is no object stands alone', () => {
  together(
    caught(() =>
      assertTiktokLookalike(tt('/v1.3/dmp/custom_audience/lookalike/create/', {}), {
        custom_audience_name: ' ',
        lookalike_spec: {
          source_audience_id: 'x',
          include_source: 'y',
          mobile_os: 'Z',
          placements: ['TikTok', 'TikTok'],
          location_ids: ['US'],
          audience_size: 'HUGE',
        },
      }),
    ),
    'INVALID_TIKTOK_LOOKALIKE',
    [
      'custom_audience_name',
      'lookalike_spec/source_audience_id',
      'lookalike_spec/include_source',
      'lookalike_spec/mobile_os',
      'lookalike_spec/placements',
      'lookalike_spec/audience_size',
    ],
    6,
    'custom_audience_name',
  );
  alone(
    caught(() =>
      assertTiktokLookalike(tt('/v1.3/dmp/custom_audience/lookalike/create/', {}), {
        custom_audience_name: 'n',
        lookalike_spec: 'x',
      }),
    ),
    'INVALID_TIKTOK_LOOKALIKE',
    'lookalike_spec',
  );
});

test('TikTok catalog: request, name, type and conf rules together; the country rule needs a held region', () => {
  together(
    caught(() =>
      assertTiktokCatalog(
        tt('/v1.3/catalog/create/', {
          bc_id: 'x y',
          name: ' ',
          catalog_type: 'NOPE',
          catalog_conf: {region_code: '', currency: 'USD', country: 'SA', channel: 'X'},
        }),
        () => {},
      ),
    ),
    'INVALID_TIKTOK_CATALOG',
    ['bc_id', 'name', 'catalog_type', 'catalog_conf.region_code', 'catalog_conf.channel'],
    5,
    'bc_id',
  );
});

test('TikTok conversion edit: the id, name and description together; the account scope stays first', () => {
  together(
    caught(() =>
      assertTiktokConversionEdit(
        tt('/v1.3/custom_conversion/update/', {
          advertiser_id: 'adv1',
          custom_conversion_id: 'abc',
          name: '1x',
          description: 'd'.repeat(501),
        }),
      ),
    ),
    'INVALID_TIKTOK_CUSTOM_CONVERSION_EDIT',
    ['custom_conversion_id', 'name', 'description'],
    3,
    'custom_conversion_id',
  );
  assertRefused(
    caught(() =>
      assertTiktokConversionEdit(
        tt('/v1.3/custom_conversion/update/', {advertiser_id: 'other', custom_conversion_id: 'abc'}),
      ),
    ),
    'ACCOUNT_SCOPE_MISMATCH',
    {status: 403},
  );
});

test('TikTok pixel: unknown key, advertiser, name and id together', () => {
  together(
    caught(() =>
      assertTiktokPixel(
        tt('/v1.3/pixel/update/', {advertiser_id: 'other', pixel_name: ' ', pixel_id: 'abc', extra: 1}),
        () => {},
      ),
    ),
    'INVALID_TIKTOK_PIXEL',
    ['extra', 'advertiser_id', 'pixel_name', 'pixel_id'],
    4,
    'extra',
  );
});

test('TikTok catalog pair: a missing currency and an unlisted region together; the currency list needs both held', () => {
  const regions = {role: 'regions', checked: true, listed: false, codes: ['SA']};
  const currencies = {role: 'currencies', checked: true, listed: false, codes: ['SAR']};
  together(
    caught(() => assertCatalogPair({region_code: 'ZZ', currency: ''}, [regions, currencies])),
    'INVALID_TIKTOK_CATALOG',
    ['catalog_conf.currency', 'catalog_conf.region_code'],
    2,
    'catalog_conf.currency',
  );
  // An unlisted region leaves the currency list unjudged (it holds nothing for that region).
  const e = alone(
    caught(() => assertCatalogPair({region_code: 'ZZ', currency: 'USD'}, [regions, currencies])),
    'INVALID_TIKTOK_CATALOG',
    'catalog_conf.region_code',
  );
  assert.deepEqual(e.details.listed_regions, ['SA']);
});

test('TikTok saved audience: unknown key and name together', () => {
  const e = caught(() =>
    assertTiktokSavedAudience(tt('/v1.3/dmp/saved_audience/create/', {}), {bogus: 1, saved_audience_name: ' '}),
  );
  assertRefused(e, 'INVALID_TIKTOK_SAVED_AUDIENCE');
  assert.ok(Array.isArray(e.details.violations));
  for (const f of ['bogus', 'saved_audience_name']) assert.ok(fieldsOf(e).includes(f), f);
  assert.equal(e.details.field, 'bogus');
});

test('TikTok catalog feed: every schedule rule together; interval_count needs a held interval_type', () => {
  const feed = schedule => ({
    bc_id: '1',
    catalog_id: '2',
    feed_name: 'f',
    update_mode: 'INCREMENTAL',
    schedule_param: schedule,
  });
  const run = schedule =>
    caught(() => tiktokCatalogFeedFamily.assert(tt('/v1.3/catalog/feed/create/', feed(schedule)), () => {}));
  const e = together(
    run({
      source: {uri: 'ftp://u:p@x.example/y.csv', username: 'a'},
      interval_type: 'YEARLY',
      interval_count: 5,
      hour: 30,
      minute: 70,
    }),
    'INVALID_TIKTOK_CATALOG_FEED',
    [
      'schedule_param.source.username',
      'schedule_param.source.uri',
      'schedule_param.interval_type',
      'schedule_param.hour',
      'schedule_param.minute',
      'schedule_param',
    ],
    6,
    'schedule_param.source.username',
  );
  assert.ok(!fieldsOf(e).includes('schedule_param.interval_count'));
  alone(run('x'), 'INVALID_TIKTOK_CATALOG_FEED', 'schedule_param');
});

test('TikTok catalog bind: the login account stays first and alone; the two IDs answer together', () => {
  const connection = {id: 'c1', gateway: 'tiktok_native_action', accounts: ['a1']};
  together(
    caught(() =>
      bindTiktokCatalog(undefined, {userId: 'u'}, connection, {account_id: 'a1', bc_id: 'x y', catalog_id: 'bad id'}),
    ),
    'INVALID_ARGUMENT',
    ['bc_id', 'catalog_id'],
    2,
    'bc_id',
  );
  alone(
    caught(() => bindTiktokCatalog(undefined, {userId: 'u'}, connection, {account_id: 'zz', bc_id: 'x y'})),
    'INVALID_ARGUMENT',
    'account_id',
  );
});

test('TikTok catalog set: every condition judged; value rules need a held field and operation', () => {
  const run = conditions =>
    caught(() =>
      tiktokCatalogSetFamily.assert(
        tt('/v1.3/catalog/set/create/', {bc_id: '1', catalog_id: '2', product_set_name: 's', conditions}),
        () => {},
      ),
    );
  together(
    run({
      and: [
        5,
        {field: 'nope', operation: 'EQUAL', value: 'x'},
        {field: 'condition', operation: 'EQUAL', value: 'BROKEN'},
      ],
    }),
    'INVALID_TIKTOK_CATALOG_SET',
    ['conditions.and[0]', 'conditions.and[1].field', 'conditions.and[2].value'],
    3,
    'conditions.and[0]',
  );
  // A field TikTok does not list leaves its value unjudged.
  alone(
    run({and: [{field: 'nope', operation: 'EQUAL', value: ''}]}),
    'INVALID_TIKTOK_CATALOG_SET',
    'conditions.and[0].field',
  );
});

test('TikTok catalog products: each product judged; a product with no single identifier is judged by that alone', () => {
  const full = {
    sku_id: 'a',
    title: 't',
    description: 'd',
    availability: 'IN_STOCK',
    brand: 'b',
    image_url: 'https://a.example/i.jpg',
  };
  const run = products =>
    caught(() =>
      tiktokCatalogProductFamily.assert(
        tt('/v1.3/catalog/product/upload/', {bc_id: '1', catalog_id: '2', products}),
        () => {},
      ),
    );
  together(
    run([{...full, availability: 'BAD', bogus: 1}, {}]),
    'INVALID_TIKTOK_CATALOG_PRODUCT',
    ['products[0].bogus', 'products[0].availability', 'products[1]'],
    3,
    'products[0].bogus',
  );
  // Duplicates are judged when every product held.
  alone(run([full, full]), 'INVALID_TIKTOK_CATALOG_PRODUCT', 'products');
});

test('X catalog product fields: every rule together; sale and stock rules read held values', () => {
  const e = together(
    caught(() => assertXCatalogProductFields({title: '', price: 'bad', link: 'http://x', extra_key: 1})),
    'INVALID_X_CATALOG_PRODUCT',
    ['product', 'brand', 'title', 'price', 'link'],
    undefined,
    'product',
  );
  assert.match(e.message, /Unqualified: extra_key/);
  const full = {
    id: 'i1',
    title: 't',
    description: 'd',
    availability: 'in stock',
    condition: 'new',
    price: '10.00 USD',
    link: 'https://a.example/p',
    image_link: 'https://a.example/i.jpg',
    brand: 'b',
  };
  // A sale price in a bad form leaves the lower-than-price rule unjudged.
  alone(
    caught(() => assertXCatalogProductFields({...full, sale_price: 'cheap'})),
    'INVALID_X_CATALOG_PRODUCT',
    'sale_price',
  );
  alone(
    caught(() => assertXCatalogProductFields({...full, inventory: 'many'})),
    'INVALID_X_CATALOG_PRODUCT',
    'inventory',
  );
});

test('X custom audience: unknown key, name and description together', () => {
  together(
    caught(() =>
      assertXAudience(x('POST', '/12/accounts/acc1/custom_audiences', {name: ' ', description: 5, users: []})),
    ),
    'INVALID_X_CUSTOM_AUDIENCE',
    ['body', 'name', 'description'],
    3,
    'body',
  );
});

test('X product set: the set rules and every filter together; the filters need a held type', () => {
  const path = '/12/product_catalogs/1/product_sets';
  together(
    caught(() =>
      assertXProductSet(
        x('POST', path, {
          name: ' ',
          type: 'FILTERED',
          filters: [{attribute: 'nope', operator: 'bad', value: ''}, 5],
        }),
      ),
    ),
    'INVALID_X_PRODUCT_SET',
    ['name', 'filters[0].attribute', 'filters[0].operator', 'filters[0].value', 'filters[1]'],
    5,
    'name',
  );
  alone(
    caught(() => assertXProductSet(x('POST', path, {name: 'ok', type: 'X', product_keys: ['1']}))),
    'INVALID_X_PRODUCT_SET',
    'type',
  );
});

test('X catalog: unknown key, name and user together', () => {
  together(
    caught(() => assertXCatalog(x('POST', '/12/product_catalogs', {name: ' ', extra: 1}))),
    'INVALID_X_CATALOG',
    ['body', 'name', 'user_id'],
    3,
    'body',
  );
});

test('X scheduled feed: each field of the body and the repeat rule together', () => {
  const body = {
    feed_url: 'http://x.example/f.csv',
    feed_format: 'ZIP',
    frequency: 'HOURLY',
    start_time: '25:00',
    time_zone: 'Nope',
  };
  together(
    caught(() => assertXScheduledFeed(x('POST', '/12/product_catalogs/1/scheduled_feeds', body))),
    'INVALID_X_SCHEDULED_FEED',
    ['feed_url', 'feed_format', 'start_time', 'time_zone', 'repeat'],
    5,
    'feed_url',
  );
  // A frequency that was refused leaves the repeat rule unjudged.
  alone(
    caught(() =>
      assertXScheduledFeed(
        x('POST', '/12/product_catalogs/1/scheduled_feeds', {
          ...body,
          feed_url: 'https://x.example/f.csv',
          feed_format: 'CSV',
          start_time: '01:30',
          time_zone: 'UTC',
          frequency: 'HOUR',
        }),
      ),
    ),
    'INVALID_X_SCHEDULED_FEED',
    'frequency',
  );
});

test('X tracking tag: unknown key, line item, type and URL together', () => {
  together(
    caught(() =>
      assertXTrackingTag(
        x('POST', '/12/accounts/acc1/tracking_tags', {
          line_item_id: 'BAD ID',
          tracking_tag_type: 'X',
          tracking_tag_url: 'http://a',
        }),
      ),
    ),
    'INVALID_X_TRACKING_TAG',
    ['line_item_id', 'tracking_tag_type', 'tracking_tag_url'],
    3,
    'line_item_id',
  );
});

test('X audience estimate: request, criteria and the user-ID rule together; the primary rule needs every criterion held', () => {
  const plan = criteria => ({
    ...x('POST', '/12/accounts/acc1/audience_estimate', {targeting_criteria: criteria}),
    headers: {'x-y': 'z'},
  });
  together(
    caught(() =>
      validateXAudienceEstimate(
        plan([
          {targeting_type: 'NOPE', targeting_value: 'v'},
          {targeting_type: 'FOLLOWERS_OF_USER', targeting_value: 'abc'},
        ]),
      ),
    ),
    'INVALID_X_AUDIENCE_ESTIMATE',
    ['request', 'targeting_criteria[0]', 'targeting_criteria[1].targeting_value'],
    3,
    'request',
  );
  // A criterion that was refused leaves the missing-primary rule unjudged.
  const noHeaders = criteria => ({...plan(criteria), headers: {}});
  alone(
    caught(() => validateXAudienceEstimate(noHeaders([{targeting_type: 'NOPE', targeting_value: 'v'}]))),
    'INVALID_X_AUDIENCE_ESTIMATE',
    'targeting_criteria[0]',
  );
});

test('X catalog selection: the inspection flags and the listed selection rules answer together', () => {
  together(
    caught(() => catalogInventoryRequested({inspect_other_listed_products: 'yes', absent_source_policy: 'drop'})),
    'INVALID_ARGUMENT',
    ['inspect_other_listed_products', 'absent_source_policy'],
    2,
    'inspect_other_listed_products',
  );
  // On another gateway the X-only rules do not run after the gateway refusal.
  alone(
    caught(() =>
      listedSelectionRequested({
        gateway: 'snapchat_native_action',
        catalog_id: 'x',
        requirements: {selection_source: 'listed_inventory', product_keys: []},
      }),
    ),
    'INVALID_ARGUMENT',
    'gateway',
  );
  together(
    caught(() =>
      listedSelectionRequested({
        gateway: 'x_ads_native_action',
        catalog_id: 'x',
        requirements: {selection_source: 'listed_inventory', product_keys: []},
      }),
    ),
    'INVALID_ARGUMENT',
    ['catalog_id', 'product_keys'],
    2,
    'catalog_id',
  );
  // The selection itself is judged first and alone.
  alone(
    caught(() => listedSelectionRequested({requirements: {selection_source: 'other'}})),
    'INVALID_ARGUMENT',
  );
});

test('X catalog ingestion: the request rules answer together with their own codes; a product is judged field by field', () => {
  const e = together(
    caught(() => xCatalogIngestion({catalog_id: 'bad', products: []})),
    'INVALID_X_CATALOG_IMPORT',
    ['catalog_id', 'products', 'allow_upsert'],
    3,
    'catalog_id',
  );
  assert.deepEqual(
    e.details.violations.map(v => v.code),
    ['INVALID_X_CATALOG_IMPORT', 'CATALOG_IMPORT_LIMIT', 'INVALID_X_CATALOG_IMPORT'],
  );
  // The import-limit sentence keeps its en dash, byte for byte.
  assert.equal(e.details.violations[1].message, 'Import 1–50 products per reviewed plan.');
  const a = {
    retailer_id: 'r1',
    name: 'N',
    price: '10.00',
    currency: 'USD',
    image_url: 'https://a.example/i.jpg',
    url: 'https://a.example/p',
    availability: 'in stock',
    condition: 'new',
    brand: 'B',
    description: 'D',
  };
  together(
    caught(() => xCatalogIngestion({catalog_id: '123', allow_upsert: true, products: [a, {...a, currency: 'us'}]})),
    'INVALID_X_CATALOG_IMPORT',
    ['products[1].retailer_id', 'products[1].currency'],
    2,
    'products[1].retailer_id',
  );
  const ok = {catalog_id: '123', allow_upsert: true};
  // A currency that was refused leaves the sale rule (which compares currencies) unjudged.
  alone(
    caught(() => xCatalogIngestion({...ok, products: [{...a, currency: 'usd', sale_price: '5 USD'}]})),
    'INVALID_X_CATALOG_IMPORT',
    'products[0].currency',
  );
  // Each documented code nests under the old first refusal: a bad catalog_id leads, and every entry names its own code.
  const codes = e => Object.fromEntries(e.details.violations.map(v => [v.field, v.code]));
  const product = caught(() =>
    xCatalogIngestion({catalog_id: 'bad', allow_upsert: true, products: [{...a, name: 'x'.repeat(151)}]}),
  );
  assertRefused(product, 'INVALID_X_CATALOG_IMPORT');
  assert.equal(product.details.field, 'catalog_id');
  assert.equal(codes(product)['products[0].title'], 'INVALID_X_CATALOG_PRODUCT');
  const sale = caught(() =>
    xCatalogIngestion({catalog_id: 'bad', allow_upsert: true, products: [{...a, sale_price: 'cheap'}]}),
  );
  assertRefused(sale, 'INVALID_X_CATALOG_IMPORT');
  assert.equal(codes(sale).sale_price, 'INVALID_CATALOG_SALE');
  const retire = caught(() =>
    xCatalogIngestion({
      catalog_id: 'bad',
      allow_upsert: true,
      products: [a],
      requirements: {retire_retailer_ids: ['r1'], retire_availability: 'bogus'},
    }),
  );
  assert.equal(codes(retire).retire_retailer_ids, 'INVALID_CATALOG_RETIREMENT');
  assert.ok('catalog_id' in codes(retire));
  const unknown = caught(() =>
    xCatalogIngestion({catalog_id: 'bad', allow_upsert: true, products: [{...a, bogus: 1}]}),
  );
  assertRefused(unknown, 'INVALID_X_CATALOG_IMPORT');
  assert.equal(codes(unknown)['products[0]'], 'INVALID_ARGUMENT');
});

test('TikTok custom conversion: a refused operator leaves the one-value rule unjudged', () => {
  const run = rule =>
    caught(() =>
      assertTiktokCustomConversion(tt('/v1.3/custom_conversion/create/', {}), {
        name: 'Mine',
        event_source_type: 'PIXEL',
        event_source_id: '123',
        optimization_event: 'SHOPPING',
        rules: [rule],
      }),
    );
  alone(
    run({parameter: 'BRAND', operator: 'GT', values: ['a', 'b']}),
    'INVALID_TIKTOK_CUSTOM_CONVERSION',
    'rules/0/operator',
  );
  alone(
    run({parameter: 'PRICEE', operator: 'GT', values: ['a', 'b']}),
    'INVALID_TIKTOK_CUSTOM_CONVERSION',
    'rules/0/parameter',
  );
});

test('Snapchat catalog ingestion: codes nest under the first refusal; a refused currency leaves the sale rule unjudged', () => {
  const p = {retailer_id: 'r1', name: 'n', price: '10', currency: 'USD', image_url: 'https://a.example/i.jpg'};
  const ok = {catalog_id: 'abc-123'};
  alone(
    caught(() => snapchatCatalogIngestion({...ok, products: [{...p, currency: 'usd', sale_price: '5 USD'}]})),
    'INVALID_ARGUMENT',
    'products[0].price',
  );
  const sale = caught(() => snapchatCatalogIngestion({catalog_id: 'bad id!', products: [{...p, sale_price: 'cheap'}]}));
  assertRefused(sale, 'INVALID_SNAPCHAT_CATALOG_COMPARISON');
  assert.equal(sale.details.field, 'catalog_id');
  assert.equal(sale.details.violations.find(v => v.field === 'sale_price').code, 'INVALID_CATALOG_SALE');
});
