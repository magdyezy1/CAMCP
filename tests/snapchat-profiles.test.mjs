// r25-snapchat-profiles (owner 2026-12-01): Snapchat public profiles and per-account catalogs from the ad accounts' sharing
// policies on Snap's business host, behind AMCP_SNAPCHAT_PROFILE_API (Snap allowlists the Public Profile API per OAuth app).
// Synthetic IDs and a synthetic fetcher; nothing is sent anywhere. Provider shapes follow the Profiles and Profile Asset
// Management pages (read by the lead 2026-12-01), never the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {readOnlyPolicy} from '../dist/src/preflight.js';
import {NativeTransport, buildUrl} from '../dist/src/transport.js';
import {AssetDiscovery} from '../dist/server/asset-discovery.js';
import {createHttpApp} from '../dist/server/http-app.js';
import {WebStore} from '../dist/server/web-store.js';
import {UserAccounts} from '../dist/server/user-accounts.js';
import {AccountSecurity} from '../dist/server/account-security.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {PlatformOAuth, platform, platforms} from '../dist/server/platform-oauth.js';
import {listenForFetch} from '../dist/tests/http-listener.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const key = Buffer.alloc(32, 75).toString('base64'),
  owner = {tenantId: 'snapchat-profiles', userId: 'owner', role: 'admin'},
  adsApi = 'https://adsapi.snapchat.com',
  businessApi = 'https://businessapi.snapchat.com',
  both = ['snapchat-marketing-api', 'snapchat-profile-api'],
  json = (value, status = 200) =>
    new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json'}});
const ORG = '5f0f0f0f-0000-4000-8000-0000000000a0',
  A1 = 'a1a1a1a1-0000-4000-8000-000000000001',
  A2 = 'a2a2a2a2-0000-4000-8000-000000000002',
  P1 = 'b1b1b1b1-0000-4000-8000-000000000001',
  P2 = 'b2b2b2b2-0000-4000-8000-000000000002',
  P3 = 'b3b3b3b3-0000-4000-8000-000000000003',
  C1 = 'c1c1c1c1-0000-4000-8000-000000000001',
  C2 = 'c2c2c2c2-0000-4000-8000-000000000002';

/** Runs `fn` with AMCP_SNAPCHAT_PROFILE_API set to `value` (unset when undefined), then restores it. */
async function withFlag(value, fn) {
  const before = process.env.AMCP_SNAPCHAT_PROFILE_API;
  if (value === undefined) delete process.env.AMCP_SNAPCHAT_PROFILE_API;
  else process.env.AMCP_SNAPCHAT_PROFILE_API = value;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.AMCP_SNAPCHAT_PROFILE_API;
    else process.env.AMCP_SNAPCHAT_PROFILE_API = before;
  }
}
const policy = (type, id) => ({
  sharing_policy_id: 'sp-' + type + '-' + id.slice(0, 2),
  source: {resource_type: type, resource_id: id},
});
const sharing = rows => json({request_status: 'SUCCESS', sharing_policies: rows});
const profileRow = (id, name) => ({
  sub_request_status: 'SUCCESS',
  public_profile: {id, organization_id: ORG, display_name: name},
});
/** The provider's answers by host and path; `over` replaces one sharing read (by ad account) or the organization's profile list. */
function world({sharingBy = {}, profilesList} = {}) {
  const defaults = {
    [A1]: [policy('public_profiles', P1), policy('catalogs', C1), policy('pixels', 'ignored-pixel')],
    [A2]: [policy('public_profiles', P1), policy('public_profiles', P2), policy('catalogs', C2)],
  };
  return u => {
    if (u.origin === adsApi) {
      if (u.pathname === '/v1/me/organizations') return json({organizations: [{organization: {id: ORG}}]});
      if (u.pathname === '/v1/organizations/' + ORG + '/adaccounts')
        return json({
          adaccounts: [A1, A2].map((id, i) => ({adaccount: {id, name: 'Account ' + (i + 1), currency: 'USD'}})),
        });
      if (u.pathname === '/v1/organizations/' + ORG + '/catalogs')
        return json({catalogs: [{catalog: {id: C1, name: 'Catalog One'}}, {catalog: {id: C2, name: 'Catalog Two'}}]});
      const edge = /^\/v1\/adaccounts\/[^/]+\/(pixels|mobile_apps|lead_generation_forms)$/.exec(u.pathname)?.[1];
      if (edge) return json({[edge]: []});
      return;
    }
    if (u.origin !== businessApi) return;
    if (u.pathname === '/v1/organizations/' + ORG + '/public_profiles')
      return (
        profilesList?.(u) ??
        json({
          request_status: 'SUCCESS',
          public_profiles: [profileRow(P1, 'Brand One'), profileRow(P2, 'Brand Two'), profileRow(P3, 'Unshared Brand')],
        })
      );
    const account = /^\/v1\/adaccounts\/([^/]+)\/sharing_policies$/.exec(u.pathname)?.[1];
    if (account) return sharingBy[account]?.(u) ?? sharing(defaults[account] ?? []);
  };
}

