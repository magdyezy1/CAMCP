import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';

/**
 * R2.5 M5, package r25-m5-readbacks (L1-17): a TikTok status or budget change reads its ad groups back with one request for the whole list
 * (`filtering.adgroup_ids`, the get route the reads already use), and every ID keeps its own check. An ID the answer leaves out is never
 * verified, and a DELETE keeps its two absence reads per ID. Every fixture is synthetic; nothing contacts TikTok.
 */
const TIKTOK = '19191919-1919-4191-8191-191919191919',
  gateway = 'tiktok_native_action',
  account = '123';
const actor = {tenantId: 'tiktok-batched-readback', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  key = Buffer.alloc(32, 79).toString('base64');
const ids = count => Array.from({length: count}, (_, i) => String(1000 + i));

function fixture(count = 20) {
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
      label: 'Synthetic TikTok',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  // Standard ad groups of a manual campaign, and the Smart+ ad groups beside them, share their IDs: each route has its own table.
  const row = id => ({
    adgroup_id: id,
    campaign_id: '70',
    advertiser_id: account,
    adgroup_name: 'Group ' + id,
    budget_mode: 'BUDGET_MODE_TOTAL',
    budget: 1000,
    scheduled_budget: 0,
    campaign_automation_type: 'MANUAL',
    operation_status: 'ENABLE',
  });
  const standard = new Map(ids(count).map(id => [id, row(id)])),
    smart = new Map(
      ids(count).map(id => [
        id,
        {adgroup_id: id, adgroup_name: 'Smart ' + id, campaign_id: '71', operation_status: 'ENABLE'},
      ]),
    ),
    omitted = new Set(),
    stuck = new Set(),
    requests = [];
  let n = 0;
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const url = new URL(String(raw)),
      path = url.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET';
    if (method === 'GET') {
      const filtering = JSON.parse(url.searchParams.get('filtering') ?? '{}');
      requests.push({method, path, filtering});
      if (path === '/v1.3/ad/get/')
        return ok({list: [], page_info: {page: 1, page_size: 1000, total_number: 0, total_page: 1}});
      const table =
        path === '/v1.3/smart_plus/adgroup/get/' ? smart : path === '/v1.3/adgroup/get/' ? standard : undefined;
      if (!table) throw new Error('Unexpected TikTok read ' + path);
      const list = (filtering.adgroup_ids ?? [])
        .filter(id => table.has(id) && !(omitted.has(id) && requests.some(r => r.method === 'POST')))
        .map(id => structuredClone(table.get(id)));
      return ok({list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}});
    }
    const body = JSON.parse(init.body);
    requests.push({method, path, body});
    if (path === '/v1.3/adgroup/status/update/' || path === '/v1.3/smart_plus/adgroup/status/update/') {
      const table = path.includes('smart_plus') ? smart : standard;
      for (const id of body.adgroup_ids)
        if (body.operation_status === 'DELETE') table.delete(id);
        else if (!stuck.has(id)) table.get(id).operation_status = body.operation_status;
      return path.includes('smart_plus')
        ? ok({
            adgroup_list: body.adgroup_ids.map(id => ({adgroup_id: id, status: body.operation_status})),
            error_list: [],
          })
        : ok({adgroup_ids: body.adgroup_ids, status: body.operation_status});
    }
    if (path === '/v1.3/adgroup/budget/update/') {
      for (const r of body.budget) if (!stuck.has(r.adgroup_id)) standard.get(r.adgroup_id).budget = r.budget;
      return ok({});
    }
    throw new Error('Unexpected TikTok write ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  for (const id of ids(count)) store.rememberResource({id: TIKTOK, tenantId: actor.tenantId, gateway}, account, id);
  const call = (tool, input) => service.call(tool, input, actor);
  const prepare = (action, payload) =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: TIKTOK,
      arguments: {action, account_id: account, payload},
    });
  const execute = id =>
    call('amcp_write', {
      action: 'execute',
      review_id: id,
      idempotency_key: id,
      confirmed: true,
      spend_change_confirmed: true,
    });
  const verify = id => call('amcp_campaign', {action: 'verify', review_id: id});
  /** What the provider was asked after the write: the read-backs. */
  const readBacks = () =>
    requests.slice(requests.findLastIndex(r => r.method === 'POST') + 1).filter(r => r.method === 'GET');
  /** Prepare, execute and verify one change; the receipt of the verification. */
  async function change(action, payload) {
    const p = await prepare(action, payload);
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    const e = await execute(p.data.review_id);
    assert.equal(e.success, true, JSON.stringify(e).slice(0, 600));
    const v = await verify(p.data.review_id);
    assert.equal(v.success, true, JSON.stringify(v).slice(0, 600));
    return v.data;
  }
  return {store, standard, smart, omitted, stuck, requests, readBacks, change};
}

const checksById = receipt => new Map(receipt.checks.map(c => [c.resource_id, c]));

