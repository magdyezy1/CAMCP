import type {EnumRule} from './enum-checks.js';

/**
 * TikTok's documented value lists for the classic campaign and ad group writes (r25-enum-checks, 2026-12-04), from API for Business v1.3
 * "Create a campaign" and "Create an ad group" (the captured action descriptions in .mirror/RAW/tiktok_native_action name every value below)
 * and the lists AMCP already holds (src/tiktok-report-source.ts objectives, src/tiktok-budgets.ts and src/tiktok-smart-plus-adgroups.ts budget
 * modes). Smart+ routes keep their family's own rules and are not listed. A description the capture cut short (app_promotion_type,
 * campaign_product_source, sales_destination) is advisory: its list may be incomplete.
 */
const classic = ['/v1.3/campaign/create/', '/v1.3/campaign/update/'],
  budgeted = [...classic, '/v1.3/adgroup/create/', '/v1.3/adgroup/update/'],
  docs = 'TikTok API for Business v1.3 campaign and ad group create (src/tiktok-enums.ts)';
const rule = (
  paths: readonly string[],
  field: string,
  values: readonly string[],
  authority: EnumRule['authority'] = 'authoritative',
): EnumRule => ({method: 'POST', paths, field, values, authority, source: docs});

export const tiktokEnumRules: readonly EnumRule[] = Object.freeze([
  rule(['/v1.3/campaign/create/'], 'objective_type', [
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
  rule(['/v1.3/campaign/create/'], 'campaign_type', ['REGULAR_CAMPAIGN', 'IOS14_CAMPAIGN']),
  rule(['/v1.3/campaign/create/'], 'campaign_app_profile_page_state', ['ON', 'OFF']),
  rule(['/v1.3/campaign/create/'], 'app_promotion_type', ['APP_INSTALL', 'APP_RETARGETING', 'APP_PREREGISTRATION'], 'advisory'),
  rule(['/v1.3/campaign/create/'], 'campaign_product_source', ['CATALOG', 'STORE'], 'advisory'),
  rule(['/v1.3/campaign/create/'], 'sales_destination', ['TIKTOK_SHOP', 'WEBSITE', 'APP'], 'advisory'),
]);
