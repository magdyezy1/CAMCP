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
    {
      id: TIKTOK,
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'every_change'}});
  const ads = {
    6100: info('6100', 'UNAVAILABLE'),
    6101: info('6101', 'ALL_AVAILABLE'),
    6102: info('6102', 'UNAVAILABLE', 'APPEALING'),
    6103: info('6103', 'PART_AVAILABLE', 'APPEAL_FAILED'),
    // An ad of another advertiser: the review info answers it, the advertiser's own ad list does not.
    6200: info('6200', 'UNAVAILABLE'),
    // Available as a whole, with one rejected creative.
    6201: info('6201', 'ALL_AVAILABLE'),
    // The list returns the ID, but the row names another advertiser (the family's own ownership rule, past the kit's ID match).
    6202: info('6202', 'UNAVAILABLE'),
    // Listed for the advertiser, but absent from the review info.
    6203: info('6203', 'UNAVAILABLE'),
  };
  const unreviewed = new Set(['6203']);
  const foreign = new Set(['6200']),
    creatives = {
      6201: [
        {
          ad_material_id: 'm9',
          smart_plus_ad_id: '6201',
          review_status: 'UNAVAILABLE',
          reject_info: [{reasons: ['Misleading claim']}],
        },
      ],
    };
  // A wrong answer: asked for 6300, TikTok names 6100.
  ads[6300] = info('6100', 'UNAVAILABLE');
  let lagging = false;
  const requests = [],
    writes = [];
  let n = 0;
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const u = new URL(String(raw)),
      path = u.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET';
    requests.push(method + ' ' + path);
    if (method === 'GET' && path === '/v1.3/smart_plus/ad/get/') {
      const want = JSON.parse(u.searchParams.get('filtering')).smart_plus_ad_ids,
        rows = want
          .filter(id => ads[id] && !foreign.has(id))
          .map(id => ({
            smart_plus_ad_id: id,
            ...(id === '6202' ? {advertiser_id: '999'} : {}),
            adgroup_id: '300',
            ad_name: 'Ad',
            operation_status: 'ENABLE',
          }));
      return ok({list: rows, page_info: {page: 1, page_size: 100, total_number: rows.length, total_page: 1}});
    }
    if (method === 'GET' && path === '/v1.3/smart_plus/ad/review_info/') {
      const want = JSON.parse(u.searchParams.get('smart_plus_ad_ids'));
      return ok({
        smart_plus_ad_review_infos: want
          .filter(id => ads[id] && !unreviewed.has(id))
          .map(id => structuredClone(ads[id])),
        material_review_infos: want.flatMap(id => creatives[id] ?? []),
      });
    }
    if (method === 'POST' && path === '/v1.3/smart_plus/ad/appeal/') {
      const b = JSON.parse(init.body);
      writes.push(b);
      if (!lagging) ads[b.smart_plus_ad_id].appeal_status = 'APPEALING';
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
    prepare: payload =>
      call('amcp_write', {action: 'prepare', gateway, connection_id: TIKTOK, arguments: args(payload)}),
    execute: id => call('amcp_write', {action: 'execute', review_id: id, idempotency_key: id, confirmed: true}),
    verify: id => call('amcp_campaign', {action: 'verify', review_id: id}),
    lag: v => {
      lagging = v;
    },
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
    assertRefused(await f.prepare({smart_plus_ad_id: '6101'}), 'INVALID_TIKTOK_SMART_PLUS_APPEAL', {
      writes: () => f.writes.length,
    });
    assertRefused(await f.prepare({smart_plus_ad_id: '6102'}), 'INVALID_TIKTOK_SMART_PLUS_APPEAL', {
      writes: () => f.writes.length,
    });
    assertRefused(await f.prepare({smart_plus_ad_id: '6199'}), 'STATE_TARGET_MISMATCH', {
      writes: () => f.writes.length,
    });
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('an ad the advertiser’s own list does not return is refused though the review info answers it, and none of it is shown', async () => {
  const f = fixture();
  try {
    const r = await f.prepare({smart_plus_ad_id: '6200'});
    assertRefused(r, 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length});
    assert.doesNotMatch(JSON.stringify(r), /Restricted content|UNAVAILABLE/);
    assert.equal(f.writes.length, 0);
    const other = await f.prepare({smart_plus_ad_id: '6202'});
    assertRefused(other, 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length});
    assert.match(JSON.stringify(other), /not returned by TikTok’s ad list for the selected advertiser/);
    const unseen = await f.prepare({smart_plus_ad_id: '6203'});
    assertRefused(unseen, 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length});
    assert.match(JSON.stringify(unseen), /not returned by TikTok’s review info/);
  } finally {
    f.store.close();
  }
});

