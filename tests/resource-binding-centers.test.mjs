import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {readOnlyPolicy} from '../dist/src/preflight.js';
import {createHttpApp} from '../dist/server/http-app.js';
import {WebStore} from '../dist/server/web-store.js';
import {UserAccounts} from '../dist/server/user-accounts.js';
import {tiktokCatalogBindingHooks} from '../dist/src/tiktok-catalog-scope.js';
import {listenForFetch} from '../dist/tests/http-listener.js';
import {overCap, pageOf} from './helpers/tiktok-page-caps.mjs';

/**
 * r25-catalog-live-fixes finding 7 (the Business Center picker), through the real path: the administrator picks the login's
 * Business Center from the list TikTok shows that login (GET /v1.3/bc/get/) instead of typing its ID. The route reads it with the
 * login's own website discovery (the tool path's scope guard refuses a Business Center read, so every click answered 502 before).
 * It is an administrator's, read-only, stores nothing and binds nothing. Every ID is synthetic.
 */
const key = Buffer.alloc(32, 91).toString('base64'),
  origin = 'https://amcp.shop',
  password = 'synthetic-centers-owner',
  admin = {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
  route = '/api/connections/login-1/resource-bindings/centers';

async function site(answer) {
  const store = new Store(':memory:', key),
    sent = [];
  store.putConnection(
    admin,
    {
      id: 'login-1',
      tenantId: 'local',
      gateway: 'tiktok_native_action',
      accounts: ['123'],
      enabled: true,
      label: 'S',
      scopes: [],
    },
    {accessToken: 'synthetic-centers-token'},
  );
  store.ensureTenant('other');
  store.putConnection(
    {...admin, tenantId: 'other'},
    {
      id: 'login-other',
      tenantId: 'other',
      gateway: 'tiktok_native_action',
      accounts: ['9'],
      enabled: true,
      label: 'O',
      scopes: [],
    },
    {accessToken: 'synthetic-other-token'},
  );
  const options = {
      origin,
      masterKey: key,
      adminPassword: password,
      fetcher: async (url, init) => {
        const u = new URL(String(url));
        sent.push({path: u.pathname.replace('/open_api', ''), wire: JSON.stringify(init?.headers ?? {}) + u.search});
        return new Response(JSON.stringify(answer(u)), {status: 200, headers: {'Content-Type': 'application/json'}});
      },
    },
    web = new WebStore(store, options),
    service = new MirrorService(new Registry(), store, undefined, undefined, readOnlyPolicy),
    listener = await listenForFetch(createHttpApp(service, store, {website: options})),
    base = 'http://127.0.0.1:' + listener.address().port;
  const get = async (path, headers) => fetch(base + path, {headers: {Origin: origin, ...headers}, redirect: 'manual'});
  const signed = await fetch(base + '/api/session', {
    method: 'POST',
    headers: {Origin: origin, 'Content-Type': 'application/json'},
    body: JSON.stringify({password}),
  });
  const administrator = {
      Cookie: signed.headers.get('set-cookie').split(';')[0],
      'X-AMCP-CSRF': (await signed.json()).csrf,
    },
    // A member of a workspace of their own, who is not its administrator, with a login of that workspace.
    accounts = new UserAccounts(web),
    member = store.transaction(() => accounts.newUser('Member', 'member@example.test', null, true, false)),
    membership = store.db.prepare('SELECT * FROM workspace_memberships WHERE user_id=?').get(member.id),
    memberTenant = membership.workspace_id ?? membership.tenant_id;
  store.db.prepare("UPDATE workspace_memberships SET role='viewer' WHERE user_id=?").run(member.id);
  store.putConnection(
    {tenantId: memberTenant, userId: member.id, role: 'admin'},
    {
      id: 'login-1',
      tenantId: memberTenant,
      gateway: 'tiktok_native_action',
      accounts: ['123'],
      enabled: true,
      label: 'M',
      scopes: [],
    },
    {accessToken: 'synthetic-member-token'},
  );
  const memberSession = accounts.session(accounts.user(member.id), memberTenant),
    operator = {Cookie: web.cookie(memberSession.id).split(';')[0], 'X-AMCP-CSRF': memberSession.csrf};
  return {
    store,
    sent,
    get,
    administrator,
    operator,
    close: async () => {
      const end = new Promise(r => listener.close(() => r()));
      listener.closeAllConnections();
      await end;
      store.close();
    },
  };
}
const list = rows => ({code: 0, data: {list: rows, page_info: {page: 1, total_page: 1}}});

test('an administrator lists the login’s Business Centers with the login’s own read; nothing is bound or stored', async () => {
  const s = await site(() => list([{bc_info: {bc_id: '9001', name: 'Shop BC'}}, {bc_info: {bc_id: '9002'}}]));
  try {
    const r = await s.get(route, s.administrator);
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), {centers: [{id: '9001', name: 'Shop BC'}, {id: '9002'}]});
    // One read of /v1.3/bc/get/, sent with the login's own token, and no other.
    assert.deepEqual(
      s.sent.map(x => x.path),
      ['/v1.3/bc/get/'],
    );
    assert.match(s.sent[0].wire, /synthetic-centers-token/);
    assert.deepEqual(tiktokCatalogBindingHooks.list(s.store, {id: 'login-1', tenantId: 'local'}), []);
  } finally {
    await s.close();
  }
});

