import test from 'node:test';
import assert from 'node:assert/strict';
import {MirrorError} from '../dist/src/errors.js';
import {
  assertTiktokSmartPlusAdgroupUpdate,
  tiktokSmartPlusAdgroupUpdateFamily,
  tiktokSmartPlusAdgroupUpdatePath,
  tiktokSmartPlusAdgroupUpdatePrerequisites,
} from '../dist/src/tiktok-smart-plus-adgroup-updates.js';
import {tiktokSmartPlusCampaignFamily} from '../dist/src/tiktok-smart-plus-campaigns.js';
import {tiktokSmartPlusAdgroupFamily} from '../dist/src/tiktok-smart-plus-adgroups.js';
import {
  budgetCeiling,
  ceilingPolicyAmounts,
  assertAdgroupSettings,
  assertBudgetStrategy,
  assertCampaignSettings,
  adgroupSettingsCampaignCheck,
  tiktokSettingsAllowlistFeatures,
  tiktokSettingsAllowlistNotice,
  withSettingsAllowlistHint,
} from '../dist/src/tiktok-smart-plus-settings.js';
import {
  assertTiktokSmartPlusCampaignUpdate,
  tiktokSmartPlusCampaignUpdateFamily,
  tiktokSmartPlusCampaignUpdateImpact,
  tiktokSmartPlusCampaignUpdatePath,
  tiktokSmartPlusCampaignUpdatePolicyAmounts,
  tiktokSmartPlusCampaignUpdateVerification,
} from '../dist/src/tiktok-smart-plus-campaign-updates.js';
import {
  assertTiktokSmartPlusBudget,
  tiktokSmartPlusBudgetFamily,
  tiktokSmartPlusBudgetImpact,
  tiktokSmartPlusBudgetPath,
  tiktokSmartPlusBudgetPolicyAmounts,
  tiktokSmartPlusBudgetVerification,
} from '../dist/src/tiktok-smart-plus-budgets.js';

/**
 * r25-m4b-smartsettings: E2, C10, C11, E8, E9 and G17, on the family functions and the shared settings module (the service round trip of the targeting
 * edit is in tiktok-smart-plus-targeting-edits.test.mjs). Each setting is built and gated, never refused locally; TikTok's 40118 answer decides, and says
 * what to ask TikTok for. Synthetic IDs only.
 */
const gateway = 'tiktok_native_action',
  account = '123';
const invalid = (field, message) => {
  throw new MirrorError('TEST_INVALID', message, {field});
};
const says = (fn, field) => assert.throws(fn, e => e.code === 'TEST_INVALID' && e.details.field === field, field);
const plan = (path, body, action = 'x') => ({
  gateway,
  accountId: account,
  action,
  method: 'POST',
  path,
  query: {},
  body,
});
const campaignPlan = body => plan(tiktokSmartPlusCampaignUpdatePath, {campaign_id: '80', ...body});
const budgetPlan = body => plan(tiktokSmartPlusBudgetPath, body);
const refused = (fn, text) =>
  assert.throws(fn, e => JSON.stringify([e.code, e.message, e.details]).includes(text), text);

