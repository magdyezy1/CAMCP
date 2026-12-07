// r25-media-staging-2 (owner 2026-12-07, 28 files across 7 accounts): forty batch reviews per workspace, the holders of a
// full pool named once and at most five, a download host's HTTP 5xx is a temporary refusal (never a sharing remedy), and a
// batch member lasts as long as a group part.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {MAX_MEDIA_BYTES, downloadDriveMedia} from '../dist/src/drive-media.js';
import {downloadPrivateDrive, driveGateway} from '../dist/src/private-drive.js';
import {downloadMediaLink} from '../dist/src/media-link.js';
import {CredentialProvider} from '../dist/src/auth.js';
import {errorRemedy} from '../dist/src/errors.js';
import {groupReviewWindowMs, singleReviewWindowMs} from '../dist/src/review-window.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const key = Buffer.alloc(32, 24).toString('base64'),
  actor = {tenantId: 't', userId: 'u', role: 'operator'},
  admin = {...actor, role: 'admin'},
  png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  ),
  link = n => 'https://drive.google.com/file/d/synthetic' + String(n).padStart(4, '0') + 'abcdef/view?usp=sharing',
  share = link(1),
  later = Date.now() + 15 * 60000;

function fixture() {
  const store = new Store(':memory:', key);
  store.putConnection(
    admin,
    {
      id: 'c',
      tenantId: 't',
      gateway: 'meta_native_action',
      accounts: ['123'],
      writeAccounts: ['123'],
      label: 'Synthetic',
      enabled: true,
      scopes: [],
      resourceBindings: [],
    },
    {accessToken: 'synthetic'},
  );
  const transport = new NativeTransport(async (input, init) => {
    const url = new URL(String(input));
    if ((init?.method ?? 'GET') === 'GET')
      return Response.json(
        url.pathname.endsWith('/adimages')
          ? {data: [{hash: 'hash456'}]}
          : {id: 'act_123', account_status: 1, currency: 'USD', name: 'Account'},
      );
    return Response.json({images: {image: {hash: 'hash456'}}});
  });
  const fetcher = async input =>
    new URL(String(input)).hostname === 'drive.usercontent.google.com'
      ? new Response(new Uint8Array(png))
      : assert.fail('unexpected host');
  const service = new MirrorService(
    new Registry(),
    store,
    transport,
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
    fetcher,
  );
  return {store, call: input => service.call('amcp_media', input, actor), close: () => store.close()};
}
const fill = (store, n) => {
  for (let i = 0; i < n; i++) store.reserveMedia('t', 'x' + i, later, {bytes: 1000});
};

test('28 small files across separate batch calls all stage; the 41st is refused, and so is a byte overrun', () => {
  const store = new Store(':memory:', key);
  try {
    // Seven accounts of four files, each batch its own call (one reserveMedia per member).
    for (let account = 0; account < 7; account++)
      for (let n = 0; n < 4; n++) store.reserveMedia('t', 'a' + account + '-' + n, later, {bytes: 1000});
    fill(store, 12);
    assert.throws(
      () => store.reserveMedia('t', 'x41', later, {bytes: 1000}),
      e => assertRefused(e, 'MEDIA_STAGING_FULL'),
    );
  } finally {
    store.close();
  }
  const bytes = new Store(':memory:', key);
  try {
    bytes.reserveMedia('t', 'a', later, {bytes: MAX_MEDIA_BYTES});
    bytes.reserveMedia('t', 'b', later, {bytes: MAX_MEDIA_BYTES});
    assert.throws(
      () => bytes.reserveMedia('t', 'c', later, {bytes: 1}),
      e => assertRefused(e, 'MEDIA_STAGING_FULL'),
    );
    // A single-file review still counts a whole media limit.
    assert.throws(
      () => bytes.reserveMedia('t', 'd', later),
      e => assertRefused(e, 'MEDIA_STAGING_FULL'),
    );
  } finally {
    bytes.close();
  }
});