/** One discovery of `kinds` over one stored Snapchat login: every request is recorded. */
async function run(options) {
  const {scopes = both, kinds, answer = world(), attach} = options,
    flag = 'flag' in options ? options.flag : 'true'; // an explicit undefined means the setting is unset
  return withFlag(flag, async () => {
    const store = new Store(':memory:', key),
      sent = [];
    store.putConnection(
      owner,
      {
        tenantId: owner.tenantId,
        enabled: false,
        isDefault: true,
        id: 'snap-profiles',
        gateway: 'snapchat_native_action',
        accounts: [],
        label: 'Synthetic login',
        scopes,
      },
      {accessToken: 'synthetic-token'},
    );
    const discovery = new AssetDiscovery(store, async (url, init) => {
      const u = new URL(String(url));
      sent.push({
        method: init?.method ?? 'GET',
        origin: u.origin,
        path: u.pathname,
        search: u.search,
        authorization: new Headers(init?.headers).get('authorization'),
      });
      return answer(u, init) ?? json({}, 404);
    });
    try {
      const groups = (await discovery.sync(store.listConnections(owner.tenantId)[0], kinds, () => {}, attach)).groups;
      return {groups, sent};
    } finally {
      store.close();
    }
  });
}
const attached = {accounts: [A1, A2]},
  placed = group => group.assets.map(a => a.id + ' on ' + a.parentId),
  onBusiness = sent => sent.filter(s => s.origin === businessApi),
  sharingReads = (sent, account) =>
    sent.filter(s => s.origin === businessApi && s.path === '/v1/adaccounts/' + account + '/sharing_policies');

test('flag on: profiles attach to each account from its sharing policies, named from the organization list; an unshared profile stays inventory', async () => {
  const {groups, sent} = await run({kinds: ['profiles'], attach: attached}),
    [profiles] = groups;
  assert.equal(profiles.complete, true);
  assert.deepEqual(placed(profiles), [P1 + ' on ' + A1, P1 + ' on ' + A2, P2 + ' on ' + A2, P3 + ' on ' + ORG]);
  assert.deepEqual(
    profiles.assets.map(a => a.name),
    ['Brand One', 'Brand One', 'Brand Two', 'Unshared Brand'],
  );
  // Each attachment keeps the read that proved it; the organization's inventory has none.
  assert.deepEqual(
    profiles.assets.map(a => a.proof),
    [1, 2, 3].map(() => 'GET /v1/adaccounts/{ad_account_id}/sharing_policies').concat([undefined]),
  );
  assert.deepEqual(
    profiles.assets.map(a => a.providerId),
    [P1, P1, P2, undefined],
  );
  // Reads: the organizations (Ads API host), each organization's profile list and each account's policies (business host),
  // with the login's own token and the documented filter; nothing of profiles is read on the Ads API host.
  assert.deepEqual(
    onBusiness(sent).map(s => s.path),
    [
      '/v1/organizations/' + ORG + '/public_profiles',
      '/v1/adaccounts/' + A1 + '/sharing_policies',
      '/v1/adaccounts/' + A2 + '/sharing_policies',
    ],
  );
  assert.ok(onBusiness(sent).every(s => s.method === 'GET' && s.authorization === 'Bearer synthetic-token'));
  assert.equal(
    new URLSearchParams(sharingReads(sent, A1)[0].search).get('shared_resource_types'),
    'public_profiles,catalogs',
  );
  assert.ok(!sent.some(s => s.origin === adsApi && s.path.endsWith('/public_profiles')));
});

