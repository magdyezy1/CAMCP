/**
 * Meta's guided website recipes (ARC-04: one of campaignRecipe's per-recipe builders, declared by Meta's adapter hooks):
 * a paused campaign, ad set, image, Page creative and ad for website traffic, purchases or leads.
 */
import {MirrorError} from './errors.js';
import type {JsonObject} from './types.js';
import {
  recipeEnum,
  recipeMoney as money,
  recipeNumbers,
  recipeTimestamp,
  recipeTimestampInput,
  recipeValueType,
} from './recipe-values.js';
import type {
  DependencyEvidenceContext,
  RecipeAttachedInput,
  RecipeContextFacts,
  RecipeInputSpec,
} from './provider-adapter.js';
import {
  assertRecipeAtomic,
  recipeDestination,
  recipePlan,
  recipeSteps,
  recipeStrings as strings,
} from './recipe-steps.js';
import {violationSet} from './violation-set.js';
const metaRequired = [
  'name',
  'account_id',
  'connection_id',
  'currency',
  'daily_budget',
  'country_codes',
  'page_id',
  'destination_url',
  'message',
  'headline',
  'drive_url',
  'special_ad_categories',
];
/**
 * The Meta image comes from exactly one source (CMP-06): a Google Drive link (drive_url, the listed input), an upload
 * (source_id), a public link (source_url) or an image already in the ad account (image_hash, whose ownership preflight
 * reads). Age targeting is optional and defaults to 18–65, which the plan states.
 */
const metaImageAlternatives: Record<string, string[]> = {drive_url: ['source_id', 'source_url', 'image_hash']};
const metaOptional = ['start_time', 'end_time', 'age_min', 'age_max', 'drive_connection_id'];
export const metaImageSources = ['drive_url', 'source_id', 'source_url', 'image_hash'];
// Native fields/enums: Meta's official Business SDK 26.0.2. Account acceptance remains a preflight/review concern.
export const metaConversionRecipes: Record<string, {objective: string; event: string; cta: string; label: string}> = {
  meta_website_sales: {objective: 'OUTCOME_SALES', event: 'PURCHASE', cta: 'SHOP_NOW', label: 'website purchases'},
  meta_website_leads: {objective: 'OUTCOME_LEADS', event: 'LEAD', cta: 'SIGN_UP', label: 'website leads'},
};
/**
 * The special ad categories a website recipe declares (AMCP-08): an empty list means none apply, and that is the only list a recipe takes,
 * because a regulated category needs a tailored native targeting plan. The declaration is the person's own and is never defaulted.
 */
