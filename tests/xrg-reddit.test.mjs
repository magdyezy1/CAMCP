// r25-auto-xrg: what Reddit's own lists settle in a write. The conversion pixel of an ad group or a CBO campaign, the funding instrument of a campaign and the
// profile that authors a post, each left out of the request. The one-candidate rule of r25-auto: one fills, several are a choice of only those, none says what
// Reddit lacks, a value the request gives is never touched; a stored attachment only chooses, and the review's own live reads are the proof, at prepare and at
// execute. Synthetic IDs only: another ad account's are long (a short one could turn up inside a request ID).
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {attachedGroup, attachedRow, storeAttachments} from './helpers/xrg-attachments.mjs';

const gateway = 'reddit_native_action',
  tenant = 'xrg-reddit',
  connectionId = 'r',
  mine = 'a2_111',
  other = 'a2_222',
  actor = {tenantId: tenant, userId: 'operator', role: 'operator'},
  admin = {...actor, role: 'admin'},
  registry = new Registry(),
  // What belongs to the other ad account of the login: it must be in no answer, refusal or review of a request for the first.
  foreignPixel = 't2_FOREIGNPIXEL000000000999',
  foreignProfile = '99900000000000777',
  foreignInstrument = 'FOREIGNFUNDING000000000777',
  leaks = /FOREIGN|99900000000000777/,
  // What a review says of a campaign that names no funding instrument and for which AMCP found none to name (the lead, 2026-12-02): Reddit uses its default.
  defaultInstrument =
    'This campaign names no funding instrument, so Reddit uses the ad account’s default funding instrument.',
  // Billing data of an instrument that no sentence, choice or attachment may hold.
  sentinelName = 'SENTINEL-NAME Winter Promo',
  sentinelDebt = 564738291,
  sentinelLimit = 918273645;
const proof = {
  pixels: 'GET /api/v3/ad_accounts/{id}/pixels',
  profiles: 'GET /api/v3/ad_accounts/{id}/profiles',
  funding_instruments: 'GET /api/v3/ad_accounts/{id}/funding_instruments',
};
const pixelRow = (id, parent, extra = {}) => attachedRow('pixels', id, parent, proof.pixels, extra);
const profileRow = (id, parent, extra = {}) => attachedRow('profiles', id, parent, proof.profiles, extra);
const fundingRow = (id, parent, able = 'true', extra = {}) =>
  attachedRow('funding_instruments', id, parent, proof.funding_instruments, {
    name: 'USD',
    facts: {currency: 'USD', able_to_fund: able},
    ...extra,
  });
const instrument = (id, extra = {}) => ({
  id,
  name: sentinelName,
  currency: 'USD',
  credit_limit: sentinelLimit,
  billable_amount: sentinelDebt,
  start_time: null,
  end_time: null,
  is_servable: true,
  reasons_not_servable: [],
  ...extra,
});
const profile = (id, extra = {}) => ({
  id,
  reddit_user_id: 't2_' + id.replace(/\D/g, '').padEnd(3, '0'),
  name: 'Profile ' + id,
  business_id: '11111111-1111-4111-8111-111111111111',
  ...extra,
});
const group = {
  name: 'Group',
  configured_status: 'PAUSED',
  campaign_id: '100',
  bid_strategy: 'MANUAL_BIDDING',
  bid_type: 'CPC',
  bid_value: 1000000,
};
const campaign = {name: 'Campaign', configured_status: 'PAUSED', objective: 'CLICKS'};
const cbo = {...campaign, objective: 'CONVERSIONS', is_campaign_budget_optimization: true};
const text = {
  allow_comments: false,
  creative: {type: 'TEXT', headline: 'Text headline', body: 'The chosen body', text_format: 'PLAIN_TEXT'},
};

/**
 * A synthetic Reddit Ads API behind the real service. `state.pixels`, `.instruments` and `.profiles` are what Reddit lists for each ad account
 * (`state.refuseInstruments` makes it refuse every read of instruments); `groups` is what the login's automatic run stored. `limited` makes the
 * operator a member limited to `mine` by a client access set.
 */
