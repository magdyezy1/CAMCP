// r25-auto-attach, package A: when a login connects, every other asset kind of its platform is discovered for the
// accounts it holds, with no manual sync, stored the way a tab sync stores it, and a member limited to one advertiser sees
// only that advertiser's attachments. Synthetic IDs; the provider is a fetcher that answers Meta's Graph routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {readOnlyPolicy} from '../dist/src/preflight.js';
import {createHttpApp} from '../dist/server/http-app.js';
import {WebStore} from '../dist/server/web-store.js';
import {UserAccounts} from '../dist/server/user-accounts.js';
import {AccountSecurity} from '../dist/server/account-security.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {platforms, attachKinds, platform} from '../dist/server/platform-oauth.js';
import {listenForFetch} from '../dist/tests/http-listener.js';

const key = Buffer.alloc(32, 72).toString('base64'),
  origin = 'https://amcp.shop',
  password = 'synthetic-auto-attach-owner',
  json = (value, status = 200) =>
    new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json'}});

async function site({catalogsFail = true} = {}) {
  const store = new Store(':memory:', key),
    authEnv = {AMCP_EMAIL_API_KEY: 'synthetic-email-key', AMCP_EMAIL_FROM: 'AMCP <accounts@example.test>'},
    emails = [],
    traces = [],
    calls = [];
  for (const p of platforms) {
    authEnv['AMCP_' + p.env + '_CLIENT_ID'] = 'synthetic-' + p.id + '-client';
    authEnv['AMCP_' + p.env + '_CLIENT_SECRET'] = 'synthetic-' + p.id + '-secret';
  }
  const fetcher = async (input, init) => {
    const url = new URL(String(input)),
      path = url.pathname.replace('/v26.0', '');
    calls.push((init?.method ?? 'GET') + ' ' + path);
    traces.push({path, wire: url.search + JSON.stringify(init?.headers ?? {})});
    if (url.hostname !== 'graph.facebook.com') {
      emails.push(JSON.parse(String(init?.body)));
      return json({id: 'mail'});
    }
    if (path === '/oauth/access_token') return json({access_token: 'synthetic-meta-access', expires_in: 5184000});
    if (path === '/me/adaccounts')
      return json({
        data: [
          {id: 'act_111', account_id: '111', name: 'Client A account', currency: 'USD'},
          {id: 'act_222', account_id: '222', name: 'Client B account', currency: 'USD'},
        ],
      });
    if (path === '/me') return json({id: '2000002', name: 'Meta Person'});
    if (path === '/me/permissions') return json({data: []});
    const edge = /^\/act_(\d+)\/(\w+)$/.exec(path);
    if (!edge) throw Error('Unexpected synthetic provider route: ' + path);
    const [, account, name] = edge;
    if (name === 'product_catalogs' && catalogsFail)
      return json({error: {message: 'Synthetic refusal', type: 'OAuthException', code: 100}}, 400);
    const rows = {
      adspixels: [{id: 'pixel-' + account, name: 'Pixel ' + account}],
      promote_pages: account === '111' ? [{id: 'page-1', name: 'Page of 111'}] : [],
    }[name];
    return json({data: rows ?? []});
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
    return progress.connectionId;
  };
  /** The connection as a cookie holder sees it, once the background run has stored the group of `kind`. */
  const view = async (id, cookie, kind) => {
    await app.locals.website.attachIdle();
    const v = await (await request('/api/connections/' + id, 'GET', undefined, cookie)).json();
    assert.ok(
      v.groups?.some(g => g.kind === kind),
      'the automatic run stored ' + kind,
    );
    return v;
  };
  return {
    store,
    web,
    options,
    emails,
    calls,
    traces,
    website: app.locals.website,
    request,
    session,
    connect,
    view,
    close: async () => {
      const end = new Promise(r => listener.close(() => r()));
      listener.closeAllConnections();
      await end;
      store.close();
    },
  };
}

test('every platform’s automatic kinds are its asset kinds beyond its accounts and the kinds a person selects', () => {
  assert.deepEqual(attachKinds(platform('meta')), [
    'pages',
    'instagram',
    'catalogs',
    'pixels',
    'mobile_apps',
    'custom_conversions',
  ]);
  assert.deepEqual(attachKinds(platform('tiktok')), ['pixels', 'identities', 'catalogs', 'apps', 'instant_pages']);
  // Drive's folders and Business Profile's business accounts are selected by a person, never discovered for accounts.
  assert.deepEqual(attachKinds(platform('drive')), []);
  assert.deepEqual(attachKinds(platform('google_business')), []);
  assert.deepEqual(attachKinds(platform('sheets')), []);
});

