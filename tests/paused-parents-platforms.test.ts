import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/store.js';
import {saveSpendPolicy} from '../src/spend-policy.js';
import {Registry} from '../src/catalog.js';
import {MirrorService} from '../src/service.js';
import {NativeTransport} from '../src/transport.js';
import type {Actor, JsonObject} from '../src/types.js';

/**
 * The owner's decision 2 (2026-09-29): Google's rule that a paused parent covers its new children (item 6) now holds
 * on Snapchat, Meta and TikTok, whose child creates already read the parent in the review. An ad squad, ad set or ad
 * group may start active under a campaign the review reads as paused, and an ad under a paused ad squad, ad set or
 * ad group. Under a serving parent it still starts paused (PARENT_SERVING). Campaigns always start paused.
 * R2.5 M4 (r25-m4-smartops, Q1, owner 2026-11-15): on TikTok a child may start ENABLE under a serving parent too, with the spend flag.
 */
const actor: Actor = {tenantId: 'paused-parents', userId: 'operator', role: 'operator'},
  admin: Actor = {...actor, role: 'admin'};
type Platform = 'snapchat' | 'meta' | 'tiktok';
function fixture(platform: Platform) {
  const store = new Store(':memory:', Buffer.alloc(32, 57).toString('base64')),
    gateway = platform + '_native_action',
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
  store.putConnection(admin, connection, {accessToken: 'synthetic'});
  // r25-approval-modes: this test is about the spending gate; the default is never.
  saveSpendPolicy(store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
  // Parents observed in the account before, as an agent's earlier reads would have recorded them.
  for (const r of ['300', '200', 'campaigns/300', 'adsquads/200', 'creatives/creative-1'])
    store.rememberResource(connection, '123', r);
  const off = platform === 'tiktok' ? 'DISABLE' : 'PAUSED',
    parents = {campaign: off, child: off},
    writes: JsonObject[] = [];
  const snap = (kind: string, row: JsonObject) =>
    Response.json({
      request_status: 'SUCCESS',
      [kind]: [{sub_request_status: 'SUCCESS', [kind === 'adsquads' ? 'adsquad' : kind.slice(0, -1)]: row}],
    });
  const tiktok = (data: JsonObject) => Response.json({code: 0, message: 'OK', request_id: 'r', data});
  const transport = new NativeTransport(
    async (raw, init = {}) => {
      const url = new URL(String(raw)),
        path = url.pathname.replace('/open_api', ''),
        method = init.method ?? 'GET',
        // Meta sends a form body, the other platforms JSON.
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
        // r25-active-campaigns: the account a campaign create reads, and the create's own answer.
        if (method === 'GET' && path === '/v1/adaccounts/123')
          return snap('adaccounts', {id: '123', name: 'Account', currency: 'USD', status: 'ACTIVE'});
        if (method === 'POST' && path === '/v1/adaccounts/123/campaigns')
          return snap('campaigns', {...body.campaigns[0], id: '301', ad_account_id: '123'});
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
      if (platform === 'tiktok') {
        if (method === 'GET' && path === '/v1.3/advertiser/info/')
          return tiktok({
            list: [{advertiser_id: '123', currency: 'USD', timezone: 'Etc/GMT', status: 'STATUS_ENABLE'}],
          });
        if (method === 'GET' && path === '/v1.3/campaign/get/')
          return tiktok({
            list: [{campaign_id: '300', advertiser_id: '123', operation_status: parents.campaign}],
            page_info: {page: 1, page_size: 100, total_number: 1, total_page: 1},
          });
        if (method === 'GET' && path === '/v1.3/adgroup/get/')
          return tiktok({
            list: [{adgroup_id: '200', campaign_id: '300', advertiser_id: '123', operation_status: parents.child}],
            page_info: {page: 1, page_size: 100, total_number: 1, total_page: 1},
          });
        if (method === 'POST' && path === '/v1.3/campaign/create/') return tiktok({campaign_id: '301'});
        if (method === 'POST') return tiktok({adgroup_id: '901', ad_ids: ['902']});
      }
      throw new Error('Unexpected ' + platform + ' request ' + method + ' ' + path);
    },
    undefined,
    undefined,
    undefined,
    10000,
  );
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const call = (tool: string, input: JsonObject) => service.call(tool, input, actor) as Promise<JsonObject>;
  const prepare = (action: string, payload: JsonObject, path_params?: JsonObject) =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: 'login',
      arguments: {action, account_id: '123', payload, ...(path_params ? {path_params} : {})},
    });
  const execute = (review: JsonObject, spendFlag = true) =>
    call('amcp_write', {
      action: 'execute',
      review_id: review.data.review_id,
      confirmed: true,
      ...(spendFlag ? {spend_change_confirmed: true} : {}),
    });
  return {store, parents, writes, prepare, execute};
}
// One child create per level and platform, with its status field set by `on`.
const children: Record<
  Platform,
  {
    level: string;
    parent: 'campaign' | 'child';
    on: string;
    off: string;
    request: (s: string) => [string, JsonObject, JsonObject?];
  }[]
