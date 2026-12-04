import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {MirrorError} from '../dist/src/errors.js';
import {collectViolations} from '../dist/src/violation-set.js';
import {assertCustomProductPages, assertDeeplinks} from '../dist/src/tiktok-smart-plus-ads.js';
import {assertLeadAdShape} from '../dist/src/tiktok-smart-plus-lead-ads.js';
import {assertXEntityBatch, xEntityBatchPrerequisites} from '../dist/src/x-entity-batches.js';
import {assertGoogleTargeting} from '../dist/src/google-targeting-writes.js';
import {assertGoogleBid} from '../dist/src/google-bid-modifiers.js';
import {assertGoogleBiddingEvent} from '../dist/src/google-bidding-events.js';
import {googleClone} from '../dist/src/google-campaign-clone.js';
import {assertLinkedInMessage} from '../dist/src/linkedin-message-ads.js';
import {tiktokAdgroupConversion} from '../dist/src/tiktok-adgroup-conversions.js';
import {violationSet} from '../dist/src/violation-set.js';
import {
  metaLeadFormHint,
  validateMetaCreative,
  validateMetaCreativeFeatures,
  withLeadFormHint,
} from '../dist/src/meta-creative-features.js';
import {
  validateMetaAssetFeedSpec,
  validateMetaPageStory,
  validateMetaProductSetCreative,
} from '../dist/src/meta-creative-assets.js';
import {googleWriteShape} from '../dist/src/google-ads-adapter.js';
import {input as metaPostInput} from '../dist/src/meta-existing-posts.js';

// r25-violations-waves-1b: the rest of wave 1. Each family answers every broken independent rule at once with its own code and one
// entry per rule naming its field; a rule that reads what another refused does not run on it (one test per family where a
// discriminator is refused). Every test sends two or more independent violations, so the throw-first mutant of its site answers one.
const caught = fn => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  assert.fail('expected a refusal');
};
const caughtAsync = async fn => {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  assert.fail('expected a refusal');
};
const fieldsOf = e => e.details.violations.map(v => v.field);
const together = (e, code, expected, count) => {
  assertRefused(e, code);
  assert.ok(Array.isArray(e.details.violations), 'violations listed: ' + e.message);
  assert.equal(e.details.violations_count, e.details.violations.length);
  for (const f of expected) assert.ok(fieldsOf(e).includes(f), f + ' missing from ' + fieldsOf(e).join(', '));
  if (count !== undefined) assert.equal(e.details.violations_count, count, fieldsOf(e).join(', '));
  assert.ok(e.details.violations.every(v => v.message && v.field !== undefined));
  return e;
};
const alone = (e, code, field) => {
  assertRefused(e, code);
  assert.equal(e.details.violations, undefined, 'one violation, not a list: ' + e.message);
  if (field !== undefined) assert.equal(e.details.field, field);
  return e;
};
const base = {query: {}, headers: {}};

test('TikTok Smart+ deeplink: extra key, link and type together; a bad list is one violation', () => {
  together(
    caught(() => assertDeeplinks([{deeplink: ' ', deeplink_type: 'X', extra: 1}])),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    ['deeplink_list/extra', 'deeplink_list/deeplink', 'deeplink_list/deeplink_type'],
    3,
  );
  alone(
    caught(() => assertDeeplinks('x')),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'deeplink_list',
  );
});

test('TikTok Smart+ lead ad: each multiple destination is judged; once-each runs only when all held', () => {
  const run = list => {
    const found = [],
      rule = fn => collectViolations('INVALID_TIKTOK_SMART_PLUS_AD', found, fn),
      invalid = (field, message) => {
        throw new MirrorError('INVALID_TIKTOK_SMART_PLUS_AD', message, {field});
      };
    assertLeadAdShape({multi_dest_list: list}, rule, invalid);
    return found.map(v => v.field);
  };
  assert.deepEqual(run([{dest_type: 'EXTERNAL_WEBSITE', landing_page_url: 'nope'}, {dest_type: 'BOGUS'}]), [
    'multi_dest_list/0',
    'multi_dest_list/1/dest_type',
  ]);
  // Two held destinations of one type: only the once-each rule speaks, and once.
  assert.deepEqual(
    run([
      {dest_type: 'EXTERNAL_WEBSITE', landing_page_url: 'https://a.example/x'},
      {dest_type: 'EXTERNAL_WEBSITE', landing_page_url: 'https://a.example/y'},
    ]),
    ['multi_dest_list'],
  );
});

