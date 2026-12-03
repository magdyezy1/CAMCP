import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {editsFixture, config, post} from './fixtures/tiktok-smart-plus-edits.mjs';
import {
  configurationShape,
  leftOut,
  omittedViolations,
  restateConfiguration,
  unreadKeyViolation,
} from '../dist/src/tiktok-smart-plus-restate.js';
import {tiktokBindToPlan, tiktokSmartPlusRequestId} from '../dist/src/tiktok-smart-plus-recipe.js';

/**
 * r25-restate-verbatim (owner 2026-12-02: "do not fix just the issue, everything needs to be fixed"; 2026-12-03: three live Noir Cinema Smart+ Traffic ads
 * whose pixel AMCP refused as "impossible" because it restated neither product_info_enabled nor product_set_id).
 *   1. a whole-block write sends every setting the live read returned, at its read value, under the caller's keys (TikTok "Update an Upgraded Smart+ Ad",
 *      read 2026-12-03: 24 keys of ad_configuration, product_info replaced in full), and shows each as unchanged;
 *   2. a setting the read does not return is left out, never guessed (finding 4); a setting the page does not list refuses, naming it;
 *   3. an explicit plan step gets its request_id where the plan is saved (finding 3).
 * The other providers' rows are in tests/snapchat-*.test.*, tests/criteo-*.test.mjs and tests/tiktok-ad-update-native.test.mjs. Synthetic IDs only.
 */
const info = {
  product_titles: ['Noir Cinema'],
  selling_points: ['Free shipping', 'Ships today'],
  product_image_list: [{web_uri: 'img-1'}, {web_uri: 'img-2'}],
};
/** A Traffic ad as TikTok returned the owner's: product information on, a product set, no automatic switches in the read, a CLICK ad group with no pixel. */
const noir = f => {
  const ac = f.ads[5100].ad_configuration;
  delete ac.creative_auto_add_toggle;
  delete ac.creative_auto_enhancement_strategy_list;
  Object.assign(ac, {
    product_info_enabled: 'NON_CATALOG',
    product_specific_type: 'PRODUCT_SET',
    product_set_id: '777',
    product_info: structuredClone(info),
  });
  return ac;
};
const pixelOnly = {smart_plus_ad_id: '5100', ad_configuration: {tracking_info: {tracking_pixel_id: '7001'}}};
const read = () => ({
  call_to_action_id: '700',
  creative_auto_add_toggle: false,
  creative_auto_enhancement_strategy_list: ['VIDEO_QUALITY', null],
  product_info_enabled: 'NON_CATALOG',
  product_set_id: '777',
  product_info: structuredClone(info),
  utm_params: [{key: 'utm_source', value: 'tiktok'}],
  tracking_info: {brand_safety_postbid_partner: 'UNSET', tracking_pixel_id: '0', impression_tracking_url: ''},
  catalog_creative_toggle: false,
});
const ctx = {ad: '5100', push: false};

// ---- the rule itself ----------------------------------------------------------------------------------------------------------------------------

test('restating copies every listed key the read returns, verbatim, under the caller’s keys, and lets go what reads as not set', () => {
  const {config: made, violations} = restateConfiguration(read(), {creative_auto_add_toggle: true}, ctx);
  assert.deepEqual(violations, []);
  assert.deepEqual(made, {
    call_to_action_id: '700',
    creative_auto_add_toggle: true,
    // The null padding of a UI-made ad's list is no value.
    creative_auto_enhancement_strategy_list: ['VIDEO_QUALITY'],
    product_info_enabled: 'NON_CATALOG',
    product_set_id: '777',
    product_info: info,
    utm_params: [{key: 'utm_source', value: 'tiktok'}],
    // An empty URL is not set; a catalog toggle that reads false is TikTok's default and valid only with a catalog campaign.
    tracking_info: {brand_safety_postbid_partner: 'UNSET', tracking_pixel_id: '0'},
  });
  // The caller's tracking_info is merged key by key: the pixel it names, the other tracking settings of the ad.
  const named = restateConfiguration(read(), {tracking_info: {tracking_pixel_id: '7001'}}, ctx).config;
  assert.deepEqual(named.tracking_info, {brand_safety_postbid_partner: 'UNSET', tracking_pixel_id: '7001'});
  // product_info is replaced in full by the update, so AMCP sends the whole of it: the caller's sub-keys are merged over the read's (review S3-2), and a
  // sub-key is cleared by naming it empty.
  const own = restateConfiguration(read(), {product_info: {selling_points: ['Only this']}}, ctx).config;
  assert.deepEqual(own.product_info, {...info, selling_points: ['Only this']});
  const cleared = restateConfiguration(read(), {product_info: {product_titles: []}}, ctx).config;
  assert.deepEqual(cleared.product_info.product_titles, []);
  assert.deepEqual(cleared.product_info.selling_points, info.selling_points);
});

