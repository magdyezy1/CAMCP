import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';

/**
 * r25-m5-verify: verify_plan over TikTok (reads shared by level and advertiser, and the 15 s stop that names the next page) and over Meta (one read
 * for each resource, never batched). Every test names its ask_mode. Synthetic IDs and fixtures; nothing contacts a provider.
 */
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;
const tenant = 'verify-plan-providers',
  actor = {tenantId: tenant, userId: 'operator', role: 'operator'},
  owner = {...actor, userId: 'owner', role: 'admin'};
const mode = (store, ask_mode) =>
  saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode}});
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 700));
  return r;
};
async function ran(call, steps) {
  const id = ok(await call('amcp_campaign', {action: 'create', name: 'DNU verify', brief: 'Synthetic.', steps})).data
    .id;
  let last;
  for (let i = 0; i < 8; i++) {
    const out = ok(await call('amcp_campaign', {action: 'run', id}));
    last = out.data;
    if (out.data.run?.stopped === 'complete') return id;
  }
  assert.fail('the plan did not complete: ' + JSON.stringify(last).slice(0, 900));
}

// ---- TikTok -------------------------------------------------------------------------------------------------------------------------------
const TIKTOK = '19191919-1919-4191-8191-191919191919',
  account = '123';
function tiktok(t) {
  skew = 0;
  const store = new Store(':memory:', Buffer.alloc(32, 81).toString('base64'));
  t.after(() => store.close());
  store.putConnection(
    owner,
    {
      id: TIKTOK,
      tenantId: tenant,
      gateway: 'tiktok_native_action',
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const groups = new Map(
      ['1000', '1001', '1002'].map(id => [
        id,
        {
          adgroup_id: id,
          campaign_id: '70',
          advertiser_id: account,
          adgroup_name: 'Group ' + id,
          budget_mode: 'BUDGET_MODE_TOTAL',
          budget: 1000,
          scheduled_budget: 0,
          campaign_automation_type: 'MANUAL',
          operation_status: 'ENABLE',
        },
      ]),
    ),
    gets = [],
    writes = [];
  let n = 0;
  const ok2 = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (raw, init = {}) => {
      const url = new URL(String(raw)),
        path = url.pathname.replace(/^\/open_api/, ''),
        method = init.method ?? 'GET';
      if (method === 'GET') {
        const filtering = JSON.parse(url.searchParams.get('filtering') ?? '{}');
        if (path === '/v1.3/ad/get/' || path === '/v1.3/smart_plus/adgroup/get/')
          return ok2({list: [], page_info: {page: 1, page_size: 1000, total_number: 0, total_page: 1}});
        if (path === '/v1.3/advertiser/info/')
          return ok2({
            list: [
              {
                advertiser_id: account,
                name: 'Synthetic',
                status: 'STATUS_ENABLE',
                role: 'ROLE_ADVERTISER',
                currency: 'USD',
                timezone: 'Etc/GMT',
                country: 'US',
              },
            ],
          });
        if (path !== '/v1.3/adgroup/get/') throw new Error('Unexpected TikTok read ' + path);
        gets.push({filtering, fields: url.searchParams.get('fields'), afterWrite: writes.length > 0});
        const list = (filtering.adgroup_ids ?? [])
          .filter(id => groups.has(id))
          .map(id => structuredClone(groups.get(id)));
        return ok2({list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}});
      }
      const body = JSON.parse(init.body);
      writes.push(path);
      if (path === '/v1.3/adgroup/status/update/') {
        for (const id of body.adgroup_ids) groups.get(id).operation_status = body.operation_status;
        return ok2({adgroup_ids: body.adgroup_ids, status: body.operation_status});
      }
      if (path === '/v1.3/adgroup/budget/update/') {
        for (const r of body.budget) groups.get(r.adgroup_id).budget = r.budget;
        return ok2({});
      }
      throw new Error('Unexpected TikTok write ' + path);
    }),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
  );
  for (const id of groups.keys())
    store.rememberResource({id: TIKTOK, tenantId: tenant, gateway: 'tiktok_native_action'}, account, id);
  mode(store, 'never');
  return {
    store,
    groups,
    gets,
    writes,
    call: (tool, input) => service.call(tool, input, actor),
  };
}
const tstep = (id, action, payload, depends_on = []) => ({
  id,
  kind: 'write',
  depends_on,
  gateway: 'tiktok_native_action',
  connection_id: TIKTOK,
  account_id: account,
  description: id,
  arguments: {action, payload},
});
const tiktokSteps = () => [
  tstep('pause_a', 'tiktok_adgroup_status_update', {adgroup_ids: ['1000', '1001'], operation_status: 'DISABLE'}),
  tstep('budget_b', 'tiktok_adgroup_budget_update', {budget: [{adgroup_id: '1002', budget: 900}]}),
];
const rowOf = (out, step, field) => out.data.rows.find(r => r.step_id === step && r.field.endsWith(field));

