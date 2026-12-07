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
import {platforms, attachKinds, attachAccounts, platform} from '../dist/server/platform-oauth.js';
import {listenForFetch} from '../dist/tests/http-listener.js';
import {wholeId} from './helpers/whole-id.mjs';

const key = Buffer.alloc(32, 72).toString('base64'),
  origin = 'https://amcp.shop',
  password = 'synthetic-auto-attach-owner',
  json = (value, status = 200) =>
    new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json'}});

async function site({catalogsFail = true, failEdges = [], sharedPixel = false, promoteTwo = false} = {}) {
  const control = {accountsFail: false},
    store = new Store(':memory:', key),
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
    traces.push({path, wire: url.search + JSON.stringify(Object.fromEntries(new Headers(init?.headers ?? {})))});
    if (url.hostname !== 'graph.facebook.com') {
      emails.push(JSON.parse(String(init?.body)));
      return json({id: 'mail'});
    }
    if (path === '/oauth/access_token') return json({access_token: 'synthetic-meta-access', expires_in: 5184000});
    if (path === '/me/adaccounts' && control.accountsFail)
      return json({error: {message: 'Synthetic accounts refusal', type: 'OAuthException', code: 2}}, 400);
    if (path === '/me/adaccounts')
      return json({
        data: [
          {id: 'act_111', account_id: '111', name: 'Client A account', currency: 'USD'},
          {id: 'act_222', account_id: '222', name: 'Client B account', currency: 'USD'},
        ],
      });
    // A tab sync of Pages lists what the login can see, with no account.
    if (path === '/me/accounts') return json({data: [{id: 'page-visible', name: 'Visible page'}]});
    if (path === '/me') return json({id: '2000002', name: 'Meta Person'});
    if (path === '/me/permissions') return json({data: []});
    // r25-tiktok-page-size: an ad account has no catalogs edge; its business lists the owned and the shared-in catalogs.
    // Only account 111 has a business (9111): it owns cat-111 and has shared-111 shared in. Account 222 has none.
    const act = /^\/act_(\d+)$/.exec(path);
    if (act) {
      if (catalogsFail || failEdges.includes(act[1] + '/catalogs'))
        return json({error: {message: 'Synthetic refusal for act_' + act[1], type: 'OAuthException', code: 100}}, 400);
      return json({id: 'act_' + act[1], ...(act[1] === '111' ? {business: {id: '9111'}} : {})});
    }
    const business = /^\/(\d+)\/(owned|client)_product_catalogs$/.exec(path);
    if (business)
      return json({
        data:
          business[1] !== '9111'
            ? [{id: 'foreign-catalog', name: 'Another business'}]
            : business[2] === 'owned'
              ? [{id: 'cat-111', name: 'Owned catalog'}]
              : [{id: 'shared-111', name: 'Shared-in catalog'}],
      });
    // r25-auto-meta-snap: the lead forms of a Page that an ad account promotes (one form each; never a lead).
    const leadForms = /^\/(page-\d+)\/leadgen_forms$/.exec(path);
    if (leadForms)
      return json({data: [{id: 'form-' + leadForms[1], name: 'Form of ' + leadForms[1], status: 'ACTIVE'}]});
    const edge = /^\/act_(\d+)\/(\w+)$/.exec(path);
    if (!edge) throw Error('Unexpected synthetic provider route: ' + path);
    const [, account, name] = edge;
    // One account that refuses one edge, in its own words (they name the account and the provider's text).
    if (failEdges.includes(account + '/' + name))
      return json({error: {message: 'Synthetic refusal for act_' + account, type: 'OAuthException', code: 100}}, 400);
    const rows = {
      adspixels: sharedPixel
        ? [{id: 'pixel-shared', name: 'Shared pixel'}]
        : [{id: 'pixel-' + account, name: 'Pixel ' + account}],
      promote_pages:
        account === '111'
          ? [{id: 'page-1', name: 'Page of 111'}]
          : promoteTwo
            ? [{id: 'page-2', name: 'Page of 222'}]
            : [],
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
  /** A member limited to one account of the login: the administrator selects every account, then invites the member. */
  const member = async (id, account, email = 'member@example.test') => {
    const picked = await request(
      '/api/connections/' + id + '/assets',
      'PATCH',
      {selected: ['ad_accounts:111', 'ad_accounts:222']},
      session,
    );
    assert.equal(picked.status, 200, await picked.clone().text());
    await app.locals.website.attachIdle();
    const set = saveAccessSet(
      store,
      {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
      {name: 'Client ' + account, bindings: [{gateway: 'meta_native_action', connection_id: id, account_id: account}]},
    );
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
    control,
    member,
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
    // r25-auto-meta-snap: the lead forms of the Pages an ad account promotes.
    'lead_forms',
  ]);
  // r25-tiktok-bc-auto: the Business Centers that hold each advertiser are attached too (the picker's login-wide list is no kind).
  // r25-auto-tiktok: the Shop stores TikTok lists for each advertiser are attached too (kind `stores`, last).
  assert.deepEqual(attachKinds(platform('tiktok')), [
    'pixels',
    'identities',
    'catalogs',
    'apps',
    'instant_pages',
    'business_center_links',
    'stores',
  ]);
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
      [['page-1', '111', 'page-1']],
    );
    assert.ok(s.calls.some(c => c.endsWith('/act_111/promote_pages')));
    assert.ok(!s.calls.some(c => c.endsWith('/me/accounts')), 'the login’s visible Pages are not read');
    // r25-auto-meta-snap: a lead form is attached to the ad account that promotes its Page, with the Page as its container; the Pages an ad
    // account promotes are read once for both kinds, and only the forms are read of a Page, never its leads.
    assert.deepEqual(
      group('lead_forms').assets.map(a => [a.id, a.parentId, a.containerId, a.status]),
      [['form-page-1', '111', 'page-1', 'ACTIVE']],
    );
    assert.equal(s.calls.filter(c => c.endsWith('/act_111/promote_pages')).length, 1);
    assert.ok(s.calls.some(c => c.endsWith('/page-1/leadgen_forms')));
    assert.ok(!s.calls.some(c => /\/leads/.test(c)));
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
    const cookie = await s.member(id, '111');
    const seen = await (await s.request('/api/connections/' + id, 'GET', undefined, cookie)).json();
    const group = kind => seen.groups.find(g => g.kind === kind);
    assert.deepEqual(
      group('pixels').assets.map(a => a.id),
      ['pixel-111'],
    );
    assert.deepEqual(
      group('pages').assets.map(a => a.id),
      ['page-1'],
    );
    // The failed catalogs kind (both accounts refuse it) names none of them to this member: no diagnostics of 222.
    assert.ok(
      group('catalogs').diagnostics.every(d => d.account_id === '111'),
      'only the member’s own account is named',
    );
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

// r25-auto-meta-snap: a lead form follows the ad account that promotes its Page, like every other attachment.
test('a member limited to one advertiser sees only the lead forms of the Pages their own ad account promotes', async () => {
  const s = await site({catalogsFail: false, promoteTwo: true});
  try {
    const id = await s.connect();
    await s.view(id, s.session, 'custom_conversions');
    const cookie = await s.member(id, '111'),
      seen = await (await s.request('/api/connections/' + id, 'GET', undefined, cookie)).json(),
      forms = v => v.groups.find(g => g.kind === 'lead_forms').assets.map(a => [a.id, a.parentId, a.containerId]);
    assert.deepEqual(forms(seen), [['form-page-1', '111', 'page-1']]);
    const text = JSON.stringify(seen);
    for (const other of ['form-page-2', 'Form of page-2', 'Page of 222', 'page-2'])
      assert.ok(!text.includes(other), other + ' reached a member limited to Client A');
    // The administrator sees both, each on its own ad account.
    const all = await (await s.request('/api/connections/' + id, 'GET', undefined, s.session)).json();
    assert.deepEqual(forms(all), [
      ['form-page-1', '111', 'page-1'],
      ['form-page-2', '222', 'page-2'],
    ]);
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
    // A tab sync of any other kind names its kinds and does not start a run.
    const tab = s.calls.length;
    await s.request('/api/connections/' + id + '/sync', 'POST', {kinds: ['pages']}, s.session);
    await s.website.attachIdle();
    assert.ok(!s.calls.slice(tab).some(c => c.endsWith('/adspixels')));
    // r25-tiktok-page-size: the website's Sync button sends exactly [selectionKind]; that is an account sync and attaches too.
    const button = s.calls.length;
    await s.request('/api/connections/' + id + '/sync', 'POST', {kinds: ['ad_accounts']}, s.session);
    await s.website.attachIdle();
    assert.equal(s.calls.slice(button).filter(c => c.endsWith('/act_111/adspixels')).length, 1);
    // Naming the account kind beside another is not the button: a tab sync, no run.
    const both = s.calls.length;
    await s.request('/api/connections/' + id + '/sync', 'POST', {kinds: ['ad_accounts', 'pages']}, s.session);
    await s.website.attachIdle();
    assert.ok(!s.calls.slice(both).some(c => c.endsWith('/adspixels')));
  } finally {
    await s.close();
  }
});

test('B1: a member limited to 111 sees no 222 and no act_222 in any group, error or response, whatever failed there', async () => {
  const s = await site({failEdges: ['222/promote_pages', '222/adspixels']});
  try {
    const id = await s.connect();
    await s.view(id, s.session, 'custom_conversions');
    const cookie = await s.member(id, '111');
    // The routes that return connections and groups: the connection's page and the platform list.
    const responses = [
      await (await s.request('/api/connections/' + id, 'GET', undefined, cookie)).json(),
      await (await s.request('/api/platforms', 'GET', undefined, cookie)).json(),
    ];
    for (const r of responses) {
      const text = JSON.stringify(r);
      assert.ok(!text.includes('act_222'), 'act_222 reached the member');
      assert.ok(!text.includes('"222"') && !text.includes('222:'), '222 reached the member');
      assert.ok(!text.includes('Synthetic refusal for act_222'), 'the provider’s words about 222 reached the member');
    }
    const mine = responses[0],
      pages = mine.groups.find(g => g.kind === 'pages');
    // 222 failed this kind and 111 did not: the group says so in one fixed sentence, naming no account.
    assert.equal(pages.complete, false);
    assert.equal(pages.error, 'Some assets could not be read.');
    assert.deepEqual(pages.diagnostics, []);
    assert.deepEqual(
      pages.assets.map(a => a.id),
      ['page-1'],
    );
    // The administrator still sees what failed and where.
    const all = await (await s.request('/api/connections/' + id, 'GET', undefined, s.session)).json();
    assert.match(all.groups.find(g => g.kind === 'pages').error, /222/);
  } finally {
    await s.close();
  }
});

test('S3-B (r25-error-leftovers): a member limited to an access set gets `skipped: []` for a group that skipped containers, naming none; the administrator still sees them', async () => {
  const s = await site({catalogsFail: false});
  try {
    const id = await s.connect();
    await s.view(id, s.session, 'custom_conversions');
    const cookie = await s.member(id, '111');
    // A group the way a TikTok sync stores it after a Business Center refused the asset type (the container ID is synthetic).
    const doc = s.store.document('local', 'website_assets', id);
    s.store.putDocument('local', 'website_assets', id, {
      ...doc,
      groups: doc.groups.map(g =>
        g.kind === 'catalogs'
          ? {...g, skipped: [{container: '9001999', code: '40002', message: 'synthetic provider words'}]}
          : g,
      ),
    });
    const mine = await (await s.request('/api/connections/' + id, 'GET', undefined, cookie)).json(),
      all = await (await s.request('/api/connections/' + id, 'GET', undefined, s.session)).json();
    assert.deepEqual(mine.groups.find(g => g.kind === 'catalogs').skipped, []);
    assert.ok(!JSON.stringify(mine).includes('9001999'), 'a skipped container reached the member');
    assert.ok(!JSON.stringify(mine).includes('synthetic provider words'), 'the provider’s words reached the member');
    // A group that skipped nothing gains no `skipped` key.
    assert.equal('skipped' in mine.groups.find(g => g.kind === 'pages'), false);
    assert.equal(all.groups.find(g => g.kind === 'catalogs').skipped[0].container, '9001999');
  } finally {
    await s.close();
  }
});

test('Meta catalogs: the business of each account lists its owned and shared-in catalogs; no business, no catalogs, no error', async () => {
  const s = await site({catalogsFail: false});
  try {
    const id = await s.connect(),
      v = await s.view(id, s.session, 'custom_conversions'),
      catalogs = v.groups.find(g => g.kind === 'catalogs');
    assert.equal(catalogs.complete, true, JSON.stringify(catalogs.diagnostics));
    assert.deepEqual(catalogs.assets.map(a => a.id + ' on ' + a.parentId).sort(), [
      'cat-111 on 111',
      'shared-111 on 111',
    ]);
    assert.match(catalogs.assets[0].proof, /\/9111\/(owned|client)_product_catalogs$/);
    // The scope is that business's two lists only: never the dead account edge, never another business.
    assert.ok(!s.calls.some(c => c.includes('/product_catalogs') && !c.includes('/9111/')));
    assert.ok(!s.calls.some(c => /\/act_\d+\/product_catalogs$/.test(c)));
    assert.ok(!catalogs.assets.some(a => a.id === 'foreign-catalog'));
  } finally {
    await s.close();
  }
});

test('Meta catalogs: one account that fails leaves the other accounts’ catalogs in place', async () => {
  const s = await site({catalogsFail: false, failEdges: ['222/catalogs']});
  try {
    const id = await s.connect(),
      v = await s.view(id, s.session, 'custom_conversions'),
      catalogs = v.groups.find(g => g.kind === 'catalogs');
    assert.equal(catalogs.complete, false);
    assert.deepEqual(catalogs.assets.map(a => a.id).sort(), ['cat-111', 'shared-111']);
    assert.deepEqual(
      catalogs.diagnostics.map(d => d.account_id),
      ['222'],
    );
  } finally {
    await s.close();
  }
});

test('S1: a pixel the platform lists for two accounts is kept for both, so a member limited to 111 still sees it', async () => {
  const s = await site({sharedPixel: true, catalogsFail: false});
  try {
    const id = await s.connect();
    const admin = await s.view(id, s.session, 'custom_conversions');
    assert.deepEqual(
      admin.groups.find(g => g.kind === 'pixels').assets.map(a => a.id + ' on ' + a.parentId),
      ['pixel-shared on 111', 'pixel-shared on 222'],
    );
    const cookie = await s.member(id, '111');
    const seen = await (await s.request('/api/connections/' + id, 'GET', undefined, cookie)).json();
    assert.deepEqual(
      seen.groups.find(g => g.kind === 'pixels').assets.map(a => a.id + ' on ' + a.parentId),
      ['pixel-shared on 111'],
    );
  } finally {
    await s.close();
  }
});

test('S5: a tab sync of Pages keeps the Pages the run attached to the accounts, and the Page keeps its own ID', async () => {
  const s = await site({catalogsFail: false});
  try {
    const id = await s.connect();
    await s.view(id, s.session, 'custom_conversions');
    const synced = await s.request('/api/connections/' + id + '/sync', 'POST', {kinds: ['pages']}, s.session);
    assert.equal(synced.status, 200);
    const pages = (await synced.json()).groups.find(g => g.kind === 'pages').assets;
    // The login's visible Page (no account) joins the list; the attached Page, with its Page ID, stays on its account.
    assert.deepEqual(
      pages.map(a => [a.id, a.parentId ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        ['page-1', '111'],
        ['page-visible', null],
      ],
    );
    // A member limited to 111 gets the attached Page only: never the login's visible one.
    const cookie = await s.member(id, '111');
    const seen = await (await s.request('/api/connections/' + id, 'GET', undefined, cookie)).json();
    assert.deepEqual(
      seen.groups.find(g => g.kind === 'pages').assets.map(a => a.id),
      ['page-1'],
    );
  } finally {
    await s.close();
  }
});

test('S8: the account limit keeps the selected accounts first, then the others in the order the login lists them', () => {
  const held = ['111', '222', '333', '444'];
  assert.deepEqual(attachAccounts('meta_native_action', [], held, 3), {
    accounts: ['111', '222', '333'],
    truncated: true,
  });
  assert.deepEqual(attachAccounts('meta_native_action', ['444'], held, 3), {
    accounts: ['444', '111', '222'],
    truncated: true,
  });
  // A selected account the login no longer holds is not read; a limit the login fits under cuts nothing.
  assert.deepEqual(attachAccounts('meta_native_action', ['act_333', '999'], held, 4), {
    accounts: ['333', '111', '222', '444'],
    truncated: false,
  });
});

test('S9: selecting an account starts an attach run, so its assets attach then', async () => {
  const s = await site({catalogsFail: false});
  try {
    const id = await s.connect();
    await s.website.attachIdle();
    const reads = () => s.calls.filter(c => c.endsWith('/act_222/adspixels')).length,
      before = reads();
    // The selection is the only request: it alone starts the run.
    const picked = await s.request(
      '/api/connections/' + id + '/assets',
      'PATCH',
      {selected: ['ad_accounts:222']},
      s.session,
    );
    assert.equal(picked.status, 200, await picked.clone().text());
    await s.website.attachIdle();
    assert.equal(reads(), before + 1);
  } finally {
    await s.close();
  }
});

test('S11: an account sync that reports an error still attaches for the accounts it already knows', async () => {
  const s = await site({catalogsFail: false});
  try {
    const id = await s.connect();
    await s.website.attachIdle();
    const before = s.calls.filter(c => c.endsWith('/act_111/adspixels')).length;
    s.control.accountsFail = true;
    const synced = await s.request('/api/connections/' + id + '/sync', 'POST', {}, s.session);
    assert.equal(synced.status, 200);
    assert.ok((await synced.json()).error, 'the account sync reported its error');
    await s.website.attachIdle();
    assert.equal(s.calls.filter(c => c.endsWith('/act_111/adspixels')).length, before + 1);
  } finally {
    await s.close();
  }
});

test('S9: the run reaches an unselected Google Ads account through the manager route its discovery recorded', async () => {
  const s = await site();
  try {
    const owner = {tenantId: 'local', userId: 'workspace-admin', role: 'admin'};
    s.store.putConnection(
      owner,
      {
        id: 'google-login',
        tenantId: 'local',
        gateway: 'google_ads_native_action',
        accounts: ['101'],
        enabled: true,
        label: 'Google login',
        scopes: ['https://www.googleapis.com/auth/adwords'],
        accountLoginCustomers: {101: '100'},
      },
      {accessToken: 'synthetic-google-token', developerToken: 'synthetic-developer', expiresAt: Date.now() + 3600000},
    );
    s.store.putDocument('local', 'website_assets', 'google-login', {
      groups: [
        {
          kind: 'ad_accounts',
          complete: true,
          assets: [
            {id: '101', kind: 'ad_accounts', name: 'Selected', loginCustomerId: '100', source: 'vendor'},
            {id: '201', kind: 'ad_accounts', name: 'Not selected', loginCustomerId: '200', source: 'vendor'},
          ],
        },
      ],
      selected: ['ad_accounts:101'],
      lastSync: Date.now(),
    });
    await s.website.attach('local', 'google-login');
    await s.website.attachIdle();
    const read = account => s.traces.filter(t => t.path.includes('/customers/' + account + '/googleAds:search'));
    assert.ok(read('101').length > 0 && read('201').length > 0);
    assert.ok(
      read('101').every(t => t.wire.includes('"login-customer-id":"100"')),
      'the selected account keeps its route',
    );
    assert.ok(
      read('201').every(t => t.wire.includes('"login-customer-id":"200"')),
      'the unselected account has its own',
    );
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
    // The stored inventory holds the instants of its reads (13 digits): 333 is checked as a whole token, not inside a timestamp.
    assert.doesNotMatch(
      JSON.stringify(s.store.document('local', 'website_assets', mine)),
      wholeId('333'),
      'the other workspace’s account never reached this login’s inventory',
    );
  } finally {
    await s.close();
  }
});
