import {assertNoMethodOverride, object} from './write-common.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {MirrorError} from './errors.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {defineFamily} from './family-kit.js';
import {collectViolations, refuseViolations, routeAlternative} from './violation-set.js';
import type {Violation} from './violation-set.js';
import {tiktokAudienceGetPath} from './tiktok-paths.js';
import {assertTiktokOwnedAudiences} from './tiktok-targeting.js';
import {
  assertBudgetStrategy,
  assertCampaignSettings,
  ceilingPolicyAmounts,
  raisingStrategy,
  tiktokSettingsAllowlistNotice,
  withSettingsAllowlistHint,
} from './tiktok-smart-plus-settings.js';

/**
 * Upgraded Smart+ campaign edits, per API for Business v1.3 "Update an Upgraded Smart+ Campaign" and "Get Upgraded
 * Smart+ Campaigns" (checked 2026-09-26): the name, the campaign budget (the shared budget under campaign budget
 * optimization, or the limit on ad group budgets otherwise) and the PO number.
 *
 * r25-m4b-smartsettings (E2, C10, C11; the same page, read 2026-12-06): `is_promotional_campaign` (APP_INSTALL only; allowlist-only),
 * `budget_auto_adjust_strategy` (AUTO_BUDGET_INCREASE and SCALE_BUDGET, both allowlist-only; no direct switch between them) with `budget_mode` ("Only update
 * it when also updating budget_auto_adjust_strategy"; SCALE_BUDGET needs BUDGET_MODE_DAY in the same request) and `scale_budget_setting`, and
 * `excluded_audience_ids` (a campaign with customer_lifecycle_strategy ACQUIRE_NEW_CUSTOMERS). The page does not say whether `excluded_audience_ids`
 * replaces or merges, so a list that leaves out an audience the campaign excludes is refused with the complete list. The RTA and customer lifecycle fields are
 * request parameters of the create only ("Once set, this field cannot be updated"). The budget fields are spend edits under the owner's spending policy; the
 * strategies that raise a daily budget count their ceiling.
 */
export const tiktokSmartPlusCampaignUpdatePath = '/v1.3/smart_plus/campaign/update/';
const editable = [
  'campaign_name',
  'budget',
  'po_number',
  'is_promotional_campaign',
  'budget_auto_adjust_strategy',
  'budget_mode',
  'scale_budget_setting',
  'excluded_audience_ids',
];
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const emoji = /\p{Extended_Pictographic}/u;
const width = (s: string) => [...s].reduce((n, c) => n + (/[぀-ヿ㐀-鿿豈-﫿가-힯]/.test(c) ? 2 : 1), 0);

export const tiktokSmartPlusCampaignUpdateKind = (p: CompiledRequest) =>
  p.gateway === 'tiktok_native_action' && p.method === 'POST' && p.path === tiktokSmartPlusCampaignUpdatePath;

function invalid(field: string, message: string): never {
  throw new MirrorError('INVALID_TIKTOK_SMART_PLUS_CAMPAIGN_UPDATE', message, {field});
}

const campaignCode = 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN_UPDATE';
/**
 * Validates the request before review; nothing here reads or contacts TikTok. Every rule is judged and the edit is refused once with all of them,
 * the impossible ones (a field this edit does not take, with where it can be changed instead) first (r25-restate-first, theme C; src/violation-set.ts).
 */
