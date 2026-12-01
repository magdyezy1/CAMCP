// r25-auto-attach, package A, review fixes (the Opus review of 7bdf27fd): the per-account kinds with two accounts, one failing
// account, Snapchat's ad-account reads, and the two places that read attached assets (readiness, recipe Pages). Synthetic IDs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {Registry} from '../dist/src/catalog.js';
import {AssetDiscovery} from '../dist/server/asset-discovery.js';
import {recipeContext} from '../dist/src/recipe-context.js';
import {campaignRecipes, recipeGateway} from '../dist/src/campaign-recipes.js';

const master = Buffer.alloc(32, 73).toString('base64'),
  owner = {tenantId: 'attach-review', userId: 'owner', role: 'admin'};
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json'}});

/** One discovery of `kinds` over one stored login, as the automatic run makes it (`attach`). */
async function run(connection, credentials, kinds, answer, attach) {
  const store = new Store(':memory:', master),
    sent = [];
  store.putConnection(
    owner,
    {tenantId: owner.tenantId, enabled: false, isDefault: true, label: 'Synthetic login', scopes: [], ...connection},
    credentials,
  );
  const discovery = new AssetDiscovery(store, async (url, init) => {
    const u = new URL(String(url));
    sent.push({path: u.pathname, headers: Object.fromEntries(new Headers(init?.headers))});
    return answer(u, init) ?? json({}, 404);
  });
  try {
    const groups = (await discovery.sync(store.listConnections(owner.tenantId)[0], kinds, () => {}, attach)).groups;
    return {groups, sent};
  } finally {
    store.close();
  }
}
const parents = group => group.assets.map(a => a.id + ' on ' + a.parentId);

test('S12 Reddit: pixels, profiles and apps are read for each account, and each row keeps its own account', async () => {
  const {groups} = await run(
    {id: 'rd-two', gateway: 'reddit_native_action', accounts: [], userAgent: 'amcp-test/1.0 (by /u/synthetic)'},
    {accessToken: 'at'},
    ['pixels', 'profiles', 'apps'],
    u => {
      const m = /^\/api\/v3\/ad_accounts\/(a2_[a-z]+)\/([a-z_]+)$/.exec(u.pathname);
      if (!m) return;
      const [, account, edge] = m,
        rows = {
          pixels: [{id: 'px_' + account, name: 'Pixel ' + account, business_id: 'b1'}],
          profiles: [{id: 't2_' + account, name: 'Profile ' + account, business_id: 'b1'}],
          apps: [{id: 'app_' + account}],
        }[edge];
      if (rows) return json({data: rows, pagination: {}});
    },
    {accounts: ['a2_one', 'a2_two']},
  );
  assert.deepEqual(
    groups.map(g => [g.kind, g.complete, parents(g)]),
    [
      ['pixels', true, ['px_a2_one on a2_one', 'px_a2_two on a2_two']],
      ['profiles', true, ['t2_a2_one on a2_one', 't2_a2_two on a2_two']],
      ['apps', true, ['app_a2_one on a2_one', 'app_a2_two on a2_two']],
    ],
  );
});

test('S12 and S7 X: each account has its own rows, and one account that refuses keeps no other from its assets', async () => {
  const credentials = {consumerKey: 'ck', consumerSecret: 'cs', accessToken: 'at', tokenSecret: 'ts'},
    answer = u => {
      const m = /^\/12\/accounts\/(abc\d)\/(promotable_users|website_tags|app_lists)$/.exec(u.pathname);
      if (!m) return;
      const [, account, edge] = m;
      if (account === 'abc1' && edge === 'website_tags') return json({errors: [{code: 'UNAUTHORIZED_ACCESS'}]}, 403);
      return json({data: [{id: edge + '-' + account, user_id: edge + '-' + account, name: edge + ' ' + account}]});
    };
  const {groups} = await run(
    {id: 'x-two', gateway: 'x_ads_native_action', accounts: []},
    credentials,
    ['profiles', 'pixels', 'mobile_apps'],
    answer,
    {accounts: ['abc1', 'abc2']},
  );
  const [profiles, pixels, apps] = groups;
  assert.deepEqual(parents(profiles), ['promotable_users-abc1 on abc1', 'promotable_users-abc2 on abc2']);
  assert.deepEqual(parents(apps), ['app_lists-abc1 on abc1', 'app_lists-abc2 on abc2']);
  // abc1 refused its website tags: that is abc1's diagnostic, and abc2's tag is still attached.
  assert.equal(pixels.complete, false);
  assert.deepEqual(parents(pixels), ['website_tags-abc2 on abc2']);
  assert.deepEqual(
    pixels.diagnostics.map(d => d.account_id),
    ['abc1'],
  );
});

