import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {pushFixture, ad, post, video, texts} from './fixtures/tiktok-smart-plus-push.mjs';
import {changedKeyViolations} from '../dist/src/tiktok-smart-plus-restate.js';

/**
 * Non-Spark Smart+ ads under a custom identity, and the standard call_to_action_list (package r25-m4b-smartcreative; matrix A4, A6, E12).
 * API for Business v1.3, read 2026-12-06: "Create an Upgraded Smart+ Ad" and "Update an Upgraded Smart+ Ad" take the identity of a non-Spark ad in
 * `ad_configuration` (identity_type CUSTOMIZED_USER, identity_id), `call_to_action_list` of 1 to 3 `{call_to_action}` for such an ad, and
 * `aigc_disclosure_type` in a creative; "Upgraded Smart+ ad creative combinations by identity and ad type" says a non-Spark ad no longer runs
 * on the TikTok placement. AMCP refuses such an ad only where the ad group it is in delivers there, proved from the ad group's own row.
 * The synthetic advertiser is tests/fixtures/tiktok-smart-plus-push.mjs: ad groups 300 (automatic placement), 302 (Pangle only), 303 (TikTok
 * only), 304 (TikTok and Pangle); identity custom-1 (CUSTOMIZED_USER), custom-off (not available); ad 5150 is a custom identity ad in 302.
 * Where an ad's read carries its identity is UNVERIFIED until the live check LV-43: the fixture puts it in each creative, as the catalog read does.
 */
async function withFixture(body) {
  const f = pushFixture();
  try {
    return await body(f);
  } finally {
    f.store.close();
  }
}
/** An upload that names no identity: the identity of an ad under a custom identity is the ad's own, in its configuration. */
const plain = (id = 'v-1', cover = 'img-1') => ({
  creative_info: {ad_format: 'SINGLE_VIDEO', video_info: {video_id: id}, image_info: [{web_uri: cover}]},
});
/** A create under the custom identity in the Pangle-only group; `extra` replaces top-level keys, `configuration` adds to the configuration. */
const custom = (extra = {}, configuration = {}) => {
  const a = ad(
    [plain()],
    {adgroup_id: '302', ad_text_list: texts('Spring sale'), ...extra},
    {
      identity_type: 'CUSTOMIZED_USER',
      identity_id: 'custom-1',
      ...configuration,
    },
  );
  // TikTok's dynamic CTA is no portfolio of this ad type unless the caller names one.
  if (!('call_to_action_id' in configuration)) delete a.ad_configuration.call_to_action_id;
  return a;
};
const fieldsOf = r =>
  r.error.details.violations ? r.error.details.violations.map(v => v.field) : [r.error.details.field];
const hasField = (r, field) => fieldsOf(r).some(x => x === field || x.startsWith(field)) || fieldsOf(r).includes(field);
const EDIT = 'tiktok_smart_plus_ad_update';

// ---------------------------------------------------------------------------------------------------------------------------
// A4: the create.
// ---------------------------------------------------------------------------------------------------------------------------
test('a non-Spark ad under a custom identity in a Pangle-only ad group is reviewed with the identity read, created as sent, and verified', async () =>
  withFixture(async f => {
    const payload = custom({}, {});
    const p = await f.prepared(payload);
    const reads = p.data.state_reads.map(r => r.path);
    assert.ok(reads.includes('/v1.3/identity/info/'), reads.join(' '));
    assert.ok(reads.includes('/v1.3/smart_plus/adgroup/get/'), reads.join(' '));
    assert.equal(p.data.creative_impact.custom_identity.identity_id, 'custom-1');
    assert.match(p.data.creative_impact.custom_identity.note, /TikTok decides the call to action/);
    assert.ok(!p.data.execute_requirements.spend_change_confirmed, 'a paused create needs no spend flag (Q14)');
    const x = await f.execute(p.data.review_id);
    assert.equal(x.success, true, JSON.stringify(x.error ?? x).slice(0, 600));
    assert.deepEqual(f.writes, [payload]);
    assert.equal(
      f.writes[0].ad_configuration.dark_post_status,
      undefined,
      'a custom identity ad is sent no profile choice',
    );
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
    assert.equal((await f.execute(p.data.review_id)).data.replayed, true);
    assert.equal(f.writes.length, 1);
  }));

