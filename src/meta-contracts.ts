import {MirrorError} from './errors.js';
import type {Action, CompiledRequest, JsonObject} from './types.js';
import {metaPrefix} from './meta-version.js';
import {violationSet} from './violation-set.js';

/** Correct independently documented account scoping without rewriting capture evidence. */
export function metaActionOverride(a: Action): Action {
  if (a.name !== 'meta_ad_account_id_adlabels_get') return a;
  return {...a, path: metaPrefix + 'act_{ad_account_id}/adlabels', evidence: 'VENDOR_DOCUMENTED_INDEPENDENT_MAPPING'};
}

/** Endpoint-specific campaign rules (written against v25.0, unchanged in the v26.0 SDK), not blanket bans on creative fields. */
export function validateMetaCampaign(plan: CompiledRequest) {
  if (plan.gateway !== 'meta_native_action' || plan.method !== 'POST') return;
  const creating = /^\/v[^/]+\/act_[^/]+\/campaigns$/.test(plan.path);
  if (!creating && plan.action !== 'meta_campaign_id_update') return;
  const b = (plan.body ?? {}) as JsonObject,
    fields: string[] = [];
  if (['AUTOMATED_SHOPPING_ADS', 'SMART_APP_PROMOTION'].includes(b.smart_promotion_type))
    fields.push('smart_promotion_type');
  if (creating && Object.hasOwn(b, 'existing_customer_budget_percentage'))
    fields.push('existing_customer_budget_percentage');
  for (const key of [
    'advantage_state',
    'advantage_budget_state',
    'advantage_audience_state',
    'advantage_placement_state',
  ])
    if (Object.hasOwn(b, key)) fields.push(key);
  if (fields.length)
    throw new MirrorError(
      'INVALID_META_CAMPAIGN',
      'The campaign uses deprecated legacy Advantage+ inputs or read-only Advantage+ state fields.',
      {
        fields,
        source: 'https://developers.facebook.com/documentation/ads-commerce/marketing-api/advantage-campaigns',
        next_action:
          'Build and review a current campaign using its objective, audience, budget and placements. Do not silently translate legacy customer budget percentages or migrate an existing campaign.',
      },
    );
  if (creating) assertMetaBudgetSharing(plan, b);
}

/** The sentences for Meta's two promoted_object refusals (owner's live build, 2026-12-07); the remedy for the same subcodes says the same. */
export const metaPixelOnlyLandingPageViewsFix =
  'Leave promoted_object out of the ad set (Meta refuses a pixel_id alone on a LANDING_PAGE_VIEWS ad set, error subcode 1885014). To track the pixel, put it on the ad: tracking_specs [{"action.type": ["offsite_conversion"], "fb_pixel": ["<pixel_id>"]}]. Then prepare a new review.';
export const metaProductSetOnAdFix =
  'Meta refused product_set_id in the ad set’s promoted_object (error subcode 3858846). Leave product_set_id out of the ad set’s promoted_object and put it on the ad’s creative (product_set_id in the adcreatives create), then prepare a new review.';
const adSetBodyPromoted = (body: JsonObject): JsonObject | undefined => {
  let promoted = body.promoted_object;
  if (typeof promoted === 'string')
    try {
      promoted = JSON.parse(promoted);
    } catch {
      return undefined;
    }
  return isObject(promoted) ? promoted : undefined;
};
/**
 * A traffic ad set that optimizes for LANDING_PAGE_VIEWS and holds a promoted_object of a pixel_id alone: Meta refused it (error
 * subcode 1885014, the owner's live build of 2026-12-07) and the ad set had to leave promoted_object out. The page of AdPromotedObject
 * (https://developers.facebook.com/docs/marketing-api/reference/ad-promoted-object/, read 2026-12-07) says a pixel_id needs a
 * custom_event_type; it names no goal for this, so the check is only the refused combination. product_set_id in the ad set's
 * promoted_object is not refused here: the dynamic ads guide (https://developers.facebook.com/docs/marketing-api/dynamic-ads/get-started,
 * read 2026-12-07) puts it there, so only Meta's own answer (subcode 3858846) is mapped, to a remedy.
 */
