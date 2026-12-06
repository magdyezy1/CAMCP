import test from 'node:test';
import assert from 'node:assert/strict';
import {
  plainAppConfigCheck,
  catalogSingleVideoOk,
  checkLeadCatalogCreatives,
} from '../dist/src/tiktok-smart-plus-catalog.js';
import {providerFailure} from '../dist/src/tiktok-catalog-regions.js';

// r25-smartplus-catalog-4 (pure rules). Page read through the JSON endpoint on 2026-12-06:
// create-upgraded-smart-non-catalog-ads-with-website-and-app-optimization. Every ID is synthetic.
const apps = [
  {app_id: '777', platform: 'ANDROID'},
  {app_id: '888', platform: 'IOS'},
  {app_id: '999', platform: 'IOS'},
];
const state = [{data: {apps}}];
const wa = {objective_type: 'WEB_CONVERSIONS', sales_destination: 'WEB_AND_APP'};
const run = (b, campaign, st = state) => {
  const found = [];
  const out = plainAppConfigCheck(b, campaign, st, (field, message) => found.push({field, message}));
  return {out, found};
};

test('plain WEB_AND_APP ad group: app_config from the advertiser app list', () => {
  const ok = run({campaign_id: '1', app_config: [{app_id: '777'}, {app_id: '888'}]}, wa);
  assert.deepEqual(ok.found, []);
  assert.equal(ok.out.destination, 'WEB_AND_APP');
  assert.equal(ok.out.apps.length, 2);
});

test('plain WEB_AND_APP ad group: missing app_config names the listed IDs', () => {
  const r = run({campaign_id: '1'}, wa);
  assert.equal(r.found[0].field, 'app_config');
  assert.match(r.found[0].message, /777 \(ANDROID\), 888 \(IOS\), 999 \(IOS\)/);
  assert.match(run({campaign_id: '1'}, wa, [{data: {apps: []}}]).found[0].message, /lists no app/);
});

test('plain WEB_AND_APP ad group: two apps of one platform and a foreign campaign are refused', () => {
  assert.equal(
    run({campaign_id: '1', app_config: [{app_id: '888'}, {app_id: '999'}]}, wa).found[0].field,
    'app_config',
  );
  assert.equal(
    run(
      {campaign_id: '1', app_config: [{app_id: '777'}]},
      {objective_type: 'WEB_CONVERSIONS', sales_destination: 'WEBSITE'},
    ).found[0].field,
    'app_config',
  );
  assert.equal(
    run({campaign_id: '1'}, {objective_type: 'WEB_CONVERSIONS', sales_destination: 'WEBSITE'}).out,
    undefined,
  );
  assert.throws(
    () => run({campaign_id: '1', app_config: [{app_id: '555'}]}, wa),
    e => e.code === 'STATE_TARGET_MISMATCH',
  );
});

test('lead carousel with single videos: ad_text_list is required for an uploaded video, AUTH_CODE is accepted', () => {
  const video = {
    creative_info: {ad_format: 'SINGLE_VIDEO', video_info: {video_id: 'v1'}, image_info: [{web_uri: 'c1'}]},
  };
  assert.equal(catalogSingleVideoOk(video, true), true);
  assert.equal(catalogSingleVideoOk({creative_info: {ad_format: 'CATALOG_CAROUSEL'}}, true), false);
  const carousel = {
    creative_info: {
      ad_format: 'CATALOG_CAROUSEL',
      identity_type: 'AUTH_CODE',
      identity_id: '1',
      music_info: {music_id: '1234567890'},
    },
  };
  const run2 = texts => {
    const found = [];
    checkLeadCatalogCreatives(
      [carousel, video],
      found,
      (f, fn) => fn(),
      (field, message) => found.push({field, message}),
      texts,
    );
    return found;
  };
  assert.ok(run2(undefined).some(f => /ad_text_list/.test(f.field + f.message)));
  assert.ok(run2([{ad_text: 'Buy now'}]).every(f => !/ad_text_list/.test(f.field + f.message)));
});

test('providerFailure is the one test of a provider failure (S3-5)', () => {
  assert.equal(providerFailure(new Error('x')), false);
});