test('X entity batch: every operation is judged; the duplicate rule needs a held id; item rules together', () => {
  const plan = (kind, body) => ({
    ...base,
    gateway: 'x_ads_native_action',
    method: 'POST',
    path: '/12/batch/accounts/acc1/' + kind,
    accountId: 'acc1',
    body,
  });
  together(
    caught(() =>
      assertXEntityBatch(
        plan('campaigns', [
          {operation_type: 'Update', params: {campaign_id: 'abc12', bogus: 1}},
          {operation_type: 'Update', params: {campaign_id: 'bad id!', name: ' '}},
        ]),
      ),
    ),
    'INVALID_X_ENTITY_BATCH',
    ['operation 0.fields', 'operation 1.campaign_id', 'operation 1.name'],
    3,
  );
  // A duplicated valid id is one violation of the second operation.
  alone(
    caught(() =>
      assertXEntityBatch(
        plan('campaigns', [
          {operation_type: 'Update', params: {campaign_id: 'abc12', name: 'a'}},
          {operation_type: 'Update', params: {campaign_id: 'abc12', name: 'b'}},
        ]),
      ),
    ),
    'INVALID_X_ENTITY_BATCH',
    'operation 1.campaign_id',
  );
  together(
    caught(() =>
      assertXEntityBatch(
        plan('line_items', [
          {
            operation_type: 'Update',
            params: {
              line_item_id: 'abc',
              bid_strategy: 'AUTO',
              bid_amount_local_micro: 5000000,
              daily_budget_amount_local_micro: 9000000,
              total_budget_amount_local_micro: 1000000,
            },
          },
        ]),
      ),
    ),
    'INVALID_X_ENTITY_BATCH',
    ['operation 0.daily_budget_amount_local_micro', 'operation 0.bid_strategy'],
    2,
  );
});

const googleTargeting = create =>
  assertGoogleTargeting({
    ...base,
    gateway: 'google_ads_native_action',
    method: 'POST',
    path: '/v23/customers/123/campaignCriteria:mutate',
    accountId: '123',
    body: {operations: [{create: {campaign: 'customers/123/campaigns/1', ...create}}]},
  });

test('Google targeting criterion: schedule fields, keyword fields and the exclusion rule together', () => {
  together(
    caught(() =>
      googleTargeting({
        ad_schedule: {day_of_week: 'FUNDAY', start_hour: 30, end_hour: 5, start_minute: 'ZERO', end_minute: 'ZERO'},
      }),
    ),
    'INVALID_TARGETING_MUTATION',
    ['operations[0].create.ad_schedule.day_of_week', 'operations[0].create.ad_schedule.start_hour'],
    2,
  );
  const e = together(
    caught(() => googleTargeting({keyword: {text: ' ', match_type: 'X'}})),
    'INVALID_TARGETING_MUTATION',
    ['operations[0].create.keyword.text', 'operations[0].create.keyword.match_type', 'operations[0].create.negative'],
    3,
  );
  // A refused text is not also called a missing one.
  assert.equal(fieldsOf(e).filter(f => f.endsWith('keyword.text')).length, 1);
  // The envelope is the old first refusal (the match type), then the campaign keyword rule and the boolean rule, in the old order.
  const f = together(
    caught(() => googleTargeting({keyword: {text: 'a', match_type: 'X'}, negative: 'yes'})),
    'INVALID_TARGETING_MUTATION',
    [],
    3,
  );
  assert.equal(f.details.field, 'operations[0].create.keyword.match_type');
  assert.match(f.message, /Keywords require text/);
  assert.deepEqual(fieldsOf(f).slice(1), ['operations[0].create.negative', 'operations[0].create.negative']);
  // A mistyped `negative` alone: the exclusion rules do not read it, so only the two negative rules speak.
  const g = together(
    caught(() => googleTargeting({keyword: {text: 'a', match_type: 'EXACT'}, negative: 'yes'})),
    'INVALID_TARGETING_MUTATION',
    [],
    2,
  );
  assert.match(g.message, /Campaign-level keywords must be negative/);
});

