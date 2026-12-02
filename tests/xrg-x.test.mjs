// r25-auto-xrg: what X's own lists settle in a write. The funding instrument of a campaign batch, the website tag of a line item whose goal needs a website
// conversion, and the promotable user of a catalog, each left out of the request. The one-candidate rule of r25-auto: one fills, several are a choice of
// only those, none says what X lacks, a value the request gives is never touched; a stored attachment only chooses, and the review's own live reads are the
// proof (the website tag, which the review never read, is proved by X's list read just now). A funding instrument is billing data: the card text, the limit
// and the amounts of the fixtures are sentinels that appear nowhere. Synthetic IDs only: another ad account's are long.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {attachedGroup, attachedRow, storeAttachments} from './helpers/xrg-attachments.mjs';
import {setup as catalogSetup} from './x-catalog-fixture.mjs';

const gateway = 'x_ads_native_action',
  tenant = 'xrg-x',
  mine = 'acct1',
  other = 'acct2',
  actor = {tenantId: tenant, userId: 'operator', role: 'operator'},
  admin = {...actor, role: 'admin'},
  registry = new Registry(),
  secret = {accessToken: 'synthetic-token', consumerKey: 'k', consumerSecret: 's', tokenSecret: 't'},
  actions = {
    campaigns: 'x_batch_accounts_account_id_campaigns_post',
    line_items: 'x_batch_accounts_account_id_line_items_post',
  },
  // What belongs to the other ad account of the login: it must be in no answer, refusal or review of a request for the first.
  foreignInstrument = 'foreignfunding000000000777',
  foreignTag = 'foreigntag000000000777',
  foreignUser = '99900000000000777',
  leaks = /foreign|99900000000000777/,
  // Billing data of an instrument that no sentence, choice, attachment or audit row may hold.
  sentinelCard = 'SENTINEL-CARD Visa ending in 0650',
  sentinelDebt = 564738291,
  sentinelLimit = 918273645;
const proof = {
  funding_instruments: 'GET /12/accounts/{account_id}/funding_instruments',
  pixels: 'GET /12/accounts/{account_id}/website_tags',
  profiles: 'GET /12/accounts/{account_id}/promotable_users',
};
const fundingRow = (id, parent, able = 'true') =>
  attachedRow('funding_instruments', id, parent, proof.funding_instruments, {
    name: 'CREDIT_CARD USD',
    facts: {type: 'CREDIT_CARD', currency: 'USD', able_to_fund: able},
  });
const tagRow = (id, parent) => attachedRow('pixels', id, parent, proof.pixels, {name: 'Tag ' + id});
const userRow = (id, user, parent, type = 'FULL') =>
  attachedRow('profiles', id, parent, proof.profiles, {
    name: id,
    ...(user ? {facts: {user_id: user, promotable_user_type: type}} : {}),
  });
const create = params => ({operation_type: 'Create', params});
const campaignOp = (extra = {}) =>
  create({name: 'Spring', entity_status: 'PAUSED', daily_budget_amount_local_micro: 5000000, ...extra});
const lineOp = (extra = {}) =>
  create({
    campaign_id: 'c1',
    objective: 'WEBSITE_CLICKS',
    product_type: 'PROMOTED_TWEETS',
    placements: 'ALL_ON_TWITTER',
    bid_strategy: 'MAX',
    bid_amount_local_micro: 1500000,
    entity_status: 'PAUSED',
    start_time: '2026-10-01T00:00:00Z',
    end_time: '2026-10-31T00:00:00Z',
    name: 'Search',
    goal: 'WEBSITE_CONVERSIONS',
    ...extra,
  });
const instrument = (id, extra = {}) => ({
  id,
  account_id: mine,
  entity_status: 'ACTIVE',
  able_to_fund: true,
  reasons_not_able_to_fund: [],
  currency: 'USD',
  type: 'CREDIT_CARD',
  description: sentinelCard,
  credit_limit_local_micro: sentinelLimit,
  funded_amount_local_micro: sentinelDebt,
  deleted: false,
  ...extra,
});

