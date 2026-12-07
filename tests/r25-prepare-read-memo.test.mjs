import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as later} from 'node:timers/promises';
import {MirrorError} from '../dist/src/errors.js';
import {prepareRequest, withPrepareReadMemo} from '../dist/src/prepare-read-memo.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {lifecycle} from './helpers/review-lifecycle.mjs';

/**
 * r25-prepare-memo: inside ONE prepare an identical read-only request is sent once. It is never used at execute (or anywhere outside a
 * prepare), never shared between prepares, accounts, logins or actors, never keeps a failure, and hands every asker its own copy.
 * Every ID is synthetic; nothing leaves the process.
 */
const actor = {tenantId: 't', userId: 'u', role: 'operator'},
  connection = {id: 'c1', tenantId: 't', gateway: 'tiktok_native_action'},
  auth = {accessToken: 'synthetic-a'},
  read = (extra = {}) => ({
    gateway: 'tiktok_native_action',
    accountId: '7001',
    action: 'tiktok_smart_plus_campaign_get',
    method: 'GET',
    path: '/v1.3/smart_plus/campaign/get/',
    query: {advertiser_id: '7001', page_size: 100},
    headers: {},
    readOnly: true,
    ...extra,
  });
const ok = () => ({status: 200, headers: {}, data: {code: 0, data: {list: [{campaign_id: '9'}]}}});
function transport(answer = ok) {
  let n = 0;
  return {
    request: async () => {
      n++;
      return answer(n);
    },
    count: () => n,
  };
}
const ask = (t, request = read(), who = actor, login = connection, creds = auth) =>
  prepareRequest(t, who)(request, login, creds);

test('an identical read inside one prepare is sent once, whatever the order of its query keys', async () => {
  const t = transport();
  await withPrepareReadMemo(async () => {
    await ask(t);
    await ask(t, read({query: {page_size: 100, advertiser_id: '7001'}, action: 'tiktok_smart_plus_campaign_get'}));
  });
  assert.equal(t.count(), 1);
});

test('a read that differs in any part of its key goes to the provider again', async () => {
  const t = transport();
  await withPrepareReadMemo(async () => {
    await ask(t);
    await ask(t, read({path: '/v1.3/smart_plus/adgroup/get/'}));
    await ask(t, read({query: {advertiser_id: '7001', page_size: 50}}));
    await ask(t, read({method: 'POST', body: {a: 1}}));
    await ask(t, read({headers: {'x-a': '1'}}));
    await ask(t, read({gateway: 'meta_native_action'}));
  });
  assert.equal(t.count(), 6);
});

test('another account, login, credentials or actor does not share an answer', async () => {
  const t = transport();
  await withPrepareReadMemo(async () => {
    await ask(t);
    await ask(t, read({accountId: '7002', query: {advertiser_id: '7001', page_size: 100}}));
    await ask(t, read(), actor, {...connection, id: 'c2'});
    await ask(t, read(), actor, connection, {accessToken: 'synthetic-b'});
    await ask(t, read(), {...actor, userId: 'other'});
    await ask(t, read(), {...actor, tenantId: 'other'});
  });
  assert.equal(t.count(), 6);
});

test('a failed read is not kept: the next identical read in the same prepare asks the provider again', async () => {
  const t = transport(n => {
    if (n === 1) throw new MirrorError('UPSTREAM_ERROR', 'synthetic');
    if (n === 2) return {status: 500, headers: {}, data: {code: 1}};
    return ok();
  });
  await withPrepareReadMemo(async () => {
    await assert.rejects(ask(t), e => assertRefused(e, 'UPSTREAM_ERROR'));
    assert.equal((await ask(t)).status, 500, 'a non-2xx answer is returned to its asker');
    assert.equal((await ask(t)).status, 200);
    assert.equal((await ask(t)).status, 200);
  });
  assert.equal(t.count(), 3, 'the throw and the 500 were asked again; the success was kept');
});

test('a write-shaped request is never kept', async () => {
  const t = transport();
  await withPrepareReadMemo(async () => {
    await ask(t, read({readOnly: false}));
    await ask(t, read({readOnly: false}));
  });
  assert.equal(t.count(), 2);
});

test('outside a prepare (execute, reconcile, status, read-backs) every read is fresh', async () => {
  const t = transport();
  await ask(t);
  await ask(t);
  assert.equal(t.count(), 2);
});

test('two prepares do not share an answer, and nothing outlives the prepare, even through work it leaves behind', async () => {
  const t = transport();
  let leaked;
  await withPrepareReadMemo(async () => {
    await ask(t);
    // A job queued inside the prepare inherits its async context and runs after it ended.
    leaked = later(5).then(() => ask(t));
  });
  await withPrepareReadMemo(async () => ask(t));
  await leaked;
  assert.equal(t.count(), 3, 'one per prepare, and the late one read fresh');
});

test('each asker gets its own copy: changing an answer does not change the next asker’s', async () => {
  const t = transport();
  await withPrepareReadMemo(async () => {
    const first = await ask(t);
    first.data.data.list[0].campaign_id = 'changed';
    first.data.data.list.push({campaign_id: 'added'});
    const second = await ask(t);
    second.data.code = 99;
    const third = await ask(t);
    assert.deepEqual(third.data, {code: 0, data: {list: [{campaign_id: '9'}]}});
  });
  assert.equal(t.count(), 1);
});

test('a read marked fresh reaches the provider even after an identical kept answer, and is not kept', async () => {
  const t = transport();
  await withPrepareReadMemo(async () => {
    await ask(t);
    await ask(t, read({fresh: true}));
    await ask(t, read({fresh: true}));
    await ask(t);
  });
  assert.equal(t.count(), 3, 'the first, and each fresh one; the last plain one is the first one’s kept answer');
});

test('a kept answer is a hit before the transport: it reaches no budget, cooldown or rate limit of its own', async () => {
  const t = transport();
  await withPrepareReadMemo(async () => {
    await ask(t);
    for (let i = 0; i < 5; i++) await ask(t);
  });
  assert.equal(t.count(), 1, 'the transport (where the budget, cooldown and rate limit live) was asked once');
});

test('a read that the dispatch hook watches, or an upload, is never kept', async () => {
  const t = transport();
  await withPrepareReadMemo(async () => {
    const send = prepareRequest(t, actor);
    await send(read(), connection, auth, undefined, {onDispatch: () => undefined});
    await send(read(), connection, auth, undefined, {onDispatch: () => undefined});
    await send(read(), connection, auth, {field: 'f'});
  });
  assert.equal(t.count(), 3);
});

test('through the real lifecycle, execute reads the state fresh: at least as many reads as prepare made', async () => {
  const seen = {prepare: 0, execute: 0};
  const {done, writes} = await lifecycle({
    gateway: 'x_ads',
    args: {
      action: 'x_accounts_account_id_campaigns_campaign_id_put',
      path_params: {campaign_id: '111'},
      payload: {name: 'Renamed'},
    },
    reply: {response: {data: {id: '111'}}},
    answer: (path, phase) => {
      seen[phase]++;
      return {
        data: {id: '111', name: 'Draft', entity_status: 'PAUSED', daily_budget_amount_local_micro: '1000000'},
        request: {params: {}},
      };
    },
  });
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 800));
  assert.equal(writes(), 1);
  assert.ok(seen.prepare >= 1, 'prepare read the state');
  // (The read-back after the write is also an execute-phase read, so there may be more.)
  assert.ok(seen.execute >= seen.prepare, 'execute sent every read again');
});