> = {
  snapchat: [
    {
      level: 'ad squad',
      parent: 'campaign',
      on: 'ACTIVE',
      off: 'PAUSED',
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
              billing_event: 'IMPRESSION',
              bid_strategy: 'AUTO_BID',
              daily_budget_micro: 20000000,
              optimization_goal: 'SWIPES',
            },
          ],
        },
        {campaign_id: '300'},
      ],
    },
    {
      level: 'ad',
      parent: 'child',
      on: 'ACTIVE',
      off: 'PAUSED',
      request: status => [
        'snapchat_ad_create',
        {ads: [{ad_squad_id: '200', name: 'Ad', type: 'SNAP_AD', creative_id: 'creative-1', status}]},
        {ad_squad_id: '200'},
      ],
    },
  ],
  meta: [
    {
      level: 'ad set',
      parent: 'campaign',
      on: 'ACTIVE',
      off: 'PAUSED',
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
    },
    {
      level: 'ad',
      parent: 'child',
      on: 'ACTIVE',
      off: 'PAUSED',
      request: status => ['meta_ad_create', {name: 'Ad', adset_id: '200', creative: {creative_id: '555'}, status}],
    },
  ],
  tiktok: [
    {
      level: 'ad group',
      parent: 'campaign',
      on: 'ENABLE',
      off: 'DISABLE',
      request: status => [
        'tiktok_adgroup_create',
        {
          advertiser_id: '123',
          campaign_id: '300',
          adgroup_name: 'Ad group',
          promotion_type: 'WEBSITE',
          placement_type: 'PLACEMENT_TYPE_AUTOMATIC',
          location_ids: ['6252001'],
          budget_mode: 'BUDGET_MODE_DAY',
          budget: 50,
          schedule_type: 'SCHEDULE_FROM_NOW',
          schedule_start_time: '2026-10-01 00:00:00',
          optimization_goal: 'CLICK',
          billing_event: 'CPC',
          bid_type: 'BID_TYPE_NO_BID',
          operation_status: status,
        },
      ],
    },
    {
      level: 'ad',
      parent: 'child',
      on: 'ENABLE',
      off: 'DISABLE',
      request: status => [
        'tiktok_ad_create',
        {
          advertiser_id: '123',
          adgroup_id: '200',
          creatives: [
            {
              ad_name: 'Ad',
              ad_format: 'SINGLE_IMAGE',
              image_ids: ['img-1'],
              ad_text: 'Synthetic',
              call_to_action: 'LEARN_MORE',
              landing_page_url: 'https://example.test/',
              identity_type: 'CUSTOMIZED_USER',
              identity_id: '7777',
              operation_status: status,
            },
          ],
        },
      ],
    },
  ],
};
const paused: Record<Platform, string> = {snapchat: 'PAUSED', meta: 'PAUSED', tiktok: 'DISABLE'},
  serving: Record<Platform, string> = {snapchat: 'ACTIVE', meta: 'ACTIVE', tiktok: 'ENABLE'};

