// r25-auto-fresh (owner 2026-12-01): a login whose account list or attachments were last read a day ago or more, and that someone
// uses (the website shows it, or an MCP call reads its stored assets), is refreshed in the background, as the system, with no
// one pressing Sync. One refresh per login at a time, one attempt per login in six hours (failed ones included), nothing
// selected, granted or removed by it, and the request that asked never waits. Synthetic IDs; the provider is a fetcher that
// answers Meta's Graph routes (the harness of tests/auto-attach.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {readOnlyPolicy} from '../dist/src/preflight.js';
import {assetFreshMs} from '../dist/src/readiness.js';
import {resolveAccountMetadata} from '../dist/src/account-metadata.js';
import {createHttpApp} from '../dist/server/http-app.js';
import {WebStore} from '../dist/server/web-store.js';
import {UserAccounts} from '../dist/server/user-accounts.js';
import {AccountSecurity} from '../dist/server/account-security.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {platforms, platform} from '../dist/server/platform-oauth.js';
import {
  addAccounts,
  isStale,
  oldestRead,
  parallelRefreshes,
  refreshAttemptMs,
  refreshKinds,
} from '../dist/server/connection-refresh.js';
import {listenForFetch} from '../dist/tests/http-listener.js';

const key = Buffer.alloc(32, 74).toString('base64'),
  origin = 'https://amcp.shop',
  password = 'synthetic-auto-fresh-owner',
  hour = 3600000,
  owner = {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
  // The person who calls the MCP tools: an administrator of the same workspace.
  caller = {tenantId: 'local', userId: 'owner', role: 'admin'},
  json = (value, status = 200) =>
    new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json'}});
const account = id => ({id: 'act_' + id, account_id: id, name: 'Account ' + id, currency: 'USD'});

async function site() {
  // `hold` keeps the answer to the routes `holdOn` matches (the account list by default) until a test lets it go.
  const control = {accounts: ['111', '222'], accountsFail: false, hold: null, holdOn: /^\/me\/adaccounts$/},
    store = new Store(':memory:', key),
    authEnv = {AMCP_EMAIL_API_KEY: 'synthetic-email-key', AMCP_EMAIL_FROM: 'AMCP <accounts@example.test>'},
    emails = [],
    calls = [];
  for (const p of platforms) {
    authEnv['AMCP_' + p.env + '_CLIENT_ID'] = 'synthetic-' + p.id + '-client';
    authEnv['AMCP_' + p.env + '_CLIENT_SECRET'] = 'synthetic-' + p.id + '-secret';
  }
  const fetcher = async (input, init) => {
    const url = new URL(String(input)),
      path = url.pathname.replace('/v26.0', '');
    calls.push((init?.method ?? 'GET') + ' ' + path);
    if (url.hostname !== 'graph.facebook.com') {
      emails.push(JSON.parse(String(init?.body)));
      return json({id: 'mail'});
    }
    // A held answer lets a test look at the website while a run waits on the provider.
    if (control.hold && control.holdOn.test(path)) await control.hold;
    if (path === '/oauth/access_token') return json({access_token: 'synthetic-meta-access', expires_in: 5184000});
    if (path === '/me/adaccounts') {
      if (control.accountsFail)
        return json({error: {message: 'Synthetic accounts refusal', type: 'OAuthException', code: 2}}, 400);
      return json({data: control.accounts.map(account)});
    }
    if (path === '/me/accounts') return json({data: [{id: 'page-visible', name: 'Visible page'}]});
    if (path === '/me') return json({id: '2000002', name: 'Meta Person'});
    if (path === '/me/permissions') return json({data: []});
    if (/^\/act_(\d+)$/.test(path)) return json({id: path.slice(1)});
    const edge = /^\/act_(\d+)\/(\w+)$/.exec(path);
    if (!edge) throw Error('Unexpected synthetic provider route: ' + path);
    const [, id, name] = edge;
    return json({
      data:
        {
          adspixels: [{id: 'pixel-' + id, name: 'Pixel ' + id}],
          promote_pages: id === '111' ? [{id: 'page-1', name: 'Page of 111'}] : [],
        }[name] ?? [],
    });
  };
  const options = {origin, masterKey: key, adminPassword: password, fetcher, authEnv},
    web = new WebStore(store, options),
    service = new MirrorService(new Registry(), store, undefined, undefined, readOnlyPolicy),
    app = createHttpApp(service, store, {website: options}),
    listener = await listenForFetch(app),
    base = 'http://127.0.0.1:' + listener.address().port;
  const request = async (path, method = 'GET', body, extra = {}) =>
    fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {Origin: origin, ...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...extra},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = await request('/api/session', 'POST', {password}),
    session = {Cookie: login.headers.get('set-cookie').split(';')[0], 'X-AMCP-CSRF': (await login.json()).csrf};
  const connect = async () => {
    const started = await request('/api/auth/meta/start', 'POST', {}, session),
      {url, attemptId} = await started.json(),
      state = new URL(url).searchParams.get('state'),
      back = await request(
        '/api/auth/meta/callback?' + new URLSearchParams({state, code: 'synthetic-code'}),
        'GET',
        undefined,
        session,
      );
    assert.equal(back.status, 303);
    const progress = await (await request('/api/oauth/progress/' + attemptId, 'GET', undefined, session)).json();
    assert.equal(progress.state, 'complete', JSON.stringify(progress));
    await app.locals.website.attachIdle();
    return progress.connectionId;
  };
  const select = async (id, ...accounts) => {
    const picked = await request(
      '/api/connections/' + id + '/assets',
      'PATCH',
      {selected: accounts.map(a => 'ad_accounts:' + a)},
      session,
    );
    assert.equal(picked.status, 200, await picked.clone().text());
    await app.locals.website.attachIdle();
  };
  /** A member limited to one account of the login: the administrator selects both accounts, then invites the member. */
  const member = async (id, only, email = 'member@example.test') => {
    await select(id, '111', '222');
    const set = saveAccessSet(store, owner, {
      name: 'Client ' + only,
      bindings: [{gateway: 'meta_native_action', connection_id: id, account_id: only}],
    });
    const accounts = new UserAccounts(web),
      security = new AccountSecurity(accounts),
      door = await web.signIn(password, '127.0.0.1'),
      req = s => ({
        headers: {origin, ...(s ? {cookie: web.cookie(s.id), 'x-amcp-csrf': s.csrf} : {})},
        socket: {remoteAddress: '127.0.0.1'},
        get: h => (h.toLowerCase() === 'origin' ? origin : undefined),
      });
    await security.invite(req(door), {email, role: 'viewer', access_set_id: set.id});
    await accounts.deliverEmails();
    const link = Object.fromEntries(
      new URLSearchParams(new URL(emails.at(-1).text.match(/https:\/\/\S+/)[0]).hash.slice(1)),
    );
    await security.accept(req(), {...link, password: 'a-long-member-passphrase', name: 'Member of ' + only});
    const user = store.db.prepare('SELECT * FROM amcp_users WHERE email=?').get(email),
      s = accounts.session(accounts.user(user.id), 'local');
    return {Cookie: web.cookie(s.id).split(';')[0], 'X-AMCP-CSRF': s.csrf};
  };
  const stored = id => {
    const {id: _id, revision: _revision, ...doc} = store.document('local', 'website_assets', id);
    return doc;
  };
  /** Every group of the login was last read `hours` ago, as if nobody had used it since. */
  const age = (id, hours = 25) =>
    store.putDocument('local', 'website_assets', id, {
      ...stored(id),
      groups: stored(id).groups.map(g => ({...g, checkedAt: Date.now() - hours * hour})),
    });
  /** The time of the last refresh attempt (the login's website record), or null. */
  const attempt = id => store.document('local', 'website_connection', id).refreshAttemptAt ?? null;
  const setAttempt = (id, at) => {
    const {id: _id, revision: _revision, ...record} = store.document('local', 'website_connection', id);
    store.putDocument('local', 'website_connection', id, {...record, refreshAttemptAt: at});
  };
  const count = (path, method = 'GET') => calls.filter(c => c === method + ' ' + path).length;
  const get = (path, cookie = session) => request(path, 'GET', undefined, cookie);
  return {
    control,
    store,
    service,
    calls,
    count,
    request,
    get,
    session,
    connect,
    select,
    member,
    stored,
    age,
    attempt,
    setAttempt,
    idle: () => app.locals.website.attachIdle(),
    close: async () => {
      const end = new Promise(r => listener.close(() => r()));
      listener.closeAllConnections();
      await end;
      store.close();
    },
  };
}
const group = (view, kind) => view.groups.find(g => g.kind === kind);
/** Waits (a few milliseconds at a time) until a background run has reached the provider. */
const until = async condition => {
  for (let i = 0; i < 1600 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(condition(), 'the background run reached the provider');
};

test('the refresh is the readiness rule applied to the kinds the attach run keeps: 24 hours exactly, one number', () => {
  assert.equal(assetFreshMs, 24 * hour);
  assert.equal(refreshAttemptMs, 6 * hour);
  const kinds = ['ad_accounts', 'pixels'],
    at = 1_000_000_000_000,
    doc = (...times) => ({groups: times.map((checkedAt, i) => ({kind: kinds[i] ?? 'other', checkedAt}))});
  // The oldest group of the kept kinds decides; a kind it does not keep is not looked at.
  assert.equal(oldestRead(doc(at, at - 5 * hour), kinds), at - 5 * hour);
  assert.equal(
    oldestRead(
      {
        groups: [
          {kind: 'pixels', checkedAt: at},
          {kind: 'folders', checkedAt: 1},
        ],
      },
      kinds,
    ),
    at,
  );
  // A group with no time reads as never; a login with none of the kinds, or no document, is no refresh's to read.
  assert.equal(oldestRead({groups: [{kind: 'pixels'}]}, kinds), 0);
  assert.equal(oldestRead({groups: [{kind: 'folders', checkedAt: 1}]}, kinds), null);
  assert.equal(oldestRead({}, kinds), null);
  assert.equal(oldestRead(undefined, kinds), null);
  assert.equal(isStale(at - assetFreshMs + 1, at), false);
  assert.equal(isStale(at - assetFreshMs, at), true);
  assert.equal(isStale(0, at), true);
  assert.equal(isStale(null, at), false);
  // Only platforms the automatic attach covers are refreshed: their accounts first, then each attached kind.
  assert.deepEqual(refreshKinds(platform('meta')).slice(0, 3), ['ad_accounts', 'pages', 'instagram']);
  for (const id of ['sheets', 'drive', 'google_business']) assert.deepEqual(refreshKinds(platform(id)), [], id);
});

test('the account list after a refresh only adds: nothing listed before goes, a first listing is marked, a marked one stays marked', () => {
  const was = [
    {id: '111', kind: 'ad_accounts', name: 'Old name', source: 'vendor'},
    {id: '222', kind: 'ad_accounts', name: 'Gone from the provider', source: 'vendor'},
    {id: '444', kind: 'ad_accounts', name: 'Found before', source: 'vendor', foundAt: 7},
  ];
  const next = addAccounts(
    was,
    [
      {id: '333', kind: 'ad_accounts', name: 'New', source: 'vendor'},
      {id: '111', kind: 'ad_accounts', name: 'New name', source: 'vendor'},
      {id: '444', kind: 'ad_accounts', name: 'Found before, renamed', source: 'vendor'},
    ],
    99,
  );
  assert.deepEqual(
    next.map(a => [a.id, a.name, a.foundAt]),
    [
      ['111', 'New name', undefined],
      ['222', 'Gone from the provider', undefined],
      ['444', 'Found before, renamed', 7],
      ['333', 'New', 99],
    ],
  );
  // An empty answer removes nothing.
  assert.deepEqual(
    addAccounts(was, [], 99).map(a => a.id),
    ['111', '222', '444'],
  );
});

test('a login whose assets are a day old is refreshed when its page is read, once; the answer does not wait; a second request during the run starts none', async () => {
  const s = await site();
  try {
    const id = await s.connect();
    // Fresh: reading the page starts nothing.
    await s.get('/api/connections/' + id);
    await s.idle();
    assert.equal(s.attempt(id), null);
    assert.equal(s.count('/me/adaccounts'), 1, 'the list read at connect');
    // A day old, and the provider is slow: the page still answers at once, and says when the data was last read.
    s.age(id);
    let release;
    s.control.hold = new Promise(r => (release = r));
    const first = await s.get('/api/connections/' + id);
    await until(() => s.count('/me/adaccounts') === 2);
    const second = await s.get('/api/connections/' + id);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const view = await first.json();
    assert.ok(view.refreshedAt < Date.now() - 24 * hour, 'the answer shows the data as it was read');
    // The run is in flight at the provider; the second request, made while it ran, started none.
    await s.get('/api/platforms');
    assert.equal(s.count('/me/adaccounts'), 2);
    release();
    await s.idle();
    assert.equal(s.count('/me/adaccounts'), 2);
    assert.equal(s.count('/act_111/adspixels'), 2, 'the attach run read each account once more, not twice');
    assert.equal(s.count('/act_222/adspixels'), 2);
    assert.equal(typeof s.attempt(id), 'number');
    // Everything is fresh again: the next page read starts nothing, and the card says so.
    const settled = s.calls.length,
      after = await (await s.get('/api/connections/' + id)).json();
    assert.ok(Date.now() - after.refreshedAt < hour);
    assert.equal(after.error, null);
    await s.idle();
    assert.equal(s.calls.length, settled);
  } finally {
    await s.close();
  }
});

test('a login that already has a run in flight (a selection’s) is not refreshed on top of it: nothing is recorded, nothing is queued', async () => {
  const s = await site();
  try {
    const id = await s.connect();
    s.age(id);
    // The administrator's selection starts the plain run, and the provider is slow to answer its first pixel read.
    let release;
    s.control.holdOn = /\/adspixels$/;
    s.control.hold = new Promise(r => (release = r));
    const pixels = s.count('/act_111/adspixels'),
      picked = await s.request(
        '/api/connections/' + id + '/assets',
        'PATCH',
        {selected: ['ad_accounts:111']},
        s.session,
      );
    assert.equal(picked.status, 200);
    await until(() => s.count('/act_111/adspixels') === pixels + 1);
    // The login is a day old and is being used, but a run is on it: neither the page nor the platform list starts a second.
    await s.get('/api/connections/' + id);
    await s.get('/api/platforms');
    assert.equal(s.attempt(id), null, 'no attempt is recorded for a refresh that did not start');
    release();
    await s.idle();
    assert.equal(s.count('/act_111/adspixels'), pixels + 1, 'no run was queued behind the one in flight');
    assert.equal(s.count('/me/adaccounts'), 1, 'and no account list was read');
    // That run read the attachments, not the account list, so the login is still a day old: the next use refreshes it.
    await s.get('/api/connections/' + id);
    await s.idle();
    assert.equal(s.count('/me/adaccounts'), 2);
    assert.equal(typeof s.attempt(id), 'number');
  } finally {
    await s.close();
  }
});

test('the platform list starts the refresh of every stale login it shows, as well', async () => {
  const s = await site();
  try {
    const id = await s.connect(),
      before = s.count('/act_111/adspixels');
    s.age(id);
    assert.equal((await s.get('/api/platforms')).status, 200);
    await s.idle();
    assert.equal(s.count('/act_111/adspixels'), before + 1);
    assert.equal(typeof s.attempt(id), 'number');
  } finally {
    await s.close();
  }
});

test('at most one attempt per login in six hours, a failed one included; after six hours the next use tries again', async () => {
  const s = await site();
  try {
    const id = await s.connect();
    s.age(id);
    s.control.accountsFail = true;
    await s.get('/api/connections/' + id);
    await s.idle();
    const listed = s.count('/me/adaccounts'),
      first = s.attempt(id);
    assert.ok(listed >= 2, 'the attempt was made, and it failed');
    assert.equal(typeof first, 'number');
    // The failed list is its own diagnostic; the login itself is untouched and keeps the accounts it had.
    const failed = await (await s.get('/api/connections/' + id)).json();
    assert.equal(failed.error, null);
    assert.equal(failed.status, 'selection_required');
    assert.equal(group(failed, 'ad_accounts').complete, false);
    assert.deepEqual(
      group(failed, 'ad_accounts').assets.map(a => a.id),
      ['111', '222'],
    );
    // The data is older than a day again (the failure did not refresh the account list), and the login is used: no new attempt.
    s.age(id);
    await s.get('/api/connections/' + id);
    await s.get('/api/platforms');
    await s.idle();
    assert.equal(s.count('/me/adaccounts'), listed, 'six hours have not passed');
    assert.equal(s.attempt(id), first);
    // Five hours after the attempt: still held back. Seven hours: tried again.
    s.setAttempt(id, Date.now() - 5 * hour);
    await s.get('/api/connections/' + id);
    await s.idle();
    assert.equal(s.count('/me/adaccounts'), listed);
    s.setAttempt(id, Date.now() - 7 * hour);
    s.control.accountsFail = false;
    await s.get('/api/connections/' + id);
    await s.idle();
    assert.ok(s.count('/me/adaccounts') > listed, 'seven hours on, the next use tries again');
    assert.ok(s.attempt(id) > Date.now() - hour);
  } finally {
    await s.close();
  }
});

test('an account the refresh finds is listed and marked new, never selected or granted; one the provider stops listing stays; a member limited to another account sees neither', async () => {
  const s = await site();
  try {
    const id = await s.connect(),
      cookie = await s.member(id, '111');
    const before = await (await s.get('/api/connections/' + id)).json();
    assert.deepEqual(before.accounts, ['111', '222']);
    // The provider now lists 333 and no longer lists 222; a day later someone reads the page.
    s.control.accounts = ['111', '333'];
    s.age(id);
    await s.get('/api/connections/' + id);
    await s.idle();
    const admin = await (await s.get('/api/connections/' + id)).json(),
      listed = group(admin, 'ad_accounts').assets;
    // Added, marked, and nothing else changed: the selection, the grants and the enabled state are what the administrator made.
    assert.deepEqual(
      listed.map(a => a.id),
      ['111', '222', '333'],
    );
    assert.deepEqual(
      listed.map(a => typeof a.foundAt),
      ['undefined', 'undefined', 'number'],
    );
    assert.deepEqual(admin.accounts, ['111', '222']);
    assert.deepEqual(admin.selected, ['ad_accounts:111', 'ad_accounts:222']);
    assert.deepEqual(admin.writeAccounts, []);
    assert.equal(admin.enabled, true);
    assert.equal(admin.status, 'connected');
    // Its attachments were read with the rest (a limit of the run is the only reason not to), but it is nobody's account yet.
    assert.equal(s.count('/act_333/adspixels'), 1);
    assert.deepEqual(
      group(admin, 'pixels')
        .assets.map(a => a.id + ' on ' + a.parentId)
        .sort(),
      ['pixel-111 on 111', 'pixel-222 on 222', 'pixel-333 on 333'],
    );
    // The member limited to 111 sees only 111: not the new account, its pixel, nor the mark.
    const mine = await s.get('/api/connections/' + id, cookie),
      seen = await mine.json(),
      text = JSON.stringify(seen);
    assert.deepEqual(
      group(seen, 'ad_accounts').assets.map(a => a.id),
      ['111'],
    );
    for (const other of ['act_333', 'pixel-333', 'Account 333', '"333"', 'pixel-222', 'Account 222', 'foundAt'])
      assert.ok(!text.includes(other), other);
    // Selecting it is the administrator's, and a refresh after that leaves it a normal account.
    await s.select(id, '111', '222', '333');
    const picked = await (await s.get('/api/connections/' + id)).json();
    assert.deepEqual(picked.accounts, ['111', '222', '333']);
  } finally {
    await s.close();
  }
});

test('a member’s view starts the refresh of the whole login as the system, and the member still sees only their own account', async () => {
  const s = await site();
  try {
    const id = await s.connect(),
      cookie = await s.member(id, '111');
    s.age(id);
    const before222 = s.count('/act_222/adspixels'),
      before111 = s.count('/act_111/adspixels');
    // The member looks at their login; the answer is theirs alone, and it is not held up by the refresh.
    const answer = await s.get('/api/connections/' + id, cookie),
      now = JSON.stringify(await answer.json());
    for (const other of ['pixel-222', 'act_222', 'Account 222']) assert.ok(!now.includes(other), other);
    await s.idle();
    // The run was not the member's: it read every account of the login, including the one they cannot see.
    assert.equal(s.count('/act_111/adspixels'), before111 + 1);
    assert.equal(s.count('/act_222/adspixels'), before222 + 1);
    for (const path of ['/api/connections/' + id, '/api/platforms']) {
      const later = JSON.stringify(await (await s.get(path, cookie)).json());
      for (const other of ['pixel-222', 'act_222', 'Account 222', '"222"'])
        assert.ok(!later.includes(other), path + other);
      assert.ok(later.includes('pixel-111'), path);
    }
    const admin = await (await s.get('/api/connections/' + id)).json();
    assert.deepEqual(
      group(admin, 'pixels')
        .assets.map(a => a.id)
        .sort(),
      ['pixel-111', 'pixel-222'],
    );
    // The platform list a member opens starts the same run, once the six hours have passed, and answers the same way.
    s.age(id);
    s.setAttempt(id, Date.now() - 7 * hour);
    const listed222 = s.count('/act_222/adspixels'),
      list = JSON.stringify(await (await s.get('/api/platforms', cookie)).json());
    for (const other of ['pixel-222', 'act_222', 'Account 222', '"222"']) assert.ok(!list.includes(other), other);
    await s.idle();
    assert.equal(s.count('/act_222/adspixels'), listed222 + 1, 'the member’s platform list started the system’s run');
    // The run is the system's own: the audit names it automatic, and no member took part in it.
    const runs = s.store
      .audit('local', 1000)
      .map(r => JSON.parse(r.event))
      .filter(e => e.event === 'website_asset_sync' && e.automatic === true && e.kinds.length === 1);
    assert.equal(runs.length, 2, 'the account listings of the two refreshes (the connect’s was a manual sync)');
  } finally {
    await s.close();
  }
});

test('refreshedAt tells a limited member nothing they were not given: the oldest read time of the groups they hold, the login’s own', async () => {
  const s = await site();
  try {
    const id = await s.connect(),
      cookie = await s.member(id, '111'),
      kinds = refreshKinds(platform('meta'));
    // Data of the other account moves on its own: a pixel only 222 has is re-read a day after everything else.
    const doc = s.stored(id),
      at = Date.now();
    s.store.putDocument('local', 'website_assets', id, {
      ...doc,
      groups: doc.groups.map(g => ({
        ...g,
        checkedAt: at - 3 * hour,
        assets:
          g.kind === 'pixels' ? g.assets.map(a => (a.parentId === '222' ? {...a, proofReadAt: at} : a)) : g.assets,
      })),
    });
    for (const path of ['/api/connections/' + id, '/api/platforms']) {
      const answer = await (await s.get(path, cookie)).json(),
        view = path === '/api/platforms' ? answer.platforms.find(p => p.id === 'meta').connections[0] : answer,
        admin = path === '/api/platforms' ? null : await (await s.get(path)).json();
      // It is a login-level time, the minimum of the group times the member's own answer already carries.
      assert.equal(view.refreshedAt, at - 3 * hour, path);
      assert.equal(view.refreshedAt, oldestRead({groups: view.groups}, kinds), path);
      if (admin) assert.equal(admin.refreshedAt, view.refreshedAt, path);
      // Nothing in the member’s answer is another account’s, and the account the member does not hold changes no time in it.
      const text = JSON.stringify(view);
      for (const other of ['pixel-222', 'act_222', 'Account 222', '"222"'])
        assert.ok(!text.includes(other), path + other);
    }
    // A group the member holds nothing in still has its time, because a refresh reads every kind for every account.
    const view = await (await s.get('/api/connections/' + id, cookie)).json();
    assert.deepEqual(
      view.groups.filter(g => kinds.includes(g.kind)).map(g => g.kind),
      kinds,
    );
  } finally {
    await s.close();
  }
});

test('an MCP readiness check of attached assets, and the account-metadata resolver, start the refresh without waiting for it', async () => {
  const s = await site();
  try {
    const id = await s.connect();
    await s.select(id, '111');
    const check = async (requirements = {assets: [{kind: 'pixels', id: 'pixel-111'}]}) =>
      (
        await s.service.call(
          'amcp_workspace',
          {action: 'check', connection_id: id, account_id: '111', requirements},
          caller,
        )
      ).data.checks.find(c => c.key === 'asset:pixels:pixel-111')?.status;
    assert.equal(await check(), 'passed');
    // A day on, the 24-hour rule no longer passes the pixel; the check says so at once, and the refresh it started fixes that.
    s.age(id);
    const reads = s.calls.length;
    await s.service.call('amcp_workspace', {action: 'check', connection_id: id, account_id: '111'}, caller);
    await s.idle();
    assert.equal(s.calls.length, reads, 'a check that names no asset reads none and refreshes nothing');
    assert.equal(await check(), 'unknown');
    await s.idle();
    assert.equal(s.count('/me/adaccounts'), 2);
    assert.equal(await check(), 'passed', 'the next check reads fresh data without anyone pressing Sync');
    // The resolver of account names (list_accounts, recipe context, capabilities) reports its read the same way (a refresh six
    // hours on: the check above made the last attempt).
    s.age(id);
    s.setAttempt(id, Date.now() - 7 * hour);
    const connection = s.store.listConnections('local').find(c => c.id === id);
    resolveAccountMetadata(s.store, 'local', connection, '111');
    await s.idle();
    assert.equal(s.count('/me/adaccounts'), 3);
    assert.ok(Date.now() - oldestRead(s.stored(id), refreshKinds(platform('meta'))) < hour);
  } finally {
    await s.close();
  }
});

test('nothing is refreshed for a login nobody has synced, a platform the attach does not cover, or fresh data', async () => {
  const s = await site();
  try {
    const kept = {
      tenantId: 'local',
      enabled: true,
      label: 'Synthetic login',
      scopes: ['ads_read'],
      accounts: ['111'],
      writeAccounts: [],
    };
    // A login an operator provisioned and no one has synced has no stored discovery: its first sync is a person's.
    s.store.putConnection(
      owner,
      {...kept, id: 'provisioned', gateway: 'meta_native_action'},
      {accessToken: 'synthetic'},
    );
    // A Sheets login has no attached kinds, however old its listing.
    s.store.putConnection(
      owner,
      {...kept, id: 'sheets-login', gateway: 'google_sheets_native_action', scopes: []},
      {accessToken: 'synthetic'},
    );
    s.store.putDocument('local', 'website_assets', 'sheets-login', {
      groups: [{kind: 'spreadsheets', complete: true, checkedAt: 1, assets: []}],
      selected: [],
      lastSync: 1,
    });
    const view = await (await s.get('/api/connections/provisioned')).json();
    assert.equal(view.refreshedAt, null);
    await s.get('/api/connections/sheets-login');
    await s.get('/api/platforms');
    await s.idle();
    assert.deepEqual(s.calls, []);
    // The check of the provisioned login's assets starts nothing either.
    const refused = await s.service.call(
      'amcp_workspace',
      {
        action: 'check',
        connection_id: 'provisioned',
        account_id: '111',
        requirements: {assets: [{kind: 'pixels', id: 'x'}]},
      },
      caller,
    );
    assert.equal(refused.success, true);
    await s.idle();
    assert.deepEqual(s.calls, []);
  } finally {
    await s.close();
  }
});

test('no more than a few refreshes run at once: the login the limit leaves out is not marked as tried and goes at its next use', async () => {
  const s = await site();
  try {
    const kept = {tenantId: 'local', enabled: true, scopes: ['ads_read'], accounts: ['111'], writeAccounts: []},
      ids = Array.from({length: parallelRefreshes + 1}, (_, i) => 'stale-' + i);
    for (const id of ids) {
      s.store.putConnection(
        owner,
        {...kept, id, label: 'Synthetic ' + id, gateway: 'meta_native_action'},
        {accessToken: 'synthetic'},
      );
      s.store.putDocument('local', 'website_assets', id, {
        groups: [
          {
            kind: 'ad_accounts',
            complete: true,
            checkedAt: 1,
            assets: [{...account('111'), id: '111', kind: 'ad_accounts', source: 'vendor'}],
          },
        ],
        selected: ['ad_accounts:111'],
        lastSync: 1,
      });
    }
    let release;
    s.control.hold = new Promise(r => (release = r));
    assert.equal((await s.get('/api/platforms')).status, 200);
    release();
    await s.idle();
    assert.equal(s.count('/me/adaccounts'), parallelRefreshes);
    const tried = ids.filter(id => {
      try {
        return typeof s.attempt(id) === 'number';
      } catch {
        return false;
      }
    });
    assert.equal(tried.length, parallelRefreshes);
    // The next use reaches the one that was left out.
    await s.get('/api/platforms');
    await s.idle();
    assert.equal(s.count('/me/adaccounts'), parallelRefreshes + 1);
  } finally {
    await s.close();
  }
});