test('a status change of 20 ad groups is read back with one request, and each ad group has its own verified check', async () => {
  const f = fixture(20);
  try {
    const receipt = await f.change('tiktok_adgroup_status_update', {adgroup_ids: ids(20), operation_status: 'DISABLE'});
    assert.equal(receipt.status, 'verified', JSON.stringify(receipt).slice(0, 600));
    assert.equal(f.readBacks().length, 1, 'one read-back request for the 20 ad groups (it was 20)');
    assert.deepEqual(f.readBacks()[0].filtering.adgroup_ids, ids(20));
    assert.equal(receipt.checks.length, 20);
    assert.ok(receipt.checks.every(c => c.status === 'verified'));
    assert.deepEqual([...checksById(receipt).keys()].sort(), ids(20));
  } finally {
    f.store.close();
  }
});

test('an ad group the shared answer leaves out is inconclusive and never verified; the others keep their own verified check', async () => {
  const f = fixture(5);
  try {
    f.omitted.add('1002');
    const receipt = await f.change('tiktok_adgroup_status_update', {adgroup_ids: ids(5), operation_status: 'DISABLE'});
    assert.equal(
      receipt.status,
      'inconclusive',
      'a partial answer never reads as verified: ' + JSON.stringify(receipt).slice(0, 400),
    );
    const checks = checksById(receipt);
    assert.equal(checks.get('1002').status, 'inconclusive');
    assert.equal(checks.get('1002').code, 'VERIFICATION_INCONCLUSIVE');
    for (const id of ids(5).filter(x => x !== '1002')) assert.equal(checks.get(id).status, 'verified', id);
  } finally {
    f.store.close();
  }
});

test('an ad group the provider did not change is not verified, and the others are, from the same one answer', async () => {
  const f = fixture(5);
  try {
    f.stuck.add('1003');
    const receipt = await f.change('tiktok_adgroup_status_update', {adgroup_ids: ids(5), operation_status: 'DISABLE'});
    assert.notEqual(receipt.status, 'verified', JSON.stringify(receipt).slice(0, 400));
    const checks = checksById(receipt);
    assert.notEqual(checks.get('1003').status, 'verified');
    assert.deepEqual(checks.get('1003').changed_fields, ['/operation_status']);
    for (const id of ids(5).filter(x => x !== '1003')) assert.equal(checks.get(id).status, 'verified', id);
  } finally {
    f.store.close();
  }
});

test('a DELETE keeps its absence proof: two reads for each ad group, none of them batched', async () => {
  const f = fixture(3);
  try {
    const receipt = await f.change('tiktok_adgroup_status_update', {adgroup_ids: ids(3), operation_status: 'DELETE'});
    assert.equal(receipt.status, 'verified', JSON.stringify(receipt).slice(0, 600));
    const reads = f.readBacks();
    assert.equal(reads.length, 6, 'STATUS_ALL then STATUS_NOT_DELETE for each of the three');
    assert.ok(reads.every(r => r.filtering.adgroup_ids.length === 1));
    assert.deepEqual(
      reads.map(r => r.filtering.primary_status),
      ['STATUS_ALL', 'STATUS_NOT_DELETE', 'STATUS_ALL', 'STATUS_NOT_DELETE', 'STATUS_ALL', 'STATUS_NOT_DELETE'],
    );
  } finally {
    f.store.close();
  }
});

test('the budgets of 20 ad groups are read back with one request, and each keeps its own check', async () => {
  const f = fixture(20);
  try {
    const receipt = await f.change('tiktok_adgroup_budget_update', {
      budget: ids(20).map(id => ({adgroup_id: id, budget: 900})),
    });
    assert.equal(receipt.status, 'verified', JSON.stringify(receipt).slice(0, 600));
    assert.equal(f.readBacks().length, 1);
    assert.equal(receipt.checks.length, 20);
    assert.ok(receipt.checks.every(c => c.status === 'verified'));
  } finally {
    f.store.close();
  }
});

test('a budget the provider did not apply is not verified, whatever the others read', async () => {
  const f = fixture(4);
  try {
    f.stuck.add('1001');
    const receipt = await f.change('tiktok_adgroup_budget_update', {
      budget: ids(4).map(id => ({adgroup_id: id, budget: 900})),
    });
    assert.notEqual(receipt.status, 'verified');
    const checks = checksById(receipt);
    assert.notEqual(checks.get('1001').status, 'verified');
    for (const id of ids(4).filter(x => x !== '1001')) assert.equal(checks.get(id).status, 'verified', id);
  } finally {
    f.store.close();
  }
});

test('the Smart+ status of 20 ad groups is read back with one request, and an ID left out is not verified', async () => {
  const f = fixture(20);
  try {
    const receipt = await f.change('tiktok_smart_plus_adgroup_status_update', {
      adgroup_ids: ids(20),
      operation_status: 'DISABLE',
    });
    assert.equal(receipt.status, 'verified', JSON.stringify(receipt).slice(0, 600));
    assert.equal(f.readBacks().length, 1);
    assert.equal(receipt.checks.length, 20);
  } finally {
    f.store.close();
  }
  const g = fixture(3);
  try {
    g.omitted.add('1001');
    const receipt = await g.change('tiktok_smart_plus_adgroup_status_update', {
      adgroup_ids: ids(3),
      operation_status: 'DISABLE',
    });
    assert.equal(receipt.status, 'inconclusive');
    assert.equal(checksById(receipt).get('1001').status, 'inconclusive');
  } finally {
    g.store.close();
  }
});