/**
 * A synthetic X Ads API behind the real service: the account, its funding instruments and website tags, one campaign to put a line item under, and the
 * two batch routes. `groups` is what the login's automatic run stored; `limited` makes the operator a member limited to `mine` by a client access set.
 */
function fixture({groups = [], accounts = [mine], limited = false} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 91).toString('base64'));
  store.putConnection(
    admin,
    {
      id: 'x',
      tenantId: tenant,
      gateway,
      accounts,
      writeAccounts: accounts,
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    secret,
  );
  if (groups.length) storeAttachments(store, tenant, 'x', groups);
  const set = limited
      ? saveAccessSet(store, admin, {name: 'Client', bindings: [{gateway, connection_id: 'x', account_id: mine}]})
      : undefined,
    who = {...actor, ...(set ? {accessSetId: set.id} : {})},
    state = {
      funding: {
        fi1: instrument('fi1'),
        fi2: instrument('fi2'),
        fi3: instrument('fi3', {able_to_fund: false, reasons_not_able_to_fund: ['EXPIRED']}),
      },
      tags: [{id: 'tag1', name: 'Site tag', deleted: false}],
      tagsNext: null,
    },
    calls = [],
    sent = [];
  let writes = 0;
  const transport = new NativeTransport(async (url, init) => {
    const u = new URL(String(url)),
      method = init?.method ?? 'GET',
      path = u.pathname;
    calls.push(method + ' ' + path + (u.search ? '?' + u.searchParams.toString() : ''));
    const reply = (data, extra = {}) => Response.json({data: structuredClone(data), request: {params: {}}, ...extra});
    const missing = () =>
      Response.json({errors: [{code: 'NOT_FOUND', message: 'Not found'}], request: {params: {}}}, {status: 404});
    if (method === 'GET') {
      if (path === '/12/accounts/' + mine)
        return reply({
          id: mine,
          name: 'Account',
          approval_status: 'ACCEPTED',
          timezone: 'America/New_York',
          deleted: false,
        });
      let m = /^\/12\/accounts\/acct1\/funding_instruments\/(\w+)$/.exec(path);
      if (m) return state.funding[m[1]] ? reply(state.funding[m[1]]) : missing();
      if (path === '/12/accounts/acct1/campaigns/c1')
        return reply({
          id: 'c1',
          name: 'Campaign c1',
          funding_instrument_id: 'fi1',
          entity_status: 'PAUSED',
          budget_optimization: 'LINE_ITEM',
          deleted: false,
        });
      if (path === '/12/accounts/acct1/website_tags') return reply(state.tags, {next_cursor: state.tagsNext});
      return missing();
    }
    writes++;
    const m = /^\/12\/batch\/accounts\/acct1\/(campaigns|line_items)$/.exec(path);
    if (method !== 'POST' || !m) throw Error('Unexpected write ' + method + ' ' + path);
    const ops = JSON.parse(String(init.body));
    sent.push(ops);
    return reply(
      ops.map((o, i) => ({
        id: 'n' + (i + 1),
        ...o.params,
        placements: String(o.params.placements ?? '')
          .split(',')
          .filter(Boolean),
        deleted: false,
      })),
      {request: ops},
    );
  });
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    maxBudgetChange: 0,
    requireBeforeState: true,
  });
  const call = (tool, input) => service.call(tool, input, who),
    prepare = (kind, payload, account = mine, tool = 'prepare') =>
      call('amcp_write', {action: tool, gateway, arguments: {action: actions[kind], account_id: account, payload}}),
    execute = p =>
      call('amcp_write', {
        action: 'execute',
        review_id: p.data.review_id,
        idempotency_key: p.data.idempotency_key,
        confirmed: true,
        spend_change_confirmed: true,
      });
  return {store, state, calls, sent, call, prepare, execute, writes: () => writes, close: () => store.close()};
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 900));
  return r;
};
const reasons = p => p.data.execute_requirements.reasons.filter(r => r.effect === 'found_automatically');
const read = (f, path) => f.calls.filter(c => c.startsWith('GET ' + path));

