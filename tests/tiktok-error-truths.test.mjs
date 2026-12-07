import test from 'node:test';
import assert from 'node:assert/strict';
import {pageOf} from './helpers/tiktok-page-caps.mjs';
import {classifyProviderError} from '../dist/src/provider-error-taxonomy.js';
import {tiktokRejectionIsNonApplied} from '../dist/src/tiktok-write-rejection.js';
import {tiktokBilling} from '../dist/src/provider-billing.js';
import {assetTypeNotHeld, tiktokCatalogBindingHooks} from '../dist/src/tiktok-catalog-scope.js';
import {attachedCandidates, attachedFrom, attachedMissing} from '../dist/src/attached-candidates.js';
import {MirrorError, errorRemedy, errorResult} from '../dist/src/errors.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {Store} from '../dist/src/store.js';
import {NativeTransport} from '../dist/src/transport.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {readOnlyPolicy} from '../dist/src/preflight.js';
import {createHttpApp} from '../dist/server/http-app.js';
import {WebStore} from '../dist/server/web-store.js';
import {platforms} from '../dist/server/platform-oauth.js';
import {listenForFetch} from '../dist/tests/http-listener.js';
import {AssetDiscovery} from '../dist/server/asset-discovery.js';

/**
 * r25-tiktok-error-truths (live findings of 2026-12-06, TikTok, read-only calls). F1: TikTok throttles with code 40002 and "OVER_QPS_LIMIT." (HTTP 200).
 * F2: a Business Center that cannot hold catalogs answers the asset list with code 40002 and "asset_type: value is not one of the allowed values, value is
 * CATALOG ,correct is MANAGED_BUSINESS_ACCOUNT, TT_ACCOUNT". Synthetic bodies and IDs; nothing is sent to TikTok.
 */
const headers = {get: () => null};
const classify = (body, readOnly) =>
  classifyProviderError({gateway: 'tiktok_native_action', status: 200, headers, body, readOnly, inBody: true});
const qps = {code: 40002, message: 'OVER_QPS_LIMIT.', request_id: 'synthetic'};

test('F1: 40002 OVER_QPS_LIMIT is a throttle, like 40100: retryable for a read, never for a write', () => {
  const reference = classify({code: 40100, message: 'x'}, true);
  const read = classify(qps, true);
  assert.deepEqual(
    [read.code, read.layer, read.retryable, read.providerCode],
    ['PLATFORM_RATE_LIMIT', 'rate_limit', true, 40002],
  );
  assert.equal(read.documented, false, 'observed, not in the return-code table');
  assert.deepEqual([read.code, read.layer], [reference.code, reference.layer]);
  const write = classify(qps, false);
  assert.deepEqual([write.code, write.layer, write.retryable], ['PLATFORM_RATE_LIMIT', 'rate_limit', false]);
  assert.equal(classify({...qps, message: 'over_qps_limit'}, true).code, 'PLATFORM_RATE_LIMIT');
});

test('F1: every other 40002 is unchanged, and the Search-type sentence keeps its class', () => {
  for (const message of ['Your budget must be $50 or more.', 'Creative portfolio does not exist', '', undefined, 42]) {
    const other = classify({code: 40002, message}, true);
    // r25-provider-param-remedy: its code and retryability are unchanged; its layer is now `request` (a refused parameter), not `unknown`.
    assert.deepEqual([other.code, other.layer, other.retryable], ['PLATFORM_ERROR', 'request', false], String(message));
  }
  // S3-1: only TikTok's whole message is the throttle; a sentence that merely quotes it is a refused parameter
  assert.equal(classify({code: 40002, message: 'name: "OVER_QPS_LIMIT" is not allowed'}, true).code, 'PLATFORM_ERROR');
  assert.equal(classify({code: 40002, message: '  over_qps_limit  '}, true).code, 'PLATFORM_RATE_LIMIT');
  // the message under another code is no throttle
  assert.notEqual(classify({code: 40000, message: 'OVER_QPS_LIMIT.'}, true).code, 'PLATFORM_RATE_LIMIT');
  const search = classify(
    {
      code: 40002,
      message:
        "Your account doesn't have access to this Search campaign type. Request access or choose a type your account supports.",
    },
    false,
  );
  assert.deepEqual([search.code, search.layer], ['PROVIDER_ACCESS_DENIED', 'app_eligibility']);
});

