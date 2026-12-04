// r25-bulk-edits, review S2-1: the TikTok Smart+ ad fields (call_to_action_id, utm_params, tracking_pixel_id) are PREPARED, EXECUTED and READ BACK through the
// real Smart+ family. Sent as `ad_configuration_patch` they were always handed back (INVALID_TIKTOK_SMART_PLUS_AD) and never prepared; they are now the
// whole-configuration form naming only the changed key, which the review restates from the ad's live read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {editsFixture, gateway, TIKTOK} from './fixtures/tiktok-smart-plus-edits.mjs';

const bulk = (f, level, ids, field, value, extra = {}) =>
  f.call('amcp_write', {
    action: 'prepare',
    gateway,
    connection_id: TIKTOK,
    arguments: {action: 'bulk_set', account_id: '123', payload: {level, ids, field, value, ...extra}},
  });
const all = {confirmed: true, spend_change_confirmed: true, creative_edit_confirmed: true};

test('two Smart+ ads get a new call-to-action: prepared, sent as the whole configuration with the rest restated, and verified', async () => {
  const f = editsFixture();
  try {
    // The fixture holds one CTA portfolio (700, the ads' own); a second one is a different call to action.
    f.portfolios[702] = {portfolio_content: [{asset_ids: ['201782'], asset_content: 'shop_now'}]};
    const before = structuredClone(f.ads[5100].ad_configuration);
    const r = await bulk(f, 'smart_plus_ad', ['5100', '5101'], 'call_to_action_id', '702');
    assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 1500));
    assert.equal(r.data.group, true);
    assert.deepEqual(
      r.data.parts.map(p => p.ids),
      [['5100'], ['5101']],
    );
    assert.equal(f.writes.length, 0, 'prepare sends nothing');
    // Each part shows its own disclosure of the creative edit, not only the first part's (review S3-5).
    assert.ok(
      r.data.parts.every(p => p.creative_impact !== undefined),
      JSON.stringify(r.data.parts[0]).slice(0, 600),
    );
    const done = await f.execute(r.data.review_id, all);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done.data).slice(0, 1500));
    assert.equal(f.writes.length, 2);
    for (const w of f.writes) assert.equal(w.ad_configuration.call_to_action_id, '702');
    // The rest of the configuration was restated from the read, not dropped.
    assert.equal(f.writes[0].ad_configuration.utm_params?.length, before.utm_params?.length);
    const verified = await f.verify(r.data.review_id);
    assert.equal(verified.data?.status ?? verified.status, 'verified', JSON.stringify(verified).slice(0, 800));
  } finally {
    f.store.close();
  }
});

test('two Smart+ ads get new UTM parameters: prepared, sent and verified', async () => {
  const f = editsFixture();
  try {
    // The ads' landing pages carry the new value, as the family requires of the parameters it sends.
    const utm = [{key: 'utm_source', value: 'bulk'}];
    for (const id of [5100, 5101])
      f.ads[id].landing_page_url_list = [{landing_page_url: 'https://shop.example.test/sale?utm_source=bulk'}];
    const r = await bulk(f, 'smart_plus_ad', ['5100', '5101'], 'utm_params', utm);
    assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 1500));
    const done = await f.execute(r.data.review_id, all);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done.data).slice(0, 1500));
    assert.equal(f.writes.length, 2);
    for (const w of f.writes) assert.deepEqual(w.ad_configuration.utm_params, utm);
    const verified = await f.verify(r.data.review_id);
    assert.equal(verified.data?.status ?? verified.status, 'verified', JSON.stringify(verified).slice(0, 800));
  } finally {
    f.store.close();
  }
});

test('the pixel of two app ads is prepared, sent and verified; a website ad is refused first as impossible, with the ad group’s pixel as the way', async () => {
  const f = editsFixture();
  try {
    const r = await bulk(f, 'smart_plus_ad', ['5300', '5340'], 'tracking_pixel_id', '7001');
    assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 1500));
    const done = await f.execute(r.data.review_id, all);
    assert.equal(done.success, true, JSON.stringify(done.error ?? done.data).slice(0, 1500));
    assert.equal(f.writes.length, 2);
    for (const w of f.writes) assert.equal(w.ad_configuration.tracking_info.tracking_pixel_id, '7001');
    const verified = await f.verify(r.data.review_id);
    assert.equal(verified.data?.status ?? verified.status, 'verified', JSON.stringify(verified).slice(0, 800));
    // A website ad (5342, a website VALUE ad group) cannot hold an ad-level pixel: refused beside the app ad that could, impossible first.
    const g = editsFixture();
    try {
      const refused = await bulk(g, 'smart_plus_ad', ['5300', '5342'], 'tracking_pixel_id', '7001');
      assert.equal(refused.success, false);
      assert.equal(refused.error.code, 'BULK_EDIT_REFUSED');
      assert.equal(refused.error.details.violations?.[0]?.kind ?? refused.error.details.kind, 'impossible');
      assert.match(JSON.stringify(refused.error), /5342/);
      assert.equal(g.writes.length, 0);
    } finally {
      g.store.close();
    }
  } finally {
    f.store.close();
  }
});