test('a review info that names another ad than the one asked for is refused as incomplete state', async () => {
  const f = fixture();
  try {
    const r = await f.prepare({smart_plus_ad_id: '6300'});
    assertRefused(r, 'INCOMPLETE_STATE', {writes: () => f.writes.length});
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('an ad that is available as a whole but holds a rejected creative can be appealed', async () => {
  const f = fixture();
  try {
    const p = await f.prepare({smart_plus_ad_id: '6201'});
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 500));
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('the impact says an approved appeal lets an enabled ad deliver', async () => {
  const f = fixture();
  try {
    const p = await f.prepare({smart_plus_ad_id: '6100'}),
      impact = p.data.creative_impact ?? p.data.impact;
    assert.equal(impact.may_affect_serving, true);
    assert.equal(impact.ad.operation_status, 'ENABLE');
    assert.match(impact.effect, /can deliver and spend/);
  } finally {
    f.store.close();
  }
});

test('a read-back before TikTok shows the appeal is not a mismatch, and a later one verifies', async () => {
  const f = fixture();
  try {
    f.lag(true);
    const p = await f.prepare({smart_plus_ad_id: '6100'});
    assert.equal((await f.execute(p.data.review_id)).success, true);
    const early = await f.verify(p.data.review_id);
    assert.notEqual(early.data?.status, 'verified');
    assert.notEqual(early.error?.code, 'VERIFICATION_MISMATCH', JSON.stringify(early).slice(0, 400));
    f.lag(false);
    f.ads[6100].appeal_status = 'APPEALING';
    assert.equal((await f.verify(p.data.review_id)).data.status, 'verified');
  } finally {
    f.store.close();
  }
});

test('re-appealing an ad whose earlier appeal failed is not verified by the old APPEAL_FAILED (last look S2-C)', async () => {
  const f = fixture();
  try {
    f.lag(true);
    const p = await f.prepare({smart_plus_ad_id: '6103'});
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 400));
    assert.equal((await f.execute(p.data.review_id)).success, true);
    const early = await f.verify(p.data.review_id);
    assert.notEqual(early.data?.status, 'verified', JSON.stringify(early).slice(0, 400));
    f.ads[6103].appeal_status = 'APPEALING';
    assert.equal((await f.verify(p.data.review_id)).data.status, 'verified');
  } finally {
    f.store.close();
  }
});

test('two reviews of one appeal are never both sent while TikTok still shows NOT_APPEALED (last look S2-B)', async () => {
  const f = fixture();
  try {
    f.lag(true);
    const first = await f.prepare({smart_plus_ad_id: '6100'}),
      second = await f.prepare({smart_plus_ad_id: '6100'});
    assert.equal((await f.execute(first.data.review_id)).success, true);
    assertRefused(await f.execute(second.data.review_id), 'DUPLICATE_OF_COMPLETED_WRITE');
    assert.equal(f.writes.length, 1, 'one request only');
  } finally {
    f.store.close();
  }
});

test('an uncertain appeal holds a second one back, and reconcile under lag is indeterminate with no replacement (last look S2-B)', async () => {
  const f = fixture({lose: true}),
    saved = [process.env.AMCP_WRITE_RECONCILE_DELAY_MS, process.env.AMCP_WRITE_RECONCILE_ROUND_MS];
  try {
    f.lag(true);
    const p = await f.prepare({smart_plus_ad_id: '6100'});
    assertRefused(await f.execute(p.data.review_id), 'WRITE_OUTCOME_UNCERTAIN');
    assertRefused(await f.prepare({smart_plus_ad_id: '6100'}), 'DUPLICATE_OF_UNCERTAIN_WRITE');
    process.env.AMCP_WRITE_RECONCILE_DELAY_MS = '0';
    process.env.AMCP_WRITE_RECONCILE_ROUND_MS = '0';
    const rec = await f.call('amcp_write', {action: 'reconcile', review_id: p.data.review_id});
    assert.equal(rec.success, true, JSON.stringify(rec).slice(0, 500));
    assert.equal(rec.data.classification, 'indeterminate', JSON.stringify(rec.data).slice(0, 500));
    assert.equal(rec.data.reason, 'not_shown_yet');
    assert.notEqual(rec.data.next_call?.arguments?.action, 'prepare', 'AMCP never proposes a replacement appeal');
    assert.equal(f.writes.length, 1);
  } finally {
    for (const [i, name] of ['AMCP_WRITE_RECONCILE_DELAY_MS', 'AMCP_WRITE_RECONCILE_ROUND_MS'].entries())
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    f.store.close();
  }
});

test('an appeal that began between prepare and execute is refused at execute with no write', async () => {
  const f = fixture();
  try {
    const p = await f.prepare({smart_plus_ad_id: '6100'});
    f.ads[6100].appeal_status = 'APPEALING';
    const r = await f.execute(p.data.review_id);
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_APPEAL');
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('a native call of the appeal is not a read: it answers WRITE_REVIEW_REQUIRED without a request', async () => {
  const f = fixture();
  try {
    const r = await f.call(gateway, {
      action: 'tiktok_smart_plus_ad_appeal',
      account_id: account,
      connection_id: TIKTOK,
      payload: {smart_plus_ad_id: '6100'},
      dry_run: false,
    });
    assertRefused(r, 'WRITE_REVIEW_REQUIRED', {writes: () => f.writes.length});
    assert.equal(f.requests.length, 0);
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
      [{smart_plus_ad_id: '6100', appeal_reason: 'a\u0000b'}, 'appeal_reason'],
      [
        {smart_plus_ad_id: '6100', attachment_list: Array.from({length: 101}, (_, i) => 'https://a.example.com/' + i)},
        'attachment_list',
      ],
      [{smart_plus_ad_id: '6100', attachment_list: [7]}, 'attachment_list'],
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

test('limits the page does not state are not applied: an empty or http list, a long link and a long reason are accepted', async () => {
  const f = fixture();
  try {
    for (const extra of [
      {attachment_list: []},
      {attachment_list: ['http://files.example.com/a.pdf']},
      {attachment_list: ['https://files.example.com/' + 'a'.repeat(3000)]},
      {appeal_reason: 'x'.repeat(10001)},
      {appeal_reason: '  '},
    ]) {
      const p = await f.prepare({smart_plus_ad_id: '6100', ...extra});
      assert.equal(p.success, true, JSON.stringify(extra).slice(0, 80) + ' ' + JSON.stringify(p).slice(0, 300));
    }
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
    assertRefused(first, 'WRITE_OUTCOME_UNCERTAIN');
    const again = await f.execute(p.data.review_id);
    assertRefused(again, 'WRITE_OUTCOME_UNCERTAIN');
    assert.equal(f.writes.length, 1, 'one request only');
  } finally {
    f.store.close();
  }
});
