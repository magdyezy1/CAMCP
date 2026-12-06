import {normalizeAccount} from './account-id.js';
import {responseData, assertNoMethodOverride, object} from './write-common.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {MirrorError} from './errors.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {defineFamily} from './family-kit.js';
import {tiktokAdvertiserRead} from './tiktok-advertiser-state.js';
import {impossibleRule, violationSet} from './violation-set.js';
import {assertCatalogCampaign, catalogCampaignNotice, catalogCampaignSummary} from './tiktok-smart-plus-catalog.js';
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
 * Paused Upgraded Smart+ website-conversion and lead-generation campaigns, per API for Business v1.3 "Create an
 * Upgraded Smart+ Campaign" and "Get Upgraded Smart+ Campaigns" (checked 2026-09-26). Promotional and iOS 14 dedicated
 * retargeting campaigns, and allowlist-only Goal-based budget increase, are outside this
 * contract. Campaigns are created with operation_status DISABLE, since TikTok's default is ENABLE.
 *
 * r25-smartplus-catalog (create-an-upgraded-smart-campaign, read 2026-12-04): `catalog_enabled` and `catalog_type` build the catalog campaigns of the
 * sales objective: WEB_CONVERSIONS with a website destination (ECOMMERCE, TRAVEL_ENTERTAINMENT, MINI_SERIES (allowlist-only), GENERIC) and Sales to an
 * app (sales_destination APP, "product catalog required": ECOMMERCE or TRAVEL_ENTERTAINMENT). The rules are src/tiktok-smart-plus-catalog.ts.
 *
 * R2.5 M4 (package r25-m4-search2): a Search campaign. TikTok's hub "Create Upgraded Smart+ Search Ads Campaigns"
 * (https://business-api.tiktok.com/portal/docs/create-upgraded-smart-search-ads-campaigns/v1.3) and its Sales/Web non-catalog page
 * (https://business-api.tiktok.com/portal/docs/create-an-upgraded-smart-non-catalog-search-ads-campaign-for-web/v1.3), as the lead's
 * documentation sessions read them on 2026-11-20 (impl/r25-m4-DOCS-EVIDENCE.md, section 6) and 2026-11-21 (impl/r25-m4-search2-DOCS.md,
 * pages P1 to P6 and P13), say that /smart_plus/campaign/create/ takes `is_search_campaign: true` with objective_type WEB_CONVERSIONS and
 * sales_destination WEBSITE (Sales with a website destination), and for Lead Generation; the hub offers no Traffic. The key is a boolean.
 * TikTok fixes it once the campaign exists (the manual create page: "Once set, this field cannot be updated"), so the edit family
 * (src/tiktok-smart-plus-campaign-updates.ts) keeps refusing it. Search campaigns are allowlist-only for each objective: an advertiser that
 * is not on the list is refused at this create with code 40118 (Return codes, read 2026-11-20), which AMCP records as rejected with nothing
 * created (src/tiktok-write-rejection.ts), and no read shows the list, so the review names it.
 *
 * S2-1 (the lead's review of 27528f0e): "When is_search_campaign is true, you can only set budget_optimize_on to false" ("Create an Upgraded
 * Smart+ Campaign", P13), and both Search pages ask for "Campaign budget strategy: Ad group budget". TikTok's default is true, so a body that
 * leaves the key out is refused too: a Search campaign here sends `budget_optimize_on: false` and nothing else, and its budget is its ad groups'
 * (the campaign's own mode is BUDGET_MODE_INFINITE, or a limit: BUDGET_MODE_DAY or BUDGET_MODE_TOTAL). A campaign that is not a Search one keeps
 * TikTok's default. A read that carries no `is_search_campaign` is a campaign that is not Search (the pages' get examples show none on one), so a
 * false that was sent verifies against it (S4-4).
 */
export const tiktokSmartPlusCampaignPath = '/v1.3/smart_plus/campaign/create/';
export const tiktokSmartPlusCampaignSource =
  'https://business-api.tiktok.com/portal/docs/create-an-upgraded-smart-campaign/v1.3';
const keys = [
  'advertiser_id',
  'request_id',
  'operation_status',
  'objective_type',
  'sales_destination',
  'campaign_type',
  'campaign_name',
  'special_industries',
  'budget_optimize_on',
  'budget_mode',
  'budget',
  'po_number',
  'is_search_campaign',
  'app_id',
  'app_promotion_type',
  // r25-smartplus-app-rest (create-an-upgraded-smart-campaign, v1.3, read 2026-12-04): the iOS 14 dedicated campaign's and the RTA's fields.
  'disable_skan_campaign',
  'gaming_ad_compliance_agreement',
  'postback_window_mode',
  'rta_id',
  'rta_bid_enabled',
  // r25-smartplus-catalog: the catalog campaigns (src/tiktok-smart-plus-catalog.ts).
  'catalog_enabled',
  'catalog_type',
  // r25-m4b-smartsettings (C10, C11; create-an-upgraded-smart-campaign, read 2026-12-06): promotional campaigns, the customer lifecycle strategy with its
  // excluded audiences, the RTA product selection and the goal-based and safe budget increases. Each allowlist-only setting is gated, never refused here.
  'is_promotional_campaign',
  'rta_product_selection_enabled',
  'customer_lifecycle_strategy',
  'excluded_audience_ids',
  'budget_auto_adjust_strategy',
  'scale_budget_setting',
];
// `app_id` stays a known key so that its own refusal (above) says why, instead of "outside the contract".
/**
 * What the review of a Search campaign says of the list that decides it (R2.5 M4, package r25-m4-search2): TikTok documents no read of
 * its Search allowlist, so only its refusal at this create tells.
 */
export const tiktokSmartPlusSearchAllowlistNotice =
  'Smart+ Search campaigns are allowlist-only for each objective: TikTok refuses an advertiser that is not on its allowlist for this objective with code 40118 or with code 40002 (the message that the account has no access to this Search campaign type), and nothing is created.';
const cboModes = ['BUDGET_MODE_DYNAMIC_DAILY_BUDGET', 'BUDGET_MODE_TOTAL'];
const limitModes = ['BUDGET_MODE_INFINITE', 'BUDGET_MODE_DAY', 'BUDGET_MODE_TOTAL'];
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const emoji = /\p{Extended_Pictographic}/u;
// TikTok counts each Chinese or Japanese character as two.
const width = (s: string) => [...s].reduce((n, c) => n + (/[぀-ヿ㐀-鿿豈-﫿가-힯]/.test(c) ? 2 : 1), 0);

export const tiktokSmartPlusCampaignKind = (p: CompiledRequest) =>
  p.gateway === 'tiktok_native_action' && p.method === 'POST' && p.path === tiktokSmartPlusCampaignPath;

function invalid(field: string, message: string): never {
  throw new MirrorError('INVALID_TIKTOK_SMART_PLUS_CAMPAIGN', message, {field});
}
/** The documented defaults, applied so review and verification compare the campaign TikTok will create. */
export function tiktokSmartPlusCampaignSettings(body: JsonObject): JsonObject {
  const cbo = body.budget_optimize_on ?? true;
  return {cbo, mode: body.budget_mode ?? (cbo ? 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET' : 'BUDGET_MODE_INFINITE')};
}

/** Validates the request before review; nothing here reads or contacts TikTok. */
export function assertTiktokSmartPlusCampaign(plan: CompiledRequest, body: JsonObject): void {
  // Every independent rule is judged and the campaign is refused once with all that are broken, the impossible TRAFFIC objective first
  // (r25-violations-waves-1).
  const set = violationSet('INVALID_TIKTOK_SMART_PLUS_CAMPAIGN');
  set.rule('body', () => {
    const extra = Object.keys(body).find(k => !keys.includes(k));
    if (extra)
      invalid(
        extra,
        '"' +
          extra +
          '" is outside the qualified Smart+ campaign contract (promotional, iOS 14 dedicated retargeting and Goal-based budget increase campaigns are not qualified).',
      );
  });
  set.rule('advertiser_id', () => {
    if (body.advertiser_id !== undefined && String(body.advertiser_id) !== plan.accountId)
      invalid('advertiser_id', 'advertiser_id must equal the selected advertiser.');
  });
  set.rule('request_id', () => {
    if (
      typeof body.request_id !== 'string' ||
      !/^[1-9][0-9]{0,18}$/.test(body.request_id) ||
      BigInt(body.request_id) > 9223372036854775807n
    )
      invalid(
        'request_id',
        'request_id, when sent, must be a string holding a positive 64-bit integer, which TikTok uses to create the campaign only once; leave it out and AMCP fills one at prepare.',
      );
  });
  // r25-active-campaigns (owner 2026-12-02): ENABLE is TikTok's own default for a new Smart+ campaign (the page above), so it may be sent
  // explicitly; it asks for spend_change_confirmed and allow_activation as every ENABLE create does. An omitted status is still refused.
  set.rule('operation_status', () => {
    if (!['DISABLE', 'ENABLE'].includes(body.operation_status))
      invalid(
        'operation_status',
        'Send operation_status DISABLE, or ENABLE to start serving with spend_change_confirmed: TikTok enables new Smart+ campaigns by default, so the field is always named.',
      );
  });
  // r25-tracking-gaps item 4 (lead, 2026-12-03): TikTok creates Smart+ Traffic campaigns only in Ads Manager ("Create an Upgraded Smart+
  // Campaign" v1.3 lists APP_PROMOTION, WEB_CONVERSIONS and LEAD_GENERATION), so a TRAFFIC create is an API limit, not a typo.
  // The rules that read the objective are judged only when the objective itself held.
  const objective = set.rule('objective_type', () => {
    if (body.objective_type === 'TRAFFIC')
      impossibleRule(
        'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN',
        'objective_type',
        'API limit: TikTok creates Smart+ Traffic campaigns only in Ads Manager; its create API takes APP_PROMOTION, WEB_CONVERSIONS and LEAD_GENERATION. Nothing was sent.',
        [
          {kind: 'api_limit', text: 'API limit: TikTok’s Smart+ campaign create API has no TRAFFIC objective.'},
          {
            kind: 'provider_ui',
            text: 'TikTok Ads Manager: create the Smart+ Traffic campaign there; AMCP can then read and edit it.',
          },
        ],
      );
    if (!['WEB_CONVERSIONS', 'LEAD_GENERATION', 'APP_PROMOTION'].includes(body.objective_type))
      invalid('objective_type', 'objective_type must be WEB_CONVERSIONS, LEAD_GENERATION or APP_PROMOTION.');
  });
  if (objective)
    set.rule('sales_destination', () => {
      // Sales to an app is a catalog campaign (create-an-upgraded-smart-campaign: "APP: App. Drive sales on your app (product catalog required)"). A website and app
      // destination (WEB_AND_APP) is built with a catalog (create-upgraded-smart-catalog-ads-with-website-and-app-optimization, read 2026-12-05: catalog_enabled true
      // and catalog_type ECOMMERCE, TRAVEL_ENTERTAINMENT or GENERIC) and without one (create-upgraded-smart-non-catalog-ads-with-website-and-app-optimization, read
      // 2026-12-06: catalog_enabled false; r25-smartplus-catalog-4, review S3-11 of 3a).
      if (
        body.objective_type === 'WEB_CONVERSIONS'
          ? !(
              body.sales_destination === 'WEBSITE' ||
              body.sales_destination === 'WEB_AND_APP' ||
              (body.sales_destination === 'APP' && body.catalog_enabled === true)
            )
          : body.sales_destination !== undefined
      )
        invalid(
          'sales_destination',
          body.objective_type === 'WEB_CONVERSIONS'
            ? 'Website conversion campaigns need sales_destination WEBSITE or WEB_AND_APP, or APP with catalog_enabled true (an app destination needs a catalog).'
            : 'Only website conversion campaigns take a sales_destination.',
        );
    });
  // Each rule of the catalog fields is a rule of the set (r25-smartplus-catalog-rest, review S4).
  if (objective) assertCatalogCampaign(body, invalid, set.rule);
  // APP_PROMOTION ("Create an Upgraded Smart+ Campaign", content_slug create-an-upgraded-smart-campaign, v1.3, read 2026-12-03): app_promotion_type is
  // required (APP_INSTALL or APP_RETARGETING; MINIS is the Growth Max guide's, with its own fields). `app_id` is a campaign field only for an iOS 14
  // dedicated campaign (campaign_type IOS14_CAMPAIGN, not qualified here); a regular campaign's app is its ad groups' (the ad group's app_id).
  const ios14 = body.campaign_type === 'IOS14_CAMPAIGN';
  if (!objective) {
    // An objective that was refused says so; the rules that read it are not judged.
  } else if (body.objective_type === 'APP_PROMOTION') {
    // MINIS (Growth Max, guides create-an-upgraded-smart-mini-games-campaign and create-an-upgraded-smart-minis-campaign, read 2026-12-04): Search off,
    // regular campaign, no app_id, no catalog; its ad groups name the TikTok Mini.
    set.rule('app_promotion_type', () => {
      if (!['APP_INSTALL', 'APP_RETARGETING', 'MINIS'].includes(body.app_promotion_type))
        invalid(
          'app_promotion_type',
          'An app promotion campaign needs app_promotion_type APP_INSTALL, APP_RETARGETING or MINIS.',
        );
    });
    if (body.app_promotion_type === 'MINIS') {
      set.rule('campaign_type', () => {
        if (ios14 || body.app_id !== undefined)
          invalid('campaign_type', 'A MINIS campaign is a regular campaign with no app_id (TikTok Growth Max guides).');
      });
      set.rule('is_search_campaign', () => {
        if (body.is_search_campaign === true)
          invalid('is_search_campaign', 'A MINIS campaign is not a Search campaign (TikTok Growth Max guides).');
      });
    }
    // iOS 14 dedicated campaign: app_id is required with APP_INSTALL ("camapign_type is IOS14_CAMPAIGN"); the app is an iOS app the review reads.
    if (ios14) {
      set.rule('campaign_type', () => {
        if (body.app_promotion_type !== 'APP_INSTALL')
          invalid(
            'campaign_type',
            'An iOS 14 dedicated campaign is qualified for app installs (APP_INSTALL) only: TikTok documents app_id and the SKAN fields for that shape.',
          );
      });
      set.rule('is_search_campaign', () => {
        if (body.is_search_campaign === true)
          invalid('is_search_campaign', 'An iOS 14 dedicated Search campaign is not qualified.');
      });
      // A string only (S2-2): a number is never coerced, so a typed value is judged as typed and never replaced.
      set.rule('app_id', () => {
        if (typeof body.app_id !== 'string' || !/^[1-9][0-9]{0,31}$/.test(body.app_id))
          invalid(
            'app_id',
            'An iOS 14 dedicated campaign needs app_id, the numeric ID of an iOS app the advertiser lists (/app/list/).',
          );
      });
    } else
      set.rule('app_id', () => {
        if (body.app_id !== undefined)
          invalid(
            'app_id',
            'A regular app promotion campaign takes no app_id: the app is set on its ad groups (app_id of the ad group). A campaign-level app_id belongs to iOS 14 dedicated campaigns (campaign_type IOS14_CAMPAIGN).',
          );
      });
  } else
    set.rule('app_promotion_type', () => {
      if (body.app_promotion_type !== undefined || body.app_id !== undefined)
        invalid('app_promotion_type', 'app_promotion_type belongs to APP_PROMOTION campaigns only.');
    });
  set.rule('ios14_fields', () => {
    if (!ios14)
      for (const k of ['disable_skan_campaign', 'gaming_ad_compliance_agreement', 'postback_window_mode'])
        if (body[k] !== undefined)
          invalid(k, k + ' belongs to iOS 14 dedicated campaigns (campaign_type IOS14_CAMPAIGN).');
  });
  set.rule('disable_skan_campaign', () => {
    if (body.disable_skan_campaign !== undefined && typeof body.disable_skan_campaign !== 'boolean')
      invalid('disable_skan_campaign', 'disable_skan_campaign must be true or false.');
  });
  set.rule('gaming_ad_compliance_agreement', () => {
    if (
      body.gaming_ad_compliance_agreement !== undefined &&
      !['ON', 'OFF'].includes(body.gaming_ad_compliance_agreement)
    )
      invalid('gaming_ad_compliance_agreement', 'gaming_ad_compliance_agreement is ON or OFF.');
  });
  // S2-3 (Opus review of 48224faf; lead's ruling): ON is a legal attestation ("You confirm and attest that any gaming application ... complies with all
  // applicable laws", create-an-upgraded-smart-campaign). AMCP never sets it by default, fill or recipe (no code path writes the key); a caller who sends ON
  // explicitly is accepted, and the review says that it is the caller's own attestation. TikTok's default is OFF and the page does not require the field,
  // so a body that leaves it out sends nothing.
  set.rule('postback_window_mode', () => {
    if (
      body.postback_window_mode !== undefined &&
      (!['POSTBACK_WINDOW_MODE1', 'POSTBACK_WINDOW_MODE2', 'POSTBACK_WINDOW_MODE3'].includes(
        body.postback_window_mode,
      ) ||
        body.operation_status !== 'DISABLE')
    )
      invalid(
        'postback_window_mode',
        'postback_window_mode is POSTBACK_WINDOW_MODE1, 2 or 3 and valid only on a disabled campaign (operation_status DISABLE).',
      );
  });
  // RTA (allowlist-only; "To obtain the list of RTA IDs associated with your ad account, contact your TikTok representative": no read lists them, so
  // rta_id is the caller's). rta_bid_enabled true only for APP_RETARGETING with rta_id (scenario 2); the sales-to-app scenario is not qualified.
  set.rule('rta_id', () => {
    if (body.rta_id !== undefined && (typeof body.rta_id !== 'string' || !/^[1-9][0-9]{0,31}$/.test(body.rta_id)))
      invalid('rta_id', 'rta_id must be the numeric RTA strategy ID TikTok gave you.');
  });
  set.rule('rta_bid_enabled', () => {
    if (body.rta_bid_enabled !== undefined) {
      if (typeof body.rta_bid_enabled !== 'boolean')
        invalid('rta_bid_enabled', 'rta_bid_enabled must be true or false.');
      // Valid with rta_id for an APP_RETARGETING campaign, or for a Sales to an app one (create-an-upgraded-smart-campaign, read 2026-12-06).
      if (
        body.rta_bid_enabled &&
        (body.rta_id === undefined ||
          !(
            body.app_promotion_type === 'APP_RETARGETING' ||
            (body.objective_type === 'WEB_CONVERSIONS' && body.sales_destination === 'APP')
          ))
      )
        invalid(
          'rta_bid_enabled',
          'rta_bid_enabled true is valid with rta_id for an APP_RETARGETING campaign or a Sales to an app campaign (create-an-upgraded-smart-campaign).',
        );
    }
  });
  // r25-m4b-smartsettings (C10): the promotional, RTA product selection and customer lifecycle fields; their shapes, then where each applies.
  set.rule('settings', () => assertCampaignSettings(body, invalid));
  set.rule('is_promotional_campaign', () => {
    if (
      body.is_promotional_campaign === true &&
      !(
        (body.objective_type === 'APP_PROMOTION' && body.app_promotion_type === 'APP_INSTALL') ||
        (body.objective_type === 'WEB_CONVERSIONS' && body.sales_destination === 'WEBSITE')
      )
    )
      invalid(
        'is_promotional_campaign',
        'is_promotional_campaign is valid for APP_INSTALL app promotion and for website conversion campaigns (create-an-upgraded-smart-campaign).',
      );
  });
  set.rule('rta_product_selection_enabled', () => {
    if (
      body.rta_product_selection_enabled === true &&
      !(body.objective_type === 'WEB_CONVERSIONS' && body.sales_destination === 'APP')
    )
      invalid(
        'rta_product_selection_enabled',
        'rta_product_selection_enabled is valid for a Sales to an app campaign with rta_id.',
      );
  });
  set.rule('customer_lifecycle_strategy', () => {
    const strategy = body.customer_lifecycle_strategy,
      excluded = body.excluded_audience_ids;
    if (
      strategy !== undefined &&
      !(
        ['WEBSITE', 'APP', 'WEB_AND_APP'].includes(body.sales_destination) &&
        body.catalog_enabled === true &&
        body.catalog_type === 'ECOMMERCE'
      )
    )
      invalid(
        'customer_lifecycle_strategy',
        'customer_lifecycle_strategy is valid for e-commerce catalog Sales campaigns (create-an-upgraded-smart-campaign).',
      );
    if (strategy === 'ACQUIRE_NEW_CUSTOMERS' && excluded === undefined)
      invalid(
        'excluded_audience_ids',
        'ACQUIRE_NEW_CUSTOMERS needs excluded_audience_ids: at least one Website Traffic or App Activity custom audience.',
      );
    if (excluded !== undefined && strategy !== 'ACQUIRE_NEW_CUSTOMERS')
      invalid(
        'excluded_audience_ids',
        'excluded_audience_ids belongs to customer_lifecycle_strategy ACQUIRE_NEW_CUSTOMERS.',
      );
  });
  // The budget strategy (C11): its mode is the one in effect, and it needs campaign budget optimization on and a campaign that is no Search one.
  set.rule('budget_strategy', () => {
    if (body.budget_auto_adjust_strategy === undefined && body.scale_budget_setting === undefined) return;
    assertBudgetStrategy(body, invalid, body.budget_mode ?? tiktokSmartPlusCampaignSettings(body).mode, false);
    if (body.budget_auto_adjust_strategy !== 'UNSET') {
      if (body.budget_optimize_on === false || body.is_search_campaign === true || body.app_promotion_type === 'MINIS')
        invalid(
          'budget_auto_adjust_strategy',
          'A budget increase needs campaign budget optimization on, no Search campaign and no MINIS app promotion.',
        );
      if (body.budget === undefined)
        invalid('budget', 'A budget increase starts from the campaign budget: send budget (the initial daily budget).');
    }
  });
  // A Search campaign (R2.5 M4): TikTok documents it for WEB_CONVERSIONS, LEAD_GENERATION and APP_PROMOTION (create-an-upgraded-smart-campaign:
  // "Valid only when objective_type is APP_PROMOTION, WEB_CONVERSIONS, or LEAD_GENERATION"; the app shape: create-an-upgraded-smart-non-dc-app-search-ads-campaign,
  // read 2026-12-03, APP_INSTALL or APP_RETARGETING, no iOS 14 dedicated campaign). Its type is checked here and its budget structure
  // (campaign budget optimization off, sent) after budget_optimize_on is.
  set.rule('is_search_campaign', () => {
    if (body.is_search_campaign !== undefined && typeof body.is_search_campaign !== 'boolean')
      invalid('is_search_campaign', 'is_search_campaign must be true or false.');
  });
  set.rule('campaign_type', () => {
    if (body.campaign_type !== undefined && !['REGULAR_CAMPAIGN', 'IOS14_CAMPAIGN'].includes(body.campaign_type))
      invalid('campaign_type', 'campaign_type is REGULAR_CAMPAIGN or IOS14_CAMPAIGN.');
  });
  set.rule('campaign_type', () => {
    if (objective && ios14 && body.objective_type !== 'APP_PROMOTION')
      invalid('campaign_type', 'IOS14_CAMPAIGN belongs to app promotion campaigns (objective_type APP_PROMOTION).');
  });
  set.rule('campaign_name', () => {
    const name = body.campaign_name;
    if (typeof name !== 'string' || !name.trim() || width(name) > 512 || emoji.test(name))
      invalid(
        'campaign_name',
        'campaign_name must be nonempty, at most 512 characters (Chinese and Japanese count twice) and without emoji.',
      );
  });
  set.rule('special_industries', () => {
    const industries = body.special_industries;
    if (
      industries !== undefined &&
      (!Array.isArray(industries) ||
        !industries.every(v => ['HOUSING', 'EMPLOYMENT', 'CREDIT'].includes(v)) ||
        new Set(industries).size !== industries.length)
    )
      invalid('special_industries', 'special_industries lists unique values from HOUSING, EMPLOYMENT and CREDIT.');
  });
  const optimized = set.rule('budget_optimize_on', () => {
    if (body.budget_optimize_on !== undefined && typeof body.budget_optimize_on !== 'boolean')
      invalid('budget_optimize_on', 'budget_optimize_on must be true or false.');
  });
  // S2-1: TikTok allows Search only with campaign budget optimization off, and its default is on, so the key is sent, as false.
  set.rule('budget_optimize_on', () => {
    if (body.is_search_campaign === true && body.budget_optimize_on !== false)
      invalid(
        'budget_optimize_on',
        'A Search campaign needs budget_optimize_on set to false: TikTok allows Search only without campaign budget optimization, and its default is on. The budget goes on the ad groups.',
      );
  });
  const {cbo, mode} = tiktokSmartPlusCampaignSettings(body);
  // The budget mode is judged against campaign budget optimization, so only when that value held.
  const moded =
    optimized &&
    set.rule('budget_mode', () => {
      // BUDGET_MODE_DAY with campaign budget optimization is the safe budget increase's mode (r25-m4b-smartsettings, C11).
      if (
        !(
          cbo
            ? [...cboModes, ...(body.budget_auto_adjust_strategy === 'SCALE_BUDGET' ? ['BUDGET_MODE_DAY'] : [])]
            : limitModes
        ).includes(mode)
      )
        invalid(
          'budget_mode',
          cbo
            ? 'With campaign budget optimization, budget_mode is BUDGET_MODE_DYNAMIC_DAILY_BUDGET or BUDGET_MODE_TOTAL.'
            : 'Without campaign budget optimization, budget_mode is BUDGET_MODE_INFINITE, BUDGET_MODE_DAY or BUDGET_MODE_TOTAL.',
        );
    });
  // The amount is judged against the budget mode, which is only known when the mode itself held.
  if (moded)
    set.rule('budget', () => {
      const v = body.budget;
      if (mode === 'BUDGET_MODE_INFINITE') {
        if (v !== undefined) invalid('budget', 'BUDGET_MODE_INFINITE takes no budget.');
      } else if (
        typeof v !== 'number' ||
        !Number.isFinite(v) ||
        v <= 0 ||
        Math.abs(v * 100 - Math.round(v * 100)) > 1e-9
      )
        invalid(
          'budget',
          'budget is required for ' + mode + ': a positive amount in the account currency with at most two decimals.',
        );
    });
  set.rule('po_number', () => {
    if (
      body.po_number !== undefined &&
      (typeof body.po_number !== 'string' ||
        !body.po_number.trim() ||
        [...body.po_number].length > 100 ||
        /[\x00-\x1f]/.test(body.po_number))
    )
      invalid('po_number', 'po_number must be text of at most 100 characters.');
  });
  set.done();
}

/**
 * The app of an iOS 14 dedicated campaign, against the app list read just now ("Create an Upgraded Smart+ Campaign", read 2026-12-04): it must be listed,
 * be an iOS app, and for disable_skan_campaign carry `advanced_dedicated_campaign_allowed` (the page: "check the returned advanced_dedicated_campaign_allowed").
 */
export function tiktokIos14AppCheck(b: JsonObject, state: unknown[]): void {
  const row = state
    .flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.apps) ? s.data.apps : []))
    .find((a: JsonObject) => String(a?.app_id) === b.app_id) as JsonObject | undefined;
  if (!row)
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'App ' + b.app_id + ' was not returned for the selected advertiser.',
      {
        app_id: b.app_id,
      },
    );
  if (row.platform !== undefined && row.platform !== 'IOS')
    invalid('app_id', 'App ' + b.app_id + ' is not an iOS app; an iOS 14 dedicated campaign promotes an iOS app.');
  // Whenever the key is present (true or false): "Valid only when ... app_id is ... eligible for Advanced Dedicated Campaigns".
  if (b.disable_skan_campaign !== undefined && row.advanced_dedicated_campaign_allowed !== true)
    invalid(
      'disable_skan_campaign',
      'App ' +
        b.app_id +
        ' is not eligible for Advanced Dedicated Campaigns (/app/list/ advanced_dedicated_campaign_allowed), so SKAN cannot be disabled.',
    );
}

const advertiser = (state: unknown[]) =>
  state
    .flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.list) ? s.data.list : []))
    .find((r: JsonObject) => r?.advertiser_id !== undefined) as JsonObject | undefined;
