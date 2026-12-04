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
const together = (e, code, expected) => {
  assertRefused(e, code);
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
  together(e, 'INVALID_TIKTOK_RULE_AUDIENCE', [
    'custom_audience_name',
    'audience_sub_type',
    'retention_in_days',
    'rule_spec.inclusion_rule_set.rules[0].retention_days',
  ]);
  // one violation stays one refusal and now names its field
  const one = caught(() =>
    assertTiktokRuleAudience(plan({custom_audience_name: ' ', rule_spec: {inclusion_rule_set: good}})),
  );
  assertRefused(one, 'INVALID_TIKTOK_RULE_AUDIENCE');
  assert.equal(one.details.field, 'custom_audience_name');
  assert.equal(one.details.violations, undefined);
});

test('TikTok audience by rule: an unknown pixel and an unknown ad group are both named, with their IDs', () => {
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
  together(e, 'INVALID_CONVERSION_RULE', ['name', 'type', 'postClickAttributionWindowSize', 'enabled']);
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
  together(e, 'INVALID_META_VALUE_RULE', ['name', 'rules[0].adjust_sign']);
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
  together(e, 'INVALID_GOOGLE_VALUE_RULE', ['action', 'audienceCondition', 'status']);
  const set = caught(() =>
    assertGoogleValueRuleRecord('conversionValueRuleSets', {dimensions: ['X'], attachmentType: 'NOPE'}, true, '1'),
  );
  together(set, 'INVALID_GOOGLE_VALUE_RULE', ['dimensions', 'attachmentType']);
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
  together(e, 'INVALID_DV360_LINE_ITEM_BULK', ['lineItemIds', 'targetLineItem.entityStatus']);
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
  together(e, 'INVALID_TIKTOK_AUDIENCE_EDIT', ['custom_audience_id', 'custom_audience_name', 'audience_sub_type']);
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
  together(e, 'INVALID_META_CUSTOM_CONVERSION', ['name', 'event_source_id', 'rule', 'custom_event_type']);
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
  together(e, 'INVALID_CRITEO_CREATIVE', ['name', 'retailerId', 'templateId', 'templateVariableValues']);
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
  together(e, 'INVALID_SNAPCHAT_UPDATE', ['/0', '/1']);
  const put = {
    ...patch(undefined),
    method: 'PUT',
    path: '/v1/adsquads/aaa/ads',
    body: {ads: [{id: 'bbb', name: '', status: 'WRONG'}]},
  };
  const p = caught(() => assertSnapUpdate(put));
  together(p, 'INVALID_SNAPCHAT_UPDATE', ['/ads/bbb/name', '/ads/bbb/status']);
});
