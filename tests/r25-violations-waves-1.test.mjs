import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {metaPrefix} from '../dist/src/meta-version.js';
import {assertGoogleDrafts} from '../dist/src/google-campaign-drafts.js';
import {assertGoogleSmart} from '../dist/src/google-smart-campaign-settings.js';
import {assertLinkedInLeadForm} from '../dist/src/linkedin-lead-forms.js';
import {assertLinkedInDSC} from '../dist/src/linkedin-posts.js';
import {assertLinkedInDelete} from '../dist/src/linkedin-entity-deletes.js';
import {assertMetaBudgetSchedule} from '../dist/src/meta-budget-schedules.js';
import {assertMetaRule} from '../dist/src/meta-ad-rules.js';
import {assertMetaCopy} from '../dist/src/meta-copies.js';
import {assertMetaObject} from '../dist/src/meta-object-edits.js';
import {assertMetaImage} from '../dist/src/meta-ad-images.js';
import {assertMetaVideo} from '../dist/src/meta-ad-videos.js';
import {assertMicrosoftCriteria} from '../dist/src/microsoft-campaign-criteria.js';
import {assertRedditCreative} from '../dist/src/reddit-creative-writes.js';
import {assertRedditPostCreation} from '../dist/src/reddit-post-creation.js';
import {assertSnapchatSpec} from '../dist/src/snapchat-targeting-specs.js';
import {validateSnapTargeting} from '../dist/src/snapchat-adsquad-targeting.js';
import {assertTiktokEntityStatus} from '../dist/src/tiktok-entity-status.js';
import {assertTiktokBudget} from '../dist/src/tiktok-budgets.js';
import {assertTiktokSmartPlusMaterialStatus} from '../dist/src/tiktok-smart-plus-material-status.js';
import {assertTiktokSmartPlusStatus} from '../dist/src/tiktok-smart-plus-status.js';
import {assertTiktokSmartPlusBudget} from '../dist/src/tiktok-smart-plus-budgets.js';
import {assertTiktokComments} from '../dist/src/tiktok-ad-comments.js';
import {assertTiktokSmartPlusCampaign} from '../dist/src/tiktok-smart-plus-campaigns.js';
import {assertTiktokSmartPlusAdgroup} from '../dist/src/tiktok-smart-plus-adgroups.js';
import {assertXCreative} from '../dist/src/x-creative-writes.js';
import {assertXTargeting} from '../dist/src/x-targeting-writes.js';

// r25-violations-waves-1: the most-used create and update families answer every broken independent rule at once, with their own code,
// and each entry names its field. Every test sends two or more independent violations and expects them together (a throw-first
// mutant of the function answers one, so each test kills its own mutant).
const caught = fn => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  assert.fail('expected a refusal');
};
const fieldsOf = e => e.details.violations.map(v => v.field);
const together = (fn, code, expected, first) => {
  const e = caught(fn);
  assertRefused(e, code);
  assert.ok(Array.isArray(e.details.violations), 'violations listed: ' + e.message);
  assert.equal(e.details.violations_count, e.details.violations.length);
  assert.ok(e.details.violations_count >= 2, 'two or more violations');
  for (const f of expected) assert.ok(fieldsOf(e).includes(f), f + ' missing from ' + fieldsOf(e).join(', '));
  if (first !== undefined) assert.equal(e.details.field, first, 'first violation');
  assert.ok(e.details.violations.every(v => v.message && v.field !== undefined));
  return e;
};
const base = {query: {}, headers: {}};

test('Google campaign drafts: query override, partialFailure and validateOnly together', () => {
  const plan = {
    ...base,
    gateway: 'google_ads_native_action',
    method: 'POST',
    path: '/v23/customers/123/campaignDrafts:mutate',
    accountId: '123',
    action: 'x',
    query: {a: '1'},
    body: {operations: [], partialFailure: true, validateOnly: true},
  };
  together(
    () => assertGoogleDrafts(plan),
    'INVALID_GOOGLE_CAMPAIGN_DRAFT',
    ['query', 'partialFailure', 'validateOnly'],
    'query',
  );
});

