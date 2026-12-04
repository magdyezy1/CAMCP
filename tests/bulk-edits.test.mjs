// r25-bulk-edits (friction 2 of the Snapchat frictions inventory and section B of the restate inventory): "set field F to value V on these entities",
// one server-built group, one approval. A synthetic TikTok answers; nothing reaches a provider.
//
// What these tests pin: the call is checked before anything is read (and past the cap it says how to split); the entities are read, the ones that
// already hold the value are left out; one part for each request the provider takes (20 ids of a status list); the group asks spend_change_confirmed
// for ENABLE; refused ids are all named in one answer, impossible first; the group is sent once, in order, and a repeat replays.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {MirrorError} from '../dist/src/errors.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {WriteGroups} from '../dist/src/write-groups.js';
import {parseBulkSet} from '../dist/src/bulk-edits.js';
import {bulkTables} from './helpers/bulk-tables.mjs';
const metaBulk = bulkTables.meta_native_action,
  tiktokBulk = bulkTables.tiktok_native_action;

const TIKTOK = 'tiktok_native_action',
  actor = {tenantId: 'bulk-edits', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  CONNECTION = '31313131-3131-4313-8313-313131313131',
  account = '7000000000000000031';

function fixture(rows) {
  const store = new Store(':memory:', Buffer.alloc(32, 77).toString('base64'));
  store.putConnection(
    owner,
    {
      id: CONNECTION,
      tenantId: actor.tenantId,
      gateway: TIKTOK,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  // r25-approval-modes: the default asks for no flag; the account that asks for the spending ones is the one this test is about.
  saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
  const campaigns = new Map(
      rows.map(([id, status]) => [id, {campaign_id: id, campaign_name: 'C' + id, operation_status: status}]),
    ),
    requests = [],
    writes = [];
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'synthetic-request', data});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const url = new URL(String(raw)),
      path = url.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET';
    requests.push(method + ' ' + path);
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
  const bulk = (payload, action = 'prepare', extra = {}) =>
    service.call(
      'amcp_write',
      {
        action,
        gateway: TIKTOK,
        connection_id: CONNECTION,
        arguments: {action: 'bulk_set', account_id: account, payload},
        ...extra,
      },
      actor,
    );
  return {
    store,
    campaigns,
    requests,
    writes,
    bulk,
    execute: (id, extra = {}) =>
      service.call(
        'amcp_write',
        {action: 'execute', review_id: id, idempotency_key: id, confirmed: true, ...extra},
        actor,
      ),
  };
}
const status = (ids, value) => ({level: 'campaign', ids, field: 'status', value});

test('inspect checks the call and reads and sends nothing', async () => {
  const f = fixture([['100', 'ENABLE']]);
  try {
    const r = await f.bulk(status(['100'], 'DISABLE'), 'inspect');
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.equal(r.data.executed, false);
    assert.equal(r.data.network_requests, 0);
    assert.deepEqual(f.requests, []);
  } finally {
    f.store.close();
  }
});

test('a call past the cap is refused before any read, with the count and how to split', () => {
  const ids = Array.from({length: 41}, (_, i) => String(1000 + i));
  assert.throws(
    () =>
      parseBulkSet(
        {
          gateway: 'meta_native_action',
          arguments: {
            action: 'bulk_set',
            account_id: '1',
            payload: {level: 'campaign', ids, field: 'status', value: 'PAUSED'},
          },
        },
        metaBulk,
      ),
    e =>
      e instanceof MirrorError && e.details.limit === 40 && e.details.count === 41 && /Split the IDs/.test(e.message),
  );
  // A list route packs 20 ids a part, so the cap is 800 ids.
  assert.doesNotThrow(() =>
    parseBulkSet(
      {
        gateway: TIKTOK,
        arguments: {
          action: 'bulk_set',
          account_id: '1',
          payload: status(
            Array.from({length: 800}, (_, i) => String(1000 + i)),
            'DISABLE',
          ),
        },
      },
      tiktokBulk,
    ),
  );
});

test('the value and the field are checked: DELETE is never done in bulk, an unknown field names the allowed ones', () => {
  const call = payload => () =>
    parseBulkSet({gateway: TIKTOK, arguments: {action: 'bulk_set', account_id: '1', payload}}, tiktokBulk);
  assert.throws(
    call(status(['1'], 'DELETE')),
    e => e.details.field === 'payload.value' && /Deleting is never done in bulk/.test(e.message),
  );
  assert.throws(
    call({...status(['1'], 'DISABLE'), field: 'daily_budget'}),
    e => e.details.field === 'payload.field' && e.details.allowed.includes('status'),
  );
});

test('entities that already hold the value are left out; the rest are one part of up to 20 ids, one approval, and ENABLE asks for the spend flag', async () => {
  const f = fixture([
    ['100', 'DISABLE'],
    ['101', 'DISABLE'],
    ['102', 'ENABLE'],
  ]);
  try {
    const r = await f.bulk(status(['100', '101', '102'], 'ENABLE'));
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 800));
    assert.equal(r.data.group, true);
    assert.equal(r.data.parts.length, 1);
    assert.deepEqual(r.data.parts[0].ids, ['100', '101']);
    assert.deepEqual(
      r.data.parts[0].change.map(c => [c.id, c.from, c.to]),
      [
        ['100', 'DISABLE', 'ENABLE'],
        ['101', 'DISABLE', 'ENABLE'],
      ],
    );
    assert.deepEqual(
      r.data.build.skipped.map(s => s.id),
      ['102'],
    );
    assert.equal(r.data.execute_requirements.spend_change_confirmed, true);
    assert.equal(f.writes.length, 0, 'prepare sends nothing');
    // The group is sent once; a repeat replays its receipt and sends nothing.
    const done = await f.execute(r.data.review_id, {spend_change_confirmed: true});
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 800));
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.writes[0].campaign_ids, ['100', '101']);
    const again = await f.execute(r.data.review_id, {spend_change_confirmed: true});
    assert.equal(again.data?.replayed ?? again.replayed, true);
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('more than 20 ids are packed 20 to a part, in the order named', async () => {
  const rows = Array.from({length: 45}, (_, i) => [String(2000 + i), 'ENABLE']),
    f = fixture(rows);
  try {
    const r = await f.bulk(
      status(
        rows.map(([id]) => id),
        'DISABLE',
      ),
    );
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 800));
    assert.deepEqual(
      r.data.parts.map(p => p.ids.length),
      [20, 20, 5],
    );
    assert.equal(r.data.parts[0].ids[0], '2000');
  } finally {
    f.store.close();
  }
});