export function assertTiktokSmartPlusCampaignUpdate(plan: CompiledRequest, body: JsonObject): void {
  const found: Violation[] = [],
    rule = (check: () => void) => collectViolations(campaignCode, found, check);
  for (const extra of Object.keys(body).filter(k => !['advertiser_id', 'campaign_id', ...editable].includes(k)))
    found.push({
      field: extra,
      message: '"' + extra + '" is outside the qualified Smart+ campaign edit contract.',
      kind: 'impossible',
      alternatives:
        extra === 'operation_status'
          ? [
              routeAlternative(
                plan,
                'tiktok_smart_plus_campaign_status_update',
                {},
                'A campaign is paused or enabled through the Smart+ campaign status family.',
              ),
            ]
          : ['rta_id', 'rta_bid_enabled', 'rta_product_selection_enabled', 'customer_lifecycle_strategy'].includes(
                extra,
              )
            ? [
                {
                  kind: 'api_limit',
                  text: 'API limit: TikTok sets this field when the campaign is created and does not update it ("Once set, this field cannot be updated").',
                },
              ]
            : [
                {
                  kind: 'not_qualified',
                  text: 'No qualified route of AMCP changes this field of an existing Smart+ campaign.',
                },
              ],
    });
  rule(() => {
    if (body.advertiser_id !== undefined && String(body.advertiser_id) !== plan.accountId)
      invalid('advertiser_id', 'advertiser_id must equal the selected advertiser.');
  });
  rule(() => {
    if (typeof body.campaign_id !== 'string' || !/^[1-9][0-9]{0,31}$/.test(body.campaign_id))
      invalid('campaign_id', 'campaign_id must be the numeric ID of an Upgraded Smart+ campaign.');
  });
  rule(() => {
    // Not listed beside a field this edit does not take: that field is why nothing editable was sent, and it is already listed.
    if (!found.length && !editable.some(k => body[k] !== undefined))
      invalid('campaign_name', 'Send at least one of ' + editable.join(', ') + '.');
  });
  // r25-m4b-smartsettings (E2, C10, C11): the shapes of the page's further fields and the strategy's pairing rules.
  rule(() => assertCampaignSettings({is_promotional_campaign: body.is_promotional_campaign}, invalid));
  rule(() => assertCampaignSettings({excluded_audience_ids: body.excluded_audience_ids}, invalid));
  rule(() => {
    if (['budget_auto_adjust_strategy', 'budget_mode', 'scale_budget_setting'].some(k => body[k] !== undefined))
      assertBudgetStrategy(body, invalid, body.budget_mode, true);
  });
  rule(() => {
    if (
      body.campaign_name !== undefined &&
      (typeof body.campaign_name !== 'string' ||
        !body.campaign_name.trim() ||
        width(body.campaign_name) > 512 ||
        emoji.test(body.campaign_name))
    )
      invalid(
        'campaign_name',
        'campaign_name must be nonempty, at most 512 characters (Chinese and Japanese count twice) and without emoji.',
      );
  });
  rule(() => {
    if (
      body.budget !== undefined &&
      (typeof body.budget !== 'number' ||
        !Number.isFinite(body.budget) ||
        body.budget <= 0 ||
        Math.abs(body.budget * 100 - Math.round(body.budget * 100)) > 1e-9)
    )
      invalid('budget', 'budget must be a positive amount in the account currency with at most two decimals.');
  });
  rule(() => {
    if (
      body.po_number !== undefined &&
      (typeof body.po_number !== 'string' ||
        !body.po_number.trim() ||
        [...body.po_number].length > 100 ||
        /[\x00-\x1f]/.test(body.po_number))
    )
      invalid('po_number', 'po_number must be text of at most 100 characters.');
  });
  refuseViolations(campaignCode, found);
}

export function tiktokSmartPlusCampaignUpdateRead(plan: CompiledRequest) {
  return {
    path: '/v1.3/smart_plus/campaign/get/',
    query: {
      advertiser_id: plan.accountId,
      filtering: {campaign_ids: [(plan.body as JsonObject).campaign_id]},
      page_size: 100,
    },
    action: 'tiktok_smart_plus_campaign_get',
  };
}
const campaignOf = (plan: CompiledRequest, state: unknown[]) =>
  state
    .flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.list) ? s.data.list : []))
    .find((r: JsonObject) => String(r?.campaign_id) === (plan.body as JsonObject).campaign_id) as
    JsonObject | undefined;
