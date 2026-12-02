import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {AssetDiscovery} from '../dist/server/asset-discovery.js';
import {platforms} from '../dist/server/platform-oauth.js';

// r25-auto-attach package B (owner 2026-12-01): the account-scoped asset kinds of Google Ads, Microsoft Advertising,
// LinkedIn, Reddit, Apple Ads, DV360 and X, through the website's public discovery entry point with a synthetic fake
// provider. Rule 2: an asset is attached to an account only when the platform's read made for that account names it.
// Every provider answer here follows the provider's documented shape (see the citations in src/<provider>-login.ts).

const master = Buffer.alloc(32, 43).toString('base64'),
  owner = {tenantId: 'attached-kinds', userId: 'owner', role: 'admin'};
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json'}});

/** One discovery of `kinds` over one stored login; `answer(url, init, body)` is the provider, every request recorded. */
async function run(connection, credentials, kinds, answer) {
  const store = new Store(':memory:', master),
    sent = [];
  store.putConnection(
    owner,
    {tenantId: owner.tenantId, enabled: false, isDefault: true, label: 'Synthetic login', scopes: [], ...connection},
    credentials,
  );
  const discovery = new AssetDiscovery(store, async (url, init) => {
    const u = new URL(String(url)),
      body = typeof init?.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : undefined,
      headers = Object.fromEntries(new Headers(init?.headers));
    sent.push({method: init?.method ?? 'GET', path: u.pathname, search: u.search, headers, body});
    return answer(u, init, body) ?? json({}, 404);
  });
  try {
    const groups = (await discovery.sync(store.listConnections(owner.tenantId)[0], kinds)).groups;
    return {groups, sent};
  } finally {
    store.close();
  }
}
const ids = group => group.assets.map(a => a.id);
const only = (groups, kind) => groups.find(g => g.kind === kind);

test('every new kind is declared by its platform, once', () => {
  const kinds = Object.fromEntries(platforms.map(p => [p.id, p.assetKinds]));
  assert.deepEqual(kinds.google.slice(1), [
    'conversion_actions',
    'merchant_center_links',
    'ga4_links',
    'youtube_channel_links',
  ]);
  assert.deepEqual(kinds.microsoft.slice(1), ['uet_tags', 'conversion_goals']);
  assert.deepEqual(kinds.linkedin.slice(1), ['organizations', 'insight_tags', 'conversion_rules', 'lead_forms']);
  // r25-auto-xrg: each ad account's funding instruments are attached too (kind `funding_instruments`, last; tests/xrg-attached-kinds.test.mjs).
  assert.deepEqual(kinds.reddit.slice(1), ['pixels', 'profiles', 'apps', 'lead_forms', 'funding_instruments']);
  assert.deepEqual(kinds.apple.slice(1), ['apps']);
  assert.deepEqual(kinds.dv360.slice(1), ['channels', 'floodlight_groups', 'floodlight_activities']);
  for (const p of platforms) assert.equal(new Set(p.assetKinds).size, p.assetKinds.length, p.id);
});

const needAccount = [
  ['google_ads_native_action', 'conversion_actions', {developerToken: 'dev'}],
  ['microsoft_ads_native_action', 'uet_tags', {developerToken: 'dev'}],
  ['linkedin_native_action', 'insight_tags', {}],
  ['reddit_native_action', 'pixels', {}],
  ['apple_ads_native_action', 'apps', {}],
  ['dv360_native_action', 'channels', {}],
];
for (const [gateway, kind, extra] of needAccount)
  test(gateway + ' ' + kind + ' needs a selected account first, and sends nothing without one', async () => {
    const {groups, sent} = await run(
      {id: 'none-' + kind, gateway, accounts: []},
      {accessToken: 'at', ...extra},
      [kind],
      () => json({}),
    );
    assert.equal(groups[0].complete, false);
    assert.equal(groups[0].diagnostics[0].code, 'SELECT_ACCOUNT_FIRST');
    assert.deepEqual(sent, []);
  });

