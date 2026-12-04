// r25-bulk-edits, review S2-3 and S3: the approval gates of the new route, tested through the real service. A bulk group is an ordinary write group, so
// every gate a single review has stays; these are the negative tests (each with a mutant): ENABLE without the spend flag, allow_activation off, a stop
// partway through the group, a foreign id, a part refusal that keeps its own status, and the login named inside `arguments`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';

const TIKTOK = 'tiktok_native_action',
  actor = {tenantId: 'bulk-gates', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  CONNECTION = '41414141-4141-4414-8414-414141414141',
  OTHER = '42424242-4242-4424-8424-424242424242',
  account = '7000000000000000041';

function fixture(rows, {policy = {ask_mode: 'spending'}, failWrite = 0, second = false} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 78).toString('base64'));
  for (const id of second ? [CONNECTION, OTHER] : [CONNECTION])
    store.putConnection(
      owner,
      {
        id,
        tenantId: actor.tenantId,
        gateway: TIKTOK,
        accounts: [account],
        writeAccounts: [account],
        enabled: true,
        label: 'Synthetic TikTok ' + id.slice(0, 2),
        scopes: [],
      },
      {accessToken: 'synthetic-' + id.slice(0, 2)},
    );
  saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy});
  // Another advertiser's campaign (555) exists, but this advertiser's read never returns it: its name must never appear in an answer.
  const campaigns = new Map(
    rows.map(([id, status, name]) => [
      id,
      {campaign_id: id, campaign_name: name ?? 'C' + id, operation_status: status},
    ]),
  );
  const requests = [],
    writes = [];
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'synthetic-request', data});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const url = new URL(String(raw)),
      path = url.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET',
      auth = new Headers(init.headers).get('Access-Token');
    requests.push({method, path, query: url.search, auth});
    if (method === 'GET' && path === '/v1.3/campaign/get/') {
      const filtering = JSON.parse(url.searchParams.get('filtering') ?? '{}'),
        list = [...campaigns.values()].filter(
          r => !filtering.campaign_ids || filtering.campaign_ids.includes(r.campaign_id),
        );
      return ok({
        list: structuredClone(list),
        page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1},
      });
    }
    if (method === 'POST' && path === '/v1.3/campaign/status/update/') {
      const body = JSON.parse(init.body);
      writes.push(body);
      if (writes.length === failWrite)
        return Response.json({code: 40002, message: 'Synthetic refusal', request_id: 'x', data: {}});
      for (const id of body.campaign_ids)
        campaigns.set(id, {...campaigns.get(id), operation_status: body.operation_status});
      return ok({campaign_ids: body.campaign_ids, status: body.operation_status});
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  for (const [id] of rows)
    store.rememberResource({id: CONNECTION, tenantId: actor.tenantId, gateway: TIKTOK}, account, id);
  const bulk = (ids, value, extra = {}, args = {}) =>
    service.call(
      'amcp_write',
      {
        action: 'prepare',
        gateway: TIKTOK,
        arguments: {
          action: 'bulk_set',
          account_id: account,
          payload: {level: 'campaign', ids, field: 'status', value},
          ...args,
        },
        ...extra,
      },
      actor,
    );
  const execute = (id, extra = {}) =>
    service.call(
      'amcp_write',
      {action: 'execute', review_id: id, idempotency_key: id, confirmed: true, ...extra},
      actor,
    );
  return {store, campaigns, requests, writes, bulk, execute};
}
const paused = n => Array.from({length: n}, (_, i) => [String(3000 + i), 'DISABLE']);