test('a refused batch names the holders once, at most five with holders_total; each item points to them', async () => {
  const f = fixture();
  try {
    fill(f.store, 40);
    const out = await f.call({
      action: 'prepare_batch',
      platform: 'meta',
      account_id: '123',
      files: [1, 2, 3, 4].map(n => ({drive_url: link(n)})),
    });
    assert.equal(out.data.failed, 4, JSON.stringify(out));
    assert.equal(out.data.holders.length, 5);
    assert.equal(out.data.holders_total, 40);
    for (const r of out.data.results) {
      assert.equal(r.ok, false);
      assert.equal(r.error.code, 'MEDIA_STAGING_FULL');
      assert.equal(r.error.details.holders, undefined);
      assert.equal(r.error.details.holders_total, undefined);
      assert.equal(r.error.details.holders_in, 'holders');
      assert.ok(r.error.details.retry_after_ms > 0);
    }
    // A single refusal is capped the same way.
    try {
      f.store.reserveMedia('t', 'one-more', later, {bytes: 1000});
      assert.fail('expected a refusal');
    } catch (e) {
      assertRefused(e, 'MEDIA_STAGING_FULL');
      assert.equal(e.details.holders.length, 5);
      assert.equal(e.details.holders_total, 40);
    }
  } finally {
    f.close();
  }
});

test('a batch member lasts a group window in the review and the staging row; a single review five minutes', async () => {
  const f = fixture();
  try {
    const batch = await f.call({
        action: 'prepare_batch',
        platform: 'meta',
        account_id: '123',
        files: [{drive_url: link(2)}],
      }),
      single = await f.call({action: 'prepare', platform: 'meta', account_id: '123', drive_url: link(3)}),
      member = batch.data.results[0],
      row = id => f.store.db.prepare('SELECT expires_at FROM media_staging WHERE id=?').get(id).expires_at,
      left = at => at - Date.now();
    assert.equal(batch.success, true, JSON.stringify(batch));
    assert.equal(row(member.review_id), Date.parse(member.expires_at));
    assert.ok(left(row(member.review_id)) > groupReviewWindowMs - 20000);
    assert.ok(left(row(member.review_id)) <= groupReviewWindowMs);
    assert.equal(row(single.data.review_id), Date.parse(single.data.expires_at));
    assert.ok(left(row(single.data.review_id)) > singleReviewWindowMs - 20000);
    assert.ok(left(row(single.data.review_id)) <= singleReviewWindowMs);
    // Execute still re-checks the staged file against the reviewed hash and size (unchanged by the longer window).
    const run = await f.call({action: 'execute_batch', review_ids: [member.review_id], confirmed: true});
    assert.equal(run.data.succeeded, 1, JSON.stringify(run));
  } finally {
    f.close();
  }
});

// A stand-in host: every request takes the next reply (the last repeats) and is counted.
function host(...replies) {
  const requests = [];
  return {
    requests,
    fetcher: async input => {
      requests.push(String(input));
      return replies[Math.min(requests.length, replies.length) - 1](String(input));
    },
  };
}
const status = code => () => new Response('<html><body>Synthetic.</body></html>', {status: code});
const file = () => new Response(new Uint8Array(png), {headers: {'Content-Type': 'application/octet-stream'}});
const refusal = async run => {
  try {
    await run;
  } catch (e) {
    return e;
  }
  return assert.fail('expected a refusal');
};
const temporary = (e, httpStatus) => {
  assertRefused(e, ['DRIVE_FILE_UNAVAILABLE', 'MEDIA_LINK_UNAVAILABLE']);
  assert.equal(e.status, 503);
  assert.equal(e.retryable, true);
  assert.equal(e.details.http_status, httpStatus);
  assert.equal(e.details.reason, 'temporary');
  assert.ok(e.details.retry_after_ms > 0);
  assert.match(e.message, /temporary problem/);
  assert.match(e.message, new RegExp('HTTP ' + httpStatus));
  assert.match(e.message, /not the cause/);
  assert.doesNotMatch(e.message, /anyone with the link|Make this|Share it/i);
  assert.doesNotMatch(errorRemedy(e).action, /shar|public|anyone/i);
};

test('public Drive link: a 5xx answer is asked again and the file stages; three in a row is a temporary refusal', async () => {
  for (const code of [500, 502, 503, 504]) {
    const ok = host(status(code), file),
      got = await downloadDriveMedia(share, ok.fetcher);
    assert.deepEqual(got.bytes, png);
    assert.equal(ok.requests.length, 2);
  }
  const down = host(status(503)),
    e = await refusal(downloadDriveMedia(share, down.fetcher));
  temporary(e, 503);
  assert.equal(down.requests.length, 3, 'the same request, at most twice more');
});

