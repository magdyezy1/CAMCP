// Package r25-tiktok-classic-offline (2026-12-07). The offline event set check of the Upgraded Smart+ ad reaches the classic ad create and update
// (creatives[].tracking_offline_event_set_ids) through the same lookup and the same prerequisite hook. Synthetic IDs only; the list's shape is the
// shape of TikTok's get-offline-event-sets page and live answers (data.event_set_list[].event_set_id).
import test from 'node:test';
import assert from 'node:assert/strict';
import {MirrorError} from '../dist/src/errors.js';
import {tiktokNamedOfflineSets, tiktokPrerequisiteLookups} from '../dist/src/tiktok-offline-sets.js';
import {checkPrerequisite} from '../dist/src/undecided-prerequisite.js';

const plan = (path, creatives, extra = {}) => ({
  gateway: 'tiktok_native_action',
  method: 'POST',
  path,
  accountId: '123',
  body: {advertiser_id: '123', adgroup_id: '306', creatives, ...extra},
  ...extra,
});
const builder = (path, query) => ({gateway: 'tiktok_native_action', method: 'GET', path, query});
const create = '/v1.3/ad/create/';
const update = '/v1.3/ad/update/';
const answer = ids => ({data: {data: {event_set_list: ids.map(event_set_id => ({event_set_id}))}}});
const run = async (p, ids) => {
  const [lookup] = tiktokPrerequisiteLookups(p, builder);
  const seen = [];
  const outcome = await checkPrerequisite(lookup, async r => (seen.push(r), answer(ids)));
  return {outcome, seen, lookup};
};

test('classic ad create and update: the sets the creatives name are found, once each, and the update reaches them too', () => {
  for (const path of [create, update])
    assert.deepEqual(
      tiktokNamedOfflineSets(
        plan(path, [
          {tracking_offline_event_set_ids: ['6000', '6001']},
          {ad_name: 'x'},
          {tracking_offline_event_set_ids: ['6001', 'abc']},
        ]),
      ),
      ['6000', '6001'],
      path,
    );
  // Other TikTok writes and other gateways name none here.
  assert.deepEqual(
    tiktokNamedOfflineSets(plan('/v1.3/adgroup/create/', [{tracking_offline_event_set_ids: ['6000']}])),
    [],
  );
  assert.deepEqual(
    tiktokNamedOfflineSets({
      ...plan(create, [{tracking_offline_event_set_ids: ['6000']}]),
      gateway: 'meta_native_action',
    }),
    [],
  );
});

test('classic ad: several creatives naming sets cause one read of the advertiser list, and held sets pass', async () => {
  const p = plan(update, [
    {ad_id: '1', tracking_offline_event_set_ids: ['6000']},
    {ad_id: '2', tracking_offline_event_set_ids: ['6000', '6001']},
  ]);
  const lookups = tiktokPrerequisiteLookups(p, builder);
  assert.equal(lookups.length, 1);
  assert.equal(lookups[0].reads.length, 1);
  assert.equal(lookups[0].reads[0].path, '/v1.3/offline/get/');
  assert.equal(lookups[0].reads[0].action, 'tiktok_offline_get');
  const {outcome, seen} = await run(p, ['6000', '6001']);
  assert.deepEqual(outcome, {status: 'checked'});
  assert.equal(seen.length, 1);
});

test('classic ad: a set the list proves absent is refused, naming it, the field of its creative and the sets the advertiser has', async () => {
  const p = plan(create, [{tracking_offline_event_set_ids: ['6000']}, {tracking_offline_event_set_ids: ['6999']}]);
  await assert.rejects(
    run(p, ['6000', '6001']),
    e =>
      e instanceof MirrorError &&
      e.code === 'INVALID_ARGUMENT' &&
      e.details.field === 'creatives[1].tracking_offline_event_set_ids' &&
      JSON.stringify(e.details.offline_event_set_ids) === '["6999"]' &&
      JSON.stringify(e.details.advertiser_offline_event_set_ids) === '["6000","6001"]' &&
      e.details.submission === 'not_sent' &&
      /6999 is not among the offline event sets of this advertiser/.test(e.message) &&
      /Nothing was sent/.test(e.message),
  );
  await assert.rejects(run(p, []), e => e.code === 'INVALID_ARGUMENT' && /has no offline event set/.test(e.message));
});

test('classic ad: a list that failed (40001 denied, 503) or cannot be read is undecided, never a refusal', async () => {
  const p = plan(create, [{tracking_offline_event_set_ids: ['6999']}]);
  const [lookup] = tiktokPrerequisiteLookups(p, builder);
  const denied = await checkPrerequisite(lookup, async () => {
    throw new MirrorError('PROVIDER_ACCESS_DENIED', 'denied', {provider_code: 40001}, 403);
  });
  assert.equal(denied.status, 'undecided');
  assert.match(denied.reason, /provider code 40001/);
  const down = await checkPrerequisite(lookup, async () => {
    throw new MirrorError('UPSTREAM_UNAVAILABLE', 'down', {http_status: 503, provider_code: 50000}, 503, true);
  });
  assert.equal(down.status, 'undecided');
  for (const data of [
    {data: {offline_sets: []}},
    {data: {data: {event_set_list: [{id: '6999'}]}}},
    {data: {data: {event_set_list: [], page_info: {total_number: 3}}}},
  ])
    assert.deepEqual(await checkPrerequisite(lookup, async () => ({data})), {
      status: 'undecided',
      reason: 'unreadable',
    });
});

test('classic ad: a request naming no set reads nothing', () => {
  for (const creatives of [
    [{ad_name: 'x'}],
    [],
    [{tracking_offline_event_set_ids: []}],
    [{tracking_offline_event_set_ids: ['x']}],
  ])
    assert.deepEqual(tiktokPrerequisiteLookups(plan(create, creatives), builder), []);
});
