import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {assertTiktokRuleAudience, tiktokRuleAudiencePrerequisites} from '../dist/src/tiktok-rule-audiences.js';
import {ruleInputs} from '../dist/src/linkedin-conversion-rules.js';
import {assertMetaValueRule} from '../dist/src/meta-value-rules.js';
import {metaPrefix} from '../dist/src/meta-version.js';
import {assertGoogleValueRuleRecord} from '../dist/src/google-value-rules.js';
import {assertDV360LineItemBulk, dv360LineItemBulkPrerequisites} from '../dist/src/dv360-line-item-bulk-update.js';
import {assertSnapUpdate} from '../dist/src/snapchat-nested-updates.js';
import {assertTiktokAudienceEdit, tiktokAudienceEditPaths} from '../dist/src/tiktok-audience-edits.js';
import {assertMetaConversion} from '../dist/src/meta-custom-conversions.js';
import {assertCriteoCreative} from '../dist/src/criteo-creatives.js';
import {criteoPrefix} from '../dist/src/criteo-version.js';

// r25-violations-sweep: a family that judges independent rules answers every broken rule at once, with its own code, and each entry names its field.
const caught = fn => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  assert.fail('expected a refusal');
};
const fields = e => e.details.violations.map(v => v.field);
const together = (e, code, expected, first) => {
  assertRefused(e, code);
  // the first violation is the one the family refused first before (S4-5)
  assert.equal(e.details.field, first, 'first violation');
  assert.equal(e.details.violations_count, e.details.violations.length);
  for (const f of expected) assert.ok(fields(e).includes(f), f + ' missing from ' + fields(e).join(', '));
  assert.ok(e.details.violations.every(v => v.message && v.field));
};

test('TikTok audience by rule: name, sub type, retention and a bad rule come back together', () => {
  const plan = body => ({
    gateway: 'tiktok_native_action',
    method: 'POST',
    path: '/v1.3/dmp/custom_audience/rule/create/',
    query: {},
    accountId: '123',
    body: {advertiser_id: '123', audience_type: 'PIXEL', ...body},
  });
  const rule = {
    event_source_ids: ['7001'],
    retention_days: 30,
    filter_set: {operator: 'OR', filters: [{field: 'EVENT', operator: 'EQ', value: 'PAGE BROWSE'}]},
  };
  const good = {operator: 'OR', rules: [rule]};
  assertTiktokRuleAudience(plan({custom_audience_name: 'A', rule_spec: {inclusion_rule_set: good}}));
  const e = caught(() =>
    assertTiktokRuleAudience(
      plan({
        custom_audience_name: ' ',
        audience_sub_type: 'BAD',
        retention_in_days: 999,
        rule_spec: {inclusion_rule_set: {operator: 'OR', rules: [{...rule, retention_days: 5}]}},
      }),
    ),
  );
  together(
    e,
    'INVALID_TIKTOK_RULE_AUDIENCE',
    [
      'custom_audience_name',
      'audience_sub_type',
      'retention_in_days',
      'rule_spec.inclusion_rule_set.rules[0].retention_days',
    ],
    'custom_audience_name',
  );
  // one violation stays one refusal and now names its field
  const one = caught(() =>
    assertTiktokRuleAudience(plan({custom_audience_name: ' ', rule_spec: {inclusion_rule_set: good}})),
  );
  assertRefused(one, 'INVALID_TIKTOK_RULE_AUDIENCE');
  assert.equal(one.details.field, 'custom_audience_name');
  assert.equal(one.details.violations, undefined);
});

test('TikTok audience by rule state: an unknown pixel is refused with its ID (one state rule; a website audience names pixels only, never both kinds)', () => {
  const plan = {
    gateway: 'tiktok_native_action',
    method: 'POST',
    path: '/v1.3/dmp/custom_audience/rule/create/',
    query: {},
    accountId: '123',
    body: {
      advertiser_id: '123',
      audience_type: 'PIXEL',
      custom_audience_name: 'A',
      rule_spec: {
        inclusion_rule_set: {
          operator: 'OR',
          rules: [
            {
              event_source_ids: ['7999'],
              retention_days: 30,
              filter_set: {operator: 'OR', filters: [{field: 'EVENT', operator: 'EQ', value: 'PAGE BROWSE'}]},
            },
          ],
        },
      },
    },
  };
  assert.throws(
    () => tiktokRuleAudiencePrerequisites(plan, [{pixels: [{id: '1'}], adgroups: []}]),
    e => assertRefused(e, 'STATE_NOT_FOUND') && e.details.ids.includes('7999'),
  );
});

