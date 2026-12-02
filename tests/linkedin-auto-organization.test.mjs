import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {WriteVerifier} from '../dist/src/write-verification.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * r25-auto-linkedin (owner 2026-12-01, "everything automated"): the organization the ad account's own record names
 * (GET /rest/adAccounts/{id}, field `reference`, attached at sign-in under the kind `organizations`) authors a DSC post
 * and owns its media without an administrator's binding. A stored attachment only chooses the candidate: the review reads
 * the account's record again at prepare and at execute. Other organizations keep the binding, and no other account's
 * attachment and no other organization of the member is ever named. Synthetic IDs only.
 */
const registry = new Registry(),
  gateway = 'linkedin_native_action',
  actor = {tenantId: 'li-auto-org', userId: 'operator', role: 'operator'},
  admin = {...actor, role: 'admin'},
  org = 'urn:li:organization:500';
const attachment = (account, id) => ({
  id: account + '~' + id,
  kind: 'organizations',
  name: 'Organization ' + id,
  parentId: account,
  providerId: id,
  proof: 'GET /rest/adAccounts/{id} reference',
  proofReadAt: Date.now(),
  source: 'vendor',
});
const organizationsGroup = assets => ({kind: 'organizations', complete: true, checkedAt: Date.now(), assets});
const post = (extra = {}) => ({
  commentary: 'Synthetic video post',
  visibility: 'PUBLIC',
  distribution: {feedDistribution: 'NONE', targetEntities: [], thirdPartyDistributionChannels: []},
  content: {media: {id: 'urn:li:video:456', title: 'Synthetic video'}},
  lifecycleState: 'PUBLISHED',
  isReshareDisabledByAuthor: true,
  adContext: {dscAdAccount: 'urn:li:sponsoredAccount:123', dscStatus: 'ACTIVE'},
  ...extra,
});
function fixture(o = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 78).toString('base64')),
    connection = {
      id: 'login',
      tenantId: actor.tenantId,
      gateway,
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic',
      scopes: ['rw_ads', 'w_organization_social', 'r_organization_social'],
      resourceBindings: o.bindings ?? [],
    };
  store.putConnection(admin, connection, {accessToken: 'synthetic'});
  // The login's attachments as its automatic run stores them (src/linkedin-login.ts, kind `organizations`).
  store.putDocument(actor.tenantId, 'website_assets', 'login', {
    groups: o.groups ?? [organizationsGroup([attachment('123', '500')])],
    selected: [],
    lastSync: Date.now(),
  });
  store.putDocument(actor.tenantId, 'workspace_asset', 'media-receipt', {
    connection_id: 'login',
    account_id: '123',
    platform: 'linkedin',
    media_id: 'urn:li:video:456',
    status_source: 'provider',
    ready: true,
    owner_urn: org,
  });
  const calls = [],
    // The posts LinkedIn holds, by URN. With `retained`, one post AMCP created earlier is there and in AMCP's own records.
    known = new Map();
  if (o.retained) {
    known.set('urn:li:ugcPost:800', {
      ...post({author: org}),
      id: 'urn:li:ugcPost:800',
      commentary: 'Autumn launch',
    });
    store.putDocument(actor.tenantId, 'linkedin_post', 'login/urn:li:ugcPost:800', {
      account_id: '123',
      connection_id: 'login',
      author: org,
      post_id: 'urn:li:ugcPost:800',
      verified_at: Date.now(),
    });
  }
  // What LinkedIn answers now: the ad account's record names `reference`; the media is owned by `mediaOwner`.
  const live = {reference: o.reference === undefined ? org : o.reference, mediaOwner: o.mediaOwner ?? org};
  let created,
    edits = 0;
  const transport = new NativeTransport(
    async (input, init) => {
      const url = new URL(String(input)),
        method = init?.method ?? 'GET',
        path = decodeURIComponent(url.pathname);
      calls.push({method, path});
      if (path === '/rest/adAccounts/123')
        return Response.json({id: 123, name: 'Synthetic', ...(live.reference ? {reference: live.reference} : {})});
      if (path.startsWith('/rest/videos/'))
        return Response.json({
          id: 'urn:li:video:456',
          owner: live.mediaOwner,
          status: 'AVAILABLE',
          mediaLibraryMetadata: {associatedAccount: 'urn:li:sponsoredAccount:123'},
        });
      if (path === '/rest/posts' && method === 'POST') {
        created = JSON.parse(String(init.body));
        known.set('urn:li:ugcPost:900', created);
        return new Response(null, {status: 201, headers: {'x-restli-id': 'urn:li:ugcPost:900'}});
      }
      const held = /^\/rest\/posts\/(urn:li:(?:ugcPost|share):\d+)$/.exec(path);
      if (held && method === 'GET')
        return known.has(held[1])
          ? Response.json({...known.get(held[1]), id: held[1]})
          : Response.json({status: 404, message: 'Not found'}, {status: 404});
      if (held && method === 'POST') {
        edits++;
        Object.assign(known.get(held[1]), JSON.parse(String(init.body)).patch.$set);
        return new Response(null, {status: 204});
      }
      if (held && method === 'DELETE') {
        edits++;
        known.delete(held[1]);
        return new Response(null, {status: 204});
      }
      if (path === '/rest/adAccounts/123/creatives' && method === 'GET')
        return Response.json({elements: [], metadata: {}});
      if (path.startsWith('/rest/organizationalEntityCreateShareAuthorizations/'))
        return Response.json({status: {'com.linkedin.sharingauth.Denied': {}}});
      throw Error('Unexpected synthetic route ' + method + ' ' + path);
    },
    undefined,
    30000,
    8 * 1024 * 1024,
    1000,
  );
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const prepare = payload =>
    service.call(
      'amcp_write',
      {
        action: 'prepare',
        gateway,
        connection_id: 'login',
        arguments: {action: 'linkedin_rest_posts_post', account_id: '123', api_version: '202609', payload},
      },
      actor,
    );
  const execute = r =>
    service.call(
      'amcp_write',
      {action: 'execute', review_id: r.review_id, idempotency_key: r.review_id, confirmed: true},
      actor,
    );
  const edit = args =>
    service.call(
      'amcp_write',
      {
        action: 'prepare',
        gateway,
        connection_id: 'login',
        arguments: {account_id: '123', api_version: '202609', ...args},
      },
      actor,
    );
  return {
    store,
    service,
    calls,
    live,
    prepare,
    execute,
    // Editing and deleting a post AMCP made (src/linkedin-dsc-edits.ts).
    update: (urn, set) =>
      edit({
        action: 'linkedin_rest_posts_ugc_post_urn_post',
        path_params: {ugc_post_urn: urn},
        restli_method: 'PARTIAL_UPDATE',
        payload: {patch: {$set: set}},
      }),
    remove: urn => edit({action: 'linkedin_rest_posts_post_urn_delete', path_params: {post_urn: urn}}),
    held: urn => known.get(urn),
    edits: () => edits,
    posts: () => calls.filter(c => c.method === 'POST' && c.path === '/rest/posts').length,
    created: () => created,
    verify: r => new WriteVerifier(store, registry, transport, service.credentials).verify(actor, r.review_id),
  };
}
const found = /found automatically: GET \/rest\/adAccounts\/\{id\} reference/;

