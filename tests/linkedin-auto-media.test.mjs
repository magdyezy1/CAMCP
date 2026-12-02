import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * r25-auto-linkedin (owner 2026-12-01): the owner of a LinkedIn upload. A video that names no owner takes the organization the
 * ad account's own record names (attached at sign-in as `organizations`); an organization owner that is that one needs no
 * administrator's binding; the review reads the account's record again at prepare and at execute and refuses when it no longer
 * names the organization, before anything is claimed or sent. Another organization and a person keep the binding. An image
 * with no owner keeps its default, the sponsored account. Synthetic IDs only.
 */
const org = 'urn:li:organization:500',
  fileId = 'abcdefghijklmno',
  link = 'https://drive.google.com/file/d/' + fileId + '/view',
  size = 5 * 1024 * 1024,
  partSize = 4 * 1024 * 1024,
  png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  );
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
function fixture({kind = 'video', bindings = [], groups, reference = org} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 80).toString('base64')),
    actor = {tenantId: 't', userId: 'u', role: 'admin'},
    bytes = kind === 'video' ? Buffer.alloc(size) : png;
  if (kind === 'video') bytes.write('ftypisom', 4);
  store.putConnection(
    actor,
    {
      id: 'login',
      tenantId: 't',
      gateway: 'linkedin_native_action',
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
      resourceBindings: bindings,
    },
    {accessToken: 'synthetic'},
  );
  store.putConnection(
    actor,
    {
      id: 'drive',
      tenantId: 't',
      gateway: 'google_drive_native_action',
      accounts: [fileId],
      enabled: true,
      label: 'Synthetic Drive',
      scopes: ['https://www.googleapis.com/auth/drive.readonly'],
    },
    {accessToken: 'synthetic-drive'},
  );
  // The login's attachments as its automatic run stores them (src/linkedin-login.ts, kind `organizations`).
  store.putDocument('t', 'website_assets', 'login', {
    groups: groups ?? [organizationsGroup([attachment('123', '500'), attachment('999', '700')])],
    selected: [],
    lastSync: Date.now(),
  });
  // What LinkedIn answers now: the ad account's record names `reference`; initializeUpload remembers the owner it was given.
  const live = {reference};
  let initializations = 0,
    parts = 0,
    finalizations = 0,
    initOwner;
  const transport = new NativeTransport(async (raw, init) => {
    const url = new URL(String(raw));
    if (url.pathname === '/rest/adAccounts/123')
      return Response.json({
        id: 123,
        name: 'Synthetic account',
        ...(live.reference ? {reference: live.reference} : {}),
      });
    if (url.hostname === 'www.linkedin.com') {
      parts++;
      return new Response(null, {status: 201, headers: {etag: '"private-part-' + parts + '"'}});
    }
    if (url.searchParams.get('action') === 'initializeUpload') {
      initializations++;
      initOwner = JSON.parse(init.body).initializeUploadRequest.owner;
      return Response.json({
        value: {
          video: 'urn:li:video:456',
          uploadToken: 'private-upload-token',
          uploadUrlsExpireAt: Date.now() + 60000,
          uploadInstructions: [
            {
              firstByte: 0,
              lastByte: partSize - 1,
              uploadUrl: 'https://www.linkedin.com/dms-uploads/456/1?signature=private-one',
            },
            {
              firstByte: partSize,
              lastByte: size - 1,
              uploadUrl: 'https://www.linkedin.com/dms-uploads/456/2?signature=private-two',
            },
          ],
        },
      });
    }
    if (url.searchParams.get('action') === 'finalizeUpload') {
      finalizations++;
      return new Response(null, {status: 200});
    }
    if (url.pathname.startsWith('/rest/videos/'))
      return Response.json({id: 'urn:li:video:456', owner: initOwner, status: 'AVAILABLE'});
    assert.fail('Unexpected synthetic route ' + url.pathname);
  });
  const service = new MirrorService(
    new Registry(),
    store,
    transport,
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
    async raw =>
      new URL(String(raw)).searchParams.get('alt') === 'media'
        ? new Response(bytes)
        : Response.json({
            id: fileId,
            size: String(bytes.length),
            mimeType: kind === 'video' ? 'video/mp4' : 'image/png',
            capabilities: {canDownload: true},
          }),
  );
  const call = args => service.call('amcp_media', args, actor);
  return {
    store,
    live,
    counts: () => ({initializations, parts, finalizations}),
    initOwner: () => initOwner,
    prepare: (extra = {}) =>
      call({
        action: 'prepare',
        platform: 'linkedin',
        account_id: '123',
        connection_id: 'login',
        drive_connection_id: 'drive',
        drive_url: link,
        ...extra,
      }),
    execute: p =>
      call({action: 'execute', review_id: p.data.review_id, idempotency_key: p.data.review_id, confirmed: true}),
  };
}
const nothingSent = f => assert.deepEqual(f.counts(), {initializations: 0, parts: 0, finalizations: 0});

