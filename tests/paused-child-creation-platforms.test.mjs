// r25-m13-x-linkedin (the lead's global fix, owner 2026-11-19: nothing that cannot serve asks for spend_change_confirmed, on every provider the API
// allows). A Meta ad set or ad, a Snapchat ad squad or ad and a Reddit ad group or ad created ACTIVE under a parent the review reads PAUSED can start no
// spend, so they ask for no flag, as Google's children and X's and LinkedIn's do: the provider's writes.pausedChildCreation, answered by pausedParentCover
// of src/paused-parents.ts. End to end through prepare and execute, one fixture per provider with parents that can change between the two:
//   - under a parent read PAUSED: prepare lists no spend flag, the review's effect is config_write, execute needs none and sends the create once, ACTIVE;
//   - under parents read ACTIVE: the flag is asked at prepare and execute refuses without it (the rule of 2026-12-02 is unchanged);
//   - inspect reads no state, so it still reports the create as spend_affecting; the owner switch allow_activation off still refuses the create;
//   - a parent the review could not read still refuses (PARENT_SERVING, parent_unread);
//   - a parent enabled between prepare and execute changes the state hash and stops the write (STATE_CHANGED), with the flag or without.
// r25-live63-fixes (item 1; gate 63's live check of 2026-12-08, owner 2026-11-19: "a child created under a PAUSED parent asks no spend flag"): the rule has no
// condition on the child's own status, so a child created PAUSED under a parent the review reads PAUSED asks no flag either (it had asked one, for the budget
// or bid it carries). The same end to end checks hold for it, and what the owner has not decided stays as it was, each pinned here: a child created PAUSED under
// parents the review reads ACTIVE or could not read, and the update of an existing object.
// The same rule at the level of the plan and the states (no network), for every level of the three providers, is the last part of this file. A Reddit ad
// is covered there only: its create needs a post, a profile and a pixel the end to end fixture does not carry.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {spendConfirmationError} from '../dist/src/preflight.js';
import {effectClass} from '../dist/src/effect-class.js';
import {validatePausedParents} from '../dist/src/paused-parents.js';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const registry = new Registry();
const actor = {tenantId: 'paused-child-creation', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'};
const short = r => String(JSON.stringify(r)).slice(0, 700);
const policy = (store, allow) =>
  saveSpendPolicy(store, owner, {
    scope: 'workspace',
    confirmed: true,
    policy: {ask_mode: 'spending', allow_activation: allow},
  });
const flagsOf = review => review.data.execute_requirements.reasons.map(r => r.flag);
const executeInput = (review, flag) => ({
  action: 'execute',
  review_id: review.data.review_id,
  idempotency_key: review.data.idempotency_key,
  confirmed: true,
  ...(flag ? {spend_change_confirmed: true} : {}),
});

// ---- Snapchat and Meta: account 123, a campaign 300 and, under it, an ad squad or ad set 200 --------------------------------------------------
/** `parents` holds the status each read of campaign 300 and of ad squad or ad set 200 returns; a test may change it between prepare and execute. */
function world(platform, allow) {
  const gateway = platform + '_native_action',
    store = new Store(':memory:', Buffer.alloc(32, 58).toString('base64')),
    connection = {
      id: 'login',
      tenantId: actor.tenantId,
      gateway,
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic',
      scopes: platform === 'meta' ? ['ads_management'] : [],
    };
  store.putConnection(owner, connection, {accessToken: 'synthetic'});
  policy(store, allow);
  // Parents observed in the account before, as an agent's earlier reads would have recorded them.
  for (const r of ['300', '200', 'campaigns/300', 'adsquads/200', 'creatives/creative-1'])
    store.rememberResource(connection, '123', r);
  const parents = {campaign: 'PAUSED', child: 'PAUSED'},
    writes = [];
  const snap = (kind, row) =>
    Response.json({
      request_status: 'SUCCESS',
      [kind]: [{sub_request_status: 'SUCCESS', [kind === 'adsquads' ? 'adsquad' : kind.slice(0, -1)]: row}],
    });
  const transport = new NativeTransport(
    async (raw, init = {}) => {
      const path = new URL(String(raw)).pathname,
        method = init.method ?? 'GET',
        // Meta sends a form body, Snapchat JSON.
        body = init.body
          ? platform === 'meta'
            ? Object.fromEntries(new URLSearchParams(String(init.body)))
            : JSON.parse(String(init.body))
          : undefined;
      if (method !== 'GET') writes.push({path, body});
      if (platform === 'snapchat') {
        if (method === 'GET' && path === '/v1/creatives/creative-1')
          return snap('creatives', {
            id: 'creative-1',
            ad_account_id: '123',
            type: 'SNAP_AD',
            name: 'Previously observed creative',
          });
        if (method === 'GET' && path === '/v1/campaigns/300')
          return snap('campaigns', {id: '300', ad_account_id: '123', name: 'Parent', status: parents.campaign});
        if (method === 'GET' && path === '/v1/adsquads/200')
          return snap('adsquads', {id: '200', campaign_id: '300', name: 'Squad', status: parents.child});
        if (method === 'GET' && path === '/v1/adaccounts/123')
          return snap('adaccounts', {id: '123', name: 'Account', currency: 'USD', status: 'ACTIVE'});
        if (method === 'POST' && path === '/v1/campaigns/300/adsquads')
          return snap('adsquads', {...body.adsquads[0], id: '201', campaign_id: '300'});
        if (method === 'POST' && path === '/v1/adsquads/200/ads')
          return snap('ads', {...body.ads[0], id: '101', ad_squad_id: '200'});
      }
      if (platform === 'meta') {
        if (method === 'GET' && path === '/v26.0/act_123')
          return Response.json({id: 'act_123', account_status: 1, currency: 'USD'});
        if (method === 'GET' && path === '/v26.0/300')
          return Response.json({id: '300', name: 'Parent', status: parents.campaign});
        if (method === 'GET' && path === '/v26.0/200')
          return Response.json({id: '200', name: 'Ad set', status: parents.child, campaign_id: '300'});
        // The created object reads back as it was sent (execute's own confirmation read).
        if (method === 'GET' && path === '/v26.0/901') return Response.json({...writes.at(-1)?.body, id: '901'});
        if (method === 'POST') return Response.json({id: '901'});
      }
      throw new Error('Unexpected ' + platform + ' request ' + method + ' ' + path);
    },
    undefined,
    undefined,
    undefined,
    10000,
  );
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const ask = action => (nativeAction, payload, path_params) =>
    service.call(
      'amcp_write',
      {
        action,
        gateway,
        connection_id: 'login',
        arguments: {action: nativeAction, account_id: '123', payload, ...(path_params ? {path_params} : {})},
      },
      actor,
    );
  return {
    store,
    parents,
    writes,
    inspect: ask('inspect'),
    prepare: ask('prepare'),
    execute: (review, flag) => service.call('amcp_write', executeInput(review, flag), actor),
  };
}
// One child create per level and platform, its status set by the caller: [native action, payload, path parameters].
const levels = {
  snapchat: [
    {
      level: 'ad squad',
      kind: 'campaign',
      // Whether the flag is asked for this level when nothing covers it, whatever its status: its budget names a spend.
      asks: true,
      request: status => [
        'snapchat_adsquad_create',
        {
          adsquads: [
            {
              campaign_id: '300',
              name: 'Squad',
              type: 'SNAP_ADS',
              status,
              targeting: {geos: [{country_code: 'sa'}]},
              // Named, so the review lists no placement notice (r25-m13-snapchat-safety, L4-33): flagsOf below counts every reason as a flag. The squad
              // that leaves it out, and the notice beside the spend flag, are tests/snapchat-write-safety.test.mjs's.
              placement_v2: {config: 'AUTOMATIC'},
              billing_event: 'IMPRESSION',
              bid_strategy: 'AUTO_BID',
              daily_budget_micro: 20000000,
              optimization_goal: 'SWIPES',
            },
          ],
        },
        {campaign_id: '300'},
      ],
      sent: write => write.body.adsquads[0].status,
    },
    {
      level: 'ad',
      kind: 'child',
      asks: false,
      request: status => [
        'snapchat_ad_create',
        {ads: [{ad_squad_id: '200', name: 'Ad', type: 'SNAP_AD', creative_id: 'creative-1', status}]},
        {ad_squad_id: '200'},
      ],
      sent: write => write.body.ads[0].status,
    },
  ],
  meta: [
    {
      level: 'ad set',
      kind: 'campaign',
      asks: true,
      request: status => [
        'meta_adset_create',
        {
          name: 'Ad set',
          campaign_id: '300',
          status,
          daily_budget: 2000,
          billing_event: 'IMPRESSIONS',
          optimization_goal: 'LINK_CLICKS',
          bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
          targeting: {geo_locations: {countries: ['SA']}},
        },
      ],
      sent: write => write.body.status,
    },
    {
      level: 'ad',
      kind: 'child',
      asks: false,
      request: status => ['meta_ad_create', {name: 'Ad', adset_id: '200', creative: {creative_id: '555'}, status}],
      sent: write => write.body.status,
    },
  ],
};

// ---- Reddit: account a2_111, a campaign 100, and an ad group created under it ----------------------------------------------------------------
/** `campaignStatus` is what the read of campaign 100 returns (undefined: a record with no status); setCampaign changes it between prepare and execute. */
function redditWorld(allow, campaignStatus) {
  const store = new Store(':memory:', Buffer.alloc(32, 79).toString('base64')),
    connection = {
      id: 'r',
      tenantId: actor.tenantId,
      gateway: 'reddit_native_action',
      accounts: ['a2_111'],
      writeAccounts: ['a2_111'],
      enabled: true,
      label: 'Synthetic',
      scopes: ['adsread', 'adsedit'],
      userAgent: 'server:amcp-tests:0.1.0 (local mock)',
    };
  store.putConnection(owner, connection, {accessToken: 'synthetic'});
  policy(store, allow);
  store.rememberResource(connection, 'a2_111', 'campaigns/100');
  const state = new Map(),
    sent = [],
    ids = {campaigns: '100', ad_groups: '200'};
  const setCampaign = status =>
    state.set('/api/v3/campaigns/100', {
      id: '100',
      ad_account_id: 'a2_111',
      name: 'Parent',
      ...(status === undefined ? {} : {configured_status: status}),
    });
  setCampaign(campaignStatus);
  let writes = 0;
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
        const data = state.get(path);
        assert.ok(data, 'Missing fixture state ' + path);
        return Response.json({data});
      }
      writes++;
      const body = JSON.parse(String(init.body)).data,
        kind = path.split('/').at(-1),
        row = {...body, id: ids[kind], ad_account_id: 'a2_111'};
      sent.push(body);
      state.set('/api/v3/' + kind + '/' + ids[kind], row);
      return Response.json({data: row}, {status: 201});
    }),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
  );
  const ask = action => (operation, data) =>
    service.call(
      'amcp_write',
      {
        action,
        gateway: 'reddit_native_action',
        arguments: {
          operation: 'reddit_campaign_ops',
          arguments: {action: operation, account_id: 'a2_111', payload: {data}, params: {}},
        },
      },
      actor,
    );
  return {
    inspect: ask('inspect'),
    prepare: ask('prepare'),
    execute: (review, flag) => service.call('amcp_write', executeInput(review, flag), actor),
    writes: () => writes,
    sent: () => sent,
    setCampaign,
    close: () => store.close(),
  };
}
const redditGroup = status => ({
  name: 'Group',
  configured_status: status,
  campaign_id: '100',
  conversion_pixel_id: 'pixel123',
  bid_strategy: 'MANUAL_BIDDING',
  bid_type: 'CPC',
  bid_value: 1000000,
});

