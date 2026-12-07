import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {pushFixture, ad, post, owner} from './fixtures/tiktok-smart-plus-push.mjs';

/**
 * Third-party tracking in an Upgraded Smart+ ad (package r25-m4b-smartcreative; matrix A13). API for Business v1.3, read 2026-12-06: "Create an
 * Upgraded Smart+ Ad" and "Update an Upgraded Smart+ Ad" take, in `ad_configuration.tracking_info`, `impression_tracking_url` and
 * `click_tracking_url`, `viewability_postbid_partner` and `brand_safety_postbid_partner` (DOUBLE_VERIFY, IAS, ZEFR or UNSET; an allowlist-only
 * feature), and `viewability_vast_url` and `brand_safety_vast_url` (the VAST URL IAS needs). The offline event sets and the pixel were built
 * before (tests/tiktok-smart-plus-tracking.test.mjs). The links are the advertiser's own: no scheme rule is ours (TikTok's pages state none), they are shown in the review with the
 * values of their signing parameters hidden, and are sent as given. TikTok's answer decides the allowlist: AMCP never refuses on it.
 * The synthetic advertiser is tests/fixtures/tiktok-smart-plus-push.mjs (`behaviour.extrasAllowlisted`).
 */
async function withFixture(body) {
  const f = pushFixture();
  try {
    return await body(f);
  } finally {
    f.store.close();
  }
}
const fieldsOf = r =>
  r.error.details.violations ? r.error.details.violations.map(v => v.field) : [r.error.details.field];
const hasField = (r, field) => fieldsOf(r).some(x => x === field || x.startsWith(field));
const EDIT = 'tiktok_smart_plus_ad_update';
const tracked = (tracking_info, extra = {}) => {
  const a = ad([post('9001')], extra);
  a.ad_configuration.tracking_info = tracking_info;
  return a;
};
const clicks = 'https://track.example.test/c?campaign=spring&x-signature=zzz999secret';
const impressions = 'https://track.example.test/i?campaign=spring';

test('https tracking URLs are shown in the review with their signing values hidden, created as given, and verified', async () =>
  withFixture(async f => {
    const payload = tracked({impression_tracking_url: impressions, click_tracking_url: clicks});
    const p = await f.prepared(payload);
    const shown = p.data.creative_impact.third_party_tracking;
    assert.equal(shown.impression_tracking_url, impressions);
    assert.ok(!JSON.stringify(shown).includes('zzz999secret'), 'the signing value is not in the impact');
    assert.match(shown.urls_note, /without the values of their credential and signing parameters/);
    assert.equal(shown.allowlist, undefined, 'no partner is named, so no allowlist sentence');
    assert.ok(!p.data.execute_requirements.spend_change_confirmed, 'a paused create needs no spend flag (Q14)');
    const x = await f.execute(p.data.review_id);
    assert.equal(x.success, true, JSON.stringify(x.error ?? x).slice(0, 600));
    assert.equal(
      f.writes[0].ad_configuration.tracking_info.click_tracking_url,
      clicks,
      'the link is sent as it was given',
    );
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
  }));

// Behaviour change of the last look (lead decision, 2026-12-06): TikTok's pages state no https requirement for these keys, and a false refusal is worse than
// TikTok's own, so an http link is no local refusal; the review shows it as sent (with its signing values hidden) and TikTok decides.
test('an http tracking URL is no local refusal on a create or an edit: it is shown and sent as given', async () =>
  withFixture(async f => {
    const http = 'http://track.example.test/c?campaign=spring&x-signature=hhh111secret';
    const p = await f.prepared(tracked({click_tracking_url: http}));
    assert.ok(!JSON.stringify(p.data.creative_impact.third_party_tracking).includes('hhh111secret'));
    assert.match(
      p.data.creative_impact.third_party_tracking.click_tracking_url,
      /^http:\/\/track\.example\.test\/c\?campaign=spring/,
    );
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.equal(f.writes[0].ad_configuration.tracking_info.click_tracking_url, http);
    const e = await f.prepared(
      {
        smart_plus_ad_id: '5100',
        ad_configuration: {
          tracking_info: {click_tracking_url: http, brand_safety_postbid_partner: 'UNSET', tracking_pixel_id: '0'},
        },
      },
      EDIT,
    );
    assert.equal((await f.execute(e.data.review_id)).success, true);
    assert.equal(f.writes[1].ad_configuration.tracking_info.click_tracking_url, http);
  }));

