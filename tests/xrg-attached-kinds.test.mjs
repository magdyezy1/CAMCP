// r25-auto-xrg: what the login's automatic run attaches for the one-candidate rule of X, Reddit and Google Ads. The new kind `funding_instruments` (X and
// Reddit; billing data: only an ID, a type, a currency and whether it can fund are kept, never a name, description, amount, limit or card text), the
// facts of an X promotable user (its `user_id`, which a catalog's `user_id` is, and its type), and the Merchant Center query that the write's live proof
// reads again. A synthetic provider answers; every row carries sentinel strings in each field that must never be kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {AssetDiscovery} from '../dist/server/asset-discovery.js';
import {attachKinds, platform} from '../dist/server/platform-oauth.js';
import {merchantLinkQuery} from '../dist/src/google-ads-attached.js';

const master = Buffer.alloc(32, 44).toString('base64'),
  owner = {tenantId: 'xrg-kinds', userId: 'owner', role: 'admin'},
  json = (value, status = 200) =>
    new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json'}});
// What no attachment, answer, sentence or log may ever hold: a funding instrument's name, description (card text), limit and amounts.
const secrets = ['SENTINEL-NAME', 'SENTINEL-CARD Visa ending in 0650', '918273645', '564738291'],
  leaks = text => secrets.filter(s => text.includes(s));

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
      body = typeof init?.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : undefined;
    sent.push({method: init?.method ?? 'GET', path: u.pathname, search: u.search, body});
    return answer(u, init, body) ?? json({}, 404);
  });
  try {
    const groups = (await discovery.sync(store.listConnections(owner.tenantId)[0], kinds)).groups;
    return {groups, sent};
  } finally {
    store.close();
  }
}
const stored = asset => JSON.parse(JSON.stringify(asset));

test('X and Reddit attach the funding instruments of each account, last', () => {
  assert.equal(platform('x').assetKinds.at(-1), 'funding_instruments');
  assert.equal(platform('reddit').assetKinds.at(-1), 'funding_instruments');
  assert.deepEqual(attachKinds(platform('x')), ['profiles', 'pixels', 'mobile_apps', 'funding_instruments']);
  assert.deepEqual(attachKinds(platform('reddit')), [
    'pixels',
    'profiles',
    'apps',
    'lead_forms',
    'funding_instruments',
  ]);
  for (const id of ['x', 'reddit']) assert.equal(new Set(platform(id).assetKinds).size, platform(id).assetKinds.length);
});

test('Reddit: an ad account’s funding instruments keep an ID, a currency and whether they can serve, and nothing of the billing detail', async () => {
  const row = (id, extra = {}) => ({
    id,
    name: 'SENTINEL-NAME ' + id,
    currency: 'USD',
    credit_limit: 918273645,
    billable_amount: 564738291,
    start_time: null,
    end_time: null,
    is_servable: true,
    reasons_not_servable: [],
    invoice_group_status: 'ELIGIBLE',
    authorize_status: 'APPROVED',
    ...extra,
  });
  const {groups, sent} = await run(
    {
      id: 'rd-fi',
      gateway: 'reddit_native_action',
      accounts: ['a2_synthetic'],
      userAgent: 'amcp-test/1.0 (by /u/synthetic)',
    },
    {accessToken: 'at'},
    ['funding_instruments'],
    u => {
      if (u.pathname !== '/api/v3/ad_accounts/a2_synthetic/funding_instruments') return;
      return json({
        data: [
          row('fi_ok'),
          row('fi_spent', {is_servable: false, reasons_not_servable: ['CREDIT_LINE_EXHAUSTED']}),
          row('fi_ended', {end_time: '2020-01-01T00:00:00Z'}),
          row('fi_later', {end_time: '2999-01-01T00:00:00Z'}),
          row('fi_typed', {type: 'SELF_SERVE'}),
          // A type that is not a code (card text) is dropped, never kept as a label.
          row('fi_card', {type: 'SENTINEL-CARD Visa ending in 0650'}),
        ],
        pagination: {},
      });
    },
  );
  // The instruments in effect now are asked for, by the documented mode.
  assert.equal(new URLSearchParams(sent[0].search).get('mode'), 'ACTIVE');
  assert.equal(groups[0].complete, true);
  assert.deepEqual(
    groups[0].assets.map(a => [a.id, a.name, a.facts]),
    [
      ['fi_ok', 'USD', {currency: 'USD', able_to_fund: 'true'}],
      ['fi_spent', 'USD', {currency: 'USD', able_to_fund: 'false'}],
      ['fi_ended', 'USD', {currency: 'USD', able_to_fund: 'false'}],
      ['fi_later', 'USD', {currency: 'USD', able_to_fund: 'true'}],
      ['fi_typed', 'SELF_SERVE USD', {type: 'SELF_SERVE', currency: 'USD', able_to_fund: 'true'}],
      ['fi_card', 'USD', {currency: 'USD', able_to_fund: 'true'}],
    ],
  );
  const a = stored(groups[0].assets[0]);
  assert.deepEqual(Object.keys(a).sort(), [
    'facts',
    'id',
    'kind',
    'name',
    'parentId',
    'proof',
    'proofReadAt',
    'providerId',
    'source',
  ]);
  assert.equal(a.parentId, 'a2_synthetic');
  assert.equal(a.proof, 'GET /api/v3/ad_accounts/{id}/funding_instruments');
  assert.deepEqual(leaks(JSON.stringify(groups)), []);
});

