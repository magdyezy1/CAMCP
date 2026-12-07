// r25-m8-reddit-reads (round 2.5 M8, wave 1): the Reddit v3 reads the captured registry never carried. Reference reads
// run under any bound account; an app, pixel, custom audience, creative asset or business is readable only once the
// account's own list (or a profile of it) showed it. Synthetic IDs only; every fixture follows the pinned OpenAPI
// (.mirror/VENDOR/reddit-v3.json), never the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {actionContracts} from '../dist/src/action-contracts.js';
import {redditReferenceReadActions} from '../dist/src/reddit-extensions.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const gateway = 'reddit_native_action',
  connection = '11111111-1111-4111-8111-11111111111b',
  business = '1e200a0b-4e98-32cc-dd47-3006e4c85bb2';
const none = {next_url: null, previous_url: null};
const at = '2026-11-06T00:00:00+00:00';
const asset = {
  id: 't2_profile1-IMAGE-1',
  type: 'IMAGE',
  name: 'Synthetic image',
  media: {
    url: 'https://media.example.test/a.jpg',
    permanent_url: 'https://media.example.test/a.jpg',
    height: 10,
    width: 10,
  },
};
/** What the fixture's Reddit answers, by path. */
const answers = {
  // r25-g58-live-fixes: the account record the business reads now look at first; it names no business here, so the profile gate below is the proof.
  '/api/v3/ad_accounts/t2_allowed': {data: {id: 't2_allowed', name: 'Synthetic account'}},
  '/api/v3/industries': {data: [{id: 'RETAIL_AND_ECOMMERCE', display: 'Retail & eCommerce'}]},
  '/api/v3/targeting/carriers': {data: [{id: 'VERIZON_US', name: 'Verizon', country_code: 'US'}], pagination: none},
  '/api/v3/targeting/communities': {
    data: [{id: 't5_2qhta', name: 'cats', categories: ['Animals & Pets'], subscriber_count: 10}],
    pagination: none,
  },
  '/api/v3/targeting/communities/suggestions': {
    data: [{id: 't5_2qhta', name: 'cats', categories: [], subscriber_count: 10}],
    pagination: none,
  },
  '/api/v3/targeting/devices': {data: [{make: 'Acme', model: 'Phone 1'}], pagination: none},
  '/api/v3/targeting/languages': {data: [{code: 'EN', name: 'English'}], pagination: none},
  '/api/v3/targeting/third_party_audiences': {data: [{id: 'Nielsen9320', name: 'Gamers', size: 5}], pagination: none},
  '/api/v3/third_party_trackers': {data: {click_tracker_domains: ['t.example.test'], impression_tracker_domains: []}},
  '/api/v3/channel_planning/reach': {data: [{impressions: 100, reach: 50}], pagination: none},
  '/api/v3/targeting/keyword_validations': {data: [{keyword: 'shoes', is_brand_safe: true}]},
  '/api/v3/targeting/geolocations_validations': {data: [{geolocation: {id: 'US', name: 'United States'}}]},
  '/api/v3/ad_accounts/t2_allowed/apps': {data: [{id: '310633997'}, {id: 'com.example.app'}], pagination: none},
  '/api/v3/ad_accounts/t2_allowed/pixels': {data: [{id: 'pixel_1', name: 'Pixel'}], pagination: none},
  '/api/v3/ad_accounts/t2_allowed/custom_audiences': {
    data: [{id: 'ca.1001', name: 'Audience one', type: 'CUSTOMER_LIST', ad_account_id: 't2_allowed'}],
    pagination: none,
  },
  '/api/v3/ad_accounts/t2_allowed/campaigns': {data: [{id: '555', ad_account_id: 't2_allowed'}], pagination: none},
  '/api/v3/ad_accounts/t2_allowed/profiles': {
    data: [{id: 't2_profile1', name: 'Profile', business_id: business}],
    pagination: none,
  },
  '/api/v3/apps/310633997/last_fired_at_report': {data: {mobile_conversion_install: at}},
  '/api/v3/apps/com.example.app/last_fired_at_report': {data: {}},
  '/api/v3/apps/310633997/skan_availability': {data: {}},
  '/api/v3/pixels/pixel_1/last_fired_at': {data: {purchase: at}},
  ['/api/v3/businesses/' + business + '/pixels']: {data: [{id: 'pixel_1', name: 'Pixel'}], pagination: none},
  '/api/v3/custom_audiences/ca.1001': {
    data: {id: 'ca.1001', name: 'Audience one', type: 'CUSTOMER_LIST', status: 'VALID', ad_account_id: 't2_allowed'},
  },
  '/api/v3/profiles/t2_profile1/creative_assets': {data: [{result: asset}], pagination: none},
  '/api/v3/creative_assets/t2_profile1-IMAGE-1': {data: asset},
  '/api/v3/profiles/t2_profile1/creative_assets/uploads': {data: [{id: 'upload-0001', status: 'PROCESSING_MEDIA'}]},
  '/api/v3/creative_assets/uploads/upload-0001': {data: {id: 'upload-0001', status: 'PROCESSING_MEDIA'}},
};
function fixture(t) {
  const store = new Store(':memory:', Buffer.alloc(32, 93).toString('base64'));
  t.after(() => store.close());
  const key = store.createKey({tenantId: 'reddit-reference', userId: 'reader', role: 'reader'}),
    actor = store.authenticate(key);
  store.putConnection(
    {...actor, role: 'admin'},
    {
      id: connection,
      tenantId: actor.tenantId,
      gateway,
      accounts: ['t2_allowed'],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic Reddit reader',
      scopes: ['adsread'],
      userAgent: 'server:amcp-mirror-test:0.1.0 (local mock)',
    },
    {accessToken: 'synthetic'},
  );
  const requests = [];
  let respond = url => {
    const answer = answers[decodeURIComponent(url.pathname)];
    if (!answer) throw Error('Unexpected ' + url.pathname);
    return answer;
  };
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (raw, init) => {
      const url = new URL(String(raw));
      requests.push({url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : null});
      return Response.json(respond(url));
    }),
    undefined,
    {allowWrites: false},
  );
  const read = (action, args = {}, outer = {}) =>
    service.call(
      gateway,
      {operation: 'reddit_account_ops', arguments: {action, connection_id: connection, ...args}, ...outer},
      actor,
    );
  return {requests, read, respond: fn => (respond = fn)};
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r));
  return r;
};
const account = {account_id: 't2_allowed'};