test('Google Smart campaign settings: the same three plus a bad operation', () => {
  const plan = {
    ...base,
    gateway: 'google_ads_native_action',
    method: 'POST',
    path: '/v23/customers/123/smartCampaignSettings:mutate',
    accountId: '123',
    query: {a: '1'},
    body: {operations: [{update: {resourceName: 'x'}, updateMask: 'zz'}], partialFailure: true},
  };
  together(
    () => assertGoogleSmart(plan),
    'INVALID_GOOGLE_SMART_CAMPAIGN_SETTING',
    ['query', 'partialFailure', 'operations[0]'],
    'query',
  );
});

test('LinkedIn lead form: headers, query, name and state together', () => {
  const plan = {
    ...base,
    gateway: 'linkedin_native_action',
    method: 'POST',
    path: '/rest/leadForms',
    accountId: '123',
    query: {a: '1'},
    body: {name: ' ', state: 'PUBLISHED'},
  };
  together(
    () => assertLinkedInLeadForm(plan),
    'INVALID_LINKEDIN_LEAD_FORM',
    ['headers', 'query', 'name', 'state'],
    'headers',
  );
});

test('LinkedIn DSC post: author, commentary and distribution together', () => {
  const plan = {...base, accountId: '123', body: {commentary: ''}};
  together(() => assertLinkedInDSC(plan), 'INVALID_LINKEDIN_DSC', ['author', 'commentary', 'distribution']);
});

test('LinkedIn batch deletion: headers, method and query together', () => {
  const plan = {
    ...base,
    gateway: 'linkedin_native_action',
    method: 'DELETE',
    path: '/rest/adAccounts/123/adCampaignGroups',
    accountId: '123',
    query: {ids: 'List(1)', other: '1'},
  };
  together(
    () => assertLinkedInDelete(plan),
    'INVALID_LINKEDIN_BATCH_DELETE',
    ['headers', 'restli_method', 'query'],
    'headers',
  );
});

test('Meta budget schedule: type, value and a missing time together', () => {
  const plan = {
    ...base,
    gateway: 'meta_native_action',
    action: 'meta_campaign_id_budget_schedules_create',
    method: 'POST',
    path: metaPrefix + '123/budget_schedules',
    accountId: '1234',
    body: {budget_value: 0, budget_value_type: 'X', time_start: 1},
  };
  together(() => assertMetaBudgetSchedule(plan), 'INVALID_META_BUDGET_SCHEDULE', [
    'budget_value_type',
    'budget_value',
    'time_end',
  ]);
});

test('Meta ad rule: a delete with a query and a body, and a create with broken specs', () => {
  const del = {
    ...base,
    gateway: 'meta_native_action',
    action: 'meta_ad_rule_id_delete',
    method: 'DELETE',
    path: metaPrefix + '123',
    query: {a: '1'},
    body: {x: 1},
  };
  together(() => assertMetaRule(del), 'INVALID_META_AD_RULE', ['query', 'body'], 'query');
  const create = {
    ...base,
    gateway: 'meta_native_action',
    action: 'meta_ad_account_id_adrules_library_create',
    method: 'POST',
    path: metaPrefix + 'act_123/adrules_library',
    body: {
      name: ' ',
      status: 'X',
      evaluation_spec: {evaluation_type: 'Z', filters: [{field: 'a b!', value: {}, operator: 'X'}]},
      execution_spec: {execution_type: 'PING_ENDPOINT'},
    },
  };
  together(() => assertMetaRule(create), 'INVALID_META_AD_RULE', [
    'name',
    'status',
    'evaluation_type',
    'filters[0].operator',
    'execution_type',
  ]);
});

test('Meta ad rule schedule: type and entries together', () => {
  const plan = {
    ...base,
    gateway: 'meta_native_action',
    action: 'meta_ad_account_id_adrules_library_create',
    method: 'POST',
    path: metaPrefix + 'act_123/adrules_library',
    body: {
      name: 'r',
      status: 'ENABLED',
      evaluation_spec: {evaluation_type: 'SCHEDULE', filters: [{field: 'entity_type', value: 'AD', operator: 'EQUAL'}]},
      execution_spec: {execution_type: 'NOTIFICATION'},
      schedule_spec: {schedule_type: 'CUSTOM', schedule: [5, {start_minute: 7}]},
    },
  };
  // two broken CUSTOM entries: only checkSchedule's own entry rule gives both
  const e = together(() => assertMetaRule(plan), 'INVALID_META_AD_RULE', ['schedule']);
  assert.equal(fieldsOf(e).filter(f => f === 'schedule').length, 2);
});