test('flag on: catalogs attach per account from the same sharing read (one read per account), the organization list stays inventory', async () => {
  const {groups, sent} = await run({kinds: ['profiles', 'catalogs'], attach: attached}),
    catalogs = groups.find(g => g.kind === 'catalogs');
  assert.equal(catalogs.complete, true);
  assert.deepEqual(placed(catalogs), [C1 + ' on ' + A1, C2 + ' on ' + A2, C1 + ' on ' + ORG, C2 + ' on ' + ORG]);
  assert.deepEqual(
    catalogs.assets.map(a => a.name),
    ['Catalog One', 'Catalog Two', 'Catalog One', 'Catalog Two'],
  );
  assert.deepEqual(
    catalogs.assets.map(a => a.proof !== undefined),
    [true, true, false, false],
  );
  for (const account of [A1, A2])
    assert.equal(sharingReads(sent, account).length, 1, 'one sharing read for ' + account);
});

test('flag on: a tab sync lists the organization’s profiles as inventory and reads no sharing policy', async () => {
  const {groups, sent} = await run({kinds: ['profiles'], attach: undefined});
  assert.deepEqual(placed(groups[0]), [P1 + ' on ' + ORG, P2 + ' on ' + ORG, P3 + ' on ' + ORG]);
  assert.ok(groups[0].assets.every(a => a.proof === undefined));
  assert.equal(sharingReads(sent, A1).length + sharingReads(sent, A2).length, 0);
});

for (const flag of [undefined, '', 'TRUE', '1', 'yes', 'true ']) {
  test(
    'flag off (' +
      JSON.stringify(flag) +
      '): profiles say what to set up, catalogs stay inventory, and nothing is sent to the business host',
    async () => {
      const {groups, sent} = await run({kinds: ['profiles', 'catalogs'], attach: attached, flag}),
        [profiles, catalogs] = groups;
      assert.equal(profiles.complete, false);
      assert.deepEqual(profiles.assets, []);
      assert.deepEqual(
        profiles.diagnostics.map(d => d.code),
        ['PROVIDER_SETUP_REQUIRED'],
      );
      assert.match(
        profiles.error,
        /Snapchat profiles need Snap's Public Profile API access for this app \(Snap allowlists it\), then the AMCP_SNAPCHAT_PROFILE_API setting and a Reauthorize\./,
      );
      assert.deepEqual(placed(catalogs), [C1 + ' on ' + ORG, C2 + ' on ' + ORG]);
      assert.equal(catalogs.complete, true);
      assert.equal(onBusiness(sent).length, 0);
      assert.ok(
        !sent.some(s => s.path.endsWith('/public_profiles')),
        'the wrong host is not asked for profiles either',
      );
    },
  );
}

test('flag on but the login was authorized without the profile scope: profiles ask for a Reauthorize and send nothing', async () => {
  const {groups, sent} = await run({
    scopes: ['snapchat-marketing-api'],
    kinds: ['profiles', 'catalogs'],
    attach: attached,
  });
  assert.deepEqual(
    groups[0].diagnostics.map(d => d.code),
    ['INSUFFICIENT_SCOPE'],
  );
  assert.match(groups[0].error, /Reauthorize/);
  assert.deepEqual(placed(groups[1]), [C1 + ' on ' + ORG, C2 + ' on ' + ORG]);
  assert.equal(onBusiness(sent).length, 0);
});

test('one account whose sharing read fails is its own diagnostic; the other account’s attachments stay, and the failing read is made once for both kinds', async () => {
  const answer = world({sharingBy: {[A1]: () => json({request_status: 'ERROR'}, 403)}});
  const {groups, sent} = await run({kinds: ['profiles', 'catalogs'], attach: attached, answer}),
    [profiles, catalogs] = groups;
  for (const group of groups) {
    assert.equal(group.complete, false, group.kind);
    assert.deepEqual(
      group.diagnostics.map(d => d.account_id),
      [A1],
      group.kind,
    );
  }
  // A1's read failed, so nothing is attached to it; A2's profiles and catalog stay, and the unshared profile stays inventory.
  assert.deepEqual(placed(profiles), [P1 + ' on ' + A2, P2 + ' on ' + A2, P3 + ' on ' + ORG]);
  assert.deepEqual(placed(catalogs), [C2 + ' on ' + A2, C1 + ' on ' + ORG, C2 + ' on ' + ORG]);
  assert.ok(!profiles.assets.some(a => a.parentId === A1));
  assert.equal(sharingReads(sent, A1).length, 1);
});

