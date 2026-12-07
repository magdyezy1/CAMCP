// r25-media-frictions F4 and F7b (owner 2026-11-30): crop previews have their own pool, cancel frees a preview by its
// variant_id, MEDIA_STAGING_FULL names what holds the slots, one prepare_batch / execute_batch covers up to ten files, and a
// Drive folder is listed and imported through amcp_media.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {MAX_MEDIA_BYTES} from '../dist/src/drive-media.js';
import {driveGateway} from '../dist/src/private-drive.js';
import {ffmpegPath, runMediaProcess} from '../dist/src/media-variants.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const key = Buffer.alloc(32, 23).toString('base64'),
  actor = {tenantId: 't', userId: 'u', role: 'operator'},
  admin = {...actor, role: 'admin'},
  png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  ),
  folder = 'folder0123456789',
  link = n => 'https://drive.google.com/file/d/synthetic' + String(n).padStart(4, '0') + 'abcdef/view?usp=sharing',
  later = Date.now() + 300000;

function fixture({drive = false} = {}) {
  const store = new Store(':memory:', key),
    uploads = [];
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
  if (drive)
    store.putConnection(
      admin,
      {
        id: 'drive',
        tenantId: 't',
        gateway: driveGateway,
        accounts: [folder],
        enabled: true,
        label: 'Private Drive',
        scopes: ['https://www.googleapis.com/auth/drive.readonly'],
      },
      {accessToken: 'synthetic-drive'},
    );
  const transport = new NativeTransport(async (input, init) => {
    const url = new URL(String(input)),
      method = init?.method ?? 'GET';
    if (method === 'GET')
      return Response.json(
        url.pathname.endsWith('/adimages')
          ? {data: [{hash: 'hash456'}]}
          : {id: 'act_123', account_status: 1, currency: 'USD', name: 'Account'},
      );
    uploads.push(url.pathname);
    return Response.json({images: {image: {hash: 'hash456'}}});
  });
  // The public Drive download and the private Drive API of the file listing.
  const fetcher = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'drive.usercontent.google.com') return new Response(new Uint8Array(png));
    assert.equal(url.origin, 'https://www.googleapis.com');
    if (url.pathname === '/drive/v3/files')
      return Response.json({
        files: Array.from({length: 12}, (_, i) => ({
          id: 'listed' + String(i).padStart(2, '0') + '0123456789',
          name: 'Image ' + i + '.png',
          mimeType: 'image/png',
          size: String(png.length),
          capabilities: {canDownload: true},
        })),
      });
    const id = url.pathname.split('/').pop();
    if (id === folder)
      return Response.json({id: folder, name: 'Autumn', mimeType: 'application/vnd.google-apps.folder'});
    if (url.searchParams.get('alt') === 'media') return new Response(new Uint8Array(png));
    return Response.json({
      id,
      name: id + '.png',
      mimeType: 'image/png',
      size: String(png.length),
      capabilities: {canDownload: true},
      parents: [folder],
    });
  };
  const service = new MirrorService(
    new Registry(),
    store,
    transport,
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
    fetcher,
  );
  return {
    store,
    uploads,
    call: (input, a = actor) => service.call('amcp_media', input, a),
    close: () => store.close(),
  };
}
const prepare = (f, n) => f.call({action: 'prepare', platform: 'meta', account_id: '123', drive_url: link(n)});

test('crop previews take their own pool: three previews leave both upload review slots free', () => {
  const store = new Store(':memory:', key);
  try {
    for (const id of ['var-a', 'var-b', 'var-c']) store.reserveMedia('t', id, later);
    assert.throws(
      () => store.reserveMedia('t', 'var-d', later),
      e => assertRefused(e, 'MEDIA_STAGING_FULL'),
    );
    store.reserveMedia('t', 'review-1', later);
    store.reserveMedia('t', 'review-2', later);
    // The unchanged gate: a third unsized review is still refused.
    assert.throws(
      () => store.reserveMedia('t', 'review-3', later),
      e => assertRefused(e, 'MEDIA_STAGING_FULL'),
    );
  } finally {
    store.close();
  }
});

test('MEDIA_STAGING_FULL lists each holder with its kind, expiry and the exact cancel call, and that call frees the slot', async () => {
  const f = fixture();
  try {
    const one = await prepare(f, 1),
      two = await prepare(f, 2);
    const full = await prepare(f, 3);
    assertRefused(full, 'MEDIA_STAGING_FULL');
    const holders = full.error.details.holders;
    assert.deepEqual(
      holders.map(h => [h.kind, h.id]).sort(),
      [
        ['upload', one.data.review_id],
        ['upload', two.data.review_id],
      ].sort(),
    );
    for (const h of holders) {
      assert.ok(h.size_bytes > 0);
      assert.ok(Date.parse(h.expires_at) > Date.now());
      assert.deepEqual(h.cancel, {tool: 'amcp_media', arguments: {action: 'cancel', review_id: h.id}});
    }
    assert.equal((await f.call(holders[0].cancel.arguments)).success, true);
    assert.equal((await prepare(f, 3)).success, true);
  } finally {
    f.close();
  }
});