export function tiktokSmartPlusCampaignImpact(plan: CompiledRequest, state: unknown[]): JsonObject {
  const b = plan.body as JsonObject,
    {cbo, mode} = tiktokSmartPlusCampaignSettings(b),
    a = advertiser(state),
    search = b.is_search_campaign === true;
  return {
    provider: 'tiktok',
    scope: 'smart_plus_campaigns',
    // r25-active-campaigns (owner 2026-12-02): an ENABLE campaign is disclosed as one that can serve, and asks for spend_change_confirmed.
    may_affect_serving: b.operation_status === 'ENABLE',
    effect:
      'Creates ' +
      (b.operation_status === 'ENABLE' ? 'an enabled' : 'a paused') +
      ' Upgraded Smart+ ' +
      (b.objective_type === 'WEB_CONVERSIONS'
        ? b.catalog_enabled === true
          ? b.sales_destination === 'APP'
            ? 'Sales to an app catalog'
            : b.sales_destination === 'WEB_AND_APP'
              ? 'website and app conversion catalog'
              : 'website conversion catalog'
          : b.sales_destination === 'WEB_AND_APP'
            ? 'website and app conversion'
            : 'website conversion'
        : b.objective_type === 'APP_PROMOTION'
          ? b.catalog_enabled === true
            ? 'app promotion catalog'
            : 'app promotion'
          : b.catalog_enabled === true
            ? 'lead generation catalog'
            : 'lead generation') +
      (search ? ' Search' : '') +
      (b.operation_status === 'ENABLE'
        ? ' campaign. It starts serving as soon as reviewed ad groups and ads exist, so execute needs spend_change_confirmed.'
        : ' campaign. Nothing delivers until reviewed ad groups and ads exist and a reviewed status change turns it on.'),
    campaign: {
      name: b.campaign_name,
      objective_type: b.objective_type,
      is_search_campaign: search,
      campaign_budget_optimization: cbo,
      budget_mode: mode,
      budget: b.budget ?? null,
      currency: a?.currency ?? null,
      special_industries: b.special_industries ?? [],
      ...(b.objective_type === 'APP_PROMOTION' ? {app_promotion_type: b.app_promotion_type} : {}),
      ...catalogCampaignSummary(b),
      ...(b.campaign_type === 'IOS14_CAMPAIGN'
        ? {
            ios14_dedicated: {
              app_id: b.app_id,
              skan: b.disable_skan_campaign === true ? 'disabled (SAN metrics only)' : 'enabled (bound by quota)',
              gaming_compliance_agreement: b.gaming_ad_compliance_agreement ?? 'OFF',
            },
          }
        : {}),
      ...(b.rta_id !== undefined
        ? {
            rta: {
              rta_id: b.rta_id,
              rta_bid_enabled: b.rta_bid_enabled === true,
              ...(b.rta_product_selection_enabled !== undefined
                ? {rta_product_selection_enabled: b.rta_product_selection_enabled}
                : {}),
            },
          }
        : {}),
      ...(b.is_promotional_campaign !== undefined ? {is_promotional_campaign: b.is_promotional_campaign} : {}),
      ...(b.customer_lifecycle_strategy !== undefined
        ? {
            customer_lifecycle_strategy: b.customer_lifecycle_strategy,
            excluded_audience_ids: b.excluded_audience_ids ?? [],
          }
        : {}),
      ...(b.budget_auto_adjust_strategy !== undefined
        ? {
            budget_auto_adjust_strategy: b.budget_auto_adjust_strategy,
            ...(b.scale_budget_setting !== undefined ? {scale_budget_setting: b.scale_budget_setting} : {}),
          }
        : {}),
    },
    ...(b.gaming_ad_compliance_agreement === 'ON'
      ? {
          agreement:
            'gaming_ad_compliance_agreement ON is the caller’s own legal attestation (TikTok’s Compliance Assurance Policy for Gaming Advertisers); AMCP never sets it.',
        }
      : {}),
    ...(b.rta_id !== undefined
      ? {
          rta_notice:
            'RTA is allowlist-only and no read lists the RTA IDs: TikTok refuses an advertiser that is not on its allowlist.',
        }
      : {}),
    ...(search ? {allowlist: tiktokSmartPlusSearchAllowlistNotice} : {}),
    // The allowlist-only settings of this create (C10, C11), as one fixed sentence naming them (the RTA one above says its own; a Search one wins the key).
    ...(search ? {} : tiktokSettingsAllowlistNotice(b)),
    ...catalogCampaignNotice(b),
    budget_meaning:
      mode === 'BUDGET_MODE_INFINITE'
        ? 'No campaign-level limit; each ad group needs its own budget.'
        : cbo
          ? 'Campaign budget shared by its ad groups.'
          : 'Limit on the total of all ad group budgets in this campaign.',
    source: tiktokSmartPlusCampaignSource,
  };
}
/** TikTok returns the created campaign; the ID is what the receipt must carry. */
export const tiktokSmartPlusCampaignId = (d: JsonObject) =>
  obj(d.data) && typeof d.data.campaign_id === 'string' && /^[1-9][0-9]{0,31}$/.test(d.data.campaign_id)
    ? d.data.campaign_id
    : undefined;
