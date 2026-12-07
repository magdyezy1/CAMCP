import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {pushFixture, ad, texts, account, gateway, TIKTOK} from './fixtures/tiktok-smart-plus-push.mjs';
import {resolveTiktokAttached, tiktokInspectProbe} from '../dist/src/tiktok-attached.js';
import {assertTiktokSmartPlusAd} from '../dist/src/tiktok-smart-plus-ads.js';

/**
 * The identity of an ad under a custom identity (package r25-identity-fill; owner 2026-12-01: nobody types what the API proves; the finding of the TikTok
 * Smart+ creative review, 2026-12-06). API for Business v1.3 "Get the identity list" (/identity/get/, identity_type CUSTOMIZED_USER: `data.identity_list[]`
 * with identity_id, identity_type, display_name, and `data.page_info`): an ad create under CUSTOMIZED_USER that leaves identity_id out gets the advertiser's
 * one custom identity at prepare, said in the review; several are a choice of only those, none is said, a read that failed is a refusal, and a typed
 * identity_id is never touched. Two routes take it: the Smart+ ad create (`ad_configuration`) and the classic ad create (each creative).
 *
 * Edits need no fill, because an edit that leaves the identity out sends the one the ad holds (already pinned): a Smart+ ad update that names no identity
 * sends ad_configuration.identity_id 'custom-1' from the live row (tests/tiktok-smart-plus-custom-identity.test.mjs, "an edit of a custom ad that restates
 * the whole ad_configuration keeps the identity"), and a classic ad update that leaves identity_id and identity_type out sends the held values
 * (tests/tiktok-ad-update-native.test.mjs, "the identity the ad holds now ... are restated", and, for an ad under CUSTOMIZED_USER, "a classic ad update of an
 * ad under a custom identity that leaves identity_id out restates the held custom identity and reads no identity", added by this package).
 */
const plain = () => ({
  creative_info: {ad_format: 'SINGLE_VIDEO', video_info: {video_id: 'v-1'}, image_info: [{web_uri: 'img-1'}]},
});
/** A Smart+ create under a custom identity in the Pangle-only group; `configuration` adds to the configuration (`identity_id: undefined` leaves it out). */
const custom = (configuration = {}) => {
  const a = ad(
    [plain()],
    {adgroup_id: '302', ad_text_list: texts('Spring sale')},
    {
      identity_type: 'CUSTOMIZED_USER',
      identity_id: undefined,
      ...configuration,
    },
  );
  delete a.ad_configuration.call_to_action_id;
  return a;
};
const row = (id, extra = {}) => ({
  identity_id: id,
  identity_type: 'CUSTOMIZED_USER',
  display_name: 'Name ' + id,
  ...extra,
});
const createPlan = (path, body) => ({
  gateway,
  accountId: account,
  action: 'tiktok_ad_create',
  method: 'POST',
  path,
  query: {},
  body,
  headers: {},
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  evidence: 'synthetic',
  warnings: [],
});
const smartPlan = body => createPlan('/v1.3/smart_plus/ad/create/', body);
const classic = (...creatives) => ({advertiser_id: account, adgroup_id: '400', creatives});
const classicPlan = body => createPlan('/v1.3/ad/create/', body);
const creative = extra => ({ad_name: 'Classic', identity_type: 'CUSTOMIZED_USER', ...extra});
/** A stage whose TikTok answers the identity list with `identities` (or `answer`, whole), and records every read. */
const stageOf = ({identities = [], answer, pages = 1} = {}) => {
  const reads = [];
  return {
    reads,
    stage: {
      open: () => async read => {
        reads.push(read.path.replace(/^\/open_api/, '') + ' ' + JSON.stringify(read.query));
        const out = answer ?? {
          code: 0,
          message: 'OK',
          data: {identity_list: identities, page_info: {page: 1, total_page: pages}},
        };
        return {status: 200, headers: {}, data: out};
      },
      callWith: (field, value) => ({
        field,
        value,
        tool: 'tiktok_native_action',
        arguments: {payload: {[field.replace('payload.', '')]: value}},
      }),
      visible: () => [account],
      attached: () => ({candidates: [], state: 'read'}),
      learn: () => {},
    },
  };
};
const run = (plan, options) => {
  const s = stageOf(options);
  return resolveTiktokAttached(plan, s.stage).then(said => ({plan, s, said}));
};