test('public Drive link: 404, 401 and 410 stay not_shared and 429 stays download_quota, each asked once', async () => {
  for (const [code, reason] of [
    [404, 'not_shared'],
    [401, 'not_shared'],
    [410, 'not_shared'],
    [429, 'download_quota'],
  ]) {
    const h = host(status(code)),
      e = await refusal(downloadDriveMedia(share, h.fetcher));
    assertRefused(e, 'DRIVE_FILE_UNAVAILABLE');
    assert.equal(e.details.reason, reason);
    assert.equal(h.requests.length, 1);
  }
});

test('selected Drive file: a 5xx on the metadata or the media is asked again; three in a row is a temporary refusal', async () => {
  const store = new Store(':memory:', key),
    fileId = 'synPrivateIdAbcdef12';
  try {
    store.putConnection(
      admin,
      {
        id: 'drive',
        tenantId: 't',
        gateway: driveGateway,
        accounts: [fileId],
        enabled: true,
        label: 'Synthetic Drive',
        scopes: ['https://www.googleapis.com/auth/drive.readonly'],
      },
      {accessToken: 'synthetic-drive'},
    );
    const meta = () =>
        Response.json({id: fileId, size: String(png.length), mimeType: 'image/png', capabilities: {canDownload: true}}),
      url = 'https://drive.google.com/file/d/' + fileId + '/view',
      run = fetcher => downloadPrivateDrive(store, new CredentialProvider(store), actor, 'drive', url, fetcher),
      // Replies by phase: metadata (no alt=media) and the file (alt=media), each with its own sequence.
      phased = (metaReplies, mediaReplies) => {
        const seen = {meta: 0, media: 0};
        return {
          seen,
          fetcher: async input => {
            const phase = new URL(String(input)).searchParams.get('alt') === 'media' ? 'media' : 'meta',
              replies = phase === 'media' ? mediaReplies : metaReplies;
            return replies[Math.min(seen[phase]++, replies.length - 1)]();
          },
        };
      };
    const a = phased([status(503), meta], [status(502), file]);
    assert.deepEqual((await run(a.fetcher)).bytes, png);
    assert.deepEqual(a.seen, {meta: 2, media: 2});
    for (const [m, f] of [
      [[status(503)], [file]],
      [[meta], [status(504)]],
    ]) {
      const p = phased(m, f),
        e = await refusal(run(p.fetcher));
      temporary(e, m[0] === meta ? 504 : 503);
      assert.equal(p.seen.meta + p.seen.media, m[0] === meta ? 1 + 3 : 3);
    }
    // Drive's own refusals are unchanged: a 404 is asked once and says Drive refused.
    const nf = phased([status(404)], [file]),
      e = await refusal(run(nf.fetcher));
    assertRefused(e, 'DRIVE_FILE_UNAVAILABLE');
    assert.equal(e.details.http_status, 404);
    assert.equal(e.details.reason, undefined);
    assert.equal(nf.seen.meta, 1);
  } finally {
    store.close();
  }
});

test('URL import: a 5xx is asked again and the file arrives; three in a row is a temporary refusal; 404 is unchanged', async () => {
  const request = h => async url => h.fetcher(url.href),
    ok = host(status(503), () => new Response(new Uint8Array(png))),
    got = await downloadMediaLink('https://cdn.example.com/a.png', {request: request(ok)});
  assert.deepEqual(got.bytes, png);
  assert.equal(ok.requests.length, 2);
  const down = host(status(502)),
    e = await refusal(downloadMediaLink('https://cdn.example.com/a.png', {request: request(down)}));
  temporary(e, 502);
  assert.equal(down.requests.length, 3);
  const gone = host(status(404));
  await assert.rejects(downloadMediaLink('https://cdn.example.com/a.png', {request: request(gone)}), {
    code: 'MEDIA_LINK_UNAVAILABLE',
    details: {http_status: 404},
  });
  assert.equal(gone.requests.length, 1);
});