test('Meta ad rule execution: two broken options come back as two violations', () => {
  const plan = {
    ...base,
    gateway: 'meta_native_action',
    action: 'meta_ad_account_id_adrules_library_create',
    method: 'POST',
    path: metaPrefix + 'act_123/adrules_library',
    body: {
      name: 'r',
      status: 'ENABLED',
      evaluation_spec: {evaluation_type: 'SCHEDULE', filters: [{field: 'entity_type', value: 'AD', operator: 'EQUAL'}]},
      execution_spec: {execution_type: 'NOTIFICATION', execution_options: [5, 6]},
      schedule_spec: {schedule_type: 'DAILY'},
    },
  };
  const e = together(() => assertMetaRule(plan), 'INVALID_META_AD_RULE', ['execution_options']);
  assert.equal(fieldsOf(e).filter(f => f === 'execution_options').length, 2);
});

// S1 (review of 2179c23d): a collected rule never crashes on input an earlier rule refused.
const metaRulePlan = body => ({
  ...base,
  gateway: 'meta_native_action',
  action: 'meta_ad_account_id_adrules_library_create',
  method: 'POST',
  path: metaPrefix + 'act_123/adrules_library',
  body: {name: 'r', status: 'ENABLED', execution_spec: {execution_type: 'NOTIFICATION'}, ...body},
});
const lone = (fn, code, field) => {
  const e = caught(fn);
  assertRefused(e, code);
  assert.equal(e.details.violations, undefined, 'one violation, not a list: ' + e.message);
  assert.equal(e.details.field, field);
};
test('S1: a null filter and a null lead form question are refused, not crashes', () => {
  const e = caught(() =>
    assertMetaRule(
      metaRulePlan({
        evaluation_spec: {evaluation_type: 'SCHEDULE', filters: [null]},
        schedule_spec: {schedule_type: 'DAILY'},
      }),
    ),
  );
  assertRefused(e, 'INVALID_META_AD_RULE');
  assert.ok(fieldsOf(e).includes('filters[0]') || e.details.field === 'filters[0]');
  const plan = {
    ...base,
    gateway: 'reddit_native_action',
    method: 'POST',
    path: '/api/v3/ad_accounts/1/lead_gen_forms',
    accountId: '1',
    body: {data: {name: 'n', prompt: 'p', privacy_link: 'https://a.example/p', questions: [null]}},
  };
  const r = caught(() => assertRedditCreative(plan));
  assertRefused(r, 'INVALID_REDDIT_MUTATION');
  assert.equal(r.details.field, 'questions');
});

// S2 (review of 2179c23d): a refused discriminator says so once; the rules that read it are not judged.
const specs = {
  evaluation_spec: {evaluation_type: 'SCHEDULE', filters: [{field: 'entity_type', value: 'AD', operator: 'EQUAL'}]},
  schedule_spec: {schedule_type: 'DAILY'},
};
test('S2 Meta: a mistyped evaluation type, schedule type, execution type and trigger type give one violation each', () => {
  lone(
    () =>
      assertMetaRule(
        metaRulePlan({
          ...specs,
          evaluation_spec: {...specs.evaluation_spec, evaluation_type: 'schedule', trigger: {type: 'X'}},
        }),
      ),
    'INVALID_META_AD_RULE',
    'evaluation_type',
  );
  lone(
    () => assertMetaRule(metaRulePlan({...specs, schedule_spec: {schedule_type: 'custom', schedule: [{days: [1]}]}})),
    'INVALID_META_AD_RULE',
    'schedule_type',
  );
  lone(
    () =>
      assertMetaRule(
        metaRulePlan({
          ...specs,
          execution_spec: {
            execution_type: 'bogus',
            execution_options: [{field: 'user_ids', value: [1], operator: 'EQUAL'}],
          },
        }),
      ),
    'INVALID_META_AD_RULE',
    'execution_type',
  );
  lone(
    () =>
      assertMetaRule(
        metaRulePlan({
          ...specs,
          evaluation_spec: {evaluation_type: 'TRIGGER', filters: specs.evaluation_spec.filters, trigger: {type: 'X'}},
          schedule_spec: undefined,
        }),
      ),
    'INVALID_META_AD_RULE',
    'trigger.type',
  );
});

