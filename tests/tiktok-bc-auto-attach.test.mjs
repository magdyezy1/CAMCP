import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {overCap, pageOf} from './helpers/tiktok-page-caps.mjs';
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
import {attachKinds, platform, platforms} from '../dist/server/platform-oauth.js';
import {tiktokCatalogBindingHooks} from '../dist/src/tiktok-catalog-scope.js';
import {listenForFetch} from '../dist/tests/http-listener.js';

/**
 * r25-tiktok-bc-auto, item 1 (owner 2026-12-01): the automatic run attaches to each held advertiser the Business Centers whose ADVERTISER
 * assets list it (kind `business_center_links`), proved by the asset read, and a member limited to some advertisers sees only their own.
 * Every ID is synthetic. The answer shapes are the ones the code reads (TikTok's pages of 2026-12-01 confirm `data.list[].asset_id`).
 */
const key = Buffer.alloc(32, 77).toString('base64'),
  owner = {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
  json = value => new Response(JSON.stringify(value), {status: 200, headers: {'Content-Type': 'application/json'}});

/** TikTok's answer for the Business Center reads of `centers` ({bc_id: {name, advertisers}}); `failing` Business Centers refuse their list. */
function answer(centers, failing, path, q) {
  const refused = overCap(path, q);
  if (refused) return json(refused);
  if (path === '/v1.3/bc/get/')
    return json(
      pageOf(
        Object.entries(centers).map(([bc_id, c]) => ({bc_info: {bc_id, name: c.name}})),
        q,
      ),
    );
  if (path === '/v1.3/bc/asset/get/') {
    if (q.asset_type !== 'ADVERTISER') return json(pageOf([], q));
    if (failing.includes(q.bc_id)) return json({code: 40001, message: 'synthetic refusal', request_id: 'r'});
    return json(
      pageOf(
        centers[q.bc_id].advertisers.map(asset_id => ({asset_id})),
        q,
      ),
    );
  }
  return undefined;
}

function fixture(centers, {failing = [], accounts = ['111', '222', '333']} = {}) {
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
      q = Object.fromEntries(u.searchParams);
    sent.push({path, query: q});
    const out = answer(centers, failing, path, q);
    if (!out) throw Error('Unexpected synthetic route ' + path);
    return out;
  });
  return {store, connection, discovery, sent};
}
/** The automatic run's read of the kind, for the accounts the login holds. */
const attach = async (f, accounts = f.connection.accounts) =>
  (await f.discovery.sync(f.connection, ['business_center_links'], () => {}, {accounts})).groups[0];
const links = group => group.assets.map(a => a.id + ' on ' + a.parentId).sort();

const world = {
  9001: {name: 'Agency BC', advertisers: ['111', '222', '999000111']},
  9002: {name: 'Shop BC', advertisers: ['333']},
  9003: {name: 'Stranger BC', advertisers: ['888000222']},
};

test('a Business Center is attached to each held advertiser it lists, proved by the asset read; one that lists none of ours is left out', async () => {
  const f = fixture(world);
  try {
    const group = await attach(f);
    assert.equal(group.kind, 'business_center_links');
    assert.equal(group.complete, true);
    // Two held advertisers in one Business Center and one in another: one asset each, the parent is the advertiser.
    assert.deepEqual(links(group), ['9001 on 111', '9001 on 222', '9002 on 333']);
    assert.deepEqual(group.assets.map(a => a.name).sort(), ['Agency BC', 'Agency BC', 'Shop BC']);
    for (const a of group.assets) {
      assert.equal(a.kind, 'business_center_links');
      assert.equal(a.proof, '/v1.3/bc/asset/get/');
      assert.equal(typeof a.proofReadAt, 'number');
    }
    // The Business Center that holds no held advertiser, and every advertiser the login does not hold, are nowhere in it.
    assert.doesNotMatch(JSON.stringify(group), /999000111|888000222|Stranger BC|"9003"/);
    // The login's Business Center list, then each Business Center's advertisers: nothing else is read.
    assert.deepEqual([...new Set(f.sent.map(s => s.path))], ['/v1.3/bc/get/', '/v1.3/bc/asset/get/']);
    assert.ok(f.sent.filter(s => s.path === '/v1.3/bc/asset/get/').every(s => s.query.asset_type === 'ADVERTISER'));
  } finally {
    f.store.close();
  }
});