test('one organization whose profile list fails is its own diagnostic; the accounts’ attachments stay, named by their ID', async () => {
  const answer = world({profilesList: () => json({request_status: 'ERROR'}, 403)});
  const {groups} = await run({kinds: ['profiles'], attach: attached, answer}),
    [profiles] = groups;
  assert.equal(profiles.complete, false);
  assert.deepEqual(
    profiles.diagnostics.map(d => d.account_id),
    [ORG],
  );
  assert.deepEqual(placed(profiles), [P1 + ' on ' + A1, P1 + ' on ' + A2, P2 + ' on ' + A2]);
  assert.equal(profiles.assets[0].name, P1);
});

test('an unknown shape fails closed for that account only', async () => {
  const bad = {
    'a policy with no source': () => sharing([{sharing_policy_id: 'x'}]),
    'a source with no type': () => sharing([{sharing_policy_id: 'x', source: {resource_id: P2}}]),
    'no policy list': () => json({request_status: 'SUCCESS'}),
    'a policy that is not an object': () => sharing(['x']),
  };
  for (const [name, answer] of Object.entries(bad)) {
    const {groups} = await run({kinds: ['profiles'], attach: attached, answer: world({sharingBy: {[A2]: answer}})}),
      [profiles] = groups;
    assert.equal(profiles.complete, false, name);
    assert.deepEqual(
      profiles.diagnostics.map(d => [d.account_id, d.code]),
      [[A2, 'ASSET_RESPONSE_INVALID']],
      name,
    );
    assert.deepEqual(
      profiles.assets.filter(a => a.proof).map(a => a.id + ' on ' + a.parentId),
      [P1 + ' on ' + A1],
      name,
    );
  }
  // A wanted resource with an unusable ID is refused too, never attached.
  const {groups} = await run({
    kinds: ['profiles'],
    attach: attached,
    answer: world({sharingBy: {[A2]: () => sharing([policy('public_profiles', 'not an id')])}}),
  });
  assert.deepEqual(
    groups[0].diagnostics.map(d => [d.account_id, d.code]),
    [[A2, 'ASSET_ID_INVALID']],
  );
});

test('paging stays on the business host and the route: a next page is followed there, a link to another origin or route is refused', async () => {
  const route = '/v1/adaccounts/' + A1 + '/sharing_policies',
    first = link =>
      json({
        request_status: 'SUCCESS',
        sharing_policies: [policy('public_profiles', P1)],
        paging: {next_link: link},
      });
  // A real next page: same origin and route, a new cursor.
  let pages = 0;
  const followed = await run({
    kinds: ['profiles'],
    attach: {accounts: [A1]},
    answer: world({
      sharingBy: {
        [A1]: u => {
          pages++;
          return u.searchParams.get('cursor') === 'next-page'
            ? sharing([policy('public_profiles', P2)])
            : first(businessApi + route + '?shared_resource_types=public_profiles%2Ccatalogs&cursor=next-page');
        },
      },
    }),
  });
  assert.equal(pages, 2);
  assert.deepEqual(placed(followed.groups[0]).slice(0, 2), [P1 + ' on ' + A1, P2 + ' on ' + A1]);
  // Refused: the Ads API host, another host, another route, and credentials in the link. Nothing is requested there.
  for (const link of [
    adsApi + route + '?cursor=x',
    'https://evil.example' + route + '?cursor=x',
    businessApi + '/v1/adaccounts/' + A2 + '/sharing_policies?cursor=x',
    'https://user:pass@businessapi.snapchat.com' + route + '?cursor=x',
  ]) {
    const refused = await run({
      kinds: ['profiles'],
      attach: {accounts: [A1]},
      answer: world({sharingBy: {[A1]: () => first(link)}}),
    });
    assert.deepEqual(
      refused.groups[0].diagnostics.map(d => d.code),
      ['UNSAFE_PAGINATION'],
      link,
    );
    assert.ok(!refused.sent.some(s => s.origin === 'https://evil.example'), link);
    assert.equal(sharingReads(refused.sent, A1).length, 1, link);
  }
});