// R2.5 M4, package r25-m4-smartops (Q1, owner 2026-11-15; the lead's design (b) of L5): TikTok's levels confirm a serving parent, so under
// serving parents a TikTok child prepares and asks for spend_change_confirmed instead of being refused (tests/tiktok-serving-parent-children
// .test.mjs has the matrix). r25-snap-shapes (owner 2026-12-02): Snapchat and Meta follow, so every platform's row now prepares under serving parents and asks for the flag.
const servingRule = (_platform: Platform) => 'and under a serving one only with spend_change_confirmed';
for (const platform of ['snapchat', 'meta', 'tiktok'] as const)
  for (const c of children[platform])
    test(`${platform}: a new ${c.level} may start ${c.on} under a paused parent, ${servingRule(platform)}`, async () => {
      const f = fixture(platform);
      try {
        f.parents[c.parent] = paused[platform];
        const covered = await f.prepare(...c.request(c.on));
        assert.equal(covered.success, true, JSON.stringify(covered).slice(0, 900));
        assert.equal(f.writes.length, 0);
        f.parents.campaign = f.parents.child = serving[platform];
        const refused = await f.prepare(...c.request(c.on));
        assert.equal(refused.success, true, JSON.stringify(refused).slice(0, 900));
        assert.equal(refused.data.execute_requirements.spend_change_confirmed, true);
        // Starting paused is always accepted.
        const off = await f.prepare(...c.request(c.off));
        assert.equal(off.success, true, JSON.stringify(off).slice(0, 900));
        assert.equal(f.writes.length, 0);
      } finally {
        f.store.close();
      }
    });

test('snapchat: an ad squad reviewed under a paused campaign is not sent once the campaign serves', async () => {
  const f = fixture('snapchat');
  try {
    const review = await f.prepare(...children.snapchat[0]!.request('ACTIVE'));
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 900));
    f.parents.campaign = 'ACTIVE';
    const stopped = await f.execute(review);
    assert.equal(stopped.success, false);
    assert.match(stopped.error.code, /STATE_CHANGED|PARENT_SERVING/);
    assert.equal(f.writes.length, 0);
    f.parents.campaign = 'PAUSED';
    const fresh = await f.prepare(...children.snapchat[0]!.request('ACTIVE'));
    const done = await f.execute(fresh);
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 900));
    assert.equal(f.writes.length, 1);
    assert.equal((f.writes[0]!.body as JsonObject).adsquads[0].status, 'ACTIVE');
  } finally {
    f.store.close();
  }
});

// r25-active-campaigns (owner 2026-12-02, "Yes every platform, specially on X because ads cant launch paused only active"): this was
// 'campaigns still start paused on every platform', which expected PAUSED_CREATION_REQUIRED for an ACTIVE campaign. Declared change: a campaign
// may start ACTIVE on Snapchat, Meta and TikTok. The shape accepts it, the review discloses that it can serve and needs the flag, and the gates
// of every ACTIVE create hold: no flag, no send; allow_activation off, no send even with the flag; a budget over the cap, no send.
const activeCampaigns = (budget?: number) =>
  [
    [
      'snapchat',
      'snapchat_campaign_create',
      {
        campaigns: [
          {
            name: 'C',
            ad_account_id: '123',
            status: 'ACTIVE',
            ...(budget ? {daily_budget_micro: budget * 1000000} : {}),
          },
        ],
      },
    ],
    [
      'meta',
      'meta_campaign_create',
      {
        name: 'C',
        objective: 'OUTCOME_TRAFFIC',
        status: 'ACTIVE',
        special_ad_categories: [],
        // r25-active-campaigns (owner 2026-12-02): a campaign budget (Advantage campaign budget), in the account's minor unit, so the cap has
        // an amount to refuse; without a budget the campaign names none.
        ...(budget ? {daily_budget: budget * 100} : {is_adset_budget_sharing_enabled: false}),
      },
    ],
    [
      'tiktok',
      'tiktok_campaign_create',
      {
        advertiser_id: '123',
        campaign_name: 'C',
        objective_type: 'TRAFFIC',
        budget_mode: budget ? 'BUDGET_MODE_DAY' : 'BUDGET_MODE_INFINITE',
        ...(budget ? {budget} : {}),
        operation_status: 'ENABLE',
      },
    ],
  ] as const;