function fixture({groups = [], accounts = [mine], limited = false, state: given = {}} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 77).toString('base64')),
    c = {
      id: connectionId,
      tenantId: tenant,
      gateway,
      accounts,
      writeAccounts: accounts,
      enabled: true,
      label: 'Synthetic',
      scopes: ['adsread', 'adsedit'],
      userAgent: 'server:amcp-tests:0.1.0 (local mock)',
    };
  store.putConnection(admin, c, {accessToken: 'synthetic'});
  store.rememberResource(c, mine, 'campaigns/100');
  if (groups.length) storeAttachments(store, tenant, connectionId, groups);
  const set = limited
      ? saveAccessSet(store, admin, {
          name: 'Client',
          bindings: [{gateway, connection_id: connectionId, account_id: mine}],
        })
      : undefined,
    who = {...actor, ...(set ? {accessSetId: set.id} : {})},
    state = {
      pixels: {[mine]: [{id: 't2_pixel1', name: 'Store pixel'}], [other]: [{id: foreignPixel, name: 'Foreign'}]},
      instruments: {[mine]: [instrument('fi_one')], [other]: [instrument(foreignInstrument)]},
      profiles: {[mine]: [profile('123')], [other]: [profile(foreignProfile)]},
      created: new Map(),
      ...given,
    },
    calls = [],
    sent = [];
  let writes = 0;
  const reply = data => Response.json({data, request_id: String(calls.length)});
  const transport = new NativeTransport(async (url, init) => {
    const u = new URL(String(url)),
      path = u.pathname,
      method = init?.method ?? 'GET',
      account = /^\/api\/v3\/ad_accounts\/([^/]+)/.exec(path)?.[1];
    calls.push(method + ' ' + path + (u.search ? '?' + u.searchParams.toString() : ''));
    if (method === 'GET') {
      if (account && path === '/api/v3/ad_accounts/' + account) return reply({id: account, name: 'Account'});
      if (account && path.endsWith('/pixels'))
        return Response.json({data: structuredClone(state.pixels[account] ?? []), pagination: {next_url: null}});
      if (account && path.endsWith('/profiles')) {
        // Reddit lists at most 100 profiles a page (its pinned OpenAPI gives this route a page.size maximum of 100) and answers a larger one with its own 400
        // (r25-auto-finish, item 7; the live refusal was "1000 is greater than the maximum of 100"). Its next_url keeps every parameter and adds the page token.
        const size = u.searchParams.get('page.size');
        if (size !== null && Number(size) > 100)
          return Response.json({message: size + ' is greater than the maximum of 100'}, {status: 400});
        const all = state.profiles[account] ?? [],
          start = Number(u.searchParams.get('page.token') ?? 0),
          end = start + Number(size ?? 100),
          more = new URL(u);
        more.searchParams.set('page.token', String(end));
        return Response.json({
          data: structuredClone(all.slice(start, end)),
          pagination: {next_url: end < all.length ? more.toString() : null},
        });
      }
      if (account && path.endsWith('/funding_instruments')) {
        if (state.refuseInstruments) return Response.json({message: 'Not allowed'}, {status: 403});
        const wanted = u.searchParams.get('funding_instrument_ids');
        return Response.json({
          data: structuredClone((state.instruments[account] ?? []).filter(i => !wanted || i.id === wanted)),
          pagination: {next_url: null},
        });
      }
      if (/^\/api\/v3\/pixels\/[^/]+\/last_fired_at$/.test(path))
        return reply({page_visit: new Date(Date.now() - 3600000).toISOString(), purchase: null});
      if (path === '/api/v3/campaigns/100')
        return reply({id: '100', ad_account_id: mine, name: 'Campaign', configured_status: 'PAUSED'});
      const made = /^\/api\/v3\/(ad_groups|campaigns)\/([^/]+)$/.exec(path);
      if (made && state.created.has(path)) return reply(structuredClone(state.created.get(path)));
      throw new Error('Unexpected Reddit read ' + path);
    }
    writes++;
    const body = JSON.parse(String(init.body)).data;
    sent.push({path, data: body});
    if (/\/profiles\/[^/]+\/structured_posts\/jobs$/.test(path))
      return Response.json({
        data: {
          id: 'job_12345678',
          status: 'PROCESSING',
          created_at: '2026-12-01T00:00:00Z',
          modified_at: '2026-12-01T00:00:00Z',
        },
      });
    const kind = path.split('/').at(-1),
      id = kind === 'ad_groups' ? '200' : '101',
      d = {...body, id, ad_account_id: account};
    state.created.set('/api/v3/' + kind + '/' + id, d);
    return Response.json({data: d}, {status: 201});
  });
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const call = (tool, input) => service.call(tool, input, who),
    prepare = (operation, action, payload, extra = {}, account = mine, tool = 'prepare') =>
      call('amcp_write', {
        action: tool,
        gateway,
        arguments: {operation, arguments: {action, account_id: account, payload, ...extra}},
      }),
    adGroup = (data = group, extra) => prepare('reddit_campaign_ops', 'CREATE_AD_GROUP', {data}, extra),
    newCampaign = (data = campaign, extra) => prepare('reddit_campaign_ops', 'CREATE_CAMPAIGN', {data}, extra),
    post = (data = text, params) =>
      prepare('reddit_post_ops', 'CREATE_STRUCTURED_POST_JOB', {data}, params ? {params} : {}),
    execute = p =>
      call('amcp_write', {
        action: 'execute',
        review_id: p.data.review_id,
        idempotency_key: p.data.idempotency_key,
        confirmed: true,
        spend_change_confirmed: true,
      });
  return {
    store,
    c,
    state,
    calls,
    sent,
    call,
    prepare,
    adGroup,
    newCampaign,
    post,
    execute,
    writes: () => writes,
    close: () => store.close(),
  };
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 900));
  return r;
};
const reasons = p => p.data.execute_requirements.reasons.filter(r => r.effect === 'found_automatically');

