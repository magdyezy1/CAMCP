// r25-snap-shapes (owner 2026-12-02): the safety floor of an ACTIVE create, end to end through prepare and execute, for Reddit and X (Meta's is in
// tests/paused-parents-platforms.test.ts). For each create: (a) execute without spend_change_confirmed is refused and nothing is sent; (b) with the
// owner's allow_activation off the create is refused even with the flag; (c) with the flag and activation allowed it is sent once.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';

const registry = new Registry();
const policy = (store, owner, allow, extra = {}) =>
  saveSpendPolicy(store, owner, {
    scope: 'workspace',
    confirmed: true,
    policy: {ask_mode: 'spending', allow_activation: allow, ...extra},
  });
// r25-active-campaigns (owner 2026-12-02): the checks of every ACTIVE create hold at prepare and again at execute, and the review says it can serve.
const capped = {enforcement: 'block', max_budget_native: 1, max_bid_native: 1};
function gates(name, make, serves = false, cap = true, capCode = 'POLICY_BUDGET_LIMIT') {
  if (serves)
    test(name + ': the review carries the serving disclosure', async () => {
      const f = make(true);
      try {
        const prepared = await f.prepare();
        assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 900));
        assert.equal(
          prepared.data.creative_impact?.may_affect_serving,
          true,
          JSON.stringify(prepared.data).slice(0, 900),
        );
      } finally {
        f.close();
      }
    });
  test(name + ': allow_activation turned off after prepare is refused at execute, even with the flag', async () => {
    const f = make(true);
    try {
      const prepared = await f.prepare();
      assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 900));
      f.setPolicy(false);
      const refused = await f.execute(prepared, true);
      assert.equal(refused.error?.code, 'POLICY_ACTIVATION_FORBIDDEN', JSON.stringify(refused).slice(0, 600));
      assert.equal(f.writes(), 0);
    } finally {
      f.close();
    }
  });
  // A line item carries a bid and no budget; max_budget_native does not cover it and the bid cap was not shown to refuse it here (reported), so no cap case.
  if (cap)
    test(
      name + ': a budget over the owner cap is refused at prepare, and a cap set after prepare is refused at execute',
      async () => {
        const f = make(true, capped);
        try {
          const refused = await f.prepare();
          const code = refused.success ? (await f.execute(refused, true)).error?.code : refused.error?.code;
          assert.equal(code, capCode, JSON.stringify(refused).slice(0, 600));
          assert.equal(f.writes(), 0);
        } finally {
          f.close();
        }
        const g = make(true);
        try {
          const prepared = await g.prepare();
          assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 900));
          g.setPolicy(true, capped);
          const refused = await g.execute(prepared, true);
          assert.equal(refused.error?.code, capCode, JSON.stringify(refused).slice(0, 600));
          assert.equal(g.writes(), 0);
        } finally {
          g.close();
        }
      },
    );
}

/** Runs the three cases of a create against a fresh fixture each. `make(allow)` returns {prepare, execute, writes, close}. */
function floor(name, make) {
  test(
    name + ': execute without spend_change_confirmed is refused and nothing is sent; with it the create is sent once',
    async () => {
      const f = make(true);
      try {
        const prepared = await f.prepare();
        assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 900));
        const refused = await f.execute(prepared, false);
        assert.equal(refused.error?.code, 'SPEND_CONFIRMATION_REQUIRED', JSON.stringify(refused).slice(0, 600));
        assert.equal(f.writes(), 0);
        const sent = await f.execute(prepared, true);
        assert.equal(sent.success, true, JSON.stringify(sent).slice(0, 900));
        assert.equal(f.writes(), 1);
      } finally {
        f.close();
      }
    },
  );
  test(name + ': with allow_activation off the create is refused even with the flag, and nothing is sent', async () => {
    const f = make(false);
    try {
      const prepared = await f.prepare();
      const refused = prepared.success ? await f.execute(prepared, true) : prepared;
      assert.equal(refused.error?.code, 'POLICY_ACTIVATION_FORBIDDEN', JSON.stringify(refused).slice(0, 600));
      assert.equal(f.writes(), 0);
    } finally {
      f.close();
    }
  });
}

// ---- Reddit -----------------------------------------------------------------------------------------------------------------------------------
const rGateway = 'reddit_native_action',
  rActor = {tenantId: 'active-creates-reddit', userId: 'u', role: 'operator'},
  rOwner = {...rActor, role: 'admin'};