test('a campaign may start ACTIVE on every platform: it prepares, says it can serve and needs the spend flag', async () => {
  for (const [platform, action, payload] of activeCampaigns()) {
    const f = fixture(platform);
    try {
      policy(f, true);
      const r = await f.prepare(action, payload as JsonObject);
      assert.equal(r.success, true, platform + ' ' + JSON.stringify(r).slice(0, 600));
      assert.equal(r.data.execute_requirements.spend_change_confirmed, true, platform);
      assert.equal(
        r.data.creative_impact?.may_affect_serving,
        true,
        platform + ' ' + JSON.stringify(r.data).slice(0, 600),
      );
      // Without the flag nothing is sent; with allow_activation off nothing is sent even with it.
      const refused = await f.execute(r, false);
      assert.equal(
        refused.error?.code,
        'SPEND_CONFIRMATION_REQUIRED',
        platform + ' ' + JSON.stringify(refused).slice(0, 400),
      );
      assert.equal(f.writes.length, 0, platform);
    } finally {
      f.store.close();
    }
  }
});
test('a campaign created ACTIVE is refused with the flag when the owner forbids activation', async () => {
  for (const [platform, action, payload] of activeCampaigns()) {
    const f = fixture(platform);
    try {
      policy(f, false);
      const r = await f.prepare(action, payload as JsonObject);
      const refused = r.success ? await f.execute(r, true) : r;
      assert.equal(
        refused.error?.code,
        'POLICY_ACTIVATION_FORBIDDEN',
        platform + ' ' + JSON.stringify(refused).slice(0, 400),
      );
      assert.equal(f.writes.length, 0, platform);
    } finally {
      f.store.close();
    }
  }
});
test('a campaign created ACTIVE over the owner budget cap is refused and nothing is sent', async () => {
  for (const [platform, action, payload] of activeCampaigns(500)) {
    const f = fixture(platform);
    try {
      saveSpendPolicy(f.store, admin, {
        scope: 'workspace',
        confirmed: true,
        policy: {ask_mode: 'spending', allow_activation: true, enforcement: 'block', max_budget_native: 100},
      });
      const r = await f.prepare(action, payload as JsonObject);
      const refused = r.success ? await f.execute(r, true) : r;
      assert.equal(refused.error?.code, 'POLICY_BUDGET_LIMIT', platform + ' ' + JSON.stringify(refused).slice(0, 400));
      assert.equal(f.writes.length, 0, platform);
    } finally {
      f.store.close();
    }
  }
});
test('a campaign created ACTIVE is checked again at execute: a switch or cap set after prepare refuses it, and with the flag it is sent once', async () => {
  for (const [platform, action, payload] of activeCampaigns(500)) {
    const f = fixture(platform);
    try {
      policy(f, true);
      const r = await f.prepare(action, payload as JsonObject);
      assert.equal(r.success, true, platform + ' ' + JSON.stringify(r).slice(0, 500));
      policy(f, false);
      const off = await f.execute(r, true);
      assert.equal(off.error?.code, 'POLICY_ACTIVATION_FORBIDDEN', platform + ' ' + JSON.stringify(off).slice(0, 400));
      saveSpendPolicy(f.store, admin, {
        scope: 'workspace',
        confirmed: true,
        policy: {ask_mode: 'spending', allow_activation: true, enforcement: 'block', max_budget_native: 1},
      });
      const capped = await f.execute(r, true);
      assert.equal(capped.error?.code, 'POLICY_BUDGET_LIMIT', platform + ' ' + JSON.stringify(capped).slice(0, 400));
      assert.equal(f.writes.length, 0, platform);
      // Both lifted, with the flag: sent once (every platform's create is mocked).
      policy(f, true);
      const sent = await f.execute(r, true);
      assert.equal(sent.success, true, platform + ' ' + JSON.stringify(sent).slice(0, 500));
      assert.equal(f.writes.length, 1, platform);
    } finally {
      f.store.close();
    }
  }
});
test('a campaign with a status that is neither paused nor active is still refused', async () => {
  const f = fixture('meta');
  try {
    const r = await f.prepare('meta_campaign_create', {
      name: 'C',
      objective: 'OUTCOME_TRAFFIC',
      status: 'ARCHIVED',
      special_ad_categories: [],
      is_adset_budget_sharing_enabled: false,
    });
    assert.equal(r.error?.code, 'PAUSED_CREATION_REQUIRED', JSON.stringify(r).slice(0, 600));
  } finally {
    f.store.close();
  }
});