test('F1: a throttled write is never a definite rejection, like 40100; a parameter 40002 on a write still is', () => {
  const plan = {gateway: 'tiktok_native_action', method: 'POST', readOnly: false, path: '/v1.3/campaign/create/'};
  assert.equal(tiktokRejectionIsNonApplied(plan, 200, {code: 40100, message: 'x', data: {}}), false);
  assert.equal(tiktokRejectionIsNonApplied(plan, 200, {...qps, data: {}}), false);
  assert.equal(tiktokRejectionIsNonApplied(plan, 200, {code: 40002, message: 'OVER_QPS_LIMIT', data: {}}), false);
  assert.equal(
    tiktokRejectionIsNonApplied(plan, 200, {code: 40002, message: 'Your budget must be $50 or more.', data: {}}),
    true,
  );
  assert.equal(tiktokRejectionIsNonApplied(plan, 200, {code: 40002, data: {}}), true);
});

const refusal =
  'asset_type: value is not one of the allowed values, value is CATALOG ,correct is MANAGED_BUSINESS_ACCOUNT, TT_ACCOUNT';
test('F2: the asset_type refusal is read from its own words: the asked type must be the one refused and absent from the allowed list', () => {
  assert.equal(assetTypeNotHeld(40002, refusal, 'CATALOG'), true);
  assert.equal(assetTypeNotHeld('40002', refusal, 'CATALOG'), true);
  assert.equal(assetTypeNotHeld(40002, refusal.replace(/CATALOG/, 'ADVERTISER'), 'ADVERTISER'), true);
  // another type than the one asked, an allowed list that holds the asked type, another code, another message
  assert.equal(assetTypeNotHeld(40002, refusal, 'ADVERTISER'), false);
  assert.equal(assetTypeNotHeld(40002, refusal.replace('MANAGED_BUSINESS_ACCOUNT', 'CATALOG'), 'CATALOG'), false);
  assert.equal(assetTypeNotHeld(40001, refusal, 'CATALOG'), false);
  assert.equal(assetTypeNotHeld(40002, 'page_size: number must be most 50', 'CATALOG'), false);
  assert.equal(assetTypeNotHeld(40002, 'bc_id: value is CATALOG ,correct is TT_ACCOUNT', 'CATALOG'), false);
  assert.equal(assetTypeNotHeld(40002, undefined, 'CATALOG'), false);
  assert.equal(assetTypeNotHeld(40002, refusal, undefined), false);
});

test('S3-E (r25-error-leftovers): the sentence is anchored; caller text quoted in another 40002 message never reads as a type the Business Center does not hold', () => {
  assert.equal(assetTypeNotHeld(40002, refusal + '.', 'CATALOG'), true);
  for (const message of [
    'ad_name: "' + refusal + '" is not allowed',
    'Your note says: ' + refusal,
    refusal + ' and more text',
    'bc_id invalid. ' + refusal,
  ])
    assert.equal(assetTypeNotHeld(40002, message, 'CATALOG'), false, message);
});

test('S3-E (r25-error-leftovers): the other TikTok message matchers are anchored the same way: caller text quoted in a 40002 or 40001 message does not select a class', () => {
  const searchType = "Your account doesn't have access to this Search campaign type. Request access.";
  const search = message => classify({code: 40002, message}, true).code;
  assert.equal(search(searchType), 'PROVIDER_ACCESS_DENIED');
  assert.equal(search('ad_name: "' + searchType + '" is not allowed'), 'PLATFORM_ERROR');
  const billing = message => tiktokBilling({code: 40002, message});
  assert.equal(billing('Your account has an outstanding payment or no valid payment method.'), true);
  assert.equal(billing('ad_name: "no valid payment method" is not allowed'), false);
  const advice = message =>
    errorRemedy(
      new MirrorError('PROVIDER_ACCESS_DENIED', 'x', {
        layer: 'role_or_asset_access',
        provider_code: 40001,
        provider_message: message,
      }),
    ).action;
  assert.match(advice('advertiser does not grant you /x/ permission'), /Reconnect the TikTok login/);
  assert.doesNotMatch(advice('note: "advertiser does not grant you /x/ permission"'), /Reconnect the TikTok login/);
});

// ---- the sync: two Business Centers, one that cannot hold catalogs ------------------------------------------------------