export function tiktokSmartPlusCampaignVerification(plan: CompiledRequest, result: JsonObject) {
  const id = tiktokSmartPlusCampaignId(obj(result.data) ? result.data : {}),
    b = plan.body as JsonObject,
    {cbo, mode} = tiktokSmartPlusCampaignSettings(b);
  if (!id) throw new MirrorError('VERIFICATION_UNSUPPORTED', 'The creation receipt has no campaign ID.');
  const expected: JsonObject = {
    campaign_id: id,
    campaign_name: b.campaign_name,
    objective_type: b.objective_type,
    operation_status: b.operation_status,
    budget_optimize_on: cbo,
    budget_mode: mode,
    ...(b.sales_destination !== undefined ? {sales_destination: b.sales_destination} : {}),
    // The catalog campaign reads back as one (r25-smartplus-catalog; "Get Upgraded Smart+ Campaigns" returns catalog_enabled and catalog_type).
    ...(b.catalog_enabled !== undefined ? {catalog_enabled: b.catalog_enabled} : {}),
    ...(b.catalog_type !== undefined ? {catalog_type: b.catalog_type} : {}),
    ...(b.objective_type === 'APP_PROMOTION' ? {app_promotion_type: b.app_promotion_type} : {}),
    ...(b.campaign_type === 'IOS14_CAMPAIGN' ? {campaign_type: b.campaign_type, app_id: b.app_id} : {}),
    ...(b.disable_skan_campaign !== undefined ? {disable_skan_campaign: b.disable_skan_campaign} : {}),
    ...(b.gaming_ad_compliance_agreement !== undefined
      ? {gaming_ad_compliance_agreement: b.gaming_ad_compliance_agreement}
      : {}),
    ...(b.postback_window_mode !== undefined ? {postback_window_mode: b.postback_window_mode} : {}),
    ...(b.rta_bid_enabled !== undefined ? {rta_bid_enabled: b.rta_bid_enabled} : {}),
    ...(b.rta_id !== undefined ? {rta_id: b.rta_id} : {}),
    ...(b.rta_product_selection_enabled !== undefined
      ? {rta_product_selection_enabled: b.rta_product_selection_enabled}
      : {}),
    ...(b.is_promotional_campaign !== undefined ? {is_promotional_campaign: b.is_promotional_campaign} : {}),
    ...(b.customer_lifecycle_strategy !== undefined
      ? {customer_lifecycle_strategy: b.customer_lifecycle_strategy}
      : {}),
    ...(Array.isArray(b.excluded_audience_ids)
      ? {excluded_audience_ids: [...b.excluded_audience_ids].map(String).sort()}
      : {}),
    ...(b.budget_auto_adjust_strategy !== undefined
      ? {budget_auto_adjust_strategy: b.budget_auto_adjust_strategy}
      : {}),
    ...(b.scale_budget_setting !== undefined ? {scale_budget_setting: b.scale_budget_setting} : {}),
    // A Search campaign reads back as one (R2.5 M4); a key the body did not send is not asked of the read. A false that was sent is read
    // against a row with no such key (tiktokSmartPlusCampaignProjection: TikTok's get examples carry none on a campaign that is not Search).
    ...(b.is_search_campaign !== undefined ? {is_search_campaign: b.is_search_campaign} : {}),
    ...(b.budget !== undefined ? {budget: b.budget} : {}),
    ...(b.special_industries !== undefined ? {special_industries: [...b.special_industries].sort()} : {}),
    ...(b.po_number !== undefined ? {po_number: b.po_number} : {}),
  };
  return [
    {
      path: '/v1.3/smart_plus/campaign/get/',
      query: {advertiser_id: plan.accountId, filtering: {campaign_ids: [id]}, page_size: 100},
      expected,
      id,
    },
  ];
}
/**
 * special_industries is a set; the read may return it in any order. A row with no `is_search_campaign` is a campaign that is not a Search one:
 * TikTok's "Get Upgraded Smart+ Campaigns" examples carry the key on Search campaigns only, so the projection says false where the key is
 * missing and a false the create sent is verified (S4-4).
 */