function reddit(allow, action, data, parentCampaign, extra = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 76).toString('base64')),
    c = {
      id: 'r',
      tenantId: rActor.tenantId,
      gateway: rGateway,
      accounts: ['a2_111'],
      writeAccounts: ['a2_111'],
      enabled: true,
      label: 'Synthetic',
      scopes: ['adsread', 'adsedit'],
      userAgent: 'server:amcp-tests:0.1.0 (local mock)',
    };
  store.putConnection(rOwner, c, {accessToken: 'synthetic'});
  policy(store, rOwner, allow, extra);
  const state = new Map();
  if (parentCampaign) {
    store.rememberResource(c, 'a2_111', 'campaigns/100');
    state.set('/api/v3/campaigns/100', {
      id: '100',
      ad_account_id: 'a2_111',
      name: 'Parent',
      configured_status: parentCampaign,
    });
  }
  let writes = 0;
  const ids = {campaigns: '100', ad_groups: '200'};
  const service = new MirrorService(
    registry,
    store,
    new NativeTransport(async (url, init) => {
      const path = new URL(String(url)).pathname,
        method = init?.method ?? 'GET';
      if (method === 'GET') {
        if (path === '/api/v3/ad_accounts/a2_111') return Response.json({data: {id: 'a2_111', name: 'Account'}});
        if (path === '/api/v3/ad_accounts/a2_111/pixels')
          return Response.json({data: [{id: 'pixel123', name: 'Pixel'}], pagination: {next_url: null}});
        if (path === '/api/v3/pixels/pixel123/last_fired_at')
          return Response.json({data: {page_visit: new Date(Date.now() - 3600000).toISOString(), purchase: null}});
        const d = state.get(path);
        assert.ok(d, 'Missing fixture state ' + path);
        return Response.json({data: d});
      }
      writes++;
      const b = JSON.parse(String(init.body)).data,
        kind = path.split('/').at(-1),
        id = ids[kind],
        row = {...b, id, ad_account_id: 'a2_111'};
      state.set('/api/v3/' + kind + '/' + id, row);
      return Response.json({data: row}, {status: 201});
    }),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
  );
  return {
    prepare: () =>
      service.call(
        'amcp_write',
        {
          action: 'prepare',
          gateway: rGateway,
          arguments: {
            operation: 'reddit_campaign_ops',
            arguments: {action, account_id: 'a2_111', payload: {data}, params: {}},
          },
        },
        rActor,
      ),
    execute: (p, flag) =>
      service.call(
        'amcp_write',
        {
          action: 'execute',
          review_id: p.data.review_id,
          idempotency_key: p.data.idempotency_key,
          confirmed: true,
          ...(flag ? {spend_change_confirmed: true} : {}),
        },
        rActor,
      ),
    writes: () => writes,
    setPolicy: (a, e) => policy(store, rOwner, a, e),
    close: () => store.close(),
  };
}
// Reddit's ACTIVE is caught as activation by `activationFields` (configured_status, src/spend-policy.ts), as a spend by `everyWriteConfirmsSpend`
// (src/preflight.ts), and named by the generic match through `configured_status` in src/spend-effects.ts (the serving disclosure).
const redditCampaign = (allow, extra) =>
  reddit(
    allow,
    'CREATE_CAMPAIGN',
    {name: 'Campaign', configured_status: 'ACTIVE', objective: 'CLICKS', spend_cap: 900000000000},
    undefined,
    extra,
  );
gates('reddit: a campaign created ACTIVE', redditCampaign, true);
floor('reddit: a campaign created ACTIVE', allow =>
  reddit(allow, 'CREATE_CAMPAIGN', {name: 'Campaign', configured_status: 'ACTIVE', objective: 'CLICKS'}),
);
floor('reddit: an ad group created ACTIVE under an ACTIVE campaign', allow =>
  reddit(
    allow,
    'CREATE_AD_GROUP',
    {
      name: 'Group',
      configured_status: 'ACTIVE',
      campaign_id: '100',
      conversion_pixel_id: 'pixel123',
      bid_strategy: 'MANUAL_BIDDING',
      bid_type: 'CPC',
      bid_value: 1000000,
    },
    'ACTIVE',
  ),
);

// ---- X ----------------------------------------------------------------------------------------------------------------------------------------
const xGateway = 'x_ads_native_action',
  xActor = {tenantId: 'active-creates-x', userId: 'operator', role: 'operator'},
  xOwner = {...xActor, role: 'admin'},
  account = 'acct1',
  secret = {accessToken: 'synthetic-token', consumerKey: 'k', consumerSecret: 's', tokenSecret: 't'};
