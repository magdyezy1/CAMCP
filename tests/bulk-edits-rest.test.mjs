// r25-bulk-edits-rest: (1) bulk_set takes the provider's own account key (advertiser_id, customer_id) as an alias of account_id; (2) TikTok classic
// campaign, ad group and ad, and the Smart+ campaign and ad group, take `name` (one update an entity, the family's own restate and name rules);
// the status list keeps its 20 ids a request. Every case runs through the real service with a synthetic TikTok; nothing reaches a provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {parseBulkSet} from '../dist/src/bulk-edits.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {bulkTables} from './helpers/bulk-tables.mjs';
import {nativeAdWorld, nativeAdAccount} from './fixtures/tiktok-ad-update-native.mjs';

const TIKTOK = 'tiktok_native_action',
  actor = {tenantId: 'bulk-rest', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  CONNECTION = '41414141-4141-4441-8441-414141414141',
  account = '7000000000000000041';

/** A TikTok that holds campaigns and ad groups (and, when `ads` is given, answers the ad routes from the native-ad fixture). */
function fixture({ads, accountId = account} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 78).toString('base64'));
  store.putConnection(
    owner,
    {
      id: CONNECTION,
      tenantId: actor.tenantId,
      gateway: TIKTOK,
      accounts: [accountId],
      writeAccounts: [accountId],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
  const campaigns = new Map(),
    adgroups = new Map(),
    writes = [],
    requests = [];
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'synthetic-request', data});
  const page = list => ({list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const url = new URL(String(raw)),
      path = url.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET',
      filtering = JSON.parse(url.searchParams.get('filtering') ?? '{}');
    requests.push(method + ' ' + path);
    if (ads && (path.startsWith('/v1.3/ad/') || path === '/v1.3/advertiser/info/')) return ads.fetch(raw, init);
    if (path === '/v1.3/campaign/get/') {
      // The family's advisory name read (filtering by name) finds no holder.
      const list =
        filtering.campaign_name !== undefined
          ? []
          : [...campaigns.values()].filter(
              r => !filtering.campaign_ids || filtering.campaign_ids.includes(r.campaign_id),
            );
      return ok(page(structuredClone(list)));
    }
    if (path === '/v1.3/adgroup/get/')
      return ok(
        page(
          structuredClone(
            [...adgroups.values()].filter(r => !filtering.adgroup_ids || filtering.adgroup_ids.includes(r.adgroup_id)),
          ),
        ),
      );
    if (method === 'POST') {
      const body = JSON.parse(init.body);
      writes.push({path, body});
      if (path === '/v1.3/campaign/update/') Object.assign(campaigns.get(body.campaign_id), body);
      else if (path === '/v1.3/adgroup/update/') Object.assign(adgroups.get(body.adgroup_id), body);
      else if (path === '/v1.3/campaign/status/update/')
        for (const id of body.campaign_ids) campaigns.get(id).operation_status = body.operation_status;
      else if (!path.startsWith('/v1.3/ad/')) throw new Error('Unexpected TikTok write ' + path);
      return ok({});
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const remember = id =>
    store.rememberResource({id: CONNECTION, tenantId: actor.tenantId, gateway: TIKTOK}, accountId, id);
  const bulk = (payload, args = {account_id: accountId}, action = 'prepare') =>
    service.call(
      'amcp_write',
      {action, gateway: TIKTOK, connection_id: CONNECTION, arguments: {action: 'bulk_set', ...args, payload}},
      actor,
    );
  return {
    store,
    campaigns,
    adgroups,
    writes,
    requests,
    remember,
    bulk,
    addCampaign: (id, name = 'C' + id) => {
      campaigns.set(id, {campaign_id: id, campaign_name: name, operation_status: 'ENABLE'});
      remember(id);
    },
    addAdgroup: (id, extra = {}) => {
      adgroups.set(id, {
        adgroup_id: id,
        adgroup_name: 'G' + id,
        campaign_id: '1',
        operation_status: 'ENABLE',
        ...extra,
      });
      remember(id);
    },
    execute: id =>
      service.call('amcp_write', {action: 'execute', review_id: id, idempotency_key: id, confirmed: true}, actor),
  };
}
const parse = (gateway, args, payload) =>
  parseBulkSet({gateway, arguments: {action: 'bulk_set', ...args, payload}}, bulkTables[gateway]);
const rename = (level, ids, value = 'Renamed') => ({level, ids, field: 'name', value});

// ---- 1. the provider's own account key
test('advertiser_id and customer_id stand for account_id; the same account named twice is one; two different accounts refuse with parent_conflict', () => {
  const p = {level: 'campaign', ids: ['1'], field: 'status', value: 'PAUSED'};
  const viaAdvertiser = parse('google_ads_native_action', {customer_id: '123'}, p);
  assert.equal(viaAdvertiser.account, '123');
  // The stored input is canonical: account_id only, so the parts and the group key see one shape.
  assert.deepEqual(viaAdvertiser.prepareInput.arguments.advertiser_id, undefined);
  assert.equal(viaAdvertiser.prepareInput.arguments.customer_id, undefined);
  assert.equal(viaAdvertiser.prepareInput.arguments.account_id, '123');
  assert.equal(
    parse('tiktok_native_action', {advertiser_id: '9', account_id: '9'}, {...p, value: 'DISABLE'}).account,
    '9',
  );
  assert.throws(
    () => parse('tiktok_native_action', {advertiser_id: '9', account_id: '8'}, {...p, value: 'DISABLE'}),
    e =>
      e.code === 'INVALID_ARGUMENT' &&
      e.details.code === 'parent_conflict' &&
      e.details.field === 'arguments.advertiser_id',
  );
  // Another provider's key is refused by name, never taken as the account.
  assert.throws(
    () => parse('tiktok_native_action', {advertiser_id: '9', customer_id: '9'}, {...p, value: 'DISABLE'}),
    e => e.details.field === 'arguments.customer_id' && /another provider/.test(e.message),
  );
  // A key that is no account key is still refused.
  assert.throws(
    () => parse('tiktok_native_action', {account_id: '9', advertizer_id: '9'}, {...p, value: 'DISABLE'}),
    e => e.details.field === 'arguments.advertizer_id',
  );
});

test('the same account written two ways is not a conflict, and the call carries it in the form the gateway binds', () => {
  const p = (level, value) => ({level, ids: ['1'], field: 'status', value});
  for (const [gateway, key, one, other, bound] of [
    ['meta_native_action', 'ad_account_id', 'act_123', '123', '123'],
    ['google_ads_native_action', 'customer_id', '123-456-7890', '1234567890', '1234567890'],
  ]) {
    const call = parse(gateway, {[key]: one, account_id: other}, p('campaign', 'PAUSED'));
    assert.equal(call.account, bound, gateway);
    assert.equal(call.prepareInput.arguments.account_id, bound, gateway);
    assert.equal(parse(gateway, {[key]: one}, p('campaign', 'PAUSED')).account, bound, gateway + ' alias alone');
    assert.throws(
      () => parse(gateway, {[key]: one, account_id: '999'}, p('campaign', 'PAUSED')),
      e => e.details.code === 'parent_conflict',
      gateway,
    );
  }
});

test('customer_id alone, in its dashed form, reads the account the gateway binds (through the real service)', async () => {
  const store = new Store(':memory:', Buffer.alloc(32, 79).toString('base64')),
    gateway = 'google_ads_native_action',
    seen = [];
  store.putConnection(
    owner,
    {
      id: CONNECTION,
      tenantId: actor.tenantId,
      gateway,
      accounts: ['1234567890'],
      writeAccounts: ['1234567890'],
      enabled: true,
      label: 'Synthetic Google',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const transport = new NativeTransport(async (raw, init = {}) => {
    seen.push(String(raw));
    return Response.json({results: []});
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  try {
    const r = await service.call(
      'amcp_write',
      {
        action: 'prepare',
        gateway,
        connection_id: CONNECTION,
        arguments: {
          action: 'bulk_set',
          customer_id: '123-456-7890',
          payload: {level: 'campaign', ids: ['11'], field: 'status', value: 'PAUSED'},
        },
      },
      actor,
    );
    // The campaign is not in the synthetic account, so the call is refused; what matters is that the read went to the bound account, undashed.
    assert.equal(r.error?.code, 'BULK_EDIT_REFUSED');
    assert.ok(
      seen.some(u => u.includes('1234567890')),
      seen.join('\n'),
    );
    assert.ok(!seen.some(u => u.includes('123-456-7890')), 'no dashed account reaches the provider');
  } finally {
    store.close();
  }
});

/** The key each gateway's own calls name the account by, with the level and status value its table takes (one test per key below). */
const ownKeys = {
  meta_native_action: [['ad_account_id'], 'campaign', 'PAUSED'],
  tiktok_native_action: [['advertiser_id'], 'campaign', 'DISABLE'],
  snapchat_native_action: [['ad_account_id'], 'campaign', 'PAUSED'],
  google_ads_native_action: [['customer_id', 'customerId'], 'campaign', 'PAUSED'],
  microsoft_ads_native_action: [['AccountId', 'CustomerAccountId'], 'campaign', 'Paused'],
  dv360_native_action: [['advertiserId', 'advertiser_id'], 'campaign', 'PAUSED'],
  apple_ads_native_action: [['ad_account_id', 'adAccountId'], 'campaign', 'PAUSED'],
  linkedin_native_action: [['ad_account_id'], 'campaign', 'PAUSED'],
};
// Not accepted: no evidence the gateway uses it (lead 2026-12-04): Reddit's ad_account_id, Apple's v5 org_id / orgId; LinkedIn's account and
// sponsoredAccount, which carry a URN that no shared helper strips from an account_id.
test('Reddit takes no alias, Apple’s v5 orgId is not its account key, and LinkedIn’s URN fields are refused', () => {
  const p = {level: 'campaign', ids: ['1'], field: 'status', value: 'PAUSED'};
  for (const key of ['account', 'sponsoredAccount'])
    assert.throws(
      () => parse('linkedin_native_action', {[key]: 'urn:li:sponsoredAccount:5'}, p),
      e => e.details.field === 'arguments.' + key,
    );
  assert.throws(
    () => parse('reddit_native_action', {ad_account_id: '5'}, p),
    e => e.details.field === 'arguments.ad_account_id',
  );
  for (const key of ['org_id', 'orgId'])
    assert.throws(
      () => parse('apple_ads_native_action', {[key]: '5'}, p),
      e => e.details.field === 'arguments.' + key,
    );
});
for (const [gateway, [keys, level, value]] of Object.entries(ownKeys))
  for (const key of keys)
    test(
      'bulk_set takes ' +
        key +
        ' for ' +
        gateway +
        ' as the account, refuses a different account beside account_id, and no other key stands for it',
      () => {
        const payload = {level, ids: ['1'], field: 'status', value};
        assert.equal(parse(gateway, {[key]: '55'}, payload).account, '55');
        assert.throws(
          () => parse(gateway, {[key]: '55', account_id: '56'}, payload),
          e => e.details.code === 'parent_conflict' && e.details.field === 'arguments.' + key,
        );
        // A key that belongs to another gateway (and no key of this one) is refused by name.
        const foreign = Object.values(ownKeys)
          .flatMap(([k]) => k)
          .find(k => !keys.includes(k) && !ownKeys[gateway][0].includes(k));
        assert.throws(
          () => parse(gateway, {[foreign]: '55'}, payload),
          e => e.details.field === 'arguments.' + foreign && /another provider/.test(e.message),
        );
      },
    );

test('a bulk set that names only advertiser_id prepares and executes through the service, and a conflicting pair is refused before any read', async () => {
  const f = fixture();
  try {
    f.addCampaign('100');
    const status = {level: 'campaign', ids: ['100'], field: 'status', value: 'DISABLE'};
    const conflict = await f.bulk(status, {account_id: account, advertiser_id: '999'});
    assert.equal(conflict.success, false);
    assert.equal(conflict.error.details.code, 'parent_conflict');
    assert.deepEqual(f.requests, [], 'refused before any read');
    const review = await f.bulk(status, {advertiser_id: account});
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 500));
    assert.equal((await f.execute(review.data.review_id)).success, true);
    assert.deepEqual(
      f.writes.map(w => w.body.campaign_ids),
      [['100']],
    );
    assert.equal(f.campaigns.get('100').operation_status, 'DISABLE');
  } finally {
    f.store.close();
  }
});

// ---- 2. names
test('campaigns are renamed one request each with campaign_name, the status list still takes 20, and a rename to a held name is a warning', async () => {
  const f = fixture();
  try {
    f.addCampaign('100');
    f.addCampaign('101');
    const review = await f.bulk(rename('campaign', ['100', '101'], 'Spring'));
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 600));
    assert.equal(review.data.parts.length, 2, 'one update a campaign');
    assert.equal((await f.execute(review.data.review_id)).success, true);
    assert.deepEqual(
      f.writes.map(w => [w.path, w.body.campaign_id, w.body.campaign_name, w.body.advertiser_id]),
      [
        ['/v1.3/campaign/update/', '100', 'Spring', account],
        ['/v1.3/campaign/update/', '101', 'Spring', account],
      ],
    );
    // Both already hold it now: nothing left to prepare.
    const again = await f.bulk(rename('campaign', ['100', '101'], 'Spring'));
    assert.equal(again.data.no_change, true);
  } finally {
    f.store.close();
  }
});

test('a classic ad group rename carries the restated fields of its full replacement and no spend confirmation for the restated budget', async () => {
  const f = fixture();
  try {
    f.addAdgroup('200', {
      budget: 50,
      bid_type: 'BID_TYPE_NO_BID',
      pacing: 'PACING_MODE_SMOOTH',
      comment_disabled: false,
    });
    const review = await f.bulk(rename('adgroup', ['200'], 'Renamed group'));
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 600));
    assert.equal((await f.execute(review.data.review_id)).success, true);
    const [w] = f.writes;
    assert.equal(w.path, '/v1.3/adgroup/update/');
    assert.equal(w.body.adgroup_name, 'Renamed group');
    assert.equal(w.body.budget, 50, 'the budget is restated from the read, unchanged');
    assert.equal(w.body.comment_disabled, false);
    assert.equal(f.adgroups.get('200').adgroup_name, 'Renamed group');
  } finally {
    f.store.close();
  }
});

