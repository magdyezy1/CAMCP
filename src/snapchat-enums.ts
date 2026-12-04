import type {EnumRule} from './enum-checks.js';

/**
 * Snapchat's documented value lists for campaign and ad squad writes (r25-enum-checks, read 2026-12-04):
 * - https://developers.snap.com/api/marketing-api/Ads-API/campaigns: status (ACTIVE, PAUSED) is closed and refuses. The objective list conflicts
 *   within the page (values in its translation table are missing from its main list) and the objective_v2 values are separate: advisory.
 * - https://developers.snap.com/api/marketing-api/Ads-API/ad-squads: type (SNAP_ADS, LENS, FILTER) and status are closed and refuse.
 *   bid_strategy (the page spells AUTO_BID and AUTOBID) and optimization_goal (its two tables differ) are advisory.
 * Records are wrapped (`campaigns[]`, `adsquads[]`). A route with a family of its own keeps the family's rules (assertWriteShape skips this table).
 */
const campaigns = [/^\/v1\/adaccounts\/[^/]+\/campaigns$/],
  adSquads = [/^\/v1\/(?:adaccounts|campaigns)\/[^/]+\/adsquads$/];
const source = 'Snap Marketing API, campaigns and ad squads (src/snapchat-enums.ts)';
const rule = (
  paths: readonly RegExp[],
  field: string,
  values: readonly string[],
  authority: EnumRule['authority'] = 'advisory',
): EnumRule => ({methods: ['POST', 'PUT'], paths, field, values, authority, source});

export const snapchatEnumRules: readonly EnumRule[] = Object.freeze([
  rule(campaigns, 'campaigns[].status', ['ACTIVE', 'PAUSED'], 'authoritative'),
  rule(campaigns, 'campaigns[].objective', [
    'BRAND_AWARENESS',
    'APP_CONVERSION',
    'APP_INSTALL',
    'CATALOG_SALES',
    'ENGAGEMENT',
    'LEAD_GENERATION',
    'VIDEO_VIEW',
    'WEB_CONVERSION',
    'PROMOTE_STORIES',
    'PROMOTE_PLACES',
  ]),
  rule(adSquads, 'adsquads[].status', ['ACTIVE', 'PAUSED'], 'authoritative'),
  rule(adSquads, 'adsquads[].type', ['SNAP_ADS', 'LENS', 'FILTER'], 'authoritative'),
  rule(adSquads, 'adsquads[].bid_strategy', [
    'AUTO_BID',
    'AUTOBID',
    'LOWEST_COST_WITH_MAX_BID',
    'TARGET_COST',
    'MIN_ROAS',
  ]),
  rule(adSquads, 'adsquads[].optimization_goal', [
    'IMPRESSIONS',
    'SWIPES',
    'APP_INSTALLS',
    'VIDEO_VIEWS',
    'VIDEO_VIEWS_15_SEC',
    'USES',
    'STORY_OPENS',
    'PIXEL_PAGE_VIEW',
    'PIXEL_ADD_TO_CART',
    'PIXEL_PURCHASE',
    'PIXEL_SIGNUP',
    'APP_ADD_TO_CART',
    'APP_PURCHASE',
    'APP_SIGNUP',
    'APP_REENGAGE_OPEN',
    'APP_REENGAGE_PURCHASE',
    'LANDING_PAGE_VIEW',
    'LEAD_FORM_SUBMISSIONS',
  ]),
]);
