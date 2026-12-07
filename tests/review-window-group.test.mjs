import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';

/**
 * r25-review-window (friction 1, step B): a group of 26 Snapchat creative updates is two parts. Creatives can be shared, so this login's observation
 * of each lasts five minutes, shorter than the 30-minute review window. When it lapsed while the group waited, execute renews it from the account's
 * own list narrowed to that ID and goes on; an ID the account no longer lists (it moved) refuses the whole group before part 1, with nothing sent.
 */
const SNAP = '13131313-1313-4131-8131-131313131313',
  gateway = 'snapchat_native_action',
  account = 'acct1',
  actor = {tenantId: 'review-window-group', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'};
const ids = Array.from({length: 26}, (_, i) => 'creative' + (i + 1));
function fixture() {
  const store = new Store(':memory:', Buffer.alloc(32, 69).toString('base64')),
    connection = {
      id: SNAP,
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic Snap',
      scopes: [],
    };
  store.putConnection(owner, connection, {accessToken: 'synthetic'});
  const creatives = new Map(
    ids.map(id => [
      id,
      {
        id,
        ad_account_id: account,
        type: 'WEB_VIEW',
        name: 'Web view ' + id,
        headline: 'Visit',
        brand_name: 'Synthetic',
        call_to_action: 'LEARN_MORE',
        shareable: false,
        top_snap_media_id: 'media1',
        profile_properties: {profile_id: 'profile1'},
        web_view_properties: {url: 'https://example.test', block_preload: true},
      },
    ]),
  );
  const moved = new Set(),
    lists = [],
    writes = [];
  const hooks = {};
  let n = 0;
  const wrap = rows =>
    Response.json({
      request_status: 'SUCCESS',
      request_id: 'r' + ++n,
      creatives: rows.map(r => ({sub_request_status: 'SUCCESS', creative: r})),
    });
  const transport = new NativeTransport(async (raw, init = {}) => {
    const path = new URL(String(raw)).pathname,
      method = init.method ?? 'GET';
    let m;
    if (method === 'GET' && path === '/v1/adaccounts/acct1/creatives') {
      lists.push(path);
      return wrap([...creatives.values()].filter(c => !moved.has(c.id)));
    }
    if (method === 'GET' && (m = /^\/v1\/creatives\/([^/]+)$/.exec(path))) return wrap([creatives.get(m[1])]);
    if (method === 'PUT' && path === '/v1/adaccounts/acct1/creatives') {
      writes.push(JSON.parse(init.body).creatives.length);
      hooks.afterWrite?.(writes.length);
      return wrap(
        JSON.parse(init.body).creatives.map(c => {
          creatives.set(c.id, {...creatives.get(c.id), ...c});
          return creatives.get(c.id);
        }),
      );
    }
    throw new Error('Unexpected Snapchat request ' + method + ' ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const call = (tool, input) => service.call(tool, input, actor);
  const group = () =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: SNAP,
      arguments: {
        action: 'snapchat_adaccounts_ad_account_id_creatives_update',
        account_id: account,
        payload: {creatives: ids.map(id => ({...creatives.get(id), name: 'Renamed ' + id}))},
      },
    });
  const single = row =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: SNAP,
      arguments: {
        action: 'snapchat_adaccounts_ad_account_id_creatives_update',
        account_id: account,
        payload: {creatives: [row]},
      },
    });
  const execute = p =>
    call('amcp_write', {
      action: 'execute',
      review_id: p.data.review_id,
      idempotency_key: p.data.review_id,
      confirmed: true,
    });
  // The login observed every creative before the group was prepared.
  const observe = () => ids.forEach(id => store.rememberResource(connection, account, 'creatives/' + id));
  const lapse = () =>
    store.db
      .prepare('UPDATE resource_ownership SET expires_at=? WHERE resource LIKE ?')
      .run(Date.now() - 1000, 'creatives/%');
  return {store, creatives, moved, lists, writes, group, single, execute, observe, lapse, hooks};
}

test('a group whose creatives were observed more than five minutes ago re-proves them from the account list and sends every part', async () => {
  const f = fixture();
  try {
    f.observe();
    const p = await f.group();
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    assert.equal(p.data.parts.length, 2);
    f.lapse();
    const before = f.lists.length;
    const done = await f.execute(p);
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 800));
    assert.deepEqual(f.writes, [25, 1]);
    assert.ok(f.lists.length > before, 'the account list was read again');
  } finally {
    f.store.close();
  }
});

test('an observation that lapses between part 1 and part 2 is renewed by part 2 itself, and the group goes on', async () => {
  const f = fixture();
  try {
    f.observe();
    const p = await f.group();
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    f.hooks.afterWrite = count => count === 1 && f.lapse();
    const done = await f.execute(p);
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 800));
    assert.deepEqual(f.writes, [25, 1]);
  } finally {
    f.store.close();
  }
});

test('a creative the account no longer lists refuses the whole group before part 1: nothing is sent', async () => {
  const f = fixture();
  try {
    f.observe();
    const p = await f.group();
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    f.lapse();
    f.moved.add('creative26');
    const refused = await f.execute(p);
    assert.equal(refused.error?.code, 'RESOURCE_SCOPE_REQUIRED', JSON.stringify(refused).slice(0, 600));
    assert.deepEqual(f.writes, []);
  } finally {
    f.store.close();
  }
});

// Owner 2026-12-07: a single review lasts 30 minutes too, so its execute renews a lapsed observation like a group part (reads only; no write re-sent).
test('a single review confirmed at minute 20, its observation lapsed, renews it from the account list and sends once', async () => {
  const f = fixture(),
    real = Date.now;
  try {
    f.observe();
    const single = await f.single({...f.creatives.get('creative1'), name: 'Renamed one'});
    assert.equal(single.success, true, JSON.stringify(single).slice(0, 400));
    assert.equal(single.data.expires_in_seconds, 1800);
    f.lapse();
    Date.now = () => real() + 20 * 60000;
    const before = f.lists.length;
    const done = await f.execute(single);
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 600));
    assert.ok(f.lists.length > before, 'the account list was read again');
    assert.deepEqual(f.writes, [1], 'the write is sent once');
  } finally {
    Date.now = real;
    f.store.close();
  }
});

test('a single review still refuses after minute 30, and when its creative moved or its state changed', async () => {
  const f = fixture(),
    real = Date.now;
  try {
    f.observe();
    const late = await f.single({...f.creatives.get('creative1'), name: 'Renamed one'});
    Date.now = () => real() + 31 * 60000;
    assert.equal((await f.execute(late)).error?.code, 'REVIEW_EXPIRED');
    Date.now = real;
    const moved = await f.single({...f.creatives.get('creative2'), name: 'Renamed two'});
    f.lapse();
    f.moved.add('creative2');
    assert.equal((await f.execute(moved)).error?.code, 'RESOURCE_SCOPE_REQUIRED');
    const changed = await f.single({...f.creatives.get('creative3'), name: 'Renamed three'});
    f.creatives.set('creative3', {...f.creatives.get('creative3'), headline: 'Changed after review'});
    assert.equal((await f.execute(changed)).error?.code, 'STATE_CHANGED');
    assert.deepEqual(f.writes, []);
  } finally {
    Date.now = real;
    f.store.close();
  }
});