const googleBid = operation =>
  assertGoogleBid({
    ...base,
    gateway: 'google_ads_native_action',
    method: 'POST',
    path: '/v23/customers/123/adGroupBidModifiers:mutate',
    accountId: '123',
    body: {operations: [operation]},
  });

test('Google bid modifier criterion: extra key, weekday and the multiplier together; ordering needs held numbers', () => {
  together(
    caught(() =>
      googleBid({
        create: {
          adGroup: 'customers/123/adGroups/1',
          bidModifier: 99,
          hotelCheckInDay: {dayOfWeek: 'FUNDAY', extra: 1},
        },
      }),
    ),
    'INVALID_BID_MODIFIER',
    ['create.hotelCheckInDay', 'create.hotelCheckInDay.dayOfWeek', 'create.bidModifier'],
    3,
  );
  alone(
    caught(() =>
      googleBid({
        create: {
          adGroup: 'customers/123/adGroups/1',
          bidModifier: 1,
          hotelAdvanceBookingWindow: {minDays: 'x', maxDays: 2},
        },
      }),
    ),
    'INVALID_BID_MODIFIER',
  );
  // An update's mask, multiplier and resource name are each judged.
  together(
    caught(() => googleBid({update: {resourceName: 'bad', bidModifier: 99}, updateMask: 'name'})),
    'INVALID_BID_MODIFIER',
    ['updateMask', 'update.bidModifier', 'update.resourceName'],
    3,
  );
});

const biddingEvent = create =>
  assertGoogleBiddingEvent({
    ...base,
    gateway: 'google_ads_native_action',
    method: 'POST',
    path: '/v23/customers/123/biddingDataExclusions:mutate',
    accountId: '123',
    body: {operations: [{create}]},
  });

test('Google bidding event record: name, scope, devices and a date together; the complete rules need them held', () => {
  together(
    caught(() =>
      biddingEvent({
        name: ' ',
        scope: 'WORLD',
        devices: ['PHONE'],
        startDateTime: 'bad',
        endDateTime: '2026-01-01 00:00:00',
      }),
    ),
    'INVALID_BIDDING_EVENT',
    ['name', 'scope', 'devices', 'startDateTime'],
    4,
  );
  // A complete event with no name or scope: the presence rule alone, not also an order rule.
  alone(
    caught(() =>
      biddingEvent({devices: ['MOBILE'], startDateTime: '2026-01-02 00:00:00', endDateTime: '2026-01-01 00:00:00'}),
    ),
    'INVALID_BIDDING_EVENT',
    'name',
  );
  alone(
    caught(() =>
      biddingEvent({
        name: 'n',
        scope: 'CHANNEL',
        advertisingChannelTypes: ['SEARCH'],
        startDateTime: '2026-01-02 00:00:00',
        endDateTime: '2026-01-01 00:00:00',
      }),
    ),
    'INVALID_BIDDING_EVENT',
    'endDateTime',
  );
});

test('Google campaign clone: the three arguments are judged before any read', async () => {
  together(
    await caughtAsync(() =>
      googleClone(undefined, undefined, {
        account_id: '123',
        source: {campaign_id: 'abc', ad_group_ids: ['x'], languages: ['y']},
      }),
    ),
    'INVALID_ARGUMENT',
    ['source.campaign_id', 'source.ad_group_ids', 'source.languages'],
    3,
  );
});