// ---- The subjects: a child create of each level, opened with the parents it reads ------------------------------------------------------------
/** Each subject opens a fixture with parents read as `reading` ({campaign, child}); `kind` is the level of the parent that decides (an ad's is its ad squad or ad set). */
const subjects = [];
for (const platform of ['snapchat', 'meta'])
  for (const level of levels[platform])
    subjects.push({
      name: platform + ' ' + level.level,
      kind: level.kind,
      asks: level.asks,
      open(reading, allow = true) {
        const f = world(platform, allow);
        Object.assign(f.parents, reading);
        return {
          prepare: (status = 'ACTIVE') => f.prepare(...level.request(status)),
          inspect: (status = 'ACTIVE') => f.inspect(...level.request(status)),
          execute: f.execute,
          writes: () => f.writes.length,
          sent: () => level.sent(f.writes[0]),
          set: next => Object.assign(f.parents, next),
          close: () => f.store.close(),
        };
      },
    });
subjects.push({
  name: 'reddit ad group',
  kind: 'campaign',
  // Reddit asks the flag of every create nothing covers (everyWriteConfirmsSpend), its bid beside it.
  asks: true,
  open(reading, allow = true) {
    const f = redditWorld(allow, reading.campaign);
    return {
      prepare: (status = 'ACTIVE') => f.prepare('CREATE_AD_GROUP', redditGroup(status)),
      inspect: (status = 'ACTIVE') => f.inspect('CREATE_AD_GROUP', redditGroup(status)),
      execute: f.execute,
      writes: f.writes,
      sent: () => f.sent()[0].configured_status,
      set: next => f.setCampaign(next.campaign),
      close: f.close,
    };
  },
});
// What a subject's parents may read. Both parents serve once a covered review's parent is enabled between prepare and execute.
const readings = {
  campaign: {
    covered: [{campaign: 'PAUSED'}],
    serving: {campaign: 'ACTIVE'},
    unread: [{campaign: 'ARCHIVED'}],
    enabled: {campaign: 'ACTIVE', child: 'ACTIVE'},
  },
  child: {
    covered: [
      {child: 'PAUSED', campaign: 'ACTIVE'},
      {child: 'ACTIVE', campaign: 'PAUSED'},
    ],
    serving: {child: 'ACTIVE', campaign: 'ACTIVE'},
    unread: [{child: 'ACTIVE', campaign: 'ARCHIVED'}],
    enabled: {child: 'ACTIVE', campaign: 'ACTIVE'},
  },
};