test('an advertiser is attached only to the Business Centers that list it, and only the held ones are read for', async () => {
  const f = fixture(world, {accounts: ['333']});
  try {
    assert.deepEqual(links(await attach(f)), ['9002 on 333']);
  } finally {
    f.store.close();
  }
});

test('one Business Center that fails is its own diagnostic, and the others keep their attachments', async () => {
  const f = fixture(world, {failing: ['9002']});
  try {
    const group = await attach(f);
    assert.equal(group.complete, false);
    assert.deepEqual(links(group), ['9001 on 111', '9001 on 222']);
    assert.deepEqual(
      group.diagnostics.map(d => d.parent_id),
      ['9002'],
    );
    assert.match(group.error, /Some Business Centers could not be read/);
  } finally {
    f.store.close();
  }
});

test('the reads stay within TikTok’s page caps: fifty a page, an advertiser on the third page is found', async () => {
  const many = [...Array.from({length: 119}, (_, i) => String(40000 + i)), '333'],
    f = fixture({9001: {name: 'Big BC', advertisers: many}});
  try {
    const group = await attach(f);
    assert.equal(group.complete, true, JSON.stringify(group.diagnostics));
    assert.deepEqual(links(group), ['9001 on 333']);
    const reads = f.sent.filter(s => s.path === '/v1.3/bc/asset/get/');
    assert.deepEqual(
      reads.map(s => [s.query.page, s.query.page_size]),
      [
        ['1', '50'],
        ['2', '50'],
        ['3', '50'],
      ],
    );
    assert.equal(f.sent.find(s => s.path === '/v1.3/bc/get/').query.page_size, '50');
  } finally {
    f.store.close();
  }
});

test('a Business Center with more than ten pages of advertisers is that Business Center’s ASSET_SYNC_LIMIT, and no other is held back', async () => {
  const f = fixture({
    9001: {name: 'Huge BC', advertisers: Array.from({length: 501}, (_, i) => String(40000 + i))},
    9002: world[9002],
  });
  try {
    const group = await attach(f);
    assert.equal(group.complete, false);
    assert.deepEqual(links(group), ['9002 on 333']);
    assert.deepEqual(
      group.diagnostics.map(d => [d.parent_id, d.code]),
      [['9001', 'ASSET_SYNC_LIMIT']],
    );
    assert.equal(f.sent.filter(s => s.path === '/v1.3/bc/asset/get/' && s.query.bc_id === '9001').length, 10);
  } finally {
    f.store.close();
  }
});

test('the kind is declared once, after the others, and the picker’s login-wide list is still no asset kind', () => {
  const tiktok = platform('tiktok');
  // r25-auto-tiktok adds `stores` after it: the one property pinned here is that the Business Center kind is declared once and the list holds no picker kind.
  assert.deepEqual(tiktok.assetKinds, [
    'ad_accounts',
    'pixels',
    'identities',
    'catalogs',
    'apps',
    'instant_pages',
    'business_center_links',
    'stores',
  ]);
  assert.ok(attachKinds(tiktok).includes('business_center_links'));
  assert.ok(!tiktok.assetKinds.includes('business_centers'));
});

test('the administrator’s picker lists every Business Center of the login, unparented, exactly as before', async () => {
  const f = fixture(world);
  try {
    const group = await f.discovery.list(f.connection, 'business_centers');
    assert.equal(group.complete, true);
    assert.deepEqual(
      group.assets.map(a => [a.id, a.name, a.parentId]),
      [
        ['9001', 'Agency BC', undefined],
        ['9002', 'Shop BC', undefined],
        ['9003', 'Stranger BC', undefined],
      ],
    );
    assert.deepEqual(
      f.sent.map(s => s.path),
      ['/v1.3/bc/get/'],
    );
    // It is still no kind a sync may name.
    await assert.rejects(f.discovery.sync(f.connection, ['business_centers']), e =>
      assertRefused(e, 'ASSET_KIND_INVALID'),
    );
  } finally {
    f.store.close();
  }
});