const linkedinHeaders = {'X-Restli-Protocol-Version': '2.0.0', 'LinkedIn-Version': '202601'};
const linkedin = (path, body) =>
  assertLinkedInMessage({
    ...base,
    headers: linkedinHeaders,
    gateway: 'linkedin_native_action',
    method: 'POST',
    path,
    accountId: '123',
    body,
  });

test('LinkedIn InMail sub-content: unknown key, text length and landing page together', () => {
  together(
    caught(() =>
      linkedin('/rest/inMailContents', {
        account: 'urn:li:sponsoredAccount:123',
        name: 'n',
        subject: 's',
        sender: 'urn:li:person:abc',
        subContent: {regular: {callToActionText: 'x'.repeat(30), callToActionLandingPageUrl: 'ftp://x', bogus: 1}},
      }),
    ),
    'INVALID_LINKEDIN_MESSAGE_AD',
    ['subContent.regular', 'subContent.regular.callToActionText', 'subContent.regular.callToActionLandingPageUrl'],
    3,
  );
});

test('LinkedIn conversation message and its body: every rule of each, the body list flattened into the message', () => {
  together(
    caught(() =>
      linkedin('/rest/conversationAds/1/sponsoredMessageContents', {
        bodySource: {mediaAttachment: {attachment: 'x', text: ''}},
        nextAction: 'zz',
      }),
    ),
    'INVALID_LINKEDIN_MESSAGE_AD',
    ['Message.bodySource.mediaAttachment.attachment', 'Message.bodySource.mediaAttachment.text', 'Message.nextAction'],
    3,
  );
  together(
    caught(() =>
      linkedin('/rest/conversationAds/1/sponsoredMessageContents', {
        bodySource: {text: ''},
        nextAction: {options: []},
        bogus: 1,
      }),
    ),
    'INVALID_LINKEDIN_MESSAGE_AD',
    ['Message', 'Message.bodySource.text', 'Message.nextAction'],
    3,
  );
});

const codesOf = e => Object.fromEntries(e.details.violations.map(v => [v.field, v.code]));

test('violation set with two codes: the answer carries the first violation code, the list every code', () => {
  const refuse = (code, field) => () => {
    throw new MirrorError(code, field + ' refused', {field});
  };
  const run = (first, second) => {
    const set = violationSet('CODE_A', ['CODE_B']);
    set.rule('x', refuse(first, 'x'));
    set.rule('y', refuse(second, 'y'));
    return caught(() => set.done());
  };
  let e = run('CODE_A', 'CODE_B');
  together(e, 'CODE_A', ['x', 'y'], 2);
  assert.deepEqual(codesOf(e), {x: 'CODE_A', y: 'CODE_B'});
  e = run('CODE_B', 'CODE_A');
  together(e, 'CODE_B', ['x', 'y'], 2);
  assert.deepEqual(codesOf(e), {x: 'CODE_B', y: 'CODE_A'});
  // One code only: the entries carry no code, as before.
  e = run('CODE_A', 'CODE_A');
  assert.equal(e.details.violations[0].code, undefined);
  // A code the set does not name, and the account scope, are never collected: they stand.
  const other = violationSet('CODE_A', ['CODE_B']);
  assert.throws(
    () => other.rule('z', refuse('ACCOUNT_SCOPE_MISMATCH', 'z')),
    err => err.code === 'ACCOUNT_SCOPE_MISMATCH',
  );
});

test('violation set envelope: first in original order, the impossible one first when there is one, details kept on top', () => {
  const refuse =
    (code, field, details = {}) =>
    () => {
      throw new MirrorError(code, field + ' refused', {field, ...details});
    };
  const impossible = {kind: 'impossible', alternatives: [{kind: 'api_limit', text: 'none'}]};
  // No impossible rule: the envelope is the first violation in original order.
  let set = violationSet('CODE_A', ['CODE_B']);
  set.rule('x', refuse('CODE_B', 'x', {missing_fields: ['q']}));
  set.rule('y', refuse('CODE_A', 'y'));
  let e = caught(() => set.done());
  together(e, 'CODE_B', ['x', 'y'], 2);
  assert.equal(e.details.field, 'x');
  assert.deepEqual(e.details.missing_fields, ['q'], 'the first violation keeps its details on the top level');
  assert.deepEqual(e.details.violations[0].missing_fields, ['q']);
  // An impossible rule after a fixable one: today's helper behaviour, the impossible one is the envelope.
  set = violationSet('CODE_A', ['CODE_B']);
  set.rule('x', refuse('CODE_A', 'x'));
  set.rule('y', refuse('CODE_B', 'y', impossible));
  e = caught(() => set.done());
  together(e, 'CODE_B', ['x', 'y'], 2);
  assert.equal(e.details.field, 'y');
  assert.equal(e.details.impossible_count, 1);
});

