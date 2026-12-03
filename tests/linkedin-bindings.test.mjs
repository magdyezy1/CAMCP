import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {readOnlyPolicy} from '../dist/src/preflight.js';
import {createHttpApp} from '../dist/server/http-app.js';
import {WebStore} from '../dist/server/web-store.js';
import {UserAccounts} from '../dist/server/user-accounts.js';
import {saveAccessSet, setMemberAccessSet} from '../dist/src/access-sets.js';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {linkedinBindingHooks, listLinkedinBindings} from '../dist/src/linkedin-bindings.js';
import {authorizeLinkedInSpecial, linkedinOrganizationProof} from '../dist/src/linkedin-posts.js';
import {listenForFetch} from '../dist/tests/http-listener.js';

/**
 * r25-bind-panel (rows 13, 14 and 43 of the inventory): an administrator binds a LinkedIn Page, picked from the login's own role list, or one
 * image or video, whose URN is typed, to an ad account on the website. Each bind is proved by a read of LinkedIn with the login just now and
 * fails closed. The entries are the exact path bindings the scope guard already reads. Every ID is synthetic.
 */
const key = Buffer.alloc(32, 77).toString('base64'),
  origin = 'https://amcp.shop',
  password = 'synthetic-linkedin-bindings-owner',
  admin = {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
  login = 'linkedin-login-1',
  route = '/api/connections/' + login + '/resource-bindings',
  token = 'synthetic-linkedin-bindings-token',
  // Page numbers and a media URN of more than thirteen digits or letters, so that a leak shows as a whole token.
  page = '5550000000001',
  otherPage = '5550000000002',
  ownPage = '5550000000003',
  image = 'urn:li:image:C4E22AA0000000001',
  video = 'urn:li:video:D5Z33BB0000000002',
  account = '123',
  second = '456';
const acl = (organization, role = 'ADMINISTRATOR', state = 'APPROVED') => ({
  role,
  state,
  organization: 'urn:li:organization:' + organization,
  roleAssignee: 'urn:li:person:abc',
});
// The Organization Lookup batch answer (results keyed by ID, per-ID statuses), for the IDs and names given; an ID given as null is refused 403.
const lookup = names => ({
  results: Object.fromEntries(
    Object.entries(names)
      .filter(([, name]) => name !== null)
      .map(([id, name]) => [id, {id: Number(id), localizedName: name}]),
  ),
  statuses: Object.fromEntries(Object.entries(names).map(([id, name]) => [id, name === null ? 403 : 200])),
  errors: Object.fromEntries(
    Object.entries(names)
      .filter(([, name]) => name === null)
      .map(([id]) => [id, {message: 'synthetic: not an administrator', status: 403}]),
  ),
});
const listOf = elements => ({elements, paging: {start: 0, count: 100, total: elements.length}});
const mediaAnswer = (urn, owner, extra = {}) => ({
  id: urn,
  ...(owner === undefined ? {} : {owner}),
  status: 'AVAILABLE',
  ...extra,
});

async function site({answer, accounts = [account, second], scopes = []} = {}) {
  const store = new Store(':memory:', key),
    sent = [],
    connection = {
      id: login,
      tenantId: 'local',
      gateway: 'linkedin_native_action',
      accounts,
      enabled: true,
      label: 'L',
      scopes,
    };
  store.putConnection(admin, connection, {accessToken: token});
  const options = {
      origin,
      masterKey: key,
      adminPassword: password,
      fetcher: async (url, init) => {
        const u = new URL(String(url)),
          path = decodeURIComponent(u.pathname);
        sent.push({path, query: u.search, wire: JSON.stringify(Object.fromEntries(new Headers(init?.headers ?? {})))});
        // An answer is a body (status 200), or {status, body} where the status is not LinkedIn's own `status` field.
        const out = answer(path, u) ?? {status: 404, body: {message: 'synthetic: not found'}},
          enveloped = !!out && typeof out === 'object' && !Array.isArray(out) && 'body' in out;
        return new Response(JSON.stringify(enveloped ? out.body : out), {
          status: enveloped ? (out.status ?? 200) : 200,
          headers: {'Content-Type': 'application/json'},
        });
      },
    },
    web = new WebStore(store, options),
    service = new MirrorService(new Registry(), store, undefined, undefined, readOnlyPolicy),
    listener = await listenForFetch(createHttpApp(service, store, {website: options})),
    base = 'http://127.0.0.1:' + listener.address().port;
  const request = async (path, method = 'GET', body, headers = {}) => {
    const r = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {Origin: origin, ...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...headers},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {status: r.status, json: await r.json().catch(() => ({}))};
  };
  const signed = await fetch(base + '/api/session', {
    method: 'POST',
    headers: {Origin: origin, 'Content-Type': 'application/json'},
    body: JSON.stringify({password}),
  });
  const administrator = {
    Cookie: signed.headers.get('set-cookie').split(';')[0],
    'X-AMCP-CSRF': (await signed.json()).csrf,
  };
  // A member of a workspace of their own with a LinkedIn login of that workspace, who is not its administrator; limited to the first account.
  const accountsOf = new UserAccounts(web),
    member = store.transaction(() => accountsOf.newUser('Member', 'member@example.test', null, true, false)),
    membership = store.db.prepare('SELECT * FROM workspace_memberships WHERE user_id=?').get(member.id),
    memberTenant = membership.workspace_id ?? membership.tenant_id;
  store.db.prepare("UPDATE workspace_memberships SET role='viewer' WHERE user_id=?").run(member.id);
  store.putConnection(
    {tenantId: memberTenant, userId: member.id, role: 'admin'},
    {
      ...connection,
      tenantId: memberTenant,
      label: 'M',
      resourceBindings: [
        {accountId: account, pathPrefix: '/rest/organizations/' + page},
        {accountId: second, pathPrefix: '/rest/organizations/' + otherPage},
      ],
    },
    {accessToken: 'synthetic-member-token'},
  );
  const set = saveAccessSet(
    store,
    {tenantId: memberTenant, userId: member.id, role: 'admin'},
    {
      name: 'Client A',
      bindings: [{gateway: 'linkedin_native_action', connection_id: login, account_id: account}],
    },
  );
  setMemberAccessSet(store, memberTenant, member.id, set.id);
  const memberSession = accountsOf.session(accountsOf.user(member.id), memberTenant),
    viewer = {Cookie: web.cookie(memberSession.id).split(';')[0], 'X-AMCP-CSRF': memberSession.csrf};
  return {
    store,
    sent,
    request,
    administrator,
    viewer,
    connection,
    stored: () => store.listConnections('local').find(c => c.id === login),
    audit: name =>
      store
        .audit('local', 1000)
        .map(r => JSON.parse(r.event))
        .filter(e => e.event === name),
    staleProof: () =>
      store.db
        .prepare("UPDATE amcp_web_sessions SET actor=json_set(actor,'$.signedInAt',?) WHERE hash=?")
        .run(Date.now() - 16 * 60000, createHash('sha256').update(administrator.Cookie.split('=')[1]).digest('hex')),
    close: async () => {
      const end = new Promise(r => listener.close(() => r()));
      listener.closeAllConnections();
      await end;
      store.close();
    },
  };
}
/** The answers of a LinkedIn that shows the member two Pages, an image owned by the first and a video owned by a person. */
const linkedin = (path, u) => {
  if (path === '/rest/organizationAcls') return listOf([acl(page), acl(otherPage, 'DIRECT_SPONSORED_CONTENT_POSTER')]);
  if (path === '/rest/images/' + image) return mediaAnswer(image, 'urn:li:organization:' + page);
  if (path === '/rest/videos/' + video) return mediaAnswer(video, 'urn:li:person:abc');
  return undefined;
};
const bindings = s => (s.stored().resourceBindings ?? []).map(b => b.pathPrefix);

test('the Pages the login’s member may sponsor for are listed live with the login’s own read; nothing is stored', async () => {
  const s = await site({
    answer: path =>
      path === '/rest/organizationAcls'
        ? listOf([
            acl(page),
            acl(otherPage, 'DIRECT_SPONSORED_CONTENT_POSTER'),
            acl('5550000000004', 'ANALYST'),
            acl('5550000000005', 'ADMINISTRATOR', 'REQUESTED'),
            {role: 'ADMINISTRATOR', state: 'APPROVED', organization: 'urn:li:person:nobody'},
          ])
        : path === '/rest/organizations'
          ? lookup({[page]: 'Synthetic Page One', [otherPage]: 'Synthetic Page Two'})
          : undefined,
  });
  try {
    const r = await s.request(route + '/centers', 'GET', undefined, s.administrator);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    // The names come from one batch lookup (r25-bind-live-fixes); a row that names a role that cannot sponsor is never looked up.
    assert.deepEqual(r.json, {
      centers: [
        {id: page, name: 'Synthetic Page One'},
        {id: otherPage, name: 'Synthetic Page Two'},
      ],
    });
    assert.deepEqual(
      s.sent.map(x => x.path),
      ['/rest/organizationAcls', '/rest/organizations'],
    );
    assert.match(s.sent[1].query, /ids=List(\(|%28)5550000000001(,|%2C)5550000000002(\)|%29)/);
    assert.match(s.sent[0].query, /q=roleAssignee/);
    assert.match(s.sent[0].wire, new RegExp(token));
    assert.equal(s.stored().resourceBindings, undefined, 'listing grants nothing');
    assert.equal(s.audit('linkedin_binding_bound').length, 0);
    // A member who is not an administrator lists nothing, and nothing is read.
    s.sent.length = 0;
    assertRefused((await s.request(route + '/centers', 'GET', undefined, s.viewer)).json.error, 'FORBIDDEN');
    assert.equal(s.sent.length, 0);
  } finally {
    await s.close();
  }
});

test('an administrator binds a listed Page, lists it, and removes it; each change is audited with IDs only and removing twice is harmless', async () => {
  const s = await site({answer: linkedin});
  try {
    const bound = await s.request(route, 'PUT', {account_id: account, kind: 'page', id: page}, s.administrator);
    assert.equal(bound.status, 200, JSON.stringify(bound.json));
    assert.deepEqual(bound.json.binding, {account_id: account, kind: 'page', id: page, origin: 'administrator'});
    // The entry is the exact path binding the scope guard reads: no query, no other field, no second store format.
    assert.deepEqual(s.stored().resourceBindings, [{accountId: account, pathPrefix: '/rest/organizations/' + page}]);
    assert.equal(linkedinOrganizationProof(s.stored(), account, 'urn:li:organization:' + page), 'binding');
    assert.equal(linkedinOrganizationProof(s.stored(), second, 'urn:li:organization:' + page), undefined);
    // Binding the same Page again changes nothing and audits nothing more.
    assert.equal(
      (await s.request(route, 'PUT', {account_id: account, kind: 'page', id: page}, s.administrator)).status,
      200,
    );
    assert.equal(s.stored().resourceBindings.length, 1);
    assert.equal(s.audit('linkedin_binding_bound').length, 1);
    const listed = await s.request(route, 'GET', undefined, s.administrator);
    assert.deepEqual(listed.json.bindings, [{account_id: account, kind: 'page', id: page, origin: 'administrator'}]);
    const gone = await s.request(route, 'DELETE', {account_id: account, kind: 'page', id: page}, s.administrator);
    assert.deepEqual(gone.json, {removed: true});
    assert.deepEqual(s.stored().resourceBindings, []);
    assert.deepEqual(
      (await s.request(route, 'DELETE', {account_id: account, kind: 'page', id: page}, s.administrator)).json,
      {removed: false},
    );
    const audit = [...s.audit('linkedin_binding_bound'), ...s.audit('linkedin_binding_unbound')];
    assert.equal(audit.length, 2);
    for (const e of audit) {
      assert.deepEqual(
        [e.connection_id, e.account_id, e.kind, e.id, e.origin, e.vendor_writes],
        [login, account, 'page', page, 'administrator', 0],
      );
      assert.equal(typeof e.actor, 'string');
      assert.doesNotMatch(JSON.stringify(e), new RegExp(token));
    }
  } finally {
    await s.close();
  }
});

test('a Page the list does not show is refused, and so is one whose list could not be read: nothing is stored or audited', async () => {
  const s = await site({answer: linkedin});
  try {
    const unlisted = await s.request(
      route,
      'PUT',
      {account_id: account, kind: 'page', id: '5550000000009'},
      s.administrator,
    );
    assert.equal(unlisted.status, 409);
    assertRefused(unlisted.json.error, 'LINKEDIN_PAGE_NOT_FOUND');
    assert.deepEqual(
      s.sent.map(x => x.path),
      ['/rest/organizationAcls'],
      'the list was read again just now',
    );
    assert.equal(s.stored().resourceBindings, undefined);
  } finally {
    await s.close();
  }
  for (const failure of [
    {status: 403, body: {code: 'ACCESS_DENIED', message: 'synthetic: not enough permissions'}},
    {status: 200, body: {unexpected: true}},
  ]) {
    const f = await site({answer: path => (path === '/rest/organizationAcls' ? failure : undefined)});
    try {
      const r = await f.request(route, 'PUT', {account_id: account, kind: 'page', id: page}, f.administrator);
      assert.ok(r.status >= 400, JSON.stringify(failure));
      assert.ok(r.json.error?.code && r.json.error.code !== 'INTERNAL_ERROR', JSON.stringify(r.json));
      assert.equal(f.stored().resourceBindings, undefined, JSON.stringify(failure));
      assert.equal(f.audit('linkedin_binding_bound').length, 0);
    } finally {
      await f.close();
    }
  }
});

test('refused before any read or change: not an administrator, no recent proof of identity, an account outside the login, a bad shape, a login of another provider', async () => {
  const s = await site({answer: linkedin});
  try {
    const body = {account_id: account, kind: 'page', id: page};
    assert.equal((await s.request(route, 'PUT', body)).status, 401);
    assert.equal((await s.request(route, 'PUT', body, {Cookie: s.administrator.Cookie})).status, 403, 'no CSRF');
    const viewer = await s.request(route, 'PUT', body, s.viewer);
    assert.equal(viewer.status, 403);
    assertRefused(viewer.json.error, 'FORBIDDEN', {message: /workspace owner or administrator is required/});
    const outside = await s.request(route, 'PUT', {...body, account_id: '999'}, s.administrator);
    assert.equal(outside.status, 403);
    assertRefused(outside.json.error, 'ACCOUNT_SCOPE_MISMATCH');
    for (const bad of [
      {account_id: account, kind: 'page', id: 'urn:li:organization:' + page},
      {account_id: account, kind: 'page', id: '../' + page},
      {account_id: account, kind: 'media', id: '/rest/images/x'},
      {account_id: account, kind: 'media', id: 'urn:li:sponsoredAccount:123'},
      {account_id: account, kind: 'catalog', id: page},
      {account_id: account, id: page},
    ])
      assertRefused((await s.request(route, 'PUT', bad, s.administrator)).json.error, 'INVALID_ARGUMENT');
    // A stale sign-in is asked to confirm first, and nothing is read.
    assert.equal(s.sent.length, 0);
    s.staleProof();
    const stale = await s.request(route, 'PUT', body, s.administrator);
    assert.equal(stale.status, 403);
    assertRefused(stale.json.error, 'REAUTH_REQUIRED');
    assert.equal(s.sent.length, 0, 'the proof of identity is asked before LinkedIn is read');
    assert.equal(s.stored().resourceBindings, undefined);
    assert.equal(s.audit('linkedin_binding_bound').length, 0);
    // Removing never needs the proof, and a binding of another account of the login is not this one.
    assert.equal((await s.request(route, 'DELETE', body, s.administrator)).json.removed, false);
  } finally {
    await s.close();
  }
});

test('a member limited to one client lists only the bindings of that client’s accounts, and cannot bind', async () => {
  const s = await site({answer: linkedin});
  try {
    const listed = await s.request(route, 'GET', undefined, s.viewer);
    assert.equal(listed.status, 200);
    assert.deepEqual(
      listed.json.bindings.map(b => [b.account_id, b.id]),
      [[account, page]],
    );
    assert.doesNotMatch(JSON.stringify(listed.json), new RegExp(otherPage), 'another client’s Page is not shown');
    assert.equal((await s.request(route, 'PUT', {account_id: second, kind: 'page', id: page}, s.viewer)).status, 403);
    assert.equal(s.sent.length, 0);
  } finally {
    await s.close();
  }
});

test('an administrator binds media the login can read whose owner is a Page this account may use; the stored entry is what the media check matches', async () => {
  const s = await site({answer: linkedin});
  try {
    // The owner's Page is not yet bound to the account: refused, and the owner is not named.
    const early = await s.request(route, 'PUT', {account_id: account, kind: 'media', id: image}, s.administrator);
    assert.equal(early.status, 409);
    assertRefused(early.json.error, 'LINKEDIN_MEDIA_OWNER_MISMATCH');
    assert.doesNotMatch(JSON.stringify(early.json), new RegExp(page), 'the owner is not named');
    assert.equal(s.stored().resourceBindings, undefined);
    assert.equal(
      (await s.request(route, 'PUT', {account_id: account, kind: 'page', id: page}, s.administrator)).status,
      200,
    );
    const bound = await s.request(route, 'PUT', {account_id: account, kind: 'media', id: image}, s.administrator);
    assert.equal(bound.status, 200, JSON.stringify(bound.json));
    assert.deepEqual(s.stored().resourceBindings, [
      {accountId: account, pathPrefix: '/rest/organizations/' + page},
      {accountId: account, pathPrefix: '/rest/images/' + image},
    ]);
    const read = s.sent.find(x => x.path === '/rest/images/' + image);
    assert.ok(read && read.wire.includes(token), 'the media was read with the login');
    // The media check of the scope guard admits exactly that media for exactly that account, as it does an operator's binding.
    const plan = urn => ({
      gateway: 'linkedin_native_action',
      method: 'GET',
      readOnly: true,
      path: '/rest/images/' + encodeURIComponent(urn),
      query: {},
      accountId: account,
    });
    assert.equal(authorizeLinkedInSpecial(plan(image), s.stored(), s.store, account), true);
    assertRefused(
      (() => {
        try {
          return authorizeLinkedInSpecial(plan(image), s.stored(), s.store, second);
        } catch (e) {
          return e;
        }
      })(),
      'LINKEDIN_MEDIA_BINDING_REQUIRED',
    );
    assert.deepEqual(
      listLinkedinBindings(s.stored()).map(b => [b.kind, b.id]),
      [
        ['page', page],
        ['media', image],
      ],
    );
    const gone = await s.request(route, 'DELETE', {account_id: account, kind: 'media', id: image}, s.administrator);
    assert.equal(gone.json.removed, true);
    assert.deepEqual(bindings(s), ['/rest/organizations/' + page]);
  } finally {
    await s.close();
  }
});

test('media is refused when LinkedIn does not show it, shows another item, names no organization owner, or names a person; nothing is stored', async () => {
  const cases = [
    ['unreadable', () => ({status: 403, body: {code: 'ACCESS_DENIED', message: 'synthetic'}}), /./],
    ['not found', () => ({status: 404, body: {message: 'synthetic'}}), /./],
    ['another media item', () => mediaAnswer('urn:li:image:OTHER00000000000', 'urn:li:organization:' + page), /./],
    ['an answer that is not a media item', () => ['not', 'an', 'object'], /./],
    ['no owner', () => mediaAnswer(image, undefined), 'LINKEDIN_MEDIA_OWNER_MISMATCH'],
    ['a person owner', () => mediaAnswer(image, 'urn:li:person:abc'), 'LINKEDIN_MEDIA_OWNER_MISMATCH'],
    [
      'an owner of another shape',
      () => mediaAnswer(image, 'urn:li:sponsoredAccount:123'),
      'LINKEDIN_MEDIA_OWNER_MISMATCH',
    ],
    [
      'an organization of another client',
      () => mediaAnswer(image, 'urn:li:organization:5550000000099'),
      'LINKEDIN_MEDIA_OWNER_MISMATCH',
    ],
  ];
  for (const [label, answerMedia, expected] of cases) {
    const s = await site({answer: path => (path === '/rest/images/' + image ? answerMedia() : linkedin(path))});
    try {
      // The Page owning it is bound, so only the media's own answer can decide.
      assert.equal(
        (await s.request(route, 'PUT', {account_id: account, kind: 'page', id: page}, s.administrator)).status,
        200,
      );
      const r = await s.request(route, 'PUT', {account_id: account, kind: 'media', id: image}, s.administrator);
      assert.ok(r.status >= 400, label + ': ' + JSON.stringify(r.json));
      if (typeof expected === 'string') assertRefused(r.json.error, expected);
      else
        assert.ok(r.json.error?.code && r.json.error.code !== 'INTERNAL_ERROR', label + ': ' + JSON.stringify(r.json));
      assert.deepEqual(bindings(s), ['/rest/organizations/' + page], label);
      assert.equal(s.audit('linkedin_binding_bound').length, 1, label + ': only the Page was audited');
    } finally {
      await s.close();
    }
  }
});

test('media owned by the organization the account’s own record names is bound without a Page binding; a video is read as a video', async () => {
  const s = await site({
    answer: path =>
      path === '/rest/videos/' + video ? mediaAnswer(video, 'urn:li:organization:' + ownPage) : linkedin(path),
  });
  try {
    s.store.putDocument('local', 'website_assets', login, {
      groups: [
        {
          kind: 'organizations',
          complete: true,
          assets: [
            {
              id: ownPage,
              kind: 'organizations',
              name: 'Organization ' + ownPage,
              parentId: account,
              providerId: ownPage,
              proof: 'GET /rest/adAccounts/{id} reference',
              source: 'vendor',
            },
          ],
        },
      ],
      selected: [],
      lastSync: 1,
    });
    const bound = await s.request(route, 'PUT', {account_id: account, kind: 'media', id: video}, s.administrator);
    assert.equal(bound.status, 200, JSON.stringify(bound.json));
    assert.deepEqual(bindings(s), ['/rest/videos/' + video]);
    assert.ok(s.sent.some(x => x.path === '/rest/videos/' + video));
    // The record names that organization for this account only.
    const other = await s.request(route, 'PUT', {account_id: second, kind: 'media', id: video}, s.administrator);
    assertRefused(other.json.error, 'LINKEDIN_MEDIA_OWNER_MISMATCH');
  } finally {
    await s.close();
  }
});

test('a Page bind is refused for an actor limited to some clients, at the hook, before any read', async () => {
  const s = await site({answer: linkedin});
  try {
    let reads = 0;
    const live = {
      list: async () => {
        reads++;
        return {complete: true, assets: [{id: page, name: 'Organization ' + page}]};
      },
    };
    await assert.rejects(
      async () =>
        linkedinBindingHooks.bind(
          s.store,
          {userId: 'u', accessSetId: 'set-1'},
          s.stored(),
          {account_id: account, kind: 'page', id: page},
          live,
        ),
      e => assertRefused(e, 'FORBIDDEN'),
    );
    assert.equal(reads, 0);
    // Without a reader of LinkedIn there is nothing to prove a bind by: refused, never trusted.
    await assert.rejects(
      async () =>
        linkedinBindingHooks.bind(s.store, {userId: 'u'}, s.stored(), {account_id: account, kind: 'page', id: page}),
      e => assertRefused(e, 'PROVIDER_SETUP_REQUIRED'),
    );
    assert.equal(s.stored().resourceBindings, undefined);
    // A hook that is asked to bind for another provider's login refuses.
    await assert.rejects(
      async () =>
        linkedinBindingHooks.bind(
          s.store,
          {userId: 'u'},
          {...s.stored(), gateway: 'meta_native_action'},
          {account_id: account, kind: 'page', id: page},
          live,
        ),
      e => assertRefused(e, 'INVALID_ARGUMENT'),
    );
  } finally {
    await s.close();
  }
});

test('the bindings survive a sync and a selection, and one of an account that leaves the selection goes with it', async () => {
  const s = await site({
    answer: path => {
      if (path === '/rest/adAccountUsers')
        return listOf([
          {account: 'urn:li:sponsoredAccount:' + account, role: 'VIEWER'},
          {account: 'urn:li:sponsoredAccount:' + second, role: 'VIEWER'},
        ]);
      if (path === '/rest/adAccounts/' + account)
        return {id: Number(account), name: 'First', currency: 'USD', status: 'ACTIVE'};
      if (path === '/rest/adAccounts/' + second)
        return {id: Number(second), name: 'Second', currency: 'USD', status: 'ACTIVE'};
      return linkedin(path);
    },
  });
  try {
    for (const [a, id] of [
      [account, page],
      [second, otherPage],
    ])
      assert.equal((await s.request(route, 'PUT', {account_id: a, kind: 'page', id}, s.administrator)).status, 200);
    const before = JSON.stringify(s.stored().resourceBindings);
    const synced = await s.request(
      '/api/connections/' + login + '/sync',
      'POST',
      {kinds: ['ad_accounts']},
      s.administrator,
    );
    assert.equal(synced.status, 200, JSON.stringify(synced.json).slice(0, 400));
    assert.equal(
      JSON.stringify(s.stored().resourceBindings),
      before,
      'the sync rewrote the record and kept the bindings',
    );
    // The account that leaves the selection takes its bindings with it, and the selection is not refused for them.
    const only = await s.request(
      '/api/connections/' + login + '/assets',
      'PATCH',
      {selected: ['ad_accounts:' + second]},
      s.administrator,
    );
    assert.equal(only.status, 200, JSON.stringify(only.json).slice(0, 400));
    assert.deepEqual(s.stored().accounts, [second]);
    assert.deepEqual(s.stored().resourceBindings, [
      {accountId: second, pathPrefix: '/rest/organizations/' + otherPage},
    ]);
    const dropped = s.audit('resource_bindings_dropped');
    assert.equal(dropped.length, 1, 'the drop is audited, with IDs only');
    assert.deepEqual(dropped[0].bindings, [{account_id: account, path_prefix: '/rest/organizations/' + page}]);
    assert.equal(dropped[0].connection_id, login);
    // It does not come back when the account does: a stale trust statement is not revived.
    const both = await s.request(
      '/api/connections/' + login + '/assets',
      'PATCH',
      {selected: ['ad_accounts:' + account, 'ad_accounts:' + second]},
      s.administrator,
    );
    assert.equal(both.status, 200, JSON.stringify(both.json).slice(0, 400));
    assert.deepEqual(bindings(s), ['/rest/organizations/' + otherPage]);
  } finally {
    await s.close();
  }
});

test('a bind and an unbind keep the ownership AMCP observed for the login and its login revision; a change of the login still clears it', async () => {
  const s = await site({answer: linkedin});
  try {
    // An ad of the account was listed a moment ago: AMCP remembers that it belongs to it.
    s.store.rememberResource(s.connection, account, 'ad:5550000000777');
    assert.equal(s.store.ownsResource(s.connection, account, 'ad:5550000000777'), true);
    const without = c => JSON.stringify({...c, resourceBindings: undefined}),
      before = without(s.stored());
    assert.equal(
      (await s.request(route, 'PUT', {account_id: account, kind: 'page', id: page}, s.administrator)).status,
      200,
    );
    assert.equal(
      s.store.ownsResource(s.connection, account, 'ad:5550000000777'),
      true,
      'a bind keeps what the login owns',
    );
    assert.equal(
      without(s.stored()),
      before,
      'nothing of the record but the bindings changed, the login revision included',
    );
    assert.equal(
      (await s.request(route, 'DELETE', {account_id: account, kind: 'page', id: page}, s.administrator)).json.removed,
      true,
    );
    assert.equal(s.store.ownsResource(s.connection, account, 'ad:5550000000777'), true, 'an unbind keeps it too');
    assert.equal(without(s.stored()), before);
    // The control: a change of the login (a selection) clears it, as it always did.
    s.store.updateConnection(admin, s.stored());
    assert.equal(s.store.ownsResource(s.connection, account, 'ad:5550000000777'), false);
  } finally {
    await s.close();
  }
});

test('a LinkedIn write still resolves what it did before: the binding panel declares no resolve and the automatic fallback is untouched', () => {
  const hooks = providerHooks('linkedin_native_action');
  assert.equal(hooks.resourceBindings, linkedinBindingHooks);
  assert.equal(
    hooks.resourceBindings.resolve,
    undefined,
    'write-review asks `resourceBindings?.resolve ?? automatic?.resolve`',
  );
  assert.equal(hooks.automatic, undefined, 'LinkedIn has no automatic hook to lose');
  assert.equal(hooks.resourceBindings.panel, 'exact_paths');
  // TikTok keeps its own panel and its own resolve.
  assert.equal(providerHooks('tiktok_native_action').resourceBindings.panel, undefined);
  assert.equal(typeof providerHooks('tiktok_native_action').resourceBindings.resolve, 'function');
});

// ---- r25-bind-live-fixes (owner 2026-12-02) ----

test('a login that recorded scopes without the organization permission is refused before anything is sent, with the step that grants it', async () => {
  const s = await site({answer: linkedin, scopes: ['r_ads', 'r_ads_reporting', 'rw_ads']});
  try {
    const r = await s.request(route + '/centers', 'GET', undefined, s.administrator);
    // 424, not 502: Cloudflare replaces the body of a 502 (item 1), so the refusal must arrive with its own words.
    assert.equal(r.status, 424, JSON.stringify(r.json));
    assertRefused(r.json.error, 'INSUFFICIENT_SCOPE', {
      message:
        /r_organization_admin \(or rw_organization_admin\).*not granted.*sent nothing.*AMCP_LINKEDIN_SCOPES.*Auth tab.*Reauthorize this login/s,
    });
    assert.equal(r.json.error.details.upstream_status, 502);
    assert.equal(s.sent.length, 0, 'nothing was sent to LinkedIn');
    // The bind is refused the same way, names its code and the step, and stores and audits nothing.
    const bound = await s.request(route, 'PUT', {account_id: account, kind: 'page', id: page}, s.administrator);
    assertRefused(bound.json.error, 'INSUFFICIENT_SCOPE', {message: /AMCP_LINKEDIN_SCOPES.*Nothing was bound\./s});
    assert.equal(s.sent.length, 0);
    assert.equal(s.stored().resourceBindings, undefined);
    assert.equal(s.audit('linkedin_binding_bound').length, 0);
  } finally {
    await s.close();
  }
});

test('the scope check only refuses earlier: a login with either organization permission, or with no recorded scopes, reads as before', async () => {
  for (const scopes of [['r_ads', 'r_organization_admin'], ['rw_organization_admin'], []]) {
    const s = await site({answer: linkedin, scopes});
    try {
      const r = await s.request(route + '/centers', 'GET', undefined, s.administrator);
      assert.equal(r.status, 200, JSON.stringify(scopes) + JSON.stringify(r.json));
      // The Pages are read first; the name lookup (a refused one here) never changes the list.
      assert.equal(s.sent[0].path, '/rest/organizationAcls');
      assert.equal(r.json.centers.length, 2);
    } finally {
      await s.close();
    }
  }
});

// ---- r25-bind-live-fixes: the names of the Pages (a label only) ----
const aclPages = path => (path === '/rest/organizationAcls' ? listOf([acl(page), acl(otherPage)]) : undefined);

test('some Pages named and some not: the unnamed keep their number, and one line says why', async () => {
  const s = await site({
    answer: path =>
      aclPages(path) ??
      (path === '/rest/organizations' ? lookup({[page]: 'Synthetic Page One', [otherPage]: null}) : undefined),
  });
  try {
    const r = await s.request(route + '/centers', 'GET', undefined, s.administrator);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.centers, [
      {id: page, name: 'Synthetic Page One'},
      {id: otherPage, name: 'Organization ' + otherPage},
    ]);
    assert.match(r.json.note, /LinkedIn gave no name for some Pages, so they show their number\./);
  } finally {
    await s.close();
  }
});