test('a restated configuration restates to itself: the stored plan of a review gives the same request at execution', () => {
  const once = restateConfiguration(read(), {tracking_info: {tracking_pixel_id: '7001'}}, ctx).config,
    twice = restateConfiguration(read(), once, ctx).config;
  assert.deepEqual(twice, once);
});

test('finding 4: a setting the read does not return is left out and named, never guessed; the refusal for the day TikTok replaces names it and says the read does not return it', () => {
  const ui = read();
  delete ui.creative_auto_add_toggle;
  ui.creative_auto_enhancement_strategy_list = [null, null];
  const {config: made} = restateConfiguration(ui, {}, ctx);
  assert.equal(Object.hasOwn(made, 'creative_auto_add_toggle'), false);
  // A list the read returns padded with null is a list that is empty: a value the read gave, not one AMCP made.
  assert.deepEqual(made.creative_auto_enhancement_strategy_list, []);
  const bare = restateConfiguration({call_to_action_id: '700'}, {}, ctx).config;
  assert.deepEqual(leftOut(bare), ['creative_auto_add_toggle', 'creative_auto_enhancement_strategy_list']);
  // TikTok's page says the update is incremental, so a key left out keeps its value: nothing is refused for it ...
  assert.deepEqual(omittedViolations(bare, '5100'), []);
  // ... and if the live check shows otherwise, the same rule refuses, naming each key (the read does not return it).
  const refused = omittedViolations(bare, '5100', false);
  assert.deepEqual(
    refused.map(v => v.field),
    ['ad_configuration.creative_auto_add_toggle', 'ad_configuration.creative_auto_enhancement_strategy_list'],
  );
  assert.match(refused[0].message, /does not return creative_auto_add_toggle/);
  assert.equal(unreadKeyViolation('x', '1').kind, 'fixable');
  // A key the caller sends is the caller's value, and is not left out.
  assert.deepEqual(
    leftOut(restateConfiguration({call_to_action_id: '700'}, {creative_auto_add_toggle: true}, ctx).config),
    ['creative_auto_enhancement_strategy_list'],
  );
});

