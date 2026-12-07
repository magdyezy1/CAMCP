import test from 'node:test';
import assert from 'node:assert/strict';
import type {JsonObject} from '../src/types.js';
import {Registry} from '../src/catalog.js';
import {Store} from '../src/store.js';
import {MirrorService} from '../src/service.js';
import {NativeTransport} from '../src/transport.js';
import {redditOwnedFor} from '../src/reddit-adapter.js';
import {providerHooks} from '../src/provider-hooks.js';
import {assertRefused} from './helpers/assert-refused.js';
import {SNAP, actor, admin, campaignStep, fixture, gateway} from './snapchat-plan-fixture.js';

/**
 * r25-snap-ownership (lead decisions (a), 2026-12-02; the owner's Snapchat session, where 19 executes were refused for ownership).
 * Step A: a state read of an entity this login already owns keeps that ownership fresh, on the nested update family's reader too, so what a
 * prepare reads is still owned when its review executes. Step C: campaigns, ad squads and ads keep ownership for 6 h (as Meta's do);
 * creatives, media, pixels, lead forms and segments keep 5 minutes. Friction 5: an execute refused for ownership says nothing was sent.
 */
const HOUR = 60 * 60 * 1000;
const rows: Record<string, JsonObject> = {
  campaigns: {
    id: 'camp-1',
    ad_account_id: 'acct1',
    name: 'Campaign',
    status: 'ACTIVE',
    buy_model: 'AUCTION',
    pacing_level: 'AD_SQUAD',
  },
  adsquads: {
    id: 'sq-1',
    campaign_id: 'camp-1',
    name: 'Squad',
    status: 'ACTIVE',
    type: 'SNAP_ADS',
    billing_event: 'IMPRESSION',
    optimization_goal: 'IMPRESSIONS',
    bid_strategy: 'LOWEST_COST_WITH_MAX_BID',
    bid_micro: 1000000,
    daily_budget_micro: 100000000,
    targeting: {geos: [{country_code: 'sa'}]},
  },
  ads: {
    id: 'ad-1',
    ad_squad_id: 'sq-1',
    creative_id: 'creative-1',
    name: 'Ad',
    status: 'PAUSED',
    type: 'REMOTE_WEBPAGE',
  },
  creatives: {id: 'creative-1', ad_account_id: 'acct1', name: 'Creative', type: 'WEB_VIEW'},
};
const wrapped = (kind: string, list: JsonObject[]) =>
  Response.json({
    request_status: 'SUCCESS',
    paging: {},
    [kind]: list.map(r => ({sub_request_status: 'SUCCESS', [kind === 'adsquads' ? 'adsquad' : kind.slice(0, -1)]: r})),
  });
const keys = ['adsquads/sq-1', 'campaigns/camp-1', 'ads/ad-1', 'creatives/creative-1'];
/** The synthetic account: its lists, its single reads and the one ad PATCH. `gone` names the entities it no longer holds. */
function account(gone = new Set<string>()) {
  const patches: string[] = [];
  const f = fixture({
    readSquad: (s, url) =>
      url.searchParams.get('return_placement_v2') === 'true' ? {...s, placement_v2: {config: 'AUTOMATIC'}} : s,
    routes: (method, path, _url, body) => {
      const list = /^\/v1\/adaccounts\/acct1\/(campaigns|adsquads|ads|creatives)$/.exec(path);
      if (method === 'GET' && list)
        return wrapped(
          list[1]!,
          [rows[list[1]!]!].filter(r => !gone.has(list[1] + '/' + r.id)),
        );
      const one = /^\/v1\/(ads|creatives)\/([\w-]+)$/.exec(path);
      if (method === 'GET' && one)
        return rows[one[1]!]!.id === one[2] && !gone.has(one[1] + '/' + one[2])
          ? wrapped(one[1]!, [rows[one[1]!]!])
          : Response.json({request_status: 'ERROR', debug_message: 'Not found'}, {status: 404});
      if (method === 'PATCH' && path === '/v1/adsquads/sq-1/ads/ad-1') {
        patches.push(body ?? '');
        return wrapped('ads', [{...rows.ads!, name: 'Renamed'}]);
      }
      return undefined;
    },
  });
  f.campaigns.set('camp-1', rows.campaigns!);
  f.squads.set('sq-1', rows.adsquads!);
  return {...f, patches};
}
type Account = ReturnType<typeof account>;
const login = (f: Account) => f.store.resolveConnection(actor, gateway, 'acct1', SNAP);
/** What the account's own login observed, with the store's default five minutes (what a lapsed-then-listed ID had before step C). */
const seed = (f: Account, which: string[] = keys) => which.forEach(r => f.store.rememberResource(login(f), 'acct1', r));
const prepare = (f: Account, action: string, extra: JsonObject) =>
  f.call('amcp_write', {
    action: 'prepare',
    gateway,
    connection_id: SNAP,
    arguments: {action, account_id: 'acct1', ...extra},
  });