test('without the name permission no lookup is sent, the Pages show their number, and the line names the step', async () => {
  // The login holds the organization permission that lists the Pages but neither r_compliance nor rw_organization_admin.
  const s = await site({answer: aclPages, scopes: ['r_ads', 'r_organization_admin']});
  try {
    const r = await s.request(route + '/centers', 'GET', undefined, s.administrator);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(
      s.sent.map(x => x.path),
      ['/rest/organizationAcls'],
      'no lookup was sent',
    );
    assert.deepEqual(
      r.json.centers.map(c => c.name),
      ['Organization ' + page, 'Organization ' + otherPage],
    );
    assert.match(
      r.json.note,
      /rw_organization_admin.*not granted.*AMCP_LINKEDIN_SCOPES.*Auth tab.*Reauthorize this login/s,
    );
  } finally {
    await s.close();
  }
  // Either permission lets the lookup go.
  for (const scopes of [['r_organization_admin', 'r_compliance'], ['rw_organization_admin']]) {
    const t = await site({
      answer: path =>
        aclPages(path) ?? (path === '/rest/organizations' ? lookup({[page]: 'N1', [otherPage]: 'N2'}) : undefined),
      scopes,
    });
    try {
      const r = await t.request(route + '/centers', 'GET', undefined, t.administrator);
      assert.deepEqual(
        r.json.centers.map(c => c.name),
        ['N1', 'N2'],
        JSON.stringify(scopes),
      );
      assert.equal(r.json.note, undefined);
    } finally {
      await t.close();
    }
  }
});