test('a setting the read returns and the update page does not list is never sent and never blocks the edit while TikTok keeps what an update leaves out; every empty one is let go', () => {
  const rule = {aigc_auto_add_toggle: 'DISABLE_AUTO_ADD'};
  const current = {...read(), auto_add_rule: rule, note: null, label: ''};
  current.tracking_info.some_other = 'x';
  const kept = restateConfiguration(current, {}, ctx);
  // A top-level key is kept raw in `unsent`; a sub-key of tracking_info blocks until the live proof covers keys inside that block (review S3-3).
  assert.deepEqual(
    kept.violations.map(v => v.field),
    ['ad_configuration.tracking_info.some_other'],
  );
  assert.deepEqual(kept.unsent, {auto_add_rule: rule});
  assert.equal(Object.hasOwn(kept.config, 'auto_add_rule'), false);
  assert.equal(Object.hasOwn(kept.config.tracking_info, 'some_other'), false);
  // If the live check shows that TikTok does not keep them, the same read is the refusal naming each key.
  const {config: made, violations, unsent} = restateConfiguration(current, {}, ctx, false);
  assert.deepEqual(unsent, {});
  assert.deepEqual(violations.map(v => v.field).sort(), [
    'ad_configuration.auto_add_rule',
    'ad_configuration.tracking_info.some_other',
  ]);
  for (const v of violations) {
    assert.equal(v.kind, 'impossible');
    assert.ok(v.alternatives.some(a => a.kind === 'api_limit'));
    assert.match(v.message, /lists no such setting/);
  }
  // Nothing of them is in the configuration that would be sent.
  assert.equal(Object.hasOwn(made, 'auto_add_rule'), false);
  assert.equal(Object.hasOwn(made.tracking_info, 'some_other'), false);
  // dark_post_status is valid only for an ad built from uploads: an ad of posts never has it sent, and an ad of uploads keeps its OFF.
  assert.equal(
    Object.hasOwn(restateConfiguration({dark_post_status: 'OFF'}, {}, ctx).config, 'dark_post_status'),
    false,
  );
  assert.equal(
    restateConfiguration({dark_post_status: 'OFF'}, {}, {...ctx, push: true}).config.dark_post_status,
    'OFF',
  );
});

test('the shape of an edit takes every listed key and mode, nothing is required, and a body copied from a read passes', () => {
  assert.deepEqual(configurationShape({}), []);
  // (The null padding of a UI-made ad's list is dropped by the restate, which is what the shape sees; a caller's own list holds no null.)
  assert.deepEqual(configurationShape({...read(), creative_auto_enhancement_strategy_list: ['VIDEO_QUALITY']}), []);
  for (const mode of ['UNSET', 'NON_CATALOG', 'CATALOG'])
    assert.deepEqual(configurationShape({product_info_enabled: mode}), []);
  const fields = ac => configurationShape(ac).map(v => v.field);
  assert.deepEqual(fields({product_info_enabled: 'ON'}), ['ad_configuration.product_info_enabled']);
  assert.deepEqual(fields({surprise: 1}), ['ad_configuration.surprise']);
  assert.deepEqual(fields({tracking_info: {surprise: 1}}), ['ad_configuration.tracking_info.surprise']);
  // The limits of product_info are the page's: 1 title of 40 characters, 10 images, 15 selling points of 25 characters, no emoji.
  assert.deepEqual(fields({product_info: {product_titles: ['a', 'b']}}), [
    'ad_configuration.product_info.product_titles',
  ]);
  assert.deepEqual(fields({product_info: {product_titles: ['x'.repeat(41)]}}), [
    'ad_configuration.product_info.product_titles',
  ]);
  assert.deepEqual(fields({product_info: {selling_points: ['x'.repeat(26)]}}), [
    'ad_configuration.product_info.selling_points',
  ]);
  assert.deepEqual(fields({product_info: {selling_points: ['Fast 🚚']}}), [
    'ad_configuration.product_info.selling_points',
  ]);
  assert.deepEqual(fields({product_info: {product_image_list: Array.from({length: 11}, () => ({web_uri: 'i'}))}}), [
    'ad_configuration.product_info.product_image_list',
  ]);
  assert.deepEqual(fields({product_info: {product_card_type: ['PRODUCT_CARD', 'NOPE']}}), [
    'ad_configuration.product_info.product_card_type',
  ]);
  assert.deepEqual(fields({product_info: {other: 1}}), ['ad_configuration.product_info.other']);
  // A patch is a subset and is named as one.
  assert.deepEqual(
    configurationShape({surprise: 1}, {patch: true}).map(v => v.field),
    ['ad_configuration_patch.surprise'],
  );
});

// ---- the owner's ads: a pixel on a Traffic ad whose configuration holds product information ------------------------------------------------------