test('a tracking URL that is no absolute link with a host is refused with its own field before any request', async () =>
  withFixture(async f => {
    const cases = {
      'no scheme': 'track.example.test/c',
      'a script': 'javascript:alert(1)',
      'credentials in the link': 'https://user:pass@track.example.test/c',
      'a fragment': 'https://track.example.test/c#top',
      'a space': 'https://track.example.test/c d',
      'a list': ['https://track.example.test/c'],
      'a link over 2048 characters': 'https://track.example.test/' + 'a'.repeat(2048),
    };
    for (const key of [
      'impression_tracking_url',
      'click_tracking_url',
      'viewability_vast_url',
      'brand_safety_vast_url',
    ])
      for (const [name, value] of Object.entries(cases)) {
        const r = await f.prepare(tracked({[key]: value}));
        assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
        assert.ok(
          hasField(r, 'ad_configuration.tracking_info.' + key),
          key + ' ' + name + ': ' + fieldsOf(r).join(', '),
        );
      }
    assert.equal(f.requests.length, 0);
  }));

test('a viewability or brand safety partner: its enumeration and the VAST URL IAS needs', async () =>
  withFixture(async f => {
    const cases = {
      'a partner TikTok does not list': [
        {viewability_postbid_partner: 'ACME'},
        'ad_configuration.tracking_info.viewability_postbid_partner',
      ],
      'a lower case partner': [
        {brand_safety_postbid_partner: 'ias'},
        'ad_configuration.tracking_info.brand_safety_postbid_partner',
      ],
      'IAS without its VAST URL (viewability)': [
        {viewability_postbid_partner: 'IAS'},
        'ad_configuration.tracking_info.viewability_vast_url',
      ],
      'IAS without its VAST URL (brand safety)': [
        {brand_safety_postbid_partner: 'IAS'},
        'ad_configuration.tracking_info.brand_safety_vast_url',
      ],
      // The pixel of a website ad is its ad group's (src/tiktok-smart-plus-pixels.ts, tests/tiktok-smart-plus-tracking.test.mjs): not changed here.
    };
    for (const [name, [info, field]] of Object.entries(cases)) {
      const r = await f.prepare(tracked(info));
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
      assert.ok(hasField(r, field), name + ': ' + fieldsOf(r).join(', '));
    }
    // DOUBLE_VERIFY and ZEFR need no VAST URL, and UNSET is what a read returns.
    for (const info of [
      {viewability_postbid_partner: 'DOUBLE_VERIFY'},
      {brand_safety_postbid_partner: 'ZEFR'},
      {viewability_postbid_partner: 'UNSET', brand_safety_postbid_partner: 'UNSET'},
    ])
      assert.equal((await f.prepare(tracked(info))).success, true, JSON.stringify(info));
  }));