test('LinkedIn conversion rule: bad name, type and window are one refusal', () => {
  const plan = body => ({
    gateway: 'linkedin_native_action',
    method: 'POST',
    path: '/rest/conversions',
    query: {account: 'urn:li:sponsoredAccount:5'},
    headers: {'X-RestLi-Method': 'CREATE'},
    accountId: '5',
    body,
  });
  const e = caught(() => ruleInputs(plan({name: '', type: 'NOPE', postClickAttributionWindowSize: 3, enabled: 'yes'})));
  together(e, 'INVALID_CONVERSION_RULE', ['name', 'type', 'postClickAttributionWindowSize', 'enabled'], 'name');
  assert.throws(
    () => ruleInputs(plan({name: 'ok', type: 'LEAD', bogus: 1})),
    x => assertRefused(x, 'INVALID_CONVERSION_RULE') && x.details.field === 'body',
  );
});

test('Meta value rule set: name, an unknown key of a rule and a bad adjustment come back together', () => {
  const plan = body => ({
    gateway: 'meta_native_action',
    method: 'POST',
    action: 'meta_ad_account_id_value_rule_set_create',
    path: metaPrefix + 'act_9/value_rule_set',
    query: {},
    headers: {},
    accountId: '9',
    body,
  });
  const criteria = [
    {criteria_type: 'AGE', operator: 'CONTAINS', criteria_values: ['18-24'], criteria_value_types: ['NONE']},
  ];
  const e = caught(() =>
    assertMetaValueRule(
      plan({
        name: '',
        rules: [
          {name: 'a', adjust_sign: 'SIDEWAYS', adjust_value: 10, criterias: criteria},
          {name: 'b', adjust_sign: 'INCREASE', adjust_value: 10, criterias: [{criteria_type: 'NOPE'}]},
        ],
      }),
    ),
  );
  together(e, 'INVALID_META_VALUE_RULE', ['name', 'rules[0].adjust_sign'], 'name');
  assert.ok(fields(e).some(f => f.startsWith('rules[1].criterias[0]')));
});

test('Google conversion value rule: action, condition count and status come back together', () => {
  const e = caught(() =>
    assertGoogleValueRuleRecord(
      'conversionValueRules',
      {
        action: {operation: 'ADD', value: -1},
        deviceCondition: {deviceTypes: ['MOBILE']},
        audienceCondition: {userLists: []},
        status: 'GONE',
      },
      true,
      '1',
    ),
  );
  together(e, 'INVALID_GOOGLE_VALUE_RULE', ['action', 'audienceCondition', 'status'], 'action');
  const set = caught(() =>
    assertGoogleValueRuleRecord('conversionValueRuleSets', {dimensions: ['X'], attachmentType: 'NOPE'}, true, '1'),
  );
  together(set, 'INVALID_GOOGLE_VALUE_RULE', ['dimensions', 'attachmentType'], 'dimensions');
});

test('DV360 bulk line item update: ids, mask and values come back together; each blocked line item is listed', () => {
  const plan = body => ({
    gateway: 'dv360_native_action',
    method: 'POST',
    path: '/v4/advertisers/55/lineItems:bulkUpdate',
    query: {},
    headers: {},
    accountId: '55',
    body,
  });
  const e = caught(() =>
    assertDV360LineItemBulk(
      plan({lineItemIds: ['x'], updateMask: 'entityStatus', targetLineItem: {entityStatus: 'DRAFT'}}),
    ),
  );
  together(e, 'INVALID_DV360_LINE_ITEM_BULK', ['lineItemIds', 'targetLineItem.entityStatus'], 'lineItemIds');
  const ok = plan({
    lineItemIds: ['1', '2'],
    updateMask: 'entityStatus',
    targetLineItem: {entityStatus: 'ENTITY_STATUS_ACTIVE'},
  });
  const s = {
    lineItems: {
      1: {lineItemType: 'LINE_ITEM_TYPE_YOUTUBE_AND_PARTNERS_VIDEO', entityStatus: 'ENTITY_STATUS_PAUSED'},
      2: {lineItemType: 'X', entityStatus: 'ENTITY_STATUS_ARCHIVED'},
    },
  };
  const blocked = caught(() => dv360LineItemBulkPrerequisites(ok, [s]));
  assertRefused(blocked, 'INVALID_DV360_LINE_ITEM_BULK');
  assert.equal(blocked.details.violations.length, 2);
});

