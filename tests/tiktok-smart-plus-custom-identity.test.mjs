import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {pushFixture, ad, post, video, texts} from './fixtures/tiktok-smart-plus-push.mjs';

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
  const a = ad([plain()], {adgroup_id: '302', ad_text_list: texts('Spring sale'), ...extra}, {
    identity_type: 'CUSTOMIZED_USER',
    identity_id: 'custom-1',
    ...configuration,
  });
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
    assert.equal(f.writes[0].ad_configuration.dark_post_status, undefined, 'a custom identity ad is sent no profile choice');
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
    assertRefused(x, ['INVALID_TIKTOK_SMART_PLUS_AD', 'STATE_CHANGED'], {writes: () => f.writes.length});
  }));

test('the shape of a custom identity ad: its own rules are refused with their own fields, before any request', async () =>
  withFixture(async f => {
    const cases = {
      'no identity ID': [custom({}, {identity_id: undefined}), 'ad_configuration.identity_id'],
      'an identity ID that is no ID': [custom({}, {identity_id: 'a b'}), 'ad_configuration.identity_id'],
      'a Business Center ID': [custom({}, {identity_authorized_bc_id: '7000'}), 'ad_configuration.identity_authorized_bc_id'],
      'a profile choice': [custom({}, {dark_post_status: 'ON'}), 'ad_configuration.dark_post_status'],
      'no ad texts': [custom({ad_text_list: undefined}), 'ad_text_list'],
      'six ad texts (the page: at most 5)': [custom({ad_text_list: texts('a', 'b', 'c', 'd', 'e', 'f')}), 'ad_text_list'],
      'an existing post': [
        custom({creative_list: [post('9001', 'SINGLE_VIDEO', {identity_type: undefined, identity_id: undefined})]}),
        'creative_list[0].creative_info.tiktok_item_id',
      ],
      'an identity in a creative': [
        custom({
          creative_list: [
            {creative_info: {...plain().creative_info, identity_type: 'TT_USER', identity_id: 'tt-1'}},
          ],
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

test('a custom identity the advertiser does not have or that is not available is refused from the identity read, with nothing written', async () =>
  withFixture(async f => {
    const gone = await f.prepare(custom({}, {identity_id: 'custom-gone'}));
    assertRefused(gone, ['STATE_TARGET_MISMATCH', 'STATE_READ_FAILED'], {writes: () => f.writes.length});
    const off = await f.prepare(custom({}, {identity_id: 'custom-off'}));
    assertRefused(off, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.match(off.error.message, /not available/);
    // A Spark identity named as CUSTOMIZED_USER is no custom identity: the read finds none of that type.
    const wrongType = await f.prepare(custom({}, {identity_id: 'tt-1'}));
    assertRefused(wrongType, ['STATE_TARGET_MISMATCH', 'STATE_READ_FAILED'], {writes: () => f.writes.length});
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
      'four calls to action (the page: at most 3)': ['A_ONE', 'B_TWO', 'C_THREE', 'D_FOUR'].map(call_to_action => ({call_to_action})),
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
      'a profile choice': [
        {ad_configuration_patch: {dark_post_status: 'OFF'}},
        'ad_configuration.dark_post_status',
      ],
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
    const cta = await f.prepare({smart_plus_ad_id: '5100', call_to_action_list: [{call_to_action: 'LEARN_MORE'}]}, EDIT);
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

// The classic ad create keeps its own refusal of a custom identity on the TikTok placement (tests/tiktok-manual-ad-identities.test.mjs).
test('a Spark Ad is unaffected by the custom identity rule, in the ad groups that rule refuses a custom identity ad in', async () =>
  withFixture(async f => {
    assert.equal((await f.prepare(ad([post('9001')], {adgroup_id: '302'}))).success, true);
    assert.equal((await f.prepare(ad([post('9001')], {adgroup_id: '303'}))).success, true);
  }));
