import type {EnumRule} from './enum-checks.js';

/**
 * TikTok's documented value lists for the classic campaign and ad group writes (r25-enum-checks, 2026-12-04), from API for Business v1.3
 * "Create a campaign" (https://business-api.tiktok.com/portal/docs?id=1739318962329602, captured 2026-09-04 in
 * .mirror/RAW/tiktok_native_action; it names every value below) and the lists AMCP already holds (src/tiktok-report-source.ts objectives,
 * src/tiktok-budgets.ts and src/tiktok-smart-plus-adgroups.ts budget modes). Smart+ routes keep their family's own rules and are not listed.
 * A description the capture cut short (app_promotion_type, campaign_product_source, sales_destination) is advisory: its list may be incomplete.
 */
const classic = ['/v1.3/campaign/create/', '/v1.3/campaign/update/'],
  budgeted = [...classic, '/v1.3/adgroup/create/', '/v1.3/adgroup/update/'],
  create = ['/v1.3/campaign/create/'],
  docs = 'TikTok API for Business v1.3 campaign and ad group create (src/tiktok-enums.ts)';
const rule = (
  paths: readonly string[],
  field: string,
  values: readonly string[],
  authority: EnumRule['authority'] = 'authoritative',
): EnumRule => ({methods: ['POST'], paths, field, values, authority, source: docs});

export const tiktokEnumRules: readonly EnumRule[] = Object.freeze([
  // Objectives list: https://business-api.tiktok.com/portal/docs?id=1737585562434561 (the nine AMCP holds, 2026-12-04). If TikTok adds an
  // objective, a valid create is refused until this row gains it: flip the row to 'advisory' (a warning only) and add the value.
  rule(create, 'objective_type', [
    'REACH',
    'RF_REACH',
    'TRAFFIC',
    'VIDEO_VIEWS',
    'LEAD_GENERATION',
    'ENGAGEMENT',
    'APP_PROMOTION',
    'WEB_CONVERSIONS',
    'PRODUCT_SALES',
  ]),
  rule(budgeted, 'budget_mode', [
    'BUDGET_MODE_DAY',
    'BUDGET_MODE_TOTAL',
    'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
    'BUDGET_MODE_INFINITE',
  ]),
  rule(create, 'campaign_type', ['REGULAR_CAMPAIGN', 'IOS14_CAMPAIGN']),
  rule(create, 'campaign_app_profile_page_state', ['ON', 'OFF']),
  rule(create, 'app_promotion_type', ['APP_INSTALL', 'APP_RETARGETING', 'APP_PREREGISTRATION'], 'advisory'),
  rule(create, 'campaign_product_source', ['CATALOG', 'STORE'], 'advisory'),
  rule(create, 'sales_destination', ['TIKTOK_SHOP', 'WEBSITE', 'APP'], 'advisory'),
]);
