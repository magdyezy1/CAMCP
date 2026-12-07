// Package r25-undecided-prereq (2026-12-07). A prerequisite a review reads before deciding, where the provider itself refuses a wrong reference: a read that
// PROVES the reference wrong still refuses, a read that failed at the provider (or cannot be read) leaves the check undecided, the review says so and
// nothing is refused on it, and an AMCP authority refusal is never turned into that. Synthetic IDs only; the offline set list's shape is the package's reading.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {MirrorError} from '../dist/src/errors.js';
import {checkPrerequisite, prerequisiteUndecidedReason} from '../dist/src/undecided-prerequisite.js';
import {editsFixture, post, config} from './fixtures/tiktok-smart-plus-edits.mjs';

const lookup = decide => ({what: 'synthetic reference', reads: [{path: '/x'}], decide});
const down = () => {
  throw new MirrorError('UPSTREAM_UNAVAILABLE', 'down', {http_status: 503, provider_code: 50000}, 503, true);
};

test('checkPrerequisite: a read that proves the reference wrong refuses, and it never becomes a pass', async () => {
  await assert.rejects(
    checkPrerequisite(
      lookup(() => {
        throw new MirrorError('INVALID_ARGUMENT', 'wrong reference', {}, 400);
      }),
      async () => ({data: {}}),
    ),
    e => e instanceof MirrorError && e.code === 'INVALID_ARGUMENT',
  );
  assert.deepEqual(
    await checkPrerequisite(
      lookup(() => {}),
      async () => ({data: {}}),
    ),
    {status: 'checked'},
  );
});

test('checkPrerequisite: a read the provider failed, or an answer that cannot be read, is undecided with its reason; each read is one attempt', async () => {
  let seen;
  const failed = await checkPrerequisite(
    lookup(() => assert.fail('no answer to decide')),
    async request => {
      seen = request;
      return down();
    },
  );
  assert.deepEqual(failed, {status: 'undecided', reason: 'read_failed:UPSTREAM_UNAVAILABLE (provider code 50000)'});
  assert.equal(seen.singleAttempt, true);
  const unreadable = await checkPrerequisite(
    lookup(() => {
      throw new TypeError('no such shape');
    }),
    async () => ({data: {}}),
  );
  assert.deepEqual(unreadable, {status: 'undecided', reason: 'unreadable'});
  const sentence = prerequisiteUndecidedReason('synthetic reference', failed.reason);
  assert.match(sentence, /synthetic reference could not be checked/);
  assert.match(sentence, /provider code 50000/);
  assert.match(sentence, /Nothing was refused on this/);
  assert.match(sentence, /the provider decides/);
});

test('checkPrerequisite: a provider refusal with its own code (40001 PROVIDER_ACCESS_DENIED) is undecided; a credential failure is raised', async () => {
  const denied = await checkPrerequisite(
    lookup(() => assert.fail('no answer')),
    async () => {
      throw new MirrorError(
        'PROVIDER_ACCESS_DENIED',
        'denied',
        {provider_code: 40001, layer: 'role_or_asset_access'},
        403,
      );
    },
  );
  assert.equal(denied.status, 'undecided');
  assert.match(
    denied.reason,
    /PROVIDER_ACCESS_DENIED \(provider code 40001; the provider says the login lacks the permission for this read\)/,
  );
  await assert.rejects(
    checkPrerequisite(
      lookup(() => assert.fail('no answer')),
      async () => {
        throw new MirrorError('AUTH_EXPIRED', 'renew', {provider_code: 40100}, 401);
      },
    ),
    e => e.code === 'AUTH_EXPIRED',
  );
});

test('checkPrerequisite: an AMCP authority refusal is raised, not turned into undecided', async () => {
  for (const code of ['RESOURCE_SCOPE_REQUIRED', 'FORBIDDEN', 'CONNECTION_REQUIRED'])
    await assert.rejects(
      checkPrerequisite(
        lookup(() => assert.fail('no answer')),
        async () => {
          throw new MirrorError(code, 'not this actor’s', {}, 403);
        },
      ),
      e => e instanceof MirrorError && e.code === code,
      code,
    );
});

// An app promotion ad group (306 of the fixture): the only kind whose ads take offline event sets.
const appAd = sets => ({
  advertiser_id: '123',
  adgroup_id: '306',
  ad_name: 'App spark',
  operation_status: 'DISABLE',
  creative_list: [post('9001')],
  ad_configuration: config({tracking_info: {tracking_offline_event_set_ids: sets}}),
});
const create = 'tiktok_smart_plus_ad_create';
const offlineReads = f => f.requests.filter(r => r === 'GET /v1.3/offline/get/').length;
const reasons = p => p.data.execute_requirements.reasons.filter(r => r.effect === 'prerequisite_not_checked');