const key = Buffer.alloc(32, 77).toString('base64'),
  owner = {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
  json = value => new Response(JSON.stringify(value), {status: 200, headers: {'Content-Type': 'application/json'}});
const tt = '111';

/** `centers`: {bc_id: 'refuses' | 'denied' | 'broken' | catalog ID list}; each catalog is assigned to the advertiser the login holds. */
function fixture(centers) {
  const store = new Store(':memory:', key),
    connection = {
      id: 'tt-login',
      tenantId: 'local',
      gateway: 'tiktok_native_action',
      accounts: [tt],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
      isDefault: true,
    },
    sent = [];
  store.putConnection(owner, connection, {accessToken: 'synthetic-access'});
  const discovery = new AssetDiscovery(store, async url => {
    const u = new URL(String(url)),
      path = u.pathname.replace('/open_api', ''),
      q = Object.fromEntries(u.searchParams);
    sent.push({path, query: q});
    if (path === '/v1.3/bc/get/')
      return json(
        pageOf(
          Object.keys(centers).map(bc_id => ({bc_info: {bc_id, name: 'BC ' + bc_id}})),
          q,
        ),
      );
    if (path === '/v1.3/bc/asset/get/') {
      const c = centers[q.bc_id];
      if (c === 'refuses')
        return json({
          code: 40002,
          message: refusal.replaceAll('CATALOG', q.asset_type),
          request_id: 'synthetic',
        });
      // TikTok contradicts itself: page 1 lists a catalog and announces a second page, which then refuses the asset type
      if (c === 'page2')
        return Number(q.page) === 1
          ? json({
              code: 0,
              data: {list: [{asset_id: '7100', asset_name: 'Shop'}], page_info: {page: 1, total_page: 2}},
            })
          : json({code: 40002, message: refusal.replaceAll('CATALOG', q.asset_type), request_id: 'synthetic'});
      if (c === 'denied') return json({code: 40001, message: 'No permission', request_id: 'synthetic'});
      if (c === 'broken') return json({code: 40000, message: 'synthetic failure', request_id: 'synthetic'});
      return json(
        pageOf(q.asset_type === 'CATALOG' ? c.map(asset_id => ({asset_id, asset_name: 'Shop'})) : [{asset_id: tt}], q),
      );
    }
    if (path === '/v1.3/bc/asset/advertiser/assigned/') return json(pageOf([{advertiser_id: tt}], q));
    throw Error('Unexpected synthetic route ' + path);
  });
  return {store, connection, discovery, sent};
}
const sync = async (f, kind) => (await f.discovery.sync(f.connection, [kind], () => {}, {accounts: [tt]})).groups[0];
const q = {kind: 'catalogs', account_id: tt};

test('F2: one Business Center refuses the asset type and one holds a catalog: the catalog is kept, the skip is reported, nothing failed', async () => {
  const f = fixture({9001: 'refuses', 9002: ['7100']});
  try {
    const group = await sync(f, 'catalogs');
    assert.equal(group.complete, true, JSON.stringify(group.diagnostics));
    assert.equal(group.diagnostics, undefined);
    assert.deepEqual(
      group.assets.map(a => [a.id, a.containerId, a.parentId]),
      [['7100', '9002', tt]],
    );
    assert.deepEqual(group.skipped, [{container: '9001', code: '40002', message: refusal}]);
    const lookup = attachedFrom({groups: [group]}, 'tiktok_native_action', q);
    assert.equal(lookup.state, 'read');
    assert.equal(lookup.failures, undefined);
    assert.deepEqual(lookup.skipped, group.skipped);
    assert.deepEqual(
      lookup.candidates.map(c => c.id),
      ['7100'],
    );
  } finally {
    f.store.close();
  }
});

test('F2: the only Business Center refuses the asset type: a complete empty list with the skip named, not an incomplete one', async () => {
  const f = fixture({9001: 'refuses'});
  try {
    const group = await sync(f, 'catalogs');
    assert.equal(group.complete, true);
    assert.deepEqual(group.assets, []);
    assert.equal(group.skipped[0].container, '9001');
    assert.equal(attachedFrom({groups: [group]}, 'tiktok_native_action', q).state, 'read');
  } finally {
    f.store.close();
  }
});

test('F2: a real failure and a denied Business Center are what they were: failed (incomplete), and denied (skipped by the reader as before)', async () => {
  const broken = fixture({9001: 'refuses', 9002: 'broken'});
  try {
    const group = await sync(broken, 'catalogs');
    assert.equal(group.complete, false);
    assert.deepEqual(
      group.diagnostics.map(d => d.parent_id),
      ['9002'],
    );
    assert.equal(group.skipped.length, 1);
    const lookup = attachedFrom({groups: [group]}, 'tiktok_native_action', q);
    assert.equal(lookup.state, 'incomplete');
    assert.deepEqual(lookup.where, ['9002']);
    assert.equal(lookup.failures[0].code, '40000');
  } finally {
    broken.store.close();
  }
  const denied = fixture({9001: 'denied', 9002: ['7100']});
  try {
    const group = await sync(denied, 'catalogs');
    assert.equal(group.skipped, undefined);
    assert.equal(group.diagnostics.length, 1);
    assert.equal(group.diagnostics[0].container_denied, true);
    assert.equal(attachedFrom({groups: [group]}, 'tiktok_native_action', q).state, 'read');
  } finally {
    denied.store.close();
  }
});

test('S2-A: an asset_type refusal on page 2 is a failure, not a skip: the group is incomplete, the catalogs are a choice, nothing is filled', async () => {
  const f = fixture({9001: 'page2', 9002: ['7200']});
  try {
    const group = await sync(f, 'catalogs');
    assert.equal(group.complete, false);
    assert.equal(group.skipped, undefined);
    assert.deepEqual(
      group.diagnostics.map(d => d.parent_id),
      ['9001'],
    );
    const lookup = attachedFrom({groups: [group]}, 'tiktok_native_action', q);
    assert.equal(lookup.state, 'incomplete');
    assert.deepEqual(lookup.where, ['9001']);
    assert.deepEqual(
      lookup.candidates.map(c => c.id),
      ['7200'],
    );
    // an incomplete group removes no binding: the website passes complete false, and the hook is not reached
    const links = await sync(fixture({9001: 'page2'}), 'business_center_links');
    assert.equal(links.skipped, undefined);
    assert.equal(links.complete, false);
  } finally {
    f.store.close();
  }
});

test('S2-5: the Meta throttle codes of the Graph API Rate Limiting page are throttles: a read may retry, a write never does', () => {
  for (const code of [4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008, 80009, 80014]) {
    const body = {error: {message: 'synthetic', type: 'OAuthException', code}};
    const input = readOnly => ({gateway: 'meta_native_action', status: 400, headers, body, readOnly});
    const read = classifyProviderError(input(true)),
      write = classifyProviderError(input(false));
    assert.deepEqual(
      [read.code, read.layer, read.retryable],
      ['PLATFORM_RATE_LIMIT', 'rate_limit', true],
      String(code),
    );
    assert.deepEqual([write.code, write.retryable], ['PLATFORM_RATE_LIMIT', false], String(code));
  }
  // a neighbour that is no documented throttle stays generic
  assert.notEqual(
    classifyProviderError({
      gateway: 'meta_native_action',
      status: 400,
      headers,
      body: {error: {message: 'x', code: 80007}},
      readOnly: true,
    }).code,
    'PLATFORM_RATE_LIMIT',
  );
});

test('S3-C: a Meta code 32 (Pages API, user token) cools the ad account of the request only, never the whole login', async () => {
  const connection = {
      id: 'c',
      tenantId: 't',
      gateway: 'meta_native_action',
      accounts: ['123', '456'],
      label: 'test',
      enabled: true,
      scopes: [],
    },
    plan = account => ({
      gateway: 'meta_native_action',
      action: 'list',
      method: 'GET',
      path: '/v26.0/act_' + account + '/campaigns',
      query: {limit: 1},
      headers: {},
      readOnly: true,
      destructive: false,
      requiresConfirmation: false,
      accountId: account,
      evidence: 'TEST',
      warnings: [],
    }),
    seen = [];
  const transport = new NativeTransport(
    async url => {
      seen.push(String(url));
      return String(url).includes('act_123')
        ? new Response(JSON.stringify({error: {message: 'synthetic', type: 'OAuthException', code: 32}}), {
            status: 400,
            headers: {'Content-Type': 'application/json'},
          })
        : new Response(JSON.stringify({data: []}), {status: 200, headers: {'Content-Type': 'application/json'}});
    },
    async () => {},
  );
  const credentials = {accessToken: 'TEST_CREDENTIAL_NOT_REAL'};
  await assert.rejects(transport.request(plan('123'), connection, credentials), e => e.code === 'PLATFORM_RATE_LIMIT');
  assert.equal(
    (await transport.request(plan('456'), connection, credentials)).data.data.length,
    0,
    'another ad account of the login is still served',
  );
  assert.ok(seen.some(u => u.includes('act_456')));
});

test('S3-4: a complete catalogs group that skipped a Business Center never removes the bindings recorded for it; the others still go', () => {
  const f = fixture({9001: 'refuses'});
  const asset = (bc, id) => ({parentId: tt, containerId: bc, id, proof: '/v1.3/bc/asset/advertiser/assigned/'});
  const at = {kind: 'catalogs', complete: true, readAt: Date.now()};
  try {
    tiktokCatalogBindingHooks.attach(f.store, f.connection, {
      ...at,
      assets: [asset('9001', '7100'), asset('9002', '7200')],
    });
    assert.equal(tiktokCatalogBindingHooks.list(f.store, f.connection).length, 2);
    // the next complete run lists nothing, and Business Center 9001 answered the asset_type refusal
    tiktokCatalogBindingHooks.attach(f.store, f.connection, {...at, assets: [], skippedContainers: ['9001']});
    assert.deepEqual(
      tiktokCatalogBindingHooks.list(f.store, f.connection).map(b => b.bc_id + ':' + b.catalog_id),
      ['9001:7100'],
    );
    // without the skip the same run removes it (the rule for a catalog TikTok no longer shows is unchanged)
    tiktokCatalogBindingHooks.attach(f.store, f.connection, {...at, assets: []});
    assert.deepEqual(tiktokCatalogBindingHooks.list(f.store, f.connection), []);
  } finally {
    f.store.close();
  }
});

test('S3-A: through the website’s automatic run, the bindings of a skipped Business Center survive and those of a fully read one go', async () => {
  const adv = '7000000000001',
    held = {id: 'tt-login', tenantId: 'local', gateway: 'tiktok_native_action', accounts: [adv]},
    password = 'synthetic-error-truths-owner',
    origin = 'https://amcp.shop',
    store = new Store(':memory:', key),
    authEnv = {AMCP_EMAIL_API_KEY: 'synthetic-email-key', AMCP_EMAIL_FROM: 'AMCP <accounts@example.test>'};
  for (const p of platforms) {
    authEnv['AMCP_' + p.env + '_CLIENT_ID'] = 'synthetic-' + p.id + '-client';
    authEnv['AMCP_' + p.env + '_CLIENT_SECRET'] = 'synthetic-' + p.id + '-secret';
  }
  store.putConnection(
    owner,
    {...held, accounts: [], enabled: false, label: 'Synthetic TikTok', scopes: []},
    {accessToken: 'synthetic-access'},
  );
  store.putDocument('local', 'website_assets', 'tt-login', {
    groups: [
      {
        kind: 'ad_accounts',
        complete: true,
        checkedAt: Date.now(),
        assets: [{id: adv, kind: 'ad_accounts', name: 'Advertiser', source: 'vendor'}],
      },
    ],
    selected: [],
    lastSync: Date.now(),
  });
  // earlier runs recorded a binding in the Business Center that now refuses the type (9001) and one in another that lists nothing now (9002)
  const asset = (bc, id) => ({parentId: adv, containerId: bc, id, proof: '/v1.3/bc/asset/advertiser/assigned/'});
  tiktokCatalogBindingHooks.attach(store, held, {
    kind: 'catalogs',
    assets: [asset('9001', '7100000000001'), asset('9002', '7200000000001')],
    complete: true,
    readAt: Date.now(),
  });
  const fetcher = async input => {
    const url = new URL(String(input)),
      path = url.pathname.replace('/open_api', ''),
      query = Object.fromEntries(url.searchParams);
    if (url.hostname !== 'business-api.tiktok.com') return json({id: 'mail'});
    if (path === '/v1.3/bc/get/')
      return json(
        pageOf(
          ['9001', '9002'].map(bc_id => ({bc_info: {bc_id, name: 'BC ' + bc_id}})),
          query,
        ),
      );
    if (path === '/v1.3/bc/asset/get/')
      return query.bc_id === '9001'
        ? json({code: 40002, message: refusal.replaceAll('CATALOG', query.asset_type), request_id: 'synthetic'})
        : json(pageOf([], query));
    return json({code: 0, message: 'OK', request_id: 'r', data: {list: [], page_info: {page: 1, total_page: 1}}});
  };
  const options = {origin, masterKey: key, adminPassword: password, fetcher, authEnv},
    web = new WebStore(store, options),
    service = new MirrorService(new Registry(), store, undefined, undefined, readOnlyPolicy),
    app = createHttpApp(service, store, {website: options}),
    listener = await listenForFetch(app),
    base = 'http://127.0.0.1:' + listener.address().port;
  try {
    const login = await fetch(base + '/api/session', {
        method: 'POST',
        headers: {Origin: origin, 'Content-Type': 'application/json'},
        body: JSON.stringify({password}),
      }),
      session = {Cookie: login.headers.get('set-cookie').split(';')[0], 'X-AMCP-CSRF': (await login.json()).csrf},
      picked = await fetch(base + '/api/connections/tt-login/assets', {
        method: 'PATCH',
        headers: {Origin: origin, 'Content-Type': 'application/json', ...session},
        body: JSON.stringify({selected: ['ad_accounts:' + adv]}),
      });
    assert.equal(picked.status, 200, await picked.clone().text());
    await app.locals.website.attachIdle();
    assert.deepEqual(
      tiktokCatalogBindingHooks.list(store, {...held, accounts: [adv]}).map(b => b.bc_id + ':' + b.catalog_id),
      ['9001:7100000000001'],
    );
  } finally {
    const end = new Promise(r => listener.close(() => r()));
    listener.closeAllConnections();
    await end;
    store.close();
  }
});

const allowlistOnly =
  'Copy API is an allowlist-only feature. Please contact your TikTok representative if you want to access it.';
test('F3: 40002 "<Feature> is an allowlist-only feature" is an access refusal, not a refused parameter; any other 40002 and the throttle keep their class', () => {
  for (const readOnly of [true, false]) {
    const c = classify({code: 40002, message: allowlistOnly, data: {}}, readOnly);
    assert.deepEqual(
      [c.code, c.layer, c.retryable, c.documented, c.providerCode],
      ['PROVIDER_ACCESS_DENIED', 'app_eligibility', false, false, 40002],
    );
  }
  // not anchored on the sentence: a 40002 that mentions an allowlist elsewhere is what it was
  for (const message of [
    'ad_name: the allowlist-only feature name is not allowed',
    'Your budget must be $50 or more. This is an allowlist-only feature.',
    'Creative is on the allowlist',
    // caller text quoted in the first sentence: the phrase does not end it
    'ad_name: "Spring is an allowlist-only feature, really" is not allowed',
  ])
    assert.equal(classify({code: 40002, message}, true).code, 'PLATFORM_ERROR', message);
  assert.equal(classify(qps, true).code, 'PLATFORM_RATE_LIMIT');
  // a write refused so is still recorded rejected (nothing applied), and a copy of the same sentence under another code is no access refusal
  const plan = {
    gateway: 'tiktok_native_action',
    method: 'POST',
    readOnly: false,
    path: '/v1.3/smart_plus/campaign/copy_task/create/',
  };
  assert.equal(tiktokRejectionIsNonApplied(plan, 200, {code: 40002, message: allowlistOnly, data: {}}), true);
  assert.equal(classify({code: 40000, message: allowlistOnly}, true).layer === 'app_eligibility', false);
  // the advice: no parameter is at fault, preparing again will not help, and the TikTok representative is named
  const advice = errorRemedy(
    new MirrorError('PROVIDER_ACCESS_DENIED', 'x', {
      layer: 'app_eligibility',
      provider_code: 40002,
      provider_message: allowlistOnly,
      submission: 'rejected',
      http_status: 200,
    }),
  );
  assert.equal(advice.owner, 'provider_or_account_admin');
  assert.equal(advice.mutation_retry_safe, false);
  assert.match(advice.action, /not on its allowlist/);
  assert.match(advice.action, /No parameter of the request is at fault/);
  assert.match(advice.action, /TikTok representative/);
  assert.doesNotMatch(advice.action, /Correct the request/);
  assert.match(advice.action, /nothing was created or changed/);
  // the same refusal of another message keeps the generic advice of its code
  assert.doesNotMatch(
    errorRemedy(
      new MirrorError('PROVIDER_ACCESS_DENIED', 'x', {
        layer: 'app_eligibility',
        provider_code: 40118,
        provider_message: 'x',
      }),
    ).action,
    /No parameter of the request is at fault/,
  );
});

test('S3-D (r25-error-leftovers): a prefix that quotes caller text holding the phrase is no allowlist refusal; the real sentence still is', () => {
  const claims = message => classify({code: 40002, message}, true).code === 'PROVIDER_ACCESS_DENIED';
  assert.equal(claims(allowlistOnly), true);
  for (const message of [
    'ad_name: Spring is an allowlist-only feature',
    'ad_name "Spring is an allowlist-only feature"',
    "ad_name 'Spring is an allowlist-only feature'",
    'ad_name “Spring is an allowlist-only feature” is not allowed',
    'ad_name ‘Spring is an allowlist-only feature’ is not allowed',
    'ad_name “Spring is an allowlist-only feature.',
  ])
    assert.equal(claims(message), false, message);
});

test('S2-2: the answers of failed and skipped Business Centers are marked as provider text', () => {
  const r = errorResult(
    new MirrorError('RESOURCE_SCOPE_REQUIRED', 'x', {
      failed_business_centers: [{code: '40002', message: 'hostile text'}],
      skipped_business_centers: [{code: '40002', message: 'hostile text'}],
    }),
    'ref',
    0,
  );
  assert.ok(r.meta.untrusted_paths.includes('error.details.failed_business_centers'));
  assert.ok(r.meta.untrusted_paths.includes('error.details.skipped_business_centers'));
});

test('S2-3: a member limited to an access set learns no Business Center ID of the login through the resolver, only TikTok’s code and message', () => {
  const tenant = 'tiktok-error-truths',
    admin = {tenantId: tenant, userId: 'owner', role: 'admin'},
    store = new Store(':memory:', key);
  store.ensureTenant(tenant);
  store.putConnection(
    admin,
    {
      id: 'login',
      tenantId: tenant,
      gateway: 'tiktok_native_action',
      accounts: [tt],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const diagnostic = {
    code: 'PLATFORM_ERROR',
    parent_id: '9002',
    provider: {code: '40000', message: 'synthetic failure'},
  };
  store.putDocument(tenant, 'website_assets', 'login', {
    groups: [
      {
        kind: 'catalogs',
        complete: false,
        assets: [],
        diagnostics: [diagnostic],
        skipped: [{container: '9001', code: '40002', message: refusal}],
      },
    ],
    selected: [],
    lastSync: Date.now(),
  });
  try {
    const query = {connection_id: 'login', account_id: tt, kind: 'catalogs'},
      full = attachedCandidates(store, admin, query);
    assert.deepEqual(full.where, ['9002']);
    assert.equal(full.skipped[0].container, '9001');
    const set = saveAccessSet(store, admin, {
        name: 'Client A',
        bindings: [{gateway: 'tiktok_native_action', connection_id: 'login', account_id: tt}],
      }),
      limited = attachedCandidates(store, {...admin, role: 'operator', accessSetId: String(set.id)}, query);
    assert.equal(limited.state, 'incomplete');
    assert.equal(limited.where, undefined);
    assert.deepEqual(limited.failures, [{code: '40000', message: 'synthetic failure'}]);
    assert.deepEqual(limited.skipped, [{code: '40002', message: refusal}]);
    assert.doesNotMatch(JSON.stringify(limited), /9001|9002/);
  } finally {
    store.close();
  }
});

test('S2-5: a read limit is never answered with a Sync, for any provider; every other incomplete list keeps its sentence', () => {
  const limit = attachedMissing('incomplete', 'X funding instrument', 'lacks', ['ASSET_SYNC_LIMIT']);
  assert.doesNotMatch(limit, /Sync the login/);
  assert.match(limit, /read limit/);
  for (const reasons of [undefined, [], ['PLATFORM_ERROR']])
    assert.match(
      attachedMissing('incomplete', 'X funding instrument', 'lacks', reasons),
      /did not finish, so AMCP cannot say which one belongs to it\. Sync the login in Connections, then try again\.$/,
    );
});

test('F2: the Business Center attachments (ADVERTISER assets) skip a Business Center that cannot hold advertisers the same way', async () => {
  const f = fixture({9001: 'refuses', 9002: ['7100']});
  try {
    const group = await sync(f, 'business_center_links');
    assert.equal(group.complete, true, JSON.stringify(group.diagnostics));
    assert.deepEqual(
      group.assets.map(a => a.id + ' on ' + a.parentId),
      ['9002 on ' + tt],
    );
    assert.equal(group.skipped[0].container, '9001');
  } finally {
    f.store.close();
  }
});