for (const s of subjects) {
  const parents = readings[s.kind];
  test(`${s.name}: created ACTIVE under a parent the review reads PAUSED it asks no spend flag and is sent once as reviewed`, async () => {
    for (const reading of parents.covered) {
      const f = s.open(reading),
        where = JSON.stringify(reading);
      try {
        const review = await f.prepare();
        assert.equal(review.success, true, where + ' ' + short(review));
        assert.equal(review.data.execute_requirements.spend_change_confirmed, false, where);
        assert.deepEqual(flagsOf(review), [], where);
        assert.equal(review.data.effect, 'config_write', where);
        assert.equal(f.writes(), 0, 'nothing is sent while preparing');
        const done = await f.execute(review, false);
        assert.equal(done.success, true, where + ' ' + short(done));
        assert.equal(f.writes(), 1, where);
        assert.equal(f.sent(), 'ACTIVE', where + ': created as reviewed, ACTIVE under its paused parent');
      } finally {
        f.close();
      }
    }
  });
  test(`${s.name}: created ACTIVE under parents the review reads ACTIVE it still asks the flag and is sent only with it`, async () => {
    const f = s.open(parents.serving);
    try {
      const review = await f.prepare();
      assert.equal(review.success, true, short(review));
      assert.equal(review.data.execute_requirements.spend_change_confirmed, true);
      assert.deepEqual(flagsOf(review), ['spend_change_confirmed']);
      assert.equal(review.data.effect, 'spend_affecting');
      assertRefused(await f.execute(review, false), 'SPEND_CONFIRMATION_REQUIRED', {writes: f.writes});
      const done = await f.execute(review, true);
      assert.equal(done.success, true, short(done));
      assert.equal(f.writes(), 1);
      assert.equal(f.sent(), 'ACTIVE');
    } finally {
      f.close();
    }
  });
  test(`${s.name}: inspect reads no state, so it still reports the create as spend_affecting, under a PAUSED parent too`, async () => {
    const f = s.open(parents.covered[0]);
    try {
      const inspected = await f.inspect();
      assert.equal(inspected.success, true, short(inspected));
      assert.equal(inspected.data.effect, 'spend_affecting');
      assert.equal(inspected.data.network_requests, 0);
      assert.equal(f.writes(), 0);
    } finally {
      f.close();
    }
  });
  test(`${s.name}: a parent the review could not read still refuses, and nothing is sent`, async () => {
    for (const reading of parents.unread) {
      const f = s.open(reading);
      try {
        const refused = await f.prepare();
        assertRefused(refused, 'PARENT_SERVING', {writes: f.writes});
        assert.equal(refused.error.details.parent_unread, true, short(refused));
      } finally {
        f.close();
      }
    }
  });
  test(`${s.name}: a parent enabled between prepare and execute changes the state and stops the write, flag or none`, async () => {
    for (const flag of [false, true])
      for (const reading of parents.covered) {
        const f = s.open(reading);
        try {
          const review = await f.prepare();
          assert.equal(review.success, true, JSON.stringify(reading) + ' ' + short(review));
          assert.equal(review.data.execute_requirements.spend_change_confirmed, false);
          f.set(parents.enabled);
          assertRefused(await f.execute(review, flag), 'STATE_CHANGED', {writes: f.writes});
        } finally {
          f.close();
        }
      }
  });
  test(`${s.name}: the owner switch allow_activation off still refuses the create under a paused parent`, async () => {
    const f = s.open(parents.covered[0], false);
    try {
      const prepared = await f.prepare();
      const refused = prepared.success ? await f.execute(prepared, true) : prepared;
      assertRefused(refused, 'POLICY_ACTIVATION_FORBIDDEN', {writes: f.writes});
    } finally {
      f.close();
    }
  });
  // ---- r25-live63-fixes, item 1: the same create made PAUSED (gate 63's live check of 2026-12-08) -------------------------------------------------
  test(`${s.name}: created PAUSED under a parent the review reads PAUSED it asks no spend flag, is config_write and is sent once as reviewed`, async () => {
    for (const reading of parents.covered) {
      const f = s.open(reading),
        where = JSON.stringify(reading);
      try {
        const review = await f.prepare('PAUSED');
        assert.equal(review.success, true, where + ' ' + short(review));
        assert.equal(review.data.execute_requirements.spend_change_confirmed, false, where);
        assert.deepEqual(flagsOf(review), [], where);
        assert.equal(review.data.effect, 'config_write', where);
        assert.equal(f.writes(), 0, 'nothing is sent while preparing');
        const done = await f.execute(review, false);
        assert.equal(done.success, true, where + ' ' + short(done));
        assert.equal(f.writes(), 1, where);
        assert.equal(f.sent(), 'PAUSED', where + ': created as reviewed, still PAUSED');
      } finally {
        f.close();
      }
    }
  });
  test(`${s.name}: created PAUSED under a parent the review reads PAUSED, the owner switch allow_activation off allows it (it activates nothing)`, async () => {
    const f = s.open(parents.covered[0], false);
    try {
      const review = await f.prepare('PAUSED');
      assert.equal(review.success, true, short(review));
      const done = await f.execute(review, false);
      assert.equal(done.success, true, short(done));
      assert.equal(f.writes(), 1);
    } finally {
      f.close();
    }
  });
  // Pins of what the owner has not decided (an open question), so that a later change of them is deliberate: a child created PAUSED under parents the
  // review reads ACTIVE, or could not read, is judged by the generic rule as it was (the budget or bid it carries asks the flag), and it is not refused
  // as an ACTIVE child under an unread parent is.
  test(`${s.name}: created PAUSED under parents the review reads ACTIVE or could not read it keeps the generic answer, and is never refused (pin)`, async () => {
    for (const reading of [parents.serving, ...parents.unread]) {
      const f = s.open(reading),
        where = JSON.stringify(reading);
      try {
        const review = await f.prepare('PAUSED');
        assert.equal(review.success, true, where + ' ' + short(review));
        assert.equal(review.data.execute_requirements.spend_change_confirmed, s.asks, where);
        assert.equal(review.data.effect, s.asks ? 'spend_affecting' : 'config_write', where);
        if (s.asks) assertRefused(await f.execute(review, false), 'SPEND_CONFIRMATION_REQUIRED', {writes: f.writes});
      } finally {
        f.close();
      }
    }
  });
}