test('Snapchat’s authorization asks for the profile scope only when AMCP_SNAPCHAT_PROFILE_API is exactly true', () => {
  const store = new Store(':memory:', key),
    web = new WebStore(store, {
      origin: 'https://amcp.example',
      masterKey: key,
      adminPassword: 'synthetic-profile-scope',
    }),
    base = {AMCP_SNAPCHAT_CLIENT_ID: 'snapchat-client', AMCP_SNAPCHAT_CLIENT_SECRET: 'snapchat-secret'},
    scopes = (env, p = 'snapchat') => new PlatformOAuth(web, {...base, ...env}).config(platform(p)).scopes;
  try {
    for (const value of [undefined, '', 'false', 'TRUE', '1', 'yes', 'true '])
      assert.deepEqual(scopes({AMCP_SNAPCHAT_PROFILE_API: value}), ['snapchat-marketing-api'], JSON.stringify(value));
    assert.deepEqual(scopes({AMCP_SNAPCHAT_PROFILE_API: 'true'}), both);
    // An explicit scope list keeps its own entries, gains the profile scope once, and a flag off leaves it untouched.
    assert.deepEqual(scopes({AMCP_SNAPCHAT_SCOPES: 'a, b'}), ['a', 'b']);
    assert.deepEqual(scopes({AMCP_SNAPCHAT_SCOPES: 'a, b', AMCP_SNAPCHAT_PROFILE_API: 'true'}), [
      'a',
      'b',
      'snapchat-profile-api',
    ]);
    assert.deepEqual(scopes({AMCP_SNAPCHAT_SCOPES: 'snapchat-profile-api', AMCP_SNAPCHAT_PROFILE_API: 'true'}), [
      'snapchat-profile-api',
    ]);
    // Another platform is never touched by it.
    assert.deepEqual(
      scopes({AMCP_SNAPCHAT_PROFILE_API: 'true', AMCP_LINKEDIN_CLIENT_ID: 'x'}, 'linkedin'),
      scopes({}, 'linkedin'),
    );
    // The registry's own list (what a login must hold to read) is not widened.
    assert.deepEqual(platform('snapchat').scopes, ['snapchat-marketing-api']);
  } finally {
    store.close();
  }
});

const plan = (path, fields = {}) => ({
  gateway: 'snapchat_native_action',
  action: 'native',
  method: 'GET',
  path,
  query: {},
  headers: {},
  readOnly: true,
  destructive: false,
  requiresConfirmation: false,
  evidence: 'TEST',
  warnings: [],
  ...fields,
});
const login = (fields = {}) => ({
  id: 'c',
  tenantId: 't',
  gateway: 'snapchat_native_action',
  accounts: [A1],
  label: 'test',
  enabled: true,
  scopes: both,
  ...fields,
});

test('host guard (R1): with the setting off the business host is unreachable, by request origin or by connection', async () => {
  const routes = [
    '/v1/organizations/' + ORG + '/public_profiles',
    '/v1/adaccounts/' + A1 + '/sharing_policies',
    '/v1/public_profiles/' + P1,
  ];
  for (const flag of [undefined, '', 'false', 'TRUE', '1'])
    await withFlag(flag, () => {
      for (const path of routes) {
        assert.throws(
          () => buildUrl(plan(path, {origin: businessApi}), login()),
          e => assertRefused(e, 'UNAPPROVED_UPSTREAM'),
          path,
        );
        assert.throws(
          () => buildUrl(plan(path), login({baseUrl: businessApi})),
          e => assertRefused(e, 'UNAPPROVED_UPSTREAM'),
          path,
        );
        assert.equal(buildUrl(plan(path), login()).origin, adsApi);
      }
    });
  await withFlag('true', () => {
    for (const path of routes) assert.equal(buildUrl(plan(path, {origin: businessApi}), login()).origin, businessApi);
    assert.equal(buildUrl(plan(routes[0]), login()).origin, adsApi);
  });
});

test('host guard: the business host takes a read-only GET on exactly three routes, and nothing else', () =>
  withFlag('true', () => guardCases()));