test('TikTok: three ad groups of two reviews are read with one request each way, and an outside change reads differs', async t => {
  const f = tiktok(t);
  const id = await ran(f.call, [
    tstep('pause_a', 'tiktok_adgroup_status_update', {adgroup_ids: ['1000', '1001'], operation_status: 'DISABLE'}),
    tstep('pause_b', 'tiktok_adgroup_status_update', {adgroup_ids: ['1002'], operation_status: 'DISABLE'}),
  ]);
  const before = f.gets.length,
    writes = f.writes.length;
  f.groups.get('1001').operation_status = 'ENABLE';
  const out = ok(await f.call('amcp_campaign', {action: 'verify_plan', id}));
  assert.equal(f.gets.length - before, 1, 'one read of the ad groups for both reviews');
  assert.deepEqual(f.gets.at(-1).filtering.adgroup_ids.sort(), ['1000', '1001', '1002']);
  assert.equal(f.writes.length, writes, 'no write');
  assert.equal(
    out.data.rows.find(r => r.resource_id === '1000' && r.field.endsWith('operation_status')).state,
    'as_planned',
  );
  const changed = out.data.rows.find(r => r.resource_id === '1001' && r.field.endsWith('operation_status'));
  assert.equal(changed.state, 'differs');
  assert.equal(changed.planned, 'DISABLE');
  assert.equal(changed.live, 'ENABLE');
  const gone = out.data.rows.find(r => r.resource_id === '1002' && r.field.endsWith('operation_status'));
  assert.equal(gone.state, 'as_planned');
  assert.equal(out.data.counts.differs, 1);
});

test('TikTok: an ad group the answer leaves out reads unreadable, never as planned', async t => {
  const f = tiktok(t);
  const id = await ran(f.call, [
    tstep('pause', 'tiktok_adgroup_status_update', {adgroup_ids: ['1000', '1001'], operation_status: 'DISABLE'}),
  ]);
  f.groups.delete('1001');
  const out = ok(await f.call('amcp_campaign', {action: 'verify_plan', id}));
  const row = out.data.rows.find(r => r.resource_id === '1001' && r.field.endsWith('operation_status'));
  assert.equal(row.state, 'unreadable');
  assert.equal(row.live, undefined);
  assert.equal(
    out.data.rows.find(r => r.resource_id === '1000' && r.field.endsWith('operation_status')).state,
    'as_planned',
  );
});

// ---- Meta ---------------------------------------------------------------------------------------------------------------------------------
const META = '11111111-1111-4111-8111-111111111111',
  adAccount = '101';