test('every new read is a native read of reddit_account_ops in the action ledger, and the list is the 21 of wave 1', () => {
  assert.equal(redditReferenceReadActions.length, 21);
  assert.equal(new Set(redditReferenceReadActions).size, 21);
  const rows = actionContracts(new Registry()).filter(
    r => r.gateway === gateway && redditReferenceReadActions.includes(r.action),
  );
  assert.equal(rows.length, 21);
  for (const row of rows) assert.equal(row.status, 'native_read', JSON.stringify(row));
});

test('reference reads are GET requests that name no account, carry no body, and mark the answer untrusted', async t => {
  const f = fixture(t);
  const cases = [
    ['LIST_INDUSTRIES', {}, '/api/v3/industries'],
    ['LIST_CARRIERS', {}, '/api/v3/targeting/carriers'],
    ['LIST_COMMUNITIES', {names: 'cats'}, '/api/v3/targeting/communities'],
    [
      'LIST_COMMUNITY_SUGGESTIONS',
      {website_url: 'https://shop.example.test'},
      '/api/v3/targeting/communities/suggestions',
    ],
    ['LIST_DEVICES', {}, '/api/v3/targeting/devices'],
    ['LIST_LANGUAGES', {}, '/api/v3/targeting/languages'],
    ['LIST_THIRD_PARTY_AUDIENCES', {}, '/api/v3/targeting/third_party_audiences'],
    ['GET_THIRD_PARTY_TRACKERS', {}, '/api/v3/third_party_trackers'],
    [
      'GET_CHANNEL_PLANNING_REACH',
      {duration_days: 7, geolocation: 'US', gender: 'ALL'},
      '/api/v3/channel_planning/reach',
    ],
  ];
  for (const [action, params, path] of cases) {
    const r = ok(await f.read(action, {...account, params}));
    const sent = f.requests.at(-1);
    assert.equal(sent.method, 'GET', action);
    assert.equal(sent.url.pathname, path, action);
    assert.equal(sent.body, null, action);
    for (const [k, v] of Object.entries(params))
      assert.equal(sent.url.searchParams.get(k), String(v), action + ' ' + k);
    // Everything under data is Reddit's text, never AMCP's.
    assert.ok(r.meta.untrusted_provider_content, action);
    assert.deepEqual(r.meta.untrusted_paths, ['data'], action);
  }
  assert.equal(f.requests.length, cases.length);
});