function guardCases() {
  const c = login(),
    on = (path, fields) => buildUrl(plan(path, {origin: businessApi, ...fields}), c);
  for (const path of [
    '/v1/organizations/' + ORG + '/public_profiles',
    '/v1/adaccounts/' + A1 + '/sharing_policies',
    '/v1/public_profiles/' + P1,
  ])
    assert.equal(on(path).origin, businessApi, path);
  // A write, a non-read-only plan or a body never goes there, even on an allowed route.
  const allowed = '/v1/adaccounts/' + A1 + '/sharing_policies';
  for (const fields of [
    {method: 'POST', readOnly: false, body: {x: 1}},
    {method: 'POST'},
    {method: 'PATCH', readOnly: false},
    {method: 'DELETE', readOnly: false},
    {readOnly: false},
    {body: {x: 1}},
  ])
    assert.throws(
      () => on(allowed, fields),
      e => assertRefused(e, 'UNAPPROVED_UPSTREAM'),
      JSON.stringify(fields),
    );
  // Another path on that host, however close to an allowed one.
  for (const path of [
    '/v1/adaccounts/' + A1 + '/campaigns',
    '/v1/adaccounts/' + A1,
    '/v1/me/organizations',
    '/v1/me',
    '/v1/organizations/' + ORG + '/adaccounts',
    '/v1/organizations/' + ORG + '/public_profiles/' + P1,
    '/v1/organizations/' + ORG + '/public_profiles/extra',
    '/v1/adaccounts/' + A1 + '/sharing_policies/' + P1,
    '/v1/public_profiles/' + P1 + '/media',
    '/v1/public_profiles',
    '/v1/public_profiles/not-a-uuid',
    '/v1/organizations/not-a-uuid/public_profiles',
    '/v1/adaccounts/not-a-uuid/sharing_policies',
    '/v1/catalogs/' + C1 + '/products',
  ])
    assert.throws(
      () => on(path),
      e => assertRefused(e, 'UNAPPROVED_UPSTREAM'),
      path,
    );
  // Another host, a lookalike host, plain HTTP and a connection that names the business host for any other route.
  for (const origin of [
    'https://evil.example',
    'https://businessapi.snapchat.com.evil.example',
    'https://businessapi.snapchat.com:8443',
    'http://businessapi.snapchat.com',
  ])
    assert.throws(
      () => on(allowed, {origin}),
      e => assertRefused(e, 'UNAPPROVED_UPSTREAM'),
      origin,
    );
  assert.throws(
    () => buildUrl(plan('/v1/campaigns/x', {origin: undefined}), login({baseUrl: businessApi})),
    e => assertRefused(e, 'UNAPPROVED_UPSTREAM'),
  );
  assert.equal(buildUrl(plan(allowed), login({baseUrl: businessApi})).origin, businessApi);
  // The Ads API host is as it was: any route, writes included.
  assert.equal(buildUrl(plan('/v1/adaccounts/' + A1 + '/campaigns'), c).origin, adsApi);
  assert.equal(buildUrl(plan('/v1/campaigns/x', {method: 'PATCH', readOnly: false}), c).origin, adsApi);
}

test('host guard through the transport: a refused request is never sent, an allowed read carries the login’s own token', () =>
  withFlag('true', transportCases));

async function transportCases() {
  const sent = [],
    transport = new NativeTransport(
      async (url, init) => {
        sent.push({url: new URL(String(url)), init});
        return Response.json({request_status: 'SUCCESS', sharing_policies: []});
      },
      async () => {},
    );
  await assert.rejects(
    transport.request(plan('/v1/adaccounts/' + A1 + '/campaigns', {origin: businessApi}), login(), {
      accessToken: 'synthetic-token',
    }),
    e => assertRefused(e, 'UNAPPROVED_UPSTREAM'),
  );
  assert.equal(sent.length, 0);
  await transport.request(
    plan('/v1/adaccounts/' + A1 + '/sharing_policies', {
      origin: businessApi,
      query: {shared_resource_types: 'public_profiles,catalogs'},
    }),
    login(),
    {accessToken: 'synthetic-token'},
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url.origin, businessApi);
  assert.equal(new Headers(sent[0].init.headers).get('authorization'), 'Bearer synthetic-token');
}