// ---- A campaign's funding instrument -----------------------------------------------------------------------------------------------

test('a campaign that leaves its funding instrument out takes the one instrument that can fund, proved by the review’s own read, and says no billing detail', async () => {
  const f = fixture({
    accounts: [mine, other],
    groups: [
      attachedGroup('funding_instruments', [
        fundingRow('fi1', mine),
        fundingRow('fi3', mine, 'false'),
        fundingRow(foreignInstrument, other),
      ]),
    ],
  });
  try {
    const p = ok(await f.prepare('campaigns', [campaignOp()]));
    assert.equal(
      p.data.found_automatically.message,
      'X funding instrument fi1, found automatically: the platform lists it for this account (read GET /12/accounts/{account_id}/funding_instruments).',
    );
    assert.deepEqual(p.data.found_automatically.funding_instrument, {id: 'fi1', name: 'CREDIT_CARD USD'});
    assert.deepEqual(reasons(p), [{effect: 'found_automatically', reason: p.data.found_automatically.message}]);
    assert.equal(p.data.request.body[0].params.funding_instrument_id, 'fi1');
    // The review read the instrument: it is the account's and it can fund (`able_to_fund`), the proof that stays.
    assert.equal(read(f, '/12/accounts/acct1/funding_instruments/fi1').length, 1, f.calls.join(', '));
    // Billing data: the card text, the limit and the amounts are in no answer, no stored attachment, no audit row.
    const everywhere = [p, f.store.documents(tenant, 'website_assets'), f.store.audit(tenant, 1000)].map(x =>
      JSON.stringify(x),
    );
    for (const text of everywhere)
      for (const secretValue of [sentinelCard, String(sentinelLimit), String(sentinelDebt)])
        assert.ok(!text.includes(secretValue), secretValue + ' reached ' + text.slice(0, 80));
    assert.doesNotMatch(JSON.stringify(p), leaks);
    ok(await f.execute(p));
    assert.equal(f.sent[0][0].params.funding_instrument_id, 'fi1');
    assert.equal(f.writes(), 1);
  } finally {
    f.close();
  }
});

test('only the creates that leave the instrument out are filled; the one a create names is never changed, listed or not', async () => {
  const f = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi1', mine)])]});
  try {
    const p = ok(
      await f.prepare('campaigns', [campaignOp({funding_instrument_id: 'fi2'}), campaignOp({name: 'Summer'})]),
    );
    assert.deepEqual(
      p.data.request.body.map(o => o.params.funding_instrument_id),
      ['fi2', 'fi1'],
    );
    const typed = ok(await f.prepare('campaigns', [campaignOp({funding_instrument_id: 'fi2'})]));
    assert.equal(typed.data.found_automatically, undefined);
    // An instrument that is named and that X does not list is refused as it always was.
    assertRefused(await f.prepare('campaigns', [campaignOp({funding_instrument_id: 'nope'})]), 'STATE_NOT_FOUND', {
      writes: f.writes,
    });
  } finally {
    f.close();
  }
});

test('several instruments that can fund are a choice of only the account’s own, labelled by type and currency; the choice is sent as a whole payload', async () => {
  const f = fixture({
    accounts: [mine, other],
    groups: [
      attachedGroup('funding_instruments', [
        fundingRow('fi1', mine),
        fundingRow('fi2', mine),
        fundingRow('fi3', mine, 'false'),
        fundingRow(foreignInstrument, other),
      ]),
    ],
  });
  try {
    const ops = [campaignOp({funding_instrument_id: 'fi2'}), campaignOp({name: 'Summer'})];
    const r = await f.prepare('campaigns', ops);
    assertRefused(r, 'X_FUNDING_INSTRUMENT_CHOICE_REQUIRED', {writes: f.writes});
    assert.deepEqual(
      r.error.details.candidates.map(c => [c.id, c.name]),
      [
        ['fi1', 'CREDIT_CARD USD'],
        ['fi2', 'CREDIT_CARD USD'],
      ],
    );
    assert.equal(r.error.details.field, 'funding_instrument_id');
    assert.deepEqual(r.meta.untrusted_paths, ['error.details.candidates']);
    assert.doesNotMatch(JSON.stringify(r), leaks);
    assert.doesNotMatch(JSON.stringify(r), new RegExp(sentinelCard + '|' + sentinelLimit + '|' + sentinelDebt));
    assert.equal(f.calls.length, 0, 'nothing was read before the choice');
    for (const c of r.error.details.candidates) {
      // Each call re-prepares the same batch with the choice made in the creates that left it out, and in no other.
      assert.deepEqual(
        c.next_call.arguments.arguments.payload.map(o => o.params.funding_instrument_id),
        ['fi2', c.id],
      );
      const chosen = ok(await f.call(c.next_call.tool, c.next_call.arguments));
      assert.equal(chosen.data.request.body[1].params.funding_instrument_id, c.id);
      assert.equal(chosen.data.found_automatically, undefined, 'an instrument the person chose is not "found"');
    }
  } finally {
    f.close();
  }
});