test('a partner is never refused locally for the allowlist: TikTok’s 40118 decides, the review says so first and the answer names the feature', async () =>
  withFixture(async f => {
    const info = {
      brand_safety_postbid_partner: 'IAS',
      brand_safety_vast_url: 'https://vast.example.test/v.xml?x-signature=vvv777secret',
    };
    const p = await f.prepared(tracked(info));
    const shown = p.data.creative_impact.third_party_tracking;
    assert.equal(shown.brand_safety_postbid_partner, 'IAS');
    assert.match(shown.allowlist, /allowlist-only feature of TikTok/);
    assert.match(shown.allowlist, /40118/);
    assert.ok(!JSON.stringify(shown).includes('vvv777secret'));
    const x = await f.execute(p.data.review_id);
    assertRefused(x, 'PROVIDER_ACCESS_DENIED');
    assert.equal(x.error.details.provider_code, 40118);
    assert.match(x.error.details.allowlist, /viewability or brand safety partner/);
    assert.equal(f.writes.length, 1);
    assert.equal(Object.keys(f.ads).filter(id => f.ads[id].ad_name === 'Push sale').length, 0, 'nothing was created');
    // An allowlisted advertiser creates it, and the read-back compares the partner and the link.
    f.behaviour.extrasAllowlisted = true;
    const ok = await f.prepared(tracked(info, {ad_name: 'Allowlisted'}));
    assert.equal((await f.execute(ok.data.review_id)).success, true);
    const v = await f.verify(ok.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
  }));

// S2-6: the secret in a tracking link is hidden wherever AMCP shows or keeps it, and is sent to TikTok intact (it is the advertiser's own link).
test('the signing values of a tracking link are in no review data, audit row or job record, and reach TikTok intact', async () =>
  withFixture(async f => {
    const secret = 'https://track.example.test/c?sig=SECRET&x-amz-signature=SECRET';
    const p = await f.prepared(tracked({click_tracking_url: secret}));
    assert.ok(
      !JSON.stringify(p.data).includes('SECRET'),
      'neither the displayed request nor the impact holds the secret',
    );
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.ok(!JSON.stringify(f.store.db.prepare('SELECT * FROM audit').all()).includes('SECRET'), 'audit rows');
    assert.ok(!JSON.stringify(f.store.db.prepare('SELECT * FROM jobs').all()).includes('SECRET'), 'job records');
    assert.equal(f.writes[0].ad_configuration.tracking_info.click_tracking_url, secret, 'the request TikTok received');
  }));

// S1-1 (the lead's review): an edit that sets a real partner the ad does not hold is a paid third-party service and asks for spend_change_confirmed; one
// restated from a read that holds it, and UNSET, ask for nothing. A paused create asks nothing, as every paused TikTok create: no spend until activation.
test('an edit that sets a partner the ad does not hold asks for spend_change_confirmed, and one the read holds or UNSET asks for nothing', async () =>
  withFixture(async f => {
    // The default ask_mode is never, which asks for no spend flag; this test is about the spending gate.
    saveSpendPolicy(f.store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
    // A paused create naming a real partner asks nothing: no spend until activation, and activation asks.
    const created = await f.prepared(
      tracked({viewability_postbid_partner: 'DOUBLE_VERIFY', brand_safety_postbid_partner: 'ZEFR'}),
    );
    assert.ok(
      !created.data.execute_requirements.spend_change_confirmed,
      'a paused create naming a partner asks nothing',
    );
    const set = partner => ({
      smart_plus_ad_id: '5100',
      ad_configuration: {
        tracking_info: {
          viewability_postbid_partner: partner,
          ...(partner === 'IAS' ? {viewability_vast_url: 'https://vast.example.test/v.xml'} : {}),
          brand_safety_postbid_partner: 'UNSET',
          tracking_pixel_id: '0',
        },
      },
    });
    // (a) IAS over an UNSET read: the flag is asked for, and execute without it is refused.
    const a = await f.prepared(set('IAS'), EDIT);
    assert.equal(a.data.execute_requirements.spend_change_confirmed, true);
    assertRefused(await f.execute(a.data.review_id), 'SPEND_CONFIRMATION_REQUIRED', {writes: () => f.writes.length});
    // (c) UNSET asks for nothing.
    const c = await f.prepared(set('UNSET'), EDIT);
    assert.ok(!c.data.execute_requirements.spend_change_confirmed);
    // (b) A whole configuration restated from a read that already holds IAS: the partner is the read's own.
    f.ads[5100].ad_configuration.tracking_info = {
      ...f.ads[5100].ad_configuration.tracking_info,
      viewability_postbid_partner: 'IAS',
      viewability_vast_url: 'https://vast.example.test/v.xml',
    };
    const b = await f.prepared({smart_plus_ad_id: '5100', ad_configuration: {creative_auto_add_toggle: false}}, EDIT);
    assert.ok(!b.data.execute_requirements.spend_change_confirmed);
  }));

// r25-creative-leftovers (items 1 and 2, the lead's review S3): what an edit restates from the ad's read is "kept as read", not a change and not a request, and the allowlist
// refusal names only the features the caller sent.
test('an edit that restates a partner and a link the read holds marks them kept as read, and an allowlist refusal does not name the partner', async () =>
  withFixture(async f => {
    const held = 'https://vast.example.test/v.xml';
    f.ads[5100].ad_configuration.tracking_info = {
      ...f.ads[5100].ad_configuration.tracking_info,
      viewability_postbid_partner: 'IAS',
      viewability_vast_url: held,
    };
    const p = await f.prepared({smart_plus_ad_id: '5100', ad_configuration: {creative_auto_add_toggle: false}}, EDIT);
    const shown = p.data.creative_impact.third_party_tracking;
    assert.equal(shown.viewability_postbid_partner, undefined, 'a restated partner is no change');
    assert.deepEqual(shown.kept_as_read, {viewability_postbid_partner: 'IAS', viewability_vast_url: held});
    assert.equal(shown.allowlist, undefined, 'no partner was asked for, so no allowlist sentence');
    // The restated partner still reaches TikTok (the request is the ad's own settings), and TikTok's 40118 is not about a feature the caller named.
    const x = await f.execute(p.data.review_id);
    assertRefused(x, 'PROVIDER_ACCESS_DENIED');
    assert.equal(x.error.details.provider_code, 40118);
    assert.equal(x.error.details.allowlist, undefined, JSON.stringify(x.error.details.allowlist));
    // A partner the caller sends is a change and is named.
    f.ads[5100].ad_configuration.tracking_info.viewability_postbid_partner = 'UNSET';
    delete f.ads[5100].ad_configuration.tracking_info.viewability_vast_url;
    const sent = await f.prepared(
      {
        smart_plus_ad_id: '5100',
        ad_configuration: {
          tracking_info: {
            viewability_postbid_partner: 'IAS',
            viewability_vast_url: held,
            brand_safety_postbid_partner: 'UNSET',
            tracking_pixel_id: '0',
          },
        },
      },
      EDIT,
    );
    const changed = sent.data.creative_impact.third_party_tracking;
    assert.equal(changed.viewability_postbid_partner, 'IAS');
    assert.match(changed.allowlist, /allowlist-only feature of TikTok/);
    const y = await f.execute(sent.data.review_id);
    assertRefused(y, 'PROVIDER_ACCESS_DENIED');
    assert.match(y.error.details.allowlist, /viewability or brand safety partner/);
  }));

// callerFeatures is the review's own mark: it survives the stored plan (prepare, a new service on the same store, execute), and no caller can set it.
test('callerFeatures survives the stored plan: a review prepared, then executed by a restarted service, still names no restated partner', async () =>
  withFixture(async f => {
    f.ads[5100].ad_configuration.tracking_info = {
      ...f.ads[5100].ad_configuration.tracking_info,
      viewability_postbid_partner: 'IAS',
      viewability_vast_url: 'https://vast.example.test/v.xml',
    };
    const p = await f.prepared({smart_plus_ad_id: '5100', ad_configuration: {creative_auto_add_toggle: false}}, EDIT);
    f.restart();
    const x = await f.execute(p.data.review_id);
    assertRefused(x, 'PROVIDER_ACCESS_DENIED');
    assert.equal(x.error.details.allowlist, undefined, 'the reloaded plan kept what the caller named (nothing)');
  }));

test('a caller cannot supply callerFeatures: at the top level, in the arguments and in the payload it is refused', async () =>
  withFixture(async f => {
    const base = {smart_plus_ad_id: '5100', ad_configuration: {creative_auto_add_toggle: false}};
    const fake = ['playable_list (playable ads)'];
    assertRefused(await f.prepare(base, EDIT, {callerFeatures: fake}), 'INVALID_ARGUMENT', {
      writes: () => f.writes.length,
    });
    assertRefused(
      await f.call('amcp_write', {
        action: 'prepare',
        gateway: 'tiktok_native_action',
        connection_id: '41414141-4141-4414-8414-414141414141',
        arguments: {...f.args(base, EDIT), callerFeatures: fake},
      }),
      'UNSUPPORTED_PARAMETER',
      {writes: () => f.writes.length},
    );
    assertRefused(await f.prepare({...base, callerFeatures: fake}, EDIT), 'INVALID_TIKTOK_SMART_PLUS_AD', {
      writes: () => f.writes.length,
    });
  }));

test('an edit takes the same URLs and partners: the enumeration is refused with its own field, a link is sent as given', async () =>
  withFixture(async f => {
    const config = tracking_info => ({smart_plus_ad_id: '5100', ad_configuration: {tracking_info}});
    const bad = await f.prepare(config({brand_safety_postbid_partner: 'ACME', tracking_pixel_id: '0'}), EDIT);
    assertRefused(bad, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.ok(hasField(bad, 'ad_configuration.tracking_info.brand_safety_postbid_partner'), fieldsOf(bad).join(', '));
    const noScheme = await f.prepare(
      config({
        click_tracking_url: 'track.example.test/c',
        brand_safety_postbid_partner: 'UNSET',
        tracking_pixel_id: '0',
      }),
      EDIT,
    );
    assertRefused(noScheme, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.ok(hasField(noScheme, 'ad_configuration.tracking_info.click_tracking_url'), fieldsOf(noScheme).join(', '));
    const p = await f.prepared(
      config({click_tracking_url: clicks, brand_safety_postbid_partner: 'UNSET', tracking_pixel_id: '0'}),
      EDIT,
    );
    assert.ok(!JSON.stringify(p.data.creative_impact.third_party_tracking).includes('zzz999secret'));
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.equal(f.writes[0].ad_configuration.tracking_info.click_tracking_url, clicks);
  }));
