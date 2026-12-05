import {MirrorError} from './errors.js';
import type {CompiledRequest, JsonObject} from './types.js';
import type {PolicyAmounts} from './reviewed-family.js';

/**
 * The remaining Upgraded Smart+ campaign and ad group settings (package r25-m4b-smartsettings; matrix E2, E8, E9, C10, C11, G17). Read on
 * 2026-12-06 through the documentation gateway (content_slug, version 1.3):
 * - update-an-upgraded-smart-ad-group: `organic_comment_disabled` (valid with PLACEMENT_TYPE_AUTOMATIC, or NORMAL with PLACEMENT_TIKTOK), `is_hfss`
 *   (MANUAL targeting only) and `is_lhf_compliance` are top-level fields; `budget_auto_adjust_strategy` AUTO_BUDGET_INCREASE and SCALE_BUDGET are
 *   allowlist-only, and `budget_mode` is updated only with the strategy;
 * - update-an-upgraded-smart-campaign: `is_promotional_campaign` (APP_INSTALL, allowlist-only), the two budget strategies with `scale_budget_setting`
 *   ({target_cpa, increase_budget}; target_cpa above 0, below 1,500 USD and below budget plus increase_budget), `excluded_audience_ids`;
 * - create-an-upgraded-smart-campaign: `customer_lifecycle_strategy` (ALL_AUDIENCE or ACQUIRE_NEW_CUSTOMERS, e-commerce catalog, allowlist-only, "Once set,
 *   this field cannot be updated"), `rta_product_selection_enabled`, `is_promotional_campaign`;
 * - create-an-upgraded-smart-ad-group: `tiktok_subplacements` (LEMON8, PINE_DRAMA; allowlist-only; "Once set, the field cannot be updated"), the deep funnel
 *   fields (Lead Generation only; CRM is allowlist-only), `spc_audience_age` ALL (allowlist-only, campaign smart_plus_adgroup_mode MULTIPLE), `zipcode_ids`;
 * - update-the-budgets-of-upgraded-smart-ad-groups: `scheduled_budget` ({adgroup_id, scheduled_budget}, allowlist-only, from 00:00 the next day in the account's
 *   time zone; a campaign budget optimization ad group needs min_budget or max_budget, which the page lists in no request table).
 * An allowlist-gated setting is built and gated, never refused locally: an advertiser without the allowlist gets TikTok's 40118 and nothing changes.
 */
export type Invalid = (field: string, message: string) => never;
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const idOk = (v: unknown) => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);

/** The allowlist-only settings a request carries, named as TikTok's pages name them (for the review and for the 40118 remedy). */
export function tiktokSettingsAllowlistFeatures(b: JsonObject): string[] {
  const spec = obj(b.targeting_spec) ? b.targeting_spec : {},
    out: string[] = [];
  if (b.budget_auto_adjust_strategy === 'AUTO_BUDGET_INCREASE') out.push('goal-based budget increase');
  if (b.budget_auto_adjust_strategy === 'SCALE_BUDGET') out.push('safe budget increase');
  if (Array.isArray(b.scheduled_budget)) out.push('scheduled budgets');
  if (b.customer_lifecycle_strategy !== undefined) out.push('customer lifecycle strategy');
  if (b.rta_id !== undefined) out.push('RTA');
  if (b.is_promotional_campaign === true) out.push('promotional campaigns');
  if (Array.isArray(b.tiktok_subplacements) && b.tiktok_subplacements.length)
    out.push('Lemon8 and PineDrama placements');
  if (b.deep_funnel_event_source === 'CRM') out.push('deep funnel optimization with CRM events');
  if (spec.spc_audience_age === 'ALL') out.push('targeting all ages (spc_audience_age ALL)');
  return out;
}
/** What a review says of them (one fixed sentence; the setting names are this module's own). */
export function tiktokSettingsAllowlistNotice(b: JsonObject): JsonObject {
  const features = tiktokSettingsAllowlistFeatures(b);
  return features.length
    ? {
        allowlist:
          'These settings are allowlist-only at TikTok (' +
          features.join(', ') +
          '): an advertiser that is not allowlisted gets code 40118 with nothing changed. Ask TikTok to allowlist this advertiser for them.',
      }
    : {};
}
/** TikTok's 40118 on a request that uses one of those settings says what to ask TikTok; any other refusal is returned as it came. */
export function withSettingsAllowlistHint(e: unknown, plan?: CompiledRequest): unknown {
  if (!(e instanceof MirrorError) || e.details?.provider_code !== 40118 || e.details?.allowlist !== undefined) return e;
  const features = plan && obj(plan.body) ? tiktokSettingsAllowlistFeatures(plan.body) : [];
  if (!features.length) return e;
  return new MirrorError(
    e.code,
    e.message,
    {
      ...e.details,
      allowlist:
        'TikTok refused this request with code 40118: the advertiser is not on its allowlist for ' +
        features.join(', ') +
        ', and nothing was changed. Ask TikTok to allowlist this advertiser for ' +
        features.join(', ') +
        '.',
    },
    e.status,
    e.retryable,
  );
}