test('S2 Reddit legacy post: a mistyped type gives one violation', () => {
  const legacy = {...base, gateway: 'reddit_native_action', method: 'POST', path: '/api/v3/profiles/abc/posts'};
  lone(
    () => assertRedditPostCreation(legacy, {allow_comments: true, type: 'TEXTT', headline: 'h'}),
    'INVALID_REDDIT_MUTATION',
    'type',
  );
});

test('S2 Snapchat: an unknown operation gives one violation, not an extra "no location"', () => {
  const plan = {
    ...base,
    gateway: 'snapchat_native_action',
    method: 'PUT',
    path: '/v1/adsquads/abc/targeting_specs',
    body: {targeting_specs: [{id: 'x', type: 'GEO', geos: [{country_code: 'US', operation: 'include'}]}]},
  };
  lone(() => assertSnapchatSpec(plan), 'INVALID_SNAPCHAT_TARGETING_SPEC', 'geos[0].operation');
  lone(
    () => validateSnapTargeting({geos: [{country_code: 'US', operation: 'include'}]}),
    'INVALID_SNAPCHAT_TARGETING',
    'geos[0].operation',
  );
  lone(() => validateSnapTargeting({geos: 'x'}), 'INVALID_SNAPCHAT_TARGETING', 'geos');
});

test('S2 X: components under a legacy conversation card are refused once, as a key the route does not take', () => {
  const plan = {
    ...base,
    gateway: 'x_ads_native_action',
    method: 'PUT',
    path: '/12/accounts/abc/cards/image_conversation/abc',
    body: {name: 'ok', components: []},
  };
  lone(() => assertXCreative(plan), 'INVALID_X_CREATIVE', 'components');
});

test('S2 TikTok Smart+ campaign: a mistyped objective gives one violation', () => {
  lone(
    () =>
      assertTiktokSmartPlusCampaign(
        {...base, accountId: '123'},
        {
          request_id: '1',
          operation_status: 'DISABLE',
          objective_type: 'web_conversions',
          sales_destination: 'WEBSITE',
          campaign_name: 'n',
          budget_optimize_on: true,
          budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
          budget: 10,
        },
      ),
    'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN',
    'objective_type',
  );
});

test('S2 TikTok Smart+ ad group: a mistyped goal adds no bid, billing, event or message-set sentences', () => {
  const plan = {
    ...base,
    gateway: 'tiktok_native_action',
    method: 'POST',
    path: '/v1.3/smart_plus/adgroup/create/',
    accountId: '123',
  };
  const absent = (body, banned) => {
    const e = caught(() => assertTiktokSmartPlusAdgroup(plan, {advertiser_id: '123', ...body}));
    assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP');
    const f = e.details.violations ? fieldsOf(e) : [e.details.field];
    for (const b of banned) assert.ok(!f.includes(b), b + ' must not be judged: ' + f.join(', '));
    assert.ok(f.includes('optimization_goal'), 'the goal itself is refused: ' + f.join(', '));
  };
  absent({promotion_type: 'WEBSITE', optimization_goal: 'click', bid_price: 1, billing_event: 'CPC'}, [
    'billing_event',
    'bid_price',
    'conversion_bid_price',
    'bid_type',
  ]);
  absent({promotion_type: 'APP_ANDROID', optimization_goal: 'install', app_id: '123'}, ['optimization_event']);
  // the phone ad group refuses a website field on its own; the "MESSAGE for the CONVERSATION goal" sentence reads the goal and is not judged
  const phone = caught(() =>
    assertTiktokSmartPlusAdgroup(plan, {
      advertiser_id: '123',
      promotion_type: 'LEAD_GEN_CLICK_TO_CALL',
      optimization_goal: 'X',
      optimization_event: 'MESSAGE',
    }),
  );
  assert.ok(phone.details.violations.every(v => !/CONVERSATION goal/.test(v.message)));
  absent(
    {
      promotion_type: 'LEAD_GEN_CLICK_TO_SOCIAL_MEDIA_APP_MESSAGE',
      optimization_goal: 'X',
      messaging_app_type: 'MESSENGER',
      messaging_app_account_id: '123',
      message_event_set_id: '123',
    },
    ['message_event_set_id'],
  );
});

