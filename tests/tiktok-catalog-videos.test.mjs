import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {account, bc, catalog, catalogFixture, catalogList, catalogRow, ok} from './helpers/tiktok-catalog-fixture.mjs';

/**
 * Catalog videos (r25-m4b-catalogs, stage E), from TikTok's pages read 2026-11-29: upload-catalog-videos-via-a-file-url,
 * get-the-catalog-video-handling-log, get-the-uploaded-catalog-videos-within-a-catalog and delete-uploaded-catalog-videos.
 */
const upload = {
  bc_id: bc,
  catalog_id: catalog,
  file_url: 'https://files.example.test/videos.csv',
  advertiser_ids: [account],
};
function fixture(extra = {}) {
  return catalogFixture({
    state: {videos: ['11_22_33_aa'], status: 'SUCCESS', errors: 0, type: 'ECOM'},
    ...extra,
    provider({method, path, query, body, state}) {
      if (method === 'GET' && path === '/v1.3/catalog/get/') return catalogList([catalogRow(catalog, state.type)]);
      if (method === 'GET' && path === '/v1.3/catalog/video/get/') {
        const ids = JSON.parse(query.catalog_video_ids);
        return {videos: ids.filter(i => state.videos.includes(i)).map(catalog_video_id => ({catalog_video_id}))};
      }
      if (method === 'GET' && path === '/v1.3/catalog/video/log/')
        return {video_feed_log: {process_status: state.status, error_count: state.errors}};
      if (method === 'POST' && path === '/v1.3/catalog/video/file/') return {feed_log_id: '8001'};
      if (method === 'POST' && path === '/v1.3/catalog/video/delete/') {
        state.videos = state.videos.filter(v => !body.catalog_video_ids.includes(v));
        return {};
      }
    },
  });
}

test('a video file upload is one reviewed write read back from the video handling log', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_catalog_video_file_upload', upload));
    assert.equal(p.data.creative_impact.file_url, upload.file_url);
    ok(await f.execute(p));
    assert.deepEqual(f.sent, [{path: '/v1.3/catalog/video/file/', body: upload}]);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    f.state.status = 'FAILED';
    assert.notEqual((await f.verify(p)).data?.status, 'verified');
  } finally {
    f.close();
  }
});

test('refused before any request or after reading: unbound catalog, another advertiser, a bad address, a catalog that is not E-commerce', async () => {
  const u = fixture({bindCatalog: false});
  try {
    assertRefused(await u.prepare('tiktok_catalog_video_file_upload', upload), 'RESOURCE_SCOPE_REQUIRED', {
      writes: u.writes,
    });
  } finally {
    u.close();
  }
  const f = fixture();
  try {
    for (const bad of [
      {advertiser_ids: ['999']},
      {advertiser_ids: []},
      {file_url: 'ftp://x.example.test/a.csv'},
      {file_url: 'https://u:p@x.example.test/a.csv'},
      {extra: 1},
    ])
      assertRefused(
        await f.prepare('tiktok_catalog_video_file_upload', {...upload, ...bad}),
        'INVALID_TIKTOK_CATALOG_VIDEO',
        {
          writes: f.writes,
        },
      );
    f.state.type = 'HOTEL';
    assertRefused(await f.prepare('tiktok_catalog_video_file_upload', upload), 'INVALID_TIKTOK_CATALOG_VIDEO', {
      writes: f.writes,
    });
  } finally {
    f.close();
  }
});

test('a video delete takes exactly one ID that the catalog holds, is destructive and reads the video list again', async () => {
  const f = fixture();
  try {
    const del = {bc_id: bc, catalog_id: catalog, catalog_video_ids: ['11_22_33_aa']};
    for (const bad of [{catalog_video_ids: []}, {catalog_video_ids: ['a', 'b']}])
      assertRefused(await f.prepare('tiktok_catalog_video_delete', {...del, ...bad}), 'INVALID_TIKTOK_CATALOG_VIDEO', {
        writes: f.writes,
      });
    assertRefused(
      await f.prepare('tiktok_catalog_video_delete', {...del, catalog_video_ids: ['nope']}),
      'STATE_NOT_FOUND',
      {writes: f.writes},
    );
    const p = ok(await f.prepare('tiktok_catalog_video_delete', del));
    f.setPolicy({allow_deletion: false});
    assertRefused(await f.execute(p), 'POLICY_DELETION_FORBIDDEN', {writes: f.writes});
    f.setPolicy({});
    ok(await f.execute(p));
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
  } finally {
    f.close();
  }
});