test('a Smart+ ad under a custom identity that names none gets the advertiser’s one custom identity, said in the review', async () => {
  const r = await run(smartPlan(custom()), {identities: [row('ci-1')]});
  assert.equal(r.plan.body.ad_configuration.identity_id, 'ci-1');
  assert.equal(r.plan.body.ad_configuration.identity_type, 'CUSTOMIZED_USER');
  assert.match(r.said.message, /^TikTok custom identity ci-1, found automatically: .*\/v1\.3\/identity\/get\//);
  assert.doesNotMatch(r.said.message, /Name ci-1/, 'the platform’s own name stays out of AMCP’s sentence');
  assert.deepEqual(r.said.identity, {id: 'ci-1', name: 'Name ci-1', identity_type: 'CUSTOMIZED_USER'});
  // The read is the one TikTok documents, for the custom type, made once.
  assert.equal(r.s.reads.length, 1);
  assert.match(r.s.reads[0], /^\/v1\.3\/identity\/get\/ .*"identity_type":"CUSTOMIZED_USER"/);
  assert.match(r.s.reads[0], new RegExp('"advertiser_id":"' + account + '"'));
  // null and an empty text are no identity either
  for (const none of [null, '']) {
    const again = await run(smartPlan(custom({identity_id: none})), {identities: [row('ci-1')]});
    assert.equal(again.plan.body.ad_configuration.identity_id, 'ci-1', JSON.stringify(none));
  }
});

test('a custom identity the caller typed is never touched, and no identity list is read for it', async () => {
  const smart = await run(smartPlan(custom({identity_id: 'mine'})), {identities: [row('ci-1')]});
  assert.equal(smart.said, undefined);
  assert.equal(smart.plan.body.ad_configuration.identity_id, 'mine');
  assert.deepEqual(smart.s.reads, []);
  const typed = await run(classicPlan(classic(creative({identity_id: 'mine'}))), {identities: [row('ci-1')]});
  assert.equal(typed.said, undefined);
  assert.equal(typed.plan.body.creatives[0].identity_id, 'mine');
  assert.deepEqual(typed.s.reads, []);
  // A Spark identity names its own type and is no custom identity: nothing to find, nothing read.
  const spark = await run(smartPlan(custom({identity_type: 'TT_USER', identity_id: undefined})), {
    identities: [row('ci-1')],
  });
  assert.equal(spark.said, undefined);
  assert.deepEqual(spark.s.reads, []);
  const sparkClassic = await run(
    classicPlan(classic({ad_name: 'Spark', identity_type: 'TT_USER'}, {ad_name: 'None'})),
    {identities: [row('ci-1')]},
  );
  assert.equal(sparkClassic.said, undefined);
  assert.deepEqual(sparkClassic.s.reads, []);
});

test('several custom identities are a choice of only those, each with the call that sends it; none says what TikTok lacks', async () => {
  const several = await run(smartPlan(custom()), {identities: [row('ci-1'), row('ci-2')]}).then(
    () => assert.fail('a choice was expected'),
    e => e,
  );
  assertRefused(several, 'TIKTOK_IDENTITY_CHOICE_REQUIRED');
  assert.deepEqual(
    several.details.candidates.map(c => [c.id, c.name]),
    [
      ['ci-1', 'Name ci-1'],
      ['ci-2', 'Name ci-2'],
    ],
  );
  assert.equal(several.details.field, 'ad_configuration.identity_id');
  assert.equal(several.details.candidates[1].next_call.arguments.payload.ad_configuration.identity_id, 'ci-2');
  assert.doesNotMatch(several.message, /Name ci/, 'names are in details.candidates only');
  const more = await run(classicPlan(classic(creative({}))), {identities: [row('ci-1'), row('ci-2')]}).then(
    () => assert.fail('a choice was expected'),
    e => e,
  );
  assertRefused(more, 'TIKTOK_IDENTITY_CHOICE_REQUIRED');
  assert.equal(more.details.candidates[0].next_call.arguments.payload.creatives[0].identity_id, 'ci-1');
  // none: the sentence names what TikTok lists, and how to get one
  const none = await run(smartPlan(custom()), {identities: []}).then(
    () => assert.fail('a refusal was expected'),
    e => e,
  );
  assertRefused(none, 'RESOURCE_SCOPE_REQUIRED');
  assert.match(none.message, /lists no custom identity.*tiktok_identity_create.*identity_id yourself/);
});

test('an identity list that cannot be read, or cannot prove exactly one, refuses with its reason and fills nothing', async () => {
  const fails = await run(smartPlan(custom()), {answer: {code: 50002, message: 'synthetic'}}).then(
    () => assert.fail('a refusal was expected'),
    e => e,
  );
  assertRefused(fails, 'RESOURCE_SCOPE_REQUIRED');
  assert.match(fails.message, /could not be read just now.*\/v1\.3\/identity\/get\/.*identity_id yourself/);
  // r25-creative-leftovers: TikTok's code is in the sentence, its own sentence in details only.
  assert.match(fails.message, /TikTok answered with code 50002/);
  assert.equal(fails.details.provider_code, 50002);
  assert.equal(fails.details.provider_message, 'synthetic');
  assert.doesNotMatch(fails.message, /synthetic/);
  const shape = await run(smartPlan(custom()), {answer: {code: 0, data: {identity_list: 'none'}}}).then(
    () => assert.fail('a refusal was expected'),
    e => e,
  );
  assertRefused(shape, 'RESOURCE_SCOPE_REQUIRED');
  // more than one page of identities is a choice (the first page is the candidates), never a fill, even with one row on that page
  const long = await run(smartPlan(custom()), {identities: [row('ci-1')], pages: 3}).then(
    () => assert.fail('a choice was expected'),
    e => e,
  );
  assertRefused(long, 'TIKTOK_IDENTITY_CHOICE_REQUIRED');
  assert.match(long.message, /more than one page of custom identities.*Send identity_id/);
  assert.deepEqual(
    long.details.candidates.map(c => c.id),
    ['ci-1'],
  );
  const longPlan = smartPlan(custom());
  await run(longPlan, {identities: [row('ci-1')], pages: 3}).catch(() => {});
  assert.equal(longPlan.body.ad_configuration.identity_id, undefined);
  const empty = await run(smartPlan(custom()), {identities: [], pages: 3}).then(
    () => assert.fail('a refusal was expected'),
    e => e,
  );
  assertRefused(empty, 'RESOURCE_SCOPE_REQUIRED', {message: /more than one page/});
  // one usable row beside a row AMCP cannot use: "exactly one" is not proved
  const odd = await run(smartPlan(custom()), {identities: [row('ci-1'), {identity_type: 'CUSTOMIZED_USER'}]}).then(
    () => assert.fail('a refusal was expected'),
    e => e,
  );
  assertRefused(odd, 'RESOURCE_SCOPE_REQUIRED');
  assert.match(odd.message, /1 row\(s\) AMCP cannot use/);
  // a row of another type does not count: the one custom identity is still the only one
  const mixed = await run(smartPlan(custom()), {identities: [row('ci-1'), row('tt-9', {identity_type: 'TT_USER'})]});
  assert.equal(mixed.plan.body.ad_configuration.identity_id, 'ci-1');
});

test('a Smart+ body its shape rules refuse sends no identity read (they refuse it afterwards)', async () => {
  const r = await run(smartPlan(custom({dark_post_status: 'ON'})), {identities: [row('ci-1')]});
  assert.equal(r.said, undefined);
  assert.deepEqual(r.s.reads, []);
  assert.equal(r.plan.body.ad_configuration.identity_id, undefined);
});

/** What the shape rules of a Smart+ ad create answer for this body: the refusal's details. */
const shapeRefusal = body => {
  try {
    assertTiktokSmartPlusAd(smartPlan(body), body);
  } catch (e) {
    return {code: e.code, ...e.details};
  }
  assert.fail('the shape rules were expected to refuse');
};
const fieldsOf = d => (d.violations ?? [{field: d.field}]).map(v => v.field);

test('a body that breaks other rules does not list the identity prepare would fill (gate 53 finding)', async () => {
  const broken = {dark_post_status: 'ON', identity_authorized_bc_id: '9'};
  const missing = shapeRefusal(custom(broken));
  assert.equal(missing.code, 'INVALID_TIKTOK_SMART_PLUS_AD');
  assert.equal(missing.violations_count, 2);
  assert.deepEqual(fieldsOf(missing).sort(), [
    'ad_configuration.dark_post_status',
    'ad_configuration.identity_authorized_bc_id',
  ]);
  // a typed identity_id that is invalid is judged as before
  const typed = shapeRefusal(custom({...broken, identity_id: 'not valid!'}));
  assert.equal(typed.violations_count, 3);
  assert.ok(fieldsOf(typed).includes('ad_configuration.identity_id'));
  // alone, the missing identity stays a violation of a body that never went through prepare
  assert.deepEqual(fieldsOf(shapeRefusal(custom())), ['ad_configuration.identity_id']);
  // with the other violations fixed, the same body gets its identity filled
  const fixed = await run(smartPlan(custom()), {identities: [row('ci-1')]});
  assert.equal(fixed.plan.body.ad_configuration.identity_id, 'ci-1');
});

test('a classic ad create fills each creative that names CUSTOMIZED_USER and no identity_id, and only those', async () => {
  const body = classic(
    creative({ad_name: 'A'}),
    creative({ad_name: 'B', identity_id: 'mine'}),
    {ad_name: 'C', identity_type: 'TT_USER', identity_id: 'tt-1'},
    creative({ad_name: 'D', identity_id: ''}),
  );
  const r = await run(classicPlan(body), {identities: [row('ci-1')]});
  assert.deepEqual(
    r.plan.body.creatives.map(c => c.identity_id),
    ['ci-1', 'mine', 'tt-1', 'ci-1'],
  );
  assert.match(r.said.message, /^TikTok custom identity ci-1, found automatically/);
  assert.equal(r.s.reads.length, 1, 'one read for the whole request');
  assert.equal(r.plan.body.adgroup_id, '400');
  // another route of the same gateway is no create of an ad: nothing is read
  const other = await run(createPlan('/v1.3/ad/update/', classic(creative({ad_id: '9'}))), {identities: [row('ci-1')]});
  assert.equal(other.said, undefined);
  assert.deepEqual(other.s.reads, []);
  // a GET of the same path is no create either
  const get = classicPlan(classic(creative({})));
  get.method = 'GET';
  assert.equal((await run(get, {identities: [row('ci-1')]})).said, undefined);
});

test('an inspect judges a custom identity ad without its identity_id as one that prepare completes', () => {
  const smart = tiktokInspectProbe(smartPlan(custom()));
  assert.equal(smart.plan.body.ad_configuration.identity_id, '1');
  assert.match(smart.message, /exactly one/);
  assert.match(smart.message, /Send your own identity_id/);
  const cl = tiktokInspectProbe(classicPlan(classic(creative({}))));
  assert.equal(cl.plan.body.creatives[0].identity_id, '1');
  // a typed identity, a Spark identity and the request_id probe are as before
  assert.equal(tiktokInspectProbe(smartPlan(custom({identity_id: 'mine'}))), undefined);
  assert.equal(tiktokInspectProbe(smartPlan(custom({identity_type: 'TT_USER'}))), undefined);
  assert.match(
    tiktokInspectProbe(createPlan('/v1.3/smart_plus/adgroup/create/', {advertiser_id: account})).message,
    /request_id is left out/,
  );
});

// ---------------------------------------------------------------------------------------------------------------------------
// End to end through a prepared review, an execute and a verify (the fixture's advertiser lists one custom identity by default).
// ---------------------------------------------------------------------------------------------------------------------------
async function withFixture(body) {
  const f = pushFixture();
  try {
    return await body(f);
  } finally {
    f.store.close();
  }
}
test('prepare finds the custom identity, the review says so, and the ad is created and verified under it', async () =>
  withFixture(async f => {
    const p = await f.prepared(custom());
    assert.match(p.data.found_automatically.message, /TikTok custom identity custom-1, found automatically/);
    assert.equal(p.data.found_automatically.identity.id, 'custom-1');
    assert.equal(p.data.creative_impact.custom_identity.identity_id, 'custom-1');
    assert.ok(
      p.data.state_reads.some(r => r.path === '/v1.3/identity/info/'),
      'the identity is read again by the review',
    );
    assert.ok(f.requests.includes('GET /v1.3/identity/get/'));
    const x = await f.execute(p.data.review_id);
    assert.equal(x.success, true, JSON.stringify(x.error ?? x).slice(0, 600));
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].ad_configuration.identity_id, 'custom-1');
    assert.equal(f.writes[0].ad_configuration.identity_type, 'CUSTOMIZED_USER');
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data.checks));
  }));