test('Meta copy: status, deep_copy and a target together', () => {
  const plan = {
    ...base,
    gateway: 'meta_native_action',
    action: 'meta_ad_set_id_copies_copy',
    method: 'POST',
    path: '/v25.0/123/copies',
  };
  together(
    () => assertMetaCopy(plan, {status_option: 'ACTIVE', deep_copy: 'yes', campaign_id: 'x'}),
    'INVALID_META_COPY',
    ['status_option', 'deep_copy', 'campaign_id'],
    'status_option',
  );
});

test('Meta audience rename: name and description together', () => {
  const plan = {
    ...base,
    gateway: 'meta_native_action',
    action: 'meta_custom_audience_update',
    method: 'POST',
    path: metaPrefix + '123',
    accountId: '1234',
    query: {a: '1'},
    body: {name: ' ', description: 5},
  };
  together(() => assertMetaObject(plan), 'INVALID_META_OBJECT_EDIT', ['query', 'name', 'description'], 'query');
});

test('Meta image deletion: body, query and hash together', () => {
  const plan = {
    ...base,
    gateway: 'meta_native_action',
    method: 'DELETE',
    path: metaPrefix + 'act_1234/adimages',
    accountId: '1234',
    headers: {'X-Other': '1'},
    query: {hash: 'zz', other: '1'},
  };
  together(() => assertMetaImage(plan), 'INVALID_META_AD_IMAGE', ['body', 'query', 'hash'], 'body');
});

test('Meta video removal: body, query and video_id together', () => {
  const plan = {
    ...base,
    gateway: 'meta_native_action',
    method: 'DELETE',
    path: metaPrefix + 'act_1234/advideos',
    accountId: '1234',
    headers: {'X-Other': '1'},
    query: {video_id: 'zz', other: '1'},
  };
  together(() => assertMetaVideo(plan), 'INVALID_META_AD_VIDEO', ['body', 'query', 'video_id'], 'body');
});

test('Microsoft location criteria: criterion type and rows together', () => {
  const plan = {...base, method: 'POST', body: {CriterionType: 'Location', CampaignCriterions: 'bad'}};
  together(
    () => assertMicrosoftCriteria(plan),
    'INVALID_MICROSOFT_REQUEST',
    ['CriterionType', 'CampaignCriterions'],
    'CriterionType',
  );
});

test('Reddit lead form: name, prompt and privacy link together', () => {
  const plan = {
    ...base,
    gateway: 'reddit_native_action',
    method: 'POST',
    path: '/api/v3/ad_accounts/1/lead_gen_forms',
    accountId: '1',
    body: {data: {name: ' ', prompt: ' ', privacy_link: 'x', questions: []}},
  };
  together(() => assertRedditCreative(plan), 'INVALID_REDDIT_MUTATION', [
    'name',
    'prompt',
    'privacy_link',
    'questions',
  ]);
});