export function validateMetaAdSetPromotedObject(plan: CompiledRequest) {
  if (plan.gateway !== 'meta_native_action' || plan.method !== 'POST') return;
  if (!(adSetCreate(plan) || adSetUpdate(plan))) return;
  const body = isObject(plan.body) ? plan.body : {},
    promoted = adSetBodyPromoted(body);
  if (body.optimization_goal !== 'LANDING_PAGE_VIEWS' || !promoted) return;
  const held = Object.keys(promoted).filter(k => present(promoted[k]));
  if (held.length !== 1 || held[0] !== 'pixel_id') return;
  throw new MirrorError(
    'META_PROMOTED_OBJECT_INVALID',
    'Meta refuses a LANDING_PAGE_VIEWS ad set whose promoted_object holds only a pixel_id. Nothing was sent.',
    {
      field: 'promoted_object',
      optimization_goal: 'LANDING_PAGE_VIEWS',
      provider_error_subcode: 1885014,
      source: 'https://developers.facebook.com/docs/marketing-api/reference/ad-promoted-object/',
      next_action: metaPixelOnlyLandingPageViewsFix,
    },
  );
}
/**
 * The pixel an ad set create or update names in its promoted_object (the body holds the object or its JSON string), or undefined: none, or one that is no
 * numeric ID, which Meta's own answer refuses. The ad account's pixel list is read for it (src/meta-pixel-ownership.ts, r25-pixel-ownership, 2026-12-08).
 */
export function metaAdSetPixel(plan: CompiledRequest): string | undefined {
  if (plan.gateway !== 'meta_native_action' || plan.method !== 'POST') return;
  if (!(adSetCreate(plan) || adSetUpdate(plan))) return;
  const named = adSetBodyPromoted(isObject(plan.body) ? plan.body : {})?.pixel_id,
    id = typeof named === 'number' && Number.isSafeInteger(named) ? String(named) : named;
  return typeof id === 'string' && /^[1-9][0-9]{0,31}$/.test(id) ? id : undefined;
}

/** Meta's ad set budget sharing guide (read 2026-10-08): from v24.0 the choice is required for ad-set budgets. */
export const metaBudgetSharingGuide =
  'https://developers.facebook.com/documentation/ads-commerce/marketing-api/bidding/guides/adset-budget-sharing';
const present = (v: unknown) => v !== undefined && v !== null && v !== '';
/**
 * From Graph API v24.0 a campaign whose budgets are set on its ad sets (no daily_budget or lifetime_budget on the
 * campaign itself) must say whether those ad sets share budget: Meta refuses the create without it (error 4834011).
 * AMCP refuses it first, before any read, so explicit and template plans fail at preflight instead of at the provider.
 * A campaign budget (CBO) create is unaffected. The value is the operator's: AMCP never adds it to a request.
 */
function assertMetaBudgetSharing(plan: CompiledRequest, b: JsonObject) {
  if (pathVersion(plan.path) < 24) return;
  if (present(b.daily_budget) || present(b.lifetime_budget)) return;
  if (typeof b.is_adset_budget_sharing_enabled === 'boolean') return;
  throw new MirrorError(
    'INVALID_META_CAMPAIGN',
    'From Graph API v24.0 Meta requires an explicit is_adset_budget_sharing_enabled choice for a campaign whose budgets are set on its ad sets.',
    {
      fields: ['is_adset_budget_sharing_enabled'],
      field: 'is_adset_budget_sharing_enabled',
      allowed: [false, true],
      provider_error_code: 4834011,
      source: metaBudgetSharingGuide,
      next_action:
        'Add is_adset_budget_sharing_enabled to the campaign payload as a boolean: false keeps each ad set on its own budget (the same as before v24.0), true lets Meta share budget between the campaign’s ad sets. Ask the user when the campaign has more than one ad set, then prepare a new review. A saved plan step is corrected with amcp_campaign recover_step and corrected arguments, since a patch can only change a field the step already has.',
    },
  );
}