test('Google Ads: conversion actions, Merchant Center links, GA4 properties and YouTube channels of the selected customer', async () => {
  const {groups, sent} = await run(
    {id: 'g-kinds', gateway: 'google_ads_native_action', accounts: ['123'], accountLoginCustomers: {123: '900'}},
    {accessToken: 'at', developerToken: 'dev'},
    ['conversion_actions', 'merchant_center_links', 'ga4_links', 'youtube_channel_links'],
    (u, _i, body) => {
      if (u.pathname !== '/v25/customers/123/googleAds:search') return;
      const q = body.query;
      if (q.includes('google_analytics_4_settings'))
        return json({
          results: [
            {conversionAction: {id: '5', googleAnalytics4Settings: {propertyId: '4455', propertyName: 'Site'}}},
            {conversionAction: {id: '6', googleAnalytics4Settings: {propertyId: '4455', propertyName: 'Site'}}},
            {conversionAction: {id: '7'}},
          ],
        });
      if (q.includes('FROM conversion_action'))
        return json({results: [{conversionAction: {id: '5', name: 'Purchase', status: 'ENABLED'}}]});
      if (q.includes('FROM product_link'))
        return json({results: [{productLink: {type: 'MERCHANT_CENTER', merchantCenter: {merchantCenterId: '777'}}}]});
      if (q.includes('FROM data_link'))
        return json({results: [{dataLink: {youtubeVideo: {channelId: 'UCsynthetic', videoId: 'v'}}}]});
    },
  );
  assert.deepEqual(
    groups.map(g => [g.kind, g.complete, ids(g)]),
    [
      ['conversion_actions', true, ['5']],
      ['merchant_center_links', true, ['123~777']],
      ['ga4_links', true, ['123~4455']],
      ['youtube_channel_links', true, ['123~UCsynthetic']],
    ],
  );
  const a = only(groups, 'merchant_center_links').assets[0];
  assert.deepEqual([a.parentId, a.providerId, a.name], ['123', '777', 'Merchant Center 777']);
  assert.match(a.proof, /^POST \/v25\/customers\/\{customer\}\/googleAds:search FROM product_link/);
  assert.ok(Number.isSafeInteger(a.proofReadAt));
  // Each request is the selected customer's own, through the manager route its sync recorded.
  assert.equal(sent.length, 4);
  assert.ok(sent.every(s => s.headers['login-customer-id'] === '900'));
});

test('Google Ads: a customer that cannot be read is a diagnostic; the other customer keeps its assets', async () => {
  const {groups} = await run(
    {
      id: 'g-partial',
      gateway: 'google_ads_native_action',
      accounts: ['123', '124'],
      accountLoginCustomers: {123: '900', 124: '900'},
    },
    {accessToken: 'at', developerToken: 'dev'},
    ['conversion_actions'],
    u => {
      if (u.pathname === '/v25/customers/123/googleAds:search')
        return json({results: [{conversionAction: {id: '5', name: 'Purchase'}}]});
      if (u.pathname === '/v25/customers/124/googleAds:search')
        return json({error: {code: 403, message: 'denied', status: 'PERMISSION_DENIED'}}, 403);
    },
  );
  assert.equal(groups[0].complete, false);
  assert.deepEqual(ids(groups[0]), ['5']);
  assert.equal(groups[0].diagnostics.length, 1);
  assert.equal(groups[0].diagnostics[0].account_id, '124');
});

test('Microsoft Advertising: UET tags are attached only to the accounts the tag is shared with; goals by the account header', async () => {
  const {groups, sent} = await run(
    {id: 'ms-kinds', gateway: 'microsoft_ads_native_action', accounts: ['123'], accountCustomers: {123: '55'}},
    {accessToken: 'at', developerToken: 'dev'},
    ['uet_tags', 'conversion_goals'],
    u => {
      if (u.pathname === '/CampaignManagement/v13/UetTags/QueryByIds')
        return json({
          UetTags: [
            {
              Id: '31',
              Name: 'Shared tag',
              TrackingStatus: 'Active',
              CustomerShare: {OwnerCustomerId: '55', CustomerAccountShares: [{AccountId: '123', CustomerId: '55'}]},
            },
            {
              Id: '32',
              Name: 'Another account only',
              CustomerShare: {OwnerCustomerId: '55', CustomerAccountShares: [{AccountId: '999', CustomerId: '55'}]},
            },
            {Id: '33', Name: 'No share information'},
            null,
          ],
          PartialErrors: [],
        });
      if (u.pathname === '/CampaignManagement/v13/ConversionGoals/QueryByIds')
        return json({
          ConversionGoals: [{Id: '41', Name: 'Signup', Status: 'Active', Type: 'Url'}, null],
          PartialErrors: [],
        });
    },
  );
  assert.deepEqual(
    groups.map(g => [g.kind, g.complete, ids(g)]),
    [
      ['uet_tags', true, ['123~31']],
      ['conversion_goals', true, ['41']],
    ],
  );
  assert.equal(only(groups, 'uet_tags').assets[0].providerId, '31');
  assert.ok(sent.every(s => s.headers.customeraccountid === '123' && s.headers.customerid === '55'));
  assert.deepEqual(sent[0].body, {TagIds: null, ReturnAdditionalFields: 'CustomerShare'});
});