// ---- The conversion pixel of an ad group and of a CBO campaign -----------------------------------------------------------------

test('an ad group that leaves its pixel out takes the one pixel Reddit lists for the ad account, and the review proves it', async () => {
  const f = fixture({
    groups: [attachedGroup('pixels', [pixelRow('t2_pixel1', mine), pixelRow(foreignPixel, other)])],
    accounts: [mine, other],
  });
  try {
    const p = ok(await f.adGroup());
    assert.equal(
      p.data.found_automatically.message,
      'Reddit pixel t2_pixel1, found automatically: the platform lists it for this account (read GET /api/v3/ad_accounts/{id}/pixels).',
    );
    assert.deepEqual(p.data.found_automatically.pixel, {id: 't2_pixel1', name: 'Name of t2_pixel1'});
    assert.deepEqual(reasons(p), [{effect: 'found_automatically', reason: p.data.found_automatically.message}]);
    // The proof is the review's own: Reddit's pixel list for the ad account, read after the fill, then the pixel's activity.
    const list = f.calls.findIndex(x => x.startsWith('GET /api/v3/ad_accounts/a2_111/pixels')),
      activity = f.calls.indexOf('GET /api/v3/pixels/t2_pixel1/last_fired_at');
    assert.ok(list >= 0 && activity > list, f.calls.join(', '));
    assert.equal(p.data.request.body.data.conversion_pixel_id, 't2_pixel1');
    assert.doesNotMatch(JSON.stringify(p), leaks);
    assert.equal(f.writes(), 0);
    ok(await f.execute(p));
    assert.equal(f.writes(), 1);
    assert.equal(f.sent[0].data.conversion_pixel_id, 't2_pixel1');
  } finally {
    f.close();
  }
});

test('a CBO campaign takes the pixel too, a campaign that is not CBO needs none and is left as it was', async () => {
  const f = fixture({groups: [attachedGroup('pixels', [pixelRow('t2_pixel1', mine)])]});
  try {
    const p = ok(await f.newCampaign(cbo));
    assert.match(p.data.found_automatically.message, /^Reddit pixel t2_pixel1, found automatically/);
    assert.equal(p.data.request.body.data.conversion_pixel_id, 't2_pixel1');
    const plain = ok(await f.newCampaign(campaign));
    assert.equal(plain.data.found_automatically, undefined);
    assert.equal(plain.data.request.body.data.conversion_pixel_id, undefined);
  } finally {
    f.close();
  }
});

test('several pixels are a choice of only the ad account’s own, each with the call that sends it; nothing is chosen for the person', async () => {
  const f = fixture({
    accounts: [mine, other],
    groups: [
      attachedGroup('pixels', [
        pixelRow('t2_pixel1', mine),
        pixelRow('t2_pixel2', mine, {name: 'Second'}),
        pixelRow(foreignPixel, other),
      ]),
    ],
  });
  f.state.pixels[mine].push({id: 't2_pixel2', name: 'Second'});
  try {
    const r = await f.adGroup();
    assertRefused(r, 'REDDIT_PIXEL_CHOICE_REQUIRED', {writes: f.writes});
    assert.deepEqual(
      r.error.details.candidates.map(c => [c.id, c.name]),
      [
        ['t2_pixel1', 'Name of t2_pixel1'],
        ['t2_pixel2', 'Second'],
      ],
    );
    assert.equal(r.error.details.field, 'conversion_pixel_id');
    assert.match(r.error.message, /This account has 2 Reddit pixels, so AMCP cannot choose one/);
    assert.doesNotMatch(JSON.stringify(r), leaks);
    assert.equal(r.error.details.next_call, undefined);
    assert.deepEqual(r.meta.untrusted_paths, ['error.details.candidates']);
    assert.equal(f.calls.length, 0, 'nothing was read before the choice');
    // The person's choice, sent, is the one prepared: the delegated call carries it where the call's payload is.
    for (const c of r.error.details.candidates) {
      assert.equal(c.next_call.tool, 'amcp_write');
      assert.equal(c.next_call.arguments.arguments.arguments.payload.data.conversion_pixel_id, c.id);
      assert.equal(c.next_call.arguments.arguments.operation, 'reddit_campaign_ops');
      const chosen = ok(await f.call(c.next_call.tool, c.next_call.arguments));
      assert.equal(chosen.data.request.body.data.conversion_pixel_id, c.id);
      assert.equal(chosen.data.found_automatically, undefined, 'a pixel the person chose is not "found"');
    }
  } finally {
    f.close();
  }
});