test('a video with no owner takes the organization LinkedIn’s record names, says so, and uploads without a binding', async () => {
  const f = fixture();
  try {
    const p = await f.prepare();
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    assert.equal(p.data.request.owner_urn, org);
    assert.match(p.data.owner_found_automatically, /found automatically: GET \/rest\/adAccounts\/\{id\} reference/);
    const e = await f.execute(p);
    assert.equal(e.success, true, JSON.stringify(e).slice(0, 600));
    assert.equal(f.initOwner(), org, 'the upload was allocated to the organization the record names');
    assert.deepEqual(f.counts(), {initializations: 1, parts: 2, finalizations: 1});
  } finally {
    f.store.close();
  }
});

test('a stored attachment is never trusted alone: a record that names another organization refuses at prepare and at execute', async () => {
  const stale = fixture({reference: 'urn:li:organization:600'});
  try {
    const r = await stale.prepare();
    assertRefused(r, 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED');
    assert.match(r.error.message, /no longer names organization 500 \(it names organization 600\)/);
    nothingSent(stale);
  } finally {
    stale.store.close();
  }
  const f = fixture();
  try {
    const p = await f.prepare();
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    // LinkedIn's record changes after the review was prepared: no organization at all now.
    f.live.reference = undefined;
    const e = await f.execute(p);
    assertRefused(e, 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED');
    assert.match(e.error.message, /it names no organization/);
    nothingSent(f);
  } finally {
    f.store.close();
  }
});

test('with no organization to find, a video that names no owner is refused saying what is missing; a sponsored account still cannot own it', async () => {
  for (const [label, groups] of [
    ['the record names none', [organizationsGroup([])]],
    ['not recorded yet', []],
  ]) {
    const f = fixture({groups});
    try {
      for (const extra of [{}, {media_type: 'video'}]) {
        const r = await f.prepare(extra);
        assertRefused(r, 'LINKEDIN_VIDEO_OWNER_REQUIRED');
        assert.match(r.error.message, /Sync this LinkedIn login/, label);
        // r25-bind-panel (declared change): the sentence names the website path, not "(the override)"; the codes and the rest are unchanged.
        assert.match(r.error.message, /on the website, under Connections, then this login/, label);
        assert.doesNotMatch(r.error.message, /\(the override\)|npm run admin/, label);
        assert.doesNotMatch(r.error.message, /explicitly bound|must bind/, label);
      }
      assertRefused(await f.prepare({owner_urn: 'urn:li:sponsoredAccount:123'}), 'LINKEDIN_VIDEO_OWNER_REQUIRED');
      nothingSent(f);
    } finally {
      f.store.close();
    }
  }
});

test('an organization owner that is the account’s own needs no binding; another keeps it, and no foreign organization is named', async () => {
  const f = fixture();
  try {
    const p = await f.prepare({owner_urn: org});
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    assert.equal(p.data.request.owner_urn, org);
    assert.equal(p.data.owner_found_automatically, undefined, 'the caller named it: nothing was found');
    assert.equal((await f.execute(p)).success, true);
    assert.equal(f.initOwner(), org);
    const other = await f.prepare({owner_urn: 'urn:li:organization:501'});
    assertRefused(other, 'LINKEDIN_ORGANIZATION_BINDING_REQUIRED');
    assert.match(other.error.message, /names organization 500, not 501/);
    // r25-bind-panel (declared change): the website path replaces "(the override)".
    assert.match(other.error.message, /on the website, under Connections, then this login/);
    assert.doesNotMatch(other.error.message, /\(the override\)|npm run admin/);
    assert.doesNotMatch(other.error.message, /An administrator must bind|999|700/);
  } finally {
    f.store.close();
  }
  // The administrator's binding is the override and behaves as before, whatever the account's record names.
  const bound = fixture({bindings: [{accountId: '123', pathPrefix: '/rest/organizations/501'}]});
  try {
    const p = await bound.prepare({owner_urn: 'urn:li:organization:501'});
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    assert.equal(p.data.request.owner_urn, 'urn:li:organization:501');
  } finally {
    bound.store.close();
  }
});

test('a person owner is still an administrator’s binding, and an image with no owner keeps the sponsored account', async () => {
  const f = fixture();
  try {
    assertRefused(await f.prepare({owner_urn: 'urn:li:person:abc'}), 'RESOURCE_SCOPE_REQUIRED');
    nothingSent(f);
  } finally {
    f.store.close();
  }
  const bound = fixture({bindings: [{accountId: '123', pathPrefix: '/rest/people/abc'}]});
  try {
    const p = await bound.prepare({owner_urn: 'urn:li:person:abc'});
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    assert.equal(p.data.request.owner_urn, 'urn:li:person:abc');
  } finally {
    bound.store.close();
  }
  const image = fixture({kind: 'image'});
  try {
    const p = await image.prepare();
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 600));
    assert.equal(p.data.request.owner_urn, undefined, 'an image keeps its default owner, the sponsored account');
    assert.equal(p.data.owner_found_automatically, undefined);
  } finally {
    image.store.close();
  }
});
