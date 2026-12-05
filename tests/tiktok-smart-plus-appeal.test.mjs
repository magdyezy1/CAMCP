import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {withheldWriteReason} from '../dist/src/withheld-writes.js';

/**
 * r25-m4b-smartinsight (R5): appealing the rejection of an Upgraded Smart+ ad. API for Business v1.3 "Appeal rejection of an Upgraded Smart+ Ad"
 * (POST /smart_plus/ad/appeal/: advertiser_id, smart_plus_ad_id, appeal_reason, attachment_list; answers code 0 and an empty data) and "Get the Review
 * Info of Upgraded Smart+ Ads" (read 2026-12-05). The review reads the ad's review info; the read-back reads its appeal_status.
 */
const TIKTOK = '38383838-3838-4383-8383-383838383838',
  gateway = 'tiktok_native_action',
  account = '123';
const actor = {tenantId: 'tiktok-smart-plus-appeal', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  key = Buffer.alloc(32, 98).toString('base64');
const info = (id, review, appeal = 'NOT_APPEALED') => ({
  smart_plus_ad_id: id,
  review_status: review,
  passed_locations: null,
  appeal_status: appeal,
  appeal_reject_reasons: null,
  reject_info:
    review === 'ALL_AVAILABLE'
      ? []
      : [{reasons: ['Restricted content'], suggestion: 'Replace the video', content_info: {content_type: 'ModeVideo'}}],
});
function fixture({lose} = {}) {
  const store = new Store(':memory:', key);
  store.putConnection(
    owner,
    {id: TIKTOK, tenantId: actor.tenantId, gateway, accounts: [account], writeAccounts: [account], enabled: true, label: 'Synthetic', scopes: []},
    {accessToken: 'synthetic'},
  );
  saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'every_change'}});
  const ads = {
    6100: info('6100', 'UNAVAILABLE'),
    6101: info('6101', 'ALL_AVAILABLE'),
    6102: info('6102', 'UNAVAILABLE', 'APPEALING'),
    6103: info('6103', 'PART_AVAILABLE', 'APPEAL_FAILED'),
  };
  const requests = [],
    writes = [];
  let n = 0;
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const u = new URL(String(raw)),
      path = u.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET';
    requests.push(method + ' ' + path);
    if (method === 'GET' && path === '/v1.3/smart_plus/ad/review_info/') {
      const want = JSON.parse(u.searchParams.get('smart_plus_ad_ids'));
      return ok({
        smart_plus_ad_review_infos: want.filter(id => ads[id]).map(id => structuredClone(ads[id])),
        material_review_infos: [],
      });
    }
    if (method === 'POST' && path === '/v1.3/smart_plus/ad/appeal/') {
      const b = JSON.parse(init.body);
      writes.push(b);
      ads[b.smart_plus_ad_id].appeal_status = 'APPEALING';
      if (lose) throw new Error('Synthetic accepted response lost');
      return ok({});
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const call = (tool, input) => service.call(tool, input, actor),
    args = payload => ({action: 'tiktok_smart_plus_ad_appeal', account_id: account, payload});
  return {
    store,
    ads,
    requests,
    writes,
    call,
    prepare: payload => call('amcp_write', {action: 'prepare', gateway, connection_id: TIKTOK, arguments: args(payload)}),
    execute: id => call('amcp_write', {action: 'execute', review_id: id, idempotency_key: id, confirmed: true}),
    verify: id => call('amcp_campaign', {action: 'verify', review_id: id}),
  };
}

test('the appeal is no longer withheld: it is a reviewed family with its own checks', () => {
  assert.equal(withheldWriteReason(gateway, 'tiktok_smart_plus_ad_appeal'), undefined);
  assert.ok(withheldWriteReason(gateway, 'tiktok_adgroup_appeal'), 'the classic ad group appeal stays withheld');
});

test('a rejected ad is appealed through prepare and execute, shown without links, and read back', async () => {
  const f = fixture();
  try {
    const body = {
      smart_plus_ad_id: '6100',
      appeal_reason: 'The video shows a licensed product',
      attachment_list: ['https://files.example.com/licence.pdf?sig=secret'],
    };
    const p = await f.prepare(body);
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 500));
    const impact = p.data.creative_impact ?? p.data.impact;
    assert.equal(impact.ad.review_status, 'UNAVAILABLE');
    assert.equal(impact.appeal_reason, body.appeal_reason);
    assert.deepEqual(impact.attachments, {count: 1, hosts: ['files.example.com']});
    assert.doesNotMatch(JSON.stringify(p.data), /sig=secret/);
    assert.equal(f.writes.length, 0, 'prepare writes nothing');
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.deepEqual(f.writes, [{advertiser_id: account, ...body}]);
    assert.equal((await f.verify(p.data.review_id)).data.status, 'verified');
    assert.equal((await f.execute(p.data.review_id)).data.replayed, true);
    assert.equal(f.writes.length, 1);
    // PART_AVAILABLE with an earlier failed appeal is not refused: the page names no further condition.
    assert.equal((await f.prepare({smart_plus_ad_id: '6103'})).success, true);
  } finally {
    f.store.close();
  }
});

test('an ad that passed review, one already being appealed and another advertiser’s ad are refused before any write', async () => {
  const f = fixture();
  try {
    assertRefused(await f.prepare({smart_plus_ad_id: '6101'}), 'INVALID_TIKTOK_SMART_PLUS_APPEAL', {writes: () => f.writes.length});
    assertRefused(await f.prepare({smart_plus_ad_id: '6102'}), 'INVALID_TIKTOK_SMART_PLUS_APPEAL', {writes: () => f.writes.length});
    assertRefused(await f.prepare({smart_plus_ad_id: '6199'}), 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length});
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('malformed requests are refused before any request, naming each broken field', async () => {
  const f = fixture();
  try {
    for (const [payload, field] of [
      [{}, 'smart_plus_ad_id'],
      [{smart_plus_ad_id: '6100', ad_name: 'x'}, 'ad_name'],
      [{smart_plus_ad_id: '6100', appeal_reason: '  '}, 'appeal_reason'],
      [{smart_plus_ad_id: '6100', attachment_list: []}, 'attachment_list'],
      [{smart_plus_ad_id: '6100', attachment_list: ['http://insecure.example.com/a']}, 'attachment_list'],
      [{smart_plus_ad_id: '6100', attachment_list: Array.from({length: 101}, (_, i) => 'https://a.example.com/' + i)}, 'attachment_list'],
    ]) {
      const r = await f.prepare(payload);
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_APPEAL');
      assert.match(JSON.stringify(r.error), new RegExp(field));
    }
    assert.equal(f.requests.length, 0);
  } finally {
    f.store.close();
  }
});

test('a lost answer is never sent again and the ad whose appeal is already processing is refused at execute', async () => {
  const f = fixture({lose: true});
  try {
    const p = await f.prepare({smart_plus_ad_id: '6100'});
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 300));
    const first = await f.execute(p.data.review_id);
    assert.equal(first.success, false);
    const again = await f.execute(p.data.review_id);
    assert.equal(again.success, false);
    assert.equal(f.writes.length, 1, 'one request only');
  } finally {
    f.store.close();
  }
});