test('no pixel, a list never read and a list that did not finish each say what Reddit or AMCP lacks; nothing is sent', async () => {
  const cases = [
    [
      'none',
      [attachedGroup('pixels', [pixelRow(foreignPixel, other)])],
      /Reddit lists no conversion pixel for this ad account \(its pixel list\)/,
    ],
    [
      'never read',
      [],
      /AMCP has not read this account’s Reddit pixel list yet\. Sync the login in Connections, then try again(?:\.|: [\w.]+\.)$/,
    ],
    [
      'unfinished',
      [
        attachedGroup('pixels', [pixelRow('t2_pixel1', mine)], {
          complete: false,
          diagnostics: [{code: 'UPSTREAM_ERROR', account_id: mine}],
        }),
      ],
      /The last read of this account’s Reddit pixel list did not finish/,
    ],
  ];
  for (const [label, groups, message] of cases) {
    const f = fixture({groups, accounts: [mine, other]});
    try {
      const r = await f.adGroup();
      assertRefused(r, 'INVALID_REDDIT_MUTATION', {writes: f.writes, message});
      assert.doesNotMatch(r.error.message, /must bind|administrator|provision/, label);
      assert.equal(f.calls.length, 0, label);
      assert.doesNotMatch(JSON.stringify(r), leaks, label);
    } finally {
      f.close();
    }
  }
});

test('a pixel the request names is never changed, listed or not; an unlisted one is refused as it always was', async () => {
  const f = fixture({groups: [attachedGroup('pixels', [pixelRow('t2_pixel1', mine)])]});
  f.state.pixels[mine].push({id: 't2_typed', name: 'Typed'});
  try {
    const typed = ok(await f.adGroup({...group, conversion_pixel_id: 't2_typed'}));
    assert.equal(typed.data.request.body.data.conversion_pixel_id, 't2_typed');
    assert.equal(typed.data.found_automatically, undefined);
    assertRefused(await f.adGroup({...group, conversion_pixel_id: 't2_unlisted'}), 'REDDIT_PIXEL_NOT_IN_ACCOUNT', {
      writes: f.writes,
    });
  } finally {
    f.close();
  }
});

test('a pixel that was attached and that Reddit no longer lists is refused when the review reads the list, and again at execute', async () => {
  const f = fixture({groups: [attachedGroup('pixels', [pixelRow('t2_gone', mine)])]});
  try {
    const refused = await f.adGroup();
    assertRefused(refused, 'REDDIT_PIXEL_NOT_IN_ACCOUNT', {writes: f.writes});
    assert.equal(refused.error.details.conversion_pixel_id, 't2_gone');
  } finally {
    f.close();
  }
  const g = fixture({groups: [attachedGroup('pixels', [pixelRow('t2_pixel1', mine)])]});
  try {
    const p = ok(await g.adGroup());
    g.state.pixels[mine] = [{id: 't2_other', name: 'Another'}];
    assertRefused(await g.execute(p), 'REDDIT_PIXEL_NOT_IN_ACCOUNT', {writes: g.writes});
    assert.equal(g.writes(), 0);
  } finally {
    g.close();
  }
});

// ---- The funding instrument of a campaign -----------------------------------------------------------------------------------------