test('a pixel on an ad with product information on is prepared, sent with the whole configuration the read holds, and verified, whether TikTok merges or replaces', async () => {
  for (const update of ['merge', 'replace']) {
    const f = editsFixture();
    try {
      f.behaviour.update = update;
      noir(f);
      const before = structuredClone(f.ads[5100].ad_configuration);
      const p = await f.prepared(pixelOnly);
      // The review shows what the request sends: the pixel the caller named, and every other listed setting as the read holds it.
      const sent = p.data.request.body.ad_configuration;
      assert.equal(sent.product_info_enabled, 'NON_CATALOG', update);
      assert.equal(sent.product_set_id, '777');
      assert.equal(sent.product_specific_type, 'PRODUCT_SET');
      assert.deepEqual(sent.product_info, info);
      assert.deepEqual(sent.utm_params, [{key: 'utm_source', value: 'tiktok'}]);
      assert.equal(sent.call_to_action_id, '700');
      assert.deepEqual(sent.tracking_info, {brand_safety_postbid_partner: 'UNSET', tracking_pixel_id: '7001'});
      // Finding 4: the read returns neither automatic switch, so the request sends neither, and the review says so.
      assert.equal(Object.hasOwn(sent, 'creative_auto_add_toggle'), false);
      assert.equal(Object.hasOwn(sent, 'creative_auto_enhancement_strategy_list'), false);
      const impact = p.data.creative_impact;
      assert.deepEqual(impact.not_returned_by_read, [
        'creative_auto_add_toggle',
        'creative_auto_enhancement_strategy_list',
      ]);
      for (const key of ['product_info_enabled', 'product_set_id', 'product_info', 'utm_params', 'call_to_action_id'])
        assert.equal(impact.changes.ad_configuration[key].unchanged, true, key);
      assert.equal(impact.changes.ad_configuration.tracking_info.unchanged, undefined, 'the pixel is the change');
      assert.ok(
        impact.restated_unchanged.includes('product_info') && !impact.restated_unchanged.includes('tracking_info'),
      );
      assert.match(impact.restated_meaning, /at the values its live read returned/);
      assert.equal(f.writes.length, 0, 'preparing sends nothing');
      const x = await f.execute(p.data.review_id);
      assert.equal(x.success, true, JSON.stringify(x).slice(0, 400));
      assert.equal(f.writes.length, 1);
      // What is sent is what the review showed.
      assert.deepEqual(f.writes[0].ad_configuration, sent);
      // And the ad keeps every setting it had, under replacement as under merge.
      const after = f.ads[5100].ad_configuration;
      for (const key of [
        'product_info_enabled',
        'product_set_id',
        'product_specific_type',
        'product_info',
        'utm_params',
      ])
        assert.deepEqual(after[key], before[key], update + ' / ' + key);
      assert.equal(after.tracking_info.tracking_pixel_id, '7001');
      const v = await f.verify(p.data.review_id);
      assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 600));
    } finally {
      f.store.close();
    }
  }
});

test('a value the caller names wins and is shown as changed; the rest is restated and shown as unchanged', async () => {
  const f = editsFixture();
  try {
    noir(f);
    const own = {
      product_titles: ['Noir Cinema 2'],
      selling_points: ['Free shipping'],
      product_image_list: [{web_uri: 'img-1'}],
    };
    const p = await f.prepared({
      smart_plus_ad_id: '5100',
      ad_configuration: {product_info: own, tracking_info: {tracking_pixel_id: '7001'}},
    });
    const shown = p.data.creative_impact.changes.ad_configuration;
    assert.equal(p.data.request.body.ad_configuration.product_info.product_titles[0], 'Noir Cinema 2');
    assert.equal(shown.product_info.unchanged, undefined, 'a changed block is not marked');
    assert.deepEqual(shown.product_info.before, info);
    assert.deepEqual(shown.product_info.after, own);
    assert.equal(shown.product_info_enabled.unchanged, true);
    assert.equal(shown.product_set_id.unchanged, true);
  } finally {
    f.store.close();
  }
});