test('a login that connects discovers every kind for every account it holds, with no manual sync; one failed kind blocks no other', async () => {
  const s = await site();
  try {
    const id = await s.connect(),
      v = await s.view(id, s.session, 'custom_conversions');
    // Nothing but the connect was asked of the website (no sync route was requested), yet the pixels were read.
    assert.ok(s.calls.some(c => c.endsWith('/act_111/adspixels')));
    const group = kind => v.groups.find(g => g.kind === kind);
    const pixels = group('pixels');
    assert.equal(pixels.complete, true);
    assert.deepEqual(
      pixels.assets.map(a => a.id + ' on ' + a.parentId),
      ['pixel-111 on 111', 'pixel-222 on 222'],
    );
    // Each attachment records the read that proved it and when it was read.
    assert.match(pixels.assets[0].proof, /\/act_111\/adspixels$/);
    assert.equal(typeof pixels.assets[0].proofReadAt, 'number');
    assert.equal(typeof pixels.checkedAt, 'number');
    // A Page is attached through the ad account's own edge, never because the login can see it.
    assert.deepEqual(
      group('pages').assets.map(a => [a.id, a.parentId, a.providerId]),
      [['111~page-1', '111', 'page-1']],
    );
    assert.ok(s.calls.some(c => c.endsWith('/act_111/promote_pages')));
    assert.ok(!s.calls.some(c => c.endsWith('/me/accounts')), 'the login’s visible Pages are not read');
    // The failed kind says why on its own group and blocks nothing; the login stays connected.
    const catalogs = group('catalogs');
    assert.equal(catalogs.complete, false);
    assert.ok(catalogs.diagnostics.length >= 1);
    assert.deepEqual(catalogs.assets, []);
    assert.equal(v.error, null);
    assert.equal(v.status, 'selection_required');
    // The accounts and what is selected are exactly what the connect stored.
    assert.deepEqual(
      group('ad_accounts').assets.map(a => a.id),
      ['111', '222'],
    );
    assert.deepEqual(v.selected, []);
    const run = s.store
      .audit('local', 1000)
      .map(r => JSON.parse(r.event))
      .filter(e => e.event === 'website_asset_sync' && e.automatic === true);
    assert.equal(run.length, 1);
    assert.equal(run[0].complete, false);
  } finally {
    await s.close();
  }
});

