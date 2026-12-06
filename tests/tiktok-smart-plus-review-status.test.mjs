import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';

/**
 * r25-m4b-smartinsight (R4): the portfolio's Upgraded Smart+ ad rows carry their review status with `requirements.review: true`, read with
 * GET /smart_plus/ad/review_info/ (API for Business v1.3 "Get the Review Info of Upgraded Smart+ Ads", read 2026-12-05). Fixtures follow that page;
 * the links and frames a rejection may carry are never shown. Nothing contacts TikTok.
 */
const account = '100',
  campaign = '7001',
  group = '7002';
const info = {code: 0, message: 'OK', data: {list: [{advertiser_id: account, currency: 'USD', timezone: 'Etc/GMT'}]}};
const ads = [
  {adgroup_id: group, smart_plus_ad_id: '7003', ad_name: 'Approved', operation_status: 'ENABLE'},
  {adgroup_id: group, smart_plus_ad_id: '7004', ad_name: 'Rejected', operation_status: 'DISABLE'},
];
const reviewInfo = {
  smart_plus_ad_review_infos: [
    {
      smart_plus_ad_id: '7003',
      review_status: 'ALL_AVAILABLE',
      passed_locations: null,
      appeal_status: 'NOT_APPEALED',
      appeal_reject_reasons: null,
      reject_info: [],
    },
    {
      smart_plus_ad_id: '7004',
      review_status: 'UNAVAILABLE',
      passed_locations: null,
      appeal_status: 'NOT_APPEALED',
      appeal_reject_reasons: null,
      reject_info: [
        {
          reasons: ['Restricted content in the video'],
          suggestion: 'Replace the video',
          forbidden_locations: ['US'],
          content_info: {content_type: 'ModeVideo', video_content: {video_id: 'v1'}},
          violation_frames: [{web_url_list: ['https://signed.example/frame?sig=secret']}],
        },
      ],
    },
  ],
  material_review_infos: [
    {
      ad_material_id: 'm1',
      smart_plus_ad_id: '7004',
      review_status: 'UNAVAILABLE',
      passed_locations: null,
      reject_info: [],
    },
  ],
};
function fixture(t, answer = reviewInfo) {
  const actor = {tenantId: 'tiktok-smart-review', userId: 'reader', role: 'reader'},
    store = new Store(':memory:', Buffer.alloc(32, 105).toString('base64'));
  t.after(() => store.close());
  store.putConnection(
    {...actor, role: 'admin'},
    {
      id: 'ffffffff-3333-4333-8333-333333333333',
      tenantId: actor.tenantId,
      gateway: 'tiktok_native_action',
      enabled: true,
      label: 'Synthetic',
      accounts: [account],
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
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
          if (path === '/smart_plus/ad/get/')
            return Response.json({
              code: 0,
              message: 'OK',
              data: {
                list: ads,
                page_info: {page: 1, page_size: 50, total_number: ads.length, total_page: 1},
              },
            });
          if (path === '/smart_plus/ad/review_info/') return Response.json({code: 0, message: 'OK', data: answer});
          throw Error('Unexpected route ' + path);
        },
        async () => {},
      ),
    );
  return {
    requests,
    call: requirements =>
      service.call(
        'amcp_workspace',
        {
          action: 'portfolio',
          gateway: 'tiktok_native_action',
          connection_id: 'ffffffff-3333-4333-8333-333333333333',
          account_id: account,
          limit: 50,
          requirements,
        },
        actor,
      ),
  };
}
const adRows = {entity: 'ad', campaign_id: campaign, adgroup_id: group, smart_plus: true};

test('review: true adds each ad’s review state, rejection tokens and next step, and never a link', async t => {
  const f = fixture(t),
    r = await f.call({...adRows, review: true});
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 400));
  const [good, bad] = r.data.rows;
  assert.equal(good.review.review_status, 'ALL_AVAILABLE');
  assert.equal(good.review.next, null);
  assert.equal(bad.review.review_status, 'UNAVAILABLE');
  assert.deepEqual(bad.review.rejection.reasons, ['Restricted content in the video']);
  assert.deepEqual(bad.review.rejection.forbidden_locations, ['US']);
  assert.deepEqual(bad.review.rejection.content_types, ['ModeVideo']);
  assert.equal(bad.review.next.appeal, 'tiktok_smart_plus_ad_appeal');
  assert.equal(bad.review.creatives[0].ad_material_id, 'm1');
  assert.doesNotMatch(JSON.stringify(r), /signed\.example|secret/);
  const review = f.requests.find(q => q.path === '/smart_plus/ad/review_info/');
  assert.equal(review.method, 'GET');
  assert.deepEqual(JSON.parse(review.query.smart_plus_ad_ids), ['7003', '7004']);
});

test('an ad available as a whole with a rejected creative still has a next step, and a reason is cleaned, not dropped', async t => {
  const answer = structuredClone(reviewInfo);
  answer.material_review_infos.push({
    ad_material_id: 'm2',
    smart_plus_ad_id: '7003',
    review_status: 'UNAVAILABLE',
    reject_info: [{reasons: ['Misleading claim.\nSee https://policy.example/x']}],
  });
  const r = await fixture(t, answer).call({...adRows, review: true}),
    good = r.data.rows[0].review;
  assert.equal(good.review_status, 'ALL_AVAILABLE');
  assert.equal(good.next.appeal, 'tiktok_smart_plus_ad_appeal');
  assert.deepEqual(good.creatives[0].rejection.reasons, ['Misleading claim. See (link removed)']);
});

test('without review: true no review info is read, and the rows are as before', async t => {
  const f = fixture(t),
    r = await f.call(adRows);
  assert.equal(r.success, true);
  assert.equal('review' in r.data.rows[0], false);
  assert.ok(f.requests.every(q => q.path !== '/smart_plus/ad/review_info/'));
});

test('review is refused unless it is true or false and goes with Smart+ ads, before any request', async t => {
  const f = fixture(t);
  assertRefused(await f.call({...adRows, review: 'yes'}), 'INVALID_ARGUMENT');
  assertRefused(await f.call({entity: 'campaign', smart_plus: true, review: true}), 'INVALID_ARGUMENT');
  assertRefused(await f.call({...adRows, smart_plus: undefined, review: true}), 'INVALID_ARGUMENT');
  assert.equal(f.requests.length, 0);
});

test('a review info that names an ad the page does not hold, or has an unknown shape, is refused', async t => {
  assertRefused(
    await fixture(t, {
      smart_plus_ad_review_infos: [{smart_plus_ad_id: '9999', review_status: 'ALL_AVAILABLE'}],
      material_review_infos: [],
    }).call({...adRows, review: true}),
    'PORTFOLIO_INVALID_RESPONSE',
  );
  assertRefused(await fixture(t, {nothing: true}).call({...adRows, review: true}), 'PORTFOLIO_INVALID_RESPONSE');
});