const asRow = p => ({
  ...p,
  ...(typeof p.placements === 'string' ? {placements: p.placements.split(',')} : {}),
  ...Object.fromEntries(
    ['daily_budget_amount_local_micro', 'total_budget_amount_local_micro', 'bid_amount_local_micro']
      .filter(k => p[k] !== undefined)
      .map(k => [k, Number(p[k])]),
  ),
  deleted: false,
});
function x(allow, kind, single, params, extra = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 77).toString('base64'));
  store.putConnection(
    xOwner,
    {
      id: 'x',
      tenantId: xActor.tenantId,
      gateway: xGateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    secret,
  );
  policy(store, xOwner, allow, extra);
  const entities = {
    campaigns: {},
    line_items: {c1: undefined},
  };
  const funding = {
    fi1: {
      id: 'fi1',
      account_id: account,
      entity_status: 'ACTIVE',
      able_to_fund: true,
      reasons_not_able_to_fund: [],
      currency: 'USD',
      type: 'CREDIT_CARD',
      deleted: false,
    },
  };
  // The parent campaign of a line item, ACTIVE.
  entities.campaigns.c1 = {
    id: 'c1',
    name: 'Parent',
    funding_instrument_id: 'fi1',
    entity_status: 'ACTIVE',
    deleted: false,
  };
  let writes = 0,
    next = 1;
  const transport = new NativeTransport(async (url, init) => {
    const u = new URL(String(url)),
      method = init?.method ?? 'GET',
      reply = (data, extra = {}) =>
        Response.json({data: structuredClone(data), request: {params: {account_id: account}}, ...extra}),
      missing = () =>
        Response.json({errors: [{code: 'NOT_FOUND', message: 'Not found'}], request: {params: {}}}, {status: 404});
    if (method === 'GET') {
      if (u.pathname === '/12/accounts/' + account)
        return reply({
          id: account,
          name: 'Account',
          approval_status: 'ACCEPTED',
          timezone: 'America/New_York',
          deleted: false,
        });
      const suffix = u.pathname.replace('/12/accounts/' + account, '');
      let m = /^\/funding_instruments\/(\w+)$/.exec(suffix);
      if (m) return funding[m[1]] ? reply(funding[m[1]]) : missing();
      m = /^\/(campaigns|line_items)\/(\w+)$/.exec(suffix);
      if (m) return entities[m[1]][m[2]] ? reply(entities[m[1]][m[2]]) : missing();
      return missing();
    }
    writes++;
    const route = /^\/12\/(?:batch\/)?accounts\/acct1\/(campaigns|line_items)$/.exec(u.pathname);
    assert.ok(method === 'POST' && route, 'Unexpected write ' + method + ' ' + u.pathname);
    const body = String(init.body),
      rows = [];
    if (u.pathname.includes('/batch/')) {
      for (const o of JSON.parse(body)) {
        const row = {id: 'n' + next++, ...asRow(o.params)};
        entities[route[1]][row.id] = row;
        rows.push(row);
      }
      return reply(rows, {request: JSON.parse(body).map(o => ({...o, params: {...o.params, account_id: account}}))});
    }
    const row = {id: 'n' + next++, ...asRow(Object.fromEntries(new URLSearchParams(body)))};
    entities[route[1]][row.id] = row;
    return reply(row);
  });
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    maxBudgetChange: 0,
    requireBeforeState: true,
  });
  const action = single ? 'x_accounts_account_id_' + kind + '_post' : 'x_batch_accounts_account_id_' + kind + '_post';
  const payload = single ? params : [{operation_type: 'Create', params}];
  return {
    prepare: () =>
      service.call(
        'amcp_write',
        {action: 'prepare', gateway: xGateway, arguments: {action, account_id: account, payload}},
        xActor,
      ),
    execute: (p, flag) =>
      service.call(
        'amcp_write',
        {
          action: 'execute',
          review_id: p.data.review_id,
          idempotency_key: p.data.idempotency_key,
          confirmed: true,
          ...(flag ? {spend_change_confirmed: true} : {}),
        },
        xActor,
      ),
    writes: () => writes,
    setPolicy: (a, e) => policy(store, xOwner, a, e),
    close: () => store.close(),
  };
}
const campaignParams = {
  funding_instrument_id: 'fi1',
  name: 'Spring',
  entity_status: 'ACTIVE',
  daily_budget_amount_local_micro: 5000000,
  total_budget_amount_local_micro: 50000000,
};
const lineParams = {
  campaign_id: 'c1',
  objective: 'ENGAGEMENTS',
  product_type: 'PROMOTED_TWEETS',
  placements: 'ALL_ON_TWITTER',
  bid_strategy: 'MAX',
  bid_amount_local_micro: 1500000,
  entity_status: 'ACTIVE',
  start_time: '2030-10-01T00:00:00Z',
  name: 'Search',
};
gates('x: a campaign created ACTIVE in a batch', (allow, e) => x(allow, 'campaigns', false, campaignParams, e), true);
gates(
  'x: a campaign created ACTIVE by the single route',
  (allow, e) => x(allow, 'campaigns', true, campaignParams, e),
  true,
);
gates(
  'x: a line item created ACTIVE in a batch',
  (allow, e) => x(allow, 'line_items', false, lineParams, e),
  false,
  true, // r25-active-campaigns (owner 2026-12-02): the cap case of a line item's bid, closed after the report named it a gap (max_bid_native)
  'POLICY_BID_LIMIT',
);
floor('x: a campaign created ACTIVE in a batch', allow => x(allow, 'campaigns', false, campaignParams));
floor('x: a campaign created ACTIVE by the single route', allow => x(allow, 'campaigns', true, campaignParams));
floor('x: a line item created ACTIVE under an ACTIVE campaign in a batch', allow =>
  x(allow, 'line_items', false, lineParams),
);
floor('x: a line item created ACTIVE under an ACTIVE campaign by the single route', allow =>
  x(allow, 'line_items', true, lineParams),
);