test('Microsoft Advertising: a partial error of the read fails the kind, never attaches a half answer', async () => {
  const {groups} = await run(
    {id: 'ms-partial', gateway: 'microsoft_ads_native_action', accounts: ['123'], accountCustomers: {123: '55'}},
    {accessToken: 'at', developerToken: 'dev'},
    ['conversion_goals'],
    () => json({ConversionGoals: [{Id: '41', Name: 'Signup'}], PartialErrors: [{Code: 1, Message: 'x'}]}),
  );
  assert.equal(groups[0].complete, false);
  assert.deepEqual(ids(groups[0]), []);
});

const urn = '123';
test('LinkedIn: the account’s organization, Insight Tags, conversion rules and lead forms, by its own finders', async () => {
  const sponsored = 'urn:li:sponsoredAccount:' + urn;
  const {groups, sent} = await run(
    {id: 'li-kinds', gateway: 'linkedin_native_action', accounts: [urn], scopes: ['r_ads']},
    {accessToken: 'at'},
    ['organizations', 'insight_tags', 'conversion_rules', 'lead_forms'],
    u => {
      if (u.pathname === '/rest/adAccounts/' + urn) return json({id: 123, reference: 'urn:li:organization:2414183'});
      if (u.pathname === '/rest/insightTags')
        return json({elements: [{id: 88, name: 'Tag'}], paging: {start: 0, count: 10}});
      if (u.pathname === '/rest/conversions')
        return json({
          elements: [{id: 91, name: 'Rule', enabled: true, account: sponsored}],
          paging: {start: 0, count: 100, total: 1, links: []},
        });
      if (u.pathname === '/rest/leadForms')
        return json({
          elements: [{id: 71, name: 'Form', state: 'DRAFT', owner: {sponsoredAccount: sponsored}}],
          paging: {start: 0, count: 100, total: 1, links: []},
        });
    },
  );
  assert.deepEqual(
    groups.map(g => [g.kind, g.complete, ids(g)]),
    [
      ['organizations', true, ['123~2414183']],
      ['insight_tags', true, ['123~88']],
      ['conversion_rules', true, ['91']],
      ['lead_forms', true, ['71']],
    ],
  );
  assert.equal(only(groups, 'conversion_rules').assets[0].status, 'ENABLED');
  assert.equal(only(groups, 'lead_forms').assets[0].status, 'DRAFT');
  assert.ok(sent.every(s => /^\d{6}$/.test(s.headers['linkedin-version'])));
  const finders = sent.filter(s => s.path !== '/rest/adAccounts/' + urn).map(s => s.search);
  assert.ok(finders[0].includes('q=account') && decodeURIComponent(finders[0]).includes(sponsored));
  assert.ok(
    finders[2].includes('q=owner') && decodeURIComponent(finders[2]).includes('(sponsoredAccount:' + sponsored),
  );
});

test('LinkedIn: a person-referenced account has no organization; a row of another account is refused, never attached', async () => {
  const sponsored = 'urn:li:sponsoredAccount:' + urn;
  const {groups} = await run(
    {id: 'li-neg', gateway: 'linkedin_native_action', accounts: [urn], scopes: ['r_ads']},
    {accessToken: 'at'},
    ['organizations', 'conversion_rules', 'lead_forms'],
    u => {
      if (u.pathname === '/rest/adAccounts/' + urn) return json({id: 123, reference: 'urn:li:person:abc'});
      if (u.pathname === '/rest/conversions')
        return json({
          elements: [{id: 91, name: 'Foreign', account: 'urn:li:sponsoredAccount:999'}],
          paging: {start: 0, count: 100, total: 1, links: []},
        });
      if (u.pathname === '/rest/leadForms')
        return json({
          elements: [{id: 71, name: 'Org form', owner: {organization: 'urn:li:organization:1'}}],
          paging: {start: 0, count: 100, total: 1, links: []},
        });
    },
  );
  assert.deepEqual(
    groups.map(g => [g.kind, g.complete, ids(g)]),
    [
      ['organizations', true, []],
      ['conversion_rules', false, []],
      ['lead_forms', false, []],
    ],
  );
  assert.deepEqual(
    only(groups, 'conversion_rules').diagnostics.map(d => d.code),
    ['ASSET_ID_INVALID'],
  );
});