test('every entity already at the value is no_change: nothing is prepared', async () => {
  const f = fixture([['100', 'DISABLE']]);
  try {
    const r = await f.bulk(status(['100'], 'DISABLE'));
    assert.equal(r.data.no_change, true);
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('ids the read does not return are all named in one answer, never the first alone', async () => {
  const f = fixture([['100', 'ENABLE']]);
  try {
    const r = await f.bulk(status(['100', '901', '902'], 'DISABLE'));
    assert.equal(r.success, false);
    assert.equal(r.error.code, 'BULK_EDIT_REFUSED');
    assert.equal(r.error.details.violations_count, 2);
    assert.deepEqual(
      r.error.details.violations.map(v => v.id),
      ['901', '902'],
    );
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('refused parts are all returned once, the impossible one first (the group collects instead of stopping at the first)', async () => {
  const refused = [
    new MirrorError('INVALID_X', 'cannot be set', {kind: 'fixable'}),
    undefined,
    new MirrorError('INVALID_X', 'no argument can set this', {
      kind: 'impossible',
      alternatives: [{kind: 'api_limit', text: 'No route.'}],
    }),
  ];
  const groups = new WriteGroups({}, async input => {
    const i = Number(input.arguments.n);
    if (refused[i]) throw refused[i];
    return {review_id: 'r' + i};
  });
  const part = n => ({arguments: {n}, target: {ids: ['id' + n]}, records: 1});
  await assert.rejects(
    () =>
      groups.prepare({gateway: TIKTOK}, actor, 'standalone', {
        parts: [part(0), part(1), part(2)],
        prepareInput: {},
        collectRefusals: 'BULK_EDIT_REFUSED',
        view: () => ({}),
        digest: () => ({}),
      }),
    e =>
      e.code === 'BULK_EDIT_REFUSED' &&
      e.details.violations_count === 2 &&
      e.details.violations[0].kind === 'impossible' &&
      e.details.violations[0].ids[0] === 'id2' &&
      e.details.violations[1].ids[0] === 'id0',
  );
});

test('a group without collectRefusals still stops at the first refused part', async () => {
  const groups = new WriteGroups({}, async input => {
    throw new MirrorError('INVALID_X', 'part ' + input.arguments.n, {});
  });
  const part = n => ({arguments: {n}, target: {ids: ['id' + n]}, records: 1});
  await assert.rejects(
    () =>
      groups.prepare({gateway: TIKTOK}, actor, 'standalone', {
        parts: [part(0), part(1)],
        prepareInput: {},
        view: () => ({}),
        digest: () => ({}),
      }),
    e => e.code === 'INVALID_X' && e.details.part === 1,
  );
});

test('collected refusals keep their own status, kind and next call (review S3-1)', async () => {
  const prepareWith = refusals => {
    const groups = new WriteGroups({}, async input => {
      const e = refusals[Number(input.arguments.n)];
      if (e) throw e;
      return {review_id: 'r' + input.arguments.n};
    });
    const part = n => ({arguments: {n}, target: {ids: ['id' + n]}, records: 1});
    return groups.prepare({gateway: TIKTOK}, actor, 'standalone', {
      parts: refusals.map((_, i) => part(i)),
      prepareInput: {},
      collectRefusals: 'BULK_EDIT_REFUSED',
      view: () => ({}),
      digest: () => ({}),
    });
  };
  // A 429 stands at once with its status: the later part is never prepared against a provider that is limiting.
  let prepared = 0;
  const limited = new MirrorError('RATE_LIMITED', 'Slow down.', {retry_after_ms: 1000}, 429);
  await assert.rejects(
    () =>
      prepareWith([
        limited,
        {
          get never() {
            prepared++;
            return 1;
          },
        },
      ]),
    e => e.code === 'RATE_LIMITED' && e.status === 429 && e.details.part === 1 && e.details.retry_after_ms === 1000,
  );
  assert.equal(prepared, 0);
  // A part refused for several rules, one of them impossible, is filed impossible, first, with that rule's alternatives and the next call it named.
  const several = new MirrorError('INVALID_X', 'two rules', {
    impossible_count: 1,
    violations: [
      {field: 'a', message: 'fixable one', kind: 'fixable'},
      {field: 'b', message: 'no way', kind: 'impossible', alternatives: [{kind: 'api_limit', text: 'No route.'}]},
    ],
    next_call: {tool: 'amcp_write'},
  });
  await assert.rejects(
    () => prepareWith([new MirrorError('INVALID_X', 'plain', {}), several]),
    e =>
      e.code === 'BULK_EDIT_REFUSED' &&
      e.details.violations[0].kind === 'impossible' &&
      e.details.violations[0].alternatives[0].kind === 'api_limit' &&
      e.details.violations[0].next_call.tool === 'amcp_write' &&
      e.details.violations[1].kind === 'fixable',
  );
});