// ---- The same rule on the plan and the states the review read (no network), every level of the three providers -----------------------------
const plan = (gateway, path, body, method = 'POST') => ({
  gateway,
  action: 'x',
  method,
  path,
  query: {},
  body,
  headers: {},
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  accountId: '1234567890123',
  evidence: '',
  warnings: [],
});
const withStatus = (field, status) => (status === undefined ? {} : {[field]: status});
const redditRow = (id, status, extra = {}) => ({data: {id, configured_status: status, ...extra}});
// `states(...reading)` is the review's state for a reading: the campaign's status for a level under a campaign, the ad squad, ad set or ad group's
// and the campaign's for an ad. `covered`, `serving` and `unread` list the readings of each kind.
const campaignLevel = {
  covered: [['PAUSED']],
  serving: [['ACTIVE']],
  unread: [['ARCHIVED'], [undefined]],
};
const adLevel = {
  covered: [
    ['PAUSED', 'ACTIVE'],
    ['ACTIVE', 'PAUSED'],
    ['PAUSED', 'PAUSED'],
    ['PAUSED', undefined],
  ],
  serving: [['ACTIVE', 'ACTIVE']],
  unread: [
    ['ACTIVE', undefined],
    ['ACTIVE', 'ARCHIVED'],
    [undefined, 'ACTIVE'],
    ['ARCHIVED', 'ACTIVE'],
  ],
};
// `create(status, extra)` is the child create with its own status and, for a level whose create holds a budget or bid, `spend`: the fields that name a spend
// (r25-live63-fixes: a create PAUSED carries them too). `asks` is whether the flag is asked of such a create when nothing covers it (Reddit asks it of every one).
const units = [
  {
    name: 'snapchat ad squad',
    gateway: 'snapchat_native_action',
    ...campaignLevel,
    spend: {daily_budget_micro: 20000000},
    asks: true,
    create: (status, extra = {}) =>
      plan('snapchat_native_action', '/v1/campaigns/camp-1/adsquads', {
        adsquads: [{campaign_id: 'camp-1', status, ...extra}],
      }),
    states: campaign => [{campaigns: [{campaign: {id: 'camp-1', ...withStatus('status', campaign)}}]}],
  },
  {
    name: 'snapchat ad',
    gateway: 'snapchat_native_action',
    ...adLevel,
    spend: {},
    asks: false,
    create: (status, extra = {}) =>
      plan('snapchat_native_action', '/v1/adsquads/sq-1/ads', {ads: [{status, ad_squad_id: 'sq-1', ...extra}]}),
    states: (child, campaign) => [
      {adsquads: [{adsquad: {id: 'sq-1', campaign_id: 'camp-1', ...withStatus('status', child)}}]},
      {campaigns: [{campaign: {id: 'camp-1', ...withStatus('status', campaign)}}]},
    ],
  },
  {
    name: 'meta ad set',
    gateway: 'meta_native_action',
    ...campaignLevel,
    spend: {daily_budget: 2000},
    asks: true,
    create: (status, extra = {}) =>
      plan('meta_native_action', '/v25.0/act_1234567890123/adsets', {status, campaign_id: '77', ...extra}),
    states: campaign => [{id: '77', ...withStatus('status', campaign)}],
  },
  {
    name: 'meta ad',
    gateway: 'meta_native_action',
    ...adLevel,
    spend: {},
    asks: false,
    create: (status, extra = {}) =>
      plan('meta_native_action', '/v25.0/act_1234567890123/ads', {status, adset_id: '88', ...extra}),
    states: (child, campaign) => [
      {id: '88', campaign_id: '77', ...withStatus('status', child)},
      {id: '77', ...withStatus('status', campaign)},
    ],
  },
  {
    name: 'reddit ad group',
    gateway: 'reddit_native_action',
    ...campaignLevel,
    spend: {bid_value: 1000000},
    asks: true,
    create: (status, extra = {}) =>
      plan('reddit_native_action', '/api/v3/ad_accounts/1234567890123/ad_groups', {
        data: {name: 'G', configured_status: status, campaign_id: 'c1', conversion_pixel_id: 'px1', ...extra},
      }),
    states: campaign => [redditRow('c1', campaign)],
  },
  {
    name: 'reddit ad',
    gateway: 'reddit_native_action',
    ...adLevel,
    spend: {},
    asks: true,
    create: (status, extra = {}) =>
      plan('reddit_native_action', '/api/v3/ad_accounts/1234567890123/ads', {
        data: {name: 'A', configured_status: status, ad_group_id: 'g1', post_id: 't3_1', ...extra},
      }),
    states: (child, campaign) => [redditRow('g1', child, {campaign_id: 'c1'}), redditRow('c1', campaign)],
  },
];
for (const u of units)
  test(`${u.name}: the cover is answered for a parent read PAUSED only, and the flag is asked in every other case`, () => {
    const create = u.create('ACTIVE'),
      hook = providerHooks(u.gateway).writes;
    for (const reading of u.covered) {
      const state = u.states(...reading),
        where = JSON.stringify(reading);
      assert.equal(hook.pausedChildCreation(create, state), true, where);
      assert.equal(spendConfirmationError(create, state), undefined, where);
      assert.equal(effectClass(create, state), 'config_write', where);
      validatePausedParents(create, state);
    }
    for (const reading of u.serving) {
      const state = u.states(...reading),
        where = JSON.stringify(reading);
      assert.equal(hook.pausedChildCreation(create, state), false, where);
      assert.equal(spendConfirmationError(create, state)?.code, 'SPEND_CONFIRMATION_REQUIRED', where);
      assert.equal(effectClass(create, state), 'spend_affecting', where);
      validatePausedParents(create, state);
    }
    for (const reading of u.unread) {
      const state = u.states(...reading),
        where = JSON.stringify(reading);
      assert.equal(hook.pausedChildCreation(create, state), false, where);
      assert.throws(
        () => validatePausedParents(create, state),
        e => e.code === 'PARENT_SERVING' && e.details.parent_unread === true,
        where,
      );
    }
    // No state (inspect, a bare plan) asks, as it always did, whatever the parents are.
    assert.equal(spendConfirmationError(create)?.code, 'SPEND_CONFIRMATION_REQUIRED');
    assert.equal(effectClass(create), 'spend_affecting');
    // The update of an existing entity is no cover (an open owner question, pinned). That a child which starts PAUSED is no cover was this test's too, until
    // r25-live63-fixes (gate 63, 2026-12-08): the owner's rule of 2026-11-19 has no condition on the child's own status; the next test holds the new answer.
    const paused = u.states(...u.covered[0]);
    assert.equal(hook.pausedChildCreation({...create, method: 'PUT'}, paused), false);
  });
