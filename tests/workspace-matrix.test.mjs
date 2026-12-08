// r25-m11-matrix (R2.5 M11, acceptance 1 and 4): the workspace matrix answers "which of my accounts can I read and write now" for sixty
// accounts on three logins in at most three pages, from AMCP's own records, and sends no provider request. Each column is an existing
// source (truthful readiness, the credential health AMCP recorded, the rate governor, verified-write receipts, the provider access
// register and the spend-cap currency table); an answer AMCP cannot give is `unknown` and never counts as `yes`; a member limited to a
// client access set sees that set alone; an account a login reaches that nothing binds is shown to an administrator only. Cap currency
// (acceptance 4): an account whose currency AMCP cannot convert for a spend cap (KWD and OMR today) says `currency_unconvertible` on its
// row and in `check`, which reports it and refuses nothing new. `account_ids` (r25-m11-matrix-lookup, MT8) asks about named accounts instead
// of paging through every one: its tests are the last ones of this file. Every ID here is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Ajv} from 'ajv';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {resolveAccountMetadata} from '../dist/src/account-metadata.js';
import {metaCurrencyOffset, setMetaCurrencyOffsetsForTest, spendCapConversion} from '../dist/src/budget-units.js';
import {callEffects} from '../dist/src/call-effects.js';
import {recordAuthorized, recordRefreshFailed} from '../dist/src/connection-health.js';
import {providerAccessStatus} from '../dist/src/provider-access.js';
import {readinessLifetimeMs} from '../dist/src/readiness.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {leakPattern} from './helpers/whole-id.mjs';

const tenantId = 'matrix',
  admin = {tenantId, userId: 'owner', role: 'admin'},
  operator = {tenantId, userId: 'operator', role: 'operator'},
  reader = {tenantId, userId: 'viewer', role: 'reader'},
  minute = 60000,
  day = 86400000,
  start = 1800000000000,
  range = (first, count) => Array.from({length: count}, (_, i) => String(first + i)),
  metaIds = range(10001, 20),
  ga4Ids = range(20001, 20),
  redditIds = range(30001, 20),
  google = scope => 'https://www.googleapis.com/auth/' + scope,
  columns = [
    'provider',
    'gateway',
    'connection_id',
    'account_id',
    'account_name',
    'connected',
    'currency',
    'read',
    'read_reason',
    'write',
    'write_reason',
    'credential',
    'cooldown',
    'rate_limit',
    'provider_access',
    'evidence_age',
    'spend_cap',
    'next_call',
  ];

/**
 * One workspace with synthetic providers: Meta and Google Analytics answer an account read as `answers` says (currency, name, extra
 * response headers, or a refusing status, by account); any other route throws. The clock is mocked, so every age is exact.
 */
function world(t, {allowWrites = true} = {}) {
  t.mock.timers.enable({apis: ['Date'], now: start});
  const store = new Store(':memory:', Buffer.alloc(32, 91).toString('base64')),
    requests = [],
    answers = {currency: {}, name: {}, headers: {}, status: {}};
  t.after(() => store.close());
  const transport = new NativeTransport(
      async input => {
        const url = new URL(String(input)),
          account = /\/(?:act_|properties\/)(\d+)/.exec(url.pathname)?.[1],
          status = answers.status[account];
        requests.push(url.origin + url.pathname);
        if (status) return Response.json({error: {code: status, message: 'Synthetic refusal'}}, {status});
        if (account !== undefined && url.origin === 'https://graph.facebook.com')
          return Response.json(
            {
              id: 'act_' + account,
              name: answers.name[account] ?? 'Synthetic ' + account,
              currency: answers.currency[account] ?? 'USD',
              timezone_name: 'UTC',
            },
            {headers: answers.headers[account] ?? {}},
          );
        if (account !== undefined && url.origin === 'https://analyticsadmin.googleapis.com')
          return Response.json({name: 'properties/' + account, currencyCode: 'USD', timeZone: 'UTC'});
        throw Error('Unexpected synthetic provider route: ' + url.href);
      },
      async () => {},
    ),
    service = new MirrorService(new Registry(), store, transport, undefined, {
      allowWrites,
      requireBeforeState: true,
      maxBudgetChange: 0,
    });
  const call = (input, actor = admin) => service.call('amcp_workspace', input, actor),
    ok = async (input, actor) => {
      const r = await call(input, actor);
      assert.equal(r.success, true, JSON.stringify(r).slice(0, 1200));
      return r.data;
    },
    add = (id, gateway, accounts, extra = {}) =>
      store.putConnection(
        admin,
        {id, tenantId, gateway, accounts, writeAccounts: accounts, enabled: true, label: id, scopes: [], ...extra},
        {accessToken: 'synthetic-' + id},
      ),
    current = id => store.listConnections(tenantId).find(c => c.id === id),
    // What Meta's permissions read returned for a login: its write permission is known only then (CON-03).
    grant = (id, granted) =>
      store.putDocument(tenantId, 'website_connection', id, {
        platform: 'synthetic',
        createdAt: 1,
        grants: {
          source: 'permissions_endpoint',
          known: true,
          granted,
          declined: [],
          expired: [],
          checked_at: Date.now(),
        },
      }),
    // The one exact account read that saves the shared evidence, with the write prerequisites listed.
    live = (connection_id, account_id) =>
      ok({action: 'check', connection_id, account_id, live: true, requirements: {write: true}});
  return {store, service, requests, answers, call, ok, add, current, grant, live, tick: ms => t.mock.timers.tick(ms)};
}

/**
 * Sixty accounts on three logins. Meta (10001-10020, credential healthy) holds the whole range of answers: a plain account, one with
 * no write grant, an owner's e-mail address as its name, a 42 percent usage, BHD, an evidence older than 15 minutes (10007), an account
 * never read (10008), a throttled one (10009), KWD (10010) and OMR (10016). Google Analytics (20001-20020, no credential health
 * recorded) has one read, one refused read and eighteen accounts never read. Reddit (30001-30020) is a login the provider rejected.
 * At the moment of asking, the live reads are five minutes old, 10007's twenty-one, and a verified write of 10001 is three hours older.
 */
async function sixty(t) {
  const w = world(t);
  w.add('meta', 'meta_native_action', metaIds, {
    scopes: ['ads_read', 'ads_management'],
    writeAccounts: metaIds.filter(id => id !== '10002'),
  });
  w.grant('meta', ['ads_read', 'ads_management']);
  w.add('ga4', 'ga4_native_action', ga4Ids, {scopes: [google('analytics.readonly')]});
  w.add('reddit', 'reddit_native_action', redditIds, {scopes: ['adsread', 'adsedit']});
  recordAuthorized(w.store, w.current('meta'), {accessToken: 'synthetic', expiresAt: start + 30 * day});
  recordRefreshFailed(w.store, w.current('reddit'), {}, {code: 'INVALID_GRANT', http_status: 400, grantRejected: true});
  Object.assign(w.answers.currency, {10005: 'BHD', 10010: 'KWD', 10016: 'OMR'});
  w.answers.name[10003] = 'owner@example.test';
  w.answers.headers[10004] = {'x-ad-account-usage': JSON.stringify({acc_id_util_pct: 42, reset_time_duration: 100})};
  w.answers.headers[10009] = {
    'x-business-use-case-usage': JSON.stringify({
      10009: [
        {
          type: 'ads_management',
          call_count: 100,
          total_cputime: 25,
          total_time: 25,
          estimated_time_to_regain_access: 12,
        },
      ],
    }),
  };
  w.answers.status[20002] = 404;
  await w.live('meta', '10007');
  w.tick(readinessLifetimeMs + minute);
  for (const id of ['10001', '10002', '10003', '10004', '10005', '10006', '10009', '10010', '10016'])
    await w.live('meta', id);
  for (const id of ['20001', '20002']) await w.live('ga4', id);
  w.store.putDocument(tenantId, 'write_verification', 'review-1', {
    connection_id: 'meta',
    account_id: '10001',
    status: 'verified',
    checked_at: Date.now() - 3 * 60 * minute,
    action: 'update_budget',
  });
  w.tick(5 * minute);
  return w;
}