test('prepare with several custom identities, none, or a failed list is refused with nothing sent; a typed identity reads no list', async () =>
  withFixture(async f => {
    f.behaviour.customIdentities = ['custom-1', 'custom-off'];
    const several = await f.prepare(custom());
    assertRefused(several, 'TIKTOK_IDENTITY_CHOICE_REQUIRED', {writes: () => f.writes.length});
    assert.deepEqual(
      several.error.details.candidates.map(c => c.id),
      ['custom-1', 'custom-off'],
    );
    f.behaviour.customIdentities = [];
    assertRefused(await f.prepare(custom()), 'RESOURCE_SCOPE_REQUIRED', {writes: () => f.writes.length});
    f.behaviour.identityListFails = true;
    const failed = await f.prepare(custom());
    assertRefused(failed, 'RESOURCE_SCOPE_REQUIRED', {writes: () => f.writes.length});
    // r25-creative-leftovers: TikTok's own code and sentence ride with the refusal (the sentence in details only, as third-party text).
    assert.equal(failed.error.details.provider_code, 50002);
    assert.equal(failed.error.details.provider_message, 'The identity list is not available');
    assert.match(failed.error.message, /code 50002/);
    assert.ok(
      !failed.error.message.includes('The identity list is not available'),
      'the sentence stays out of the message',
    );
    // a typed identity needs no list: the list may be unavailable
    const before = f.requests.filter(r => r === 'GET /v1.3/identity/get/').length;
    const typed = await f.prepared(custom({identity_id: 'custom-1'}));
    assert.equal(typed.data.found_automatically, undefined);
    assert.equal(f.requests.filter(r => r === 'GET /v1.3/identity/get/').length, before);
  }));

test('an inspect of the custom identity ad without identity_id is not refused for it, and says that prepare finds it', async () =>
  withFixture(async f => {
    const r = await f.call('amcp_write', {
      action: 'inspect',
      gateway,
      connection_id: TIKTOK,
      arguments: f.args(custom()),
    });
    assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 500));
    assert.equal(r.data.review_contract_supported, true, JSON.stringify(r.data.error ?? '').slice(0, 500));
    assert.match(r.data.found_at_prepare, /identity_id is left out/);
    assert.ok(!f.requests.includes('GET /v1.3/identity/get/'), 'an inspect reads nothing');
  }));