/** Meta's v26.0 changelog: https://developers.facebook.com/docs/graph-api/changelog/version26.0 (read 2026-09-29). */
const v26Changelog = 'https://developers.facebook.com/docs/graph-api/changelog/version26.0';
const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
/** The Graph API major version a Meta path names: 26 for /v26.0/…. */
const pathVersion = (path: string) => Number(/^\/v(\d+)\.0\//.exec(path)?.[1] ?? 0);
/** 2026-10-27, when Meta refuses poll components on every Marketing API version. */
export const metaPollEndAllVersions = Date.UTC(2026, 9, 27);
/** The Delivery Estimate fields Meta removed on every version on 2026-10-27 (v26.0 changelog). */
export const metaRemovedDeliveryEstimateFields = ['daily_outcomes_curve', 'budget_guardrail', 'estimate_dau'];
/** The Messenger Stories placement (`story` in messenger_positions), removed by Meta on every version on 2026-10-27. */
export const metaMessengerStoryRemoved = (field: string) =>
  new MirrorError(
    'META_PLACEMENT_UNAVAILABLE',
    'Meta removed the Messenger Stories placement (story in messenger_positions) on 2026-10-27, for every Graph API version.',
    {
      field,
      value: 'story',
      source: v26Changelog,
      next_action:
        'Remove story from messenger_positions (sponsored_messages and messenger_home remain) and prepare a new review.',
    },
  );
const adSetCreate = (plan: CompiledRequest) => /^\/v[^/]+\/act_[^/]+\/adsets$/.test(plan.path);
const adSetUpdate = (plan: CompiledRequest) => ['meta_ad_set_id_update', 'meta_adset_update'].includes(plan.action);
const adUpdate = (plan: CompiledRequest) => ['meta_ad_id_update', 'meta_ad_update'].includes(plan.action);
const adOrCreativeCreate = (plan: CompiledRequest) => /^\/v[^/]+\/act_[^/]+\/(?:adcreatives|ads)$/.test(plan.path);

/** The first poll component in a creative specification, as a field path. Form posts may carry JSON-encoded objects. */
function pollField(value: unknown, path: string, depth = 0): string | undefined {
  if (depth > 12) return undefined;
  if (typeof value === 'string' && /^\s*[[{]/.test(value)) {
    try {
      return pollField(JSON.parse(value), path, depth + 1);
    } catch {
      return undefined;
    }
  }
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const found = pollField(item, path + '[' + i + ']', depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  if (!isObject(value)) return undefined;
  for (const [key, item] of Object.entries(value)) {
    const at = path ? path + '.' + key : key;
    if (key === 'poll_spec') return at;
    if (key === 'interactive_components_spec' && isObject(item) && Array.isArray(item.components)) {
      const i = item.components.findIndex(c => isObject(c) && String(c.type).toLowerCase() === 'poll');
      if (i >= 0) return at + '.components[' + i + '].type';
    }
    const found = pollField(item, at, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/**
 * Requests Meta refuses from v26.0 on, refused here before any read: the Instagram Explore Feed placement in ad set
 * placements, and poll components in creatives and ads (on every version from 2026-10-27).
 */
export function validateMetaV26(plan: CompiledRequest, now = Date.now()) {
  if (plan.gateway !== 'meta_native_action') return;
  // r25-provider-deadlines: three Delivery Estimate fields are gone on every version since 2026-10-27.
  if (
    plan.method === 'GET' &&
    /^\/v[^/]+\/[^/]+\/delivery_estimate$/.test(plan.path) &&
    now >= metaPollEndAllVersions
  ) {
    const named = String(plan.query?.fields ?? '')
      .split(',')
      .map(f => f.trim())
      .filter(f => metaRemovedDeliveryEstimateFields.includes(f));
    if (named.length)
      throw new MirrorError(
        'META_FIELD_UNAVAILABLE',
        'Meta removed ' + named.join(', ') + ' from Delivery Estimate responses on 2026-10-27 (every version).',
        {
          field: 'fields',
          removed: named,
          source: v26Changelog,
          next_action: 'Remove ' + named.join(', ') + ' from fields and send the read again.',
        },
      );
  }
  if (plan.method !== 'POST') return;
  const body = isObject(plan.body) ? plan.body : {},
    v26 = pathVersion(plan.path) >= 26;
  // r25-violations-waves-3b: the three removed features of one request are listed together (two codes, each with its own details).
  const set = violationSet('META_PLACEMENT_UNAVAILABLE', ['META_POLL_UNAVAILABLE'], true);
  if (v26 && (adSetCreate(plan) || adSetUpdate(plan)))
    set.rule('targeting.instagram_positions', () => {
      const positions = isObject(body.targeting) ? body.targeting.instagram_positions : undefined;
      if (Array.isArray(positions) && positions.includes('explore'))
        throw new MirrorError(
          'META_PLACEMENT_UNAVAILABLE',
          'Meta no longer offers the Instagram Explore Feed placement from Graph API v26.0 and refuses requests that name it.',
          {
            field: 'targeting.instagram_positions',
            value: 'explore',
            source: v26Changelog,
            next_action:
              'Remove explore from targeting.instagram_positions (explore_home and the other positions remain) and prepare a new review.',
          },
        );
    });
  if ((v26 || now >= metaPollEndAllVersions) && (adSetCreate(plan) || adSetUpdate(plan)))
    set.rule('targeting.messenger_positions', () => {
      const positions = isObject(body.targeting) ? body.targeting.messenger_positions : undefined;
      if (Array.isArray(positions) && positions.includes('story'))
        throw metaMessengerStoryRemoved('targeting.messenger_positions');
    });
  if ((v26 || now >= metaPollEndAllVersions) && (adOrCreativeCreate(plan) || adUpdate(plan)))
    set.rule('poll_spec', () => {
      const field = pollField(body, '');
      if (field)
        throw new MirrorError(
          'META_POLL_UNAVAILABLE',
          'Meta no longer accepts poll components when creating or updating ads and creatives (Graph API v26.0, and every version from 2026-10-27).',
          {
            field,
            source: v26Changelog,
            next_action:
              'Remove poll_spec and any poll component of interactive_components_spec from the creative and prepare a new review.',
          },
        );
    });
  set.done();
}

/** Relaxable targeting: custom audiences and detailed targeting, which Advantage+ Audience may widen. */
const relaxableTargeting = [
  'custom_audiences',
  'flexible_spec',
  'interests',
  'behaviors',
  'life_events',
  'industries',
  'income',
  'family_statuses',
  'work_positions',
  'work_employers',
  'education_schools',
  'education_majors',
  'education_statuses',
  'relationship_statuses',
];
const specialCategories = ['HOUSING', 'EMPLOYMENT', 'FINANCIAL_PRODUCTS_SERVICES', 'CREDIT'];

/**
 * From Graph API v26.0 Meta refuses a new Housing, Employment or Financial Products and Services ad set with relaxable
 * targeting unless it chooses Advantage+ Audience explicitly (ADS_TARGETING__REQUIRE_EXPLICIT_ADVANTAGE_AUDIENCE_FLAG).
 * The review reads the campaign's special ad categories; `states` are the review's state reads.
 */
export function metaAdSetAudienceChoice(plan: CompiledRequest, states: unknown[]) {
  if (plan.gateway !== 'meta_native_action' || plan.method !== 'POST' || !adSetCreate(plan)) return;
  if (pathVersion(plan.path) < 26) return;
  const body = isObject(plan.body) ? plan.body : {},
    targeting = isObject(body.targeting) ? body.targeting : {};
  const campaign = states.find(
    (s): s is JsonObject => isObject(s) && body.campaign_id !== undefined && String(s.id) === String(body.campaign_id),
  );
  const categories = Array.isArray(campaign?.special_ad_categories) ? campaign.special_ad_categories : [];
  const category = categories.find((c: unknown) => specialCategories.includes(String(c)));
  if (category === undefined) return;
  const relaxable = relaxableTargeting.filter(k =>
    Array.isArray(targeting[k])
      ? targeting[k].length > 0
      : isObject(targeting[k]) && Object.keys(targeting[k]).length > 0,
  );
  if (!relaxable.length) return;
  const choice = isObject(targeting.targeting_automation)
    ? targeting.targeting_automation.advantage_audience
    : undefined;
  if (choice === 0 || choice === 1) return;
  throw new MirrorError(
    'META_ADVANTAGE_AUDIENCE_REQUIRED',
    'Meta requires an explicit Advantage+ Audience choice for a ' +
      String(category) +
      ' ad set with custom audiences or detailed targeting (Graph API v26.0).',
    {
      field: 'targeting.targeting_automation.advantage_audience',
      special_ad_category: category,
      relaxable_targeting: relaxable,
      allowed: [0, 1],
      source: v26Changelog,
      next_action:
        'Ask the user whether Meta may widen this audience: set targeting.targeting_automation.advantage_audience to 1 (Advantage+ Audience on) or 0 (off), and prepare a new review.',
    },
  );
}

/**
 * From Graph API v26.0, an eligible creative defaults to destination_spec.destination_type WEBSITE_AND_SHOP when the
 * advertiser has a shop. AMCP cannot read shop eligibility, so the review of a new creative says which destination it
 * gets: the default, with how to opt out, or the opt-out the operator asked for, in plain words.
 */
export function metaShopDestinationImpact(plan: CompiledRequest): JsonObject | undefined {
  if (plan.gateway !== 'meta_native_action' || plan.method !== 'POST') return undefined;
  if (!/^\/v[^/]+\/act_[^/]+\/adcreatives$/.test(plan.path) || pathVersion(plan.path) < 26) return undefined;
  const body = isObject(plan.body) ? plan.body : {};
  if (isObject(body.destination_spec) && body.destination_spec.destination_type === 'WEBSITE_AND_SHOP_OPT_OUT')
    return {
      provider: 'meta',
      destination: 'WEBSITE_AND_SHOP_OPT_OUT',
      effect:
        'People go to your website only, not your Meta shop: this creative opts out of the WEBSITE_AND_SHOP default, as the request asks.',
      field: 'destination_spec.destination_type',
      source: v26Changelog,
    };
  return {
    provider: 'meta',
    warning:
      'From Graph API v26.0 Meta sends an eligible creative to the website and the shop (destination_spec.destination_type WEBSITE_AND_SHOP) when the advertiser has a shop. To keep this creative on the website only, set destination_spec.destination_type to WEBSITE_AND_SHOP_OPT_OUT and prepare a new review.',
    field: 'destination_spec.destination_type',
    source: v26Changelog,
  };
}