export function tiktokSmartPlusCampaignProjection(row: unknown): JsonObject | undefined {
  if (!obj(row)) return undefined;
  const base = Object.hasOwn(row, 'is_search_campaign') ? row : {...row, is_search_campaign: false},
    sorted = Array.isArray(base.special_industries)
      ? {...base, special_industries: [...base.special_industries].map(String).sort()}
      : base;
  // The audiences a campaign excludes are a set, in no stated order (r25-m4b-smartsettings).
  return Array.isArray(sorted.excluded_audience_ids)
    ? {...sorted, excluded_audience_ids: [...sorted.excluded_audience_ids].map(String).sort()}
    : sorted;
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const tiktokSmartPlusCampaignFamily: ReviewedFamily = defineFamily({
  name: 'tiktok_smart_plus_campaigns',
  files: [
    'src/tiktok-smart-plus-campaigns.ts',
    [
      'tests/tiktok-search-access-refusal.test.mjs',
      'tests/tiktok-smart-plus-campaigns.test.mjs',
      'tests/tiktok-smart-plus-reconcile.test.mjs',
      'tests/tiktok-smart-plus-search.test.mjs',
      'tests/smartplus-app-rest.test.mjs',
      'tests/smartplus-catalog.test.mjs',
      'tests/smartplus-catalog-3b.test.mjs',
      'tests/tiktok-smart-plus-settings.test.mjs',
    ],
  ],
  kind: tiktokSmartPlusCampaignKind,
  assert: (plan, gateway) => {
    assertNoMethodOverride(plan);
    gateway();
    assertTiktokSmartPlusCampaign(plan, object(plan.body));
  },
  snapshots: (plan, stateRead) => {
    const id = normalizeAccount(plan.gateway, plan.accountId!);
    const b = plan.body as JsonObject,
      apps = stateRead('/v1.3/app/list/', {advertiser_id: id});
    apps.action = 'tiktok_app_list_get';
    // The audiences a campaign excludes are read as the ad group create reads its audiences, and must be the advertiser's own (r25-m4b-smartsettings, C10).
    const audiences = Array.isArray(b.excluded_audience_ids)
      ? stateRead(tiktokAudienceGetPath, {
          advertiser_id: id,
          custom_audience_ids: [...new Set<string>(b.excluded_audience_ids)].sort(),
        })
      : undefined;
    if (audiences) audiences.action = 'tiktok_dmp_custom_audience_get';
    // An iOS 14 dedicated campaign names its app: the advertiser's app list, read now, must show it (and its SKAN eligibility).
    return [
      tiktokAdvertiserRead(stateRead, id),
      ...(b.campaign_type === 'IOS14_CAMPAIGN' ? [apps] : []),
      ...(audiences ? [audiences] : []),
    ];
  },
  safeError: withSettingsAllowlistHint,
  impact: (plan, state) => {
    const b = plan.body as JsonObject;
    if (b.campaign_type === 'IOS14_CAMPAIGN') tiktokIos14AppCheck(b, state);
    if (Array.isArray(b.excluded_audience_ids))
      assertTiktokOwnedAudiences(state, b.excluded_audience_ids, invalid, 'Smart+ campaigns');
    return tiktokSmartPlusCampaignImpact(plan, state);
  },
  // A strategy that raises a day's budget on its own counts its ceiling (the safe increase) or its worst case (goal-based), and needs a spending policy.
  requiresSpendPolicy: plan => raisingStrategy(plan.body as JsonObject),
  policyAmounts: plan => {
    const b = plan.body as JsonObject;
    return raisingStrategy(b) && b.budget !== undefined
      ? ceilingPolicyAmounts('campaign', 'new', b, undefined, true)
      : undefined;
  },
  outcome: (plan, result) => {
    const d = responseData(result);
    return d.code === 0 && !!tiktokSmartPlusCampaignId(d);
  },
  verification: (plan, result, before, verificationRead) =>
    tiktokSmartPlusCampaignVerification(plan, result).map(v => ({
      ...v,
      read: {...verificationRead(v.path, v.query), action: 'tiktok_smart_plus_campaign_get'},
    })),
});