test('an ad whose read holds auto_add_rule (on no page of the update) is edited without it: not sent, listed with its value, compared at read-back; a caller that sends it is refused', async () => {
  const f = editsFixture();
  try {
    const rule = {aigc_auto_add_toggle: 'DISABLE_AUTO_ADD', own_content_auto_add_toggle: 'DISABLE_AUTO_ADD'};
    noir(f).auto_add_rule = structuredClone(rule);
    const p = await f.prepared(pixelOnly);
    assert.equal(Object.hasOwn(p.data.request.body.ad_configuration, 'auto_add_rule'), false, 'never sent');
    assert.deepEqual(p.data.creative_impact.not_sent, {auto_add_rule: rule});
    assert.match(
      p.data.creative_impact.not_sent_meaning,
      /TikTok keeps keys an update leaves out \(incremental update, https:\/\/business-api\.tiktok\.com\/portal\/docs\/update-an-upgraded-smart-ad\/v1\.3, read 2026-12-03\)/,
    );
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.equal(Object.hasOwn(f.writes[0].ad_configuration, 'auto_add_rule'), false);
    // Verified on a TikTok that merges (the fixture default), and a mismatch that names the key on one that replaces (review: restore the positive check).
    const merged = editsFixture();
    try {
      noir(merged).auto_add_rule = structuredClone(rule);
      const m = await merged.prepared(pixelOnly);
      assert.equal((await merged.execute(m.data.review_id)).success, true);
      assert.equal((await merged.verify(m.data.review_id)).data.status, 'verified');
    } finally {
      merged.store.close();
    }
    const replaced = editsFixture();
    try {
      replaced.behaviour.update = 'replace';
      noir(replaced).auto_add_rule = structuredClone(rule);
      const m = await replaced.prepared(pixelOnly);
      assert.equal((await replaced.execute(m.data.review_id)).success, true);
      const v = await replaced.verify(m.data.review_id);
      assert.notEqual(v.data.status, 'verified');
      assert.ok(
        v.data.checks[0].changed_fields.some(c => c.includes('auto_add_rule')),
        JSON.stringify(v.data.checks[0].changed_fields),
      );
    } finally {
      replaced.store.close();
    }
    // TikTok changing it anyway is a mismatch that names the key.
    f.ads[5100].ad_configuration.auto_add_rule = {aigc_auto_add_toggle: 'ENABLE_AUTO_ADD'};
    const v = await f.verify(p.data.review_id);
    assert.notEqual(v.data.status, 'verified', JSON.stringify(v).slice(0, 400));
    assert.ok(
      v.data.checks[0].changed_fields.some(c => c.includes('auto_add_rule')),
      JSON.stringify(v.data.checks[0].changed_fields),
    );
    // A caller who sends the undocumented key is refused, naming it.
    const g = editsFixture();
    try {
      const r = await g.prepare({smart_plus_ad_id: '5100', ad_configuration: {auto_add_rule: rule}});
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => g.writes.length});
      assert.equal(r.error.details.field, 'ad_configuration.auto_add_rule');
    } finally {
      g.store.close();
    }
  } finally {
    f.store.close();
  }
});

test('the state changing between the review and the execute is refused: a filled value is exactly the value the review read', async () => {
  const f = editsFixture();
  try {
    noir(f);
    const p = await f.prepared(pixelOnly);
    f.ads[5100].ad_configuration.product_set_id = '888';
    // The drift is the hash check's to refuse, as STATE_CHANGED and not sent; it is not blamed on the caller as an unqualified change (review S2).
    const r = await f.execute(p.data.review_id);
    assertRefused(r, 'STATE_CHANGED', {writes: () => f.writes.length});
    assert.equal(r.error.details.submission, 'not_sent');
    // The same for an undocumented tracking_info sub-key that appears after the review.
    const q = await f.prepared(pixelOnly);
    f.ads[5100].ad_configuration.tracking_info.some_other = 'x';
    const s = await f.execute(q.data.review_id);
    assertRefused(s, 'STATE_CHANGED', {writes: () => f.writes.length});
  } finally {
    f.store.close();
  }
});