test('a campaign that leaves its funding instrument out takes the one instrument that can serve, and says its billing detail nowhere', async () => {
  const f = fixture({
    accounts: [mine, other],
    groups: [
      attachedGroup('funding_instruments', [
        fundingRow('fi_one', mine),
        fundingRow('fi_spent', mine, 'false'),
        fundingRow(foreignInstrument, other),
      ]),
    ],
  });
  try {
    const p = ok(await f.newCampaign());
    assert.equal(
      p.data.found_automatically.message,
      'Reddit funding instrument fi_one, found automatically: the platform lists it for this account (read GET /api/v3/ad_accounts/{id}/funding_instruments).',
    );
    assert.deepEqual(p.data.found_automatically.funding_instrument, {id: 'fi_one', name: 'USD'});
    assert.equal(p.data.request.body.data.funding_instrument_id, 'fi_one');
    // An instrument was named, so the review has nothing to say of Reddit's default.
    assert.ok(!p.data.request.warnings.includes(defaultInstrument), JSON.stringify(p.data.request.warnings));
    // The review's own read of the instrument is the proof.
    assert.ok(
      f.calls.some(x =>
        x.startsWith('GET /api/v3/ad_accounts/a2_111/funding_instruments?funding_instrument_ids=fi_one'),
      ),
      f.calls.join(', '),
    );
    // Billing data: the name and the debt are in no answer, no stored attachment, no audit row. (The credit limit, which the review's own read of an
    // instrument it names has always kept, is not asserted: it is not new, and it is not in anything this package adds.)
    const attachments = JSON.stringify(f.store.documents(tenant, 'website_assets'));
    for (const where of [p, attachments, JSON.stringify(f.store.audit(tenant, 1000))])
      for (const secret of [sentinelName, String(sentinelDebt)])
        assert.ok(!JSON.stringify(where).includes(secret), secret + ' reached ' + JSON.stringify(where).slice(0, 80));
    assert.ok(!JSON.stringify(p.data.found_automatically).includes(String(sentinelLimit)));
    assert.doesNotMatch(JSON.stringify(p), leaks);
    ok(await f.execute(p));
    assert.equal(f.sent[0].data.funding_instrument_id, 'fi_one');
  } finally {
    f.close();
  }
});

test('several instruments that can serve are no choice and no refusal: the campaign names none and the review says Reddit uses the ad account’s default', async () => {
  const f = fixture({
    groups: [
      attachedGroup('funding_instruments', [
        fundingRow('fi_one', mine),
        fundingRow('fi_two', mine),
        fundingRow('fi_spent', mine, 'false'),
      ]),
    ],
  });
  f.state.instruments[mine].push(instrument('fi_two'));
  try {
    const p = ok(await f.newCampaign());
    // Nothing is found, nothing is chosen, nothing is refused: the request is the one that was accepted before, and the review says what Reddit then does.
    assert.equal(p.data.found_automatically, undefined);
    assert.deepEqual(reasons(p), []);
    assert.equal(p.data.request.body.data.funding_instrument_id, undefined);
    assert.equal(
      p.data.request.warnings.filter(w => w === defaultInstrument).length,
      1,
      JSON.stringify(p.data.request.warnings),
    );
    assert.doesNotMatch(JSON.stringify(p), new RegExp(sentinelName + '|' + sentinelDebt + '|' + sentinelLimit));
    assert.doesNotMatch(JSON.stringify(p), /REDDIT_FUNDING_INSTRUMENT_CHOICE_REQUIRED|fi_one|fi_two|fi_spent/);
    // Not one read of an instrument: none is named, so Reddit's list of them is not the review's to check.
    assert.ok(!f.calls.some(x => x.includes('/funding_instruments')), f.calls.join(', '));
    assert.equal(f.writes(), 0);
    ok(await f.execute(p));
    assert.equal(f.sent[0].data.funding_instrument_id, undefined);
    // null is Reddit's own "no funding instrument" and is a value the caller gave: never touched, never refused, and nothing is said of a default.
    const none = ok(await f.newCampaign({...campaign, funding_instrument_id: null}));
    assert.equal(none.data.found_automatically, undefined);
    assert.equal(none.data.request.body.data.funding_instrument_id, null);
    assert.ok(!none.data.request.warnings.includes(defaultInstrument));
  } finally {
    f.close();
  }
});

test('a campaign’s instrument is optional for Reddit: none, a list never read or unfinished leave the request as it was accepted before, and say so', async () => {
  for (const groups of [
    [attachedGroup('funding_instruments', [fundingRow('fi_spent', mine, 'false')])],
    [],
    [
      attachedGroup('funding_instruments', [fundingRow('fi_one', mine)], {
        complete: false,
        diagnostics: [{code: 'UPSTREAM_ERROR', account_id: mine}],
      }),
    ],
  ]) {
    const f = fixture({groups});
    try {
      const p = ok(await f.newCampaign());
      assert.equal(p.data.found_automatically, undefined);
      assert.equal(p.data.request.body.data.funding_instrument_id, undefined);
      assert.ok(p.data.request.warnings.includes(defaultInstrument), JSON.stringify(p.data.request.warnings));
      ok(await f.execute(p));
      assert.equal(f.sent[0].data.funding_instrument_id, undefined);
    } finally {
      f.close();
    }
  }
});