test('a refused lookup never fails the list, and the bind still uses the number and its own proof', async () => {
  const s = await site({
    answer: path =>
      aclPages(path) ??
      (path === '/rest/organizations' ? {status: 403, body: {message: 'synthetic: refused'}} : undefined),
  });
  try {
    const r = await s.request(route + '/centers', 'GET', undefined, s.administrator);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.centers.length, 2);
    assert.match(r.json.note, /did not give the names of the Pages just now, so they show their number/);
  } finally {
    await s.close();
  }
  // With names shown, a bind sends the number, re-reads the list without any lookup, and stores the number only.
  const t = await site({
    answer: path =>
      aclPages(path) ??
      (path === '/rest/organizations' ? lookup({[page]: 'Synthetic Page One', [otherPage]: 'Two'}) : undefined),
  });
  try {
    const bound = await t.request(route, 'PUT', {account_id: account, kind: 'page', id: page}, t.administrator);
    assert.equal(bound.status, 200, JSON.stringify(bound.json));
    assert.deepEqual(
      t.sent.map(x => x.path),
      ['/rest/organizationAcls'],
      'the bind sends no lookup',
    );
    assert.deepEqual(t.stored().resourceBindings, [{accountId: account, pathPrefix: '/rest/organizations/' + page}]);
    assert.doesNotMatch(
      JSON.stringify([t.stored().resourceBindings, t.audit('linkedin_binding_bound')]),
      /Synthetic Page/,
    );
    // A name never stands for the number: asking to bind by the name is refused.
    const byName = await t.request(
      route,
      'PUT',
      {account_id: account, kind: 'page', id: 'Synthetic Page One'},
      t.administrator,
    );
    assert.equal(byName.status, 400);
  } finally {
    await t.close();
  }
});