test('TikTok audience edit: id, sub type and name of an update come back together', () => {
  const e = caught(() =>
    assertTiktokAudienceEdit({
      gateway: 'tiktok_native_action',
      method: 'POST',
      path: tiktokAudienceEditPaths.update,
      query: {},
      accountId: '12',
      body: {advertiser_id: '12', custom_audience_id: 'x', custom_audience_name: ' ', audience_sub_type: 'NORMAL'},
    }),
  );
  together(
    e,
    'INVALID_TIKTOK_AUDIENCE_EDIT',
    ['custom_audience_id', 'custom_audience_name', 'audience_sub_type'],
    'custom_audience_id',
  );
});

test('TikTok audience edit: apply and delete routes judge their rules together', () => {
  const edit = (path, body) => ({
    gateway: 'tiktok_native_action',
    method: 'POST',
    path,
    query: {},
    accountId: '12',
    body: {advertiser_id: '12', ...body},
  });
  const apply = caught(() =>
    assertTiktokAudienceEdit(
      edit(tiktokAudienceEditPaths.apply, {custom_audience_id: 'x', adgroup_ids: [], action_mode: 'Apply'}),
    ),
  );
  together(
    apply,
    'INVALID_TIKTOK_AUDIENCE_EDIT',
    ['custom_audience_id', 'adgroup_ids', 'usage_mode'],
    'custom_audience_id',
  );
  const del = caught(() =>
    assertTiktokAudienceEdit(edit(tiktokAudienceEditPaths.delete, {custom_audience_ids: 'x', extra: 1})),
  );
  together(del, 'INVALID_TIKTOK_AUDIENCE_EDIT', ['body', 'custom_audience_ids'], 'body');
});

test('Meta custom conversion: name, pixel, rule and event type come back together', () => {
  const e = caught(() =>
    assertMetaConversion({
      gateway: 'meta_native_action',
      method: 'POST',
      path: metaPrefix + 'act_9/customconversions',
      query: {},
      headers: {},
      accountId: '9',
      body: {name: ' ', event_source_id: 'x', rule: 'not json', custom_event_type: 'NOPE'},
    }),
  );
  together(e, 'INVALID_META_CUSTOM_CONVERSION', ['name', 'event_source_id', 'rule', 'custom_event_type'], 'name');
});

test('Criteo creative: name, ids and variable list come back together', () => {
  const e = caught(() =>
    assertCriteoCreative({
      gateway: 'criteo_native_action',
      method: 'POST',
      action: 'criteo_creative_ops/CREATE_CREATIVE',
      path: criteoPrefix + '/accounts/5/creatives',
      query: {},
      headers: {},
      accountId: '5',
      body: {name: '', retailerId: 'x', templateId: 'y', templateVariableValues: 'z'},
    }),
  );
  together(e, 'INVALID_CRITEO_CREATIVE', ['name', 'retailerId', 'templateId', 'templateVariableValues'], 'name');
});

// --- review fixes (S2-1, S3-1 to S3-3, S4) ---
const impossibleFirst = (e, code, field, kind, count = 1) => {
  assertRefused(e, code);
  assert.equal(e.details.field, field, 'the impossible rule is first');
  assert.equal(e.details.impossible_count, count);
  const v = e.details.violations[0];
  assert.equal(v.kind, 'impossible');
  assert.ok(
    v.alternatives?.some(a => a.kind === kind && a.text),
    'alternative ' + kind,
  );
  assert.ok(e.details.violations.slice(count).every(x => x.kind === 'fixable'));
};