test('no instrument that can fund, a list never read and a list that did not finish say what X or AMCP lacks; nothing is read or sent', async () => {
  const cases = [
    [
      'none',
      [attachedGroup('funding_instruments', [fundingRow('fi3', mine, 'false'), fundingRow(foreignInstrument, other)])],
      /X lists no funding instrument that can fund a campaign for this ad account \(its funding instrument list/,
    ],
    [
      'never read',
      [],
      /AMCP has not read this account’s X funding instrument list yet\. Sync the login in Connections, then try again(?:\.|: [\w.]+\.)$/,
    ],
    [
      'unfinished',
      [
        attachedGroup('funding_instruments', [fundingRow('fi1', mine)], {
          complete: false,
          diagnostics: [{code: 'UPSTREAM_ERROR', account_id: mine}],
        }),
      ],
      /The last read of this account’s X funding instrument list did not finish/,
    ],
  ];
  for (const [label, groups, message] of cases) {
    const f = fixture({groups, accounts: [mine, other]});
    try {
      const r = await f.prepare('campaigns', [campaignOp()]);
      assertRefused(r, 'INVALID_X_ENTITY_BATCH', {writes: f.writes, message});
      assert.doesNotMatch(r.error.message, /must bind|administrator|provision/, label);
      assert.equal(f.calls.length, 0, label);
      assert.doesNotMatch(JSON.stringify(r), leaks, label);
    } finally {
      f.close();
    }
  }
});

test('an instrument that was attached and that X no longer lets fund is refused when the review reads it, and again at execute', async () => {
  // An X ID is letters and digits: `figone` passes the format check, so the review's own read of it is what refuses.
  const gone = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('figone', mine)])]});
  try {
    assertRefused(await gone.prepare('campaigns', [campaignOp()]), 'STATE_NOT_FOUND', {writes: gone.writes});
  } finally {
    gone.close();
  }
  // It could fund when it was attached; X now says it cannot.
  const spent = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi3', mine)])]});
  try {
    assertRefused(await spent.prepare('campaigns', [campaignOp()]), 'INVALID_X_ENTITY_BATCH', {
      writes: spent.writes,
      message: /Funding instrument fi3 cannot fund campaigns \(EXPIRED\)/,
    });
  } finally {
    spent.close();
  }
  const later = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi1', mine)])]});
  try {
    const p = ok(await later.prepare('campaigns', [campaignOp()]));
    later.state.funding.fi1.able_to_fund = false;
    assertRefused(await later.execute(p), ['INVALID_X_ENTITY_BATCH', 'STATE_CHANGED'], {writes: later.writes});
    assert.equal(later.writes(), 0);
  } finally {
    later.close();
  }
});

// ---- A line item's website tag ---------------------------------------------------------------------------------------------------------