test('X: an account’s funding instruments keep an ID, a type, a currency and whether they can fund, and nothing of the billing detail', async () => {
  const row = (id, extra = {}) => ({
    id,
    account_id: 'abc1',
    entity_status: 'ACTIVE',
    able_to_fund: true,
    reasons_not_able_to_fund: [],
    currency: 'USD',
    type: 'CREDIT_CARD',
    description: 'SENTINEL-CARD Visa ending in 0650',
    name: 'SENTINEL-NAME ' + id,
    credit_limit_local_micro: 918273645,
    funded_amount_local_micro: 564738291,
    start_time: null,
    end_time: null,
    cancelled: false,
    deleted: false,
    ...extra,
  });
  const {groups, sent} = await run(
    {id: 'x-fi', gateway: 'x_ads_native_action', accounts: ['abc1']},
    {consumerKey: 'ck', consumerSecret: 'cs', accessToken: 'at', tokenSecret: 'ts'},
    ['funding_instruments'],
    u => {
      if (u.pathname !== '/12/accounts/abc1/funding_instruments') return;
      return json({
        data: [
          row('fi1'),
          row('fi2', {able_to_fund: false, reasons_not_able_to_fund: ['EXPIRED']}),
          row('fi3', {deleted: true}),
          row('fi4', {cancelled: true}),
          row('fi5', {end_time: '2020-01-01T00:00:00Z'}),
          row('fi6', {type: 'SENTINEL-CARD Visa ending in 0650'}),
        ],
      });
    },
  );
  assert.equal(sent[0].path, '/12/accounts/abc1/funding_instruments');
  assert.equal(groups[0].complete, true);
  // A deleted instrument is not attached at all.
  assert.deepEqual(
    groups[0].assets.map(a => [a.id, a.name, a.facts]),
    [
      ['fi1', 'CREDIT_CARD USD', {type: 'CREDIT_CARD', currency: 'USD', able_to_fund: 'true'}],
      ['fi2', 'CREDIT_CARD USD', {type: 'CREDIT_CARD', currency: 'USD', able_to_fund: 'false'}],
      ['fi4', 'CREDIT_CARD USD', {type: 'CREDIT_CARD', currency: 'USD', able_to_fund: 'false'}],
      ['fi5', 'CREDIT_CARD USD', {type: 'CREDIT_CARD', currency: 'USD', able_to_fund: 'false'}],
      ['fi6', 'USD', {currency: 'USD', able_to_fund: 'true'}],
    ],
  );
  const a = stored(groups[0].assets[0]);
  assert.equal(a.parentId, 'abc1');
  assert.equal(a.proof, 'GET /12/accounts/{account_id}/funding_instruments');
  assert.deepEqual(leaks(JSON.stringify(groups)), []);
});

test('X: a promotable user keeps its user_id (a catalog’s user_id) and its type as facts, never the row’s own id in their place', async () => {
  const {groups} = await run(
    {id: 'x-users', gateway: 'x_ads_native_action', accounts: ['abc1']},
    {consumerKey: 'ck', consumerSecret: 'cs', accessToken: 'at', tokenSecret: 'ts'},
    ['profiles'],
    u => {
      if (u.pathname !== '/12/accounts/abc1/promotable_users') return;
      return json({
        data: [
          {
            id: 'pu1',
            user_id: '756201191646691328',
            promotable_user_type: 'FULL',
            deleted: false,
            screen_name: 'brand',
          },
          {id: 'pu2', user_id: '756201191646691329', promotable_user_type: 'RETWEETS_ONLY', deleted: false},
          {id: 'pu3', user_id: '756201191646691330', promotable_user_type: 'FULL', deleted: true},
          {id: 'pu4', user_id: 'not-a-number', promotable_user_type: 'FULL', deleted: false},
          {id: 'pu5', promotable_user_type: 'FULL', deleted: false},
        ],
      });
    },
  );
  // The asset's own ID is still the row's `id`, as it always was; the user ID is a fact beside it.
  assert.deepEqual(
    groups[0].assets.map(a => [a.id, a.facts]),
    [
      ['pu1', {user_id: '756201191646691328', promotable_user_type: 'FULL'}],
      ['pu2', {user_id: '756201191646691329', promotable_user_type: 'RETWEETS_ONLY'}],
      ['pu3', undefined],
      ['pu4', undefined],
      ['pu5', undefined],
    ],
  );
});

test('Google Ads: the Merchant Center query that a write reads again is the one the attachment was made with', async () => {
  const {groups, sent} = await run(
    {id: 'g-mc', gateway: 'google_ads_native_action', accounts: ['123'], accountLoginCustomers: {123: '900'}},
    {accessToken: 'at', developerToken: 'dev'},
    ['merchant_center_links'],
    u => {
      if (u.pathname !== '/v25/customers/123/googleAds:search') return;
      return json({results: [{productLink: {type: 'MERCHANT_CENTER', merchantCenter: {merchantCenterId: '777'}}}]});
    },
  );
  assert.equal(sent[0].body.query, merchantLinkQuery);
  assert.deepEqual(
    groups[0].assets.map(a => [a.id, a.parentId, a.providerId]),
    [['123~777', '123', '777']],
  );
});