test('Meta lead form hint still fires when the missing link comes with other violations', () => {
  const plan = {},
    body = link => ({...link, object_story_spec: {page_id: '123', link_data: {message: 'm'}}});
  metaLeadFormHint.set(plan, '777');
  // Alone: the creative refusal keeps `missing_fields` on its top level.
  let e = caught(() => validateMetaCreative(body({}), '/v26.0/act_1/adcreatives'));
  assertRefused(e, 'CREATIVE_INPUT_REQUIRED');
  assert.deepEqual(e.details.missing_fields, ['object_story_spec.link_data.link']);
  let hinted = withLeadFormHint(plan, e);
  assert.equal(hinted.details.lead_form_id, '777');
  // With an unsupported field first, the missing link is on its entry and the hint still fires.
  e = caught(() => validateMetaCreative(body({bogus: 1}), '/v26.0/act_1/adcreatives'));
  assert.equal(e.code, 'WRITE_CONTRACT_UNAVAILABLE');
  hinted = withLeadFormHint(plan, e);
  assert.equal(hinted.details.lead_form_id, '777');
  assert.match(hinted.message, /777/);
});

test('Meta Advantage+ feature choices: version, unknown feature and missing choice together, each with its code', () => {
  const features = {creative_features_spec: {bogus_feature: {enroll_status: 'OPT_IN'}, image_touchups: {}}};
  let e = caught(() => validateMetaCreativeFeatures(features, '/v26.0/act_1/adcreatives'));
  together(e, 'META_ADVANTAGE_CREATIVE_FEATURE_UNAVAILABLE', [], 2);
  assert.deepEqual(
    e.details.violations.map(v => v.code),
    ['META_ADVANTAGE_CREATIVE_FEATURE_UNAVAILABLE', 'META_ADVANTAGE_CREATIVE_CHOICE_REQUIRED'],
  );
  e = caught(() =>
    validateMetaCreativeFeatures({creative_features_spec: {image_touchups: {}}}, '/v25.0/act_1/adcreatives'),
  );
  together(e, 'WRITE_CONTRACT_UNAVAILABLE', [], 2);
});

test('Meta creative: an unsupported field and a missing identity together, the first rule gives the code', () => {
  const e = caught(() => validateMetaCreative({bogus: 1}, '/v26.0/act_1/adcreatives'));
  together(e, 'WRITE_CONTRACT_UNAVAILABLE', ['request', 'identity'], 2);
  assert.deepEqual(codesOf(e), {request: 'WRITE_CONTRACT_UNAVAILABLE', identity: 'CREATIVE_INPUT_REQUIRED'});
});

test('Meta asset feed spec: unsupported key, image hash, video id and a non-https thumbnail together', () => {
  const e = caught(() =>
    validateMetaAssetFeedSpec({
      images: [{hash: 'bad'}],
      videos: [{video_id: 'x', thumbnail_url: 'http://x.example/a.png'}],
      bogus: 1,
    }),
  );
  together(
    e,
    'WRITE_CONTRACT_UNAVAILABLE',
    [
      'asset_feed_spec',
      'asset_feed_spec.images[0].hash',
      'asset_feed_spec.videos[0].video_id',
      'asset_feed_spec.videos[0].thumbnail_url',
    ],
    4,
  );
  assert.equal(codesOf(e)['asset_feed_spec.videos[0].thumbnail_url'], 'DESTINATION_REQUIRED');
});