test('the scopes each LinkedIn kind needs are the catalog’s own oauth_scopes for the routes it reads', async () => {
  const {linkedinLogin} = await import('../dist/src/linkedin-login.js'),
    catalog = JSON.parse(readFileSync('.mirror/CATALOG/linkedin_native_action.json', 'utf8')),
    declared = linkedinLogin.discovery.scopes,
    by = name => catalog.actions.find(a => a.name === name)?.raw?.oauth_scopes;
  const routes = {
    ad_accounts: ['linkedin_rest_ad_account_users_get'],
    organizations: ['linkedin_rest_ad_accounts_ad_account_id_get'],
    insight_tags: ['linkedin_rest_insight_tags_get'],
    conversion_rules: ['linkedin_rest_conversions_get'],
    lead_forms: ['linkedin_rest_lead_forms_get'],
    organization_roles: ['linkedin_rest_organization_acls_get'],
    media_owner: ['linkedin_rest_images_image_urn_get', 'linkedin_rest_videos_video_urn_get'],
  };
  assert.deepEqual(Object.keys(declared).sort(), Object.keys(routes).sort(), 'every kind declares what it needs');
  for (const [kind, names] of Object.entries(routes)) {
    const union = [...new Set(names.flatMap(n => by(n) ?? []))].sort();
    assert.ok(union.length, kind + ': the catalog names scopes for ' + names.join(', '));
    assert.deepEqual([...declared[kind].any].sort(), union, kind);
  }
});

