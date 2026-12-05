import type {EnumRule} from './enum-checks.js';

/**
 * X Ads' documented value lists for line item writes (r25-enum-checks, read 2026-12-04, https://docs.x.com/x-ads-api/campaign-management; the older
 * developer.x.com page refused the fetch). The page lists objective and placements as current, but spells one objective two ways (PREROLL_VIEWS,
 * VIDEO_VIEWS_PREROLL) and says Promoted Trends are not in the API, so both are advisory: a warning only. entity_status, bid_strategy and goal are
 * not enumerated by the page (it only shows ACTIVE and PAUSED, TARGET and AUTO, APP_INSTALLS), so no list is held and nothing is checked.
 * Placements are sent as a list or a comma-joined string; both are read value by value.
 */
const lineItems = [/^\/12\/accounts\/[^/]+\/line_items(?:\/[^/]+)?$/];
const source = 'X Ads API campaign management docs (src/x-enums.ts)';
const rule = (field: string, values: readonly string[]): EnumRule => ({
  methods: ['POST', 'PUT'],
  paths: lineItems,
  field,
  values,
  authority: 'advisory',
  source,
});

export const xEnumRules: readonly EnumRule[] = Object.freeze([
  rule('objective', [
    'APP_ENGAGEMENTS',
    'APP_INSTALLS',
    'FOLLOWERS',
    'ENGAGEMENTS',
    'REACH',
    'VIDEO_VIEWS',
    'PREROLL_VIEWS',
    'WEBSITE_CLICKS',
  ]),
  rule('placements', [
    'ALL_ON_TWITTER',
    'PUBLISHER_NETWORK',
    'TWITTER_PROFILE',
    'TWITTER_SEARCH',
    'TWITTER_TIMELINE',
    'SPOTLIGHT',
    'TREND',
  ]),
]);