test('a line item whose goal is a website conversion takes the one website tag X lists, after X’s list, read just now, names it', async () => {
  const f = fixture({
    accounts: [mine, other],
    groups: [attachedGroup('pixels', [tagRow('tag1', mine), tagRow(foreignTag, other)])],
  });
  try {
    const p = ok(await f.prepare('line_items', [lineOp()]));
    assert.equal(
      p.data.found_automatically.message,
      'X website tag tag1, found automatically: the platform lists it for this account (read GET /12/accounts/{account_id}/website_tags).',
    );
    assert.deepEqual(p.data.found_automatically.website_tag, {id: 'tag1', name: 'Tag tag1'});
    assert.equal(p.data.request.body[0].params.primary_web_event_tag, 'tag1');
    assert.equal(read(f, '/12/accounts/acct1/website_tags').length, 1, f.calls.join(', '));
    assert.doesNotMatch(JSON.stringify(p), leaks);
    ok(await f.execute(p));
    assert.equal(f.sent[0][0].params.primary_web_event_tag, 'tag1');
    // Another goal needs no tag: nothing is filled and X's tags are not asked about.
    const before = read(f, '/12/accounts/acct1/website_tags').length;
    const plain = ok(await f.prepare('line_items', [lineOp({goal: 'LINK_CLICKS'})]));
    assert.equal(plain.data.found_automatically, undefined);
    assert.equal(plain.data.request.body[0].params.primary_web_event_tag, undefined);
    // A tag the request names is never changed and never read.
    const typed = ok(await f.prepare('line_items', [lineOp({primary_web_event_tag: 'tag9'})]));
    assert.equal(typed.data.request.body[0].params.primary_web_event_tag, 'tag9');
    assert.equal(read(f, '/12/accounts/acct1/website_tags').length, before);
  } finally {
    f.close();
  }
});

test('a website tag that X no longer lists, or lists as deleted, or on a page AMCP does not read, is refused; several are a choice; none leaves the request as it was', async () => {
  // An X ID is letters and digits, so `taggone` passes the batch's format check: only the live list refuses it, with its own sentence.
  const stale = fixture({groups: [attachedGroup('pixels', [tagRow('taggone', mine)])]}),
    unconfirmed = {writes: stale.writes, message: /X did not confirm website tag taggone for this ad account just now/};
  try {
    assertRefused(await stale.prepare('line_items', [lineOp()]), 'INVALID_X_ENTITY_BATCH', unconfirmed);
    stale.state.tags = [{id: 'taggone', deleted: true}];
    assertRefused(await stale.prepare('line_items', [lineOp()]), 'INVALID_X_ENTITY_BATCH', unconfirmed);
    stale.state.tags = [];
    stale.state.tagsNext = 'more';
    assertRefused(await stale.prepare('line_items', [lineOp()]), 'INVALID_X_ENTITY_BATCH', unconfirmed);
  } finally {
    stale.close();
  }
  const several = fixture({
    accounts: [mine, other],
    groups: [attachedGroup('pixels', [tagRow('tag1', mine), tagRow('tag2', mine), tagRow(foreignTag, other)])],
  });
  try {
    const r = await several.prepare('line_items', [lineOp()]);
    assertRefused(r, 'X_WEBSITE_TAG_CHOICE_REQUIRED', {writes: several.writes});
    assert.deepEqual(
      r.error.details.candidates.map(c => c.id),
      ['tag1', 'tag2'],
    );
    assert.doesNotMatch(JSON.stringify(r), leaks);
    assert.equal(several.calls.length, 0);
    several.state.tags.push({id: 'tag2', deleted: false});
    for (const c of r.error.details.candidates) {
      const chosen = ok(await several.call(c.next_call.tool, c.next_call.arguments));
      assert.equal(chosen.data.request.body[0].params.primary_web_event_tag, c.id);
    }
  } finally {
    several.close();
  }
  // The tag is optional in AMCP's contract and X decides: none, a list never read and one that did not finish change nothing.
  for (const groups of [
    [attachedGroup('pixels', [tagRow(foreignTag, other)])],
    [],
    [
      attachedGroup('pixels', [tagRow('tag1', mine)], {
        complete: false,
        diagnostics: [{code: 'UPSTREAM_ERROR', account_id: mine}],
      }),
    ],
  ]) {
    const f = fixture({groups, accounts: [mine, other]});
    try {
      const p = ok(await f.prepare('line_items', [lineOp()]));
      assert.equal(p.data.found_automatically, undefined);
      assert.equal(p.data.request.body[0].params.primary_web_event_tag, undefined);
      assert.equal(read(f, '/12/accounts/acct1/website_tags').length, 0);
    } finally {
      f.close();
    }
  }
});