const adRename = (f: Account, ad = 'ad-1') =>
  prepare(f, 'snapchat_ad_patch', {
    path_params: {ad_squad_id: 'sq-1', ad_id: ad},
    payload: [{op: 'replace', path: '/name', value: 'Renamed'}],
  });
const squadRename = (f: Account) =>
  prepare(f, 'snapchat_adsquad_patch', {
    path_params: {campaign_id: 'camp-1', ad_squad_id: 'sq-1'},
    payload: [{op: 'replace', path: '/name', value: 'Renamed'}],
  });
const execute = (f: Account, p: JsonObject) =>
  f.call('amcp_write', {
    action: 'execute',
    review_id: p.data.review_id,
    idempotency_key: p.data.idempotency_key,
    confirmed: true,
    spend_change_confirmed: true,
  });
const list = (f: Account, action: string) => f.call(gateway, {action, connection_id: SNAP, account_id: 'acct1'});
const expiry = (f: Account, resource: string): number =>
  (
    f.store.db.prepare('SELECT expires_at FROM resource_ownership WHERE resource=?').get(resource) as {
      expires_at: number;
    }
  ).expires_at - Date.now();
/** Moves the clock forward for one test; the review window and the ownership lives are measured on it. */
function clock() {
  const real = Date.now;
  let skew = 0;
  Date.now = () => real() + skew;
  return {advance: (ms: number) => (skew += ms), restore: () => (Date.now = real)};
}

test('step A: ownership a prepare read is still alive when its review executes more than five minutes after it was learned', async () => {
  const f = account(),
    t = clock();
  try {
    seed(f); // learned now, with the five minutes a listing gave before step C
    t.advance(4 * 60 * 1000);
    const ad = await adRename(f),
      squad = await squadRename(f);
    assert.equal(ad.success, true, JSON.stringify(ad).slice(0, 800));
    assert.equal(squad.success, true, JSON.stringify(squad).slice(0, 800));
    t.advance(4 * 60 * 1000); // eight minutes after the listing, four after the prepare: inside the review window
    const before = f.requests.length;
    const done = await execute(f, ad);
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 800));
    assert.equal(f.patches.length, 1);
    assert.equal(done.meta?.ownership_refreshed, undefined, 'no list call renewed anything');
    assert.deepEqual(
      f.requests.slice(before).filter(q => q.includes('/adaccounts/acct1/')),
      [],
      'no account list is read at execute',
    );
  } finally {
    t.restore();
    f.close();
  }
});

// Negative tests: a state read learns nothing new. Each path below was not owned before, so the prepare is refused and no request names the ID.
for (const [name, arrange, ad] of [
  ['an ad nobody listed', () => {}, 'ad-1'],
  ['an ID of another account the provider would answer', () => {}, 'ad-foreign'],
  [
    'an ad listed by another login',
    (f: Account) => {
      f.store.putConnection(
        admin,
        {
          id: '22222222-2222-4222-8222-222222222222',
          tenantId: actor.tenantId,
          gateway,
          accounts: ['acct1'],
          writeAccounts: ['acct1'],
          enabled: true,
          label: 'Another login',
          scopes: ['snapchat-marketing-api'],
        },
        {accessToken: 'synthetic-other'},
      );
      f.store.rememberResource(
        f.store.resolveConnection(actor, gateway, 'acct1', '22222222-2222-4222-8222-222222222222'),
        'acct1',
        'ads/ad-1',
      );
    },
    'ad-1',
  ],
  ['an ad listed for another account', (f: Account) => f.store.rememberResource(login(f), 'acct2', 'ads/ad-1'), 'ad-1'],
] as const) {
  test('step A keeps the gate: ' + name + ' stays refused, nothing is sent and no request names it', async () => {
    const f = account();
    try {
      seed(
        f,
        keys.filter(k => k !== 'ads/ad-1'),
      );
      arrange(f);
      const r = await adRename(f, ad);
      assertRefused(r, 'RESOURCE_SCOPE_REQUIRED', {writes: () => f.writes.length + f.patches.length});
      assert.ok(!f.requests.some(q => q.includes(ad)), f.requests.join());
    } finally {
      f.close();
    }
  });
}