const specialAdCategories: RecipeInputSpec = Object.freeze({type: 'list', min: 0, max: 0, declaration: true});
/** The Meta recipes the catalog lists first: website traffic, then each conversion recipe. */
export const metaWebsiteRecipes = [
  {
    id: 'meta_website_traffic',
    name: 'Meta website traffic with image',
    platform: 'meta',
    required: metaRequired,
    alternatives: metaImageAlternatives,
    optional: metaOptional,
    inputs: {
      special_ad_categories: specialAdCategories,
      start_time: recipeTimestampInput,
      end_time: recipeTimestampInput,
    } as Readonly<Record<string, RecipeInputSpec>>,
    description:
      'Creates a paused campaign, ad set, image, Page creative and ad. Website click optimization. Every step retains its own review.',
  },
  ...Object.entries(metaConversionRecipes).map(([id, spec]) => ({
    id,
    name: 'Meta ' + spec.label + ' with image',
    platform: 'meta',
    required: [...metaRequired, 'pixel_id', 'click_attribution_days', 'view_attribution_days'],
    alternatives: metaImageAlternatives,
    optional: metaOptional,
    // The attribution windows are the person's explicit choice, read by their declared values (AMCP-08): one or seven days after a click,
    // none or one day after a view.
    inputs: {
      special_ad_categories: specialAdCategories,
      click_attribution_days: recipeNumbers([1, 7]),
      view_attribution_days: recipeNumbers([0, 1]),
      start_time: recipeTimestampInput,
      end_time: recipeTimestampInput,
    } as Readonly<Record<string, RecipeInputSpec>>,
    description:
      'Paused campaign for ' +
      spec.label +
      ', optimizing ' +
      spec.event +
      ' on the selected website pixel. Explicit click/view attribution and a separate review for every step. Pixel access does not establish event delivery or objective eligibility.',
  })),
];
/** The plan of a Meta website recipe, from a brief that passed the catalog's shared checks. */
export function buildMetaWebsiteRecipe(id: string, b: JsonObject): JsonObject {
  const definition = metaWebsiteRecipes.find(r => r.id === id)!;
  // r25-violations-waves-3b: every independent input of the brief is judged at once, in the old order; a rule that reads another input waits
  // for it. The documented codes of these rules are the other codes of the set.
  const set = violationSet(
    'RECIPE_INPUT_INVALID',
    [
      'RECIPE_INPUT_REQUIRED',
      'INVALID_RECIPE_MONEY',
      'DESTINATION_REQUIRED',
      'RECIPE_PREREQUISITES_REQUIRED',
      'RECIPE_DATE_INVALID',
    ],
    true,
  );
  /** Runs one rule that yields a value; the value is read only after `set.done()`, which refuses when any rule failed. */
  const got = <T>(field: string, read: () => T): T | undefined => {
    let value: T | undefined;
    set.rule(field, () => {
      value = read();
    });
    return value;
  };
  set.rule('atomic', () => assertRecipeAtomic(definition, b));
  const url = got('destination_url', () => recipeDestination(b)),
    {steps, ref, add} = recipeSteps(b, 'meta_native_action');
  let metaAudience: JsonObject | undefined;
  const conversion = metaConversionRecipes[id];
  set.rule('message', () => {
    if (
      typeof b.message !== 'string' ||
      !b.message.trim() ||
      b.message.length > 6000 ||
      typeof b.headline !== 'string' ||
      !b.headline.trim() ||
      b.headline.length > 255
    )
      throw new MirrorError(
        'RECIPE_INPUT_INVALID',
        'Supply an ad message up to 6,000 characters and headline up to 255.',
      );
  });
  if (conversion)
    set.rule('pixel_id', () => {
      if (typeof b.pixel_id !== 'string' || !/^[1-9][0-9]{0,31}$/.test(b.pixel_id))
        throw new MirrorError(
          'RECIPE_INPUT_INVALID',
          'Use the exact website pixel ID assigned to this advertising account.',
        );
    });
  const clickDays = conversion
      ? got(
          'click_attribution_days',
          () => recipeEnum(b, 'click_attribution_days', definition.inputs.click_attribution_days!) as number,
        )
      : undefined,
    viewDays = conversion
      ? got(
          'view_attribution_days',
          () => recipeEnum(b, 'view_attribution_days', definition.inputs.view_attribution_days!) as number,
        )
      : undefined;
  // A list of strings, empty for none: another type is invalid, not "missing" (AMCP-08); a regulated category is refused below.
  const categories = set.rule('special_ad_categories', () => {
    if (!Array.isArray(b.special_ad_categories) || b.special_ad_categories.some((v: unknown) => typeof v !== 'string'))
      throw new MirrorError(
        'RECIPE_INPUT_INVALID',
        'Explicitly declare applicable special ad categories (an empty list means none).',
        {field: 'special_ad_categories', received_type: recipeValueType(b.special_ad_categories), min: 0, max: 0},
      );
  });
  // The regulated-category rule reads the list, so it waits for the list to be one.
  if (categories)
    set.rule('special_ad_categories', () => {
      if (b.special_ad_categories.length)
        throw new MirrorError(
          'RECIPE_PREREQUISITES_REQUIRED',
          'Regulated categories require a tailored native targeting plan; use explicit steps rather than this website recipe.',
        );
    });
  set.rule('page_id', () => {
    if (!/^\d+$/.test(b.page_id)) throw new MirrorError('RECIPE_INPUT_INVALID', 'Use an explicit Facebook Page ID.');
  });
  const countries = got('country_codes', () => strings(b.country_codes, 'country_codes', 1, 20));
  // The code rule reads the list, so it waits for the list.
  if (countries)
    set.rule('country_codes', () => {
      if (countries.some(v => !/^[A-Z]{2}$/.test(v)))
        throw new MirrorError('RECIPE_INPUT_INVALID', 'Countries must be two-letter ISO codes.');
    });
  const digits = got('currency', () => {
    try {
      return new Intl.NumberFormat('en', {style: 'currency', currency: b.currency}).resolvedOptions()
        .maximumFractionDigits!;
    } catch {
      throw new MirrorError('INVALID_RECIPE_MONEY', 'Unknown account currency.');
    }
  });
  // The budget is scaled by the currency's digits, so it waits for a known currency.
  const budget =
    digits === undefined ? undefined : got('daily_budget', () => money(b.daily_budget, 10 ** digits, 'daily budget'));
  const sources = metaImageSources.filter(k => b[k] !== undefined && b[k] !== '');
  const oneSource = set.rule('drive_url', () => {
    if (sources.length !== 1)
      throw new MirrorError(
        sources.length ? 'RECIPE_INPUT_INVALID' : 'RECIPE_INPUT_REQUIRED',
        'Choose exactly one image source: a Google Drive link, an upload (source_id), a public HTTPS link (source_url) or an image already in this ad account (image_hash).',
        {image_sources: sources, ...(sources.length ? {} : {missing_fields: ['drive_url']})},
      );
  });
  // The value rule reads the one chosen source, so it waits for exactly one.
  const chosen = oneSource ? sources[0]! : undefined;
  if (chosen !== undefined)
    set.rule(chosen, () => {
      const value = b[chosen];
      if (
        typeof value !== 'string' ||
        (chosen === 'source_id' && !/^[A-Za-z0-9_-]{1,100}$/.test(value)) ||
        (chosen === 'image_hash' && !/^[A-Za-z0-9]{8,64}$/.test(value)) ||
        (chosen === 'source_url' && !/^https:\/\/\S{1,2040}$/.test(value)) ||
        (chosen !== 'drive_url' && b.drive_connection_id !== undefined && b.drive_connection_id !== '')
      )
        throw new MirrorError(
          'RECIPE_INPUT_INVALID',
          'Use an upload ID, an HTTPS link, a Google Drive link or an account image hash exactly as given; a Drive login applies to a Drive link only.',
          {field: chosen},
        );
    });
  const age = (key: 'age_min' | 'age_max', fallback: number) =>
    got(key, () => {
      const raw = b[key];
      if (raw === undefined || raw === '') return fallback;
      const n = typeof raw === 'number' ? raw : /^\d{1,2}$/.test(String(raw)) ? Number(raw) : NaN;
      if (!Number.isInteger(n) || n < 13 || n > 65)
        throw new MirrorError('RECIPE_INPUT_INVALID', 'Ages are whole years from 13 to 65.', {field: key});
      return n;
    });
  const ageMin = age('age_min', 18),
    ageMax = age('age_max', 65);
  // The order rule reads both ages, so it waits for both.
  if (ageMin !== undefined && ageMax !== undefined)
    set.rule('age_min', () => {
      if (ageMin > ageMax)
        throw new MirrorError('RECIPE_INPUT_INVALID', 'The minimum age must not exceed the maximum age.', {
          field: 'age_min',
        });
    });
  // Meta requires an explicit offset; the shared reader judges both timestamps (the lead's review S3-4) and says which field it refused.
  const times: Record<string, {value: string; time: number} | undefined> = {};
  const timesHeld = ['start_time', 'end_time'].map(k =>
    set.rule(k, () => {
      times[k] = recipeTimestamp(b, k, (definition.inputs as Readonly<Record<string, RecipeInputSpec>>)[k]!, true);
    }),
  );
  const start = times.start_time,
    end = times.end_time;
  if (timesHeld.every(Boolean) && start && end)
    set.rule('end_time', () => {
      if (end.time <= start.time)
        throw new MirrorError('RECIPE_DATE_INVALID', 'End time must follow start time.', {field: 'end_time'});
    });
  set.done();
  // Every rule held: the values below are all present.
  const source = chosen!,
    value = b[source] as string;
  if (source !== 'image_hash')
    steps.push({
      id: 'image',
      kind: 'media',
      expected_currency: b.currency,
      account_id: b.account_id,
      connection_id: b.connection_id,
      arguments: {
        platform: 'meta',
        [source]: value,
        name: b.name + ' image',
        ...(source === 'drive_url' && b.drive_connection_id ? {drive_connection_id: b.drive_connection_id} : {}),
      },
      depends_on: [],
    });
  metaAudience = {
    age_min: ageMin,
    age_max: ageMax,
    source: b.age_min !== undefined || b.age_max !== undefined ? 'brief' : 'recipe_default',
    image_source: source,
  };
  // The budget sits on the ad set, so from Graph API v24.0 Meta refuses the campaign without an explicit
  // is_adset_budget_sharing_enabled (error 4834011). With one ad set, false changes nothing about delivery.
  add('campaign', 'meta_campaign_create', {
    name: b.name,
    objective: conversion?.objective ?? 'OUTCOME_TRAFFIC',
    status: 'PAUSED',
    special_ad_categories: b.special_ad_categories,
    is_adset_budget_sharing_enabled: false,
  });
  add(
    'adset',
    'meta_adset_create',
    {
      name: b.name + ' · ' + (conversion?.label ?? 'traffic'),
      campaign_id: ref('campaign', '/data/id'),
      daily_budget: budget,
      billing_event: 'IMPRESSIONS',
      optimization_goal: conversion ? 'OFFSITE_CONVERSIONS' : 'LINK_CLICKS',
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      destination_type: 'WEBSITE',
      ...(conversion
        ? {
            promoted_object: {
              pixel_id: b.pixel_id,
              custom_event_type: conversion.event,
              ...(conversion.event === 'LEAD' ? {page_id: b.page_id} : {}),
            },
            attribution_spec: [
              {event_type: 'CLICK_THROUGH', window_days: clickDays},
              ...(viewDays === 1 ? [{event_type: 'VIEW_THROUGH', window_days: 1}] : []),
            ],
          }
        : {}),
      targeting: {geo_locations: {countries}, age_min: ageMin, age_max: ageMax},
      // Under the paused campaign, the ad set and ad start ACTIVE; enabling the campaign is the one activation.
      status: 'ACTIVE',
    },
    ['campaign'],
  );
  add(
    'creative',
    'meta_creative_create',
    {
      name: b.name + ' · creative',
      object_story_spec: {
        page_id: b.page_id,
        link_data: {
          image_hash: source === 'image_hash' ? value : ref('image', '/image_hash'),
          link: url!.href,
          message: b.message,
          name: b.headline,
          call_to_action: {type: conversion?.cta ?? 'LEARN_MORE', value: {link: url!.href}},
        },
      },
    },
    source === 'image_hash' ? [] : ['image'],
  );
  // An existing account image is read back by preflight before anything is created.
  if (source === 'image_hash') steps.at(-1)!.prerequisites = ['meta_image_hash'];
  add(
    'ad',
    'meta_ad_create',
    {
      name: b.name + ' · ad',
      adset_id: ref('adset', '/data/id'),
      creative: {creative_id: ref('creative', '/data/id')},
      status: 'ACTIVE',
    },
    ['adset', 'creative'],
  );
  for (const k of ['start_time', 'end_time'])
    if (times[k]) steps.find(s => s.id === 'adset')!.arguments.payload[k] = b[k];
  return recipePlan(definition, b, steps, '', {
    id,
    platform: definition.platform,
    currency: b.currency,
    schedule_inputs: ['start_time', 'end_time'],
    ...(metaAudience ? {audience: metaAudience} : {}),
    budget_level: 'ADSET',
    is_adset_budget_sharing_enabled: false,
    budget_sharing:
      'The daily budget is set on the one ad set and is not shared: Meta requires this explicit choice from Graph API v24.0 when budgets are set on ad sets.',
    ...(conversion
      ? {
          conversion_event: conversion.event,
          pixel_id: b.pixel_id,
          measurement_acceptance:
            'Pixel access is checked during preflight; actual event delivery and provider objective acceptance remain unverified.',
        }
      : {}),
    geo_warning: null,
  });
}