for (const platform of ['snapchat', 'meta', 'tiktok'] as const)
  test(`${platform}: an active ad under a serving parent is covered by a paused campaign, which the review reads, and asks for the spend flag under a serving one`, async () => {
    const f = fixture(platform),
      ad = children[platform].find(c => c.level === 'ad')!;
    try {
      f.parents.child = serving[platform];
      f.parents.campaign = paused[platform];
      const covered = await f.prepare(...ad.request(ad.on));
      assert.equal(covered.success, true, JSON.stringify(covered).slice(0, 900));
      const reads = covered.data.state_reads.map((r: JsonObject) => r.path);
      assert.ok(
        reads.some((p: string) => /\/(campaigns\/300|v26\.0\/300|campaign\/get\/)$/.test(p)),
        JSON.stringify(reads),
      );
      // A paused ad reads no campaign.
      const plain = await f.prepare(...ad.request(ad.off));
      assert.equal(
        plain.data.state_reads.some((r: JsonObject) => /\/(campaigns\/300|v26\.0\/300|campaign\/get\/)$/.test(r.path)),
        false,
      );
      f.parents.campaign = serving[platform];
      const refused = await f.prepare(...ad.request(ad.on));
      // R2.5 M4 (r25-m4-smartops, Q1), extended by r25-snap-shapes (owner 2026-12-02) to Snapchat and Meta: under a serving parent and campaign an ad asks for the spend flag instead.
      assert.equal(refused.success, true, JSON.stringify(refused).slice(0, 900));
      assert.equal(refused.data.execute_requirements.spend_change_confirmed, true);
      assert.equal(f.writes.length, 0);
    } finally {
      f.store.close();
    }
  });

// r25-snap-shapes (owner 2026-12-02), the safety floor of an ACTIVE child under a serving parent: no spend flag, no send; the owner's allow_activation
// switch off, no send even with the flag; with both, one send. Meta here; Reddit and X in tests/active-creates.test.mjs.
const policy = (f: ReturnType<typeof fixture>, allow: boolean) =>
  saveSpendPolicy(f.store, admin, {
    scope: 'workspace',
    confirmed: true,
    policy: {ask_mode: 'spending', allow_activation: allow},
  });
const metaAdSet = () => children.meta.find(c => c.level === 'ad set')!;
test('meta: an ACTIVE ad set under an ACTIVE campaign is not sent without spend_change_confirmed', async () => {
  const f = fixture('meta');
  try {
    policy(f, true);
    f.parents.campaign = 'ACTIVE';
    const prepared = await f.prepare(...metaAdSet().request('ACTIVE'));
    assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 900));
    const refused = await f.execute(prepared, false);
    assert.equal(refused.error?.code, 'SPEND_CONFIRMATION_REQUIRED', JSON.stringify(refused).slice(0, 600));
    assert.equal(f.writes.length, 0);
    // With the flag and activation allowed, it is sent once.
    const sent = await f.execute(prepared);
    assert.equal(sent.success, true, JSON.stringify(sent).slice(0, 900));
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});
test('meta: with allow_activation off an ACTIVE ad set under an ACTIVE campaign is refused even with the flag', async () => {
  const f = fixture('meta');
  try {
    policy(f, false);
    f.parents.campaign = 'ACTIVE';
    const prepared = await f.prepare(...metaAdSet().request('ACTIVE'));
    const refused = prepared.success ? await f.execute(prepared) : prepared;
    assert.equal(refused.error?.code, 'POLICY_ACTIVATION_FORBIDDEN', JSON.stringify(refused).slice(0, 600));
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