test('the budget strategy: modes, the safe increase setting and the pairing rules', () => {
  const up = (b, mode) => () => assertBudgetStrategy(b, invalid, mode, true);
  assert.doesNotThrow(
    up(
      {budget_auto_adjust_strategy: 'AUTO_BUDGET_INCREASE', budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET'},
      'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
    ),
  );
  assert.doesNotThrow(
    up(
      {
        budget_auto_adjust_strategy: 'SCALE_BUDGET',
        budget_mode: 'BUDGET_MODE_DAY',
        scale_budget_setting: {target_cpa: 5, increase_budget: 20},
        budget: 100,
      },
      'BUDGET_MODE_DAY',
    ),
  );
  says(up({budget_auto_adjust_strategy: 'BIG'}, undefined), 'budget_auto_adjust_strategy');
  says(up({budget_mode: 'BUDGET_MODE_DAY'}, 'BUDGET_MODE_DAY'), 'budget_mode');
  says(
    up({budget_auto_adjust_strategy: 'UNSET', budget_mode: 'BUDGET_MODE_TOTAL'}, 'BUDGET_MODE_TOTAL'),
    'budget_mode',
  );
  says(
    up(
      {budget_auto_adjust_strategy: 'SCALE_BUDGET', scale_budget_setting: {target_cpa: 5, increase_budget: 20}},
      undefined,
    ),
    'budget_mode',
  );
  says(up({budget_auto_adjust_strategy: 'AUTO_BUDGET_INCREASE'}, 'BUDGET_MODE_DAY'), 'budget_mode');
  says(
    up({budget_auto_adjust_strategy: 'SCALE_BUDGET', budget_mode: 'BUDGET_MODE_DAY'}, 'BUDGET_MODE_DAY'),
    'scale_budget_setting',
  );
  says(
    up(
      {
        budget_auto_adjust_strategy: 'SCALE_BUDGET',
        budget_mode: 'BUDGET_MODE_DAY',
        scale_budget_setting: {target_cpa: 0, increase_budget: 5},
      },
      'BUDGET_MODE_DAY',
    ),
    'scale_budget_setting',
  );
  says(
    up(
      {
        budget_auto_adjust_strategy: 'SCALE_BUDGET',
        budget_mode: 'BUDGET_MODE_DAY',
        scale_budget_setting: {target_cpa: 5, increase_budget: 5, x: 1},
      },
      'BUDGET_MODE_DAY',
    ),
    'scale_budget_setting',
  );
  // target_cpa below budget plus the increase, judged where the budget is known.
  says(
    up(
      {
        budget_auto_adjust_strategy: 'SCALE_BUDGET',
        budget_mode: 'BUDGET_MODE_DAY',
        budget: 10,
        scale_budget_setting: {target_cpa: 30, increase_budget: 20},
      },
      'BUDGET_MODE_DAY',
    ),
    'scale_budget_setting/target_cpa',
  );
  // A setting without SCALE_BUDGET belongs to nothing.
  says(
    up(
      {
        budget_auto_adjust_strategy: 'UNSET',
        budget_mode: 'BUDGET_MODE_DAY',
        scale_budget_setting: {target_cpa: 1, increase_budget: 1},
      },
      'BUDGET_MODE_DAY',
    ),
    'scale_budget_setting',
  );
  // At a create the mode is the one in effect, and nothing is demanded of an update-only field.
  assert.doesNotThrow(() =>
    assertBudgetStrategy(
      {budget_auto_adjust_strategy: 'AUTO_BUDGET_INCREASE'},
      invalid,
      'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
      false,
    ),
  );
});

test('the campaign settings: shapes of promotional, RTA product selection, lifecycle and excluded audiences', () => {
  const c = b => () => assertCampaignSettings(b, invalid);
  assert.doesNotThrow(
    c({
      is_promotional_campaign: true,
      customer_lifecycle_strategy: 'ACQUIRE_NEW_CUSTOMERS',
      excluded_audience_ids: ['5', '6'],
    }),
  );
  says(c({is_promotional_campaign: 'yes'}), 'is_promotional_campaign');
  says(c({rta_product_selection_enabled: true}), 'rta_product_selection_enabled');
  assert.doesNotThrow(c({rta_product_selection_enabled: true, rta_id: '9'}));
  says(c({customer_lifecycle_strategy: 'NEW'}), 'customer_lifecycle_strategy');
  says(c({excluded_audience_ids: []}), 'excluded_audience_ids');
  says(c({excluded_audience_ids: ['5', '5']}), 'excluded_audience_ids');
  says(c({excluded_audience_ids: ['x']}), 'excluded_audience_ids');
  says(c({excluded_audience_ids: Array.from({length: 21}, (_, i) => String(i + 1))}), 'excluded_audience_ids');
});

test('the ad group settings: subplacements, deep funnel and the three flags', () => {
  const a = b => () => assertAdgroupSettings(b, invalid);
  const normal = {placement_type: 'PLACEMENT_TYPE_NORMAL', placements: ['PLACEMENT_TIKTOK']};
  assert.doesNotThrow(a({...normal, tiktok_subplacements: ['LEMON8', 'PINE_DRAMA']}));
  says(a({placement_type: 'PLACEMENT_TYPE_AUTOMATIC', tiktok_subplacements: ['LEMON8']}), 'tiktok_subplacements');
  says(a({...normal, tiktok_subplacements: ['LEMON8', 'LEMON8']}), 'tiktok_subplacements');
  says(a({...normal, tiktok_subplacements: ['TOPBUZZ']}), 'tiktok_subplacements');
  const deep = {
    promotion_type: 'LEAD_GENERATION',
    deep_funnel_optimization_status: 'ON',
    deep_funnel_event_source: 'PIXEL',
    deep_funnel_event_source_id: '777',
    deep_funnel_optimization_event: 'SHOPPING',
  };
  assert.doesNotThrow(a(deep));
  assert.doesNotThrow(a({promotion_type: 'LEAD_GENERATION', deep_funnel_optimization_status: 'OFF'}));
  says(a({...deep, promotion_type: 'WEBSITE'}), 'deep_funnel_optimization_status');
  says(a({...deep, deep_funnel_event_source: 'EMAIL'}), 'deep_funnel_event_source');
  says(a({...deep, deep_funnel_event_source_id: 'abc'}), 'deep_funnel_event_source_id');
  says(a({...deep, deep_funnel_optimization_event: 'shopping'}), 'deep_funnel_optimization_event');
  says(
    a({promotion_type: 'LEAD_GENERATION', deep_funnel_optimization_status: 'OFF', deep_funnel_event_source: 'PIXEL'}),
    'deep_funnel_event_source',
  );
  for (const flag of ['organic_comment_disabled', 'is_hfss', 'is_lhf_compliance'])
    says(a({[flag]: 1, targeting_optimization_mode: 'MANUAL'}), flag);
  says(a({is_hfss: true, targeting_optimization_mode: 'AUTOMATIC'}), 'is_hfss');
  assert.doesNotThrow(a({is_hfss: true, targeting_optimization_mode: 'MANUAL'}));
  says(
    a({organic_comment_disabled: true, placement_type: 'PLACEMENT_TYPE_NORMAL', placements: ['PLACEMENT_PANGLE']}),
    'organic_comment_disabled',
  );
});

test('the ad group settings against the campaign: subplacements, ZIP codes, all ages, budget strategy', () => {
  const k = (b, spec, campaign) => () => adgroupSettingsCampaignCheck(b, spec, campaign, invalid);
  const web = {objective_type: 'WEB_CONVERSIONS', smart_plus_adgroup_mode: 'MULTIPLE', budget_optimize_on: false};
  assert.doesNotThrow(k({tiktok_subplacements: ['LEMON8']}, {}, web));
  says(k({tiktok_subplacements: ['LEMON8']}, {}, {...web, objective_type: 'PRODUCT_SALES'}), 'tiktok_subplacements');
  says(k({tiktok_subplacements: ['LEMON8']}, {}, {...web, rta_id: '9'}), 'tiktok_subplacements');
  assert.doesNotThrow(k({tiktok_subplacements: ['PINE_DRAMA']}, {}, {...web, rta_id: '9'}));
  says(
    k({tiktok_subplacements: ['LEMON8'], promotion_type: 'WEBSITE'}, {}, {...web, objective_type: 'LEAD_GENERATION'}),
    'tiktok_subplacements',
  );
  says(k({}, {zipcode_ids: ['90210']}, {...web, special_industries: ['CREDIT']}), 'targeting_spec/zipcode_ids');
  assert.doesNotThrow(k({}, {zipcode_ids: ['90210']}, web));
  says(
    k({}, {spc_audience_age: 'ALL'}, {...web, smart_plus_adgroup_mode: 'SINGLE'}),
    'targeting_spec/spc_audience_age',
  );
  // The campaign row names no mode: not judged here, TikTok's answer decides.
  assert.doesNotThrow(k({}, {spc_audience_age: 'ALL'}, {objective_type: 'WEB_CONVERSIONS'}));
  says(
    k({budget_auto_adjust_strategy: 'SCALE_BUDGET'}, {}, {...web, budget_optimize_on: true}),
    'budget_auto_adjust_strategy',
  );
  assert.doesNotThrow(k({budget_auto_adjust_strategy: 'UNSET'}, {}, {...web, budget_optimize_on: true}));
});

test('an allowlist-gated setting is named in the review and in the 40118 remedy, and any other refusal is returned as it came', () => {
  const body = {
    budget_auto_adjust_strategy: 'SCALE_BUDGET',
    is_promotional_campaign: true,
    targeting_spec: {spc_audience_age: 'ALL'},
  };
  const features = tiktokSettingsAllowlistFeatures(body);
  assert.deepEqual(features, [
    'safe budget increase',
    'promotional campaigns',
    'targeting all ages (spc_audience_age ALL)',
  ]);
  assert.match(tiktokSettingsAllowlistNotice(body).allowlist, /Ask TikTok to allowlist this advertiser/);
  assert.deepEqual(tiktokSettingsAllowlistNotice({budget: 5}), {});
  const refusal = new MirrorError('PROVIDER_REJECTED', 'no', {provider_code: 40118}, 400);
  const hinted = withSettingsAllowlistHint(refusal, campaignPlan(body));
  assert.equal(hinted.code, 'PROVIDER_REJECTED');
  assert.match(hinted.details.allowlist, /Ask TikTok to allowlist this advertiser for safe budget increase/);
  // Nothing allowlist-gated in the request, or another provider code: unchanged.
  assert.equal(withSettingsAllowlistHint(refusal, campaignPlan({budget: 5})), refusal);
  const other = new MirrorError('PROVIDER_REJECTED', 'no', {provider_code: 40002}, 400);
  assert.equal(withSettingsAllowlistHint(other, campaignPlan(body)), other);
  assert.equal(withSettingsAllowlistHint('x', campaignPlan(body)), 'x');
});

test('a campaign edit: the new fields are editable, the create-only ones say so, and every broken rule is listed at once', () => {
  const ok = body => () => assertTiktokSmartPlusCampaignUpdate(campaignPlan(body), campaignPlan(body).body);
  assert.doesNotThrow(ok({is_promotional_campaign: true}));
  assert.doesNotThrow(ok({excluded_audience_ids: ['5']}));
  assert.doesNotThrow(
    ok({
      budget_auto_adjust_strategy: 'SCALE_BUDGET',
      budget_mode: 'BUDGET_MODE_DAY',
      scale_budget_setting: {target_cpa: 4, increase_budget: 9},
    }),
  );
  // Set at the create, never updated: the refusal names the API limit.
  for (const k of ['rta_id', 'rta_bid_enabled', 'rta_product_selection_enabled', 'customer_lifecycle_strategy'])
    refused(ok({[k]: true}), 'cannot be updated');
  // Two broken rules, one refusal.
  assert.throws(ok({is_promotional_campaign: 'x', excluded_audience_ids: []}), e => {
    const fields = JSON.stringify(e.details);
    return fields.includes('is_promotional_campaign') && fields.includes('excluded_audience_ids');
  });
});

const state = (c, ...more) => [{data: {list: [c]}}, ...more];
const cRow = (extra = {}) => ({
  campaign_id: '80',
  objective_type: 'WEB_CONVERSIONS',
  budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
  budget: 100,
  budget_optimize_on: true,
  ...extra,
});
const audienceRow = id => ({data: {list: [{audience_details: {audience_id: id, is_creator: true, is_valid: true}}]}});

test('a campaign edit against the campaign: strategy switches, objectives, promotional and excluded audiences', () => {
  const impact = (body, c) => () => tiktokSmartPlusCampaignUpdateImpact(campaignPlan(body), state(c));
  const scale = {
    budget_auto_adjust_strategy: 'SCALE_BUDGET',
    budget_mode: 'BUDGET_MODE_DAY',
    scale_budget_setting: {target_cpa: 4, increase_budget: 9},
  };
  const i = tiktokSmartPlusCampaignUpdateImpact(campaignPlan(scale), state(cRow()));
  assert.match(i.effect, /safe budget increase/);
  assert.match(i.allowlist, /allowlist/);
  assert.equal(i.may_affect_serving, true);
  refused(
    impact(
      {budget_auto_adjust_strategy: 'AUTO_BUDGET_INCREASE', budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET'},
      cRow({budget_auto_adjust_strategy: 'SCALE_BUDGET'}),
    ),
    'Set UNSET first',
  );
  refused(impact(scale, cRow({budget_optimize_on: false})), 'campaign budget optimization');
  refused(impact(scale, cRow({objective_type: 'REACH'})), 'SCALE_BUDGET applies');
  refused(
    impact({budget_mode: 'BUDGET_MODE_DAY', budget_auto_adjust_strategy: 'UNSET'}, cRow({budget_optimize_on: false})),
    'budget_mode',
  );
  refused(impact({is_promotional_campaign: true}, cRow()), 'APP_INSTALL');
  assert.doesNotThrow(
    impact({is_promotional_campaign: true}, cRow({objective_type: 'APP_PROMOTION', app_promotion_type: 'APP_INSTALL'})),
  );
  // Excluded audiences: only with ACQUIRE_NEW_CUSTOMERS, and a list that drops a current exclusion is handed back whole.
  refused(impact({excluded_audience_ids: ['5']}, cRow()), 'ACQUIRE_NEW_CUSTOMERS');
  const held = cRow({customer_lifecycle_strategy: 'ACQUIRE_NEW_CUSTOMERS', excluded_audience_ids: ['4']});
  assert.throws(
    () =>
      tiktokSmartPlusCampaignUpdateImpact(campaignPlan({excluded_audience_ids: ['5']}), state(held, audienceRow('5'))),
    e => e.details.fix_base === 'payload' && JSON.stringify(e.details.fix[0].value) === '["4","5"]',
  );
  assert.doesNotThrow(() =>
    tiktokSmartPlusCampaignUpdateImpact(
      campaignPlan({excluded_audience_ids: ['4', '5']}),
      state(held, audienceRow('5')),
    ),
  );
  assert.throws(
    () =>
      tiktokSmartPlusCampaignUpdateImpact(
        campaignPlan({excluded_audience_ids: ['4', '5']}),
        state(held, {data: {list: []}}),
      ),
    e => e.code === 'STATE_TARGET_MISMATCH',
  );
});

test('the spending gate and the owner policy see the safe budget increase at its ceiling, and an excluded audience edit is not a spend edit', () => {
  const spend = body => tiktokSmartPlusCampaignUpdateFamily.spendConfirmation.needed(campaignPlan(body));
  assert.equal(spend({budget: 5}), true);
  assert.equal(
    spend({budget_auto_adjust_strategy: 'AUTO_BUDGET_INCREASE', budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET'}),
    true,
  );
  assert.equal(
    spend({
      budget_auto_adjust_strategy: 'SCALE_BUDGET',
      budget_mode: 'BUDGET_MODE_DAY',
      scale_budget_setting: {target_cpa: 1, increase_budget: 1},
    }),
    true,
  );
  assert.equal(spend({scale_budget_setting: {target_cpa: 1, increase_budget: 1}}), true);
  assert.equal(spend({campaign_name: 'x'}), false);
  const p = campaignPlan({
    budget_auto_adjust_strategy: 'SCALE_BUDGET',
    budget_mode: 'BUDGET_MODE_DAY',
    budget: 100,
    scale_budget_setting: {target_cpa: 4, increase_budget: 50},
  });
  const amounts = tiktokSmartPlusCampaignUpdatePolicyAmounts(p, state(cRow()));
  assert.ok(
    amounts.amounts.some(a => a.key === 'campaign:80:ceiling' && a.amount === 150),
    JSON.stringify(amounts),
  );
  // Without a current budget there is no baseline, and the write is not allowed through.
  assert.throws(
    () => tiktokSmartPlusCampaignUpdatePolicyAmounts(p, state(cRow({budget: undefined}))),
    e => e.code === 'POLICY_BASELINE_REQUIRED',
  );
});

test('the ceiling helper: goal-based worst case, safe ceiling at create and at a budget-only edit, no double count, a policy is required', () => {
  // T1: AUTO counts 10 additive steps of 20% of the original budget (TikTok's help page): 3 times the budget.
  assert.equal(budgetCeiling('AUTO_BUDGET_INCREASE', 100, undefined), 300);
  assert.equal(budgetCeiling('SCALE_BUDGET', 100, {increase_budget: 900}), 1000);
  assert.equal(budgetCeiling('UNSET', 100, undefined), 100);
  const auto = tiktokSmartPlusCampaignUpdatePolicyAmounts(
    campaignPlan({
      budget_auto_adjust_strategy: 'AUTO_BUDGET_INCREASE',
      budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
    }),
    state(cRow()),
  );
  assert.deepEqual(
    [auto.amounts[0].key, auto.amounts[0].amount, auto.old[0].amount],
    ['campaign:80:ceiling', 300, 100],
  );
  // T2: at a create the whole ceiling is the amount, with no baseline.
  const created = ceilingPolicyAmounts(
    'campaign',
    'new',
    {
      budget: 100,
      budget_auto_adjust_strategy: 'SCALE_BUDGET',
      scale_budget_setting: {target_cpa: 4, increase_budget: 900},
    },
    undefined,
    true,
  );
  assert.deepEqual([created.creating, created.amounts[0].amount, created.old.length], [true, 1000, 0]);
  // T3 and T4: a budget-only edit of a campaign already on SCALE_BUDGET is judged at 250 against 150, once.
  const onScale = cRow({
    budget_auto_adjust_strategy: 'SCALE_BUDGET',
    scale_budget_setting: {target_cpa: 4, increase_budget: 50},
  });
  const edit = tiktokSmartPlusCampaignUpdatePolicyAmounts(campaignPlan({budget: 200}), state(onScale));
  assert.deepEqual(
    [edit.amounts.length, edit.amounts[0].key, edit.amounts[0].amount, edit.old[0].amount],
    [1, 'campaign:80:ceiling', 250, 150],
  );
  // Back to UNSET is judged as a cut of the ceiling, under the same key.
  const back = tiktokSmartPlusCampaignUpdatePolicyAmounts(
    campaignPlan({budget_auto_adjust_strategy: 'UNSET', budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET'}),
    state(onScale),
  );
  assert.deepEqual(
    [back.amounts[0].key, back.amounts[0].amount, back.old[0].amount],
    ['campaign:80:ceiling', 100, 150],
  );
  // A plain name edit counts nothing; a plain budget edit keeps the plain key.
  assert.deepEqual(
    tiktokSmartPlusCampaignUpdatePolicyAmounts(campaignPlan({campaign_name: 'x'}), state(cRow())).amounts,
    [],
  );
  assert.equal(
    tiktokSmartPlusCampaignUpdatePolicyAmounts(campaignPlan({budget: 5}), state(cRow())).amounts[0].key,
    'campaign:80',
  );
  // T7: every family that raises a day's budget on its own needs a spending policy.
  const raise = {
    budget_auto_adjust_strategy: 'SCALE_BUDGET',
    budget_mode: 'BUDGET_MODE_DAY',
    scale_budget_setting: {target_cpa: 1, increase_budget: 1},
  };
  assert.equal(tiktokSmartPlusCampaignUpdateFamily.requiresSpendPolicy(campaignPlan(raise)), true);
  assert.equal(tiktokSmartPlusCampaignUpdateFamily.requiresSpendPolicy(campaignPlan({budget: 5})), false);
  assert.equal(
    tiktokSmartPlusCampaignFamily.requiresSpendPolicy(
      plan('/v1.3/smart_plus/campaign/create/', {...raise, budget: 10}),
    ),
    true,
  );
  assert.equal(
    tiktokSmartPlusAdgroupFamily.requiresSpendPolicy(plan('/v1.3/smart_plus/adgroup/create/', {...raise, budget: 10})),
    true,
  );
  assert.equal(
    tiktokSmartPlusAdgroupUpdateFamily.requiresSpendPolicy(
      plan(tiktokSmartPlusAdgroupUpdatePath, {adgroup_id: '300', ...raise}),
    ),
    true,
  );
  const createdAmounts = tiktokSmartPlusCampaignFamily.policyAmounts(
    plan('/v1.3/smart_plus/campaign/create/', {
      ...raise,
      budget: 10,
      scale_budget_setting: {target_cpa: 1, increase_budget: 90},
    }),
    [],
  );
  assert.equal(createdAmounts.amounts[0].amount, 100);
  const adgroupCreated = tiktokSmartPlusAdgroupFamily.policyAmounts(
    plan('/v1.3/smart_plus/adgroup/create/', {
      ...raise,
      budget: 10,
      scale_budget_setting: {target_cpa: 1, increase_budget: 90},
    }),
    [],
  );
  assert.deepEqual(
    [adgroupCreated.creating, adgroupCreated.amounts[0].key, adgroupCreated.amounts[0].amount],
    [true, 'adgroup:new:ceiling', 100],
  );
  assert.equal(
    tiktokSmartPlusAdgroupFamily.policyAmounts(plan('/v1.3/smart_plus/adgroup/create/', {budget: 10}), []),
    undefined,
  );
  assert.equal(
    tiktokSmartPlusCampaignFamily.policyAmounts(plan('/v1.3/smart_plus/campaign/create/', {budget: 10}), []),
    undefined,
  );
});

test('a scheduled budget on an ad group on SCALE_BUDGET counts its ceiling, not the bare amount (S1-R1)', () => {
  const g = {
    adgroup_id: '300',
    budget_mode: 'BUDGET_MODE_DAY',
    budget: 100,
    budget_auto_adjust_strategy: 'SCALE_BUDGET',
    scale_budget_setting: {target_cpa: 4, increase_budget: 900},
  };
  const a = tiktokSmartPlusBudgetPolicyAmounts(
    budgetPlan({scheduled_budget: [{adgroup_id: '300', scheduled_budget: 100}]}),
    [{data: {list: [g]}}],
  );
  assert.deepEqual([a.amounts[0].key, a.amounts[0].amount, a.old[0].amount], ['adgroup:300:ceiling', 1000, 1000]);
  // No finite budget to compare with: refused, not asserted away.
  assert.throws(
    () =>
      tiktokSmartPlusBudgetPolicyAmounts(budgetPlan({scheduled_budget: [{adgroup_id: '300', scheduled_budget: 100}]}), [
        {data: {list: [{...g, budget: undefined}]}},
      ]),
    e => e.code === 'POLICY_BASELINE_REQUIRED',
  );
});

test('a scale_budget_setting alone is judged against the campaign: handed back when it is not on SCALE_BUDGET, accepted when it is', () => {
  const setting = {target_cpa: 4, increase_budget: 9};
  assert.doesNotThrow(() =>
    assertTiktokSmartPlusCampaignUpdate(
      campaignPlan({scale_budget_setting: setting}),
      campaignPlan({scale_budget_setting: setting}).body,
    ),
  );
  assert.throws(
    () => tiktokSmartPlusCampaignUpdateImpact(campaignPlan({scale_budget_setting: setting}), state(cRow())),
    e => e.details.fix_base === 'payload' && e.details.fix[0].value === 'SCALE_BUDGET',
  );
  assert.doesNotThrow(() =>
    tiktokSmartPlusCampaignUpdateImpact(
      campaignPlan({scale_budget_setting: setting}),
      state(cRow({budget_auto_adjust_strategy: 'SCALE_BUDGET'})),
    ),
  );
  // Merged exclusions stay within 20 (T16).
  const held = cRow({
    customer_lifecycle_strategy: 'ACQUIRE_NEW_CUSTOMERS',
    excluded_audience_ids: ['1', '2', '3', '4', '5'],
  });
  const eighteen = Array.from({length: 18}, (_, i) => String(100 + i));
  refused(
    () => tiktokSmartPlusCampaignUpdateImpact(campaignPlan({excluded_audience_ids: eighteen}), state(held)),
    'at most 20',
  );
});

test('an ad group strategy edit is built on the update page: modes, no direct switch, no campaign budget optimization, the ceiling and the gate (T14)', () => {
  const body = {
    adgroup_id: '300',
    budget_auto_adjust_strategy: 'SCALE_BUDGET',
    budget_mode: 'BUDGET_MODE_DAY',
    scale_budget_setting: {target_cpa: 4, increase_budget: 9},
  };
  const p = plan(tiktokSmartPlusAdgroupUpdatePath, body);
  assert.doesNotThrow(() => assertTiktokSmartPlusAdgroupUpdate(p, body));
  refused(
    () =>
      assertTiktokSmartPlusAdgroupUpdate(
        plan(tiktokSmartPlusAdgroupUpdatePath, {adgroup_id: '300', budget_mode: 'BUDGET_MODE_DAY'}),
        {adgroup_id: '300', budget_mode: 'BUDGET_MODE_DAY'},
      ),
    'budget_mode',
  );
  const ag = (extra = {}) => ({
    adgroup_id: '300',
    campaign_id: '80',
    budget: 100,
    budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
    ...extra,
  });
  const reads = [{path: '/v1.3/smart_plus/adgroup/get/'}, {path: '/v1.3/smart_plus/campaign/get/'}];
  const pre =
    (g, campaign = {campaign_id: '80', budget_optimize_on: false}) =>
    () =>
      tiktokSmartPlusAdgroupUpdatePrerequisites(p, [{data: {list: [g]}}, {data: {list: [campaign]}}], reads);
  assert.doesNotThrow(pre(ag()));
  refused(pre(ag(), {campaign_id: '80', budget_optimize_on: true}), 'budget_optimize_on');
  refused(pre(ag({budget_auto_adjust_strategy: 'AUTO_BUDGET_INCREASE'})), 'Set UNSET first');
  const amounts = tiktokSmartPlusAdgroupUpdateFamily.policyAmounts(p, [{data: {list: [ag()]}}]);
  assert.deepEqual(
    [amounts.amounts[0].key, amounts.amounts[0].amount, amounts.old[0].amount],
    ['adgroup:300:ceiling', 109, 100],
  );
  assert.equal(tiktokSmartPlusAdgroupUpdateFamily.spendConfirmation.needed(p), true);
  // The 40118 remedy names the setting.
  const e = new MirrorError('PROVIDER_REJECTED', 'no', {provider_code: 40118}, 400);
  assert.match(tiktokSmartPlusAdgroupUpdateFamily.safeError(e, p).details.allowlist, /safe budget increase/);
  // The ad group's budget key keeps its route to the budget family.
  assert.throws(
    () =>
      assertTiktokSmartPlusAdgroupUpdate(plan(tiktokSmartPlusAdgroupUpdatePath, {adgroup_id: '300', budget: 5}), {
        adgroup_id: '300',
        budget: 5,
      }),
    e2 => JSON.stringify(e2.details).includes('tiktok_smart_plus_adgroup_budget_update'),
  );
});

test('a targeting edit is seen by allow_activation=false (T8)', () => {
  assert.equal(
    tiktokSmartPlusAdgroupUpdateFamily.activates(
      plan(tiktokSmartPlusAdgroupUpdatePath, {adgroup_id: '300', targeting_spec: {location_ids: ['1']}}),
    ),
    true,
  );
  assert.equal(
    tiktokSmartPlusAdgroupUpdateFamily.activates(
      plan(tiktokSmartPlusAdgroupUpdatePath, {adgroup_id: '300', adgroup_name: 'x'}),
    ),
    false,
  );
});

test('the campaign edit read-back compares the strategy fields, and the excluded audiences as a set', () => {
  const [v] = tiktokSmartPlusCampaignUpdateVerification(
    campaignPlan({
      budget_auto_adjust_strategy: 'SCALE_BUDGET',
      budget_mode: 'BUDGET_MODE_DAY',
      scale_budget_setting: {target_cpa: 4, increase_budget: 9},
      excluded_audience_ids: ['6', '5'],
    }),
  );
  assert.equal(v.expected.budget_auto_adjust_strategy, 'SCALE_BUDGET');
  assert.deepEqual(v.expected.scale_budget_setting, {target_cpa: 4, increase_budget: 9});
  assert.deepEqual(v.expected.excluded_audience_ids, ['5', '6']);
});

test('scheduled budgets: one list per request, the same row rules, a CBO ad group refused, the amount under the owner policy, and a minimal read-back', () => {
  const sched = [{adgroup_id: '300', scheduled_budget: 25}];
  const ok = body => () => assertTiktokSmartPlusBudget(budgetPlan(body), budgetPlan(body).body);
  assert.doesNotThrow(ok({scheduled_budget: sched}));
  refused(ok({scheduled_budget: sched, budget: [{adgroup_id: '300', budget: 5}]}), 'one per request');
  refused(ok({scheduled_budget: [{adgroup_id: '300', scheduled_budget: -1}]}), 'positive number');
  refused(ok({scheduled_budget: [{adgroup_id: '300', budget: 5}]}), 'outside the qualified');
  refused(
    ok({
      scheduled_budget: [
        {adgroup_id: '300', scheduled_budget: 5},
        {adgroup_id: '300', scheduled_budget: 6},
      ],
    }),
    'once',
  );
  const p = budgetPlan({scheduled_budget: sched}),
    g = {adgroup_id: '300', adgroup_name: 'G', budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET', budget: 10};
  const i = tiktokSmartPlusBudgetImpact(p, [{data: {list: [g]}}]);
  assert.equal(i.changes[0].before, 10);
  assert.equal(i.changes[0].after, 25);
  assert.match(i.changes[0].schedule, /00:00/);
  assert.match(i.allowlist, /scheduled budgets/);
  assert.match(i.effect, /cannot verify/);
  // Under campaign budget optimization the page lets the value set the ad group's maximum daily budget control: sent, with no baseline (T6).
  const cbo = {...g, budget_mode: 'BUDGET_MODE_INFINITE', budget: undefined};
  assert.match(
    tiktokSmartPlusBudgetImpact(p, [{data: {list: [cbo]}}]).changes[0].schedule,
    /maximum daily budget control/,
  );
  const cboAmounts = tiktokSmartPlusBudgetPolicyAmounts(p, [{data: {list: [cbo]}}]);
  assert.deepEqual(
    [cboAmounts.amounts[0].key, cboAmounts.amounts[0].amount, cboAmounts.old.length],
    ['adgroup:300:max_daily', 25, 0],
  );
  // The immediate budget of a CBO ad group is still refused, byte for byte (T6).
  refused(
    () => tiktokSmartPlusBudgetImpact(budgetPlan({budget: [{adgroup_id: '300', budget: 12}]}), [{data: {list: [cbo]}}]),
    'campaign-budget-optimized ad groups need their campaign budget changed instead.',
  );
  // A scheduled amount on a lifetime ad group is no cut: it is judged whole (T5).
  const total = {...g, budget_mode: 'BUDGET_MODE_TOTAL', budget: 1000},
    totalAmounts = tiktokSmartPlusBudgetPolicyAmounts(
      budgetPlan({scheduled_budget: [{adgroup_id: '300', scheduled_budget: 900}]}),
      [{data: {list: [total]}}],
    );
  assert.deepEqual([totalAmounts.amounts[0].key, totalAmounts.old.length], ['adgroup:300:scheduled', 0]);
  const pa = tiktokSmartPlusBudgetPolicyAmounts(p, [{data: {list: [g]}}]);
  assert.deepEqual(
    [pa.amounts[0].path, pa.amounts[0].amount, pa.old[0].amount],
    ['/scheduled_budget/0/scheduled_budget', 25, 10],
  );
  assert.deepEqual(tiktokSmartPlusBudgetVerification(p)[0].expected, {adgroup_id: '300'});
  assert.deepEqual(tiktokSmartPlusBudgetVerification(p)[0].unobservable, ['scheduled_budget']);
  // A scheduled budget needs a spending policy on the account; an immediate one does not (T7).
  assert.equal(tiktokSmartPlusBudgetFamily.requiresSpendPolicy(p), true);
  assert.equal(
    tiktokSmartPlusBudgetFamily.requiresSpendPolicy(budgetPlan({budget: [{adgroup_id: '300', budget: 5}]})),
    false,
  );
  // An ad group that holds SCALE_BUDGET is judged at its ceiling on an immediate budget edit too (T3 for ad groups).
  const held = {
    ...g,
    budget_mode: 'BUDGET_MODE_DAY',
    budget: 100,
    budget_auto_adjust_strategy: 'SCALE_BUDGET',
    scale_budget_setting: {target_cpa: 4, increase_budget: 50},
  };
  const heldAmounts = tiktokSmartPlusBudgetPolicyAmounts(budgetPlan({budget: [{adgroup_id: '300', budget: 200}]}), [
    {data: {list: [held]}},
  ]);
  assert.deepEqual(
    [heldAmounts.amounts[0].key, heldAmounts.amounts[0].amount, heldAmounts.old[0].amount],
    ['adgroup:300:ceiling', 250, 150],
  );
  // The immediate budget is unchanged by all of this.
  const now = budgetPlan({budget: [{adgroup_id: '300', budget: 12}]});
  assert.deepEqual(tiktokSmartPlusBudgetVerification(now)[0].expected, {adgroup_id: '300', budget: 12});
  assert.equal('allowlist' in tiktokSmartPlusBudgetImpact(now, [{data: {list: [g]}}]), false);
});
