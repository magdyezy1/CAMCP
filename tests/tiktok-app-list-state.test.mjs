import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {assertRefused} from './helpers/assert-refused.mjs';

// r25-hotfix-app-list: TikTok's app list answers {code: 0, data: {apps: [...]}} (live 2026-12-01), and a Smart+ app ad group's review reads it as
// state. The state check demanded data.list, so every such ad group was refused STATE_READ_FAILED through the service. Every ID is synthetic.
const TIKTOK = '41414141-4141-4414-8414-414141414142',
  gateway = 'tiktok_native_action',
  account = '123';
const actor = {tenantId: 'tiktok-app-list', userId: 'operator', role: 'operator'};
const group = {
  request_id: '810200300778',
  campaign_id: '90',
  operation_status: 'DISABLE',
  adgroup_name: 'Synthetic app group',
  promotion_type: 'APP_ANDROID',
  optimization_goal: 'INSTALL',
  app_id: '777',
  bid_type: 'BID_TYPE_NO_BID',
  billing_event: 'OCPM',
  targeting_spec: {location_ids: ['6252001']},
  schedule_type: 'SCHEDULE_FROM_NOW',
  schedule_start_time: '2026-12-10 00:00:00',
  budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
  budget: 50,
};
function fixture() {
  const store = new Store(':memory:', Buffer.alloc(32, 83).toString('base64'));
  store.putConnection(
    {...actor, role: 'admin'},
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
  const state = {appReads: 0},
    requests = [],
    writes = [];
  let n = 0;
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const url = new URL(String(raw)),
      path = url.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET';
    requests.push(method + ' ' + path);
    if (method === 'GET' && path === '/v1.3/advertiser/info/')
      return ok({
        list: [{advertiser_id: account, name: 'Synthetic advertiser', currency: 'SAR', timezone: 'Asia/Riyadh'}],
      });
    if (method === 'GET' && path === '/v1.3/smart_plus/campaign/get/')
      return ok({
        list: [
          {
            campaign_id: '90',
            operation_status: 'DISABLE',
            objective_type: 'APP_PROMOTION',
            app_promotion_type: 'APP_INSTALL',
            budget_optimize_on: false,
            budget_mode: 'BUDGET_MODE_INFINITE',
          },
        ],
        page_info: {page: 1, page_size: 100, total_number: 1, total_page: 1},
      });
    if (method === 'GET' && path === '/v1.3/app/list/') {
      state.appReads++;
      return ok(state.appsAnswer?.(state.appReads) ?? {apps: [{app_id: '777', platform: 'ANDROID'}]});
    }
    if (method === 'POST' && path === '/v1.3/smart_plus/adgroup/create/') {
      const {advertiser_id, request_id, ...stored} = JSON.parse(init.body);
      writes.push(stored);
      return ok({...stored, adgroup_id: '9100000000000102'});
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const call = (tool, input) => service.call(tool, input, actor);
  const prepare = () =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: TIKTOK,
      arguments: {action: 'tiktok_smart_plus_adgroup_create', account_id: account, payload: structuredClone(group)},
    });
  return {store, state, requests, writes, prepare};
}

test('a Smart+ app ad group prepares with TikTok’s app list (data.apps) as its state; an answer without apps is a failed read with nothing written', async () => {
  const f = fixture();
  try {
    const p = await f.prepare();
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 700));
    assert.ok(f.state.appReads >= 1, 'the review read the app list');
    // r25-prepare-memo: the discovery's read of the list and the review's own state read are one request in a prepare, so an answer without apps
    // reaches both: the app cannot be found, the prepare is refused and nothing is written.
    const first = f.state.appReads;
    f.state.appsAnswer = () => ({list: []});
    const refused = await f.prepare();
    assertRefused(refused, 'RESOURCE_SCOPE_REQUIRED', {
      writes: () => f.writes.length,
      message: /app list for this advertiser could not be read/,
    });
    assert.equal(f.state.appReads, first + 1, 'one read of the list in the whole prepare');
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