test('TikTok offline event sets: sets the advertiser has pass after one read of its list, with no notice', async () => {
  const f = editsFixture();
  try {
    const p = await f.prepared(appAd(['6000', '6001']), {}, create);
    assert.equal(offlineReads(f), 1);
    assert.deepEqual(reasons(p), []);
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.deepEqual(f.writes[0].ad_configuration.tracking_info.tracking_offline_event_set_ids, ['6000', '6001']);
  } finally {
    f.store.close();
  }
});

test('TikTok offline event sets: a set the advertiser does not have is refused, naming it and the sets it has; nothing is stored or sent', async () => {
  const f = editsFixture();
  try {
    const r = await f.prepare(appAd(['6000', '6999']), {}, create);
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(r.error.details.field, 'ad_configuration.tracking_info.tracking_offline_event_set_ids');
    assert.deepEqual(r.error.details.offline_event_set_ids, ['6999']);
    assert.deepEqual(r.error.details.advertiser_offline_event_set_ids, ['6000', '6001']);
    assert.match(r.error.message, /6999 is not among the offline event sets of this advertiser/);
    assert.match(r.error.message, /advertiser has: 6000, 6001/);
    // An advertiser with none says so.
    for (const id of Object.keys(f.offlineSets)) delete f.offlineSets[id];
    const none = await f.prepare(appAd(['6000']), {}, create);
    assertRefused(none, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.match(none.error.message, /has no offline event set/);
  } finally {
    f.store.close();
  }
});

test('TikTok offline event sets: a list that could not be read leaves the check undecided, the review says so, and nothing is refused on it', async () => {
  for (const mode of ['down', 'refused', 'shape', 'denied']) {
    const f = editsFixture();
    try {
      f.behaviour.offline = mode;
      // 6999 is no set of the advertiser, but nothing proves it: the list was not read.
      const p = await f.prepared(appAd(['6999']), {}, create);
      assert.equal(offlineReads(f), 1, mode);
      const notices = reasons(p);
      assert.equal(notices.length, 1, mode);
      assert.match(
        notices[0].reason,
        /offline event sets named in tracking_offline_event_set_ids could not be checked/,
        mode,
      );
      assert.match(notices[0].reason, /Nothing was refused on this/, mode);
      assert.match(notices[0].reason, /the provider decides/, mode);
      if (mode === 'denied') {
        assert.match(notices[0].reason, /read_failed:PROVIDER_ACCESS_DENIED/);
        assert.match(notices[0].reason, /provider code 40001/);
        assert.match(notices[0].reason, /login lacks the permission for this read/);
        assert.match(notices[0].reason, /TikTok offline event sets/);
      } else if (mode !== 'shape') assert.match(notices[0].reason, /read_failed:/, mode);
      else assert.match(notices[0].reason, /unreadable/);
      // The provider decides at execute: AMCP sends it, as it would a name it could not check.
      assert.equal((await f.execute(p.data.review_id)).success, true, mode);
      assert.equal(f.writes.length, 1, mode);
    } finally {
      f.store.close();
    }
  }
});

test('TikTok offline event sets: a request that names none reads no list and carries no notice', async () => {
  const f = editsFixture();
  try {
    const p = await f.prepared({...appAd(['6000']), ad_configuration: config()}, {}, create);
    assert.equal(offlineReads(f), 0);
    assert.deepEqual(reasons(p), []);
  } finally {
    f.store.close();
  }
});

test('the review’s own state read is not routed through it: a pixel list that cannot be read still refuses the prepare, and nothing is stored', async () => {
  const f = editsFixture();
  try {
    f.behaviour.pixelList = 'down';
    const r = await f.prepare(
      {
        advertiser_id: '123',
        adgroup_id: '310',
        ad_name: 'Lead spark',
        operation_status: 'DISABLE',
        creative_list: [post('9001')],
        page_list: [{page_id: '7700149'}],
        ad_configuration: config({tracking_info: {tracking_pixel_id: '7001'}}),
      },
      {},
      create,
    );
    assertRefused(r, ['UPSTREAM_UNAVAILABLE', 'UPSTREAM_ERROR', 'PROVIDER_UNAVAILABLE'], {
      writes: () => f.writes.length,
    });
  } finally {
    f.store.close();
  }
});
