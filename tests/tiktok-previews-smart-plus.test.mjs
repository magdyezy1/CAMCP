import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';

/**
 * r25-m5-verify (L1-13): amcp_ad_previews selects the advertiser's Upgraded Smart+ ads after its standard ads, and reads a Smart+ ad's preview from the
 * Smart+ preview route (POST smart_plus/ad/preview/, preview_type AD), behind the same link-host check. Synthetic; nothing contacts TikTok.
 * UNVERIFIED: that the Smart+ preview answer names its link `preview_link` (the standard route's field), see src/tiktok-ad-previews.ts.
 */
const account = '777';
function fixture({smartLink = 'https://ads.tiktok.com/preview/smart-7003'} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 58).toString('base64')),
    calls = [];
  store.putConnection(
    {tenantId: 't', userId: 'admin', role: 'admin'},
    {
      id: 'aaaaaaaa-1111-4111-8111-000000000002',
      tenantId: 't',
      gateway: 'tiktok_native_action',
      accounts: [account],
      writeAccounts: [],
      label: 'Synthetic',
      enabled: true,
      scopes: ['ads_read'],
    },
    {accessToken: 'synthetic'},
  );
  const list = (rows, url) => ({
    code: 0,
    message: 'OK',
    data: {
      list: rows,
      page_info: {
        page: 1,
        page_size: Number(url.searchParams.get('page_size')),
        total_number: rows.length,
        total_page: rows.length ? 1 : 0,
      },
    },
  });
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (input, init) => {
      const url = new URL(String(input)),
        path = url.pathname.replace('/open_api/v1.3', '');
      calls.push({
        path,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        query: Object.fromEntries(url.searchParams),
      });
      const named = key => JSON.parse(url.searchParams.get('filtering') ?? '{}')[key],
        only = (rows, key, id) => rows.filter(r => !named(key) || named(key).includes(r[id]));
      if (path === '/ad/get/')
        return Response.json(
          list(only([{ad_id: '5001', ad_name: 'Standard', operation_status: 'ENABLE'}], 'ad_ids', 'ad_id'), url),
        );
      if (path === '/smart_plus/ad/get/')
        return Response.json(
          list(
            only(
              [
                {
                  smart_plus_ad_id: '7003',
                  campaign_id: '7001',
                  adgroup_id: '7002',
                  ad_name: 'Smart',
                  operation_status: 'ENABLE',
                },
              ],
              'smart_plus_ad_ids',
              'smart_plus_ad_id',
            ),
            url,
          ),
        );
      if (path === '/creative/ads_preview/create/')
        return Response.json({code: 0, message: 'OK', data: {preview_link: 'https://ads.tiktok.com/preview/std-5001'}});
      if (path === '/smart_plus/ad/preview/')
        return Response.json({code: 0, message: 'OK', data: {preview_link: smartLink}});
      throw Error('Unexpected request ' + path);
    }),
    undefined,
    {allowWrites: false},
  );
  return {
    store,
    calls,
    previews: input =>
      service.call(
        'amcp_ad_previews',
        {account_id: account, platform: 'tiktok', ...input},
        {tenantId: 't', userId: 'u', role: 'reader'},
      ),
  };
}

test('Smart+ ads follow the standard ads and are previewed from the Smart+ route', async () => {
  const f = fixture();
  try {
    const r = await f.previews({limit: 10});
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 600));
    assert.deepEqual(
      r.data.previews.map(p => [p.ad_id, p.smart_plus === true, p.links[0]]),
      [
        ['5001', false, 'https://ads.tiktok.com/preview/std-5001'],
        ['7003', true, 'https://ads.tiktok.com/preview/smart-7003'],
      ],
    );
    const smart = f.calls.find(c => c.path === '/smart_plus/ad/preview/');
    assert.deepEqual(smart.body, {advertiser_id: account, preview_type: 'AD', smart_plus_ad_id: '7003'});
    assert.ok(f.calls.every(c => c.method === 'GET' || c.path.endsWith('/preview/') || c.path.endsWith('/create/')));
  } finally {
    f.store.close();
  }
});

test('a named Smart+ ad is found by its ID; one that is nowhere is not_found', async () => {
  const f = fixture();
  try {
    const r = await f.previews({ad_ids: ['7003', '1']});
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 600));
    assert.deepEqual(
      r.data.previews.map(p => p.ad_id),
      ['7003'],
    );
    assert.deepEqual(r.data.not_found, ['1']);
  } finally {
    f.store.close();
  }
});

test('a Smart+ link to another host is no link', async () => {
  const f = fixture({smartLink: 'https://evil.example/preview/7003'});
  try {
    const r = await f.previews({ad_ids: ['7003']});
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 600));
    assert.deepEqual(r.data.previews[0].links, []);
  } finally {
    f.store.close();
  }
});