test('ENABLE without spend_change_confirmed is refused at execute and nothing is sent; with it every part is sent', async () => {
  const f = fixture(paused(3));
  try {
    const r = await f.bulk(['3000', '3001', '3002'], 'ENABLE', {connection_id: CONNECTION});
    assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 800));
    assert.equal(r.data.execute_requirements.spend_change_confirmed, true);
    const refused = await f.execute(r.data.review_id);
    assert.equal(refused.success, false);
    assert.equal(refused.error.code, 'SPEND_CONFIRMATION_REQUIRED');
    assert.equal(f.writes.length, 0, 'nothing was sent');
    const done = await f.execute(r.data.review_id, {spend_change_confirmed: true});
    assert.equal(done.success, true, JSON.stringify(done.error ?? done.data).slice(0, 800));
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('allow_activation off refuses an ENABLE group before any part is sent, and still lets the same group pause', async () => {
  const f = fixture(
    [
      ['3100', 'DISABLE'],
      ['3101', 'DISABLE'],
      ['3102', 'ENABLE'],
    ],
    {policy: {enforcement: 'block', allow_activation: false}},
  );
  try {
    const r = await f.bulk(['3100', '3101'], 'ENABLE', {connection_id: CONNECTION});
    assert.equal(r.success, false);
    assert.equal(r.error.code, 'POLICY_ACTIVATION_FORBIDDEN', JSON.stringify(r.error).slice(0, 500));
    assert.equal(f.writes.length, 0);
    // Pausing activates nothing: the same route works.
    const pause = await f.bulk(['3102'], 'DISABLE', {connection_id: CONNECTION});
    assert.equal(pause.success, true, JSON.stringify(pause.error ?? pause.data).slice(0, 500));
  } finally {
    f.store.close();
  }
});

test('a part that fails stops the group: part 1 applied and never sent again, part 3 never sent, and the answer names all three', async () => {
  const f = fixture(paused(45), {failWrite: 2});
  try {
    const ids = paused(45).map(([id]) => id),
      r = await f.bulk(ids, 'ENABLE', {connection_id: CONNECTION});
    assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 800));
    assert.equal(r.data.parts.length, 3);
    const stopped = await f.execute(r.data.review_id, {spend_change_confirmed: true});
    assert.equal(
      stopped.error.code,
      'WRITE_OUTCOME_UNCERTAIN',
      'the part that was sent and not confirmed is never sent again',
    );
    assert.equal(f.writes.length, 2, 'part 1 applied, part 2 attempted, part 3 never sent');
    const d = stopped.error.details,
      named = [...(d.parts ?? []).map(p => p.review_id), d.failed_part, ...(d.not_sent ?? [])];
    assert.deepEqual(
      named.slice().sort(),
      r.data.parts.map(p => p.review_id).sort(),
      'the answer lists every part: applied, failed and not sent',
    );
    assert.equal(d.parts[0].review_id, r.data.parts[0].review_id);
    // Executing the stopped group again re-sends nothing: part 1 holds its claim.
    const again = await f.execute(r.data.review_id, {spend_change_confirmed: true});
    assert.equal(again.error.code, 'WRITE_OUTCOME_UNCERTAIN');
    assert.equal(f.writes.length, 2, 'nothing more was sent');
    assert.equal(f.campaigns.get('3000').operation_status, 'ENABLE', 'part 1 stays applied');
    assert.equal(f.campaigns.get('3040').operation_status, 'DISABLE', 'part 3 was never sent');
  } finally {
    f.store.close();
  }
});

test('an id the account does not hold refuses the whole call and names no other client’s data', async () => {
  const f = fixture(paused(2));
  try {
    const r = await f.bulk(['3000', '555'], 'ENABLE', {connection_id: CONNECTION});
    assert.equal(r.success, false);
    assert.equal(r.error.code, 'BULK_EDIT_REFUSED');
    assert.match(JSON.stringify(r.error), /555/);
    assert.doesNotMatch(JSON.stringify(r), /Foreign client campaign/);
    assert.equal(f.writes.length, 0);
    assert.equal(
      f.requests.filter(q => q.method === 'POST').length,
      0,
      'nothing was sent: no write request of any kind',
    );
    assert.deepEqual(
      [...f.campaigns.values()].map(c => c.operation_status),
      ['DISABLE', 'DISABLE'],
      'both campaigns are as they were',
    );
  } finally {
    f.store.close();
  }
});

test('a part refused with its own status stands at once (here 403 from the owner’s policy), not as a collected 400', async () => {
  const f = fixture(paused(45), {policy: {enforcement: 'block', allow_activation: false}});
  try {
    const r = await f.bulk(
      paused(45).map(([id]) => id),
      'ENABLE',
      {connection_id: CONNECTION},
    );
    assert.equal(r.success, false);
    assert.equal(r.error.code, 'POLICY_ACTIVATION_FORBIDDEN');
    assert.equal(r.error.details.part, 1, 'the first part refused it and no later part was prepared');
  } finally {
    f.store.close();
  }
});

test('a login named only inside arguments is the login the parts write with (two connections)', async () => {
  const f = fixture(paused(2), {second: true});
  try {
    f.store.rememberResource({id: OTHER, tenantId: actor.tenantId, gateway: TIKTOK}, account, '3000');
    f.store.rememberResource({id: OTHER, tenantId: actor.tenantId, gateway: TIKTOK}, account, '3001');
    const r = await f.bulk(['3000', '3001'], 'ENABLE', {}, {connection_id: OTHER});
    assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 800));
    const done = await f.execute(r.data.review_id, {spend_change_confirmed: true});
    assert.equal(done.success, true, JSON.stringify(done.error ?? done.data).slice(0, 800));
    assert.ok(f.requests.length > 0);
    assert.deepEqual(
      [...new Set(f.requests.map(q => q.auth))],
      ['synthetic-42'],
      'every read and write used the login named in arguments',
    );
  } finally {
    f.store.close();
  }
});