test('a member limited to one advertiser sees only that advertiser’s attachments, not the others’ nor their diagnostics', async () => {
  const s = await site();
  try {
    const id = await s.connect();
    await s.view(id, s.session, 'custom_conversions');
    // The administrator selects both advertisers, then limits a member to 111.
    const picked = await s.request(
      '/api/connections/' + id + '/assets',
      'PATCH',
      {selected: ['ad_accounts:111', 'ad_accounts:222']},
      s.session,
    );
    assert.equal(picked.status, 200, await picked.clone().text());
    const set = saveAccessSet(
      s.store,
      {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
      {name: 'Client A', bindings: [{gateway: 'meta_native_action', connection_id: id, account_id: '111'}]},
    );
    const accounts = new UserAccounts(s.web),
      security = new AccountSecurity(accounts),
      door = await s.web.signIn(password, '127.0.0.1'),
      req = session => ({
        headers: {origin, ...(session ? {cookie: s.web.cookie(session.id), 'x-amcp-csrf': session.csrf} : {})},
        socket: {remoteAddress: '127.0.0.1'},
        get: h => (h.toLowerCase() === 'origin' ? origin : undefined),
      });
    await security.invite(req(door), {email: 'member@example.test', role: 'viewer', access_set_id: set.id});
    await accounts.deliverEmails();
    const link = Object.fromEntries(
      new URLSearchParams(new URL(s.emails.at(-1).text.match(/https:\/\/\S+/)[0]).hash.slice(1)),
    );
    await security.accept(req(), {...link, password: 'a-long-member-passphrase', name: 'Client A viewer'});
    const user = s.store.db.prepare('SELECT * FROM amcp_users WHERE email=?').get('member@example.test');
    const member = accounts.session(accounts.user(user.id), 'local'),
      cookie = {Cookie: s.web.cookie(member.id).split(';')[0], 'X-AMCP-CSRF': member.csrf};
    const seen = await (await s.request('/api/connections/' + id, 'GET', undefined, cookie)).json();
    const group = kind => seen.groups.find(g => g.kind === kind);
    assert.deepEqual(
      group('pixels').assets.map(a => a.id),
      ['pixel-111'],
    );
    assert.deepEqual(
      group('pages').assets.map(a => a.id),
      ['111~page-1'],
    );
    // The failed catalogs kind shows the member no diagnostics (they may name another advertiser).
    assert.equal(group('catalogs').diagnostics, undefined);
    const text = JSON.stringify(seen);
    for (const other of ['pixel-222', 'Pixel 222', 'Client B account'])
      assert.ok(!text.includes(other), other + ' reached a member limited to Client A');
    assert.ok(seen.groups.flatMap(g => g.assets).every(a => a.parentId === undefined || a.parentId === '111'));
    // The administrator still sees both.
    const all = await (await s.request('/api/connections/' + id, 'GET', undefined, s.session)).json();
    assert.deepEqual(
      all.groups.find(g => g.kind === 'pixels').assets.map(a => a.id),
      ['pixel-111', 'pixel-222'],
    );
  } finally {
    await s.close();
  }
});

test('a manual account sync refreshes the attachments too, and its own failure still sets the login’s status', async () => {
  const s = await site({catalogsFail: false});
  try {
    const id = await s.connect();
    const first = await s.view(id, s.session, 'custom_conversions');
    assert.equal(first.groups.find(g => g.kind === 'catalogs').complete, true);
    const before = s.calls.filter(c => c.endsWith('/act_111/adspixels')).length;
    const synced = await s.request('/api/connections/' + id + '/sync', 'POST', {}, s.session);
    assert.equal(synced.status, 200);
    await s.website.attachIdle();
    assert.equal(s.calls.filter(c => c.endsWith('/act_111/adspixels')).length, before + 1);
    // A tab sync names its kinds and does not start a run.
    const tab = s.calls.length;
    await s.request('/api/connections/' + id + '/sync', 'POST', {kinds: ['ad_accounts']}, s.session);
    await s.website.attachIdle();
    assert.ok(!s.calls.slice(tab).some(c => c.endsWith('/adspixels')));
  } finally {
    await s.close();
  }
});

test('a run started for one login reads only that login’s accounts with that login’s credentials, in every workspace', async () => {
  const s = await site();
  try {
    const mine = await s.connect();
    await s.website.attachIdle();
    // A login of another workspace, with its own token and its own account, known only to that workspace.
    const other = {tenantId: 'other-workspace', userId: 'other-admin', role: 'admin'};
    s.store.ensureTenant(other.tenantId);
    s.store.putConnection(
      other,
      {
        id: 'other-login',
        tenantId: other.tenantId,
        gateway: 'meta_native_action',
        accounts: [],
        enabled: false,
        label: 'Other workspace login',
        scopes: ['ads_read'],
      },
      {accessToken: 'synthetic-other-workspace-token', expiresAt: Date.now() + 3600000},
    );
    s.store.putDocument(other.tenantId, 'website_assets', 'other-login', {
      groups: [
        {
          kind: 'ad_accounts',
          complete: true,
          assets: [{id: '333', kind: 'ad_accounts', name: 'Other account', source: 'vendor'}],
        },
      ],
      selected: [],
      lastSync: Date.now(),
    });
    s.traces.length = 0;
    await Promise.all([s.website.attach(other.tenantId, 'other-login'), s.website.attach('local', mine)]);
    await s.website.attachIdle();
    const reads = s.traces.filter(t => /^\/act_\d+\//.test(t.path));
    assert.ok(reads.length > 0);
    for (const t of reads) {
      const own = t.wire.includes('synthetic-other-workspace-token');
      assert.equal(/^\/act_333\//.test(t.path), own, t.path + ' read with the wrong login’s token');
    }
    assert.ok(reads.some(t => t.path.startsWith('/act_333/')));
    assert.ok(reads.some(t => t.path.startsWith('/act_111/')));
    // Each workspace stored the result under its own login only.
    assert.ok(s.store.document(other.tenantId, 'website_assets', 'other-login').groups.some(g => g.kind === 'pixels'));
    assert.ok(
      !JSON.stringify(s.store.document('local', 'website_assets', mine)).includes('333'),
      'the other workspace’s account never reached this login’s inventory',
    );
  } finally {
    await s.close();
  }
});