// r25-tiktok-page-size: TikTok refuses a bc/get page_size over 50 (code 40002, live 2026-12-01); 60 Business Centers need 2 pages.
test('the picker reads the Business Center list within TikTok’s page cap, page by page', async () => {
  const rows = Array.from({length: 60}, (_, i) => ({bc_info: {bc_id: String(9100 + i), name: 'BC ' + i}}));
  const s = await site(u => {
    const q = Object.fromEntries(u.searchParams);
    return overCap(u.pathname.replace('/open_api', ''), q) ?? pageOf(rows, q);
  });
  try {
    const r = await s.get(route, s.administrator);
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal((await r.json()).centers.length, 60);
    assert.equal(s.sent.length, 2);
  } finally {
    await s.close();
  }
});

test('a member who is not an administrator is refused and nothing is read', async () => {
  const s = await site(() => list([{bc_info: {bc_id: '9001'}}]));
  try {
    const r = await s.get(route, s.operator);
    assert.equal(r.status, 403);
    assertRefused((await r.json()).error, 'FORBIDDEN');
    assert.equal(s.sent.length, 0);
  } finally {
    await s.close();
  }
});

test('another workspace’s login is not found, and nothing is read', async () => {
  const s = await site(() => list([{bc_info: {bc_id: '9001'}}]));
  try {
    const r = await s.get('/api/connections/login-other/resource-bindings/centers', s.administrator);
    assert.equal(r.status, 404);
    assertRefused((await r.json()).error, 'CONNECTION_NOT_FOUND');
    assert.equal(s.sent.length, 0);
  } finally {
    await s.close();
  }
});

test('an answer that is not the list this code reads is refused, never guessed', async () => {
  for (const answer of [
    {code: 0, data: {unexpected: true}},
    {code: 40001, message: 'synthetic refusal'},
    list([{bc_info: {bc_id: 'not a valid id!'}}]),
    list([{bc_info: {name: 'No id'}}]),
  ]) {
    const s = await site(() => answer);
    try {
      const r = await s.get(route, s.administrator);
      // r25-bind-live-fixes: Cloudflare replaces the body of a 502, so the refusal leaves as 424 and keeps its code and sentence.
      assert.equal(r.status, 424, JSON.stringify(answer));
      const body = await r.json();
      assert.ok(!('centers' in body), JSON.stringify(answer));
      assert.equal(body.error.details.upstream_status, 502);
      assert.match(body.error.message, /^\S+ — .+/, 'the sentence names a code and its words');
      // The code of the read's own refusal: a shape this code does not read, or the provider's own error code (40001).
      assert.match(body.error.code, /^(ASSET_RESPONSE_INVALID|ASSET_ID_INVALID|PROVIDER_ACCESS_DENIED)$/);
    } finally {
      await s.close();
    }
  }
});