test('a preview is cancelled by its variant_id and takes no upload slot (real FFmpeg)', async t => {
  try {
    await runMediaProcess(ffmpegPath(), ['-version'], 5000);
  } catch {
    return t.skip('FFmpeg is not available');
  }
  const f = fixture();
  try {
    const made = [];
    for (let n = 0; n < 3; n++) {
      const v = await f.call({action: 'variant', source_url: undefined, drive_url: link(n), preset: 'landscape_191'});
      assert.equal(v.success, true, JSON.stringify(v));
      assert.match(v.data.variant_id, /^var-/);
      made.push(v.data.variant_id);
    }
    const fourth = await f.call({action: 'variant', drive_url: link(5), preset: 'square'});
    assertRefused(fourth, 'MEDIA_STAGING_FULL');
    assert.deepEqual(
      fourth.error.details.holders.map(h => h.kind),
      ['preview', 'preview', 'preview'],
    );
    assert.deepEqual(fourth.error.details.holders[0].cancel, {
      tool: 'amcp_media',
      arguments: {action: 'cancel', variant_id: fourth.error.details.holders[0].id},
    });
    const cancelled = await f.call({action: 'cancel', variant_id: made[0]});
    assert.equal(cancelled.success, true, JSON.stringify(cancelled));
    assert.equal((await f.call({action: 'variant', drive_url: link(5), preset: 'square'})).success, true);
    // A cancelled preview cannot be prepared from; two previews are still held and two uploads still prepare.
    assertRefused(
      await f.call({action: 'prepare', platform: 'meta', account_id: '123', variant_id: made[0]}),
      // Expired, or already swept away once its expiry passed: either way it is refused.
      ['REVIEW_EXPIRED', 'NOT_FOUND'],
    );
    assert.equal((await prepare(f, 10)).success, true);
    assert.equal((await prepare(f, 11)).success, true);
    // Another member cannot cancel it.
    assertRefused(await f.call({action: 'cancel', variant_id: made[1]}, {...actor, userId: 'other'}), 'FORBIDDEN');
  } finally {
    f.close();
  }
});

test('prepare_batch makes one review per file within the byte budget; a refused file does not hide the others', async () => {
  const f = fixture();
  try {
    const out = await f.call({
      action: 'prepare_batch',
      platform: 'meta',
      account_id: '123',
      files: [
        {drive_url: link(1)},
        {source_id: 'src-00000000-0000-0000-0000-000000000000'},
        {drive_url: link(2)},
        {drive_url: link(3)},
      ],
    });
    assert.equal(out.success, true, JSON.stringify(out));
    assert.deepEqual([out.data.requested, out.data.prepared, out.data.failed], [4, 3, 1]);
    assert.deepEqual(
      out.data.results.map(r => r.ok),
      [true, false, true, true],
    );
    assert.ok(out.data.results[1].error.code);
    // Three reviews are held at once (a single prepare holds two), each a file of its own.
    const ids = out.data.results.filter(r => r.ok).map(r => r.review_id);
    assert.equal(new Set(ids).size, 3);
    assert.deepEqual(out.data.next_call.arguments.review_ids, ids);
  } finally {
    f.close();
  }
});

test('r25-review-window: a prepare_batch member and a single upload review both last 30 minutes (owner 2026-12-07)', async () => {
  const f = fixture();
  try {
    const left = r => Date.parse(r.expires_at) - Date.now();
    const single = await prepare(f, 1);
    assert.ok(left(single.data) > 1780000 && left(single.data) <= 1800000, 'single: ' + left(single.data));
    const batch = await f.call({
      action: 'prepare_batch',
      platform: 'meta',
      account_id: '123',
      files: [{drive_url: link(2)}],
    });
    assert.equal(batch.success, true, JSON.stringify(batch));
    assert.ok(
      left(batch.data.results[0]) > 1780000 && left(batch.data.results[0]) <= 1800000,
      'batch: ' + left(batch.data.results[0]),
    );
  } finally {
    f.close();
  }
});

test('prepare_batch is bounded: eleven files, a duplicate-free list and the review pool bytes are all enforced', async () => {
  const f = fixture();
  try {
    assertRefused(
      await f.call({
        action: 'prepare_batch',
        platform: 'meta',
        account_id: '123',
        files: Array.from({length: 11}, (_, i) => ({drive_url: link(i)})),
      }),
      'INVALID_ARGUMENT',
    );
    assertRefused(
      await f.call({action: 'prepare_batch', platform: 'meta', account_id: '123', files: []}),
      'INVALID_ARGUMENT',
    );
    assertRefused(
      await f.call({
        action: 'prepare_batch',
        platform: 'meta',
        account_id: '123',
        drive_url: link(1),
        files: [{drive_url: link(2)}],
      }),
      'INVALID_ARGUMENT',
    );
  } finally {
    f.close();
  }
  // The byte budget is unchanged: sized reviews fill two media limits and no more, forty files at most (r25-media-staging-2: was ten).
  const store = new Store(':memory:', key);
  try {
    store.reserveMedia('t', 'a', later, {bytes: MAX_MEDIA_BYTES});
    store.reserveMedia('t', 'b', later, {bytes: MAX_MEDIA_BYTES});
    assert.throws(
      () => store.reserveMedia('t', 'c', later, {bytes: 1}),
      e => assertRefused(e, 'MEDIA_STAGING_FULL'),
    );
    for (let n = 0; n < 40; n++) store.reserveMedia('u', 'x' + n, later, {bytes: 1000});
    assert.throws(
      () => store.reserveMedia('u', 'x40', later, {bytes: 1000}),
      e => assertRefused(e, 'MEDIA_STAGING_FULL'),
    );
    // A review of the one-file kind still counts a whole limit beside them.
    store.reserveMedia('v', 'y', later, {bytes: 1000});
    store.reserveMedia('v', 'z', later);
    assert.throws(
      () => store.reserveMedia('v', 'w', later),
      e => assertRefused(e, 'MEDIA_STAGING_FULL'),
    );
  } finally {
    store.close();
  }
});

