import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {account, catalogFixture, ok} from './helpers/tiktok-catalog-fixture.mjs';
import {tiktokCreated} from '../dist/src/tiktok-write-reconciliation.js';

/**
 * Offline event sets (r25-tiktok-offline-writes), from TikTok's pages read 2026-12-07: create-an-offline-event-set,
 * update-an-offline-event-set, delete-an-offline-event-set and get-offline-event-sets (v1.3). Every ID is synthetic.
 * /offline/get/ answers `data.event_set_list`.
 */
const create = {advertiser_id: account, name: 'DNU in-store', description: 'Synthetic set', auto_tracking: false};
const row = (id, name, auto = false) => ({
  advertiser_id: account,
  event_set_id: id,
  name,
  description: '',
  auto_tracking: auto,
  create_time: '2026-12-01T00:00:00Z',
  update_time: '2026-12-01T00:00:00Z',
});
function fixture(sets = [row('9001', 'Existing store sales'), row('9002', 'Another set')], extra = {}) {
  return catalogFixture({
    bindBc: false,
    bindCatalog: false,
    state: {sets, next: 9100},
    provider({method, path, body, state}) {
      if (method === 'GET' && path === '/v1.3/offline/get/') return {event_set_list: state.sets.map(s => ({...s}))};
      if (method === 'POST' && path === '/v1.3/offline/create/') {
        const id = String(state.next++);
        state.sets.push({...row(id, body.name, body.auto_tracking === true), description: body.description ?? ''});
        return {event_set_id: id};
      }
      if (method === 'POST' && path === '/v1.3/offline/update/') {
        const s = state.sets.find(x => x.event_set_id === body.event_set_id);
        if (body.name !== undefined) s.name = body.name;
        if (body.auto_tracking !== undefined) s.auto_tracking = body.auto_tracking;
        return {...s};
      }
      if (method === 'POST' && path === '/v1.3/offline/delete/') {
        state.sets = state.sets.filter(x => x.event_set_id !== body.event_set_id);
        return {};
      }
    },
    ...extra,
  });
}

test('an offline event set is created, changed and deleted: nothing is sent at prepare, the review says it spends nothing, each is read back', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_offline_create', create));
    assert.equal(f.writes(), 0, 'prepare sends no write');
    assert.deepEqual(f.sent, []);
    assert.match(p.data.creative_impact.effect, /spends no money, starts no delivery/);
    assert.match(p.data.creative_impact.terms, /Business Products \(Data\) Terms/);
    assert.equal(p.data.creative_impact.may_affect_serving, false);
    assert.equal(p.data.summary.entity, 'offline event set');
    assert.match(p.data.summary.text, /^Create 1 offline event set in account /);
    ok(await f.execute(p));
    assert.deepEqual(f.sent, [{path: '/v1.3/offline/create/', body: create}]);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');

    const up = ok(
      await f.prepare('tiktok_offline_update', {
        advertiser_id: account,
        event_set_id: '9100',
        name: 'DNU renamed',
        auto_tracking: true,
      }),
    );
    assert.match(up.data.creative_impact.effect, /campaigns created afterwards/);
    ok(await f.execute(up));
    assert.equal(f.state.sets.find(s => s.event_set_id === '9100').name, 'DNU renamed');
    assert.equal(ok(await f.verify(up)).data.status, 'verified');

    const del = ok(await f.prepare('tiktok_offline_delete', {advertiser_id: account, event_set_id: '9100'}));
    assert.match(del.data.summary.text, /^Delete 1 offline event set in account /);
    assert.match(del.data.creative_impact.effect, /cannot be undone/);
    ok(await f.execute(del));
    assert.equal(ok(await f.verify(del)).data.status, 'verified');
    assert.equal(
      f.state.sets.some(s => s.event_set_id === '9100'),
      false,
    );
  } finally {
    f.close();
  }
});