// Writes and campaigns (ARC-04, wave 4c): what recipe_context says of each website recipe, moved verbatim from
// src/recipe-context.ts, which asks the recipe's provider (its adapter's `campaign.recipes`).
/**
 * What the ad account's attached assets supply (r25-auto-meta-snap, owner 2026-12-01; src/attached-candidates.ts): the Page of every
 * website recipe and the pixel of the two conversion recipes are filled when the brief leaves them out and Meta lists exactly one for
 * the account; the Instagram accounts and the lead forms (per Page) are listed for the agent and never filled, because a creative that
 * names no Instagram account or no form is a choice (where the ad runs; website or lead ad), not an omission. The preflight's own
 * reads of the account's promote_pages and adspixels (src/meta-prerequisites.ts) stay the proof when the plan is prepared and executed.
 */
function metaAttached(id: string): Readonly<Record<string, RecipeAttachedInput>> {
  const inputs: Record<string, RecipeAttachedInput> = {
    page_id: Object.freeze({
      kind: 'pages',
      label: 'Facebook Page',
      code: 'META_PAGE_CHOICE_REQUIRED',
      lacks:
        'No Facebook Page is attached to this ad account: Meta lists none for it (its promote_pages list). Give the ad account access to a Page in Meta Business Settings, then Sync the login in Connections.',
      fill: true,
    }),
  };
  if (metaConversionRecipes[id])
    inputs.pixel_id = Object.freeze({
      kind: 'pixels',
      label: 'website pixel',
      code: 'META_PIXEL_CHOICE_REQUIRED',
      lacks:
        'No website pixel is attached to this ad account: Meta lists none for it (its adspixels list). Assign a pixel to the ad account in Meta Events Manager, then Sync the login in Connections.',
      fill: true,
    });
  inputs.instagram_user_id = Object.freeze({
    kind: 'instagram',
    label: 'Instagram account',
    code: 'META_INSTAGRAM_CHOICE_REQUIRED',
    lacks: 'No Instagram account is attached to this ad account: Meta lists none for it (its instagram_accounts list).',
    fill: false,
  });
  inputs.lead_gen_form_id = Object.freeze({
    kind: 'lead_forms',
    label: 'lead form',
    code: 'META_LEAD_FORM_CHOICE_REQUIRED',
    lacks:
      'No lead form is attached to this ad account: Meta lists none for its Pages (each Page’s leadgen_forms list), or refused that read to this login.',
    fill: false,
    exclude_status: Object.freeze(['ARCHIVED', 'DELETED']),
    container_field: 'page_id',
  });
  return Object.freeze(inputs);
}
/** A conversion recipe's pixel event and what stays unverified (none for website traffic), and what the account's attachments supply. */
export function metaWebsiteRecipeContext(id: string): RecipeContextFacts | undefined {
  const conversion = metaConversionRecipes[id];
  return Object.freeze({
    ...(conversion
      ? {
          limitations: Object.freeze([
            'Uses the selected website pixel with ' +
              conversion.event +
              '. Pixel/Page access is checked during preflight; active event delivery, provider objective eligibility and landing-page policy acceptance require separate evidence.',
          ]),
        }
      : {}),
    attached: metaAttached(id),
  });
}