test('S7 TikTok: one advertiser that refuses a kind keeps no other advertiser from its pixels', async () => {
  const {groups} = await run(
    {id: 'tt-two', gateway: 'tiktok_native_action', accounts: []},
    {accessToken: 'at'},
    ['pixels'],
    u => {
      if (!u.pathname.endsWith('/v1.3/pixel/list/')) return;
      return u.searchParams.get('advertiser_id') === '111'
        ? json({code: 40001, message: 'synthetic refusal'})
        : json({code: 0, data: {pixels: [{pixel_id: 'px-222', pixel_name: 'Pixel'}], page_info: {total_page: 1}}});
    },
    {accounts: ['111', '222']},
  );
  assert.equal(groups[0].complete, false);
  assert.deepEqual(parents(groups[0]), ['px-222 on 222']);
  assert.deepEqual(
    groups[0].diagnostics.map(d => d.account_id),
    ['111'],
  );
});

test('S7 Meta: one ad account that refuses an edge keeps no other account from its pixels', async () => {
  const {groups} = await run(
    {id: 'meta-two', gateway: 'meta_native_action', accounts: []},
    {accessToken: 'at'},
    ['pixels'],
    u => {
      if (u.pathname.endsWith('/act_111/adspixels')) return json({error: {message: 'refused', code: 100}}, 400);
      if (u.pathname.endsWith('/act_222/adspixels')) return json({data: [{id: 'px-222', name: 'Pixel'}]});
    },
    {accounts: ['111', '222']},
  );
  assert.equal(groups[0].complete, false);
  assert.deepEqual(parents(groups[0]), ['px-222 on 222']);
});

test('S10 Snapchat: pixels, apps and lead forms are read from each ad account; the organization lists stay inventory', async () => {
  const {groups, sent} = await run(
    {id: 'snap-two', gateway: 'snapchat_native_action', accounts: []},
    {accessToken: 'at'},
    ['pixels', 'mobile_apps', 'lead_forms', 'profiles'],
    u => {
      if (u.pathname === '/v1/me/organizations') return json({organizations: [{organization: {id: 'org1'}}]});
      if (u.pathname === '/v1/organizations/org1/public_profiles')
        return json({public_profiles: [{public_profile: {id: 'pp1', name: 'Profile'}}]});
      const m = /^\/v1\/adaccounts\/(a\d)\/(pixels|mobile_apps|lead_generation_forms)$/.exec(u.pathname);
      if (!m) return;
      const [, account, edge] = m,
        item = {pixels: 'pixel', mobile_apps: 'mobile_app', lead_generation_forms: 'lead_generation_form'}[edge];
      if (account === 'a1' && edge === 'mobile_apps') return json({request_status: 'ERROR'}, 403);
      return json({[edge]: [{[item]: {id: item + '-' + account, name: item + ' ' + account}}]});
    },
    {accounts: ['a1', 'a2']},
  );
  const [pixels, apps, forms, profiles] = groups;
  assert.deepEqual(parents(pixels), ['pixel-a1 on a1', 'pixel-a2 on a2']);
  assert.match(pixels.assets[0].proof, /\/adaccounts\/\{ad_account_id\}\/pixels$/);
  assert.deepEqual(parents(forms), ['lead_generation_form-a1 on a1', 'lead_generation_form-a2 on a2']);
  // a1 refused its apps: a diagnostic of a1 only, and a2's app stays.
  assert.equal(apps.complete, false);
  assert.deepEqual(parents(apps), ['mobile_app-a2 on a2']);
  // r25-snapchat-profiles: without the Public Profile API setting the kind is a setup diagnostic and reads nothing (the
  // adsapi route answered 404); the organization-inventory and per-account cases are in tests/snapchat-profiles.test.mjs.
  assert.equal(profiles.complete, false);
  assert.deepEqual(parents(profiles), []);
  assert.deepEqual(
    profiles.diagnostics.map(d => d.code),
    ['PROVIDER_SETUP_REQUIRED'],
  );
  assert.equal(
    sent.some(s => s.path.endsWith('/public_profiles')),
    false,
  );
});

test('S8: a login that holds more accounts than one run reads reports every group incomplete, with the limit as its reason', async () => {
  const {groups} = await run(
    {id: 'meta-limit', gateway: 'meta_native_action', accounts: []},
    {accessToken: 'at'},
    ['pixels', 'catalogs'],
    u => json({data: [{id: u.pathname.split('/')[2] + '-asset', name: 'Asset'}]}),
    {accounts: ['111'], truncated: true},
  );
  assert.deepEqual(
    groups.map(g => [g.kind, g.complete, g.diagnostics.some(d => d.code === 'ASSET_SYNC_LIMIT')]),
    [
      ['pixels', false, true],
      ['catalogs', false, true],
    ],
  );
});

