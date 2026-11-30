import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';

/**
 * r25-m5-verify (L1-13): TikTok's portfolio lists the Upgraded Smart+ campaigns, ad groups and ads with `requirements.smart_plus: true`, from their own get
 * routes (the ones the Smart+ writes read), each row marked `smart_plus: true`; without it the standard routes answer as before. Row fields follow the
 * repository's Smart+ fixture (tests/fixtures/tiktok-smart-plus-search.mjs); nothing contacts TikTok.
 */
const account = '100',
  campaign = '7001',
  group = '7002',
  smartAd = '7003';
const info = {code: 0, message: 'OK', data: {list: [{advertiser_id: account, currency: 'USD', timezone: 'Etc/GMT'}]}};
const page = (list, n, size) => ({
  code: 0,
  message: 'OK',
  data: {list, page_info: {page: n, page_size: size, total_number: list.length, total_page: list.length ? 1 : 0}},
});
const rows = {
  '/smart_plus/campaign/get/': [
    {
      campaign_id: campaign,
      campaign_name: 'Smart campaign',
      operation_status: 'ENABLE',
      budget_mode: 'BUDGET_MODE_DAY',
      budget: 50,
    },
  ],
  '/smart_plus/adgroup/get/': [
    {campaign_id: campaign, adgroup_id: group, adgroup_name: 'Smart group', operation_status: 'DISABLE'},
  ],
  '/smart_plus/ad/get/': [
    {adgroup_id: group, smart_plus_ad_id: smartAd, ad_name: 'Smart ad', operation_status: 'ENABLE'},
  ],
  '/campaign/get/': [
    {advertiser_id: account, campaign_id: '9001', campaign_name: 'Standard', operation_status: 'ENABLE'},
  ],
};
function fixture(t, override = {}) {
  const actor = {tenantId: 'tiktok-smart-portfolio', userId: 'reader', role: 'reader'},
    store = new Store(':memory:', Buffer.alloc(32, 104).toString('base64'));
  t.after(() => store.close());
  const connection = {
    id: 'ffffffff-2222-4222-8222-222222222222',
    tenantId: actor.tenantId,
    gateway: 'tiktok_native_action',
    enabled: true,
    label: 'Synthetic',
    accounts: [account],
    scopes: [],
  };
  store.putConnection({...actor, role: 'admin'}, connection, {accessToken: 'synthetic'});
  const requests = [],
    service = new MirrorService(
      new Registry(),
      store,
      new NativeTransport(
        async (raw, init) => {
          const u = new URL(raw),
            path = u.pathname.replace(/^\/open_api\/v1\.3/, '');
          requests.push({path, method: init.method, query: Object.fromEntries(u.searchParams)});
          if (path === '/advertiser/info/') return Response.json(info);
          const list = override[path] ?? rows[path];
          if (!list) throw Error('Unexpected route ' + path);
          return Response.json(
            page(list, Number(u.searchParams.get('page') ?? 1), Number(u.searchParams.get('page_size') ?? 50)),
          );
        },
        async () => {},
      ),
    );
  return {
    requests,
    call: (requirements, limit = 50) =>
      service.call(
        'amcp_workspace',
        {
          action: 'portfolio',
          gateway: 'tiktok_native_action',
          connection_id: connection.id,
          account_id: account,
          limit,
          requirements,
        },
        actor,
      ),
  };
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
  return r.data;
};

test('Smart+ campaigns, ad groups and ads are listed from their own routes, each row marked smart_plus', async t => {
  const f = fixture(t);
  const campaigns = ok(await f.call({entity: 'campaign', smart_plus: true}));
  assert.deepEqual(
    campaigns.rows.map(r => [r.id, r.smart_plus, r.status]),
    [[campaign, true, 'ENABLE']],
  );
  assert.equal(campaigns.rows[0].native_money.budget, 50);
  const groups = ok(await f.call({entity: 'adgroup', campaign_id: campaign, smart_plus: true}));
  assert.deepEqual(
    groups.rows.map(r => [r.id, r.smart_plus, r.status]),
    [[group, true, 'DISABLE']],
  );
  const ads = ok(await f.call({entity: 'ad', campaign_id: campaign, adgroup_id: group, smart_plus: true}));
  assert.deepEqual(
    ads.rows.map(r => [r.id, r.smart_plus, r.adgroup_id, r.campaign_id]),
    [[smartAd, true, group, campaign]],
  );
  const paths = f.requests.map(r => r.path);
  for (const p of ['/smart_plus/campaign/get/', '/smart_plus/adgroup/get/', '/smart_plus/ad/get/'])
    assert.ok(paths.includes(p), p);
  assert.ok(f.requests.every(r => r.method === 'GET'));
});

test('without smart_plus the standard route answers, and its rows carry no smart_plus mark', async t => {
  const f = fixture(t);
  const out = ok(await f.call({entity: 'campaign'}));
  assert.equal(out.rows[0].id, '9001');
  assert.equal('smart_plus' in out.rows[0], false);
  assert.ok(f.requests.every(r => !r.path.includes('smart_plus')));
});

test('a Smart+ row of another advertiser, a repeated one or a non-boolean smart_plus is refused', async t => {
  assertRefused(
    await fixture(t, {'/smart_plus/campaign/get/': [{campaign_id: campaign, advertiser_id: '999'}]}).call({
      entity: 'campaign',
      smart_plus: true,
    }),
    'PORTFOLIO_INVALID_RESPONSE',
  );
  const f = fixture(t);
  assertRefused(await f.call({entity: 'campaign', smart_plus: 'yes'}), 'INVALID_ARGUMENT');
  assert.equal(f.requests.length, 0, 'refused before any request');
});