/** What a budget strategy edit does to the money, in the page's own terms (TikTok's pages, read 2026-12-06). */
const strategyEffect = (b: JsonObject): string => {
  const s = b.scale_budget_setting as JsonObject | undefined;
  return b.budget_auto_adjust_strategy === 'SCALE_BUDGET' ||
    (b.budget_auto_adjust_strategy === undefined && s !== undefined)
    ? 'Sets the safe budget increase: the daily budget starts at the budget and rises by ' +
        String(s?.increase_budget) +
        ' while the cost per result stays within ' +
        String(s?.target_cpa) +
        ', so a day can spend up to the budget plus ' +
        String(s?.increase_budget) +
        '.'
    : b.budget_auto_adjust_strategy === 'AUTO_BUDGET_INCREASE'
      ? 'Sets the goal-based budget increase: the budget is the initial daily budget, and TikTok may raise it by 20%, up to 10 times a day, when utilization reaches 90%, resetting every day.'
      : b.budget_auto_adjust_strategy === 'UNSET'
        ? 'Removes the automatic budget increase.'
        : 'Changes the budget mode.';
};
/** Against the normalized review state: the campaign exists, and a budget edit applies only to a campaign that has a budget. */
export function tiktokSmartPlusCampaignUpdateImpact(plan: CompiledRequest, state: unknown[]): JsonObject {
  const b = plan.body as JsonObject,
    {advertiser_id: _advertiser, ...rest} = b, // next_call payloads carry the account in account_id
    c = campaignOf(plan, state);
  if (!c)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Smart+ campaign ' + b.campaign_id + ' was not returned for the selected advertiser.',
      {campaign_id: b.campaign_id},
    );
  if (
    b.budget !== undefined &&
    (c.budget_mode === 'BUDGET_MODE_INFINITE' || typeof c.budget !== 'number' || c.budget <= 0)
  )
    invalid(
      'budget',
      'Smart+ campaign ' +
        b.campaign_id +
        ' has no campaign budget (' +
        (c.budget_mode ?? 'no budget mode') +
        '); its budget mode cannot be changed after creation.',
    );
  const strategy = b.budget_auto_adjust_strategy,
    held = (c.budget_auto_adjust_strategy ?? 'UNSET') as string,
    raising = ['AUTO_BUDGET_INCREASE', 'SCALE_BUDGET'];
  // r25-m4b-smartsettings (E2, C10, C11): the page's conditions, judged against the campaign row the review read.
  if (b.budget_mode !== undefined && c.budget_optimize_on === false)
    invalid(
      'budget_mode',
      'Campaign ' +
        b.campaign_id +
        ' has campaign budget optimization off, and budget_mode is updated only with it on.',
    );
  if (strategy !== undefined) {
    if (raising.includes(strategy as string) && raising.includes(held) && strategy !== held)
      invalid(
        'budget_auto_adjust_strategy',
        'Campaign ' +
          b.campaign_id +
          ' uses ' +
          held +
          ': TikTok does not switch between AUTO_BUDGET_INCREASE and SCALE_BUDGET directly. Set UNSET first, then the other.',
      );
    if (raising.includes(strategy as string) && (c.budget_optimize_on === false || c.app_promotion_type === 'MINIS'))
      invalid(
        'budget_auto_adjust_strategy',
        'A budget increase needs campaign budget optimization on and no MINIS app promotion (TikTok’s page).',
      );
    if (
      strategy === 'SCALE_BUDGET' &&
      (!['APP_PROMOTION', 'WEB_CONVERSIONS', 'LEAD_GENERATION'].includes(c.objective_type) ||
        c.is_search_campaign === true)
    )
      invalid(
        'budget_auto_adjust_strategy',
        'SCALE_BUDGET applies to app promotion, website conversion and lead generation campaigns that are not Search.',
      );
  }
  if (strategy === undefined && b.scale_budget_setting !== undefined && held !== 'SCALE_BUDGET')
    throw new MirrorError(
      campaignCode,
      'Campaign ' +
        b.campaign_id +
        ' does not use SCALE_BUDGET (it uses ' +
        held +
        '), and scale_budget_setting belongs to it. Send budget_auto_adjust_strategy SCALE_BUDGET with budget_mode BUDGET_MODE_DAY and the setting together (details.fix).',
      {
        field: 'scale_budget_setting',
        fix_base: 'payload',
        fix: [
          {path: '/budget_auto_adjust_strategy', value: 'SCALE_BUDGET'},
          {path: '/budget_mode', value: 'BUDGET_MODE_DAY'},
        ],
        next_call: {
          tool: 'amcp_write',
          arguments: {
            action: 'prepare',
            gateway: plan.gateway,
            arguments: {
              action: 'tiktok_smart_plus_campaign_update',
              account_id: plan.accountId,
              payload: {
                ...rest,
                budget_auto_adjust_strategy: 'SCALE_BUDGET',
                budget_mode: 'BUDGET_MODE_DAY',
              },
            },
          },
        },
      },
    );
  if (
    b.is_promotional_campaign !== undefined &&
    !(c.objective_type === 'APP_PROMOTION' && c.app_promotion_type === 'APP_INSTALL')
  )
    invalid(
      'is_promotional_campaign',
      'is_promotional_campaign is valid for app promotion campaigns of type APP_INSTALL only.',
    );
  if (b.excluded_audience_ids !== undefined) {
    if (c.customer_lifecycle_strategy !== 'ACQUIRE_NEW_CUSTOMERS')
      invalid(
        'excluded_audience_ids',
        'Campaign ' +
          b.campaign_id +
          ' does not use customer_lifecycle_strategy ACQUIRE_NEW_CUSTOMERS, which excluded_audience_ids needs.',
      );
    const sent = (b.excluded_audience_ids as string[]).map(String),
      current = Array.isArray(c.excluded_audience_ids) ? (c.excluded_audience_ids as unknown[]).map(String) : [],
      left = current.filter(a => !sent.includes(a));
    // TikTok does not say whether the list replaces or merges: only a list that keeps every audience the campaign excludes is sent.
    if (left.length) {
      const merged = [...new Set([...current, ...sent])].sort();
      if (merged.length > 20)
        invalid(
          'excluded_audience_ids',
          'The campaign already excludes ' +
            current.length +
            ' audience(s) and TikTok takes at most 20: this list and the held ones make ' +
            merged.length +
            '.',
        );
      throw new MirrorError(
        campaignCode,
        'Campaign ' +
          b.campaign_id +
          ' excludes ' +
          left.length +
          ' audience(s) this list leaves out, and TikTok may take a list as the whole one, so AMCP never sends part of one. Send the complete list (details.fix) as excluded_audience_ids; details.next_call is that call. AMCP does not remove an excluded audience (not qualified: removal widens who the campaign reaches). Nothing was sent.',
        {
          field: 'excluded_audience_ids',
          fix_base: 'payload',
          fix: [{path: '/excluded_audience_ids', value: merged}],
          next_call: {
            tool: 'amcp_write',
            arguments: {
              action: 'prepare',
              gateway: plan.gateway,
              arguments: {
                action: 'tiktok_smart_plus_campaign_update',
                account_id: plan.accountId,
                payload: {...rest, excluded_audience_ids: merged},
              },
            },
          },
        },
      );
    }
    if (sent.length > 20)
      invalid('excluded_audience_ids', 'excluded_audience_ids lists 1 to 20 unique custom audience IDs.');
    assertTiktokOwnedAudiences(
      state,
      sent.filter(a => !current.includes(a)),
      invalid,
      'Smart+ campaigns',
    );
  }
  const changes: JsonObject = {};
  for (const k of editable) if (b[k] !== undefined) changes[k] = {before: c[k] ?? null, after: b[k]};
  const cbo = c.budget_optimize_on !== false,
    budgetEdit = ['budget_auto_adjust_strategy', 'budget_mode', 'scale_budget_setting'].some(k => b[k] !== undefined);
  return {
    provider: 'tiktok',
    scope: 'smart_plus_campaign_edits',
    // No page says that the promotional flag or an exclusion leaves delivery alone: both are counted as affecting serving.
    may_affect_serving:
      b.budget !== undefined ||
      budgetEdit ||
      b.is_promotional_campaign !== undefined ||
      b.excluded_audience_ids !== undefined,
    effect:
      b.budget !== undefined
        ? (cbo
            ? 'Replaces the shared campaign budget immediately'
            : "Replaces the limit on the total of this campaign's ad group budgets immediately") +
          (c.budget_auto_adjust_strategy === 'AUTO_BUDGET_INCREASE'
            ? '; with Goal-based budget increase the amount is the initial daily budget.'
            : '.') +
          (budgetEdit ? ' ' + strategyEffect(b) : '')
        : budgetEdit
          ? strategyEffect(b)
          : b.is_promotional_campaign !== undefined || b.excluded_audience_ids !== undefined
            ? 'Changes the promotional setting or the audiences the campaign excludes; TikTok’s page does not say how this changes delivery, so it is reviewed as one that can.'
            : 'Renames the campaign or changes its PO number; delivery is unchanged.',
    ...(strategy === 'UNSET' && held === 'SCALE_BUDGET'
      ? {
          note: 'Going from SCALE_BUDGET to UNSET needs a budget of at least the ad group spend (TikTok’s page); AMCP does not read the spend, so TikTok’s answer decides.',
        }
      : {}),
    ...tiktokSettingsAllowlistNotice(b),
    campaign: {
      campaign_id: b.campaign_id,
      budget_mode: c.budget_mode ?? null,
      campaign_budget_optimization: cbo,
      operation_status: c.operation_status ?? null,
    },
    changes,
    source: 'https://business-api.tiktok.com/portal/docs/update-an-upgraded-smart-campaign/v1.3',
  };
}
/** A budget edit is compared with the campaign's current budget under the owner spending policy. */
export function tiktokSmartPlusCampaignUpdatePolicyAmounts(plan: CompiledRequest, before: unknown) {
  if (!tiktokSmartPlusCampaignUpdateKind(plan)) return;
  const b = plan.body as JsonObject;
  // The budget with its strategy, judged at the most a day can spend: the safe increase's ceiling, the goal-based increase's worst case, and for a
  // budget-only edit of a campaign already on one of them the held strategy's ceiling (the helper reads it from the campaign row).
  return (
    ceilingPolicyAmounts(
      'campaign',
      b.campaign_id,
      b,
      campaignOf(plan, Array.isArray(before) ? before : []),
      false,
    ) ?? {
      creating: false,
      amounts: [],
      old: [],
    }
  );
}
export function tiktokSmartPlusCampaignUpdateVerification(plan: CompiledRequest) {
  const b = plan.body as JsonObject,
    expected: JsonObject = {campaign_id: b.campaign_id};
  // "Get Upgraded Smart+ Campaigns" returns every one of these (read 2026-12-06); excluded audiences are a set (the projection in src/tiktok-smart-plus-campaigns.ts).
  for (const k of editable) if (b[k] !== undefined && k !== 'excluded_audience_ids') expected[k] = b[k];
  if (Array.isArray(b.excluded_audience_ids))
    expected.excluded_audience_ids = [...b.excluded_audience_ids].map(String).sort();
  return [
    {
      path: '/v1.3/smart_plus/campaign/get/',
      query: {advertiser_id: plan.accountId, filtering: {campaign_ids: [b.campaign_id]}, page_size: 100},
      expected,
      id: b.campaign_id as string,
    },
  ];
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const tiktokSmartPlusCampaignUpdateFamily: ReviewedFamily = defineFamily({
  name: 'tiktok_smart_plus_campaign_edits',
  files: [
    'src/tiktok-smart-plus-campaign-updates.ts',
    ['tests/tiktok-smart-plus-campaign-updates.test.mjs', 'tests/tiktok-smart-plus-settings.test.mjs'],
  ],
  kind: tiktokSmartPlusCampaignUpdateKind,
  assert: (plan, gateway) => {
    assertNoMethodOverride(plan);
    gateway();
    assertTiktokSmartPlusCampaignUpdate(plan, object(plan.body));
  },
  snapshots: (plan, stateRead) => {
    const r = tiktokSmartPlusCampaignUpdateRead(plan),
      read = stateRead(r.path, r.query);
    read.action = r.action;
    // The audiences a campaign excludes are read as the ad group create reads its audiences (the owner check is on the ones the edit adds).
    const ids = (plan.body as JsonObject).excluded_audience_ids,
      audiences = Array.isArray(ids)
        ? stateRead(tiktokAudienceGetPath, {
            advertiser_id: plan.accountId,
            custom_audience_ids: [...new Set(ids.map(String))].sort(),
          })
        : undefined;
    if (audiences) audiences.action = 'tiktok_dmp_custom_audience_get';
    return audiences ? [read, audiences] : [read];
  },
  safeError: withSettingsAllowlistHint,
  impact: tiktokSmartPlusCampaignUpdateImpact,
  verification: (plan, result, before, verificationRead) =>
    tiktokSmartPlusCampaignUpdateVerification(plan).map(v => ({
      ...v,
      read: {...verificationRead(v.path, v.query), action: 'tiktok_smart_plus_campaign_get'},
    })),
  policyAmounts: (plan, before) => tiktokSmartPlusCampaignUpdatePolicyAmounts(plan, before),
  // A strategy that raises a day's budget by itself needs a spending policy on the account (the Meta budget schedules' precedent, 2026-09-29).
  requiresSpendPolicy: plan => raisingStrategy(plan.body as JsonObject),
  spendConfirmation: {
    needed: plan =>
      [
        'budget',
        'budget_auto_adjust_strategy',
        'budget_mode',
        'scale_budget_setting',
        'is_promotional_campaign',
        'excluded_audience_ids',
      ].some(k => (plan.body as JsonObject)[k] !== undefined),
    message:
      'A budget, a budget strategy, the promotional setting or the excluded audiences change how much a campaign spends or whom it reaches. Review them, then provide spend_change_confirmed=true.',
  },
});