test('S9: an account is read through the route it is given, not the saved selection’s', async () => {
  const {sent} = await run(
    {id: 'g-route', gateway: 'google_ads_native_action', accounts: ['101'], accountLoginCustomers: {101: '100'}},
    {accessToken: 'at', developerToken: 'dev'},
    ['conversion_actions'],
    () => json({results: []}),
    {accounts: ['101', '201'], routes: {accountLoginCustomers: {101: '100', 201: '200'}}},
  );
  const route = account => sent.find(s => s.path.includes('/customers/' + account + '/')).headers['login-customer-id'];
  assert.deepEqual([route('101'), route('201')], ['100', '200']);
});

/** A Meta login with attachments of two accounts, as the run stores them. */
function seeded() {
  const store = new Store(':memory:', master);
  store.ensureTenant(owner.tenantId);
  const login = {
    id: 'aaaaaaaa-1111-4111-8111-111111111111',
    tenantId: owner.tenantId,
    gateway: 'meta_native_action',
    accounts: ['111', '222'],
    writeAccounts: [],
    enabled: true,
    label: 'Synthetic Meta',
    scopes: ['ads_read'],
  };
  store.putConnection(owner, login, {accessToken: 'synthetic'});
  const at = Date.now(),
    asset = (kind, id, parentId) => ({
      id,
      kind,
      name: id,
      parentId,
      proof: 'GET /act/edge',
      providerId: id,
      source: 'vendor',
    });
  store.putDocument(owner.tenantId, 'website_assets', login.id, {
    groups: [
      {
        kind: 'pixels',
        complete: true,
        checkedAt: at,
        assets: [asset('pixels', 'px-111', '111'), asset('pixels', 'px-222', '222')],
      },
      {
        kind: 'pages',
        complete: true,
        checkedAt: at,
        assets: [asset('pages', '186451331430379', '111'), asset('pages', '186451331430379', '222')],
      },
    ],
    selected: [],
    lastSync: at,
  });
  return {store, login};
}

test('S6 and S5 readiness: an asset attached to another account does not pass, and a Page is named by its Page ID', async () => {
  const {store, login} = seeded();
  try {
    const service = new MirrorService(new Registry(), store, undefined, undefined, {
        allowWrites: false,
        maxBudgetChange: 0,
        requireBeforeState: true,
      }),
      check = async (account, kind, id) =>
        (
          await service.call(
            'amcp_workspace',
            {
              action: 'check',
              connection_id: login.id,
              account_id: account,
              requirements: {assets: [{kind, id}]},
            },
            owner,
          )
        ).data.checks.find(c => c.key === 'asset:' + kind + ':' + id).status;
    assert.equal(await check('111', 'pixels', 'px-111'), 'passed');
    // 222's pixel is not 111's: the answer is exactly the one for an asset that does not exist.
    const foreign = await check('111', 'pixels', 'px-222');
    assert.equal(foreign, await check('111', 'pixels', 'px-nonexistent'));
    assert.notEqual(foreign, 'passed');
    assert.equal(await check('222', 'pixels', 'px-222'), 'passed');
    // The Page is named by the Page ID the platform uses, and passes for each account it is attached to.
    assert.equal(await check('111', 'pages', '186451331430379'), 'passed');
    assert.equal(await check('222', 'pages', '186451331430379'), 'passed');
  } finally {
    store.close();
  }
});

test('S5 recipe Pages: one suggestion per Page, by its Page ID, from the accounts the recipe targets', () => {
  const {store, login} = seeded();
  try {
    const recipe = campaignRecipes.find(r => recipeGateway(r.id) === login.gateway);
    assert.ok(recipe, 'a Meta recipe exists');
    const context = recipeContext(store, owner, recipe.id);
    assert.deepEqual(
      context.pages.map(p => [p.id, p.connection_id]),
      [['186451331430379', login.id]],
    );
    // Narrowed to one account, the Page is still offered once; an account that does not hold it gets none.
    store.putDocument(owner.tenantId, 'website_assets', login.id, {
      groups: [
        {
          kind: 'pages',
          complete: true,
          assets: [
            {id: 'pg-only-222', kind: 'pages', name: 'Page', parentId: '222', proof: 'x', providerId: 'pg-only-222'},
          ],
        },
      ],
      selected: [],
      lastSync: Date.now(),
    });
    assert.deepEqual(recipeContext(store, owner, recipe.id, undefined, {account_id: '111'}).pages, []);
    assert.deepEqual(
      recipeContext(store, owner, recipe.id, undefined, {account_id: '222'}).pages.map(p => p.id),
      ['pg-only-222'],
    );
  } finally {
    store.close();
  }
});