test('step C: campaigns, ad squads and ads listed by the account keep ownership 6 h; creatives keep five minutes', async () => {
  const f = account();
  try {
    for (const a of ['snapchat_campaign_list', 'snapchat_adsquad_list', 'snapchat_ad_list', 'snapchat_creative_list'])
      assert.equal((await list(f, a)).success, true, a);
    for (const k of ['campaigns/camp-1', 'adsquads/sq-1', 'ads/ad-1']) {
      assert.ok(expiry(f, k) > 6 * HOUR - 60000 && expiry(f, k) <= 6 * HOUR, k);
    }
    assert.ok(expiry(f, 'creatives/creative-1') <= 5 * 60 * 1000 + 1000, 'a creative can be shared');
  } finally {
    f.close();
  }
});

test('step C: a campaign AMCP created and verified keeps ownership 6 h', async () => {
  const f = fixture();
  try {
    const review = await f.call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: SNAP,
      arguments: {action: 'snapchat_campaign_create', account_id: 'acct1', payload: campaignStep().arguments!.payload},
    });
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 600));
    const done = await f.call('amcp_write', {
      action: 'execute',
      review_id: review.data.review_id,
      idempotency_key: review.data.idempotency_key,
      confirmed: true,
    });
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 600));
    const left =
      (f.store.db.prepare('SELECT expires_at FROM resource_ownership WHERE resource=?').get('campaigns/camp1')
        ?.expires_at as number) - Date.now();
    assert.ok(left > 6 * HOUR - 60000, String(left));
  } finally {
    f.close();
  }
});

test('step C: a deleted ad stays owned, yet the provider and the state check still stop the write', async () => {
  const gone = new Set<string>(),
    f = account(gone);
  try {
    assert.equal((await list(f, 'snapchat_ad_list')).success, true);
    seed(f, ['adsquads/sq-1', 'campaigns/camp-1']);
    gone.add('ads/ad-1');
    const r = await adRename(f);
    assert.equal(r.success, false, JSON.stringify(r).slice(0, 600));
    assert.notEqual(r.error.code, 'RESOURCE_SCOPE_REQUIRED', 'ownership held; the provider says it is gone');
    assert.equal(f.patches.length, 0);
    assert.equal(f.store.ownsResource(login(f), 'acct1', 'ads/ad-1'), true);
  } finally {
    f.close();
  }
});

test('friction 5: an execute refused for ownership says nothing was sent and names the review and the call that runs it again', async () => {
  const f = account();
  try {
    seed(f);
    const p = await adRename(f);
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    // r25-media-staging-2 (owner 2026-12-07): a single review's execute renews an observation that merely lapsed, like a group part (tests/review-window-group.test.mjs).
    // What this test pins is the refusal for an observation the login never made (no row), which is never renewed and sends nothing.
    f.store.db.prepare('DELETE FROM resource_ownership').run();
    const before = f.requests.length;
    const e = await execute(f, p);
    assertRefused(e, 'RESOURCE_SCOPE_REQUIRED', {writes: () => f.patches.length});
    assert.equal(e.error.details.submission, 'not_sent');
    assert.equal(e.error.details.review_id, p.data.review_id);
    assert.equal(e.error.details.review_executable_until, p.data.expires_at);
    assert.deepEqual(e.error.details.execute_call, {
      tool: 'amcp_write',
      arguments: {action: 'execute', review_id: p.data.review_id, idempotency_key: p.data.review_id},
    });
    assert.match(e.error.next_action, /^Nothing was sent\./);
    assert.match(e.error.next_action, /execute the same review again/);
    assert.deepEqual(f.requests.slice(before), [], 'AMCP neither renews nor retries an execute');
    // The same review runs once its ownership is read again.
    f.store.rememberResource(login(f), 'acct1', 'ads/ad-1');
    seed(f);
    assert.equal((await execute(f, p)).success, true);
  } finally {
    f.close();
  }
});