test('Reddit post creation: allow_comments and type together, and a structured image with a bad asset', () => {
  const legacy = {...base, gateway: 'reddit_native_action', method: 'POST', path: '/api/v3/profiles/abc/posts'};
  together(
    () =>
      assertRedditPostCreation(legacy, {allow_comments: 'x', type: 'BAD', headline: ' ', body: '', is_richtext: 'x'}),
    'INVALID_REDDIT_MUTATION',
    ['allow_comments', 'type', 'headline', 'body', 'is_richtext'],
    'allow_comments',
  );
  const structured = {
    ...base,
    gateway: 'reddit_native_action',
    method: 'POST',
    path: '/api/v3/profiles/abc/structured_posts/jobs',
  };
  together(
    () =>
      assertRedditPostCreation(structured, {
        allow_comments: true,
        creative: {type: 'IMAGE', headline: 'h', image: {media: {type: 'BAD', url: 'x'}, name: ' '}, destination: 5},
      }),
    'INVALID_REDDIT_MUTATION',
    ['creative.image.media.type', 'creative.image.name', 'creative.destination'],
  );
});

test('Snapchat targeting spec: query, country and operation together', () => {
  const plan = {
    ...base,
    gateway: 'snapchat_native_action',
    method: 'PUT',
    path: '/v1/adsquads/abc/targeting_specs',
    query: {a: '1'},
    body: {targeting_specs: [{id: 'x', type: 'GEO', geos: [{country_code: 'USA', operation: 'MAYBE'}]}]},
  };
  together(() => assertSnapchatSpec(plan), 'INVALID_SNAPCHAT_TARGETING_SPEC', [
    'query',
    'geos[0].country_code',
    'geos[0].operation',
  ]);
});

test('Snapchat ad squad targeting: dimension rules together', () => {
  together(
    () =>
      validateSnapTargeting({
        regulated_content: 'x',
        geos: [{country_code: 'USA', operation: 'MAYBE'}],
        devices: [{os_type: 'PALM'}],
      }),
    'INVALID_SNAPCHAT_TARGETING',
    ['regulated_content', 'geos[0].country_code', 'devices[0].os_type'],
    'regulated_content',
  );
});

test('TikTok entity status: query, IDs and status together', () => {
  const plan = {
    ...base,
    gateway: 'tiktok_native_action',
    method: 'POST',
    path: '/v1.3/campaign/status/update/',
    accountId: '123',
    query: {a: '1'},
    body: {advertiser_id: '123', campaign_ids: [], operation_status: 'X'},
  };
  together(
    () => assertTiktokEntityStatus(plan),
    'INVALID_TIKTOK_STATUS',
    ['query', 'campaign_ids', 'operation_status'],
    'query',
  );
});

test('TikTok ad group budgets: advertiser and rows together', () => {
  together(
    () => assertTiktokBudget({...base, accountId: '123'}, {advertiser_id: '999', budget: []}),
    'INVALID_TIKTOK_BUDGET',
    ['advertiser_id', 'budget'],
    'advertiser_id',
  );
});

test('TikTok Smart+ creative status: four fields together', () => {
  together(
    () =>
      assertTiktokSmartPlusMaterialStatus(
        {...base, accountId: '123'},
        {advertiser_id: '999', smart_plus_ad_id: 'x', ad_material_ids: [], operation_status: 'X'},
      ),
    'INVALID_TIKTOK_SMART_PLUS_MATERIAL_STATUS',
    ['advertiser_id', 'smart_plus_ad_id', 'ad_material_ids', 'operation_status'],
    'advertiser_id',
  );
});

test('TikTok Smart+ status: advertiser, IDs and status together', () => {
  const body = {advertiser_id: '999', campaign_ids: [], operation_status: 'X'};
  const plan = {
    ...base,
    gateway: 'tiktok_native_action',
    method: 'POST',
    path: '/v1.3/smart_plus/campaign/status/update/',
    accountId: '123',
    body,
  };
  together(
    () => assertTiktokSmartPlusStatus(plan, body),
    'INVALID_TIKTOK_SMART_PLUS_STATUS',
    ['advertiser_id', 'campaign_ids', 'operation_status'],
    'advertiser_id',
  );
});

test('TikTok Smart+ budgets: advertiser and rows together', () => {
  together(
    () => assertTiktokSmartPlusBudget({...base, accountId: '123'}, {advertiser_id: '999', budget: []}),
    'INVALID_TIKTOK_SMART_PLUS_BUDGET',
    ['advertiser_id', 'budget'],
    'advertiser_id',
  );
});