/**
 * The budget strategy of a campaign or an ad group (campaign and ad group pages, 2026-12-06). `mode` is the budget mode in effect for the rule: the one sent, or
 * the create's default. `update` says that the request changes an existing object, where the mode must be sent with the strategy ("Only update it when also
 * updating budget_auto_adjust_strategy"; SCALE_BUDGET "requires BUDGET_MODE_DAY in the same request").
 */
export function assertBudgetStrategy(b: JsonObject, invalid: Invalid, mode: unknown, update: boolean): void {
  const s = b.budget_auto_adjust_strategy,
    setting = b.scale_budget_setting;
  if (s !== undefined && !['AUTO_BUDGET_INCREASE', 'SCALE_BUDGET', 'UNSET'].includes(s as string))
    invalid(
      'budget_auto_adjust_strategy',
      'budget_auto_adjust_strategy is AUTO_BUDGET_INCREASE, SCALE_BUDGET or UNSET.',
    );
  if (update && b.budget_mode !== undefined) {
    if (s === undefined)
      invalid('budget_mode', 'budget_mode is updated only together with budget_auto_adjust_strategy (TikTok’s page).');
    if (!['BUDGET_MODE_DYNAMIC_DAILY_BUDGET', 'BUDGET_MODE_DAY'].includes(b.budget_mode as string))
      invalid('budget_mode', 'An update takes budget_mode BUDGET_MODE_DYNAMIC_DAILY_BUDGET or BUDGET_MODE_DAY.');
  }
  if (s === 'SCALE_BUDGET' && mode !== 'BUDGET_MODE_DAY')
    invalid(
      update ? 'budget_mode' : 'budget_auto_adjust_strategy',
      'SCALE_BUDGET (safe budget increase) needs budget_mode BUDGET_MODE_DAY' +
        (update ? ' in the same request.' : '.'),
    );
  if (s === 'AUTO_BUDGET_INCREASE' && mode !== 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET')
    invalid(
      update ? 'budget_mode' : 'budget_auto_adjust_strategy',
      'AUTO_BUDGET_INCREASE (goal-based budget increase) needs budget_mode BUDGET_MODE_DYNAMIC_DAILY_BUDGET' +
        (update ? ' in the same request.' : '.'),
    );
  if (s === 'SCALE_BUDGET' || (update && s === undefined && setting !== undefined)) {
    if (
      !obj(setting) ||
      Object.keys(setting).some(k => !['target_cpa', 'increase_budget'].includes(k)) ||
      !positive(setting.target_cpa) ||
      !positive(setting.increase_budget)
    )
      invalid(
        'scale_budget_setting',
        'SCALE_BUDGET needs scale_budget_setting: {target_cpa, increase_budget}, both positive numbers.',
      );
    // "target_cpa ... greater than 0 and less than 1,500 USD, and less than the total budget (budget plus increase_budget)": the USD ceiling needs the
    // account currency and the total needs the budget, so each is judged only where it is known; TikTok's answer decides the rest.
    if (positive(b.budget) && (setting.target_cpa as number) >= b.budget + (setting.increase_budget as number))
      invalid('scale_budget_setting/target_cpa', 'target_cpa must be less than budget plus increase_budget.');
  } else if (setting !== undefined && !(update && s === undefined))
    // An edit may restate the setting of an object already on SCALE_BUDGET: the review judges it against the strategy read.
    invalid('scale_budget_setting', 'scale_budget_setting belongs to budget_auto_adjust_strategy SCALE_BUDGET.');
}

/** A request that sets a strategy that raises a day's budget on its own, or the safe increase's setting (the owner's condition: a spending policy must protect the account). */
export const raisingStrategy = (b: JsonObject): boolean =>
  b.budget_auto_adjust_strategy === 'AUTO_BUDGET_INCREASE' ||
  b.budget_auto_adjust_strategy === 'SCALE_BUDGET' ||
  b.scale_budget_setting !== undefined;
const ceil2 = (n: number) => Math.ceil(n * 100 - 1e-9) / 100;
/**
 * The most a day can spend under the budget and its strategy. SCALE_BUDGET: the budget plus increase_budget (the page's example: 50 and an increase of 50 reach 100).
 * AUTO_BUDGET_INCREASE: "increase by 20%, up to 10 times per day"; the page does not say whether the steps compound, so the fail-closed reading counts them
 * compounding (1.2 to the 10th, about 6.19 times the budget), as the owner's caps must not be judged on the smaller reading until the owner chooses it.
 */
export function budgetCeiling(strategy: unknown, budget: unknown, setting: unknown): number | undefined {
  if (typeof budget !== 'number' || !Number.isFinite(budget)) return undefined;
  if (strategy === 'AUTO_BUDGET_INCREASE') return ceil2(budget * 1.2 ** 10);
  if (strategy === 'SCALE_BUDGET') {
    const inc = obj(setting) ? setting.increase_budget : undefined;
    return typeof inc === 'number' && Number.isFinite(inc) ? ceil2(budget + inc) : undefined;
  }
  return budget;
}
/**
 * The owner-policy amounts of a budget, with its strategy: the ceiling in effect after the request (the request's fields, else the object's own as read),
 * against the ceiling in effect now. One amount per object under `<kind>:ID:ceiling` when either holds a raising strategy, so a budget-only edit of an object on
 * SCALE_BUDGET is judged at its ceiling and nothing is counted twice. Undefined when the request touches no budget field.
 */
export function ceilingPolicyAmounts(
  kind: string,
  id: unknown,
  b: JsonObject,
  held: JsonObject | undefined,
  creating: boolean,
): PolicyAmounts | undefined {
  const touches =
    b.budget !== undefined || b.budget_auto_adjust_strategy !== undefined || b.scale_budget_setting !== undefined;
  if (!touches) return undefined;
  const strategy = b.budget_auto_adjust_strategy ?? held?.budget_auto_adjust_strategy,
    setting = b.scale_budget_setting ?? held?.scale_budget_setting,
    budget = b.budget ?? held?.budget,
    after = budgetCeiling(strategy, budget, setting),
    now = creating
      ? undefined
      : budgetCeiling(held?.budget_auto_adjust_strategy, held?.budget, held?.scale_budget_setting),
    raising = (s: unknown) => s === 'AUTO_BUDGET_INCREASE' || s === 'SCALE_BUDGET';
  if (after === undefined || (!creating && now === undefined))
    throw new MirrorError(
      'POLICY_BASELINE_REQUIRED',
      'The current budget and strategy of the ' +
        kind +
        ' are not finite native amounts, so the most a day can spend cannot be judged.',
      {field: '/budget'},
      409,
    );
  const key =
      kind + ':' + String(id) + (raising(strategy) || raising(held?.budget_auto_adjust_strategy) ? ':ceiling' : ''),
    path = b.budget !== undefined ? '/budget' : '/budget_auto_adjust_strategy';
  return {
    creating,
    amounts: [{path, key, amount: after, decimal: String(after)}],
    old: creating ? [] : [{path, key, amount: now as number, decimal: String(now)}],
  };
}

/** The campaign fields of C10 and C11 that a create or an edit shares: shapes only, the campaign's own rules decide where each applies. */
export function assertCampaignSettings(b: JsonObject, invalid: Invalid): void {
  if (b.is_promotional_campaign !== undefined && typeof b.is_promotional_campaign !== 'boolean')
    invalid('is_promotional_campaign', 'is_promotional_campaign must be true or false.');
  if (b.rta_product_selection_enabled !== undefined) {
    if (typeof b.rta_product_selection_enabled !== 'boolean')
      invalid('rta_product_selection_enabled', 'rta_product_selection_enabled must be true or false.');
    if (b.rta_product_selection_enabled && b.rta_id === undefined)
      invalid('rta_product_selection_enabled', 'rta_product_selection_enabled true needs rta_id.');
  }
  if (
    b.customer_lifecycle_strategy !== undefined &&
    !['ALL_AUDIENCE', 'ACQUIRE_NEW_CUSTOMERS'].includes(b.customer_lifecycle_strategy as string)
  )
    invalid('customer_lifecycle_strategy', 'customer_lifecycle_strategy is ALL_AUDIENCE or ACQUIRE_NEW_CUSTOMERS.');
  const ex = b.excluded_audience_ids;
  if (
    ex !== undefined &&
    (!Array.isArray(ex) || !ex.length || ex.length > 20 || !ex.every(idOk) || new Set(ex).size !== ex.length)
  )
    invalid('excluded_audience_ids', 'excluded_audience_ids lists 1 to 20 unique custom audience IDs.');
}

/**
 * The ad group settings of G17 and E9 that the create carries (shapes). The campaign half is `adgroupSettingsCampaignCheck`.
 */
export function assertAdgroupSettings(b: JsonObject, invalid: Invalid): void {
  const sub = b.tiktok_subplacements;
  if (sub !== undefined) {
    if (
      !Array.isArray(sub) ||
      !sub.length ||
      !sub.every(v => ['LEMON8', 'PINE_DRAMA'].includes(v)) ||
      new Set(sub).size !== sub.length
    )
      invalid('tiktok_subplacements', 'tiktok_subplacements lists LEMON8 and PINE_DRAMA, each once.');
    if (
      b.placement_type !== 'PLACEMENT_TYPE_NORMAL' ||
      !Array.isArray(b.placements) ||
      !b.placements.includes('PLACEMENT_TIKTOK')
    )
      invalid(
        'tiktok_subplacements',
        'tiktok_subplacements needs placement_type PLACEMENT_TYPE_NORMAL with PLACEMENT_TIKTOK in placements.',
      );
  }
  const deep = [
    'deep_funnel_optimization_status',
    'deep_funnel_event_source',
    'deep_funnel_event_source_id',
    'deep_funnel_optimization_event',
  ];
  if (deep.some(k => b[k] !== undefined)) {
    if (b.promotion_type !== 'LEAD_GENERATION')
      invalid(
        'deep_funnel_optimization_status',
        'Deep funnel optimization is valid for promotion_type LEAD_GENERATION only.',
      );
    if (!['ON', 'OFF'].includes(b.deep_funnel_optimization_status as string))
      invalid('deep_funnel_optimization_status', 'deep_funnel_optimization_status is ON or OFF.');
    if (b.deep_funnel_optimization_status === 'ON') {
      if (!['PIXEL', 'OFFLINE', 'CRM'].includes(b.deep_funnel_event_source as string))
        invalid('deep_funnel_event_source', 'deep_funnel_event_source is PIXEL, OFFLINE or CRM.');
      if (!idOk(b.deep_funnel_event_source_id))
        invalid(
          'deep_funnel_event_source_id',
          'deep_funnel_event_source_id is the numeric ID of the pixel (/pixel/list/), offline event set (/offline/get/) or CRM event set (/crm/list/).',
        );
      if (
        typeof b.deep_funnel_optimization_event !== 'string' ||
        !/^[A-Z][A-Z0-9_]{0,63}$/.test(b.deep_funnel_optimization_event)
      )
        invalid(
          'deep_funnel_optimization_event',
          'deep_funnel_optimization_event is a standard event name such as SHOPPING.',
        );
    } else
      for (const k of deep.slice(1))
        if (b[k] !== undefined) invalid(k, k + ' is sent only with deep_funnel_optimization_status ON.');
  }
  for (const k of ['organic_comment_disabled', 'is_hfss', 'is_lhf_compliance'])
    if (b[k] !== undefined && typeof b[k] !== 'boolean') invalid(k, k + ' must be true or false.');
  if (b.is_hfss !== undefined && b.targeting_optimization_mode !== 'MANUAL')
    invalid('is_hfss', 'is_hfss is valid with targeting_optimization_mode MANUAL only (TikTok’s page).');
  if (
    b.organic_comment_disabled !== undefined &&
    b.placement_type === 'PLACEMENT_TYPE_NORMAL' &&
    !(Array.isArray(b.placements) && b.placements.includes('PLACEMENT_TIKTOK'))
  )
    invalid(
      'organic_comment_disabled',
      'organic_comment_disabled is valid with automatic placement, or with selected placements that include PLACEMENT_TIKTOK.',
    );
}

/** The ad group settings against the campaign row the review read (TikTok's pages, 2026-12-06). */
export function adgroupSettingsCampaignCheck(
  b: JsonObject,
  spec: JsonObject,
  campaign: JsonObject,
  invalid: Invalid,
): void {
  const rta = campaign.rta_id !== undefined && campaign.rta_id !== null && !['', '0'].includes(String(campaign.rta_id));
  if (Array.isArray(b.tiktok_subplacements) && b.tiktok_subplacements.length) {
    if (!['APP_PROMOTION', 'LEAD_GENERATION', 'WEB_CONVERSIONS'].includes(campaign.objective_type as string))
      invalid(
        'tiktok_subplacements',
        'tiktok_subplacements applies to app promotion, lead generation and website conversion campaigns.',
      );
    if (b.tiktok_subplacements.includes('LEMON8') && rta)
      invalid('tiktok_subplacements', 'LEMON8 is not supported when the campaign uses RTA (rta_id).');
    if (
      b.tiktok_subplacements.includes('LEMON8') &&
      campaign.objective_type === 'LEAD_GENERATION' &&
      b.promotion_type !== 'LEAD_GENERATION'
    )
      invalid(
        'tiktok_subplacements',
        'LEMON8 in a lead generation campaign needs the ad group promotion_type LEAD_GENERATION.',
      );
  }
  if (
    spec.zipcode_ids !== undefined &&
    Array.isArray(campaign.special_industries) &&
    campaign.special_industries.length
  )
    invalid(
      'targeting_spec/zipcode_ids',
      'ZIP code targeting is not supported in a campaign with special ad categories.',
    );
  // "ALL ... only when campaign smart_plus_adgroup_mode is MULTIPLE": judged only when the campaign row says its mode.
  if (
    spec.spc_audience_age === 'ALL' &&
    campaign.smart_plus_adgroup_mode !== undefined &&
    campaign.smart_plus_adgroup_mode !== 'MULTIPLE'
  )
    invalid(
      'targeting_spec/spc_audience_age',
      'spc_audience_age ALL needs a campaign whose smart_plus_adgroup_mode is MULTIPLE.',
    );
  if (
    b.budget_auto_adjust_strategy !== undefined &&
    b.budget_auto_adjust_strategy !== 'UNSET' &&
    campaign.budget_optimize_on !== false
  )
    invalid(
      'budget_auto_adjust_strategy',
      'An ad group budget strategy needs a campaign without campaign budget optimization (budget_optimize_on false).',
    );
}
