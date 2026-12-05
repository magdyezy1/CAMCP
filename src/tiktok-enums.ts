import type {EnumRule} from './enum-checks.js';

/**
 * TikTok's documented value lists for the classic campaign and ad group writes (r25-enum-checks, 2026-12-04), from API for Business v1.3
 * re-read 2026-12-04 through the doc endpoint https://business-api.tiktok.com/gateway/api/doc/client/node/get/v2/?language=ENGLISH&version=1.3
 * with content_slug create-a-campaign, create-an-ad-group, update-a-campaign, update-an-ad-group and budget. Smart+ routes keep their family's
 * own rules and are not listed.
 */
const unset = 'UNSET',
  create = ['/v1.3/campaign/create/'],
  adgroupCreate = ['/v1.3/adgroup/create/'],
  docs = 'TikTok API for Business v1.3 docs, slugs create-a-campaign, create-an-ad-group, budget (src/tiktok-enums.ts)';
const rule = (
  paths: readonly string[],
  field: string,
  values: readonly string[],
  authority: EnumRule['authority'] = 'authoritative',
): EnumRule => ({methods: ['POST'], paths, field, values, authority, source: docs});

export const tiktokEnumRules: readonly EnumRule[] = Object.freeze([
  // Objectives: no current page enumerates them (slug create-a-campaign links to https://business-api.tiktok.com/marketing_api/docs?id=1737585562434561;
  // 2026-12-04 re-read: the nine below are the ones the docs and AMCP name), so the row is advisory (lead and owner rule, 2026-12-04: a false
  // refusal is worse than TikTok's own, which costs nothing). Make it authoritative only when a current page enumerates every objective.
  rule(
    create,
    'objective_type',
    [
      'REACH',
      'RF_REACH',
      'TRAFFIC',
      'VIDEO_VIEWS',
      'LEAD_GENERATION',
      'ENGAGEMENT',
      'APP_PROMOTION',
      'WEB_CONVERSIONS',
      'PRODUCT_SALES',
    ],
    'advisory',
  ),
  // Campaign create and the Budget page (slug `budget`) agree on the four modes. The ad group create page names only BUDGET_MODE_TOTAL and the
  // Budget page lists three for an ad group (no INFINITE), but a Reach & Frequency ad group is not covered by either: advisory.
  // The campaign and ad group update routes take no budget_mode (slugs update-a-campaign, update-an-ad-group), so they are not listed.
  rule(create, 'budget_mode', [
    'BUDGET_MODE_DAY',
    'BUDGET_MODE_TOTAL',
    'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
    'BUDGET_MODE_INFINITE',
  ]),
  rule(
    adgroupCreate,
    'budget_mode',
    ['BUDGET_MODE_DAY', 'BUDGET_MODE_TOTAL', 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET', 'BUDGET_MODE_INFINITE'],
    'advisory',
  ),
  // UNSET is what /campaign/get/ returns for a field never set (read-only check by the lead, 2026-12-04: app_promotion_type "UNSET"), and the
  // clone (src/tiktok-campaign-clone.ts) copies read values into a create that TikTok accepts: UNSET is admitted on every field it copies.
  rule(create, 'campaign_type', ['REGULAR_CAMPAIGN', 'IOS14_CAMPAIGN', unset]),
  rule(create, 'campaign_app_profile_page_state', ['ON', 'OFF', unset]),
  rule(create, 'campaign_product_source', ['CATALOG', 'STORE', unset]),
  // Advisory: the list gained WEB_AND_APP recently, so new values may keep coming (lead, 2026-12-04).
  rule(create, 'sales_destination', ['TIKTOK_SHOP', 'WEBSITE', 'APP', 'WEB_AND_APP', unset], 'advisory'),
  // The page lists three, but Smart+ names MINIS too: a route that may take more is advisory.
  rule(create, 'app_promotion_type', ['APP_INSTALL', 'APP_RETARGETING', 'APP_PREREGISTRATION', unset], 'advisory'),
]);