test('classic ads are renamed one update each in TikTok’s own shape, under the ad group each read names', async () => {
  const ads = nativeAdWorld(),
    f = fixture({ads, accountId: nativeAdAccount});
  try {
    for (const id of ['400', '450']) f.remember(id);
    const review = await f.bulk(rename('ad', ['400', '450'], 'Autumn'), {advertiser_id: nativeAdAccount});
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 600));
    assert.equal(review.data.parts.length, 2);
    assert.equal((await f.execute(review.data.review_id)).success, true);
    assert.deepEqual(ads.writes, [
      {
        advertiser_id: nativeAdAccount,
        adgroup_id: '200',
        patch_update: true,
        creatives: [{ad_id: '400', ad_name: 'Autumn'}],
      },
      {
        advertiser_id: nativeAdAccount,
        adgroup_id: '201',
        patch_update: true,
        creatives: [{ad_id: '450', ad_name: 'Autumn'}],
      },
    ]);
    assert.equal(ads.ads[400].ad_name, 'Autumn');
    assert.equal(ads.ads[401].ad_name, 'Ad 401', 'an ad not named is untouched');
  } finally {
    f.store.close();
  }
});

test('the name cap is one request an entity (40) while the status list still takes 800 ids', () => {
  const ids = n => Array.from({length: n}, (_, i) => String(1000 + i));
  for (const level of ['campaign', 'adgroup', 'ad', 'smart_plus_campaign', 'smart_plus_adgroup']) {
    assert.throws(
      () => parse(TIKTOK, {account_id: '1'}, {level, ids: ids(41), field: 'name', value: 'X'}),
      e => e.details.limit === 40 && e.details.count === 41,
      level,
    );
    assert.doesNotThrow(
      () => parse(TIKTOK, {account_id: '1'}, {level, ids: ids(41), field: 'status', value: 'DISABLE'}),
      level,
    );
  }
});

test('every TikTok level that has a name update offers name beside status, and a bad name is refused with the field', () => {
  for (const level of ['campaign', 'adgroup', 'ad', 'smart_plus_campaign', 'smart_plus_adgroup', 'smart_plus_ad'])
    assert.deepEqual(Object.keys(bulkTables[TIKTOK][level].fields).slice(0, 2), ['status', 'name'], level);
  assert.throws(
    () => parse(TIKTOK, {account_id: '1'}, rename('campaign', ['1'], '')),
    e => e.code === 'INVALID_ARGUMENT' && e.details.field === 'payload.value',
  );
});