test('TikTok comments: IDs, operation and scope together; the scope names its own rules', () => {
  const plan = {
    ...base,
    gateway: 'tiktok_native_action',
    method: 'POST',
    path: '/v1.3/comment/status/update/',
    accountId: '123',
    body: {advertiser_id: '123', comment_ids: [], operation: 'X', ad_type: 'Z'},
    tiktokCommentScope: {search_field: 'X', search_value: 'x', start_time: '2020-01-01', end_time: '2020-01-02'},
  };
  together(() => assertTiktokComments(plan), 'INVALID_TIKTOK_COMMENT', [
    'comment_ids',
    'operation',
    'ad_type',
    'comment_scope.search_field',
    'comment_scope.search_value',
  ]);
});

test('TikTok Smart+ campaign: the impossible TRAFFIC objective comes first, with the broken fields after it', () => {
  const e = together(
    () =>
      assertTiktokSmartPlusCampaign(
        {...base, accountId: '123'},
        {request_id: 'x', operation_status: 'X', objective_type: 'TRAFFIC', campaign_name: ' '},
      ),
    'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN',
    ['objective_type', 'request_id', 'operation_status', 'campaign_name'],
    'objective_type',
  );
  assert.equal(e.details.impossible_count, 1);
});

test('TikTok Smart+ ad group: identity fields, an app ad group and a website lead ad group', () => {
  const plan = {
    ...base,
    gateway: 'tiktok_native_action',
    method: 'POST',
    path: '/v1.3/smart_plus/adgroup/create/',
    accountId: '123',
  };
  together(
    () => assertTiktokSmartPlusAdgroup(plan, {advertiser_id: '999', request_id: 'x', campaign_id: 'x'}),
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    ['advertiser_id', 'request_id', 'campaign_id'],
    'advertiser_id',
  );
  together(
    () =>
      assertTiktokSmartPlusAdgroup(plan, {
        advertiser_id: '123',
        promotion_type: 'APP_ANDROID',
        optimization_goal: 'X',
        app_id: 'x',
      }),
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    ['optimization_goal', 'app_id'],
  );
  together(
    () =>
      assertTiktokSmartPlusAdgroup(plan, {
        advertiser_id: '123',
        promotion_type: 'LEAD_GENERATION',
        promotion_target_type: 'EXTERNAL_WEBSITE',
        pixel_id: 'x',
        optimization_event: 'NOPE',
      }),
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    ['pixel_id', 'optimization_event'],
  );
  together(
    () =>
      assertTiktokSmartPlusAdgroup(plan, {
        advertiser_id: '123',
        promotion_type: 'LEAD_GEN_CLICK_TO_SOCIAL_MEDIA_APP_MESSAGE',
        optimization_goal: 'CONVERSATION',
        messaging_app_type: 'MESSENGER',
        message_event_set_id: 'x',
      }),
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    ['messaging_app_account_id', 'message_event_set_id'],
  );
});

test('X creative: card name and components together; promotion fields together', () => {
  const card = {
    ...base,
    gateway: 'x_ads_native_action',
    method: 'POST',
    path: '/12/accounts/abc/cards',
    body: {name: ' ', components: []},
  };
  together(() => assertXCreative(card), 'INVALID_X_CREATIVE', ['name', 'components']);
  const promo = {
    ...base,
    gateway: 'x_ads_native_action',
    method: 'POST',
    path: '/12/accounts/abc/promoted_tweets',
    body: {line_item_id: 'NOT VALID', tweet_ids: 'a,a'},
  };
  together(() => assertXCreative(promo), 'INVALID_X_CREATIVE', ['line_item_id', 'tweet_ids']);
});

test('X targeting criterion: type, value and operator together', () => {
  const plan = {
    ...base,
    gateway: 'x_ads_native_action',
    method: 'POST',
    path: '/12/accounts/abc/targeting_criteria',
    body: {line_item_id: 'abc', targeting_type: 'bad type', targeting_value: ' ', operator_type: 'XX'},
  };
  together(() => assertXTargeting(plan), 'INVALID_TARGETING_MUTATION', [
    'targeting_type',
    'targeting_value',
    'operator_type',
  ]);
});