// ---- A catalog's promotable user ---------------------------------------------------------------------------------------------------------

const catalogCreate = (x, payload) => x.prepare('x_product_catalogs_post', payload);

test('a catalog that leaves its user out takes the one FULL promotable user X lists for the account, by the row’s user_id, and the review proves it', async () => {
  const x = catalogSetup({tenant: 'xrg-x-catalog', noCatalog: true});
  try {
    storeAttachments(x.store, 'xrg-x-catalog', 'x', [
      attachedGroup('profiles', [
        // The asset's own ID is the row's `id`; the user ID that the catalog takes is a fact beside it.
        userRow('pu3', '333', 'acct1'),
        userRow('pu2', '222', 'acct1', 'RETWEETS_ONLY'),
        userRow('pu8', null, 'acct1'),
        userRow('pu9', foreignUser, 'acct2'),
      ]),
    ]);
    const answer = await catalogCreate(x, {name: 'Riyadh shop'});
    assert.equal(answer.success, true, JSON.stringify(answer).slice(0, 900));
    assert.equal(
      answer.data.found_automatically.message,
      'X promotable user 333, found automatically: the platform lists it for this account (read GET /12/accounts/{account_id}/promotable_users).',
    );
    assert.deepEqual(answer.data.found_automatically.promotable_user, {id: '333'});
    assert.equal(answer.data.request.body.user_id, '333');
    assert.doesNotMatch(JSON.stringify(answer), /99900000000000777/);
    // The review read the account's FULL promotable users: the proof that stays.
    assert.ok(x.calls.some(c => c.path === '/12/accounts/acct1/promotable_users'));
    assert.equal((await x.execute(answer)).success, true);
    assert.deepEqual(x.calls.find(c => c.method === 'POST').body, {name: 'Riyadh shop', user_id: '333'});
  } finally {
    x.store.close();
  }
});

test('a user the request names is never changed; several FULL users are a choice of only those; none and a list never read say what X lacks', async () => {
  const x = catalogSetup({tenant: 'xrg-x-catalog', noCatalog: true});
  try {
    storeAttachments(x.store, 'xrg-x-catalog', 'x', [
      attachedGroup('profiles', [
        userRow('pu3', '333', 'acct1'),
        userRow('pu1', '111', 'acct1'),
        userRow('pu9', foreignUser, 'acct2'),
      ]),
    ]);
    const typed = await catalogCreate(x, {name: 'Typed', user_id: '333'});
    assert.equal(typed.success, true, JSON.stringify(typed).slice(0, 600));
    assert.equal(typed.data.found_automatically, undefined);
    const r = await catalogCreate(x, {name: 'Choose'});
    assertRefused(r, 'X_PROMOTABLE_USER_CHOICE_REQUIRED', {writes: x.writes});
    assert.deepEqual(
      r.error.details.candidates.map(c => c.id),
      ['333', '111'],
    );
    assert.equal(r.error.details.field, 'user_id');
    assert.doesNotMatch(JSON.stringify(r), /99900000000000777|pu9/);
    for (const c of r.error.details.candidates) {
      assert.equal(c.next_call.arguments.arguments.payload.user_id, c.id);
      assert.equal(c.next_call.arguments.arguments.payload.name, 'Choose');
    }
    // 111 already has a catalog: X allows one per user, which the review's own read says, whoever chose it.
    const chosen = await x.service.call(
      r.error.details.candidates[1].next_call.tool,
      r.error.details.candidates[1].next_call.arguments,
      x.actor,
    );
    assertRefused(chosen, 'CONFIGURATION_EXISTS', {writes: x.writes});
    // None of the account's FULL users (a row of a RETWEETS_ONLY user, a deleted one and one with no user ID are never candidates).
    storeAttachments(x.store, 'xrg-x-catalog', 'x', [
      attachedGroup('profiles', [userRow('pu2', '222', 'acct1', 'RETWEETS_ONLY'), userRow('pu8', null, 'acct1')]),
    ]);
    assertRefused(await catalogCreate(x, {name: 'None'}), 'INVALID_X_CATALOG', {
      writes: x.writes,
      message: /X lists no FULL promotable user for this ad account \(its promotable user list\)/,
    });
    storeAttachments(x.store, 'xrg-x-catalog', 'x', []);
    assertRefused(await catalogCreate(x, {name: 'Never read'}), 'INVALID_X_CATALOG', {
      writes: x.writes,
      message:
        /AMCP has not read this account’s X promotable user list yet\. Sync the login in Connections, then try again(?:\.|: [\w.]+\.)$/,
    });
  } finally {
    x.store.close();
  }
});