test('a reference read runs under a bound account only, and its page size and enums are the pinned ones', async t => {
  const f = fixture(t);
  assertRefused(await f.read('LIST_INDUSTRIES', {account_id: 't2_other'}), 'CONNECTION_REQUIRED');
  assert.equal(f.requests.length, 0);
  for (const [action, params] of [
    ['LIST_DEVICES', {'page.size': 1001}],
    ['GET_CHANNEL_PLANNING_REACH', {duration_days: 7, geolocation: 'US', 'page.size': 11}],
    ['GET_CHANNEL_PLANNING_REACH', {duration_days: 5, geolocation: 'US'}],
    ['GET_CHANNEL_PLANNING_REACH', {duration_days: 7, geolocation: 'FR'}],
  ])
    assertRefused(await f.read(action, {...account, params}), 'INVALID_PARAMETER');
  assertRefused(
    await f.read('GET_CHANNEL_PLANNING_REACH', {...account, params: {geolocation: 'US'}}),
    'MISSING_PARAMETER',
  );
  assert.equal(f.requests.length, 0);
});

test('a page token is passed on with the page size, and the next link is the pinned one', async t => {
  const f = fixture(t);
  f.respond(url =>
    url.searchParams.get('page.token')
      ? {data: [{make: 'Acme', model: 'Phone 2'}], pagination: none}
      : {
          data: [{make: 'Acme', model: 'Phone 1'}],
          pagination: {next_url: 'https://ads-api.reddit.com/api/v3/targeting/devices?page.size=1&page.token=n2'},
        },
  );
  const first = ok(await f.read('LIST_DEVICES', {...account, params: {'page.size': 1}}));
  assert.equal(first.data.data.pagination.next_url.includes('page.token=n2'), true);
  ok(await f.read('LIST_DEVICES', {...account, params: {'page.size': 1, 'page.token': 'n2'}}));
  assert.equal(f.requests[1].url.searchParams.get('page.token'), 'n2');
  assert.equal(f.requests[1].url.searchParams.get('page.size'), '1');
});

test('the two validations are POST reads with a schema-checked body and no account reference', async t => {
  const f = fixture(t),
    keywords = {data: {keywords: ['shoes']}};
  ok(await f.read('VALIDATE_KEYWORDS', {...account, payload: keywords}));
  assert.equal(f.requests[0].method, 'POST');
  assert.equal(f.requests[0].url.pathname, '/api/v3/targeting/keyword_validations');
  assert.deepEqual(f.requests[0].body, keywords);
  const geo = ok(
    await f.read('VALIDATE_GEOLOCATIONS', {...account, payload: {data: {geolocation_ids: ['US', 'US-CA']}}}),
  );
  assert.equal(f.requests[1].url.pathname, '/api/v3/targeting/geolocations_validations');
  assert.ok(geo.meta.untrusted_provider_content);
  // Not the pinned schema: nothing is sent.
  assertRefused(await f.read('VALIDATE_KEYWORDS', {...account, payload: {data: {}}}), 'INVALID_VENDOR_BODY');
  assertRefused(
    await f.read('VALIDATE_GEOLOCATIONS', {...account, payload: {data: {cities: []}}}),
    'INVALID_VENDOR_BODY',
  );
  assertRefused(await f.read('VALIDATE_KEYWORDS', {account_id: 't2_other', payload: keywords}), 'CONNECTION_REQUIRED');
  assert.equal(f.requests.length, 2);
});