test('a custom identity ad is refused where its ad group delivers on the TikTok placement, proved from the ad group read and never from the caller', async () =>
  withFixture(async f => {
    // 300 is automatic placement, 303 chose TikTok alone, 304 chose TikTok and Pangle: each delivers on TikTok.
    for (const group of ['300', '303', '304']) {
      const r = await f.prepare(custom({adgroup_id: group}));
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
      assert.equal(r.error.details.field, 'adgroup_id', group);
      assert.match(r.error.message, /TikTok placement/, group);
      assert.match(r.error.message, /Spark Ads identity/, group);
    }
    // The caller's word proves nothing: no argument names a placement, and an unknown key of the request is refused as one.
    const r = await f.prepare(custom({placement: 'PLACEMENT_PANGLE'}));
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(r.error.details.field, 'placement');
    // The Pangle-only group takes it.
    assert.equal((await f.prepare(custom({adgroup_id: '302'}))).success, true);
  }));

test('the ad under a custom identity is judged again at execute: an ad group that moved to the TikTok placement since the review is refused', async () =>
  withFixture(async f => {
    const p = await f.prepared(custom());
    f.groups[302].placements = ['PLACEMENT_PANGLE', 'PLACEMENT_TIKTOK'];
    const x = await f.execute(p.data.review_id);
    assertRefused(x, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(x.error.details.field, 'adgroup_id');
  }));

test('the shape of a custom identity ad: its own rules are refused with their own fields, before any request', async () =>
  withFixture(async f => {
    const cases = {
      // r25-identity-fill: a custom identity ad that names no identity_id is no shape refusal any more: prepare finds the advertiser's one custom identity
      // (tests/tiktok-custom-identity-fill.test.mjs holds its cases, none and several included).
      'an identity ID that is no ID': [custom({}, {identity_id: 'a b'}), 'ad_configuration.identity_id'],
      'a Business Center ID': [
        custom({}, {identity_authorized_bc_id: '7000'}),
        'ad_configuration.identity_authorized_bc_id',
      ],
      'a profile choice': [custom({}, {dark_post_status: 'ON'}), 'ad_configuration.dark_post_status'],
      'no ad texts': [custom({ad_text_list: undefined}), 'ad_text_list'],
      'six ad texts (the page: at most 5)': [
        custom({ad_text_list: texts('a', 'b', 'c', 'd', 'e', 'f')}),
        'ad_text_list',
      ],
      'an existing post': [
        custom({creative_list: [post('9001', 'SINGLE_VIDEO', {identity_type: undefined, identity_id: undefined})]}),
        'creative_list[0].creative_info.tiktok_item_id',
      ],
      'an identity in a creative': [
        custom({
          creative_list: [{creative_info: {...plain().creative_info, identity_type: 'TT_USER', identity_id: 'tt-1'}}],
        }),
        'creative_list[0].creative_info.identity_type',
      ],
      'a wrong disclosure value': [
        custom({
          creative_list: [{creative_info: {...plain().creative_info, aigc_disclosure_type: 'YES'}}],
        }),
        'creative_list[0].creative_info.aigc_disclosure_type',
      ],
    };
    for (const [name, [payload, field]] of Object.entries(cases)) {
      const r = await f.prepare(payload);
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
      assert.ok(hasField(r, field), name + ': ' + fieldsOf(r).join(', '));
    }
    assert.equal(f.requests.length, 0);
    // The disclosure of a creative is a custom identity ad's own value, and is accepted.
    const ok = await f.prepare(
      custom({
        creative_list: [{creative_info: {...plain().creative_info, aigc_disclosure_type: 'SELF_DISCLOSURE'}}],
      }),
    );
    assert.equal(ok.success, true, JSON.stringify(ok.error ?? '').slice(0, 400));
  }));

test('a custom identity the advertiser does not have is refused from the identity read; available_status and is_gpppa judge Spark identities only', async () =>
  withFixture(async f => {
    const gone = await f.prepare(custom({}, {identity_id: 'custom-gone'}));
    // The transport turns TikTok's code 40002 ("Identity does not exist") into PLATFORM_ERROR before any rule of ours runs.
    assertRefused(gone, 'PLATFORM_ERROR', {writes: () => f.writes.length});
    assert.equal(gone.error.details.provider_code, 40002);
    // get-info-about-an-identity (read 2026-12-06): available_status is "only valid for TT_USER and BC_AUTH_TT", so a custom identity whose read names
    // another status is accepted: TikTok decides.
    const off = await f.prepare(custom({}, {identity_id: 'custom-off'}));
    assert.equal(off.success, true, JSON.stringify(off.error ?? '').slice(0, 400));
    // A Spark identity named as CUSTOMIZED_USER is no custom identity: the read finds none of that type.
    const wrongType = await f.prepare(custom({}, {identity_id: 'tt-1'}));
    assertRefused(wrongType, 'PLATFORM_ERROR', {writes: () => f.writes.length});
    assert.equal(wrongType.error.details.provider_code, 40002);
  }));

// ---------------------------------------------------------------------------------------------------------------------------
// A6: the standard list of calls to action.
// ---------------------------------------------------------------------------------------------------------------------------
test('a custom identity ad takes 1 to 3 distinct standard calls to action; the review shows them and the read-back compares them', async () =>
  withFixture(async f => {
    const list = [{call_to_action: 'LEARN_MORE'}, {call_to_action: 'SHOP_NOW'}];
    const p = await f.prepared(custom({call_to_action_list: list}));
    assert.deepEqual(p.data.creative_impact.call_to_action_list, ['LEARN_MORE', 'SHOP_NOW']);
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.deepEqual(f.writes[0].call_to_action_list, list);
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
  }));

test('the shape of call_to_action_list is refused with its own field, and a Spark Ad refuses the list as it always did', async () =>
  withFixture(async f => {
    const cases = {
      'empty': [],
      'four calls to action (the page: at most 3)': ['A_ONE', 'B_TWO', 'C_THREE', 'D_FOUR'].map(call_to_action => ({
        call_to_action,
      })),
      'the same call to action twice': [{call_to_action: 'LEARN_MORE'}, {call_to_action: 'LEARN_MORE'}],
      'a lower case value': [{call_to_action: 'learn more'}],
      'another key': [{call_to_action: 'LEARN_MORE', url: 'https://example.test/'}],
      'a string': ['LEARN_MORE'],
    };
    for (const [name, list] of Object.entries(cases)) {
      const r = await f.prepare(custom({call_to_action_list: list}));
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
      assert.ok(hasField(r, 'call_to_action_list'), name + ': ' + fieldsOf(r).join(', '));
    }
    // A Spark Ad uses the dynamic CTA of its portfolio (ad_configuration.call_to_action_id).
    const spark = await f.prepare(ad([post('9001')], {call_to_action_list: [{call_to_action: 'LEARN_MORE'}]}));
    assertRefused(spark, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(spark.error.details.field, 'call_to_action_list');
    assert.equal(f.requests.length, 0);
  }));

// ---------------------------------------------------------------------------------------------------------------------------
// E12: edits of a non-Spark ad.
// ---------------------------------------------------------------------------------------------------------------------------
test('an ad under a custom identity is edited: its ad texts, its calls to action and a new upload that names no identity, each read back', async () =>
  withFixture(async f => {
    const payload = {
      smart_plus_ad_id: '5150',
      ad_text_list: texts('Spring sale', 'Free delivery'),
      call_to_action_list: [{call_to_action: 'SHOP_NOW'}],
      creative_list: [plain('v-2', 'img-4')],
    };
    const p = await f.prepared(payload, EDIT);
    assert.deepEqual(p.data.creative_impact.call_to_action_list, ['SHOP_NOW']);
    assert.equal(p.data.creative_impact.custom_identity.held, true);
    const x = await f.execute(p.data.review_id);
    assert.equal(x.success, true, JSON.stringify(x.error ?? x).slice(0, 600));
    assert.deepEqual(f.writes[0].creative_list, payload.creative_list);
    assert.deepEqual(f.ads[5150].call_to_action_list, [{call_to_action: 'SHOP_NOW'}]);
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
  }));

test('an edit of a custom identity ad refuses an identity in a creative, a profile choice that differs from the read, and the post of a Spark Ad', async () =>
  withFixture(async f => {
    const cases = {
      'an identity in a creative': [
        {creative_list: [{creative_info: {...plain().creative_info, identity_type: 'TT_USER', identity_id: 'tt-1'}}]},
        'creative_list[0].creative_info.identity_type',
      ],
      'a profile choice': [{ad_configuration_patch: {dark_post_status: 'OFF'}}, 'ad_configuration.dark_post_status'],
    };
    for (const [name, [extra, field]] of Object.entries(cases)) {
      const r = await f.prepare({smart_plus_ad_id: '5150', ...extra}, EDIT);
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
      assert.ok(hasField(r, field), name + ': ' + fieldsOf(r).join(', '));
    }
    // The ad is a non-Spark ad: a Spark Ad creative of a post is another kind of ad.
    const spark = await f.prepare({smart_plus_ad_id: '5150', creative_list: [post('9001')]}, EDIT);
    assertRefused(spark, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
  }));

test('an edit of a Spark Ad refuses call_to_action_list, and a creative of it that names no identity', async () =>
  withFixture(async f => {
    const cta = await f.prepare(
      {smart_plus_ad_id: '5100', call_to_action_list: [{call_to_action: 'LEARN_MORE'}]},
      EDIT,
    );
    assertRefused(cta, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(cta.error.details.field, 'call_to_action_list');
    const bare = await f.prepare({smart_plus_ad_id: '5110', creative_list: [plain('v-3', 'img-5')]}, EDIT);
    assertRefused(bare, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.ok(hasField(bare, 'creative_list[0].creative_info.identity_type'), fieldsOf(bare).join(', '));
    // The same edit with the identity of the Spark upload is the edit it was before this package.
    const named = await f.prepare(
      {smart_plus_ad_id: '5110', creative_list: [video('v-3', 'img-5'), video('v-1', 'img-1')]},
      EDIT,
    );
    assert.equal(named.success, true, JSON.stringify(named.error ?? '').slice(0, 400));
  }));

// A kept negative test (S1-3): the Spark rule is the old first refusal of an untouched path. The classic ad create keeps its own refusal of a custom
// identity on the TikTok placement (tests/tiktok-manual-ad-identities.test.mjs).
test('a Spark Ad in an ad group without the TikTok placement is still refused with the old sentence, and one in a TikTok group is not', async () =>
  withFixture(async f => {
    const r = await f.prepare(ad([post('9001')], {adgroup_id: '302'}));
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(r.error.details.field, 'adgroup_id');
    // The old sentence, byte for byte; the review appends the field name after it.
    assert.equal(
      r.error.message,
      'Ad group 302 excludes the TikTok placement; the Spark Ads in this contract deliver on TikTok: adgroup_id.',
    );
    assert.equal((await f.prepare(ad([post('9001')], {adgroup_id: '303'}))).success, true);
  }));

// S2-1: the placement sentence is shown only where the ad group's row proved it, and an edit makes no placement claim.
test('a custom ad in a selected-placement group that lists no placements is prepared, and its note makes no placement claim', async () =>
  withFixture(async f => {
    f.groups[305] = {...f.groups[302], adgroup_id: '305'};
    delete f.groups[305].placements;
    const p = await f.prepared(custom({adgroup_id: '305'}));
    assert.doesNotMatch(p.data.creative_impact.custom_identity.note, /TikTok placement/);
    // Proven off TikTok (302 lists Pangle only): the sentence is shown.
    const proven = await f.prepared(custom({adgroup_id: '302', ad_name: 'Proven'}));
    assert.match(proven.data.creative_impact.custom_identity.note, /does not deliver on the TikTok placement/);
  }));

test('an edit of a custom ad that restates the whole ad_configuration keeps the identity and makes no placement claim; an identity change is refused', async () =>
  withFixture(async f => {
    const p = await f.prepared({smart_plus_ad_id: '5150', ad_configuration: {creative_auto_add_toggle: false}}, EDIT);
    assert.doesNotMatch(JSON.stringify(p.data.creative_impact.custom_identity), /TikTok placement/);
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.equal(f.writes[0].ad_configuration.identity_type, 'CUSTOMIZED_USER');
    assert.equal(f.writes[0].ad_configuration.identity_id, 'custom-1');
    const change = await f.prepare({smart_plus_ad_id: '5150', ad_configuration: {identity_id: 'custom-2'}}, EDIT);
    assertRefused(change, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length - 1});
    assert.ok(hasField(change, 'ad_configuration.identity_id'), fieldsOf(change).join(', '));
  }));

// S2-5: the first refusals of untouched paths keep their sentences and fields.
test('a Spark edit that names aigc_disclosure_type, or a creative with no identity, is refused as before', async () =>
  withFixture(async f => {
    const aigc = await f.prepare(
      {smart_plus_ad_id: '5110', creative_list: [video('v-1', 'img-1', {aigc_disclosure_type: 'SELF_DISCLOSURE'})]},
      EDIT,
    );
    assertRefused(aigc, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(aigc.error.details.field, 'creative_list[0].creative_info.aigc_disclosure_type');
    assert.equal(
      aigc.error.message,
      '"aigc_disclosure_type" is outside Spark Ads from posts and uploads: a post takes tiktok_item_id, a video takes video_info and image_info, a carousel takes image_info, music_info and material_name; a custom identity (CUSTOMIZED_USER) goes in ad_configuration, and its creatives name no identity: creative_list[0].creative_info.aigc_disclosure_type.',
    );
    const bare = await f.prepare({smart_plus_ad_id: '5110', creative_list: [plain('v-3', 'img-5')]}, EDIT);
    assertRefused(bare, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(
      bare.error.message,
      'identity_type must be TT_USER or BC_AUTH_TT for an upload (Spark Ads Push); a custom identity (CUSTOMIZED_USER) goes in ad_configuration and its creatives name no identity, and an authorization-code identity names an existing post: creative_list[0].creative_info.identity_type.',
    );
  }));

// A wrong value of a qualified key is a plain value error: no "qualifies no change", no impossible kind, no not_qualified alternative.
test('a wrong tracking partner or URL is a plain value error; a truly unqualified key keeps its refusal', () => {
  const held = {tracking_info: {viewability_postbid_partner: 'UNSET'}};
  const partner = changedKeyViolations(held, {
    tracking_info: {viewability_postbid_partner: 'INTEGRAL_AD_SCIENCE'},
  });
  assert.equal(partner.length, 1);
  assert.equal(partner[0].field, 'ad_configuration.tracking_info.viewability_postbid_partner');
  assert.match(partner[0].message, /DOUBLE_VERIFY, IAS, ZEFR or UNSET/);
  const url = changedKeyViolations(held, {tracking_info: {click_tracking_url: 'not a url'}});
  assert.match(url[0].message, /absolute URL without credentials/);
  for (const v of [...partner, ...url]) {
    assert.doesNotMatch(v.message, /qualifies no change/);
    assert.notEqual(v.kind, 'impossible');
    assert.equal(v.alternatives, undefined);
  }
  assert.deepEqual(changedKeyViolations(held, {tracking_info: {viewability_postbid_partner: 'IAS'}}), []);
  // Catalog ads are qualified (r25-smartplus-catalog-3a): the toggle on an ad without a catalog says what it needs, not that catalogs are unqualified.
  const toggle = changedKeyViolations({}, {catalog_creative_toggle: true});
  assert.match(toggle[0].message, /need a catalog ad group/);
  assert.doesNotMatch(toggle[0].message, /catalogs are not qualified/);
  const other = changedKeyViolations({}, {ad_name_unlisted: 'x'});
  assert.equal(other[0].kind, 'impossible');
  assert.equal(other[0].alternatives[0].kind, 'not_qualified');
  assert.match(other[0].message, /qualifies no change/);
});

// The live finding: CUSTOMIZED_USER put in creative_info was told "custom identities are not qualified", which stopped being true.
test('CUSTOMIZED_USER in a creative points to ad_configuration, at the create and at the edit, for an upload and for a post', async () =>
  withFixture(async f => {
    const upload = {
      creative_info: {...plain().creative_info, identity_type: 'CUSTOMIZED_USER', identity_id: 'custom-1'},
    };
    const postCi = {
      creative_info: {
        ad_format: 'SINGLE_VIDEO',
        tiktok_item_id: '9001',
        identity_type: 'CUSTOMIZED_USER',
        identity_id: 'x',
      },
    };
    for (const [r, kind] of [
      [await f.prepare(ad([upload])), 'upload'],
      [await f.prepare(ad([postCi])), 'post'],
      [await f.prepare({smart_plus_ad_id: '5110', creative_list: [upload]}, EDIT), 'upload'],
      [await f.prepare({smart_plus_ad_id: '5110', creative_list: [postCi]}, EDIT), 'post'],
    ]) {
      const text = JSON.stringify(r.error);
      assert.doesNotMatch(text, /custom identities are not qualified/, kind);
      assert.match(text, /a custom identity \(CUSTOMIZED_USER\) goes in ad_configuration/, kind + text.slice(0, 400));
      if (kind === 'post') assert.match(text, /made of uploads, never an existing post/, text.slice(0, 400));
      else assert.match(text, /its creatives name no identity/, text.slice(0, 400));
    }
  }));

test('an end card request that names an absent card keeps its sentence and key, and an absent add-on card says add-on', async () =>
  withFixture(async f => {
    const end = await f.prepare(ad([post('9001')], {end_card_list: [{end_card_id: '8899'}]}));
    assertRefused(end, 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length});
    assert.equal(end.error.message, 'End card 8899 is not in the selected advertiser’s account.');
    assert.deepEqual(end.error.details.end_card_ids, ['8899']);
    const addOn = await f.prepare(ad([post('9001')], {interactive_add_on_list: [{card_id: '8899'}]}));
    assertRefused(addOn, 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length});
    assert.match(addOn.error.message, /^Add-on card 8899 is not in/);
  }));