// Writes and campaigns (wave 4c): moved verbatim from recipeEligibility (src/recipe-eligibility.ts), which asks the
// recipe's provider (its adapter's `campaign.dependencyEvidence`); the pixel is Meta's for a Meta recipe.
/** A Meta recipe's Page and pixel, as its preflight read them, and its explicit attribution windows. */
export function metaDependencyEvidence(id: string, {assets, steps}: DependencyEvidenceContext): JsonObject | undefined {
  if (['page_identity', 'account_owned_pixel'].includes(id)) {
    const proof = assets.find(
      a =>
        a.asset_type === (id === 'page_identity' ? 'Facebook Page' : 'Meta pixel') &&
        a.status === 'provider_read_checked',
    );
    return proof
      ? {
          status: 'ready',
          evidence: proof,
          meaning: 'The account-scoped native collection confirmed access to this exact resource.',
        }
      : undefined;
  }
  if (id === 'attribution_window')
    return {
      status: 'ready',
      evidence: {
        kind: 'compiled_explicit_settings',
        windows: steps.find((step: JsonObject) => step.id === 'adset')?.arguments.payload.attribution_spec,
      },
      meaning:
        'The explicit settings match the local recipe contract. Historical attribution and event delivery remain unverified.',
    };
  return undefined;
}