/** Every page of one matrix read, each fetched with the next_call the page before it offered. */
async function pagesOf(w, input = {}, actor = admin) {
  const pages = [await w.ok({action: 'matrix', ...input}, actor)];
  while (pages.at(-1).has_more) {
    const next = pages.at(-1).next_call;
    assert.equal(next.tool, 'amcp_workspace');
    pages.push(await w.ok(next.arguments, actor));
    assert.ok(pages.length <= 100, 'the pages never end');
  }
  return pages;
}
const rowsOf = pages => pages.flatMap(p => p.rows);

test('sixty accounts on three logins are answered in at most three pages, with no provider request', async t => {
  const w = await sixty(t),
    sent = w.requests.length,
    refreshes = [],
    order = [...ga4Ids, ...metaIds, ...redditIds],
    byLimit = new Map();
  // A stale discovery listing is refreshed in the background (provider traffic) by other readers of an account's metadata: not by this.
  w.store.attachmentsRead = c => refreshes.push(c.id);
  for (const limit of [undefined, 25, 100]) {
    const pages = await pagesOf(w, limit === undefined ? {} : {limit});
    byLimit.set(limit, pages);
    assert.ok(pages.length <= 3, 'limit ' + limit + ' needs ' + pages.length + ' calls');
    pages.forEach((page, i) => {
      assert.equal(page.record_kind, 'workspace_matrix');
      assert.equal(page.network_requests, 0);
      assert.equal(page.total, 60);
      assert.equal(page.returned, page.rows.length);
      assert.equal(page.has_more, i < pages.length - 1);
      assert.equal(page.next_cursor === null, !page.has_more);
      assert.equal(Object.hasOwn(page, 'next_call'), page.has_more);
    });
    assert.deepEqual(
      rowsOf(pages).map(r => r.account_id),
      order,
      'limit ' + limit + ': every account once, by provider, login and account',
    );
  }
  assert.deepEqual(
    [...byLimit.values()].map(pages => pages.map(p => p.returned)),
    [[50, 10], [25, 25, 10], [60]],
  );
  // The next page is a call a client makes as it stands, and it reads nothing from a provider.
  const first = byLimit.get(25)[0];
  assert.deepEqual(first.next_call.arguments, {action: 'matrix', limit: 25, cursor: first.next_cursor});
  assert.deepEqual(first.next_call.effects, {provider_requests: 'none', saves: [], advertising_writes: 0});
  assert.equal(w.requests.length, sent, 'the matrix sent no provider request');
  assert.deepEqual(refreshes, [], 'and started no background refresh of a discovery listing');
  // Control: any other reader of the account metadata does start it, so the empty list above is no accident.
  resolveAccountMetadata(w.store, tenantId, w.current('meta'), '10001');
  assert.deepEqual(refreshes, ['meta']);
  // Another workspace's login is no part of this one's answer, and its own administrator sees it alone.
  const other = {tenantId: 'other-matrix', userId: 'owner', role: 'admin'};
  w.store.putConnection(
    other,
    {
      id: 'foreign',
      tenantId: other.tenantId,
      gateway: 'meta_native_action',
      accounts: ['99999'],
      writeAccounts: [],
      enabled: true,
      label: 'foreign',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  assert.deepEqual(
    (await w.ok({action: 'matrix'}, other)).rows.map(r => r.account_id),
    ['99999'],
  );
  assert.doesNotMatch(JSON.stringify(rowsOf(byLimit.get(100))), leakPattern(/foreign/, '99999'));
});

test('every column says what AMCP knows and what it does not, and an unknown is never counted as yes', async t => {
  const w = await sixty(t),
    sent = w.requests.length,
    rows = rowsOf(await pagesOf(w, {limit: 100})),
    row = id => rows.find(r => r.account_id === id);
  // What each kind of account shows (account IDs are unique across the three logins).
  const facts = {
    10001: {
      read: 'yes',
      write: 'yes',
      credential: 'healthy',
      cooldown: null,
      currency: 'USD',
      account_name: 'Synthetic 10001',
      rate_limit: {state: 'unknown'},
      spend_cap: 'convertible',
      evidence_age: {read_ms: 5 * minute, verified_write_ms: 3 * 60 * minute + 5 * minute},
      next_call: null,
    },
    10002: {read: 'yes', write: 'no'},
    10003: {read: 'yes', write: 'yes', account_name: null},
    10004: {read: 'yes', write: 'yes', rate_limit: {state: 'ok', usage_pct: 42}},
    10005: {currency: 'BHD', spend_cap: 'convertible'},
    10007: {read: 'unknown', write: 'unknown', evidence_age: {read_ms: 21 * minute, verified_write_ms: null}},
    10008: {
      read: 'unknown',
      write: 'unknown',
      account_name: null,
      currency: null,
      spend_cap: 'unknown',
      evidence_age: {read_ms: null, verified_write_ms: null},
    },
    10009: {read: 'no', write: 'no', cooldown: new Date(start + 28 * minute).toISOString()},
    20001: {read: 'yes', credential: 'unknown', rate_limit: {state: 'not_exposed'}, spend_cap: 'not_applicable'},
    20002: {read: 'no', write: 'no'},
    20003: {read: 'unknown', write: 'unknown'},
    30001: {read: 'no', write: 'no', credential: 'reauthorization_required'},
  };
  for (const [id, want] of Object.entries(facts))
    for (const [column, value] of Object.entries(want)) assert.deepEqual(row(id)[column], value, id + ' ' + column);
  // The throttle is shown with when it ends and when it was last seen; the owner's address is shown nowhere.
  assert.equal(row('10009').rate_limit.state, 'cooling');
  assert.equal(row('10009').rate_limit.usage_pct, 100);
  assert.equal(row('10009').rate_limit.last_throttle_at, new Date(start + 16 * minute).toISOString());
  assert.doesNotMatch(JSON.stringify(rows), /@/);
  // Each answer says why.
  assert.match(row('10002').write_reason, /no write grant/);
  assert.match(row('10007').read_reason, /older than 15 minutes/);
  assert.match(row('10008').read_reason, /No account read is on record/);
  assert.ok(row('10009').read_reason.includes(row('10009').cooldown), 'a cooldown says until when');
  assert.match(row('20002').read_reason, /The provider refused the exact account read/);
  assert.match(row('30001').read_reason, /provider rejected this login/);
  assert.match(row('30001').credential_reason, /provider rejected this login/);
  const allowed = ['undeclared', 'approved', 'applied', 'denied', 'not_needed', 'mixed'];
  for (const r of rows) {
    for (const column of columns) assert.ok(Object.hasOwn(r, column), r.account_id + ' lacks ' + column);
    assert.equal(r.connected, true);
    assert.ok(r.read_reason.length > 0 && r.write_reason.length > 0, r.account_id + ' gives no reason');
    // The access register is shown as it stands; today most providers declare nothing.
    assert.ok(allowed.includes(r.provider_access));
    assert.equal(r.provider_access, providerAccessStatus(r.gateway));
  }
  // Each column holds known and unknown rows in this world.
  const seen = key => [
    ...new Set(rows.map(r => (r[key] !== null && typeof r[key] === 'object' ? r[key].state : r[key]))),
  ];
  assert.deepEqual(seen('read').sort(), ['no', 'unknown', 'yes']);
  assert.deepEqual(seen('write').sort(), ['no', 'unknown', 'yes']);
  assert.deepEqual(seen('credential').sort(), ['healthy', 'reauthorization_required', 'unknown']);
  assert.deepEqual(seen('rate_limit').sort(), ['cooling', 'not_exposed', 'ok', 'unknown']);
  assert.deepEqual(seen('spend_cap').sort(), ['convertible', 'currency_unconvertible', 'not_applicable', 'unknown']);
  assert.deepEqual(seen('cooldown').filter(Boolean).length, 1);
  assert.equal(w.requests.length, sent, 'the matrix sent no provider request');
  // A yes is never more than a live check says: each row that reads is read again (one request each), and the check is ready exactly
  // where the row says it can write.
  const readable = rows.filter(r => r.read === 'yes');
  for (const r of readable) {
    const c = await w.live(r.connection_id, r.account_id);
    assert.equal(c.live_read, true, r.account_id);
    assert.equal(c.ready, r.write === 'yes', r.account_id);
  }
  assert.equal(w.requests.length - sent, readable.length);
  // An account read of a login as it was is no evidence for the login as it is: once its permissions change, no row of it is a yes.
  w.store.updateConnection(admin, {...w.current('meta'), scopes: ['ads_read']});
  const changed = rowsOf(await pagesOf(w, {connection_id: 'meta', limit: 100}));
  assert.equal(changed.length, 20);
  assert.deepEqual(
    changed.filter(r => r.read === 'yes' || r.write === 'yes'),
    [],
  );
  assert.match(changed.find(r => r.account_id === '10001').read_reason, /No account read is on record/);
});

test('a spend cap in a currency AMCP cannot convert is reported by the row and by check, and nothing is refused for it', async t => {
  // The premise, from the pinned Meta currency table: neither Kuwaiti dinar nor Omani rial has an offset, the US dollar has one.
  assert.equal(metaCurrencyOffset('KWD'), undefined);
  assert.equal(metaCurrencyOffset('OMR'), undefined);
  assert.equal(metaCurrencyOffset('USD'), 100);
  const w = await sixty(t),
    rows = rowsOf(await pagesOf(w, {limit: 100})),
    row = id => rows.find(r => r.account_id === id);
  for (const [id, currency] of [
    ['10010', 'KWD'],
    ['10016', 'OMR'],
  ]) {
    const r = row(id);
    assert.equal(r.currency, currency);
    assert.equal(r.spend_cap, 'currency_unconvertible');
    assert.match(r.spend_cap_reason, /cap currency unconvertible/);
    // Reporting only: the account is as readable and writable as any other, and its checks, stored and live, block nothing.
    assert.deepEqual([r.read, r.write, r.next_call], ['yes', 'yes', null]);
    for (const live of [false, true]) {
      const c = await w.ok({action: 'check', connection_id: 'meta', account_id: id, live, requirements: {write: true}});
      assert.equal(c.spend_cap, 'currency_unconvertible');
      assert.equal(c.currency, currency);
      assert.match(c.spend_cap_reason, /cap currency unconvertible/);
      assert.equal(c.blocked, false);
      if (live) assert.equal(c.ready, true);
    }
  }
  // A currency the table lists (the US dollar, and the Bahraini dinar, which has three decimals like the two it lacks) says convertible
  // and gives no reason; its check carries nothing new, and an account whose currency AMCP has not read says so.
  for (const id of ['10001', '10005']) {
    assert.equal(row(id).spend_cap, 'convertible');
    assert.equal(Object.hasOwn(row(id), 'spend_cap_reason'), false);
    const c = await w.ok({action: 'check', connection_id: 'meta', account_id: id, requirements: {write: true}});
    assert.deepEqual(
      ['spend_cap', 'spend_cap_reason', 'currency'].filter(key => Object.hasOwn(c, key)),
      [],
    );
  }
  assert.equal(row('10008').spend_cap, 'unknown');
  assert.match(row('10008').spend_cap_reason, /currency is not recorded/);
});

test('a row that is not ready names the call that fixes or explains it, and the call works', async t => {
  const w = await sixty(t),
    rows = rowsOf(await pagesOf(w, {limit: 100})),
    row = id => rows.find(r => r.account_id === id),
    args = id => row(id).next_call.arguments,
    check = (connection_id, account_id, extra = {}) => ({
      action: 'check',
      connection_id,
      account_id,
      requirements: {write: true},
      ...extra,
    });
  // A row that is ready asks for nothing; every other row says what to do and gives a call.
  for (const r of rows) {
    const ready = r.read === 'yes' && r.write === 'yes';
    assert.equal(r.next_call === null, ready, r.account_id);
    assert.equal(Object.hasOwn(r, 'next_step'), !ready, r.account_id);
    if (!ready) {
      assert.equal(r.next_call.tool, 'amcp_workspace', r.account_id);
      assert.ok(r.next_step.length > 0, r.account_id);
    }
  }
  // An account never read, and one whose read is stale, is read live with its write prerequisites listed (one provider request).
  for (const id of ['10008', '10007']) {
    assert.deepEqual(args(id), check('meta', id, {live: true}));
    assert.equal(row(id).next_call.effects.provider_requests, 'read_only');
  }
  // A missing write grant, a refused read and a cooldown are explained by the stored check: it reads no provider.
  for (const [connection, id] of [
    ['meta', '10002'],
    ['meta', '10009'],
    ['ga4', '20002'],
  ]) {
    assert.deepEqual(args(id), check(connection, id));
    assert.equal(row(id).next_call.effects.provider_requests, 'none');
  }
  assert.match(row('10009').next_step, /Wait until the cooldown ends/);
  // A login the provider rejected is fixed in Connections, once for all of its accounts, and never by checking one.
  assert.deepEqual(args('30001'), {action: 'dashboard', sections: ['connections'], connection_id: 'reddit'});
  assert.match(row('30001').next_step, /reauthorize this login in place from Connections/);
  assert.equal(row('30001').next_call.effects.provider_requests, 'none');
  // Every row sends one of three calls, and each is a call this deployment answers: the live one sends one request and saves the evidence.
  const kinds = new Set(
    rows
      .filter(r => r.next_call)
      .map(r =>
        [r.next_call.arguments.action, r.next_call.arguments.live === true, r.next_call.arguments.sections].join('|'),
      ),
  );
  assert.deepEqual([...kinds].sort(), ['check|false|', 'check|true|', 'dashboard|false|connections']);
  for (const id of ['10007', '10008', '10002', '30001']) {
    const before = w.requests.length;
    await w.ok(args(id));
    assert.equal(w.requests.length - before, args(id).live === true ? 1 : 0, id);
  }
  // The two accounts that were read live are now a yes, with fresh evidence; the stored check changed nothing.
  const fixed = await w.ok({action: 'matrix', gateway: 'meta', limit: 100}),
    after = id => fixed.rows.find(r => r.account_id === id);
  for (const id of ['10007', '10008']) {
    assert.deepEqual([after(id).read, after(id).write, after(id).next_call], ['yes', 'yes', null], id);
    assert.equal(after(id).evidence_age.read_ms, 0, id);
  }
  assert.deepEqual([after('10002').read, after('10002').write], ['yes', 'no']);
});

test('filters, page size and cursors: a cursor continues one read only, and the last page ends it', async t => {
  const w = await sixty(t),
    sent = w.requests.length,
    order = [...ga4Ids, ...metaIds, ...redditIds];
  // Filters: a gateway (or the platform's name) and a connection.
  for (const input of [{gateway: 'meta'}, {gateway: 'meta_native_action'}, {connection_id: 'meta'}]) {
    const pages = await pagesOf(w, {...input, limit: 7});
    assert.deepEqual(
      rowsOf(pages).map(r => r.account_id),
      metaIds,
      JSON.stringify(input),
    );
    assert.deepEqual(
      pages.map(p => p.returned),
      [7, 7, 6],
    );
    assert.deepEqual(pages[0].filters, input);
    assert.deepEqual(pages[0].next_call.arguments, {
      action: 'matrix',
      ...input,
      limit: 7,
      cursor: pages[0].next_cursor,
    });
  }
  const mismatch = await w.ok({action: 'matrix', gateway: 'meta', connection_id: 'ga4'});
  assert.deepEqual(
    [mismatch.total, mismatch.returned, mismatch.rows, mismatch.has_more, mismatch.next_cursor],
    [0, 0, [], false, null],
  );
  // The last page ends the read whether the pages divide the rows or not.
  for (const [limit, sizes] of [
    [20, [20, 20, 20]],
    [59, [59, 1]],
    [60, [60]],
    [1, Array(60).fill(1)],
  ]) {
    const pages = await pagesOf(w, {limit});
    assert.deepEqual(
      pages.map(p => p.returned),
      sizes,
      'limit ' + limit,
    );
    assert.deepEqual(pages.at(-1).next_cursor, null);
    assert.equal(Object.hasOwn(pages.at(-1), 'next_call'), false);
    assert.deepEqual(
      rowsOf(pages).map(r => r.account_id),
      order,
    );
  }
  // A cursor is the continuation of one read: the same page again gives the same answer, from where the first page stopped.
  const first = await w.ok({action: 'matrix', limit: 25}),
    again = {action: 'matrix', limit: 25, cursor: first.next_cursor},
    second = await w.ok(again);
  assert.deepEqual(await w.ok(again), second);
  assert.deepEqual(
    second.rows.map(r => r.account_id),
    order.slice(25, 50),
  );
  // Another page size, another filter, another person, a cursor of nobody's: all start again without one.
  for (const [input, actor] of [
    [{limit: 30, cursor: first.next_cursor}, admin],
    [{limit: 25, gateway: 'meta', cursor: first.next_cursor}, admin],
    [{limit: 25, cursor: first.next_cursor}, operator],
    [{cursor: 'not-a-cursor'}, admin],
  ])
    assertRefused(await w.call({action: 'matrix', ...input}, actor), 'INVALID_CURSOR');
  // The arguments the matrix does not take, or takes within bounds.
  assertRefused(await w.call({action: 'matrix', limit: 0}), 'INVALID_ARGUMENT');
  assertRefused(await w.call({action: 'matrix', limit: 101}), 'INVALID_ARGUMENT');
  assertRefused(await w.call({action: 'matrix', offset: 5}), 'INVALID_ARGUMENT', {message: /next_cursor/});
  const unknownGateway = await w.call({action: 'matrix', gateway: 'nowhere'});
  assertRefused(unknownGateway, 'INVALID_ARGUMENT');
  assert.ok(unknownGateway.error.details.allowed.includes('meta'), 'the refusal lists the names it takes');
  assertRefused(await w.call({action: 'matrix', connection_id: 'nowhere'}), 'CONNECTION_NOT_FOUND');
  assert.equal(w.requests.length, sent);
});

/**
 * Two Meta logins and a Google Analytics login of one workspace, and what their discovery lists beyond the selection: two Meta accounts
 * (one in KWD) and one property that nothing binds. A client access set binds one Meta account and one property.
 */
function visibility(t) {
  const w = world(t);
  w.add('meta', 'meta_native_action', ['10001', '10002', '10003'], {scopes: ['ads_read']});
  w.add('meta-two', 'meta_native_action', ['10095'], {scopes: ['ads_read']});
  w.add('ga4', 'ga4_native_action', ['20001', '20002'], {scopes: [google('analytics.readonly')]});
  const listing = assets => ({
    groups: [
      {
        kind: 'ad_accounts',
        complete: true,
        assets: assets.map(([id, name, currency]) => ({id, kind: 'ad_accounts', name, currency, source: 'vendor'})),
      },
    ],
    selected: [],
    lastSync: Date.now(),
  });
  w.store.putDocument(
    tenantId,
    'website_assets',
    'meta',
    listing([
      ['act_10001', 'Alpha shop'],
      ['act_10002', 'Bravo shop'],
      ['act_10003', 'Charlie shop'],
      ['act_10091', 'Delta unselected', 'KWD'],
      ['act_10092', 'Echo unselected'],
    ]),
  );
  w.store.putDocument(
    tenantId,
    'website_assets',
    'ga4',
    listing([
      ['20001', 'Foxtrot site'],
      ['20002', 'Golf site'],
      ['20091', 'Hotel unselected'],
    ]),
  );
  const set = saveAccessSet(w.store, admin, {
    name: 'Client one',
    bindings: [
      {gateway: 'meta_native_action', connection_id: 'meta', account_id: '10002'},
      {gateway: 'ga4_native_action', connection_id: 'ga4', account_id: '20001'},
    ],
  });
  return {w, client: {tenantId, userId: 'client', role: 'operator', accessSetId: String(set.id)}};
}

test('a member limited to a client access set sees that set alone, and an administrator alone sees what no selection binds', async t => {
  const {w, client} = visibility(t),
    sent = w.requests.length,
    id = r => r.connection_id + ':' + r.account_id,
    bound = ['ga4:20001', 'ga4:20002', 'meta:10001', 'meta:10002', 'meta:10003', 'meta-two:10095'],
    unbound = ['ga4:20091', 'meta:10091', 'meta:10092'],
    hidden = leakPattern(/Delta|Echo|Hotel unselected/, '10091', '10092', '20091');
  // An administrator without a set: every bound account, then each account a login reaches that nothing binds, as not connected.
  const everything = await w.ok({action: 'matrix'});
  assert.deepEqual(everything.rows.map(id), [...bound, ...unbound]);
  assert.equal(everything.not_connected, 3);
  for (const r of everything.rows.filter(r => !r.connected)) {
    assert.deepEqual([r.read, r.write], ['no', 'no']);
    assert.match(r.read_reason, /Not selected for this login/);
    assert.deepEqual(r.next_call, {website_path: '/connections'});
    assert.equal(r.evidence_age, null);
  }
  const delta = everything.rows.find(r => r.account_id === '10091');
  assert.deepEqual(
    [delta.account_name, delta.currency, delta.spend_cap],
    ['Delta unselected', 'KWD', 'currency_unconvertible'],
  );
  assert.equal(everything.rows.find(r => r.account_id === '10002').account_name, 'Bravo shop');
  // Everyone else without a set sees the bound accounts and a count, and learns nothing of the rest.
  for (const actor of [operator, reader]) {
    const answer = await w.ok({action: 'matrix'}, actor);
    assert.deepEqual(answer.rows.map(id), bound, actor.role);
    assert.ok(answer.rows.every(r => r.connected));
    assert.equal(answer.not_connected, 3);
    assert.equal(answer.total, 6);
    assert.doesNotMatch(JSON.stringify(answer), hidden);
  }
  // A member limited to a set sees that set alone: no other account, no other login, no count of what is not bound.
  const limited = await w.ok({action: 'matrix'}, client);
  assert.deepEqual(limited.rows.map(id), ['ga4:20001', 'meta:10002']);
  assert.equal(limited.total, 2);
  assert.equal(Object.hasOwn(limited, 'not_connected'), false);
  assert.deepEqual(
    limited.rows.map(r => r.account_name),
    ['Foxtrot site', 'Bravo shop'],
  );
  assert.doesNotMatch(
    JSON.stringify(limited),
    leakPattern(
      /Alpha|Charlie|Golf|Delta|Echo|Hotel|meta-two/,
      '10001',
      '10003',
      '10091',
      '10092',
      '10095',
      '20002',
      '20091',
    ),
  );
  // A login outside the set is as unknown to them as one that does not exist, and a cursor of the administrator is of no use to them.
  assertRefused(await w.call({action: 'matrix', connection_id: 'meta-two'}, client), 'CONNECTION_NOT_FOUND');
  assertRefused(await w.call({action: 'matrix', connection_id: 'nowhere'}, client), 'CONNECTION_NOT_FOUND');
  const paged = await w.ok({action: 'matrix', limit: 4});
  assertRefused(await w.call({action: 'matrix', limit: 4, cursor: paged.next_cursor}, client), 'INVALID_CURSOR');
  // The administrator reads the same pages for every login: the last page holds what no selection binds.
  assert.deepEqual(rowsOf(await pagesOf(w, {limit: 4})).map(id), [...bound, ...unbound]);
  assert.equal(w.requests.length, sent);
});

/**
 * Logins in the states a credential, a role or a deployment puts them in: a login read live (40001, healthy), one whose permissions Meta
 * has not confirmed (40002), a disabled one (40003), a renewable one whose renewal failed after its access token lapsed (40004), one AMCP
 * cannot renew whose access token lapsed (40005), one whose renewal failed while its access token still holds (40006), and a Sheets
 * destination, which is no advertising account.
 */
async function states(t, options) {
  const w = world(t, options),
    renewable = {
      accessToken: 'synthetic',
      refreshToken: 'synthetic-refresh',
      clientId: 'client',
      clientSecret: 'secret',
    },
    failed = {code: 'TOKEN_REFRESH_FAILED', http_status: 503, grantRejected: false};
  w.add('ok', 'meta_native_action', ['40001'], {scopes: ['ads_read', 'ads_management']});
  w.grant('ok', ['ads_read', 'ads_management']);
  w.add('unconfirmed', 'meta_native_action', ['40002'], {scopes: ['ads_read', 'ads_management']});
  w.add('off', 'meta_native_action', ['40003'], {enabled: false});
  w.add('renewing', 'ga4_native_action', ['40004'], {scopes: [google('analytics.readonly')]});
  w.add('lapsed', 'meta_native_action', ['40005']);
  w.add('flaky', 'ga4_native_action', ['40006'], {scopes: [google('analytics.readonly')]});
  w.add('sheet', 'google_sheets_native_action', ['sheet-1'], {scopes: [google('drive.file')]});
  recordAuthorized(w.store, w.current('ok'), {accessToken: 'synthetic', expiresAt: start + 30 * day});
  recordAuthorized(w.store, w.current('renewing'), {...renewable, expiresAt: start - minute});
  recordRefreshFailed(w.store, w.current('renewing'), {}, failed);
  recordAuthorized(
    w.store,
    w.current('lapsed'),
    {accessToken: 'synthetic', expiresAt: start - minute},
    start + 30 * day,
  );
  recordAuthorized(w.store, w.current('flaky'), {...renewable, expiresAt: start + 30 * minute});
  recordRefreshFailed(w.store, w.current('flaky'), {}, failed);
  await w.live('ok', '40001');
  await w.live('unconfirmed', '40002');
  w.tick(minute);
  return w;
}

test('a lapsed, rejected or disabled login holds its accounts, and the credential column says why', async t => {
  const w = await states(t),
    sent = w.requests.length,
    rows = (await w.ok({action: 'matrix'})).rows,
    row = id => rows.find(r => r.account_id === id),
    connections = id => ({action: 'dashboard', sections: ['connections'], connection_id: id});
  assert.deepEqual(rows.map(r => r.account_id).sort(), ['40001', '40002', '40003', '40004', '40005', '40006']);
  assert.deepEqual([row('40001').read, row('40001').write, row('40001').credential], ['yes', 'yes', 'healthy']);
  // Meta's permissions were never confirmed: the account reads, and its write is unknown, never yes.
  assert.deepEqual([row('40002').read, row('40002').write], ['yes', 'unknown']);
  assert.match(row('40002').write_reason, /cannot confirm the write permissions/);
  // A disabled login is held whatever its evidence says, and so is a lapsed or rejected credential; each is fixed in Connections.
  for (const [id, credential, reason, connection, step] of [
    ['40003', 'unknown', /connection is disabled/, 'off', /turns this connection on again/],
    ['40004', 'expired', /last renewal failed/, 'renewing', /reauthorize this login in place/],
    ['40005', 'expired', /cannot renew itself/, 'lapsed', /reauthorize this login in place/],
  ]) {
    assert.deepEqual([row(id).read, row(id).write, row(id).credential], ['no', 'no', credential], id);
    assert.match(row(id).read_reason, reason, id);
    assert.match(row(id).write_reason, reason, id);
    assert.deepEqual(row(id).next_call.arguments, connections(connection), id);
    assert.match(row(id).next_step, step, id);
  }
  // A failed renewal while the access token still holds says nothing of the credential, and holds nothing.
  assert.deepEqual([row('40006').read, row('40006').write, row('40006').credential], ['unknown', 'unknown', 'unknown']);
  assert.match(row('40006').credential_reason, /current access token has not lapsed/);
  assert.equal(row('40006').next_call.arguments.live, true);
  // A Sheets destination is no advertising account: it is listed when asked for, with no cap and no read to claim.
  const sheet = (await w.ok({action: 'matrix', gateway: 'sheets'})).rows;
  assert.deepEqual(
    sheet.map(r => [r.account_id, r.read, r.spend_cap]),
    [['sheet-1', 'unknown', 'not_applicable']],
  );
  assert.match(sheet[0].read_reason, /no account read check/);
  assert.equal(w.requests.length, sent);
});

test('write is decided for each viewer: a read-only member and a deployment without writes read, and never write', async t => {
  const w = await states(t),
    of = async actor => (await w.ok({action: 'matrix', connection_id: 'ok'}, actor)).rows[0];
  // The evidence is shared; the role is the viewer's own.
  assert.deepEqual(
    [(await of(admin)).read, (await of(admin)).write, (await of(operator)).write],
    ['yes', 'yes', 'yes'],
  );
  const viewer = await of(reader);
  assert.deepEqual([viewer.read, viewer.write], ['yes', 'no']);
  assert.match(viewer.write_reason, /read-only; reviewed writes need an operator/);
  assert.equal(viewer.next_call.arguments.requirements.write, true);
});

test('a deployment with reviewed writes switched off reads, and never writes', async t => {
  const w = await states(t, {allowWrites: false}),
    row = (await w.ok({action: 'matrix', connection_id: 'ok'})).rows[0];
  assert.deepEqual([row.read, row.write], ['yes', 'no']);
  assert.match(row.write_reason, /switched off for this deployment/);
});

test('help names the matrix, and the rules behind its credential, access and cap columns hold', async t => {
  const w = world(t),
    help = await w.ok({action: 'help', topic: 'matrix'});
  assert.equal(help.operation, 'matrix');
  assert.match(help.detail, /no provider request is sent/);
  assert.match(help.detail, /unknown is never counted as yes/);
  assert.match(help.detail, /currency_unconvertible/);
  for (const name of ['gateway', 'connection_id', 'limit', 'cursor'])
    assert.ok(Object.hasOwn(help.arguments, name), name);
  assert.deepEqual(
    [help.contract.effects.provider_requests, help.contract.effects.saves, help.contract.requires_role],
    ['none', [], 'reader'],
  );
  // `check` says the same of the cap, so a caller who asks only for one account learns it too.
  assert.match((await w.ok({action: 'help', topic: 'check'})).detail, /currency_unconvertible/);
  // The access register is one word per provider: the status all its declarations share, mixed where they differ, undeclared otherwise.
  const register = (...statuses) => ({
    schema_version: 1,
    stale_after_days: 90,
    providers: {
      meta: {
        approvals: statuses.map((status, i) => ({
          id: 'approval_' + i,
          label: 'Synthetic approval ' + i,
          status,
          value: null,
          declared_at: null,
        })),
      },
    },
  });
  assert.equal(providerAccessStatus('meta_native_action', register('approved')), 'approved');
  assert.equal(providerAccessStatus('meta_native_action', register('approved', 'applied')), 'mixed');
  assert.equal(providerAccessStatus('meta_native_action', register()), 'undeclared');
  assert.equal(providerAccessStatus('meta_native_action', null), 'undeclared');
  assert.equal(providerAccessStatus('ga4_native_action', register('approved')), 'undeclared');
  // The cap is convertible where the platform's unit is documented (Google's micros do not depend on the currency), by offset where the
  // pinned table lists the currency, native where no unit is documented, and unknown until the account's currency is.
  t.after(() => setMetaCurrencyOffsetsForTest(undefined));
  assert.equal(spendCapConversion('google_ads_native_action', 'KWD'), 'convertible');
  assert.equal(spendCapConversion('meta_native_action', 'USD'), 'convertible');
  assert.equal(spendCapConversion('meta_native_action', 'KWD'), 'currency_unconvertible');
  assert.equal(spendCapConversion('meta_native_action', null), 'unknown');
  assert.equal(spendCapConversion('tiktok_native_action', 'USD'), 'native_units');
  setMetaCurrencyOffsetsForTest({USD: 100, KWD: 1000});
  assert.equal(spendCapConversion('meta_native_action', 'KWD'), 'convertible');
  assert.equal(spendCapConversion('meta_native_action', 'OMR'), 'currency_unconvertible');
});

// r25-m11-matrix-lookup (MT8): `account_ids` asks the matrix about named accounts instead of paging through every one. The answer holds one
// entry per ID, in the order given and in one call. An ID with a row answers its rows exactly as the list shows them; an ID with none says
// why, and only an administrator is told more than that the account is not visible.
const lookup = (w, ids, extra = {}, actor = admin) => w.ok({action: 'matrix', account_ids: ids, ...extra}, actor),
  // An entry with the ID it was asked about blanked: what is left is what the answer says of the account.
  blind = entry => JSON.stringify({...entry, account_id: '*'}),
  rowsFor = (rows, id) => rows.filter(r => r.account_id === id),
  shape = answer => answer.results.map(e => [e.account_id, e.found, e.reason]);

/** Logins that hold the same digits: two Meta logins and a Google Analytics property with 70001, and a Google Ads customer. */
function crossing(t) {
  const w = world(t);
  w.add('meta-a', 'meta_native_action', ['70001', '70002'], {scopes: ['ads_read']});
  w.add('meta-b', 'meta_native_action', ['70001'], {scopes: ['ads_read']});
  w.add('ga4-x', 'ga4_native_action', ['70001'], {scopes: [google('analytics.readonly')]});
  w.add('gads', 'google_ads_native_action', ['1234567890'], {scopes: [google('adwords')]});
  return w;
}

test('account_ids answers one entry per ID in the order given, with the rows the list shows and no provider request', async t => {
  const w = await sixty(t),
    sent = w.requests.length,
    refreshes = [],
    listed = rowsOf(await pagesOf(w, {limit: 100})),
    // All three logins: the throttled, the stale, the never-read, the refused and the rejected account, in an order the list does not have.
    ids = ['30001', '10009', '20002', '10001', '10008', '10007', '20020', '10002'];
  w.store.attachmentsRead = c => refreshes.push(c.id);
  const answer = await lookup(w, ids);
  assert.deepEqual(
    answer.results.map(e => e.account_id),
    ids,
  );
  assert.deepEqual(
    [answer.record_kind, answer.network_requests, answer.total, answer.returned, answer.has_more, answer.next_cursor],
    ['workspace_matrix', 0, ids.length, ids.length, false, null],
  );
  // No page, no filter echo and no count of what is not connected: the answer is its entries and the sentence that explains them.
  for (const key of ['rows', 'next_call', 'filters', 'not_connected'])
    assert.equal(Object.hasOwn(answer, key), false, key);
  for (const entry of answer.results) {
    assert.equal(entry.found, true, entry.account_id);
    assert.equal(entry.rows.length, 1, entry.account_id);
    assert.deepEqual(entry.rows, rowsFor(listed, entry.account_id), entry.account_id);
  }
  // The order is the caller's: the same IDs the other way round give the same entries the other way round.
  assert.deepEqual((await lookup(w, [...ids].reverse())).results, [...answer.results].reverse());
  // The same sentence and the same effects as the list: a lookup reads AMCP's records, sends nothing and saves nothing.
  assert.equal(answer.meaning, (await w.ok({action: 'matrix', limit: 1})).meaning);
  assert.deepEqual(callEffects({tool: 'amcp_workspace', arguments: {action: 'matrix', account_ids: ids}}), {
    provider_requests: 'none',
    saves: [],
    advertising_writes: 0,
  });
  assert.equal(w.requests.length, sent, 'the lookup sent no provider request');
  assert.deepEqual(refreshes, [], 'and started no background refresh of a discovery listing');
});

test('account_ids finds an ID in the form its provider writes it in: the entry says the form asked, each row the form AMCP binds', async t => {
  const w = crossing(t),
    listed = rowsOf(await pagesOf(w, {limit: 100})),
    meta = rowsFor(
      listed.filter(r => r.gateway === 'meta_native_action'),
      '70001',
    ),
    ads = rowsFor(
      listed.filter(r => r.gateway === 'google_ads_native_action'),
      '1234567890',
    ),
    answer = await lookup(w, ['act_70001', '70001', '123-456-7890', '1234567890', 'act_1234567890', '700-01']),
    [prefixed, plain, dashed, digits, wrongPrefix, wrongDashes] = answer.results;
  assert.deepEqual(
    meta.map(r => r.connection_id),
    ['meta-a', 'meta-b'],
  );
  assert.equal(ads.length, 1);
  // Meta's act_ prefix is dropped as AMCP drops it: both Meta logins answer, and the Analytics property with the same digits does not.
  assert.deepEqual(prefixed, {account_id: 'act_70001', found: true, rows: meta});
  assert.ok(prefixed.rows.every(r => r.account_id === '70001'));
  // The digits alone are every account that holds them, whatever its provider.
  assert.deepEqual(plain, {account_id: '70001', found: true, rows: rowsFor(listed, '70001')});
  assert.deepEqual(
    plain.rows.map(r => r.gateway),
    ['ga4_native_action', 'meta_native_action', 'meta_native_action'],
  );
  // Google's dashes are dropped the same way, and the row says the form AMCP binds.
  assert.deepEqual(dashed, {account_id: '123-456-7890', found: true, rows: ads});
  assert.deepEqual(digits, {account_id: '1234567890', found: true, rows: ads});
  assert.equal(dashed.rows[0].account_id, '1234567890');
  // Another provider's form is no form of this account: Meta's prefix on a Google Ads ID, or Google's dashes on a Meta ID, match nothing.
  assert.deepEqual(shape({results: [wrongPrefix, wrongDashes]}), [
    ['act_1234567890', false, 'not_reached'],
    ['700-01', false, 'not_reached'],
  ]);
});

test('account_ids answers every login that binds an ID in the order the list has them, and counts entries, not rows', async t => {
  const w = crossing(t),
    listed = rowsOf(await pagesOf(w, {limit: 100})),
    both = await lookup(w, ['70002', '70001']);
  assert.deepEqual(
    both.results.map(e => [e.account_id, e.rows.map(r => r.connection_id)]),
    [
      ['70002', ['meta-a']],
      ['70001', ['ga4-x', 'meta-a', 'meta-b']],
    ],
  );
  assert.deepEqual([both.total, both.returned], [2, 2]);
  assert.deepEqual(both.results[1].rows, rowsFor(listed, '70001'));
  // The filters narrow the logins an ID is looked for in, and the answer says which.
  const meta = await lookup(w, ['70001'], {gateway: 'meta'});
  assert.deepEqual(meta.filters, {gateway: 'meta'});
  assert.deepEqual(
    meta.results[0].rows.map(r => r.connection_id),
    ['meta-a', 'meta-b'],
  );
  const one = await lookup(w, ['70001'], {connection_id: 'meta-b'});
  assert.deepEqual(one.filters, {connection_id: 'meta-b'});
  assert.deepEqual(
    one.results[0].rows.map(r => r.connection_id),
    ['meta-b'],
  );
  // Two forms of one ID are two entries with the same rows.
  const twice = await lookup(w, ['act_70002', '70002']);
  assert.deepEqual(twice.results[0].rows, twice.results[1].rows);
  assert.equal(twice.total, 2);
});

test('an administrator is told why an ID has no row: a login reaches it and nothing binds it, or no login does', async t => {
  const {w} = visibility(t);
  // A second login whose stored discovery also lists 10091, so two logins reach it and neither binds it.
  w.store.putDocument(tenantId, 'website_assets', 'meta-two', {
    groups: [
      {
        kind: 'ad_accounts',
        complete: true,
        assets: [
          {id: 'act_10095', kind: 'ad_accounts', name: 'Kilo shop', source: 'vendor'},
          {id: 'act_10091', kind: 'ad_accounts', name: 'Delta unselected', currency: 'KWD', source: 'vendor'},
        ],
      },
    ],
    selected: [],
    lastSync: Date.now(),
  });
  const sent = w.requests.length,
    listed = (await w.ok({action: 'matrix'})).rows,
    connections = {website_path: '/connections'},
    ids = ['10091', 'act_10092', '20091', '99999', '10001', '10095', 'act_10091'],
    answer = await lookup(w, ids),
    entry = id => answer.results.find(e => e.account_id === id);
  assert.deepEqual(shape(answer), [
    ['10091', false, 'not_bound'],
    ['act_10092', false, 'not_bound'],
    ['20091', false, 'not_bound'],
    ['99999', false, 'not_reached'],
    ['10001', true, undefined],
    ['10095', true, undefined],
    ['act_10091', false, 'not_bound'],
  ]);
  // not_bound names every login that reaches the account and offers the call the list's own connected:false row offers.
  const unbound = listed.filter(r => r.connected === false);
  assert.deepEqual(
    unbound.map(r => [r.connection_id, r.account_id]),
    [
      ['ga4', '20091'],
      ['meta', '10091'],
      ['meta', '10092'],
      ['meta-two', '10091'],
    ],
  );
  for (const r of unbound) assert.deepEqual(r.next_call, connections);
  assert.deepEqual(entry('10091').connection_ids, ['meta', 'meta-two']);
  assert.deepEqual(entry('act_10091').connection_ids, ['meta', 'meta-two']);
  assert.deepEqual(entry('act_10092').connection_ids, ['meta']);
  assert.deepEqual(entry('20091').connection_ids, ['ga4']);
  // not_reached has no login to name. Both reasons say which call goes on, and neither carries a row, a name or a currency.
  for (const id of ['10091', 'act_10092', '20091', 'act_10091']) {
    assert.deepEqual(
      Object.keys(entry(id)).sort(),
      ['account_id', 'connection_ids', 'found', 'next_call', 'next_step', 'reason'],
      id,
    );
    assert.deepEqual(entry(id).next_call, connections, id);
  }
  assert.deepEqual(Object.keys(entry('99999')).sort(), ['account_id', 'found', 'next_call', 'next_step', 'reason']);
  assert.deepEqual(entry('99999').next_call, connections);
  for (const id of ids) if (!entry(id).found) assert.ok(entry(id).next_step.length > 0, id);
  // An ID with a row answers its rows exactly as the list shows them.
  assert.deepEqual(entry('10001').rows, rowsFor(listed, '10001'));
  assert.deepEqual(entry('10095').rows, rowsFor(listed, '10095'));
  // Every ID the list shows as not connected is not_bound in a lookup, with the logins the list shows it on.
  const every = await lookup(w, [...new Set(unbound.map(r => r.account_id))]);
  for (const e of every.results) {
    assert.equal(e.reason, 'not_bound', e.account_id);
    assert.deepEqual(
      e.connection_ids,
      unbound.filter(r => r.account_id === e.account_id).map(r => r.connection_id),
      e.account_id,
    );
  }
  assert.equal(w.requests.length, sent);
});

test('an ID one login binds and another only reaches answers every row the list shows for it: the unselected one too, for an administrator alone', async t => {
  const {w, client} = visibility(t),
    sent = w.requests.length;
  // meta-two also reaches 10001 and 10002, which meta binds: the list shows each one twice to an administrator and once to everyone else.
  w.store.putDocument(tenantId, 'website_assets', 'meta-two', {
    groups: [
      {
        kind: 'ad_accounts',
        complete: true,
        assets: [
          {id: 'act_10001', kind: 'ad_accounts', name: 'Alpha shop', source: 'vendor'},
          {id: 'act_10002', kind: 'ad_accounts', name: 'Bravo shop', source: 'vendor'},
        ],
      },
    ],
    selected: [],
    lastSync: Date.now(),
  });
  for (const [actor, connected] of [
    [admin, [true, false]],
    [operator, [true]],
    [reader, [true]],
  ]) {
    const listed = (await w.ok({action: 'matrix'}, actor)).rows,
      answer = await lookup(w, ['10001', 'act_10002', '10003'], {}, actor);
    assert.deepEqual(
      shape(answer),
      [
        ['10001', true, undefined],
        ['act_10002', true, undefined],
        ['10003', true, undefined],
      ],
      actor.role,
    );
    assert.deepEqual(
      answer.results.map(e => e.rows.map(r => r.connected)),
      [connected, connected, [true]],
      actor.role,
    );
    for (const [entry, id] of [
      [answer.results[0], '10001'],
      [answer.results[1], '10002'],
      [answer.results[2], '10003'],
    ])
      assert.deepEqual(entry.rows, rowsFor(listed, id), actor.role + ' ' + id);
  }
  // The row nothing binds is the list's own: the login that only reaches the account, with the call that selects it.
  const rows = (await lookup(w, ['10001'])).results[0].rows;
  assert.deepEqual(
    rows.map(r => [r.connection_id, r.account_id, r.connected]),
    [
      ['meta', '10001', true],
      ['meta-two', '10001', false],
    ],
  );
  assert.deepEqual(rows[1].next_call, {website_path: '/connections'});
  // A member limited to a client access set never reaches meta-two, so the set's account answers its one row and the account outside it
  // answers like any other the member cannot see.
  const own = (await w.ok({action: 'matrix'}, client)).rows,
    limited = await lookup(w, ['10002', '10001'], {}, client);
  assert.deepEqual(shape(limited), [
    ['10002', true, undefined],
    ['10001', false, 'not_visible'],
  ]);
  assert.deepEqual(limited.results[0].rows, rowsFor(own, '10002'));
  assert.equal(limited.results[0].rows.length, 1);
  assert.doesNotMatch(JSON.stringify(limited), /meta-two|"connected":false/);
  assert.equal(w.requests.length, sent);
});

test('a member who is not an administrator gets one answer for every ID with no row, so no entry says whether an account exists', async t => {
  const {w, client} = visibility(t),
    sent = w.requests.length,
    // Bound outside the client set, bound on a login the set does not reach, discovered and unbound, and nowhere.
    outside = ['10001', '10003', '10095', '20002', '10091', 'act_10092', '20091', '99999'],
    hidden = /Alpha|Charlie|Golf|Delta|Echo|Hotel|meta-two|connection_ids|not_bound|not_reached/,
    limited = await lookup(w, outside, {}, client),
    same = blind(limited.results[0]);
  // Each entry is the same entry apart from the ID asked: an account that exists reads as one that does not.
  assert.deepEqual(
    limited.results.map(e => e.account_id),
    outside,
  );
  for (const e of limited.results) {
    assert.deepEqual([e.found, e.reason], [false, 'not_visible'], e.account_id);
    assert.equal(blind(e), same, e.account_id);
    assert.deepEqual(Object.keys(e).sort(), ['account_id', 'found', 'next_step', 'reason'], e.account_id);
  }
  assert.doesNotMatch(JSON.stringify(limited), hidden);
  // The accounts of the set answer as the client's own list shows them, among IDs that do not.
  const own = (await w.ok({action: 'matrix'}, client)).rows,
    mixed = await lookup(w, ['20001', '10091', '10002', '99999'], {}, client);
  assert.deepEqual(shape(mixed), [
    ['20001', true, undefined],
    ['10091', false, 'not_visible'],
    ['10002', true, undefined],
    ['99999', false, 'not_visible'],
  ]);
  assert.deepEqual(mixed.results[0].rows, rowsFor(own, '20001'));
  assert.deepEqual(mixed.results[2].rows, rowsFor(own, '10002'));
  assert.equal(blind(mixed.results[1]), same);
  assert.equal(blind(mixed.results[3]), same);
  assert.doesNotMatch(JSON.stringify(mixed), hidden);
  // An ID inside the set but outside a filter has no row in it, and says nothing more than any other.
  const narrowed = await lookup(w, ['10002', '20001'], {gateway: 'ga4'}, client);
  assert.deepEqual(narrowed.filters, {gateway: 'ga4'});
  assert.deepEqual(shape(narrowed), [
    ['10002', false, 'not_visible'],
    ['20001', true, undefined],
  ]);
  assert.equal(blind(narrowed.results[0]), same);
  // The members without a set see every bound account, and no more of an unbound or a missing one than the client does.
  for (const actor of [operator, reader]) {
    const rows = (await w.ok({action: 'matrix'}, actor)).rows,
      answer = await lookup(w, ['10001', '10091', 'act_10092', '20091', '99999', '10095'], {}, actor);
    assert.deepEqual(
      shape(answer),
      [
        ['10001', true, undefined],
        ['10091', false, 'not_visible'],
        ['act_10092', false, 'not_visible'],
        ['20091', false, 'not_visible'],
        ['99999', false, 'not_visible'],
        ['10095', true, undefined],
      ],
      actor.role,
    );
    assert.deepEqual(answer.results[0].rows, rowsFor(rows, '10001'), actor.role);
    assert.deepEqual(answer.results[5].rows, rowsFor(rows, '10095'), actor.role);
    for (const e of answer.results.filter(e => !e.found)) assert.equal(blind(e), same, actor.role + ' ' + e.account_id);
    assert.doesNotMatch(JSON.stringify(answer.results.filter(e => !e.found)), hidden, actor.role);
  }
  // Only the administrator is told more: the same IDs, three different answers.
  const full = await lookup(w, ['10091', '99999', '10001']);
  assert.deepEqual(shape(full), [
    ['10091', false, 'not_bound'],
    ['99999', false, 'not_reached'],
    ['10001', true, undefined],
  ]);
  assert.notEqual(blind(full.results[0]), same);
  assert.notEqual(blind(full.results[1]), same);
  // A login outside the set is as unknown to the client as one that does not exist.
  const outsideLogin = await w.call({action: 'matrix', account_ids: ['10095'], connection_id: 'meta-two'}, client),
    nowhere = await w.call({action: 'matrix', account_ids: ['10095'], connection_id: 'nowhere'}, client);
  assertRefused(outsideLogin, 'CONNECTION_NOT_FOUND');
  assertRefused(nowhere, 'CONNECTION_NOT_FOUND');
  assert.equal(outsideLogin.error.message, nowhere.error.message);
  assert.equal(w.requests.length, sent);
});

test('account_ids refuses a page size, a cursor and a list it cannot answer, naming each, and sends nothing', async t => {
  const {w} = visibility(t),
    sent = w.requests.length,
    ids = ['10001', '10002'],
    first = await w.ok({action: 'matrix', limit: 2});
  // A page size or a cursor has nothing to apply to: the refusal names the field and the conflict, never INVALID_CURSOR.
  for (const [field, extra] of [
    ['limit', {limit: 10}],
    ['limit', {limit: 0}],
    ['limit', {limit: 101}],
    ['cursor', {cursor: 'not-a-cursor'}],
    ['cursor', {cursor: first.next_cursor}],
  ]) {
    const refused = await w.call({action: 'matrix', account_ids: ids, ...extra});
    assertRefused(refused, 'INVALID_ARGUMENT', {message: new RegExp(field + ' does not apply with account_ids')});
    assert.equal(refused.error.details.field, field);
    assert.equal(refused.error.details.conflicts_with, 'account_ids');
  }
  // Both at once: every broken rule is listed, as the matrix lists those of its other arguments.
  const both = await w.call({action: 'matrix', account_ids: ids, limit: 10, cursor: first.next_cursor});
  assertRefused(both, 'INVALID_ARGUMENT');
  assert.deepEqual(
    both.error.details.violations.map(v => v.field),
    ['limit', 'cursor'],
  );
  assert.equal(both.error.details.violations_count, 2);
  // The offset the list never took is still refused.
  assertRefused(await w.call({action: 'matrix', account_ids: ids, offset: 1}), 'INVALID_ARGUMENT', {
    message: /next_cursor/,
  });
  // One to twenty distinct strings of at most 200 characters.
  for (const account_ids of [range(80001, 20), ['9'.repeat(200)], ['10001']])
    assert.deepEqual(
      (await lookup(w, account_ids)).results.map(e => e.account_id),
      account_ids,
    );
  for (const [name, account_ids] of [
    ['more than 20', range(80001, 21)],
    ['none', []],
    ['a repeat', ['10001', '10001']],
    ['a number', [10001]],
    ['an empty ID', ['10001', '']],
    ['an ID over 200 characters', ['9'.repeat(201)]],
    ['not a list', '10001'],
  ]) {
    const refused = await w.call({action: 'matrix', account_ids});
    assertRefused(refused, 'INVALID_ARGUMENT', {message: /account_ids takes 1 to 20 distinct account IDs/});
    assert.equal(refused.error.details.field, 'account_ids', name);
  }
  // The listed schema bounds it the same way, so a client that validates what it sends never sends any of these.
  const validate = new Ajv({strict: false}).compile(
    w.service.listTools().find(tool => tool.name === 'amcp_workspace').inputSchema,
  );
  assert.equal(validate({action: 'matrix', account_ids: range(80001, 20)}), true, JSON.stringify(validate.errors));
  for (const account_ids of [range(80001, 21), [], ['10001', '10001'], ['9'.repeat(201)]])
    assert.equal(validate({action: 'matrix', account_ids}), false, JSON.stringify(account_ids).slice(0, 40));
  assert.equal(w.requests.length, sent);
});

test('gateway and connection_id still narrow a lookup, and an ID outside the filter has no row in it', async t => {
  const {w} = visibility(t),
    sent = w.requests.length,
    meta = await lookup(w, ['10001', '20001', '10095', '10091', '20091'], {gateway: 'meta'}),
    two = await lookup(w, ['10095', '10001', '10091'], {connection_id: 'meta-two'}),
    none = await lookup(w, ['10001'], {gateway: 'meta', connection_id: 'ga4'});
  assert.deepEqual(meta.filters, {gateway: 'meta'});
  assert.deepEqual(shape(meta), [
    ['10001', true, undefined],
    ['20001', false, 'not_reached'],
    ['10095', true, undefined],
    ['10091', false, 'not_bound'],
    ['20091', false, 'not_reached'],
  ]);
  assert.deepEqual(two.filters, {connection_id: 'meta-two'});
  assert.deepEqual(shape(two), [
    ['10095', true, undefined],
    ['10001', false, 'not_reached'],
    ['10091', false, 'not_reached'],
  ]);
  // A filter that matches no login finds nothing, and the answer still has one entry per ID.
  assert.deepEqual(none.filters, {gateway: 'meta', connection_id: 'ga4'});
  assert.deepEqual(shape(none), [['10001', false, 'not_reached']]);
  // An unknown login or gateway is refused as the list refuses it.
  assertRefused(
    await w.call({action: 'matrix', account_ids: ['10001'], connection_id: 'nowhere'}),
    'CONNECTION_NOT_FOUND',
  );
  const unknown = await w.call({action: 'matrix', account_ids: ['10001'], gateway: 'nowhere'});
  assertRefused(unknown, 'INVALID_ARGUMENT');
  assert.ok(unknown.error.details.allowed.includes('meta'), 'the refusal lists the names it takes');
  assert.equal(w.requests.length, sent);
});

test('a lookup answers a login in any state as the list does, and a Sheets destination when its ID is asked for', async t => {
  const w = await states(t),
    sent = w.requests.length,
    listed = (await w.ok({action: 'matrix'})).rows,
    sheet = (await w.ok({action: 'matrix', gateway: 'sheets'})).rows,
    ids = ['40003', '40004', '40005', '40006', 'sheet-1', '40002', '40001'],
    answer = await lookup(w, ids);
  assert.deepEqual(
    shape(answer),
    ids.map(id => [id, true, undefined]),
  );
  for (const e of answer.results) assert.deepEqual(e.rows, rowsFor([...listed, ...sheet], e.account_id), e.account_id);
  // The destination is no advertising account: the list leaves it out unless asked for, and a filter for another gateway leaves it out of a
  // lookup, which asked for it by its ID alone otherwise.
  assert.equal(
    listed.some(r => r.account_id === 'sheet-1'),
    false,
  );
  assert.deepEqual(shape(await lookup(w, ['sheet-1'], {gateway: 'meta'})), [['sheet-1', false, 'not_reached']]);
  assert.equal(w.requests.length, sent);
});

test('help for the matrix says what account_ids answers and refuses, and check keeps its own text', async t => {
  const w = world(t),
    help = await w.ok({action: 'help', topic: 'matrix'}),
    check = await w.ok({action: 'help', topic: 'check'});
  for (const phrase of [
    /account_ids/,
    /one result per ID in the order given/,
    /limit and cursor are refused/,
    /not_bound/,
    /not_reached/,
    /not_visible/,
  ])
    assert.match(help.detail, phrase);
  assert.ok(Object.hasOwn(help.arguments, 'account_ids'));
  assert.match(help.arguments.account_ids.description, /matrix: up to 20 distinct account IDs/);
  // The effects of the action are the matrix's own with account_ids too: no provider request, nothing saved.
  assert.deepEqual(
    [help.contract.effects.provider_requests, help.contract.effects.saves, help.contract.requires_role],
    ['none', [], 'reader'],
  );
  assert.match(check.arguments.account_ids.description, /up to 20 accounts of one connection_id/);
  assert.doesNotMatch(check.detail, /not_bound|not_reached|not_visible/);
});