test('Reddit: pixels, profiles, apps and lead forms through the ad account’s own edges', async () => {
  const {groups, sent} = await run(
    {
      id: 'rd-kinds',
      gateway: 'reddit_native_action',
      accounts: ['a2_synthetic'],
      userAgent: 'amcp-test/1.0 (by /u/synthetic)',
    },
    {accessToken: 'at'},
    ['pixels', 'profiles', 'apps', 'lead_forms'],
    u => {
      const edge = /^\/api\/v3\/ad_accounts\/a2_synthetic\/([a-z_]+)$/.exec(u.pathname)?.[1];
      const rows = {
        pixels: [{id: 'px_1', name: 'Pixel', business_id: 'b1'}],
        profiles: [{id: 't2_p1', name: 'Profile', business_id: 'b1'}],
        apps: [{id: 'app_1'}],
        lead_gen_forms: [{id: 'lf_1', name: 'Form', ad_account_id: 'a2_synthetic'}],
      }[edge];
      if (rows) return json({data: rows, pagination: {}});
    },
  );
  assert.deepEqual(
    groups.map(g => [g.kind, g.complete, ids(g), g.assets[0]?.parentId]),
    [
      ['pixels', true, ['px_1'], 'a2_synthetic'],
      ['profiles', true, ['t2_p1'], 'a2_synthetic'],
      ['apps', true, ['app_1'], 'a2_synthetic'],
      ['lead_forms', true, ['lf_1'], 'a2_synthetic'],
    ],
  );
  assert.equal(sent.length, 4);
});

test('Reddit: a lead form of another ad account is refused', async () => {
  const {groups} = await run(
    {
      id: 'rd-neg',
      gateway: 'reddit_native_action',
      accounts: ['a2_synthetic'],
      userAgent: 'amcp-test/1.0 (by /u/synthetic)',
    },
    {accessToken: 'at'},
    ['lead_forms'],
    () => json({data: [{id: 'lf_9', name: 'Foreign', ad_account_id: 'a2_other'}], pagination: {}}),
  );
  assert.equal(groups[0].complete, false);
  assert.deepEqual(ids(groups[0]), []);
});

test('Apple Ads: the apps the account owns, paged by offset, under the account’s own context', async () => {
  const rows = n => Array.from({length: n}, (_, i) => ({adamId: 1000 + i, appName: 'App ' + i}));
  const {groups, sent} = await run(
    {id: 'ap-kinds', gateway: 'apple_ads_native_action', accounts: ['123']},
    {accessToken: 'at'},
    ['apps'],
    u => {
      if (u.pathname !== '/v1/search/apps') return;
      return json({data: u.searchParams.get('offset') === '0' ? rows(100) : [{adamId: 5000, appName: 'Last'}]});
    },
  );
  assert.equal(groups[0].complete, true);
  assert.equal(groups[0].assets.length, 101);
  assert.equal(groups[0].assets[0].parentId, '123');
  assert.deepEqual(
    sent.map(s => s.search),
    ['?returnOwnedApps=true&limit=100&offset=0', '?returnOwnedApps=true&limit=100&offset=100'],
  );
  assert.ok(sent.every(s => s.headers['x-ap-context'] === 'adAccountId=123;'));
});

test('Apple Ads: an app row without a numeric adamId is refused', async () => {
  const {groups} = await run(
    {id: 'ap-neg', gateway: 'apple_ads_native_action', accounts: ['123']},
    {accessToken: 'at'},
    ['apps'],
    () => json({data: [{adamId: 'not-a-number', appName: 'Bad'}]}),
  );
  assert.equal(groups[0].complete, false);
  assert.equal(groups[0].diagnostics[0].code, 'ASSET_ID_INVALID');
});