test('friction 5: a read or a prepare refused for ownership keeps its sentence and carries no review', async () => {
  const f = account();
  try {
    const r = await adRename(f);
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED', {writes: () => f.patches.length});
    assert.equal(r.error.details.review_id, undefined);
    assert.equal(r.error.details.submission, undefined);
    assert.doesNotMatch(r.error.next_action, /Nothing was sent/);
  } finally {
    f.close();
  }
});

// Reddit (the audit of every provider that records global-ID ownership): campaigns, ad groups and ads never move between ad accounts.
test('Reddit: the 6 h life is for campaigns, ad groups and ads only', () => {
  for (const k of ['campaigns', 'ad_groups', 'ads']) assert.equal(redditOwnedFor(k), 6 * HOUR, k);
  for (const k of ['profiles', 'saved_audiences', 'lead_gen_forms', 'funding_instruments', 'posts', 'structured_posts'])
    assert.equal(redditOwnedFor(k), undefined, k);
});

test('Reddit: a campaign listed by the account keeps ownership 6 h', async () => {
  const store = new Store(':memory:', Buffer.alloc(32, 12).toString('base64'));
  const who = {tenantId: 'reddit-own', userId: 'operator', role: 'admin'} as const;
  store.putConnection(
    who,
    {
      id: '00000000-0000-4000-8000-000000000002',
      tenantId: who.tenantId,
      gateway: 'reddit_native_action',
      accounts: ['a2_111'],
      enabled: true,
      label: 'test',
      scopes: ['adsread'],
      userAgent: 'server:amcp-mirror-test:0.1.0 (local mock)',
    },
    {accessToken: 'synthetic'},
  );
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(
      (async () =>
        new Response(
          JSON.stringify({data: [{id: '1234567890123', ad_account_id: 'a2_111'}], pagination: {}}),
        )) as typeof fetch,
      async () => {},
    ),
  );
  try {
    const r: any = await service.call(
      'reddit_native_action',
      {operation: 'reddit_campaign_ops', arguments: {action: 'LIST_CAMPAIGNS', account_id: 'a2_111'}},
      who,
    );
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 600));
    const row = store.db
      .prepare('SELECT expires_at FROM resource_ownership WHERE resource=?')
      .get('campaigns/1234567890123') as {expires_at: number};
    assert.ok(row.expires_at - Date.now() > 6 * HOUR - 60000);
  } finally {
    store.close();
  }
});

test('Reddit: profiles, saved audiences, lead forms and funding instruments listed by the account keep five minutes', () => {
  const store = new Store(':memory:', Buffer.alloc(32, 13).toString('base64'));
  const who = {tenantId: 'reddit-own2', userId: 'operator', role: 'admin'} as const;
  const connection = {
    id: '00000000-0000-4000-8000-000000000003',
    tenantId: who.tenantId,
    gateway: 'reddit_native_action',
    accounts: ['a2_111'],
    enabled: true,
    label: 'test',
    scopes: ['adsread'],
  };
  store.putConnection(who, connection, {accessToken: 'synthetic'});
  try {
    const observe = providerHooks('reddit_native_action')!.scope!.observe!;
    const kinds = ['campaigns', 'profiles', 'saved_audiences', 'lead_gen_forms', 'funding_instruments'];
    for (const kind of kinds)
      observe(
        {path: '/api/v3/ad_accounts/a2_111/' + kind} as never,
        connection as never,
        'a2_111',
        {data: [{id: kind + '_1234567890123', ad_account_id: 'a2_111'}]},
        store,
      );
    for (const kind of kinds) {
      const row = store.db
        .prepare('SELECT expires_at FROM resource_ownership WHERE resource=?')
        .get(kind + '/' + kind + '_1234567890123') as {expires_at: number};
      const left = row.expires_at - Date.now();
      if (kind === 'campaigns') assert.ok(left > 6 * HOUR - 60000, kind);
      else assert.ok(left <= 5 * 60 * 1000 + 1000, kind + ' ' + left);
    }
  } finally {
    store.close();
  }
});
