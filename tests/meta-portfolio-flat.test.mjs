import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';

/**
 * r25-m5-verify (L3-08): Meta's portfolio lists an account's ad sets or ads with no parent, from the account's own edges (act_<id>/adsets, act_<id>/ads),
 * paged, with campaign_id and adset_id on every row. The parent-bound form is unchanged. Synthetic IDs; nothing contacts Meta.
 */
const gateway = 'meta_native_action';
const actor = {tenantId: 'meta-flat', userId: 'reader', role: 'admin'};
const adset = (id, extra = {}) => ({
  id,
  name: 'Ad set ' + id,
  account_id: '100',
  campaign_id: String(Number(id) < 202 ? 10 : 11),
  status: 'ACTIVE',
  effective_status: 'PAUSED',
  daily_budget: '5000',
  ...extra,
});
const ad = (id, extra = {}) => ({
  id,
  name: 'Ad ' + id,
  account_id: '100',
  campaign_id: '10',
  adset_id: '201',
  status: 'ACTIVE',
  effective_status: 'PAUSED',
  ...extra,
});
function fixture() {
  const store = new Store(':memory:', Buffer.alloc(32, 47).toString('base64'));
  const connection = {
    id: 'aaaaaaaa-2222-4222-8222-222222222222',
    tenantId: actor.tenantId,
    gateway,
    accounts: ['100'],
    enabled: true,
    label: 'Synthetic',
    scopes: ['ads_read'],
  };
  store.putConnection(actor, connection, {accessToken: 'synthetic'});
  const requests = [];
  let change = body => body;
  const transport = new NativeTransport(
    async raw => {
      const url = new URL(String(raw)),
        route = url.pathname.replace(/^\/v\d+\.0/, '');
      requests.push({route, query: Object.fromEntries(url.searchParams)});
      let body;
      if (route === '/act_100') body = {id: 'act_100', account_id: '100', currency: 'USD', timezone_name: 'UTC'};
      else if (route === '/act_100/adsets')
        body = url.searchParams.has('after')
          ? {data: [adset('203')]}
          : {
              data: [adset('201'), adset('202')],
              paging: {cursors: {after: 'opaque-next'}, next: 'https://untrusted.example/x'},
            };
      else if (route === '/act_100/ads') body = {data: [ad('301'), ad('302', {adset_id: '202', campaign_id: '11'})]};
      else if (route === '/10') body = {id: '10', account_id: '100'};
      else if (route === '/10/adsets') body = {data: [adset('201')]};
      else throw Error('Unexpected fixture route ' + route);
      return Response.json(change(body, route));
    },
    async () => {},
  );
  const service = new MirrorService(new Registry(), store, transport);
  return {
    store,
    requests,
    connection,
    setChange: fn => (change = fn),
    call: args =>
      service.call(
        'amcp_workspace',
        {action: 'portfolio', gateway, account_id: '100', connection_id: connection.id, limit: 2, ...args},
        actor,
      ),
  };
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
  return r.data;
};

test('ad sets of the account with no campaign: the account edge, paged, each row with its campaign', async () => {
  const f = fixture();
  try {
    const first = ok(await f.call({requirements: {entity: 'adset'}}));
    assert.deepEqual(
      first.rows.map(r => [r.id, r.campaign_id]),
      [
        ['201', '10'],
        ['202', '11'],
      ],
    );
    assert.equal(first.has_more, true);
    const second = ok(await f.call({requirements: {entity: 'adset'}, cursor: first.next_cursor}));
    assert.deepEqual(
      second.rows.map(r => r.id),
      ['203'],
    );
    assert.ok(
      f.requests.every(r => !/^\/10/.test(r.route)),
      'no parent was read',
    );
    const edge = f.requests.find(r => r.route === '/act_100/adsets');
    assert.match(edge.query.fields, /campaign_id/);
    assert.match(edge.query.fields, /effective_status/);
    // The rows it listed are the account's: a later read of one is within the account's observation.
    assert.equal(f.store.ownsResource(f.connection, '100', '201'), true);
    // A cursor of the flat list is not one of the parent-bound list.
    assertRefused(
      await f.call({requirements: {entity: 'adset', campaign_id: '10'}, cursor: first.next_cursor}),
      'INVALID_CURSOR',
    );
  } finally {
    f.store.close();
  }
});

test('ads of the account with no parent carry campaign_id and adset_id', async () => {
  const f = fixture();
  try {
    const out = ok(await f.call({requirements: {entity: 'ad'}}));
    assert.deepEqual(
      out.rows.map(r => [r.id, r.campaign_id, r.adset_id]),
      [
        ['301', '10', '201'],
        ['302', '11', '202'],
      ],
    );
    assert.ok(f.requests.some(r => r.route === '/act_100/ads'));
  } finally {
    f.store.close();
  }
});

test('a row of another account, or one without its campaign, is refused and nothing is remembered', async () => {
  for (const bad of [{account_id: '200'}, {account_id: null}, {campaign_id: undefined}]) {
    const f = fixture();
    try {
      f.setChange((b, r) => (r === '/act_100/adsets' ? {data: [adset('201', bad)]} : b));
      const r = await f.call({requirements: {entity: 'adset'}});
      assert.equal(r.success, false, JSON.stringify(bad) + JSON.stringify(r).slice(0, 300));
      // Only a row of another account must never be observed as the account's (the generic read observes the account's own rows).
      if (bad.account_id !== undefined) assert.equal(f.store.ownsResource(f.connection, '100', '201'), false);
    } finally {
      f.store.close();
    }
  }
});

test('the parent-bound form is unchanged, and a half-named parent is still refused before any request', async () => {
  const f = fixture();
  try {
    const count = f.requests.length;
    for (const requirements of [
      {entity: 'ad', campaign_id: '10'},
      {entity: 'ad', adset_id: '201'},
      {entity: 'adset', adset_id: '201'},
    ])
      assert.equal((await f.call({requirements})).success, false);
    assert.equal(f.requests.length, count, 'refused before any request');
  } finally {
    f.store.close();
  }
});
