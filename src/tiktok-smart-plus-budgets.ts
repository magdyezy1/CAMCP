import {assertNoMethodOverride, object} from './write-common.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {MirrorError} from './errors.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {defineFamily} from './family-kit.js';
import {violationSet} from './violation-set.js';
import {
  ceilingPolicyAmounts,
  tiktokSettingsAllowlistNotice,
  withSettingsAllowlistHint,
} from './tiktok-smart-plus-settings.js';

/**
 * Upgraded Smart+ ad group budget updates, per API for Business v1.3 "Update the budgets of Upgraded Smart+ Ad
 * Groups" and "Get Upgraded Smart+ Ad Groups" (checked 2026-09-26). `budget` changes take effect immediately for up
 * to 20 ad groups. With Goal-based budget increase (AUTO_BUDGET_INCREASE) the budget is the initial daily budget that TikTok may raise during the day.
 *
 * r25-m4b-smartsettings (E8; the same page, read 2026-12-06): `scheduled_budget` (up to 20 items of `adgroup_id` and `scheduled_budget`; allowlist-only) schedules
 * a change that "takes effect from 00:00 the following day" in the ad account's time zone. For an ad group without campaign budget optimization the value is its
 * new dynamic daily budget. For one under campaign budget optimization the page says the value "will set the maximum daily budget control for the ad group" (and
 * asks for a min_budget or max_budget set at its creation, which AMCP cannot read): it is sent, and TikTok's answer decides. The page does not say whether `budget` and `scheduled_budget` may be sent together, so one of
 * them is sent per request. The page documents no read of a scheduled amount, so the write is not verified field by field (the verification declares it
 * unobservable). A scheduled amount needs a spending policy on the account; against a daily budget it is judged as a change of it, against a lifetime budget or the
 * maximum daily control of a campaign-budget-optimized ad group it is judged whole (no baseline), and an ad group on a budget strategy counts its ceiling.
 */
export const tiktokSmartPlusBudgetPath = '/v1.3/smart_plus/adgroup/budget/update/';
const getPath = '/v1.3/smart_plus/adgroup/get/';
// BUDGET_MODE_DAY is the mode an ad group on SCALE_BUDGET holds.
const modes = ['BUDGET_MODE_TOTAL', 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET', 'BUDGET_MODE_DAY'];
const raising = (s: unknown) => s === 'AUTO_BUDGET_INCREASE' || s === 'SCALE_BUDGET';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const numeric = (v: unknown) => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);

export const tiktokSmartPlusBudgetKind = (p: CompiledRequest) =>
  p.gateway === 'tiktok_native_action' && p.method === 'POST' && p.path === tiktokSmartPlusBudgetPath;

function invalid(field: string, message: string): never {
  throw new MirrorError('INVALID_TIKTOK_SMART_PLUS_BUDGET', message, {field});
}
/** The list this request carries: the immediate budgets, or the scheduled ones. */
const fieldOf = (b: JsonObject) => (b.scheduled_budget !== undefined ? 'scheduled_budget' : 'budget');
const rowsOf = (plan: CompiledRequest) => {
  const field = fieldOf(plan.body as JsonObject);
  return ((plan.body as JsonObject)[field] as JsonObject[]).map(r => ({
    adgroup_id: String(r.adgroup_id),
    value: r[field] as number,
  }));
};

/** Validates the request before review; nothing here reads or contacts TikTok. */
export function assertTiktokSmartPlusBudget(plan: CompiledRequest, body: JsonObject): void {
  // Every independent rule is judged and the update is refused once with all that are broken (r25-violations-waves-1).
  const set = violationSet('INVALID_TIKTOK_SMART_PLUS_BUDGET');
  set.rule('body', () => {
    const extra = Object.keys(body).find(k => !['advertiser_id', 'budget', 'scheduled_budget'].includes(k));
    if (extra) invalid(extra, '"' + extra + '" is outside the qualified Smart+ budget contract.');
  });
  set.rule('advertiser_id', () => {
    if (body.advertiser_id !== undefined && String(body.advertiser_id) !== plan.accountId)
      invalid('advertiser_id', 'advertiser_id must equal the selected advertiser.');
  });
  // TikTok's page says either has to be set and does not say that both may be sent together: one list per request.
  set.rule('scheduled_budget', () => {
    if (body.budget !== undefined && body.scheduled_budget !== undefined)
      invalid(
        'scheduled_budget',
        'Send budget or scheduled_budget, one per request: TikTok’s page says either has to be set and does not say that both may be sent together.',
      );
  });
  const field = fieldOf(body),
    rows = body[field];
  set.rule(field, () => {
    if (!Array.isArray(rows) || !rows.length || rows.length > 20)
      invalid(field, field + ' must list 1 to 20 ad groups.');
  });
  const seen = new Set<string>();
  if (Array.isArray(rows))
    rows.slice(0, 20).forEach((r: unknown, i: number) => {
      set.rule(field + '/' + i, () => {
        if (!obj(r)) invalid(field + '/' + i, 'Each entry must be an object.');
        const bad = Object.keys(r).find(k => !['adgroup_id', field].includes(k));
        if (bad) invalid(field + '/' + i + '/' + bad, '"' + bad + '" is outside the qualified Smart+ budget contract.');
        if (!numeric(r.adgroup_id)) invalid(field + '/' + i + '/adgroup_id', 'adgroup_id must be a numeric TikTok ID.');
        if (seen.has(r.adgroup_id)) invalid(field + '/' + i + '/adgroup_id', 'Each ad group may appear once.');
        seen.add(r.adgroup_id);
        const v = r[field];
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || Math.abs(v * 100 - Math.round(v * 100)) > 1e-9)
          invalid(field + '/' + i + '/' + field, field + ' must be a positive number with at most two decimals.');
      });
    });
  set.done();
}