test('a post with no author takes the organization LinkedIn’s record names, says so, and is created and verified without a binding', async () => {
  const f = fixture();
  try {
    const p = await f.prepare(post());
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    assert.equal(p.data.request.body.author, org);
    assert.match(p.data.request.warnings.join(' '), found);
    // The review read the account's own record: that read is the proof, not the stored attachment.
    assert.ok(f.calls.some(c => c.path === '/rest/adAccounts/123'));
    const e = await f.execute(p.data);
    assert.equal(e.data.success, true, JSON.stringify(e).slice(0, 600));
    assert.equal(f.created().author, org);
    assert.equal(f.posts(), 1);
    const v = await f.verify(p.data);
    assert.equal(v.status, 'verified', JSON.stringify(v).slice(0, 600));
  } finally {
    f.store.close();
  }
});

test('a named author that is the account’s own organization needs no binding, and a supplied value is not rewritten', async () => {
  const f = fixture();
  try {
    const p = await f.prepare(post({author: org}));
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    assert.equal(p.data.request.body.author, org);
    assert.ok(!p.data.request.warnings.some(w => found.test(w)), 'nothing was found: the caller named it');
    assert.equal((await f.execute(p.data)).data.success, true);
    assert.equal(f.posts(), 1);
  } finally {
    f.store.close();
  }
});