function meta(t) {
  skew = 0;
  const store = new Store(':memory:', Buffer.alloc(32, 82).toString('base64'));
  t.after(() => store.close());
  store.putConnection(
    owner,
    {
      id: META,
      tenantId: tenant,
      gateway: 'meta_native_action',
      accounts: [adAccount],
      writeAccounts: [adAccount],
      enabled: true,
      label: 'Synthetic Meta',
      scopes: ['ads_management'],
    },
    {accessToken: 'synthetic'},
  );
  const ads = new Map(
      ['501', '502', '503'].map(id => [
        id,
        {id, account_id: adAccount, campaign_id: '301', adset_id: '401', name: 'Ad ' + id, status: 'PAUSED'},
      ]),
    ),
    reads = [],
    writes = [];
  let jump = false;
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(
      async (raw, init = {}) => {
        const url = new URL(String(raw)),
          method = init.method ?? 'GET',
          fields = url.searchParams.get('fields')?.split(','),
          project = o =>
            Object.fromEntries(Object.entries(o).filter(([k]) => k === 'id' || !fields || fields.includes(k)));
        let m;
        if (method === 'GET' && (m = /^\/v26\.0\/act_(\d+)$/.exec(url.pathname)))
          return Response.json({
            id: 'act_' + m[1],
            account_id: m[1],
            account_status: 1,
            currency: 'USD',
            timezone_name: 'UTC',
            name: 'Account',
          });
        if (method === 'GET' && url.pathname === '/v26.0/act_' + adAccount + '/ads')
          return Response.json({data: [...ads.values()].map(project)});
        if (method === 'GET' && (m = /^\/v26\.0\/(\d+)$/.exec(url.pathname))) {
          reads.push(m[1]);
          if (jump) skew += 20000;
          const o = ads.get(m[1]);
          return o
            ? Response.json(project(o))
            : Response.json(
                {error: {message: 'Unsupported get request.', code: 100, error_subcode: 33}},
                {status: 400},
              );
        }
        if (method === 'POST' && (m = /^\/v26\.0\/(\d+)$/.exec(url.pathname))) {
          writes.push(m[1]);
          Object.assign(ads.get(m[1]), Object.fromEntries(new URLSearchParams(String(init.body ?? ''))));
          return Response.json({success: true});
        }
        throw new Error('Unexpected synthetic Meta request ' + method + ' ' + url.pathname);
      },
      async () => {},
      30000,
      8 * 1024 * 1024,
      100000,
    ),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
  );
  mode(store, 'never');
  return {
    store,
    ads,
    reads,
    writes,
    jumpOnRead: (on = true) => (jump = on),
    call: (tool, input) => service.call(tool, input, actor),
  };
}
const mstep = id => ({
  id: 'go_' + id,
  kind: 'write',
  depends_on: [],
  gateway: 'meta_native_action',
  connection_id: META,
  account_id: adAccount,
  description: id,
  arguments: {action: 'meta_ad_id_update', path_params: {ad_id: id}, payload: {status: 'ACTIVE'}},
});

test('Meta: each ad is read once, nothing is written, an ad changed outside reads differs and a deleted one unreadable', async t => {
  const f = meta(t);
  ok(
    await f.call('meta_native_action', {
      action: 'meta_ad_list',
      account_id: adAccount,
      connection_id: META,
      query: {fields: 'id'},
    }),
  );
  const id = await ran(f.call, ['501', '502', '503'].map(mstep));
  assert.deepEqual(f.writes, ['501', '502', '503']);
  f.ads.get('502').status = 'PAUSED';
  f.ads.delete('503');
  const readsBefore = f.reads.length,
    writes = f.writes.length;
  const out = ok(await f.call('amcp_campaign', {action: 'verify_plan', id}));
  const mine = f.reads.slice(readsBefore);
  assert.deepEqual([...mine].sort(), ['501', '502', '503'], 'at most one read of each resource');
  assert.equal(f.writes.length, writes);
  const status = ad => out.data.rows.find(r => r.resource_id === ad && r.field.endsWith('status'));
  assert.equal(status('501').state, 'as_planned');
  assert.equal(status('502').state, 'differs');
  assert.equal(status('502').planned, 'ACTIVE');
  assert.equal(status('502').live, 'PAUSED');
  assert.equal(status('503').state, 'unreadable');
});

test('the 15 second stop: reads not reached are not answered, the page names the next step, and the next call answers it', async t => {
  const f = meta(t);
  ok(
    await f.call('meta_native_action', {
      action: 'meta_ad_list',
      account_id: adAccount,
      connection_id: META,
      query: {fields: 'id'},
    }),
  );
  const id = await ran(f.call, ['501', '502', '503'].map(mstep));
  f.reads.length = 0;
  f.jumpOnRead();
  const first = ok(await f.call('amcp_campaign', {action: 'verify_plan', id}));
  assert.deepEqual(f.reads, ['501'], 'the read of 502 was not started: the call ran out of time after the first');
  assert.deepEqual(
    first.data.steps.map(s => s.step_id),
    ['go_501'],
  );
  assert.ok(first.data.next_cursor, 'the page names where to continue');
  assert.ok(
    first.data.rows.every(r => r.state === 'as_planned'),
    'no step is answered from a read that was not made',
  );
  skew = 0;
  f.jumpOnRead(false);
  const second = ok(await f.call('amcp_campaign', {action: 'verify_plan', id, cursor: first.data.next_cursor}));
  assert.deepEqual(
    second.data.steps.map(s => s.step_id),
    ['go_502', 'go_503'],
  );
  assert.equal(second.data.next_cursor, undefined);
  assert.ok(second.data.rows.every(r => r.state === 'as_planned'));
});