test('execute_batch gives each review its own receipt; a replay sends nothing that already applied', async () => {
  const f = fixture();
  try {
    const prepared = await f.call({
      action: 'prepare_batch',
      platform: 'meta',
      account_id: '123',
      files: [1, 2, 3].map(n => ({drive_url: link(n)})),
    });
    const ids = prepared.data.results.map(r => r.review_id),
      bogus = 'not-a-review';
    const run = await f.call({action: 'execute_batch', review_ids: [ids[0], bogus, ids[1], ids[2]], confirmed: true});
    assert.equal(run.success, true, JSON.stringify(run));
    assert.deepEqual([run.data.requested, run.data.succeeded, run.data.failed], [4, 3, 1]);
    assert.deepEqual(
      run.data.results.map(r => r.ok),
      [true, false, true, true],
    );
    assert.equal(f.uploads.length, 3);
    const receipts = run.data.results.filter(r => r.ok).map(r => r.result.image_hash);
    assert.deepEqual(receipts, ['hash456', 'hash456', 'hash456']);
    const replay = await f.call({action: 'execute_batch', review_ids: ids, confirmed: true});
    assert.deepEqual(
      replay.data.results.map(r => r.result.replayed),
      [true, true, true],
    );
    assert.equal(f.uploads.length, 3, 'a replay uploads nothing again');
    // Under every_change, confirmation is still required for every review of a batch.
    saveSpendPolicy(f.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'every_change'}});
    const again = await prepare(f, 9);
    const unconfirmed = await f.call({action: 'execute_batch', review_ids: [again.data.review_id]});
    assert.equal(unconfirmed.data.results[0].ok, false);
    assert.equal(unconfirmed.data.results[0].error.code, 'CONFIRMATION_REQUIRED');
    assert.equal(f.uploads.length, 3);
  } finally {
    f.close();
  }
});

test('drive_folder lists a selected folder a page at a time, and import_drive feeds prepare_batch', async () => {
  const f = fixture({drive: true});
  try {
    const first = await f.call({
      action: 'drive_folder',
      drive_connection_id: 'drive',
      drive_folder_id: folder,
      limit: 5,
    });
    assert.equal(first.success, true, JSON.stringify(first));
    assert.equal(first.data.folder.name, 'Autumn');
    assert.deepEqual(
      [first.data.files.length, first.data.total, first.data.has_more, first.data.next_offset],
      [5, 12, true, 5],
    );
    assert.deepEqual(Object.keys(first.data.files[0]).sort(), ['id', 'mime', 'name', 'size']);
    const last = await f.call({
      action: 'drive_folder',
      drive_connection_id: 'drive',
      drive_folder_id: folder,
      offset: 10,
      limit: 5,
    });
    assert.deepEqual([last.data.files.length, last.data.has_more, last.data.next_offset], [2, false, null]);
    // An unselected folder is refused with Drive's own code, before any listing.
    assertRefused(
      await f.call({action: 'drive_folder', drive_connection_id: 'drive', drive_folder_id: 'unselected012345'}),
      'CONNECTION_REQUIRED',
    );
    const imported = await f.call(first.data.next_call.arguments);
    assert.equal(imported.success, true, JSON.stringify(imported));
    assert.deepEqual([imported.data.requested, imported.data.imported], [5, 5]);
    const files = imported.data.next_call.arguments.files;
    assert.equal(files.length, 5);
    assert.match(files[0].source_id, /^src-/);
    // Eleven files are refused; the listing never gives more than ten.
    assertRefused(
      await f.call({
        action: 'import_drive',
        drive_connection_id: 'drive',
        drive_folder_id: folder,
        drive_file_ids: Array.from({length: 11}, (_, i) => 'listed' + String(i).padStart(2, '0') + '0123456789'),
      }),
      'INVALID_ARGUMENT',
    );
    const batch = await f.call({
      action: 'prepare_batch',
      platform: 'meta',
      account_id: '123',
      files: files.slice(0, 3),
    });
    assert.deepEqual([batch.data.prepared, batch.data.failed], [3, 0]);
  } finally {
    f.close();
  }
});