test('apps of the account: its path names it, a foreign account is refused, and only a listed app is readable by ID', async t => {
  const f = fixture(t);
  assertRefused(await f.read('LIST_APPS_BY_AD_ACCOUNT', {params: {ad_account_id: 't2_other'}}), 'CONNECTION_REQUIRED');
  assert.equal(f.requests.length, 0);
  // Before the list: no ownership, and the refusal names the read that proves it.
  const before = await f.read('GET_APP_LAST_FIRED_AT', {...account, params: {app_id: '310633997'}});
  assertRefused(before, 'RESOURCE_SCOPE_REQUIRED');
  assert.equal(before.error.details.ownership_reads[0].arguments.arguments.action, 'LIST_APPS_BY_AD_ACCOUNT');
  assert.equal(f.requests.length, 0);
  ok(await f.read('LIST_APPS_BY_AD_ACCOUNT', {params: {ad_account_id: 't2_allowed', 'page.size': 5}}));
  assert.equal(f.requests[0].url.pathname, '/api/v3/ad_accounts/t2_allowed/apps');
  assert.equal(f.requests[0].url.searchParams.get('page.size'), '5');
  const last = ok(await f.read('GET_APP_LAST_FIRED_AT', {...account, params: {app_id: '310633997'}}));
  assert.equal(last.data.data.data.mobile_conversion_install, at);
  assert.equal(f.requests[1].url.pathname, '/api/v3/apps/310633997/last_fired_at_report');
  // A store-package ID carries dots and is owned the same way; an app the list did not show stays refused.
  ok(await f.read('GET_APP_LAST_FIRED_AT', {...account, params: {app_id: 'com.example.app'}}));
  assertRefused(
    await f.read('GET_APP_LAST_FIRED_AT', {...account, params: {app_id: '999'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  assert.equal(f.requests.length, 3);
});

test('SKAdNetwork availability needs the app, and a campaign or ad group it names must be the account’s own too', async t => {
  const f = fixture(t);
  ok(await f.read('LIST_APPS_BY_AD_ACCOUNT', {params: {ad_account_id: 't2_allowed'}}));
  ok(await f.read('GET_SKAN_AVAILABILITY', {...account, params: {app_id: '310633997'}}));
  assert.equal(f.requests[1].url.pathname, '/api/v3/apps/310633997/skan_availability');
  const foreign = await f.read('GET_SKAN_AVAILABILITY', {
    ...account,
    params: {app_id: '310633997', campaign_id: '555'},
  });
  assertRefused(foreign, 'RESOURCE_SCOPE_REQUIRED');
  assert.equal(f.requests.length, 2);
  ok(await f.read('LIST_CAMPAIGNS', {params: {ad_account_id: 't2_allowed'}}, {operation: 'reddit_campaign_ops'}));
  ok(await f.read('GET_SKAN_AVAILABILITY', {...account, params: {app_id: '310633997', campaign_id: '555'}}));
  assert.equal(f.requests.at(-1).url.searchParams.get('campaign_id'), '555');
  assertRefused(
    await f.read('GET_SKAN_AVAILABILITY', {...account, params: {app_id: '310633997', ad_group_id: '777'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
});

test('a pixel’s last event and a custom audience are readable once the account listed them, never before', async t => {
  const f = fixture(t);
  assertRefused(
    await f.read('GET_PIXEL_LAST_FIRED_AT', {...account, params: {pixel_id: 'pixel_1'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  assertRefused(
    await f.read('GET_CUSTOM_AUDIENCE', {...account, params: {audience_id: 'ca.1001'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  assert.equal(f.requests.length, 0);
  ok(await f.read('LIST_PIXELS', {params: {ad_account_id: 't2_allowed'}}));
  ok(await f.read('LIST_CUSTOM_AUDIENCES', {params: {ad_account_id: 't2_allowed'}}));
  const pixel = ok(await f.read('GET_PIXEL_LAST_FIRED_AT', {...account, params: {pixel_id: 'pixel_1'}}));
  assert.equal(pixel.data.data.data.purchase, at);
  const audience = ok(await f.read('GET_CUSTOM_AUDIENCE', {...account, params: {audience_id: 'ca.1001'}}));
  assert.equal(audience.data.data.data.id, 'ca.1001');
  assert.equal(f.requests.at(-1).url.pathname, '/api/v3/custom_audiences/ca.1001');
  assertRefused(
    await f.read('GET_CUSTOM_AUDIENCE', {...account, params: {audience_id: 'ca.2002'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  // A listed audience of another account is no ownership (the row names its own account).
  f.respond(() => ({
    data: [{id: 'ca.3003', name: 'Foreign audience', type: 'LOOKALIKE', ad_account_id: 't2_other'}],
    pagination: none,
  }));
  ok(await f.read('LIST_CUSTOM_AUDIENCES', {params: {ad_account_id: 't2_allowed'}}));
  assertRefused(
    await f.read('GET_CUSTOM_AUDIENCE', {...account, params: {audience_id: 'ca.3003'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
});

test('a business’s pixels open only through a profile of the account that names it, and nothing else of the business opens', async t => {
  const f = fixture(t);
  const before = await f.read('LIST_PIXELS_BY_BUSINESS', {...account, params: {business_id: business}});
  assertRefused(before, 'RESOURCE_SCOPE_REQUIRED');
  assert.equal(before.error.details.ownership_reads[0].arguments.arguments.action, 'LIST_PROFILES_BY_AD_ACCOUNT');
  ok(await f.read('LIST_PROFILES_BY_AD_ACCOUNT', {params: {ad_account_id: 't2_allowed'}}));
  ok(await f.read('LIST_PIXELS_BY_BUSINESS', {...account, params: {business_id: business}}));
  assert.equal(f.requests.at(-1).url.pathname, '/api/v3/businesses/' + business + '/pixels');
  // Another business is refused, and so is every other read of this business (negative test: that gate did not move).
  assertRefused(
    await f.read('LIST_PIXELS_BY_BUSINESS', {...account, params: {business_id: 'another-business'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  for (const action of ['GET_BUSINESS', 'LIST_AD_ACCOUNTS_BY_BUSINESS', 'LIST_PROFILES_BY_BUSINESS'])
    assertRefused(await f.read(action, {...account, params: {business_id: business}}), 'RESOURCE_SCOPE_REQUIRED');
  // The profile list and the pixels read, plus the account record read before each business read that is sent (r25-g58-live-fixes).
  assert.equal(f.requests.length, 5);
});

test('creative assets and uploads are readable only through a profile of the account and the IDs its lists showed', async t => {
  const f = fixture(t);
  assertRefused(
    await f.read('LIST_CREATIVE_ASSETS', {...account, params: {profile_id: 't2_profile1'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  assertRefused(
    await f.read('LIST_CREATIVE_ASSET_UPLOADS', {...account, params: {profile_id: 't2_profile1', id: ['upload-0001']}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  assert.equal(f.requests.length, 0);
  ok(await f.read('LIST_PROFILES_BY_AD_ACCOUNT', {params: {ad_account_id: 't2_allowed'}}));
  // An asset by ID before any list showed it.
  assertRefused(
    await f.read('GET_CREATIVE_ASSET', {...account, params: {creative_asset_id: asset.id}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  ok(
    await f.read('LIST_CREATIVE_ASSETS', {
      ...account,
      params: {profile_id: 't2_profile1', types: ['IMAGE'], aspect_ratios: ['1:1', '4:5'], name: 'Synthetic'},
    }),
  );
  const listed = f.requests.at(-1).url;
  assert.equal(listed.pathname, '/api/v3/profiles/t2_profile1/creative_assets');
  assert.deepEqual(listed.searchParams.getAll('types'), ['IMAGE']);
  assert.equal(listed.searchParams.get('aspect_ratios'), '1:1,4:5');
  const one = ok(await f.read('GET_CREATIVE_ASSET', {...account, params: {creative_asset_id: asset.id}}));
  assert.equal(one.data.data.data.id, asset.id);
  assert.ok(one.meta.untrusted_provider_content);
  // Another profile's library, and an asset the list never showed.
  assertRefused(
    await f.read('LIST_CREATIVE_ASSETS', {...account, params: {profile_id: 't2_other'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  assertRefused(
    await f.read('GET_CREATIVE_ASSET', {...account, params: {creative_asset_id: 'x-IMAGE-9'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  // "uploads" is the upload namespace, never an asset ID.
  assertRefused(
    await f.read('GET_CREATIVE_ASSET', {...account, params: {creative_asset_id: 'uploads'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  // An upload by ID needs the profile's own upload list to have shown it.
  assertRefused(
    await f.read('GET_CREATIVE_ASSET_UPLOAD', {...account, params: {id: 'upload-0001'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  ok(
    await f.read('LIST_CREATIVE_ASSET_UPLOADS', {...account, params: {profile_id: 't2_profile1', id: ['upload-0001']}}),
  );
  assert.equal(f.requests.at(-1).url.searchParams.get('id'), 'upload-0001');
  ok(await f.read('GET_CREATIVE_ASSET_UPLOAD', {...account, params: {id: 'upload-0001'}}));
  assert.equal(f.requests.at(-1).url.pathname, '/api/v3/creative_assets/uploads/upload-0001');
  assertRefused(
    await f.read('GET_CREATIVE_ASSET_UPLOAD', {...account, params: {id: 'upload-0002'}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
});