test('review S3-1: values the read holds that AMCP would not type are restated, executed and verified (a UTM on an Instant Form ad, an enum TikTok added, a key that is not snake_case)', async () => {
  // An Instant Form ad whose read holds UTM parameters: they are the read's own, not "named" by the caller.
  const a = editsFixture();
  try {
    a.ads[5200].ad_configuration.utm_params = [{key: 'utm_source', value: 'tiktok'}];
    const p = await a.prepared({smart_plus_ad_id: '5200', ad_configuration: {creative_auto_add_toggle: true}});
    assert.deepEqual(p.data.request.body.ad_configuration.utm_params, [{key: 'utm_source', value: 'tiktok'}]);
    assert.equal((await a.execute(p.data.review_id)).success, true);
    assert.equal((await a.verify(p.data.review_id)).data.status, 'verified');
  } finally {
    a.store.close();
  }
  // A value outside AMCP's enums, which TikTok added: restated, and executed.
  const b = editsFixture();
  try {
    b.ads[5101].ad_configuration.creative_auto_enhancement_strategy_list = ['VIDEO_QUALITY', 'NEW_ENHANCEMENT'];
    const p = await b.prepared({smart_plus_ad_id: '5101', ad_configuration: {creative_auto_add_toggle: true}});
    assert.deepEqual(p.data.request.body.ad_configuration.creative_auto_enhancement_strategy_list, [
      'VIDEO_QUALITY',
      'NEW_ENHANCEMENT',
    ]);
    assert.equal((await b.execute(p.data.review_id)).success, true);
    assert.equal((await b.verify(p.data.review_id)).data.status, 'verified');
  } finally {
    b.store.close();
  }
  // A read key that is not snake_case: not sent, shown under a sanitized name, and looked up as it is at read-back.
  const c = editsFixture();
  try {
    noir(c)['Odd Key'] = {n: 1};
    const p = await c.prepared(pixelOnly);
    assert.deepEqual(Object.keys(p.data.creative_impact.not_sent), ['a key (1)']);
    assert.equal((await c.execute(p.data.review_id)).success, true);
    assert.equal((await c.verify(p.data.review_id)).data.status, 'verified');
  } finally {
    c.store.close();
  }
});

test('a request that carries readRestated changes nothing: it is no key of the contract, and a changed key is still judged (review S4)', async () => {
  const f = editsFixture();
  try {
    const r = await f.prepare({...pixelOnly, readRestated: true});
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(r.error.details.field, 'readRestated');
    const changed = await f.prepare({smart_plus_ad_id: '5100', ad_configuration: {identity_id: 'other'}});
    assertRefused(changed, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(changed.error.details.field, 'ad_configuration.identity_id');
  } finally {
    f.store.close();
  }
});

test('a patch is merged by the same rule and handed back with the whole configuration, the read’s product information included', async () => {
  const f = editsFixture();
  try {
    noir(f);
    const r = await f.prepare({smart_plus_ad_id: '5100', ad_configuration_patch: {call_to_action_id: '700'}});
    assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length});
    assert.equal(r.error.details.field, 'ad_configuration_patch');
    const handed = r.error.details.fix[0].value;
    assert.equal(handed.product_info_enabled, 'NON_CATALOG');
    assert.deepEqual(handed.product_info, info);
    assert.equal(Object.hasOwn(handed, 'creative_auto_add_toggle'), false, 'the read returns none: none is invented');
  } finally {
    f.store.close();
  }
});

// ---- product_info on create -----------------------------------------------------------------------------------------------------------------------

const website = (configuration = {}) => ({
  advertiser_id: '123',
  adgroup_id: '304',
  ad_name: 'Website spark',
  operation_status: 'DISABLE',
  creative_list: [post('9001')],
  landing_page_url_list: [{landing_page_url: 'https://shop.example.test/sale'}],
  ad_configuration: config(configuration),
});
const create = 'tiktok_smart_plus_ad_create';