export function tiktokSmartPlusBudgetRead(plan: CompiledRequest) {
  return {
    path: getPath,
    query: {
      advertiser_id: plan.accountId,
      filtering: {adgroup_ids: rowsOf(plan).map(r => r.adgroup_id)},
      page_size: 100,
    },
    action: 'tiktok_smart_plus_adgroup_get',
  };
}
const current = (state: unknown[]) =>
  state.flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.list) ? s.data.list : [])) as JsonObject[];
/** Against the normalized review state: each ad group exists and has its own lifetime or dynamic daily budget. */
export function tiktokSmartPlusBudgetImpact(plan: CompiledRequest, state: unknown[]): JsonObject {
  const groups = current(state),
    scheduled = fieldOf(plan.body as JsonObject) === 'scheduled_budget';
  const changes = rowsOf(plan).map(r => {
    const g = groups.find(x => String(x.adgroup_id) === r.adgroup_id);
    if (!g)
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'Smart+ ad group ' + r.adgroup_id + ' was not returned for the selected advertiser.',
        {adgroup_id: r.adgroup_id},
      );
    // A scheduled amount for an ad group of a campaign with budget optimization "will set the maximum daily budget control for the ad group" ("Update the Budgets of
    // Upgraded Smart+ Ad Groups", read 2026-12-06: it asks such an ad group for a min_budget or max_budget set at its creation, a prerequisite AMCP cannot read,
    // since the ad group read returns min_budget only): it is sent and TikTok's answer decides.
    const own =
      modes.includes(g.budget_mode) && typeof g.budget === 'number' && Number.isFinite(g.budget) && g.budget > 0;
    if (!own && !scheduled)
      invalid(
        'budget',
        'Smart+ ad group ' +
          r.adgroup_id +
          ' has no ad group budget of its own (' +
          (g.budget_mode ?? 'no budget mode') +
          '); campaign-budget-optimized ad groups need their campaign budget changed instead.',
      );
    return {
      adgroup_id: r.adgroup_id,
      name: g.adgroup_name ?? null,
      budget_mode: g.budget_mode ?? null,
      before: own ? g.budget : null,
      after: r.value,
      ...(scheduled
        ? {
            schedule: !own
              ? 'The amount becomes this ad group’s maximum daily budget control from 00:00 the following day, in the ad account’s time zone (the ad group is under campaign budget optimization; it has no budget of its own).'
              : g.budget_mode === 'BUDGET_MODE_TOTAL'
                ? 'The amount becomes this ad group’s dynamic daily budget from 00:00 the following day, in the ad account’s time zone, and replaces its lifetime budget of ' +
                  String(g.budget) +
                  ' as a daily amount: it is judged as a new daily amount, not as a change of the lifetime one.'
                : 'The amount becomes this ad group’s dynamic daily budget from 00:00 the following day, in the ad account’s time zone; its budget today is unchanged. The page documents no way to cancel a scheduled amount.',
          }
        : {}),
      ...(typeof g.budget === 'number' && raising(g.budget_auto_adjust_strategy)
        ? {
            held_strategy:
              String(g.budget_auto_adjust_strategy) + ': the ceiling of a day counts, not the budget alone.',
          }
        : {}),
      ...(g.budget_auto_adjust_strategy === 'AUTO_BUDGET_INCREASE'
        ? {
            goal_based_increase:
              'The new amount is the initial daily budget; TikTok may raise spend by 20% steps, up to 10 times a day, and resets it daily.',
          }
        : {}),
    };
  });
  return {
    provider: 'tiktok',
    scope: 'smart_plus_adgroup_budgets',
    may_affect_serving: true,
    effect: scheduled
      ? 'Schedules a new daily budget for each listed Upgraded Smart+ ad group, from 00:00 the following day in the ad account’s time zone. TikTok documents no read of a scheduled amount, so AMCP cannot verify it afterwards field by field.'
      : 'Replaces the budgets of the listed Upgraded Smart+ ad groups immediately.',
    ...(scheduled ? tiktokSettingsAllowlistNotice({scheduled_budget: []}) : {}),
    changes,
    source: 'https://business-api.tiktok.com/portal/docs/update-the-budgets-of-upgraded-smart-ad-groups/v1.3',
  };
}
/** Each new amount is compared with its own ad group's current budget under the owner spending policy. */
export function tiktokSmartPlusBudgetPolicyAmounts(plan: CompiledRequest, before: unknown) {
  if (!tiktokSmartPlusBudgetKind(plan)) return;
  const groups = current(Array.isArray(before) ? before : []),
    rows = rowsOf(plan),
    field = fieldOf(plan.body as JsonObject),
    amounts: {path: string; key: string; amount: number; decimal?: string}[] = [],
    old: {path: string; key: string; amount: number; decimal?: string}[] = [];
  rows.forEach((r, i) => {
    const g = groups.find(x => String(x.adgroup_id) === r.adgroup_id),
      path = '/' + field + '/' + i + '/' + field;
    // A scheduled amount is a new daily amount. Against a lifetime budget or none of its own (campaign budget optimization: the ad group's maximum daily
    // budget control) there is no daily amount to compare it with, so it is judged whole against the caps and refused where a cap needs a baseline.
    // An ad group on SCALE_BUDGET holds BUDGET_MODE_DAY: its daily budget is as comparable as a dynamic daily one, and its ceiling counts.
    if (
      field === 'scheduled_budget' &&
      !['BUDGET_MODE_DYNAMIC_DAILY_BUDGET', 'BUDGET_MODE_DAY'].includes(String(g?.budget_mode))
    ) {
      amounts.push({
        path,
        key: 'adgroup:' + r.adgroup_id + (g?.budget_mode === 'BUDGET_MODE_TOTAL' ? ':scheduled' : ':max_daily'),
        amount: r.value,
        decimal: String(r.value),
      });
      return;
    }
    // The ad group's held strategy counts too: its ceiling of a day, not the budget alone (the helper reads it from the ad group row).
    const p = ceilingPolicyAmounts('adgroup', r.adgroup_id, {budget: r.value}, g, false),
      now = p?.old?.[0],
      next = p?.amounts[0];
    if (!now || !next)
      throw new MirrorError(
        'POLICY_BASELINE_REQUIRED',
        'The current budget of Smart+ ad group ' + r.adgroup_id + ' is not a finite native amount.',
        {field: path},
        409,
      );
    amounts.push({...next, path} as (typeof amounts)[number]);
    old.push({...now, path} as (typeof old)[number]);
  });
  return {creating: false, amounts, old};
}
/** One read per ad group confirms the new budget. */
export function tiktokSmartPlusBudgetVerification(plan: CompiledRequest) {
  return rowsOf(plan).map(r => ({
    path: getPath,
    query: {advertiser_id: plan.accountId, filtering: {adgroup_ids: [r.adgroup_id]}, page_size: 100},
    // A scheduled amount has no read: the ad group is read back (it must still exist) and nothing else is claimed (the review says so).
    expected:
      fieldOf(plan.body as JsonObject) === 'scheduled_budget'
        ? {adgroup_id: r.adgroup_id}
        : {adgroup_id: r.adgroup_id, budget: r.value},
    ...(fieldOf(plan.body as JsonObject) === 'scheduled_budget' ? {unobservable: ['scheduled_budget']} : {}),
    id: r.adgroup_id,
  }));
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const tiktokSmartPlusBudgetFamily: ReviewedFamily = defineFamily({
  name: 'tiktok_smart_plus_budgets',
  files: [
    'src/tiktok-smart-plus-budgets.ts',
    ['tests/tiktok-smart-plus-budgets.test.mjs', 'tests/tiktok-smart-plus-settings.test.mjs'],
  ],
  safeError: withSettingsAllowlistHint,
  kind: tiktokSmartPlusBudgetKind,
  assert: (plan, gateway) => {
    assertNoMethodOverride(plan);
    gateway();
    assertTiktokSmartPlusBudget(plan, object(plan.body));
  },
  snapshots: (plan, stateRead) => {
    const r = tiktokSmartPlusBudgetRead(plan),
      read = stateRead(r.path, r.query);
    read.action = r.action;
    return [read];
  },
  impact: tiktokSmartPlusBudgetImpact,
  verification: (plan, result, before, verificationRead) =>
    tiktokSmartPlusBudgetVerification(plan).map(v => ({
      ...v,
      read: {...verificationRead(v.path, v.query), action: 'tiktok_smart_plus_adgroup_get'},
    })),
  policyAmounts: (plan, before) => tiktokSmartPlusBudgetPolicyAmounts(plan, before),
  // A deferred amount that AMCP cannot read back needs a spending policy on the account, as Meta's budget schedules do (owner's conditions, 2026-09-29).
  requiresSpendPolicy: plan => (plan.body as JsonObject).scheduled_budget !== undefined,
});