// r25-live63-fixes (item 1): a child created PAUSED under a parent the review reads PAUSED can start no spend either, so it asks no flag, whatever budget or bid it
// carries. Under any other reading it is judged by the generic rule as it was (pinned: an open owner question), and it is never refused.
for (const u of units)
  test(`${u.name}: a child created PAUSED is covered by a parent read PAUSED too, and judged as it was under any other reading`, () => {
    const create = u.create('PAUSED', u.spend),
      hook = providerHooks(u.gateway).writes;
    for (const reading of u.covered) {
      const state = u.states(...reading),
        where = JSON.stringify(reading);
      assert.equal(hook.pausedChildCreation(create, state), true, where);
      assert.equal(spendConfirmationError(create, state), undefined, where);
      assert.equal(effectClass(create, state), 'config_write', where);
      validatePausedParents(create, state);
    }
    for (const reading of [...u.serving, ...u.unread]) {
      const state = u.states(...reading),
        where = JSON.stringify(reading);
      assert.equal(hook.pausedChildCreation(create, state), false, where);
      assert.equal(
        spendConfirmationError(create, state)?.code,
        u.asks ? 'SPEND_CONFIRMATION_REQUIRED' : undefined,
        where,
      );
      assert.equal(effectClass(create, state), u.asks ? 'spend_affecting' : 'config_write', where);
      // Only an ACTIVE child is refused under a parent the review could not read; a paused one is not.
      validatePausedParents(create, state);
    }
    // No state (inspect, a bare plan) asks as it always did: the cover is the review's.
    assert.equal(spendConfirmationError(create)?.code, u.asks ? 'SPEND_CONFIRMATION_REQUIRED' : undefined);
    assert.equal(effectClass(create), u.asks ? 'spend_affecting' : 'config_write');
    // The update of an existing object is no cover (pinned).
    assert.equal(hook.pausedChildCreation({...create, method: 'PUT'}, u.states(...u.covered[0])), false);
  });
test('a campaign created ACTIVE has no parent to cover it: no provider answers the cover for it, and it still asks', () => {
  const campaigns = [
    [
      'snapchat',
      plan('snapchat_native_action', '/v1/adaccounts/1234567890123/campaigns', {campaigns: [{status: 'ACTIVE'}]}),
    ],
    ['meta', plan('meta_native_action', '/v25.0/act_1234567890123/campaigns', {name: 'C', status: 'ACTIVE'})],
    [
      'reddit',
      plan('reddit_native_action', '/api/v3/ad_accounts/1234567890123/campaigns', {
        data: {name: 'C', configured_status: 'ACTIVE'},
      }),
    ],
  ];
  for (const [name, create] of campaigns) {
    assert.equal(providerHooks(create.gateway).writes.pausedChildCreation(create, []), false, name);
    assert.equal(spendConfirmationError(create, [])?.code, 'SPEND_CONFIRMATION_REQUIRED', name);
  }
});