test('impossible rules come first with their alternatives (DV360, Google, TikTok, Meta, Snapchat)', () => {
  // DV360: a YouTube line item is found after an archived one
  const bulk = {
    gateway: 'dv360_native_action',
    method: 'POST',
    path: '/v4/advertisers/55/lineItems:bulkUpdate',
    query: {},
    headers: {},
    accountId: '55',
    body: {lineItemIds: ['1', '2'], updateMask: 'entityStatus', targetLineItem: {entityStatus: 'ENTITY_STATUS_ACTIVE'}},
  };
  const state = {
    lineItems: {
      1: {lineItemType: 'X', entityStatus: 'ENTITY_STATUS_ARCHIVED'},
      2: {lineItemType: 'LINE_ITEM_TYPE_YOUTUBE_AND_PARTNERS_VIDEO', entityStatus: 'ENTITY_STATUS_PAUSED'},
    },
  };
  impossibleFirst(
    caught(() => dv360LineItemBulkPrerequisites(bulk, [state])),
    'INVALID_DV360_LINE_ITEM_BULK',
    'lineItemIds',
    'api_limit',
  );
  // DV360: a draft status is the impossible one, found after a bad id list
  const draft = caught(() =>
    assertDV360LineItemBulk({
      ...bulk,
      body: {lineItemIds: ['x'], updateMask: 'entityStatus', targetLineItem: {entityStatus: 'ENTITY_STATUS_DRAFT'}},
    }),
  );
  impossibleFirst(draft, 'INVALID_DV360_LINE_ITEM_BULK', 'targetLineItem.entityStatus', 'api_limit');
  // Google: SET action after a bad status
  impossibleFirst(
    caught(() =>
      assertGoogleValueRuleRecord(
        'conversionValueRules',
        {status: 'GONE', action: {operation: 'SET', value: 1}},
        true,
        '1',
      ),
    ),
    'INVALID_GOOGLE_VALUE_RULE',
    'action',
    'not_qualified',
  );
  // TikTok rule audience: identity fields after a bad name
  const aud = body => ({
    gateway: 'tiktok_native_action',
    method: 'POST',
    path: '/v1.3/dmp/custom_audience/rule/create/',
    query: {},
    accountId: '123',
    body: {advertiser_id: '123', audience_type: 'PIXEL', ...body},
  });
  impossibleFirst(
    caught(() => assertTiktokRuleAudience(aud({custom_audience_name: ' ', identity_id: '9', rule_spec: {}}))),
    'INVALID_TIKTOK_RULE_AUDIENCE',
    'identity_id',
    'not_qualified',
  );
  // a lone identity field is one violation, not two (S4-2)
  const lone = caught(() =>
    assertTiktokRuleAudience(
      aud({
        custom_audience_name: 'A',
        identity_id: '9',
        rule_spec: {
          inclusion_rule_set: {
            operator: 'OR',
            rules: [
              {
                event_source_ids: ['1'],
                retention_days: 30,
                filter_set: {operator: 'OR', filters: [{field: 'EVENT', operator: 'EQ', value: 'PAGE BROWSE'}]},
              },
            ],
          },
        },
      }),
    ),
  );
  assert.equal(lone.details.violations, undefined);
  assert.equal(lone.details.kind, 'impossible');
  // TikTok audience edit: customer file changes after a bad id
  const edit = caught(() =>
    assertTiktokAudienceEdit({
      gateway: 'tiktok_native_action',
      method: 'POST',
      path: tiktokAudienceEditPaths.update,
      query: {},
      accountId: '12',
      body: {advertiser_id: '12', custom_audience_id: 'x', custom_audience_name: 'N', file_paths: ['a']},
    }),
  );
  impossibleFirst(edit, 'INVALID_TIKTOK_AUDIENCE_EDIT', 'file_paths', 'not_qualified');
  // Meta custom conversion: advanced_rule after a bad name
  impossibleFirst(
    caught(() =>
      assertMetaConversion({
        gateway: 'meta_native_action',
        method: 'POST',
        path: metaPrefix + 'act_9/customconversions',
        query: {},
        headers: {},
        accountId: '9',
        body: {name: ' ', event_source_id: '1', rule: '{}', advanced_rule: '[]'},
      }),
    ),
    'INVALID_META_CUSTOM_CONVERSION',
    'advanced_rule',
    'not_qualified',
  );
  // Snapchat: an immutable field after a bad value
  const snap = caught(() =>
    assertSnapUpdate({
      gateway: 'snapchat_native_action',
      method: 'PATCH',
      path: '/v1/adsquads/aaa/ads/bbb',
      query: {},
      headers: {},
      accountId: 'acct-1',
      body: [
        {op: 'replace', path: '/status', value: 'WRONG'},
        {op: 'replace', path: '/id', value: 'zzz'},
      ],
    }),
  );
  // an identity field no Snapchat page is cited for is AMCP's limit, never an API limit (S2-2)
  impossibleFirst(snap, 'INVALID_SNAPCHAT_UPDATE', 'body[1]', 'not_qualified');
  assert.ok(!snap.details.violations[0].alternatives.some(a => a.kind === 'api_limit'));
});

