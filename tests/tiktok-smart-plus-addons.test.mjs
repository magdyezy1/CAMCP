import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {pushFixture, ad, post, texts, endCards} from './fixtures/tiktok-smart-plus-push.mjs';

/**
 * Add-ons of an Upgraded Smart+ ad (package r25-m4b-smartcreative; matrix A10 except end cards). API for Business v1.3, read 2026-12-06: "Create an
 * Upgraded Smart+ Ad" and "Update an Upgraded Smart+ Ad" take `interactive_add_on_list` (one `{card_id}`, "Size range: 0-1"; TikTok ignores it
 * when end_card_list is also sent), `playable_list` (1 to 5 `{playable_url}`, an allowlist-only feature, valid for app promotion and Growth Max
 * ad groups), `disclaimer` (`disclaimer_type` TEXT_ONLY or TEXT_LINK, `disclaimer_text.text`, `disclaimer_clickable_texts`; valid where the ad
 * group includes the TikTok placement, and once added it cannot be removed or change type) and `ad_configuration.auto_disclaimer_types` (EMISSION or
 * DISCOUNT, with catalog creatives). The card is read from "Get portfolios or end cards within an ad account", as an end card is. The synthetic
 * advertiser is tests/fixtures/tiktok-smart-plus-push.mjs: 8890 is a Display Card portfolio (an add-on card), 8801 an end card, 8899 another
 * advertiser's. Ad group 306 is an app install group (a playable is prepared and sent there); here also the shape, the refusal on a website
 * group and the review's allowlist sentence. Whether TikTok serves the playable is the live check LV-43.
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
const listReads = f => f.queries.filter(q => q.path === '/v1.3/creative/portfolio/list/');
const spark = (extra = {}) => ad([post('9001')], extra);

// ---------------------------------------------------------------------------------------------------------------------------
// interactive_add_on_list
// ---------------------------------------------------------------------------------------------------------------------------
test('an add-on card the advertiser holds is read from the portfolio list, reviewed, created as sent and verified', async () =>
  withFixture(async f => {
    const payload = spark({interactive_add_on_list: [{card_id: '8890'}]});
    const p = await f.prepared(payload);
    const reads = listReads(f);
    assert.equal(reads.length, 1);
    assert.deepEqual(JSON.parse(new URLSearchParams(reads[0].search).get('filtering')).creative_portfolio_ids, [
      '8890',
    ]);
    assert.deepEqual(p.data.creative_impact.interactive_add_ons, {card_ids: ['8890']});
    const x = await f.execute(p.data.review_id);
    assert.equal(x.success, true, JSON.stringify(x.error ?? x).slice(0, 600));
    assert.deepEqual(f.writes, [payload]);
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
  }));

test('an add-on card that is not the advertiser’s is refused as a state mismatch, and an end card cannot be an add-on', async () =>
  withFixture(async f => {
    // 8899 is another advertiser's portfolio: the list of this advertiser does not return it.
    const stray = await f.prepare(spark({interactive_add_on_list: [{card_id: '8899'}]}));
    assertRefused(stray, 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length});
    assert.match(stray.error.message, /8899/);
    // 8801 is an end card: it has its own field.
    const end = await f.prepare(spark({interactive_add_on_list: [{card_id: '8801'}]}));
    assertRefused(end, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(end.error.details.field, 'interactive_add_on_list');
    assert.match(end.error.message, /end_card_list/);
  }));

test('the shape of interactive_add_on_list: one {card_id}, a numeric ID, and never beside end_card_list, refused before any request', async () =>
  withFixture(async f => {
    const cases = {
      'two cards': {interactive_add_on_list: [{card_id: '8890'}, {card_id: '8891'}]},
      'an empty list': {interactive_add_on_list: []},
      'a string card': {interactive_add_on_list: ['8890']},
      'another key': {interactive_add_on_list: [{card_id: '8890', type: 'CARD'}]},
      'an ID that is no number': {interactive_add_on_list: [{card_id: 'card'}]},
      'beside end cards (TikTok ignores the add-on)': {
        interactive_add_on_list: [{card_id: '8890'}],
        end_card_list: endCards('8801'),
      },
    };
    for (const [name, extra] of Object.entries(cases)) {
      const r = await f.prepare(spark(extra));
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
      assert.ok(hasField(r, 'interactive_add_on_list'), name + ': ' + fieldsOf(r).join(', '));
    }
    assert.equal(f.requests.length, 0);
  }));

// ---------------------------------------------------------------------------------------------------------------------------
// playable_list
// ---------------------------------------------------------------------------------------------------------------------------
test('the shape of playable_list: 1 to 5 distinct https links, refused before any request', async () =>
  withFixture(async f => {
    const link = n => ({playable_url: 'https://play.example.test/p' + n + '.html'});
    const cases = {
      'an empty list': [],
      'six playables (the page: at most 5)': [1, 2, 3, 4, 5, 6].map(link),
      'the same playable twice': [link(1), link(1)],
      // The pages set no scheme rule for playable_url (S2-3): a link needs a host and no spaces or credentials.
      'text that is no link': [{playable_url: 'play it'}],
      'a link with credentials': [{playable_url: 'https://user:pass@play.example.test/p.html'}],
      'a string': ['https://play.example.test/p.html'],
      'another key': [{playable_url: 'https://play.example.test/p.html', name: 'x'}],
    };
    for (const [name, list] of Object.entries(cases)) {
      const r = await f.prepare(spark({playable_list: list}));
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
      assert.ok(hasField(r, 'playable_list'), name + ': ' + fieldsOf(r).join(', '));
    }
    assert.equal(f.requests.length, 0);
  }));

test('a playable on a website ad group is refused from the ad group read: the page limits it to app promotion and Growth Max', async () =>
  withFixture(async f => {
    const r = await f.prepare(spark({playable_list: [{playable_url: 'https://play.example.test/p.html'}]}));
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(r.error.details.field, 'playable_list');
    assert.match(r.error.message, /app promotion/);
  }));

test('a playable on an APP_INSTALL ad group is prepared, with playable_url in the request it sends', async () =>
  withFixture(async f => {
    // The WEB-group refusal is pinned just above (field playable_list, "app promotion").
    // playable_list is allowlist-only: AMCP never refuses it locally, the review says so first, and TikTok's 40118 decides.
    const payload = spark({adgroup_id: '306', playable_list: [{playable_url: 'https://play.example.test/p.html'}]});
    const denied = await f.prepared(payload);
    assert.match(denied.data.creative_impact.playables.allowlist, /40118/);
    const refused = await f.execute(denied.data.review_id);
    assertRefused(refused, 'PROVIDER_ACCESS_DENIED');
    assert.equal(refused.error.details.provider_code, 40118);
    assert.match(refused.error.details.allowlist, /playable_list/);
    assert.equal(f.writes.length, 1);
    assert.equal(Object.keys(f.ads).filter(id => f.ads[id].ad_name === 'Push sale').length, 0, 'nothing was created');
    // An allowlisted advertiser creates it.
    f.behaviour.extrasAllowlisted = true;
    const p = await f.prepared({...payload, ad_name: 'Allowlisted'});
    assert.deepEqual(p.data.creative_impact.playables?.playable_urls, ['https://play.example.test/p.html']);
    const x = await f.execute(p.data.review_id);
    assert.equal(x.success, true, JSON.stringify(x.error ?? x).slice(0, 600));
    assert.deepEqual(f.writes[1].playable_list, [{playable_url: 'https://play.example.test/p.html'}]);
  }));

// ---------------------------------------------------------------------------------------------------------------------------
// disclaimer
// ---------------------------------------------------------------------------------------------------------------------------
const textOnly = (text = 'Terms apply. See the offer page.') => ({
  disclaimer_type: 'TEXT_ONLY',
  disclaimer_text: {text},
});
const textLink = (url = 'https://shop.example.test/terms?id=1&x-signature=abc123secret') => ({
  disclaimer_type: 'TEXT_LINK',
  disclaimer_text: {text: 'Terms apply, see '},
  disclaimer_clickable_texts: [{text: 'the terms', url}],
});

test('a disclaimer is shown in the review with the signing value of its link hidden, created as sent, and verified', async () =>
  withFixture(async f => {
    const payload = spark({disclaimer: textLink()});
    const p = await f.prepared(payload);
    const shown = p.data.creative_impact.disclaimer;
    assert.equal(shown.disclaimer_type, 'TEXT_LINK');
    assert.equal(shown.clickable_texts[0].text, 'the terms');
    // The request the review holds is what is sent, link included; the impact the person reads shows the link without its signing value.
    assert.ok(
      !JSON.stringify(p.data.creative_impact).includes('abc123secret'),
      'the signing value is not in the impact',
    );
    assert.match(shown.note, /cannot be removed/);
    const x = await f.execute(p.data.review_id);
    assert.equal(x.success, true, JSON.stringify(x.error ?? x).slice(0, 600));
    assert.deepEqual(f.writes[0].disclaimer, payload.disclaimer, 'the link is sent as it was given');
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
  }));

test('the shape of a disclaimer: its type, its text of at most 90 characters, its clickable texts and https links, refused before any request', async () =>
  withFixture(async f => {
    const cases = {
      'no type': [{disclaimer_text: {text: 'Terms apply.'}}, 'disclaimer.disclaimer_type'],
      'an unknown type': [{...textOnly(), disclaimer_type: 'TEXT_AND_VIDEO'}, 'disclaimer.disclaimer_type'],
      'TEXT_ONLY with no text': [{disclaimer_type: 'TEXT_ONLY'}, 'disclaimer.disclaimer_text'],
      'a blank text': [textOnly('   '), 'disclaimer.disclaimer_text'],
      'a text of 91 characters': [textOnly('x'.repeat(91)), 'disclaimer.disclaimer_text'],
      'TEXT_LINK with no clickable text': [
        {disclaimer_type: 'TEXT_LINK', disclaimer_text: {text: 'Terms apply'}},
        'disclaimer.disclaimer_clickable_texts',
      ],
      'a link that is no URL': [textLink('terms of the offer'), 'disclaimer.disclaimer_clickable_texts'],
      'four clickable texts': [
        {
          ...textLink(),
          disclaimer_clickable_texts: [1, 2, 3, 4].map(n => ({text: 't' + n, url: 'https://shop.example.test/' + n})),
        },
        'disclaimer.disclaimer_clickable_texts',
      ],
      'another key': [{...textOnly(), extra: 1}, 'disclaimer'],
    };
    for (const [name, [disclaimer, field]] of Object.entries(cases)) {
      const r = await f.prepare(spark({disclaimer}));
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
      assert.ok(hasField(r, field), name + ': ' + fieldsOf(r).join(', '));
    }
    assert.equal(f.requests.length, 0);
  }));

test('a disclaimer is refused where the ad group leaves out the TikTok placement, and accepted on automatic placement', async () =>
  withFixture(async f => {
    // 302 delivers on Pangle only (a Spark Ad is refused there before the disclaimer is judged, so the ad is under a custom identity).
    // 300 is automatic placement (which includes TikTok), 303 chose TikTok.
    const under = ad(
      [{creative_info: {ad_format: 'SINGLE_VIDEO', video_info: {video_id: 'v-1'}, image_info: [{web_uri: 'img-1'}]}}],
      {adgroup_id: '302', ad_text_list: texts('Spring sale'), disclaimer: textOnly()},
      {identity_type: 'CUSTOMIZED_USER', identity_id: 'custom-1'},
    );
    delete under.ad_configuration.call_to_action_id;
    const out = await f.prepare(under);
    assertRefused(out, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(out.error.details.field, 'disclaimer');
    assert.match(out.error.message, /TikTok placement/);
    for (const group of ['300', '303'])
      assert.equal((await f.prepare(spark({adgroup_id: group, disclaimer: textOnly()}))).success, true, group);
  }));

// update-an-upgraded-smart-ad (read 2026-12-06): "You can only add a new disclaimer to an ad that does not already have one, or update the text (and url,
// if applicable) of an existing disclaimer", and "nor can you change its disclaimer_type".
test('a disclaimer is added to an ad that holds none, including one whose read names a disclaimer with no usable type', async () =>
  withFixture(async f => {
    // Not empty: an untyped but non-empty read made the old rule refuse the add (S1-2).
    f.ads[5100].disclaimer = {disclaimer_type: 'NONE'};
    const p = await f.prepared({smart_plus_ad_id: '5100', disclaimer: textOnly()}, EDIT);
    assert.equal(p.data.creative_impact.disclaimer.disclaimer_type, 'TEXT_ONLY');
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.deepEqual(f.ads[5100].disclaimer, textOnly());
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
  }));

test('the text of a disclaimer the ad holds is updated at its own type, sent once and read back', async () =>
  withFixture(async f => {
    f.ads[5100].disclaimer = textOnly();
    const next = textOnly('Terms apply. See the new offer page.');
    const p = await f.prepared({smart_plus_ad_id: '5100', disclaimer: next}, EDIT);
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.ads[5100].disclaimer, next);
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
  }));

test('a change of the type of a disclaimer the ad holds is refused with its own field and nothing sent', async () =>
  withFixture(async f => {
    f.ads[5100].disclaimer = textOnly();
    const r = await f.prepare({smart_plus_ad_id: '5100', disclaimer: textLink()}, EDIT);
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(r.error.details.field, 'disclaimer.disclaimer_type');
    assert.match(r.error.message, /does not change its disclaimer_type/);
    // Removal is no request: a null disclaimer is refused by shape with the page's sentence.
    const e = await f.prepare({smart_plus_ad_id: '5100', disclaimer: null}, EDIT);
    assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.match(e.error.message, /cannot be removed/);
  }));

// S2-3: the limits are TikTok's characters (not doubled for CJK), and the pages set no https rule for a disclaimer link.
test('a disclaimer of 50 CJK characters and one with an http link are accepted', async () =>
  withFixture(async f => {
    assert.equal((await f.prepare(spark({disclaimer: textOnly('条'.repeat(50))}))).success, true);
    assert.equal((await f.prepare(spark({disclaimer: textLink('http://shop.example.test/terms')}))).success, true);
    // 90 characters is the limit, counted once each; the refusal sentence makes no double-count claim.
    assert.equal((await f.prepare(spark({disclaimer: textOnly('条'.repeat(90))}))).success, true);
    const over = await f.prepare(spark({disclaimer: textOnly('条'.repeat(91))}));
    assertRefused(over, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(
      over.error.message,
      'disclaimer_text is {text}: a nonblank text of at most 90 characters: disclaimer.disclaimer_text.',
    );
  }));

test('an add-on card is edited into an ad, read in the same portfolio list and read back', async () =>
  withFixture(async f => {
    const p = await f.prepared({smart_plus_ad_id: '5100', interactive_add_on_list: [{card_id: '8890'}]}, EDIT);
    assert.deepEqual(p.data.creative_impact.interactive_add_ons, {card_ids: ['8890']});
    assert.equal(listReads(f).length, 1);
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.deepEqual(f.ads[5100].interactive_add_on_list, [{card_id: '8890'}]);
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
    // A card the advertiser does not hold is a state mismatch of the edit as of the create.
    const stray = await f.prepare({smart_plus_ad_id: '5100', interactive_add_on_list: [{card_id: '8899'}]}, EDIT);
    assertRefused(stray, 'STATE_TARGET_MISMATCH', {writes: () => f.writes.length - 1});
  }));

// ---------------------------------------------------------------------------------------------------------------------------
// auto_disclaimer_types
// ---------------------------------------------------------------------------------------------------------------------------
test('auto_disclaimer_types goes with catalog creatives only: one of EMISSION and DISCOUNT, and refused on an ad that has none', async () =>
  withFixture(async f => {
    for (const types of [['EMISSION'], ['DISCOUNT']]) {
      const plain = spark({});
      plain.ad_configuration.auto_disclaimer_types = types;
      const out = await f.prepare(plain);
      assertRefused(out, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
      assert.ok(hasField(out, 'ad_configuration.auto_disclaimer_types'), fieldsOf(out).join(', '));
    }
    const bad = spark({});
    bad.ad_configuration.auto_disclaimer_types = ['EMISSION', 'DISCOUNT'];
    const two = await f.prepare(bad);
    assertRefused(two, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.ok(hasField(two, 'ad_configuration.auto_disclaimer_types'), fieldsOf(two).join(', '));
  }));

test('the ad texts of a Spark Ad stay outside the contract beside the add-ons', async () =>
  withFixture(async f => {
    const r = await f.prepare(spark({ad_text_list: texts('Sale'), interactive_add_on_list: [{card_id: '8890'}]}));
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(r.error.details.field, 'ad_text_list');
  }));