test('a user that was attached and that X no longer lists as a FULL promotable user is refused by the review’s own read', async () => {
  const x = catalogSetup({tenant: 'xrg-x-catalog', noCatalog: true});
  try {
    storeAttachments(x.store, 'xrg-x-catalog', 'x', [attachedGroup('profiles', [userRow('pu4', '444', 'acct1')])]);
    assertRefused(await catalogCreate(x, {name: 'Stale'}), 'STATE_TARGET_MISMATCH', {writes: x.writes});
  } finally {
    x.store.close();
  }
});

// ---- A member limited to one ad account ----------------------------------------------------------------------------------------------------

test('a member limited to one ad account fills from that account’s own attachments, and learns nothing of the other’s in any answer', async () => {
  const f = fixture({
    accounts: [mine, other],
    limited: true,
    groups: [
      attachedGroup('funding_instruments', [fundingRow('fi1', mine), fundingRow(foreignInstrument, other)]),
      attachedGroup('pixels', [tagRow('tag1', mine), tagRow(foreignTag, other)]),
    ],
  });
  try {
    const campaigns = ok(await f.prepare('campaigns', [campaignOp()])),
      lines = ok(await f.prepare('line_items', [lineOp()]));
    for (const p of [campaigns, lines]) assert.doesNotMatch(JSON.stringify(p), leaks);
    assert.equal(campaigns.data.request.body[0].params.funding_instrument_id, 'fi1');
    assert.equal(lines.data.request.body[0].params.primary_web_event_tag, 'tag1');
    // The other ad account is outside the set: its create with the instrument left out is refused with no candidate, count or ID of it.
    const foreign = await f.prepare('campaigns', [campaignOp()], other);
    assertRefused(foreign, 'INVALID_X_ENTITY_BATCH', {writes: f.writes});
    assert.doesNotMatch(JSON.stringify(foreign), leaks);
    assert.doesNotMatch(JSON.stringify(foreign), /fi1/);
    // Two for this account and one for the other: only this account's are listed.
    storeAttachments(f.store, tenant, 'x', [
      attachedGroup('funding_instruments', [
        fundingRow('fi1', mine),
        fundingRow('fi2', mine),
        fundingRow(foreignInstrument, other),
      ]),
    ]);
    const several = await f.prepare('campaigns', [campaignOp()]);
    assertRefused(several, 'X_FUNDING_INSTRUMENT_CHOICE_REQUIRED', {writes: f.writes});
    assert.deepEqual(
      several.error.details.candidates.map(c => c.id),
      ['fi1', 'fi2'],
    );
    assert.doesNotMatch(JSON.stringify(several), leaks);
  } finally {
    f.close();
  }
});

test('an inspect looks nothing up: a campaign with no instrument is the batch check’s refusal still', async () => {
  const f = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi1', mine)])]});
  try {
    const r = await f.prepare('campaigns', [campaignOp()], mine, 'inspect');
    assert.equal(r.data?.error?.code ?? r.error?.code, 'INVALID_X_ENTITY_BATCH', JSON.stringify(r).slice(0, 600));
    assert.equal(r.data?.found_automatically, undefined);
    assert.equal(f.calls.length, 0);
  } finally {
    f.close();
  }
});