test('R3: a next link from a business read to the Ads API host is refused, and so is the reverse', async () => {
  const route = '/v1/adaccounts/' + A1 + '/sharing_policies';
  const toAds = await run({
    kinds: ['profiles'],
    attach: {accounts: [A1]},
    answer: world({
      sharingBy: {
        [A1]: () =>
          json({sharing_policies: [policy('public_profiles', P1)], paging: {next_link: adsApi + route + '?cursor=x'}}),
      },
    }),
  });
  assert.deepEqual(
    toAds.groups[0].diagnostics.map(d => d.code),
    ['UNSAFE_PAGINATION'],
  );
  assert.ok(!toAds.sent.some(s => s.origin === adsApi && s.path === route));
  // The reverse: an Ads API list that links to the business host.
  const base = world(),
    toBusiness = await run({
      kinds: ['catalogs'],
      attach: {accounts: [A1]},
      flag: undefined,
      answer: u =>
        u.origin === adsApi && u.pathname === '/v1/me/organizations'
          ? json({
              organizations: [{organization: {id: ORG}}],
              paging: {next_link: businessApi + '/v1/me/organizations?cursor=x'},
            })
          : base(u),
    });
  assert.deepEqual(
    toBusiness.groups[0].diagnostics.map(d => d.code),
    ['UNSAFE_PAGINATION'],
  );
  assert.equal(onBusiness(toBusiness.sent).length, 0);
});

test('R2: a login records what Snap granted; a token answer with both scopes reads profiles, one with only the marketing scope asks for a Reauthorize', async () => {
  const store = new Store(':memory:', key),
    web = new WebStore(store, {
      origin: 'https://amcp.example',
      masterKey: key,
      adminPassword: 'synthetic-profile-grants',
    }),
    env = {
      AMCP_SNAPCHAT_CLIENT_ID: 'snapchat-client',
      AMCP_SNAPCHAT_CLIENT_SECRET: 'snapchat-secret',
      AMCP_SNAPCHAT_PROFILE_API: 'true',
    };
  try {
    const exchange = async scope => {
      const oauth = new PlatformOAuth(web, env, async () =>
        Response.json({
          access_token: 'a',
          refresh_token: 'r',
          expires_in: 1800,
          ...(scope === undefined ? {} : {scope}),
        }),
      );
      return (
        await oauth.exchange(
          'snapchat',
          {redirectUri: 'https://amcp.example/api/auth/snapchat/callback', verifier: 'v', requestedScopes: both},
          {code: 'c'},
        )
      ).scopes;
    };
    const granted = await exchange(both.join(' ')),
      marketingOnly = await exchange('snapchat-marketing-api'),
      silent = await exchange(undefined);
    assert.deepEqual(granted, both);
    assert.deepEqual(marketingOnly, ['snapchat-marketing-api']);
    // A token answer without a scope field records what this authorization requested.
    assert.deepEqual(silent, both);
    const ok = await run({scopes: granted, kinds: ['profiles'], attach: attached}),
      refused = await run({scopes: marketingOnly, kinds: ['profiles'], attach: attached});
    assert.equal(ok.groups[0].complete, true);
    assert.deepEqual(
      refused.groups[0].diagnostics.map(d => d.code),
      ['INSUFFICIENT_SCOPE'],
    );
    assert.equal(onBusiness(refused.sent).length, 0);
  } finally {
    store.close();
  }
});

test('end to end: a login with the profile scope attaches profiles and catalogs at sign-in, and a member limited to one account sees only that account’s', () =>
  withFlag('true', endToEnd));

