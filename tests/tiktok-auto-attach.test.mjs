import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {readOnlyPolicy} from '../dist/src/preflight.js';
import {AssetDiscovery} from '../dist/server/asset-discovery.js';
import {createHttpApp} from '../dist/server/http-app.js';
import {WebStore} from '../dist/server/web-store.js';
import {UserAccounts} from '../dist/server/user-accounts.js';
import {AccountSecurity} from '../dist/server/account-security.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {attachedCandidates} from '../dist/src/attached-candidates.js';
import {attachKinds, platform, platforms} from '../dist/server/platform-oauth.js';
import {listenForFetch} from '../dist/tests/http-listener.js';

/**
 * r25-auto-tiktok, the attachments (owner 2026-12-01: nobody types an ID TikTok proves from the login): an identity keeps its type and
 * Business Center, a pixel its code, and the Shop stores of each advertiser are attached (kind `stores`), proved by the list that named them.
 * Every ID is synthetic and long (a short one could turn up inside a request ID). TikTok's answer shapes for identities, pixels and stores are
 * the ones the code reads (UNVERIFIED against TikTok's pages): these fixtures pin the code's contract, not TikTok's.
 */
const key = Buffer.alloc(32, 83).toString('base64'),
  owner = {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
  json = value => new Response(JSON.stringify(value), {status: 200, headers: {'Content-Type': 'application/json'}}),
  ok = data => json({code: 0, message: 'OK', request_id: 'r', data});
const A = '7000000000001',
  B = '7000000000002',
  gmv = '/v1.3/gmv_max/store/list/',
  plain = '/v1.3/store/list/';

/** A login holding `accounts`; `answer(path, query)` is TikTok (a Response, or undefined for a route nobody expects). */
function fixture(answer, accounts = [A, B]) {
  const store = new Store(':memory:', key),
    connection = {
      id: 'tt-login',
      tenantId: 'local',
      gateway: 'tiktok_native_action',
      accounts,
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
      isDefault: true,
    },
    sent = [];
  store.putConnection(owner, connection, {accessToken: 'synthetic-access'});
  const discovery = new AssetDiscovery(store, async url => {
    const u = new URL(String(url)),
      path = u.pathname.replace('/open_api', ''),
      query = Object.fromEntries(u.searchParams);
    sent.push({path, query});
    const out = answer(path, query);
    if (out === undefined) throw Error('Unexpected synthetic route ' + path);
    return out;
  });
  return {store, connection, discovery, sent};
}
/** The automatic run's read of the kinds, for the advertisers the login holds. */
const run = async (f, kinds, accounts = f.connection.accounts) =>
  (await f.discovery.sync(f.connection, kinds, () => {}, {accounts})).groups;
const byAdvertiser = group => Object.fromEntries(group.assets.map(a => [a.parentId + ':' + a.id, a]));

// ---- Identities and pixels keep what their rows say ----------------------------------------------------------------------------

test('an identity keeps its type and its Business Center, and a pixel its code, where the row carries them; a row without them is kept as before', async () => {
  const f = fixture((path, q) => {
    if (path === '/v1.3/identity/get/')
      return ok({
        identity_list:
          q.advertiser_id === A
            ? [
                // TikTok's "0" for an identity that is no Business Center one is no Business Center.
                {
                  identity_id: 'tt-user-1',
                  identity_type: 'TT_USER',
                  display_name: 'Creator',
                  identity_authorized_bc_id: '0',
                },
                {
                  identity_id: 'bc-user-1',
                  identity_type: 'BC_AUTH_TT',
                  display_name: 'Agency creator',
                  identity_authorized_bc_id: '9001000000001',
                },
                {identity_id: 'no-type-1', display_name: 'A row that says no type'},
                {identity_id: 'odd-1', identity_type: 'not a code; drop', identity_authorized_bc_id: 'abc'},
              ]
            : [],
        page_info: {page: 1, total_page: 1},
      });
    if (path === '/v1.3/pixel/list/')
      return ok({
        pixels:
          q.advertiser_id === A
            ? [
                {pixel_id: '8800', pixel_code: 'CODE8800', pixel_name: 'Shop pixel'},
                {pixel_id: '8801', pixel_name: 'A pixel with no code'},
              ]
            : [],
        page_info: {page: 1, total_page: 1},
      });
  });
  try {
    const [identities, pixels] = await run(f, ['identities', 'pixels']);
    assert.equal(identities.complete, true);
    const rows = byAdvertiser(identities);
    assert.deepEqual(rows[A + ':tt-user-1'].facts, {identity_type: 'TT_USER'});
    assert.deepEqual(rows[A + ':bc-user-1'].facts, {
      identity_type: 'BC_AUTH_TT',
      identity_authorized_bc_id: '9001000000001',
    });
    // A row that says nothing usable has no facts at all, and is attached as it always was.
    assert.equal(Object.hasOwn(rows[A + ':no-type-1'], 'facts'), false);
    assert.equal(Object.hasOwn(rows[A + ':odd-1'], 'facts'), false);
    for (const row of Object.values(rows)) assert.equal(row.proof, '/v1.3/identity/get/');
    const codes = byAdvertiser(pixels);
    assert.deepEqual(codes[A + ':8800'].facts, {pixel_code: 'CODE8800'});
    assert.equal(Object.hasOwn(codes[A + ':8801'], 'facts'), false);
    // The resolver hands the facts to whoever chooses.
    f.store.putDocument('local', 'website_assets', 'tt-login', {
      groups: [identities, pixels],
      selected: [],
      lastSync: Date.now(),
    });
    const found = attachedCandidates(f.store, owner, {connection_id: 'tt-login', account_id: A, kind: 'identities'});
    assert.deepEqual(found.candidates.find(c => c.id === 'bc-user-1').facts, {
      identity_type: 'BC_AUTH_TT',
      identity_authorized_bc_id: '9001000000001',
    });
    assert.equal(found.state, 'read');
    // Nothing of advertiser B is in A's candidates.
    assert.deepEqual(
      attachedCandidates(f.store, owner, {connection_id: 'tt-login', account_id: B, kind: 'identities'}).candidates,
      [],
    );
  } finally {
    f.store.close();
  }
});

// ---- Stores ----------------------------------------------------------------------------------------------------------------------

const shopOne = {store_id: '9100000000001', store_name: 'Shop One', store_authorized_bc_id: '9001000000001'},
  shopTwo = {store_id: '9100000000002', store_name: 'Shop Two'};
/** TikTok's two store lists, by path and advertiser: `lists[path][advertiser]` is the answer's `data`. */
const stores = lists => (path, q) =>
  path === gmv || path === plain
    ? lists[path]?.[q.advertiser_id]
      ? ok(lists[path][q.advertiser_id])
      : ok({list: []})
    : undefined;

test('the stores of an advertiser are attached from both lists, by the advertiser alone, each proved by the list that named it', async () => {
  const f = fixture(stores({[gmv]: {[A]: {store_list: [shopOne]}}, [plain]: {[A]: {stores: [shopOne, shopTwo]}}}));
  try {
    const [group] = await run(f, ['stores']);
    assert.equal(group.kind, 'stores');
    assert.equal(group.complete, true);
    const rows = byAdvertiser(group);
    assert.deepEqual(Object.keys(rows), [A + ':9100000000001', A + ':9100000000002']);
    const one = rows[A + ':9100000000001'],
      two = rows[A + ':9100000000002'];
    assert.deepEqual(
      [one.kind, one.name, one.proof, one.facts],
      ['stores', 'Shop One', gmv, {store_authorized_bc_id: '9001000000001'}],
    );
    // A store only the second list names is attached with that list as its proof and no Business Center: AMCP is never told one.
    assert.deepEqual([two.name, two.proof, Object.hasOwn(two, 'facts')], ['Shop Two', plain, false]);
    for (const row of [one, two]) {
      assert.equal(typeof row.proofReadAt, 'number');
      // The name and the ID only: no status, no other field of TikTok's row reaches the page.
      assert.equal(row.status, undefined);
    }
    // Both lists were asked for each advertiser, with the advertiser alone (no page parameter: the captured catalog lists none).
    const asked = f.sent.filter(s => s.path === gmv || s.path === plain);
    assert.equal(asked.length, 4);
    assert.ok(asked.every(s => Object.keys(s.query).join() === 'advertiser_id'));
    assert.deepEqual([...new Set(asked.map(s => s.query.advertiser_id))].sort(), [A, B]);
  } finally {
    f.store.close();
  }
});

test('a store both lists name is one asset; the list that names its Business Center proves it, and two Business Centers are none', async () => {
  const f = fixture(
    stores({
      [gmv]: {
        [A]: {
          store_list: [
            {store_id: '9100000000011'},
            {store_id: '9100000000012', store_authorized_bc_id: '9001000000001'},
          ],
        },
      },
      [plain]: {
        [A]: {
          stores: [
            {store_id: '9100000000011', store_authorized_bc_id: '9001000000001'},
            {store_id: '9100000000012', store_authorized_bc_id: '9002000000002'},
          ],
        },
      },
    }),
  );
  try {
    const [group] = await run(f, ['stores']);
    assert.equal(group.complete, true);
    const rows = byAdvertiser(group);
    // The first list named no Business Center: the second one, which does, is the read that proves it (the one read again later).
    assert.deepEqual(
      [rows[A + ':9100000000011'].proof, rows[A + ':9100000000011'].facts],
      [plain, {store_authorized_bc_id: '9001000000001'}],
    );
    // The lists disagree: the platform's word is not one, so there is none.
    assert.equal(Object.hasOwn(rows[A + ':9100000000012'], 'facts'), false);
  } finally {
    f.store.close();
  }
});

test('a row without a usable store_id is dropped and the advertiser’s list is incomplete; an answer in no known shape, or in pages, fails that list only', async () => {
  const f = fixture(
    stores({
      // A: one good row beside one that names no store.
      [gmv]: {[A]: {store_list: [{store_name: 'No ID'}, shopOne]}},
      // B: its second list answers in a shape nobody reads.
      [plain]: {[B]: {surprise: true}},
    }),
  );
  try {
    const [group] = await run(f, ['stores']);
    assert.equal(group.complete, false);
    assert.deepEqual(
      Object.keys(byAdvertiser(group)),
      [A + ':9100000000001'],
      'the readable row stays; the row without an ID is not made up',
    );
    assert.deepEqual(
      group.diagnostics.map(d => [d.account_id, d.code]),
      [
        [A, 'ASSET_RESPONSE_INVALID'],
        [B, 'ASSET_RESPONSE_INVALID'],
      ],
    );
  } finally {
    f.store.close();
  }
  const paged = fixture(
    path =>
      path === gmv
        ? ok({store_list: [shopOne], page_info: {page: 1, total_page: 2}})
        : path === plain
          ? ok({stores: [shopTwo]})
          : undefined,
    [A],
  );
  try {
    const [group] = await run(paged, ['stores']);
    // A list that says it has another page is not read whole: its rows are not kept, the other list's are, and the advertiser is incomplete.
    assert.equal(group.complete, false);
    assert.deepEqual(Object.keys(byAdvertiser(group)), [A + ':9100000000002']);
    assert.deepEqual(
      group.diagnostics.map(d => [d.account_id, d.code]),
      [[A, 'ASSET_SYNC_LIMIT']],
    );
  } finally {
    paged.store.close();
  }
});

test('one advertiser TikTok refuses is its own diagnostic and the other keeps its stores; a tab sync attaches no proof and no facts', async () => {
  const refused = json({code: 40001, message: 'synthetic refusal', request_id: 'r'}),
    f = fixture((path, q) =>
      path === gmv || path === plain
        ? q.advertiser_id === B
          ? refused.clone()
          : ok(path === gmv ? {store_list: [shopOne]} : {stores: []})
        : undefined,
    );
  try {
    const [group] = await run(f, ['stores']);
    assert.equal(group.complete, false);
    assert.deepEqual(Object.keys(byAdvertiser(group)), [A + ':9100000000001']);
    assert.ok(group.diagnostics.length >= 1 && group.diagnostics.every(d => d.account_id === B));
    // The website's own tab sync of the kind, for the selected advertisers (no automatic run): inventory, never an attachment.
    const [tab] = (await f.discovery.sync({...f.connection, accounts: [A]}, ['stores'])).groups;
    const row = tab.assets.find(a => a.id === '9100000000001');
    assert.equal(row.proof, undefined);
    assert.equal(row.facts, undefined);
  } finally {
    f.store.close();
  }
});

test('the kind is declared once, last, and every automatic run reads it', () => {
  const tiktok = platform('tiktok');
  assert.equal(tiktok.assetKinds.at(-1), 'stores');
  assert.equal(new Set(tiktok.assetKinds).size, tiktok.assetKinds.length);
  assert.equal(attachKinds(tiktok).at(-1), 'stores');
  assert.ok(!attachKinds(tiktok).includes('ad_accounts'));
});

// ---- The website: a member limited to some advertisers ------------------------------------------------------------------------

const password = 'synthetic-tiktok-auto-owner',
  origin = 'https://amcp.shop',
  books = {
    [A]: {
      identity: {identity_id: 'tt-user-a', identity_type: 'TT_USER', display_name: 'Creator of client A'},
      store: shopOne,
    },
    [B]: {
      identity: {identity_id: 'tt-user-b', identity_type: 'TT_USER', display_name: 'Creator of client B'},
      store: {store_id: '9100000000099', store_name: 'Shop of client B', store_authorized_bc_id: '9002000000002'},
    },
  };

async function site() {
  const store = new Store(':memory:', key),
    authEnv = {AMCP_EMAIL_API_KEY: 'synthetic-email-key', AMCP_EMAIL_FROM: 'AMCP <accounts@example.test>'},
    emails = [];
  for (const p of platforms) {
    authEnv['AMCP_' + p.env + '_CLIENT_ID'] = 'synthetic-' + p.id + '-client';
    authEnv['AMCP_' + p.env + '_CLIENT_SECRET'] = 'synthetic-' + p.id + '-secret';
  }
  store.putConnection(
    owner,
    {
      id: 'tt-login',
      tenantId: 'local',
      gateway: 'tiktok_native_action',
      accounts: [],
      enabled: false,
      label: 'Synthetic TikTok',
      scopes: [],
    },
    {accessToken: 'synthetic-access'},
  );
  store.putDocument('local', 'website_assets', 'tt-login', {
    groups: [
      {
        kind: 'ad_accounts',
        complete: true,
        checkedAt: Date.now(),
        assets: [A, B].map(id => ({id, kind: 'ad_accounts', name: 'Advertiser ' + id, source: 'vendor'})),
      },
    ],
    selected: [],
    lastSync: Date.now(),
  });
  const fetcher = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'business-api.tiktok.com') {
      emails.push(JSON.parse(String(init?.body)));
      return json({id: 'mail'});
    }
    const path = url.pathname.replace('/open_api', ''),
      q = Object.fromEntries(url.searchParams),
      book = books[q.advertiser_id];
    if (path === '/v1.3/identity/get/')
      return ok({identity_list: book ? [book.identity] : [], page_info: {page: 1, total_page: 1}});
    if (path === gmv) return ok({store_list: book ? [book.store] : []});
    if (path === plain) return ok({stores: []});
    // Every other kind of the run answers an empty list.
    return ok({list: [], page_info: {page: 1, total_page: 1}});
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
  const member = async (account, email = 'member@example.test') => {
    const picked = await request(
      '/api/connections/tt-login/assets',
      'PATCH',
      {selected: ['ad_accounts:' + A, 'ad_accounts:' + B]},
      session,
    );
    assert.equal(picked.status, 200, await picked.clone().text());
    await app.locals.website.attachIdle();
    const set = saveAccessSet(store, owner, {
      name: 'Client ' + account,
      bindings: [{gateway: 'tiktok_native_action', connection_id: 'tt-login', account_id: account}],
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
    await security.accept(req(), {...link, password: 'a-long-member-passphrase', name: 'Member of ' + account});
    const user = store.db.prepare('SELECT * FROM amcp_users WHERE email=?').get(email),
      s = accounts.session(accounts.user(user.id), 'local');
    return {Cookie: web.cookie(s.id).split(';')[0], 'X-AMCP-CSRF': s.csrf};
  };
  return {
    member,
    session,
    view: async cookie => (await request('/api/connections/tt-login', 'GET', undefined, cookie)).json(),
    close: async () => {
      const end = new Promise(r => listener.close(() => r()));
      listener.closeAllConnections();
      await end;
      store.close();
    },
  };
}
const kindOf = (view, kind) => view.groups.find(g => g.kind === kind);

test('a member limited to one advertiser sees only its stores and identities, with their facts, and none of another client’s', async () => {
  const s = await site();
  try {
    const cookie = await s.member(A),
      admin = await s.view(s.session),
      seen = await s.view(cookie);
    assert.deepEqual(
      kindOf(admin, 'stores')
        .assets.map(a => a.parentId + ':' + a.id)
        .sort(),
      [A + ':9100000000001', B + ':9100000000099'],
    );
    assert.deepEqual(
      kindOf(seen, 'stores').assets.map(a => a.parentId + ':' + a.id),
      [A + ':9100000000001'],
    );
    assert.deepEqual(
      kindOf(seen, 'identities').assets.map(a => a.parentId + ':' + a.id),
      [A + ':tt-user-a'],
    );
    const text = JSON.stringify(seen);
    for (const hidden of [B, '9100000000099', 'Shop of client B', 'tt-user-b', 'Creator of client B', '9002000000002'])
      assert.ok(!text.includes(hidden), hidden + ' reached a member limited to advertiser ' + A);
    // What the member does see of their own: the name and the ID of a store, and the Business Center the fills use.
    assert.equal(kindOf(seen, 'stores').assets[0].name, 'Shop One');
  } finally {
    await s.close();
  }
});