test('a create takes NON_CATALOG with product_info, shows it, and sends it; CATALOG needs a catalog ad group and is refused with that sentence', async () => {
  const f = editsFixture();
  try {
    const p = await f.prepared(website({product_info_enabled: 'NON_CATALOG', product_info: info}), {}, create);
    assert.deepEqual(p.data.creative_impact.product_information.product_info, info);
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.deepEqual(f.writes[0].ad_configuration.product_info, info);
    assert.equal(f.writes[0].ad_configuration.product_info_enabled, 'NON_CATALOG');
    const catalog = await f.prepare(website({product_info_enabled: 'CATALOG'}), {}, create);
    assertRefused(catalog, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length - 1});
    assert.equal(catalog.error.details.field, 'ad_configuration.product_info_enabled');
    assert.match(catalog.error.message, /needs a catalog ad group/);
    const long = await f.prepare(
      website({product_info_enabled: 'NON_CATALOG', product_info: {product_titles: ['a', 'b']}}),
      {},
      create,
    );
    assertRefused(long, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.writes.length - 1});
    assert.equal(long.error.details.field, 'ad_configuration.product_info.product_titles');
    // A create that names none is as it was.
    const plain = await f.prepare({...website(), ad_name: 'Another website spark'}, {}, create);
    assert.equal(plain.success, true, JSON.stringify(plain.error ?? plain.data).slice(0, 400));
    assert.equal(plain.data.creative_impact.product_information, undefined);
  } finally {
    f.store.close();
  }
});

// ---- finding 3: the idempotency number of a Smart+ create ------------------------------------------------------------------------------------------

const step = (action, payload, id = 'make') => ({
  id,
  kind: 'write',
  gateway: 'tiktok_native_action',
  arguments: {action, payload},
});
const keyShape = /^[1-9][0-9]{0,18}$/;

test('a plan step of a Smart+ create that names no request_id gets the plan’s own, a key the caller wrote is kept, and nothing else is touched', () => {
  for (const action of ['tiktok_smart_plus_campaign_create', 'tiktok_smart_plus_adgroup_create']) {
    const bound = tiktokBindToPlan(step(action, {name: 'x'}), 'plan-1');
    assert.equal(bound.arguments.payload.request_id, tiktokSmartPlusRequestId('plan-1', 'make'));
    assert.match(bound.arguments.payload.request_id, keyShape);
    assert.ok(BigInt(bound.arguments.payload.request_id) <= 9223372036854775807n);
    // Again for the same plan and step: the same key; for another plan or step: another.
    assert.equal(
      tiktokBindToPlan(step(action, {name: 'x'}), 'plan-1').arguments.payload.request_id,
      bound.arguments.payload.request_id,
    );
    assert.notEqual(
      tiktokBindToPlan(step(action, {name: 'x'}), 'plan-2').arguments.payload.request_id,
      bound.arguments.payload.request_id,
    );
    assert.notEqual(
      tiktokBindToPlan(step(action, {name: 'x'}, 'other'), 'plan-1').arguments.payload.request_id,
      bound.arguments.payload.request_id,
    );
    // The step's other keys stay, and the caller's own step is not changed.
    assert.equal(bound.arguments.payload.name, 'x');
    const own = step(action, {name: 'x', request_id: '123'});
    assert.equal(tiktokBindToPlan(own, 'plan-1'), own, 'a key the caller wrote is kept');
  }
  // A step that is no Smart+ campaign or ad group create, or no write, is returned as it is.
  const other = step('tiktok_smart_plus_ad_create', {name: 'x'});
  assert.equal(tiktokBindToPlan(other, 'plan-1'), other);
  const media = {...step('tiktok_smart_plus_campaign_create', {name: 'x'}), kind: 'media'};
  assert.equal(tiktokBindToPlan(media, 'plan-1'), media);
});