async function endToEnd() {
  const origin = 'https://amcp.shop',
    password = 'synthetic-snapchat-profiles-owner',
    authEnv = {
      AMCP_EMAIL_API_KEY: 'synthetic-email-key',
      AMCP_EMAIL_FROM: 'AMCP <accounts@example.test>',
      AMCP_SNAPCHAT_PROFILE_API: 'true',
    },
    store = new Store(':memory:', key),
    emails = [],
    answer = world();
  for (const p of platforms) {
    authEnv['AMCP_' + p.env + '_CLIENT_ID'] = 'synthetic-' + p.id + '-client';
    authEnv['AMCP_' + p.env + '_CLIENT_SECRET'] = 'synthetic-' + p.id + '-secret';
  }
  const fetcher = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === 'https://accounts.snapchat.com')
      return json({
        access_token: 'synthetic-snap-access',
        refresh_token: 'synthetic-snap-refresh',
        expires_in: 1800,
        scope: both.join(' '),
      });
    if (url.origin === adsApi || url.origin === businessApi) return answer(url, init) ?? json({}, 404);
    emails.push(JSON.parse(String(init?.body)));
    return json({id: 'mail'});
  };
  const options = {origin, masterKey: key, adminPassword: password, fetcher, authEnv},
    web = new WebStore(store, options),
    service = new MirrorService(new Registry(), store, undefined, undefined, readOnlyPolicy),
    app = createHttpApp(service, store, {website: options}),
    listener = await listenForFetch(app),
    base = 'http://127.0.0.1:' + listener.address().port,
    request = async (path, method = 'GET', body, extra = {}) =>
      fetch(base + path, {
        method,
        redirect: 'manual',
        headers: {Origin: origin, ...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...extra},
        body: body === undefined ? undefined : JSON.stringify(body),
      });
  try {
    const signed = await request('/api/session', 'POST', {password}),
      session = {Cookie: signed.headers.get('set-cookie').split(';')[0], 'X-AMCP-CSRF': (await signed.json()).csrf},
      started = await (await request('/api/auth/snapchat/start', 'POST', {}, session)).json(),
      authorization = new URL(started.url);
    assert.equal(authorization.searchParams.get('scope'), both.join(' '));
    const back = await request(
      '/api/auth/snapchat/callback?' +
        new URLSearchParams({state: authorization.searchParams.get('state'), code: 'synthetic-code'}),
      'GET',
      undefined,
      session,
    );
    assert.equal(back.status, 303);
    const progress = await (
      await request('/api/oauth/progress/' + started.attemptId, 'GET', undefined, session)
    ).json();
    assert.equal(progress.state, 'complete', JSON.stringify(progress));
    const id = progress.connectionId;
    await app.locals.website.attachIdle();
    const seen = async cookie => (await request('/api/connections/' + id, 'GET', undefined, cookie)).json(),
      group = (v, kind) => v.groups.find(g => g.kind === kind),
      admin = await seen(session);
    assert.deepEqual(placed(group(admin, 'profiles')), [
      P1 + ' on ' + A1,
      P1 + ' on ' + A2,
      P2 + ' on ' + A2,
      P3 + ' on ' + ORG,
    ]);
    assert.deepEqual(placed(group(admin, 'catalogs')), [
      C1 + ' on ' + A1,
      C2 + ' on ' + A2,
      C1 + ' on ' + ORG,
      C2 + ' on ' + ORG,
    ]);
    // The administrator selects both accounts, then limits a member to the first.
    const picked = await request(
      '/api/connections/' + id + '/assets',
      'PATCH',
      {selected: ['ad_accounts:' + A1, 'ad_accounts:' + A2]},
      session,
    );
    assert.equal(picked.status, 200, await picked.clone().text());
    await app.locals.website.attachIdle();
    const set = saveAccessSet(
      store,
      {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
      {name: 'Client A', bindings: [{gateway: 'snapchat_native_action', connection_id: id, account_id: A1}]},
    );
    const accounts = new UserAccounts(web),
      security = new AccountSecurity(accounts),
      door = await web.signIn(password, '127.0.0.1'),
      req = s => ({
        headers: {origin, ...(s ? {cookie: web.cookie(s.id), 'x-amcp-csrf': s.csrf} : {})},
        socket: {remoteAddress: '127.0.0.1'},
        get: h => (h.toLowerCase() === 'origin' ? origin : undefined),
      });
    await security.invite(req(door), {email: 'member@example.test', role: 'viewer', access_set_id: set.id});
    await accounts.deliverEmails();
    const link = Object.fromEntries(
      new URLSearchParams(new URL(emails.at(-1).text.match(/https:\/\/\S+/)[0]).hash.slice(1)),
    );
    await security.accept(req(), {...link, password: 'a-long-member-passphrase', name: 'Member of Client A'});
    const user = store.db.prepare('SELECT * FROM amcp_users WHERE email=?').get('member@example.test'),
      s = accounts.session(accounts.user(user.id), 'local'),
      member = await seen({Cookie: web.cookie(s.id).split(';')[0], 'X-AMCP-CSRF': s.csrf});
    assert.deepEqual(placed(group(member, 'profiles')), [P1 + ' on ' + A1]);
    assert.deepEqual(placed(group(member, 'catalogs')), [C1 + ' on ' + A1]);
    const text = JSON.stringify(member);
    // (The organization’s ID stays: it is the parent of the member’s own account.)
    for (const other of [A2, P2, P3, C2, 'Brand Two', 'Unshared Brand', 'Catalog Two'])
      assert.ok(!text.includes(other), other + ' reached a member limited to Client A');
  } finally {
    const end = new Promise(r => listener.close(() => r()));
    listener.closeAllConnections();
    await end;
    store.close();
  }
}
