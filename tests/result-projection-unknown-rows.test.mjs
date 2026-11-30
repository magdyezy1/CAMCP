// r25-result-projection: result_fields dropped a record array whose key the projection does not know (TikTok's pixel list holds
// `data.pixels`, not `data.list`) and answered success with only page_info. A list under an unknown name is now projected row
// by row and kept. Synthetic ids only; shapes follow TikTok API for Business v1.3 pixel/identity/feed reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import {projectResponse} from '../dist/src/projection.js';

const pixels = n =>
  Array.from({length: n}, (_, i) => ({
    pixel_id: 'px' + i,
    pixel_name: 'Pixel ' + i,
    pixel_code: 'CODE' + i,
    events: [{event_type: 'Purchase', status: 'ACTIVE'}],
    advertiser_id: 'adv1',
  }));
const pixelAnswer = n => ({code: 0, message: 'OK', data: {pixels: pixels(n), page_info: {page: 1, total_number: n}}});
const fields = ['pixel_id', 'pixel_name', 'pixel_code'];
const keep = r => ({pixel_id: r.pixel_id, pixel_name: r.pixel_name, pixel_code: r.pixel_code});

for (const controls of [{fields}, {fields, shape: 'structural'}]) {
  test(`pixel list keeps the pixels, projected to the requested fields (${controls.shape ?? 'legacy'})`, () => {
    const {data} = projectResponse(pixelAnswer(2), controls, 'tiktok_native_action');
    assert.deepEqual(data.data.pixels, pixels(2).map(keep));
    assert.deepEqual(data.data.page_info, {page: 1, total_number: 2});
    assert.equal(data.code, 0);
  });
}

test('max_items caps the unknown-name rows and says so', () => {
  const r = projectResponse(pixelAnswer(5), {fields, maxItems: 2}, 'tiktok_native_action');
  assert.equal(r.truncated, true);
  assert.deepEqual(r.data.data.pixels, pixels(2).map(keep));
  assert.deepEqual(r.data.data.page_info, {page: 1, total_number: 5});
});

test('another TikTok list name (feed_list, identity_list) is kept too', () => {
  for (const [key, id] of [
    ['feed_list', 'feed_id'],
    ['identity_list', 'identity_id'],
  ]) {
    const rows = [1, 2].map(i => ({[id]: key + i, feed_name: 'x', extra: {deep: true}}));
    const {data} = projectResponse(
      {code: 0, data: {[key]: rows, page_info: {page: 1}}},
      {fields: [id]},
      'tiktok_native_action',
    );
    assert.deepEqual(
      data.data[key],
      rows.map(r => ({[id]: r[id]})),
    );
  }
});

test('a non-TikTok record array under an unknown name is kept (Meta-style data.pixels)', () => {
  const body = {data: {pixels: [{id: '1', name: 'a', secret_note: 'x'}], paging: {cursors: {after: 'c'}}}};
  const {data} = projectResponse(body, {fields: ['id']}, 'meta_native_action');
  assert.deepEqual(data, {data: {pixels: [{id: '1'}], paging: {cursors: {after: 'c'}}}});
});

test('a failed row among unknown-name rows is still kept whole, and the error beside them survives', () => {
  const body = {
    code: 0,
    data: {
      pixels: [
        {pixel_id: 'a', pixel_name: 'n', extra: 1},
        {pixel_id: 'b', error: {message: 'denied'}, extra: 2},
      ],
      page_info: {page: 1},
      errors: [{message: 'partial'}],
    },
  };
  const {data} = projectResponse(body, {fields: ['pixel_id']}, 'tiktok_native_action');
  assert.deepEqual(data.data.pixels, [{pixel_id: 'a'}, {pixel_id: 'b', error: {message: 'denied'}, extra: 2}]);
  assert.deepEqual(data.data.errors, [{message: 'partial'}]);
});

test('a record that has a requested field keeps being projected as a record (its own lists are not rows)', () => {
  const body = {code: 0, data: {list: [{campaign_id: '1', campaign_name: 'n', tags: [{a: 1}]}], page_info: {page: 1}}};
  const {data} = projectResponse(body, {fields: ['campaign_id']}, 'tiktok_native_action');
  assert.deepEqual(data.data.list, [{campaign_id: '1'}]);
});