test('Meta catalog creative: set id, destination link and a value together', () => {
  const e = caught(() =>
    validateMetaProductSetCreative({
      product_set_id: 'x',
      object_story_spec: {template_data: {link: 'http://x.example', message: ' '}},
    }),
  );
  together(e, 'CREATIVE_INPUT_REQUIRED', ['product_set_id', 'object_story_spec.template_data.link'], 3);
  assert.equal(codesOf(e)['object_story_spec.template_data.link'], 'DESTINATION_REQUIRED');
});

test('Meta Page story link data and its call to action value: every key judged, the nested list flattened', () => {
  const e = caught(() =>
    validateMetaPageStory({
      page_id: '123',
      link_data: {
        message: ' ',
        call_to_action: {type: 'LEARN_MORE', value: {link: 'http://y.example', bogus: 1, lead_gen_form_id: 'zz'}},
      },
    }),
  );
  together(e, 'CREATIVE_INPUT_REQUIRED', [], 4);
  const codes = e.details.violations.map(v => v.code).sort();
  assert.deepEqual(codes, [
    'CREATIVE_INPUT_REQUIRED',
    'CREATIVE_INPUT_REQUIRED',
    'DESTINATION_REQUIRED',
    'WRITE_CONTRACT_UNAVAILABLE',
  ]);
});

test('Google write shape: paused creation, enable_local, partial failure and a null operation together', () => {
  const expect = (record, key, values) => {
    if (!values.includes(record[key]))
      throw new MirrorError('PAUSED_CREATION_REQUIRED', 'paused', {field: key, allowed: values});
  };
  const e = caught(() =>
    googleWriteShape(
      {path: '/v23/customers/123/campaigns:mutate', action: 'x'},
      {
        operations: [
          {create: {name: 'c'}},
          {
            create: {
              status: 'PAUSED',
              advertising_channel_type: 'SHOPPING',
              shopping_setting: {enable_local: false},
            },
          },
          null,
        ],
        partial_failure: true,
      },
      expect,
    ),
  );
  together(
    e,
    'PAUSED_CREATION_REQUIRED',
    ['status', 'operations[1].create.shopping_setting.enable_local', 'partial_failure', 'operations[2]'],
    4,
  );
  assert.equal(codesOf(e)['operations[2]'], 'INVALID_MUTATION');
});

test('Meta existing posts input: an unknown action and an alias conflict together; ids and limit are judged', () => {
  let e = caught(() => metaPostInput({action: 'NOPE', account_id: '1', page_id: '2', pageId: '3'}));
  together(e, 'INVALID_META_POST_INPUT', ['action', 'page_id'], 2);
  assert.equal(codesOf(e).page_id, 'CONFLICTING_PARAMETER');
  e = caught(() => metaPostInput({action: 'GET_PAGE_POSTS', account_id: 'x', page_id: 'y', limit: 500}));
  together(e, 'INVALID_META_POST_INPUT', ['account_id', 'page_id', 'limit'], 3);
});

test('review fixes: bidding events keep the old first refusal (description before scope)', () => {
  const e = together(
    caught(() => biddingEvent({description: 'x'.repeat(2049), scope: 'WORLD'})),
    'INVALID_BIDDING_EVENT',
    ['description', 'scope'],
    2,
  );
  assert.equal(e.details.field, 'description');
  assert.match(e.message, /Descriptions use at most 2048/);
});

test('review fixes: an X operation of another type has the type violation alone', () => {
  const e = caught(() =>
    assertXEntityBatch({
      ...base,
      gateway: 'x_ads_native_action',
      method: 'POST',
      path: '/12/batch/accounts/acc1/campaigns',
      accountId: 'acc1',
      body: [
        {operation_type: 'Create', params: {funding_instrument_id: 'abc', name: 'n', entity_status: 'PAUSED'}},
        {operation_type: 'Update', params: {campaign_id: 'c1', name: 'B'}},
      ],
    }),
  );
  alone(e, 'INVALID_X_ENTITY_BATCH', 'operation 1.operation_type');
});