test('DV360: channels of the advertiser; Floodlight group and activities only where an activity names the advertiser', async () => {
  const answer = (cm, activities) => u => {
    if (u.pathname === '/v4/advertisers/123')
      return json({
        advertiserId: '123',
        partnerId: '77',
        adServerConfig: cm ? {cmHybridConfig: {cmFloodlightConfigId: '900'}} : {thirdPartyOnlyConfig: {}},
      });
    if (u.pathname === '/v4/advertisers/123/channels')
      return json({channels: [{channelId: '5', advertiserId: '123', displayName: 'Channel'}]});
    if (u.pathname === '/v4/floodlightGroups/900') return json({floodlightGroupId: '900', displayName: 'Group'});
    if (u.pathname === '/v4/floodlightGroups/900/floodlightActivities') return json({floodlightActivities: activities});
  };
  const kinds = ['channels', 'floodlight_groups', 'floodlight_activities'];
  const mine = {
    floodlightActivityId: '31',
    displayName: 'Buy',
    advertiserIds: ['123', '124'],
    servingStatus: 'ENABLED',
  };
  const theirs = {floodlightActivityId: '32', displayName: 'Other', advertiserIds: ['999']};
  const {groups, sent} = await run(
    {id: 'dv-kinds', gateway: 'dv360_native_action', accounts: ['123']},
    {accessToken: 'at'},
    kinds,
    answer(true, [mine, theirs]),
  );
  assert.deepEqual(
    groups.map(g => [g.kind, g.complete, ids(g)]),
    [
      ['channels', true, ['5']],
      ['floodlight_groups', true, ['123~900']],
      ['floodlight_activities', true, ['123~31']],
    ],
  );
  assert.ok(sent.some(s => s.path === '/v4/floodlightGroups/900' && s.search.includes('partnerId=77')));
  // No activity names the advertiser, or the advertiser names no CM360 configuration: nothing is attached.
  const none = await run(
    {id: 'dv-none', gateway: 'dv360_native_action', accounts: ['123']},
    {accessToken: 'at'},
    kinds.slice(1),
    answer(true, [theirs]),
  );
  assert.deepEqual(
    none.groups.map(g => [g.complete, ids(g)]),
    [
      [true, []],
      [true, []],
    ],
  );
  const third = await run(
    {id: 'dv-third', gateway: 'dv360_native_action', accounts: ['123']},
    {accessToken: 'at'},
    kinds.slice(1),
    answer(false, []),
  );
  assert.deepEqual(
    third.groups.map(g => [g.complete, ids(g)]),
    [
      [true, []],
      [true, []],
    ],
  );
  assert.ok(third.sent.every(s => s.path === '/v4/advertisers/123'));
});

test('DV360: a channel of another advertiser is refused', async () => {
  const {groups} = await run(
    {id: 'dv-neg', gateway: 'dv360_native_action', accounts: ['123']},
    {accessToken: 'at'},
    ['channels'],
    () => json({channels: [{channelId: '5', advertiserId: '999', displayName: 'Foreign'}]}),
  );
  assert.equal(groups[0].complete, false);
  assert.deepEqual(ids(groups[0]), []);
});

test('X: the existing account edges record the read that proved them', async () => {
  const {groups} = await run(
    {id: 'x-proof', gateway: 'x_ads_native_action', accounts: ['abc1']},
    {consumerKey: 'ck', consumerSecret: 'cs', accessToken: 'at', tokenSecret: 'ts'},
    ['profiles', 'pixels', 'mobile_apps'],
    u => {
      if (u.pathname === '/12/accounts/abc1/promotable_users')
        return json({data: [{user_id: '42', screen_name: 'brand'}]});
      if (u.pathname === '/12/accounts/abc1/website_tags') return json({data: [{id: 'tag-1', name: 'Site tag'}]});
      if (u.pathname === '/12/accounts/abc1/app_lists') return json({data: [{id: 'list-1', name: 'Apps'}]});
    },
  );
  assert.deepEqual(
    groups.map(g => g.assets.map(a => [a.id, a.parentId, a.proof])),
    [
      [['42', 'abc1', 'GET /12/accounts/{account_id}/promotable_users']],
      [['tag-1', 'abc1', 'GET /12/accounts/{account_id}/website_tags']],
      [['list-1', 'abc1', 'GET /12/accounts/{account_id}/app_lists']],
    ],
  );
});
