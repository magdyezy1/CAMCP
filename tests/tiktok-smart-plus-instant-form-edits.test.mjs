import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {editsFixture, config, post} from './fixtures/tiktok-smart-plus-edits.mjs';

/**
 * The Instant Form of an Instant Form lead ad is editable (package r25-m4b-smartlead, matrix E12): "Update an Upgraded Smart+ Ad" (read 2026-11-29) takes
 * `page_list` ({page_id}). The new form is read among the advertiser's published forms, as at create. Before this package only the name and the
 * configuration of such an ad could be edited.
 */
const change = (id, pageId, extra = {}) => ({smart_plus_ad_id: id, page_list: [{page_id: pageId}], ...extra});

test('an Instant Form ad changes its form: the published form is read, the change is sent once and verifies', async () => {
  const f = editsFixture();
  try {
    const p = await f.prepared(change('5200', '7700150'));
    assert.ok(f.requests.includes('GET /v1.3/page/get/'), 'the advertiser’s published forms were read');
    assert.deepEqual(p.data.creative_impact.changes.instant_form, {before: ['7700149'], after: ['7700150']});
    const x = await f.execute(p.data.review_id);
    assert.equal(x.success, true, JSON.stringify(x.error ?? x).slice(0, 500));
    assert.deepEqual(f.writes.at(-1).page_list, [{page_id: '7700150'}]);
    assert.equal(f.writes.filter(w => w.page_list).length, 1);
    assert.deepEqual(f.ads[5200].page_list, [{page_id: '7700150'}]);
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 600));
    assert.equal((await f.execute(p.data.review_id)).data.replayed, true);
    assert.equal(f.writes.filter(w => w.page_list).length, 1, 'sent once');
  } finally {
    f.store.close();
  }
});

test('a form that is not published for the advertiser is refused, with nothing sent', async () => {
  const f = editsFixture();
  try {
    const r = await f.prepare(change('5200', '7799999'));
    assertRefused(r, 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length});
    assert.match(r.error.message, /not a published Instant Form/);
  } finally {
    f.store.close();
  }
});

test('the form of a website ad, two forms, a form beside a landing page and an Instant Form ad’s posts stay refused', async () => {
  const f = editsFixture();
  try {
    const field = r => r.error.details.field;
    // A website ad has a landing page and no form to change.
    const website = await f.prepare(change('5100', '7700150'));
    assertRefused(website, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(field(website), 'page_list');
    // The shape: exactly one {page_id}, and no landing page beside it.
    const two = await f.prepare({smart_plus_ad_id: '5200', page_list: [{page_id: '7700149'}, {page_id: '7700150'}]});
    assertRefused(two, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(field(two), 'page_list');
    const both = await f.prepare(
      change('5200', '7700150', {landing_page_url_list: [{landing_page_url: 'https://shop.example.test/'}]}),
    );
    assertRefused(both, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    // Its posts and a landing page are still not edited (smartedits' rule, kept).
    const posts = await f.prepare({smart_plus_ad_id: '5200', creative_list: [post('9002', 'CAROUSEL_ADS')]});
    assertRefused(posts, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(field(posts), 'smart_plus_ad_id');
    // A rename and a configuration edit of the same ad still work.
    assert.equal((await f.prepare({smart_plus_ad_id: '5200', ad_name: 'Renamed'})).success, true);
    assert.equal((await f.prepare({smart_plus_ad_id: '5200', ad_configuration: config()})).success, true);
  } finally {
    f.store.close();
  }
});