test('another organization still needs the administrator’s binding; the refusal names only this account’s own organization', async () => {
  const other = 'urn:li:organization:501',
    // Another account of the same login has its own organization: it is nobody's candidate here.
    f = fixture({groups: [organizationsGroup([attachment('123', '500'), attachment('999', '700')])]});
  try {
    const r = await f.prepare(post({author: other}));
    assertRefused(r, 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED', {writes: () => f.posts()});
    assert.match(r.error.message, /names organization 500, not 501/);
    // r25-bind-panel (declared change): the website path replaces "(the override)".
    assert.match(r.error.message, /on the website, under Connections, then this login/);
    assert.doesNotMatch(r.error.message, /\(the override\)|npm run admin/);
    assert.doesNotMatch(r.error.message, /An administrator must bind/);
    assert.doesNotMatch(r.error.message, /999|700/, 'no other account’s organization appears');
    assert.equal(f.calls.length, 0, 'refused before anything was read');
  } finally {
    f.store.close();
  }
  // The administrator's binding is the override and behaves as before: the record's own organization plays no part.
  const bound = fixture({
    bindings: [{accountId: '123', pathPrefix: '/rest/organizations/501'}],
    mediaOwner: other,
  });
  try {
    const p = await bound.prepare(post({author: other}));
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    assert.ok(!p.data.request.warnings.some(w => found.test(w)));
    assert.equal((await bound.execute(p.data)).data.success, true);
  } finally {
    bound.store.close();
  }
});

test('an attachment of another account never admits this one, and no foreign organization appears in the refusal', async () => {
  const f = fixture({groups: [organizationsGroup([attachment('999', '700')])]});
  try {
    for (const payload of [post(), post({author: 'urn:li:organization:700'})]) {
      const r = await f.prepare(payload);
      assertRefused(r, 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED', {writes: () => f.posts()});
      assert.doesNotMatch(r.error.message, /999|names organization 700/);
    }
    assert.equal(f.calls.length, 0);
  } finally {
    f.store.close();
  }
});

test('a stored attachment is never trusted alone: a record that names another organization refuses at prepare and at execute', async () => {
  const stale = fixture({reference: 'urn:li:organization:600'});
  try {
    const r = await stale.prepare(post());
    assertRefused(r, 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED', {writes: () => stale.posts()});
    assert.match(r.error.message, /no longer names organization 500 \(it names organization 600\)/);
    assert.equal(r.error.details.reason, 'account_record_changed');
  } finally {
    stale.store.close();
  }
  const f = fixture();
  try {
    const p = await f.prepare(post());
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    // LinkedIn's record changes after the review was prepared: a person now, so no organization at all.
    f.live.reference = 'urn:li:person:abc';
    const e = await f.execute(p.data);
    assertRefused(e, 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED', {writes: () => f.posts()});
    assert.match(e.error.message, /it names no organization/);
    assert.equal(f.created(), undefined, 'nothing was sent');
  } finally {
    f.store.close();
  }
});

test('with no organization to find, a post that names none is refused saying what LinkedIn lacks; a bound author still works', async () => {
  // The record was read and names none (a person reference): a complete group without an asset.
  const none = fixture({groups: [organizationsGroup([])]});
  try {
    const r = await none.prepare(post());
    assertRefused(r, 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED', {writes: () => none.posts()});
    assert.match(r.error.message, /names no organization/);
    // r25-bind-panel (declared change): the website path replaces "(the override)".
    assert.match(r.error.message, /on the website, under Connections, then this login/);
    assert.doesNotMatch(r.error.message, /\(the override\)|npm run admin/);
    assert.equal(none.calls.length, 0);
  } finally {
    none.store.close();
  }
  // The record was never read (no sync yet): the refusal says to sync, it does not ask for a binding AMCP could find.
  const unsynced = fixture({groups: []});
  try {
    const r = await unsynced.prepare(post());
    assertRefused(r, 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED', {writes: () => unsynced.posts()});
    assert.match(r.error.message, /Sync this LinkedIn login/);
    assert.equal(unsynced.calls.length, 0);
  } finally {
    unsynced.store.close();
  }
  const bound = fixture({groups: [], bindings: [{accountId: '123', pathPrefix: '/rest/organizations/500'}]});
  try {
    const p = await bound.prepare(post({author: org}));
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
  } finally {
    bound.store.close();
  }
});

test('the shape check alone accepts a post with no author, and a person author is still refused before anything is read', async () => {
  const f = fixture();
  try {
    const r = await f.prepare(post({author: 'urn:li:person:500'}));
    assertRefused(r, 'INVALID_LINKEDIN_DSC', {writes: () => f.posts()});
    assert.equal(f.calls.length, 0);
    const inspected = await f.service.call(
      'amcp_write',
      {
        action: 'inspect',
        gateway,
        connection_id: 'login',
        arguments: {action: 'linkedin_rest_posts_post', account_id: '123', api_version: '202609', payload: post()},
      },
      actor,
    );
    assert.equal(inspected.data.review_contract_supported, true, JSON.stringify(inspected).slice(0, 600));
    assert.equal(f.calls.length, 0, 'inspect makes no request');
  } finally {
    f.store.close();
  }
});

test('a post made through the automatic path is edited and deleted without a binding, and the review reads the account’s record', async () => {
  const f = fixture({retained: true});
  try {
    const u = await f.update('urn:li:ugcPost:800', {commentary: 'New text'});
    assert.equal(u.success, true, JSON.stringify(u).slice(0, 600));
    assert.ok(
      f.calls.some(c => c.path === '/rest/adAccounts/123'),
      'the account’s record was read for the review',
    );
    const e = await f.execute(u.data);
    assert.equal(e.success, true, JSON.stringify(e).slice(0, 600));
    assert.equal(f.held('urn:li:ugcPost:800').commentary, 'New text');
    const d = await f.remove('urn:li:ugcPost:800');
    assert.equal(d.success, true, JSON.stringify(d).slice(0, 600));
    const x = await f.execute(d.data);
    assert.equal(x.success, true, JSON.stringify(x).slice(0, 600));
    assert.equal(f.held('urn:li:ugcPost:800'), undefined);
    assert.equal(f.edits(), 2);
  } finally {
    f.store.close();
  }
});

test('an edit or deletion is refused when the account’s record no longer names the post’s organization, at prepare and at execute', async () => {
  const stale = fixture({retained: true, reference: 'urn:li:organization:600'});
  try {
    const r = await stale.update('urn:li:ugcPost:800', {commentary: 'New text'});
    assertRefused(r, 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED');
    assert.match(r.error.message, /no longer names organization 500/);
    assert.equal(stale.edits(), 0);
  } finally {
    stale.store.close();
  }
  const f = fixture({retained: true});
  try {
    const d = await f.remove('urn:li:ugcPost:800');
    assert.equal(d.success, true, JSON.stringify(d).slice(0, 600));
    f.live.reference = 'urn:li:organization:600';
    assertRefused(await f.execute(d.data), 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED');
    assert.equal(f.edits(), 0);
    assert.notEqual(f.held('urn:li:ugcPost:800'), undefined, 'the post was not deleted');
  } finally {
    f.store.close();
  }
});

test('a post whose organization an administrator bound is edited as before, whatever the account’s record names', async () => {
  const f = fixture({
    retained: true,
    groups: [],
    reference: 'urn:li:organization:600',
    bindings: [{accountId: '123', pathPrefix: '/rest/organizations/500'}],
  });
  try {
    const u = await f.update('urn:li:ugcPost:800', {commentary: 'New text'});
    assert.equal(u.success, true, JSON.stringify(u).slice(0, 600));
    assert.ok(!f.calls.some(c => c.path === '/rest/adAccounts/123'), 'the binding is the proof: no record is read');
    assert.equal((await f.execute(u.data)).success, true);
    assert.equal(f.held('urn:li:ugcPost:800').commentary, 'New text');
  } finally {
    f.store.close();
  }
  // With neither a binding nor an attachment the post is refused saying what LinkedIn lacks, as a new post is.
  const none = fixture({retained: true, groups: []});
  try {
    const r = await none.update('urn:li:ugcPost:800', {commentary: 'New text'});
    assertRefused(r, 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED');
    assert.match(r.error.message, /Sync this LinkedIn login/);
    assert.equal(none.edits(), 0);
  } finally {
    none.store.close();
  }
});
test('a media the sponsored account owns is refused saying which owner the post needs, so the author is never typed', async () => {
  // An image uploaded with no owner belongs to the sponsored account; the post's author (found automatically) must own it.
  const f = fixture({mediaOwner: 'urn:li:sponsoredAccount:123'});
  try {
    const r = await f.prepare(post());
    assertRefused(r, 'LINKEDIN_MEDIA_NOT_READY', {writes: () => f.posts()});
    assert.match(
      r.error.message,
      /owned by urn:li:sponsoredAccount:123: upload it again through amcp_media with owner_urn urn:li:organization:500/,
    );
  } finally {
    f.store.close();
  }
});