test('an attachment is information: it records no binding and admits nothing', async () => {
  const f = fixture(world);
  try {
    const group = await attach(f);
    tiktokCatalogBindingHooks.attach(f.store, f.connection, {
      kind: 'business_center_links',
      assets: group.assets,
      complete: true,
      readAt: Date.now(),
    });
    assert.deepEqual(tiktokCatalogBindingHooks.list(f.store, f.connection), []);
  } finally {
    f.store.close();
  }
});

// ---- The website: a member limited to some advertisers ------------------------------------------------------------------

const password = 'synthetic-bc-links-owner',
  origin = 'https://amcp.shop',
  clients = {
    9001: {name: 'Client A BC', advertisers: ['111']},
    9002: {name: 'Client B BC', advertisers: ['222']},
    9003: {name: 'Agency BC', advertisers: ['111', '222']},
  };

async function site({failing = []} = {}) {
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
  // What the connect stored: the advertisers the login holds, none selected yet.
  store.putDocument('local', 'website_assets', 'tt-login', {
    groups: [
      {
        kind: 'ad_accounts',
        complete: true,
        checkedAt: Date.now(),
        assets: ['111', '222'].map(id => ({id, kind: 'ad_accounts', name: 'Advertiser ' + id, source: 'vendor'})),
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
      out = answer(clients, failing, path, Object.fromEntries(url.searchParams));
    // Every other kind of the run answers an empty list.
    return out ?? json({code: 0, data: {list: [], page_info: {page: 1, total_page: 1}}});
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
  /** The administrator selects both advertisers (which starts the automatic run), then invites a member limited to `account`. */
  const member = async (account, email = 'member@example.test') => {
    const picked = await request(
      '/api/connections/tt-login/assets',
      'PATCH',
      {selected: ['ad_accounts:111', 'ad_accounts:222']},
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
    request,
    session,
    member,
    view: async cookie => (await request('/api/connections/tt-login', 'GET', undefined, cookie)).json(),
    close: async () => {
      const end = new Promise(r => listener.close(() => r()));
      listener.closeAllConnections();
      await end;
      store.close();
    },
  };
}
const group = view => view.groups.find(g => g.kind === 'business_center_links');

test('a member limited to one advertiser sees only the Business Centers of that advertiser, and no other client’s', async () => {
  const s = await site();
  try {
    const cookie = await s.member('111'),
      admin = await s.view(s.session),
      seen = await s.view(cookie);
    // The automatic run attached every Business Center to every advertiser it lists.
    assert.deepEqual(links(group(admin)), ['9001 on 111', '9002 on 222', '9003 on 111', '9003 on 222']);
    // The member limited to 111 sees the Business Centers of 111 only.
    assert.deepEqual(links(group(seen)), ['9001 on 111', '9003 on 111']);
    const text = JSON.stringify(seen);
    for (const hidden of ['Client B BC', '"9002"', '"222"', 'Advertiser 222'])
      assert.ok(!text.includes(hidden), hidden + ' reached a member limited to advertiser 111');
  } finally {
    await s.close();
  }
});

test('a Business Center that fails is the administrator’s diagnostic; the member limited to another advertiser reads one fixed sentence', async () => {
  const s = await site({failing: ['9002']});
  try {
    const cookie = await s.member('111'),
      admin = await s.view(s.session),
      seen = await s.view(cookie);
    assert.deepEqual(
      group(admin).diagnostics.map(d => d.parent_id),
      ['9002'],
    );
    assert.deepEqual(links(group(admin)), ['9001 on 111', '9003 on 111', '9003 on 222']);
    // 9002 lists only 222: the member's own Business Centers are intact, and the failure of another client's is not described to them.
    assert.deepEqual(links(group(seen)), ['9001 on 111', '9003 on 111']);
    assert.deepEqual(group(seen).diagnostics, []);
    assert.equal(group(seen).error, 'Some assets could not be read.');
    const text = JSON.stringify(seen);
    for (const hidden of ['Client B BC', '"9002"', '"222"', 'synthetic refusal'])
      assert.ok(!text.includes(hidden), hidden + ' reached a member limited to advertiser 111');
  } finally {
    await s.close();
  }
});