test('the Pages list reads the documented field names: organization, else organizationTarget; a row with neither is skipped', async () => {
  const row = (field, id, extra = {}) => ({
    role: 'ADMINISTRATOR',
    state: 'APPROVED',
    [field]: 'urn:li:organization:' + id,
    ...extra,
  });
  const s = await site({
    answer: path =>
      path === '/rest/organizationAcls'
        ? listOf([
            row('organization', page),
            row('organizationTarget', otherPage),
            // The typo the code once read, and a row that names no organization at all: neither is a Page.
            row('organizationalTarget', '5550000000004'),
            {role: 'ADMINISTRATOR', state: 'APPROVED', roleAssignee: 'urn:li:person:abc'},
          ])
        : undefined,
  });
  try {
    const r = await s.request(route + '/centers', 'GET', undefined, s.administrator);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(
      r.json.centers.map(c => c.id),
      [page, otherPage],
    );
  } finally {
    await s.close();
  }
});

test('the connection view tells the website which panel to draw', async () => {
  const s = await site({answer: linkedin});
  try {
    const platforms = (await s.request('/api/platforms', 'GET', undefined, s.administrator)).json.platforms,
      li = platforms.find(p => p.gateway === 'linkedin_native_action').connections[0];
    assert.equal(li.resourceBindings, 'exact_paths');
  } finally {
    await s.close();
  }
});