test('the fields are exactly the pages’: anything else is refused before any request', async () => {
  const f = fixture();
  try {
    const refuse = async (action, payload, field) => {
      const r = await f.prepare(action, payload);
      assertRefused(r, 'INVALID_TIKTOK_OFFLINE_EVENT_SET', {writes: f.writes});
      assert.match(r.error.details.field, field);
    };
    await refuse('tiktok_offline_create', {...create, name: ''}, /name/);
    await refuse('tiktok_offline_create', {...create, name: 'x'.repeat(41)}, /name/);
    await refuse('tiktok_offline_create', {...create, name: 7}, /name/);
    await refuse('tiktok_offline_create', {...create, auto_tracking: 'true'}, /auto_tracking/);
    await refuse('tiktok_offline_create', {...create, description: 5}, /description/);
    await refuse('tiktok_offline_create', {...create, event_set_id: '9001'}, /event_set_id/);
    await refuse('tiktok_offline_update', {advertiser_id: account, event_set_id: 'abc', name: 'x'}, /event_set_id/);
    await refuse('tiktok_offline_update', {advertiser_id: account, event_set_id: '9001'}, /name/);
    await refuse(
      'tiktok_offline_update',
      {advertiser_id: account, event_set_id: '9001', description: 'x'},
      /description/,
    );
    await refuse('tiktok_offline_delete', {advertiser_id: account, event_set_id: '0'}, /event_set_id/);
    await refuse('tiktok_offline_delete', {advertiser_id: account, event_set_id: '9001', name: 'x'}, /name/);
    const other = await f.prepare('tiktok_offline_create', {...create, advertiser_id: '999'});
    // Another advertiser is refused by the scope guard before the family's own check.
    assertRefused(other, 'ACCOUNT_SCOPE_MISMATCH', {writes: f.writes});
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
});

test('a create or rename to a name another set holds is refused (any case), and an eleventh auto-tracking set', async () => {
  const f = fixture();
  try {
    assertRefused(
      await f.prepare('tiktok_offline_create', {...create, name: ' existing STORE sales '}),
      'CONFIGURATION_EXISTS',
      {writes: f.writes},
    );
    assertRefused(
      await f.prepare('tiktok_offline_update', {advertiser_id: account, event_set_id: '9001', name: 'another set'}),
      'CONFIGURATION_EXISTS',
      {writes: f.writes},
    );
    assertRefused(
      await f.prepare('tiktok_offline_update', {
        advertiser_id: account,
        event_set_id: '9001',
        name: 'Existing store sales',
      }),
      'INVALID_TIKTOK_OFFLINE_EVENT_SET',
      {writes: f.writes},
    );
  } finally {
    f.close();
  }
  const full = fixture(
    Array.from({length: 10}, (_, i) => row(String(9200 + i), 'Auto ' + i, true)).concat(row('9300', 'Manual')),
  );
  try {
    assertRefused(
      await full.prepare('tiktok_offline_create', {...create, auto_tracking: true}),
      'INVALID_TIKTOK_OFFLINE_EVENT_SET',
      {
        writes: full.writes,
      },
    );
    assertRefused(
      await full.prepare('tiktok_offline_update', {advertiser_id: account, event_set_id: '9300', auto_tracking: true}),
      'INVALID_TIKTOK_OFFLINE_EVENT_SET',
      {writes: full.writes},
    );
    ok(await full.prepare('tiktok_offline_create', {...create, auto_tracking: false}));
    ok(
      await full.prepare('tiktok_offline_update', {advertiser_id: account, event_set_id: '9200', auto_tracking: false}),
    );
  } finally {
    full.close();
  }
});

test('a set that is not in the advertiser’s list is refused for an update and a delete, before any write', async () => {
  const f = fixture();
  try {
    for (const [action, payload] of [
      ['tiktok_offline_update', {advertiser_id: account, event_set_id: '5555', name: 'Foreign'}],
      ['tiktok_offline_delete', {advertiser_id: account, event_set_id: '5555'}],
    ])
      assertRefused(await f.prepare(action, payload), 'STATE_NOT_FOUND', {writes: f.writes});
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});

test('a delete is destructive: allow_deletion:false refuses it, the owner’s tier asks destructive_confirmed, and the review names the set', async () => {
  const f = fixture();
  try {
    const del = ok(await f.prepare('tiktok_offline_delete', {advertiser_id: account, event_set_id: '9001'}));
    const reason = del.data.execute_requirements.reasons.find(r => r.effect === 'destructive').reason;
    assert.match(reason, /^This deletes or removes offline event set "Existing store sales" \(9001\)/);
    assert.doesNotMatch(reason, /POST|\/v1\.3\//);
    f.setPolicy({allow_deletion: false});
    assertRefused(await f.execute(del), 'POLICY_DELETION_FORBIDDEN', {writes: f.writes});
    f.setPolicy({allow_deletion: true, require_destructive_confirmation: true});
    const again = ok(await f.prepare('tiktok_offline_delete', {advertiser_id: account, event_set_id: '9001'}));
    assert.equal(again.data.execute_requirements.destructive_confirmed, true);
    assertRefused(await f.execute(again), 'DESTRUCTIVE_CONFIRMATION_REQUIRED', {writes: f.writes});
    assert.equal(f.writes(), 0);
    ok(await f.execute(again, {destructive_confirmed: true}));
    assert.equal(f.writes(), 1);
  } finally {
    f.close();
  }
});

test('a state read TikTok refuses keeps refusing the review: nothing is stored as a guess and nothing is sent', async () => {
  const f = fixture(undefined, {
    provider: ({method, path}) =>
      method === 'GET' && path === '/v1.3/offline/get/'
        ? Response.json({code: 40001, message: 'no permission', request_id: 'synthetic', data: {}})
        : undefined,
  });
  try {
    for (const [action, payload] of [
      ['tiktok_offline_create', create],
      ['tiktok_offline_update', {advertiser_id: account, event_set_id: '9001', name: 'x'}],
      ['tiktok_offline_delete', {advertiser_id: account, event_set_id: '9001'}],
    ]) {
      assertRefused(await f.prepare(action, payload), 'PROVIDER_ACCESS_DENIED', {writes: f.writes});
    }
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});

test('event uploads about people stay blocked: offline track and batch have no reviewed contract', async () => {
  const f = fixture();
  try {
    for (const [action, payload] of [
      [
        'tiktok_offline_track',
        {event_set_id: '9001', event: 'Purchase', context: {}, properties: {}, timestamp: '2026-12-01T00:00:00Z'},
      ],
      ['tiktok_offline_batch', {event_set_id: '9001', batch: []}],
    ])
      assertRefused(await f.prepare(action, payload), 'WRITE_CONTRACT_UNAVAILABLE', {writes: f.writes});
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
});

test('a lost create is reconciled by name against the frozen list of sets', () => {
  const plan = {
    gateway: 'tiktok_native_action',
    accountId: '123',
    method: 'POST',
    path: '/v1.3/offline/create/',
    body: create,
  };
  const lookup = tiktokCreated(
    plan,
    (path, query) => ({gateway: 'tiktok_native_action', method: 'GET', path, query, headers: {}}),
    {
      state: [],
      claimedAt: Date.now(),
      existing: {ids: ['9001'], whole: true},
    },
  );
  assert.equal(lookup.reads[0].path, '/v1.3/offline/get/');
  const answer = rows => ({data: {code: 0, data: {event_set_list: rows}}});
  const hit = lookup.match([answer([row('9001', 'Existing store sales'), row('9150', 'DNU in-store')])]);
  assert.deepEqual(
    hit.found.map(x => x.id),
    ['9150'],
  );
  assert.equal(hit.complete, true);
  assert.equal(lookup.receipt(hit.found).data.event_set_id, '9150');
  // A set of that name that was already there before the create is no match.
  assert.equal(lookup.match([answer([row('9001', 'DNU in-store')])]).found.length, 0);
});
