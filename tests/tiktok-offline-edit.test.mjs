// Package r25-tiktok-offline-edit (2026-12-07). A Smart+ ad edit may change ad_configuration.tracking_info.tracking_offline_event_set_ids: it was refused as
// "not qualified" although TikTok's update page lists the key. Shape (1 to 50 distinct numeric IDs), the app promotion ad group and the advertiser's own
// offline event set list judge it now. Synthetic IDs only. Ad 5300 is in an app install ad group (306), 5100 in a website one (304), 5200 in a lead one (310);
// the advertiser holds the offline event sets 6000 and 6001.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {editsFixture, config} from './fixtures/tiktok-smart-plus-edits.mjs';
import {tiktokNamedOfflineSets} from '../dist/src/tiktok-offline-sets.js';

const field = 'ad_configuration.tracking_info.tracking_offline_event_set_ids';
const edit = (id, sets) => ({
  smart_plus_ad_id: id,
  ad_configuration: config({tracking_info: {tracking_offline_event_set_ids: sets}}),
});
const offlineReads = f => f.requests.filter(r => r === 'GET /v1.3/offline/get/').length;
const reasons = p => p.data.execute_requirements.reasons.filter(r => r.effect === 'prerequisite_not_checked');

test('an app ad edit changes its offline event sets: one list read, before and after shown, no spend, sent with the IDs and verified', async () => {
  const f = editsFixture();
  try {
    const p = await f.prepared(edit('5300', ['6000', '6001']));
    assert.equal(offlineReads(f), 1);
    assert.deepEqual(reasons(p), []);
    const sets = p.data.creative_impact.offline_event_sets;
    assert.deepEqual([sets.before, sets.after], [null, ['6000', '6001']]);
    assert.match(sets.meaning, /spends nothing/);
    assert.equal(p.data.creative_impact.may_affect_serving, false);
    const x = await f.execute(p.data.review_id);
    assert.equal(x.success, true, JSON.stringify(x));
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.writes[0].ad_configuration.tracking_info.tracking_offline_event_set_ids, ['6000', '6001']);
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v));
  } finally {
    f.store.close();
  }
});

test('a set the advertiser does not have is refused, naming it, and nothing is sent', async () => {
  const f = editsFixture();
  try {
    const r = await f.prepare(edit('5300', ['6000', '6999']));
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.match(r.error.message, /6999 is not among the offline event sets of this advertiser/);
    assert.deepEqual(r.error.details.offline_event_set_ids, ['6999']);
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('an ad of a website or lead ad group is refused with the app promotion sentence, as a create is', async () => {
  const f = editsFixture();
  try {
    for (const id of ['5100', '5200']) {
      const r = await f.prepare(edit(id, ['6000']));
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
      assert.equal(r.error.details.field, field, id);
      assert.match(r.error.message, /valid only on the ads of app promotion ad groups/, id);
    }
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('a list that cannot be read is no refusal: the review carries the prerequisite_not_checked notice', async () => {
  const f = editsFixture();
  try {
    f.behaviour.offline = 'shape';
    const p = await f.prepared(edit('5300', ['6999']));
    assert.equal(reasons(p).length, 1);
  } finally {
    f.store.close();
  }
});

// TikTok's pages (business-api.tiktok.com/portal/docs/update-an-upgraded-smart-ad/v1.3 and create-an-upgraded-smart-ad/v1.3) did not render for the
// implementer on 2026-12-07 (title only); the earlier reading of 2026-12-03 says "Max size: 50" and documents no clearing. An empty list stays refused.
test('an empty list is refused: no clearing is documented', async () => {
  const f = editsFixture();
  try {
    f.ads[5300].ad_configuration.tracking_info.tracking_offline_event_set_ids = ['6000'];
    const r = await f.prepare(edit('5300', []));
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(r.error.details.field, field);
    assert.match(r.error.message, /1 to 50 distinct numeric offline event set IDs/);
  } finally {
    f.store.close();
  }
});

// Lead decision 2026-12-07: only the sets an edit ADDS are checked against the advertiser's list; the ones the ad holds are TikTok's own state.
test('a held set, restated, is no change: no "not qualified" refusal, shown as unchanged, and no list read', async () => {
  const f = editsFixture();
  try {
    f.ads[5300].ad_configuration.tracking_info.tracking_offline_event_set_ids = ['6000'];
    const same = await f.prepared(edit('5300', ['6000']));
    assert.equal(same.data.creative_impact.offline_event_sets.restated_unchanged, true);
    const left = await f.prepared({smart_plus_ad_id: '5300', ad_configuration: config()});
    assert.equal(left.data.creative_impact.offline_event_sets.restated_unchanged, true);
    assert.equal(offlineReads(f), 0);
  } finally {
    f.store.close();
  }
});

test('a held set the advertiser no longer lists, restated or left out, is not refused and makes no list read', async () => {
  const f = editsFixture();
  try {
    f.ads[5300].ad_configuration.tracking_info.tracking_offline_event_set_ids = ['6999'];
    assert.equal((await f.prepare(edit('5300', ['6999']))).success, true);
    assert.equal((await f.prepare({smart_plus_ad_id: '5300', ad_configuration: config()})).success, true);
    assert.equal(offlineReads(f), 0);
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('a newly added absent set is refused even when the ad holds another set', async () => {
  const f = editsFixture();
  try {
    f.ads[5300].ad_configuration.tracking_info.tracking_offline_event_set_ids = ['6000'];
    const r = await f.prepare(edit('5300', ['6000', '6999']));
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.deepEqual(r.error.details.offline_event_set_ids, ['6999']);
  } finally {
    f.store.close();
  }
});

test('a mixed edit (one held stale set plus one new valid set) passes with one list read', async () => {
  const f = editsFixture();
  try {
    f.ads[5300].ad_configuration.tracking_info.tracking_offline_event_set_ids = ['6999'];
    const p = await f.prepared(edit('5300', ['6999', '6001']));
    assert.equal(offlineReads(f), 1);
    assert.deepEqual(reasons(p), []);
    assert.deepEqual(p.data.creative_impact.offline_event_sets.after, ['6999', '6001']);
  } finally {
    f.store.close();
  }
});

test('the lookup names the sets of an update that carries a patch, and the classic ad update reaches the same lookup', () => {
  const smart = {
    gateway: 'tiktok_native_action',
    method: 'POST',
    path: '/v1.3/smart_plus/ad/update/',
    accountId: '123',
    body: {
      smart_plus_ad_id: '5300',
      ad_configuration_patch: {tracking_info: {tracking_offline_event_set_ids: ['6000']}},
    },
  };
  assert.deepEqual(tiktokNamedOfflineSets(smart), ['6000']);
  // Classic: creatives[].tracking_offline_event_set_ids is sent by /v1.3/ad/update/ (pinned further in tests/tiktok-classic-offline-sets.test.mjs).
  assert.deepEqual(
    tiktokNamedOfflineSets({
      ...smart,
      path: '/v1.3/ad/update/',
      body: {creatives: [{tracking_offline_event_set_ids: ['6001']}]},
    }),
    ['6001'],
  );
});