test('review fixes: the X state check of an update judges both item rules', () => {
  const plan = {
    ...base,
    gateway: 'x_ads_native_action',
    method: 'POST',
    path: '/12/batch/accounts/acc1/line_items',
    accountId: 'acc1',
    body: [
      {
        operation_type: 'Update',
        params: {
          line_item_id: 'abc',
          bid_strategy: 'AUTO',
          bid_amount_local_micro: 5000000,
          daily_budget_amount_local_micro: 9000000,
          total_budget_amount_local_micro: 1000000,
        },
      },
    ],
  };
  const e = caught(() =>
    xEntityBatchPrerequisites(plan, [{account: {}, parents: {}, entities: {eabc: {present: true}}}]),
  );
  together(e, 'INVALID_X_ENTITY_BATCH', [], 2);
});

test('review fixes: a feed that was refused is not also called a second source of a catalog creative', () => {
  const e = caught(() =>
    validateMetaCreative(
      {
        asset_feed_spec: {optimization_type: 'FORMAT_AUTOMATON', ad_formats: ['COLLECTION']},
        product_set_id: '123',
        object_story_spec: {page_id: '1', template_data: {link: 'https://a.example'}},
      },
      '/v26.0/act_1/adcreatives',
    ),
  );
  const messages = (e.details.violations ?? [{message: e.message}]).map(v => v.message).join(' | ');
  assert.doesNotMatch(messages, /its own source|story holds only/);
});

test('review fixes: a link_data that is no object does not also ask for a link', () => {
  const e = caught(() =>
    validateMetaCreative({object_story_spec: {page_id: '123', link_data: true}}, '/v26.0/act_1/adcreatives'),
  );
  assert.equal(e.details.missing_fields, undefined);
  assert.ok(!(e.details.violations ?? []).some(v => v.field === 'identity'));
});

test('review fixes: a creative feature list over the limit is refused with the limit alone', () => {
  const spec = Object.fromEntries(Array.from({length: 201}, (_, i) => ['f' + i, {enroll_status: 'OPT_OUT'}]));
  spec.bogus_feature = {};
  const e = caught(() => validateMetaCreativeFeatures({creative_features_spec: spec}, '/v26.0/act_1/adcreatives'));
  alone(e, 'WRITE_CONTRACT_UNAVAILABLE');
  assert.equal(e.details.limit, 200);
});

test('review fixes: the account scope is never collected, whatever the set default is', () => {
  const scope = () => {
    throw new MirrorError('ACCOUNT_SCOPE_MISMATCH', 'scope', {field: 'account_id'});
  };
  const set = violationSet('ACCOUNT_SCOPE_MISMATCH');
  assert.throws(
    () => set.rule('y', scope),
    err => err.code === 'ACCOUNT_SCOPE_MISMATCH',
  );
  const named = violationSet('CODE_A', ['ACCOUNT_SCOPE_MISMATCH']);
  assert.throws(
    () => named.rule('y', scope),
    err => err.code === 'ACCOUNT_SCOPE_MISMATCH',
  );
  assert.equal(named.found.length, 0);
});

test('review fixes: a custom product page with an extra key and a bad link reports both', () => {
  together(
    caught(() => assertCustomProductPages([{custom_product_page_url: 'http://x.example', foo: 1}])),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    ['custom_product_page_list', 'custom_product_page_list/custom_product_page_url'],
    2,
  );
});

test('TikTok ad group custom conversion: every field it needs is judged together', () => {
  together(
    caught(() =>
      tiktokAdgroupConversion({
        gateway: 'tiktok_native_action',
        method: 'POST',
        path: '/v1.3/adgroup/create/',
        body: {custom_conversion_id: 'abc', app_id: '1', optimization_goal: 'CLICK'},
      }),
    ),
    'INVALID_TIKTOK_CUSTOM_CONVERSION',
    ['custom_conversion_id', 'pixel_id', 'optimization_goal', 'optimization_event'],
    5,
  );
});