test('TikTok audience_type APP is impossible, DELIVERY a typo; Meta advanced_rule beside another unknown key is two rules', () => {
  const aud = type => ({
    gateway: 'tiktok_native_action',
    method: 'POST',
    path: '/v1.3/dmp/custom_audience/rule/create/',
    query: {},
    accountId: '123',
    body: {advertiser_id: '123', audience_type: type, custom_audience_name: ' '},
  });
  impossibleFirst(
    caught(() => assertTiktokRuleAudience(aud('APP'))),
    'INVALID_TIKTOK_RULE_AUDIENCE',
    'audience_type',
    'not_qualified',
  );
  const typo = caught(() => assertTiktokRuleAudience(aud('DELIVERY')));
  assert.ok(typo.details.violations.every(v => v.kind === undefined || v.kind === 'fixable'));
  const e = caught(() =>
    assertMetaConversion({
      gateway: 'meta_native_action',
      method: 'POST',
      path: metaPrefix + 'act_9/customconversions',
      query: {},
      headers: {},
      accountId: '9',
      body: {name: 'n', event_source_id: '1', rule: '{}', advanced_rule: '[]', bogus: 1},
    }),
  );
  impossibleFirst(e, 'INVALID_META_CUSTOM_CONVERSION', 'advanced_rule', 'not_qualified');
  assert.equal(e.details.violations[1].kind, 'fixable');
  assert.doesNotMatch(e.details.violations[1].message, /advanced_rule/);
});

test('Snapchat patch: a typo is fixable, a field the PUT takes names the PUT, pixel_id is accepted by the PUT (S2-2)', () => {
  const patch = body => ({
    gateway: 'snapchat_native_action',
    method: 'PATCH',
    path: '/v1/adsquads/aaa/ads/bbb',
    query: {},
    headers: {},
    accountId: 'acct-1',
    body,
  });
  const squad = body => ({...patch(body), path: '/v1/campaigns/ccc/adsquads/sss'});
  const typo = caught(() => assertSnapUpdate(patch([{op: 'replace', path: '/nmae', value: 'x'}])));
  assertRefused(typo, 'INVALID_SNAPCHAT_UPDATE');
  assert.equal(typo.details.kind, undefined);
  assert.match(typo.message, /not a field/);
  const pixel = caught(() => assertSnapUpdate(squad([{op: 'replace', path: '/pixel_id', value: 'p'}])));
  assertRefused(pixel, 'INVALID_SNAPCHAT_UPDATE');
  assert.equal(pixel.details.kind, undefined);
  assert.match(pixel.message, /PUT update/);
  const creative = caught(() => assertSnapUpdate(patch([{op: 'replace', path: '/creative_id', value: 'c1'}])));
  assert.equal(creative.details.kind, undefined);
  // the PUT accepts pixel_id
  assertSnapUpdate({
    ...squad(undefined),
    method: 'PUT',
    path: '/v1/campaigns/ccc/adsquads',
    body: {adsquads: [{id: 'sss', pixel_id: 'p'}]},
  });
});

test('account scope decides first and alone in both TikTok families (S3-1)', () => {
  assertRefused(
    caught(() =>
      assertTiktokRuleAudience({
        gateway: 'tiktok_native_action',
        method: 'POST',
        path: '/v1.3/dmp/custom_audience/rule/create/',
        query: {x: '1'},
        accountId: '123',
        body: {advertiser_id: '999', audience_type: 'PIXEL'},
      }),
    ),
    'ACCOUNT_SCOPE_MISMATCH',
    {status: 403},
  );
  assertRefused(
    caught(() =>
      assertTiktokAudienceEdit({
        gateway: 'tiktok_native_action',
        method: 'POST',
        path: tiktokAudienceEditPaths.update,
        query: {x: '1'},
        accountId: '12',
        body: {advertiser_id: '999', custom_audience_id: 'x'},
      }),
    ),
    'ACCOUNT_SCOPE_MISMATCH',
    {status: 403},
  );
});