test('an instrument the request names is never changed and has no sentence of a default; one that was attached and no longer holds is not used, and never refuses', async () => {
  // fi_gone is attached as able to serve; Reddit no longer returns it.
  const f = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi_gone', mine)])]});
  f.state.instruments[mine].push(instrument('fi_typed'));
  try {
    const typed = ok(await f.newCampaign({...campaign, funding_instrument_id: 'fi_typed'}));
    assert.equal(typed.data.request.body.data.funding_instrument_id, 'fi_typed');
    assert.equal(typed.data.found_automatically, undefined);
    assert.ok(!typed.data.request.warnings.includes(defaultInstrument));
    const gone = ok(await f.newCampaign());
    assert.equal(gone.data.found_automatically, undefined);
    assert.equal(gone.data.request.body.data.funding_instrument_id, undefined);
    assert.ok(gone.data.request.warnings.includes(defaultInstrument));
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});

test('the one attached instrument is used only while Reddit returns it as able to serve; a read Reddit fails leaves it out, and nothing is refused', async () => {
  // Reddit says the instrument can no longer serve (it ended since the login was synced).
  const ended = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi_one', mine)])]});
  ended.state.instruments[mine] = [instrument('fi_one', {is_servable: false})];
  // Reddit refuses the read of it (a member without access to billing, a lost connection).
  const refused = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi_one', mine)])]});
  refused.state.refuseInstruments = true;
  try {
    for (const f of [ended, refused]) {
      const p = ok(await f.newCampaign());
      assert.equal(p.data.found_automatically, undefined);
      assert.equal(p.data.request.body.data.funding_instrument_id, undefined);
      assert.ok(p.data.request.warnings.includes(defaultInstrument), JSON.stringify(p.data.request.warnings));
      assert.doesNotMatch(JSON.stringify(p), new RegExp(sentinelName + '|' + sentinelDebt + '|' + sentinelLimit));
      assert.equal(f.writes(), 0);
    }
  } finally {
    ended.close();
    refused.close();
  }
});

// ---- The profile that authors a post -------------------------------------------------------------------------------------------

test('a post that leaves its profile out is published as the one profile Reddit lists for the ad account, proved by Reddit’s list read just now', async () => {
  const f = fixture({
    accounts: [mine, other],
    groups: [attachedGroup('profiles', [profileRow('123', mine), profileRow(foreignProfile, other)])],
  });
  try {
    assert.equal(f.store.ownsResource(f.c, mine, 'profiles/123'), false);
    const p = ok(await f.post());
    assert.equal(
      p.data.found_automatically.message,
      'Reddit profile 123, found automatically: the platform lists it for this account (read GET /api/v3/ad_accounts/{id}/profiles).',
    );
    assert.deepEqual(p.data.found_automatically.profile, {id: '123', name: 'Name of 123'});
    assert.deepEqual(reasons(p), [{effect: 'found_automatically', reason: p.data.found_automatically.message}]);
    assert.equal(p.data.request.path, '/api/v3/profiles/123/structured_posts/jobs');
    // Reddit's list was read again before anything was checked, and it is the list the scope guard learned the profile from.
    assert.ok(f.calls[0].startsWith('GET /api/v3/ad_accounts/a2_111/profiles'), f.calls.join(', '));
    assert.equal(f.store.ownsResource(f.c, mine, 'profiles/123'), true);
    assert.equal(f.store.ownsResource(f.c, mine, 'profiles/' + foreignProfile), false);
    assert.doesNotMatch(JSON.stringify(p), leaks);
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});

test('a profile that the request names is left to the checks it always had, found or not: never listed first, never learned', async () => {
  const f = fixture({groups: [attachedGroup('profiles', [profileRow('123', mine)])]});
  try {
    // Typed, and Reddit's list was never read for it: refused as before, with no "found" and no list read for it.
    const typed = await f.post(text, {profile_id: '123'});
    assertRefused(typed, 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
    assert.equal(typed.data?.found_automatically, undefined);
    assert.equal(f.store.ownsResource(f.c, mine, 'profiles/123'), false);
    assert.ok(!f.calls.some(x => x.includes('/profiles')), f.calls.join(', '));
  } finally {
    f.close();
  }
});

test('several profiles are a choice of only the ad account’s own, before anything is compiled; the choice, sent, is prepared', async () => {
  const f = fixture({
    accounts: [mine, other],
    groups: [
      attachedGroup('profiles', [
        profileRow('123', mine),
        profileRow('124', mine, {name: 'Second'}),
        profileRow(foreignProfile, other),
      ]),
    ],
  });
  f.state.profiles[mine].push(profile('124'));
  try {
    const r = await f.post();
    assertRefused(r, 'REDDIT_PROFILE_CHOICE_REQUIRED', {writes: f.writes});
    assert.deepEqual(
      r.error.details.candidates.map(c => [c.id, c.name]),
      [
        ['123', 'Name of 123'],
        ['124', 'Second'],
      ],
    );
    assert.equal(r.error.details.field, 'profile_id');
    assert.doesNotMatch(JSON.stringify(r), leaks);
    assert.equal(f.calls.length, 0);
    for (const c of r.error.details.candidates) {
      assert.equal(c.next_call.arguments.arguments.arguments.params.profile_id, c.id);
      // A profile the person chose is a typed one: it is checked as one, so the scope guard asks for it to be listed first.
      f.store.rememberResource(f.c, mine, 'profiles/' + c.id);
      const chosen = ok(await f.call(c.next_call.tool, c.next_call.arguments));
      assert.equal(chosen.data.request.path, '/api/v3/profiles/' + c.id + '/structured_posts/jobs');
      assert.equal(chosen.data.found_automatically, undefined);
    }
  } finally {
    f.close();
  }
});

test('no profile and a list never read say so under the compiler’s own code; a post whose attached profile Reddit no longer lists is refused', async () => {
  for (const [groups, message] of [
    [
      [attachedGroup('profiles', [profileRow(foreignProfile, other)])],
      /Reddit lists no profile for this ad account \(its profile list\)/,
    ],
    [
      [],
      /AMCP has not read this account’s Reddit profile list yet\. Sync the login in Connections, then try again(?:\.|: [\w.]+\.)$/,
    ],
  ]) {
    const f = fixture({groups, accounts: [mine, other]});
    try {
      const r = await f.post();
      assertRefused(r, 'MISSING_PARAMETER', {writes: f.writes, message});
      assert.equal(r.error.details.parameter, 'profile_id');
      assert.doesNotMatch(r.error.message, /must bind|administrator|provision/);
      assert.doesNotMatch(JSON.stringify(r), leaks);
    } finally {
      f.close();
    }
  }
  const stale = fixture({groups: [attachedGroup('profiles', [profileRow('123', mine)])]});
  stale.state.profiles[mine] = [profile('555')];
  try {
    const r = await stale.post();
    assertRefused(r, 'INVALID_REDDIT_MUTATION', {
      writes: stale.writes,
      message: /Reddit did not confirm profile 123 for this ad account just now/,
    });
    assert.equal(stale.store.ownsResource(stale.c, mine, 'profiles/123'), false);
  } finally {
    stale.close();
  }
});

// r25-auto-finish (item 7): the read that confirms a filled author asked for 1000 profiles a page, and Reddit caps this list at 100 (live: HTTP 400 "1000 is greater
// than the maximum of 100"). It is read 100 at a time through the review's own reader of the list, to its end, with the same bound of 1,000 profiles.
const profilesRead = f => f.calls.filter(c => /\/profiles(\?|$)/.test(c) && c.startsWith('GET /api/v3/ad_accounts/'));
const pageSizeOf = call => Number(/page\.size=(\d+)/.exec(call)?.[1] ?? 0);
const profilesOf = (start, count) => Array.from({length: count}, (_, i) => profile(String(start + i)));

test('the author is confirmed at the page size Reddit allows, and a profile on a later page is still confirmed and learned, with every profile the pages named', async () => {
  const f = fixture({
    groups: [attachedGroup('profiles', [profileRow('1130', mine)])],
    state: {profiles: {[mine]: profilesOf(1000, 150), [other]: []}},
  });
  try {
    const p = ok(await f.post());
    assert.equal(p.data.request.path, '/api/v3/profiles/1130/structured_posts/jobs');
    assert.deepEqual(p.data.found_automatically.profile, {id: '1130', name: 'Name of 1130'});
    const reads = profilesRead(f);
    // The confirming read, then the review's own: every one of them within what Reddit allows, and the confirming one in pages of exactly 100.
    assert.ok(reads.length >= 2, reads.join(', '));
    assert.ok(
      reads.every(c => pageSizeOf(c) <= 100),
      reads.join(', '),
    );
    assert.match(reads[0], /page\.size=100$/);
    assert.match(reads[1], /page\.size=100&page\.token=100$/);
    // The scope guard learned the profiles of both pages from that list, as it does from a native read of it.
    for (const id of ['1000', '1099', '1100', '1130', '1149'])
      assert.equal(f.store.ownsResource(f.c, mine, 'profiles/' + id), true, id);
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});

test('Reddit’s list is read to its end only up to 1,000 profiles: a thousand is read, more are refused, and nothing is learned or sent', async () => {
  const thousand = fixture({
    groups: [attachedGroup('profiles', [profileRow('3500', mine)])],
    state: {profiles: {[mine]: profilesOf(3000, 1000), [other]: []}},
  });
  try {
    ok(await thousand.post());
    assert.ok(
      profilesRead(thousand).every(c => pageSizeOf(c) <= 100),
      profilesRead(thousand).join(', '),
    );
  } finally {
    thousand.close();
  }
  const more = fixture({
    groups: [attachedGroup('profiles', [profileRow('3500', mine)])],
    state: {profiles: {[mine]: profilesOf(3000, 1001), [other]: []}},
  });
  try {
    assertRefused(await more.post(), 'STATE_TARGET_MISMATCH', {
      writes: more.writes,
      message: /Reddit profile discovery exceeded 1,000 profiles/,
    });
    assert.equal(more.store.ownsResource(more.c, mine, 'profiles/3500'), false);
  } finally {
    more.close();
  }
});

test('an inspect looks nothing up: a post with no profile is the compiler’s refusal still', async () => {
  const f = fixture({groups: [attachedGroup('profiles', [profileRow('123', mine)])]});
  try {
    const r = await f.prepare('reddit_post_ops', 'CREATE_STRUCTURED_POST_JOB', {data: text}, {}, mine, 'inspect');
    assertRefused(r, 'MISSING_PARAMETER', {writes: f.writes});
    assert.equal(f.calls.length, 0);
  } finally {
    f.close();
  }
});

test('a post that names two different ad accounts is left to the compiler and the scope check: no profile is looked up for either', async () => {
  const f = fixture({accounts: [mine, other], groups: [attachedGroup('profiles', [profileRow('123', mine)])]});
  try {
    const r = await f.prepare(
      'reddit_post_ops',
      'CREATE_STRUCTURED_POST_JOB',
      {data: text},
      {params: {ad_account_id: other}},
    );
    assertRefused(r, 'MISSING_PARAMETER', {writes: f.writes});
    assert.equal(f.calls.length, 0);
  } finally {
    f.close();
  }
});

// ---- A member limited to one ad account ------------------------------------------------------------------------------------------

test('a member limited to one ad account fills from that account’s own attachments, and learns nothing of the other’s in any answer', async () => {
  const f = fixture({
    accounts: [mine, other],
    limited: true,
    groups: [
      attachedGroup('pixels', [pixelRow('t2_pixel1', mine), pixelRow(foreignPixel, other)]),
      attachedGroup('funding_instruments', [fundingRow('fi_one', mine), fundingRow(foreignInstrument, other)]),
      attachedGroup('profiles', [profileRow('123', mine), profileRow(foreignProfile, other)]),
    ],
  });
  try {
    const grouped = ok(await f.adGroup()),
      campaigned = ok(await f.newCampaign(cbo)),
      posted = ok(await f.post());
    for (const p of [grouped, campaigned, posted]) assert.doesNotMatch(JSON.stringify(p), leaks);
    assert.equal(grouped.data.request.body.data.conversion_pixel_id, 't2_pixel1');
    assert.equal(campaigned.data.request.body.data.conversion_pixel_id, 't2_pixel1');
    assert.equal(campaigned.data.request.body.data.funding_instrument_id, 'fi_one');
    assert.equal(posted.data.request.path, '/api/v3/profiles/123/structured_posts/jobs');
    // The other ad account is outside the set: a request for it with its pixel left out is refused without a candidate of it, a count or an ID.
    const foreign = await f.prepare('reddit_campaign_ops', 'CREATE_AD_GROUP', {data: group}, {}, other);
    assertRefused(foreign, 'INVALID_REDDIT_MUTATION', {writes: f.writes});
    assert.doesNotMatch(JSON.stringify(foreign), leaks);
    assert.doesNotMatch(JSON.stringify(foreign), /t2_pixel1|fi_one/);
    // Several for this account, and one more for the other: only this account's are listed.
    storeAttachments(f.store, tenant, connectionId, [
      attachedGroup('pixels', [
        pixelRow('t2_pixel1', mine),
        pixelRow('t2_pixel2', mine),
        pixelRow(foreignPixel, other),
      ]),
    ]);
    const several = await f.adGroup();
    assertRefused(several, 'REDDIT_PIXEL_CHOICE_REQUIRED', {writes: f.writes});
    assert.deepEqual(
      several.error.details.candidates.map(c => c.id),
      ['t2_pixel1', 't2_pixel2'],
    );
    assert.doesNotMatch(JSON.stringify(several), leaks);
  } finally {
    f.close();
  }
});