test('Criteo: two id-less variable values are two violations and no false duplicate (S3-2)', () => {
  const e = caught(() =>
    assertCriteoCreative({
      gateway: 'criteo_native_action',
      method: 'POST',
      action: 'criteo_creative_ops/CREATE_CREATIVE',
      path: criteoPrefix + '/accounts/5/creatives',
      query: {},
      headers: {},
      accountId: '5',
      body: {name: 'ok', retailerId: 1, templateId: 2, templateVariableValues: [{}, {}]},
    }),
  );
  assertRefused(e, 'INVALID_CRITEO_CREATIVE');
  assert.deepEqual(fields(e), ['templateVariableValues[0]', 'templateVariableValues[1]']);
});

test('Meta value rule: criteria_type "constructor" is a refusal, not a crash (S4-6)', () => {
  const e = caught(() =>
    assertMetaValueRule({
      gateway: 'meta_native_action',
      method: 'POST',
      action: 'meta_ad_account_id_value_rule_set_create',
      path: metaPrefix + 'act_9/value_rule_set',
      query: {},
      headers: {},
      accountId: '9',
      body: {
        name: 'n',
        rules: [
          {
            name: 'a',
            adjust_sign: 'INCREASE',
            adjust_value: 10,
            criterias: [
              {
                criteria_type: 'constructor',
                operator: 'CONTAINS',
                criteria_values: ['x'],
                criteria_value_types: ['NONE'],
              },
            ],
          },
        ],
      },
    }),
  );
  assertRefused(e, 'INVALID_META_VALUE_RULE');
});

test('the helper keeps status and details of a refusal (S3-3)', async () => {
  const {MirrorError} = await import('../dist/src/errors.js');
  const {collectViolations, refuseViolations} = await import('../dist/src/violation-set.js');
  const call = {tool: 'x', arguments: {a: 1}};
  const found = [];
  collectViolations('C', found, () => {
    throw new MirrorError('C', 'one', {field: 'a', next_call: call, allowed: ['x']});
  });
  collectViolations('C', found, () => {
    throw new MirrorError('C', 'two', {field: 'b'});
  });
  const e = caught(() => refuseViolations('C', found));
  assert.deepEqual(e.details.violations[0].next_call, call);
  assert.deepEqual(e.details.violations[0].allowed, ['x']);
  // alone, it stays in the details
  const alone = [];
  collectViolations('C', alone, () => {
    throw new MirrorError('C', 'one', {field: 'a', next_call: call});
  });
  assert.deepEqual(caught(() => refuseViolations('C', alone)).details.next_call, call);
  // a refusal with its own status, or a localized one, is not collected: it stands
  assert.throws(
    () =>
      collectViolations('C', [], () => {
        throw new MirrorError('C', 'scope', {field: 'a'}, 403);
      }),
    e403 => e403.status === 403,
  );
  const localized = new MirrorError('C', 'loc', {field: 'a'});
  localized.localization = {key: 'k', values: {}};
  assert.throws(
    () =>
      collectViolations('C', [], () => {
        throw localized;
      }),
    x => x === localized,
  );
});

test('Snapchat update: two bad patch operations and two bad PUT fields are each refused together', () => {
  const patch = body => ({
    gateway: 'snapchat_native_action',
    method: 'PATCH',
    path: '/v1/adsquads/aaa/ads/bbb',
    query: {},
    headers: {},
    accountId: 'acct-1',
    body,
  });
  const e = caught(() =>
    assertSnapUpdate(
      patch([
        {op: 'replace', path: '/status', value: 'WRONG'},
        {op: 'replace', path: '/name', value: ''},
      ]),
    ),
  );
  together(e, 'INVALID_SNAPCHAT_UPDATE', ['body[0]', 'body[1]'], 'body[0]');
  const put = {
    ...patch(undefined),
    method: 'PUT',
    path: '/v1/adsquads/aaa/ads',
    body: {ads: [{id: 'bbb', name: '', status: 'WRONG'}]},
  };
  const p = caught(() => assertSnapUpdate(put));
  together(p, 'INVALID_SNAPCHAT_UPDATE', ['/ads/bbb/name', '/ads/bbb/status'], '/ads/bbb/name');
});
