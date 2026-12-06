import {MirrorError} from './errors.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {tiktokTargetingProjection, validateTiktokTargeting} from './tiktok-targeting.js';
import {tiktokSmartPlusAppAdgroup, tiktokSmartPlusModeKeys} from './tiktok-smart-plus-adgroups.js';
import {
  assertCatalogManualTargeting,
  assertShoppingRetargeting,
  catalogAutomaticTargeting,
  catalogManualTargeting,
} from './tiktok-smart-plus-catalog.js';
import {adgroupSettingsCampaignCheck} from './tiktok-smart-plus-settings.js';
import type {Invalid} from './tiktok-smart-plus-settings.js';

/**
 * Edits of the targeting of an Upgraded Smart+ ad group (package r25-m4b-smartsettings, matrix E5): `targeting_optimization_mode`,
 * `suggestion_audience_enabled` and `targeting_spec`, per "Update an Upgraded Smart+ Ad Group" (content_slug update-an-upgraded-smart-ad-group, v1.3, read
 * 2026-12-06). The page still says only "This endpoint supports incremental updates" and describes `targeting_spec` as "Targeting settings": it does not say
 * whether a targeting_spec replaces or merges the ad group's. So AMCP only ever sends the whole targeting for the mode (a full restatement): a request that
 * leaves out a setting the ad group has, which TikTok may then drop, is refused with the complete targeting as `details.fix` and the call that prepares it
 * (the patch pattern of r25-m4-smartedits and of the keywords of r25-m4-search2). The page also says: "Settings that don't match the mode are ignored without
 * an error", so each mode has its allowlist here (the create's lists and the page's further manual settings); a field of the other mode is refused.
 * It changes who the ad group reaches, so it is a spend edit (spend_change_confirmed), and the review shows each field before and after.
 */
export const targetingEditKeys = ['targeting_optimization_mode', 'suggestion_audience_enabled', 'targeting_spec'];
export const targetingEdit = (b: JsonObject) => targetingEditKeys.some(k => b[k] !== undefined);

const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
// The update page's manual targeting settings that the create's list does not carry (spending power, household income, saved audience, ISP, purchase
// intention, smart interest and audience, Pangle block list), validated by the catalog module's shapes where it has them.
const manualExtra = [
  'spending_power',
  'household_income',
  'saved_audience_id',
  'isp_ids',
  'purchase_intention_keyword_ids',
  'smart_interest_behavior_enabled',
  'smart_audience_enabled',
];
// A placement-level control listed under neither mode ("It only takes effect when TikTok Ad Network placement is selected") and returned inside targeting_spec:
// kept and restated under both modes, since dropping it would let ads serve on apps the advertiser blocked.
// vertical_sensitivity_id is TikTok's brand-safety default ("0" on an ad group AMCP created, seen on a live read): restated as read, and sent as given when the caller names it.
const modeFree = ['blocked_pangle_app_ids', 'vertical_sensitivity_id'];
// Read back by TikTok and listed by no update table: restated only as read, never changed (the response example's targeting_spec carries brand_safety_type).
const echoed = ['brand_safety_type', 'app_targeting_type'];
const editKeys = (mode: string, suggest: boolean, catalog: boolean): string[] => [
  ...new Set([
    ...tiktokSmartPlusModeKeys(mode, suggest),
    ...echoed,
    ...modeFree,
    ...(mode === 'MANUAL'
      ? [...manualExtra, ...(catalog ? catalogManualTargeting : [])]
      : [
          ...(suggest ? ['purchase_intention_keyword_ids'] : []),
          ...(catalog ? [...catalogAutomaticTargeting, 'audience_ids', 'gender'] : []),
        ]),
  ]),
];
const known = new Set<string>([
  ...tiktokSmartPlusModeKeys('MANUAL', false),
  ...tiktokSmartPlusModeKeys('AUTOMATIC', false),
  ...tiktokSmartPlusModeKeys('AUTOMATIC', true),
  ...manualExtra,
  ...modeFree,
  ...echoed,
  ...catalogManualTargeting,
  ...catalogAutomaticTargeting,
  'audience_ids',
  'gender',
]);
const filled = (v: unknown) =>
  v !== undefined && v !== null && v !== '' && v !== false && !(Array.isArray(v) && !v.length);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const label = (mode: string, suggest: boolean) =>
  mode === 'MANUAL'
    ? 'MANUAL targeting'
    : suggest
      ? 'AUTOMATIC targeting with audience suggestions'
      : 'AUTOMATIC targeting without audience suggestions';

function checkKeys(
  spec: JsonObject,
  mode: string,
  suggest: boolean,
  catalog: boolean,
  invalid: Invalid,
  held: string[] = [],
): void {
  const allowed = [...editKeys(mode, suggest, catalog), ...held],
    bad = Object.keys(spec).find(k => !allowed.includes(k));
  if (bad)
    invalid(
      'targeting_spec/' + bad,
      '"' + bad + '" is not used with ' + label(mode, suggest) + '; TikTok would silently ignore it.',
    );
}

/** The request alone: shapes, and the mode's allowlist when the request names the mode. Nothing here reads TikTok. */
export function assertTargetingEditShape(b: JsonObject, invalid: Invalid): void {
  const mode = b.targeting_optimization_mode,
    spec = b.targeting_spec;
  if (mode !== undefined && !['AUTOMATIC', 'MANUAL'].includes(mode as string))
    invalid('targeting_optimization_mode', 'targeting_optimization_mode must be AUTOMATIC or MANUAL.');
  if (b.suggestion_audience_enabled !== undefined) {
    if (typeof b.suggestion_audience_enabled !== 'boolean')
      invalid('suggestion_audience_enabled', 'suggestion_audience_enabled must be true or false.');
    if (b.suggestion_audience_enabled && mode === 'MANUAL')
      invalid('suggestion_audience_enabled', 'suggestion_audience_enabled applies to AUTOMATIC targeting only.');
  }
  if (spec === undefined) return;
  if (!obj(spec) || !Object.keys(spec).length)
    invalid('targeting_spec', 'targeting_spec must be the complete targeting: a nonempty object.');
  // Catalog ad groups are told apart by their state, so the shape admits their keys and the review judges the rest.
  if (mode !== undefined) checkKeys(spec, mode as string, b.suggestion_audience_enabled === true, true, invalid);
  validateTiktokTargeting(spec, invalid, {path: 'targeting_spec/', requireLocations: false});
  if (
    spec.spc_audience_age !== undefined &&
    !['ALL', 'OVER_EIGHTEEN', 'OVER_TWENTY_FIVE'].includes(spec.spc_audience_age)
  )
    invalid('targeting_spec/spc_audience_age', 'spc_audience_age must be ALL, OVER_EIGHTEEN or OVER_TWENTY_FIVE.');
  assertCatalogManualTargeting(spec, invalid);
  assertShoppingRetargeting(spec, invalid);
  for (const k of ['smart_interest_behavior_enabled', 'smart_audience_enabled'])
    if (spec[k] !== undefined && typeof spec[k] !== 'boolean') invalid('targeting_spec/' + k, k + ' is true or false.');
  const pangle = spec.blocked_pangle_app_ids;
  if (
    pangle !== undefined &&
    (!Array.isArray(pangle) ||
      !pangle.every(v => typeof v === 'string' && v.length > 0 && v.length <= 128) ||
      new Set(pangle).size !== pangle.length)
  )
    invalid('targeting_spec/blocked_pangle_app_ids', 'blocked_pangle_app_ids lists unique Pangle app IDs.');
}

/** The audiences a request adds to the ad group's targeting: the ones its owner check covers (the others are already the ad group's). */
export function addedAudiences(b: JsonObject, g: JsonObject): string[] {
  const spec = obj(b.targeting_spec) ? b.targeting_spec : {},
    cur = obj(g.targeting_spec) ? g.targeting_spec : {},
    have = new Set<string>(
      ['audience_ids', 'excluded_audience_ids'].flatMap(k =>
        Array.isArray(cur[k]) ? (cur[k] as unknown[]).map(String) : [],
      ),
    );
  return [
    ...new Set<string>(
      ['audience_ids', 'excluded_audience_ids'].flatMap(k =>
        Array.isArray(spec[k]) ? (spec[k] as unknown[]).map(String) : [],
      ),
    ),
  ]
    .filter(a => !have.has(a))
    .sort();
}

/**
 * The refusal of a targeting that leaves out a setting the ad group has (or of a change of mode with no targeting): the complete targeting is `details.fix`
 * (a JSON pointer into the PAYLOAD, `fix_base` says so) and `details.next_call` is the call that prepares it, without this call's options.
 */
function handBack(plan: CompiledRequest, names: string[], merged: JsonObject, mode: string | undefined): never {
  const {advertiser_id: _advertiser, ...rest} = plan.body as JsonObject;
  void _advertiser;
  throw new MirrorError(
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE',
    'Ad group ' +
      rest.adgroup_id +
      ' has ' +
      names.length +
      ' targeting setting(s) this request leaves out (' +
      names.join(', ') +
      '), and TikTok may take a targeting_spec as the whole targeting, so AMCP never sends part of one. Send the complete targeting (details.fix) as targeting_spec; details.next_call is that call. Nothing was sent.',
    {
      field: 'targeting_spec',
      fix_base: 'payload',
      fix: [{path: '/targeting_spec', value: merged}],
      next_call: {
        tool: 'amcp_write',
        arguments: {
          action: 'prepare',
          gateway: plan.gateway,
          arguments: {
            action: 'tiktok_smart_plus_adgroup_update',
            account_id: plan.accountId,
            payload: {
              ...rest,
              ...(mode !== undefined ? {targeting_optimization_mode: mode} : {}),
              targeting_spec: merged,
            },
          },
        },
        meaning:
          'The same edit with the complete targeting, as an amcp_write prepare. It carries none of the options of this call: add its connection_id and any other it had. details.fix holds the same change as a JSON pointer into this edit’s payload (details.fix_base is "payload").',
      },
    },
  );
}

/** Against the ad group and campaign the review read: the effective mode's allowlist, the restatement, the campaign's own rules. */
export function targetingEditPrerequisites(
  plan: CompiledRequest,
  g: JsonObject,
  campaign: JsonObject | undefined,
  invalid: Invalid,
): void {
  const b = plan.body as JsonObject,
    id = b.adgroup_id,
    curMode = (g.targeting_optimization_mode ?? 'AUTOMATIC') as string,
    curSuggest = g.suggestion_audience_enabled === true,
    mode = (b.targeting_optimization_mode ?? curMode) as string,
    suggest = mode === 'MANUAL' ? false : ((b.suggestion_audience_enabled ?? curSuggest) as boolean),
    cur = obj(g.targeting_spec) ? g.targeting_spec : {},
    sent = obj(b.targeting_spec) ? b.targeting_spec : undefined,
    catalog = g.catalog_id !== undefined && g.catalog_id !== null && !['', '0'].includes(String(g.catalog_id));
  if (b.suggestion_audience_enabled === true && mode === 'MANUAL')
    invalid(
      'suggestion_audience_enabled',
      'Ad group ' + id + ' uses MANUAL targeting, which takes no audience suggestions.',
    );
  if (!campaign) throw new MirrorError('STATE_READ_FAILED', 'The campaign of ad group ' + id + ' was not read.');
  const changed = mode !== curMode || (b.suggestion_audience_enabled !== undefined && suggest !== curSuggest),
    // While the mode and the suggestions stay, every setting TikTok returned that AMCP knows is the ad group's own (a Mini's gender and ZIP codes included):
    // it is admitted and kept, because dropping one would widen delivery and refusing it would refuse what the ad group holds.
    heldKeys = changed ? [] : Object.keys(cur).filter(k => known.has(k) && filled(cur[k])),
    allowed = [...editKeys(mode, suggest, catalog), ...heldKeys];
  if (sent) {
    checkKeys(sent, mode, suggest, catalog, invalid, heldKeys);
    if (Array.isArray(sent.age_groups) && sent.age_groups.includes('AGE_13_17') && !tiktokSmartPlusAppAdgroup(g))
      invalid('targeting_spec/age_groups', 'Only app promotion ad groups may target 13 to 17 year olds.');
    for (const k of echoed)
      if (sent[k] !== undefined && !same(sent[k], cur[k]))
        invalid(
          'targeting_spec/' + k,
          k + ' is read back by TikTok and listed by no update table, so it is only restated as it is.',
        );
    adgroupSettingsCampaignCheck({}, sent, campaign, invalid);
  }
  const rta = campaign.rta_id !== undefined && campaign.rta_id !== null && !['', '0'].includes(String(campaign.rta_id));
  if (rta) {
    if (suggest && b.suggestion_audience_enabled === true)
      invalid(
        'suggestion_audience_enabled',
        'suggestion_audience_enabled cannot be true when RTA is enabled at the campaign level.',
      );
    const named = ['audience_ids', 'excluded_audience_ids'].find(k => {
      const list = sent?.[k];
      return Array.isArray(list) && list.length > 0;
    });
    if (named)
      invalid(
        'targeting_spec/' + named,
        'Campaign ' + campaign.campaign_id + ' uses RTA (rta_id): TikTok supports no ' + named + ' for its ad groups.',
      );
  }
  // A setting TikTok returns that no table lists cannot be restated, so an edit that restates the targeting would lose it.
  const lost = Object.keys(cur).filter(k => !known.has(k) && filled(cur[k]) && /^[a-z][a-z0-9_]{0,63}$/.test(k));
  if (lost.length && (sent || mode !== curMode))
    // AMCP's own limit, not the caller's mistake: a capability refusal (contract, AMCP), so no advice to correct the argument.
    throw new MirrorError(
      'CAPABILITY_UNAVAILABLE',
      'Ad group ' +
        id +
        ' has targeting settings AMCP cannot restate yet (' +
        lost.join(', ') +
        '), and a restated targeting would lose them. Nothing was sent. Edit its targeting in TikTok Ads Manager.',
      {
        field: 'targeting_spec',
        unrestatable: lost,
        alternatives: [{provider_interface: 'TikTok Ads Manager', meaning: 'Edit the ad group’s targeting there.'}],
        submission: 'not_sent',
      },
    );
  const kept: JsonObject = {};
  for (const k of allowed) if (filled(cur[k])) kept[k] = cur[k];
  const missing = Object.keys(kept).filter(k => sent?.[k] === undefined);
  if (missing.length && (sent || changed))
    handBack(plan, missing, {...kept, ...(sent ?? {})}, b.targeting_optimization_mode as string | undefined);
  // Judged after the hand-back: a spec without locations is handed back with the ad group's own, and refused plainly only where it has none to keep.
  if (
    sent &&
    sent.location_ids === undefined &&
    !(sent.zipcode_ids !== undefined && (catalog || allowed.includes('zipcode_ids')))
  )
    invalid(
      'targeting_spec/location_ids',
      'The restated targeting needs location_ids, and ad group ' + id + ' has none to keep.',
    );
  if (!sent && changed)
    invalid(
      'targeting_spec',
      'Changing the targeting mode or the audience suggestions restates the whole targeting: send targeting_spec with the settings of the new mode.',
    );
}

/** What the review shows of a targeting edit, field by field (the page's settings before and after, sets compared as sets). */
export function targetingEditChanges(b: JsonObject, g: JsonObject): JsonObject {
  const cur = obj(g.targeting_spec) ? g.targeting_spec : {},
    sent = obj(b.targeting_spec) ? b.targeting_spec : undefined,
    names = [
      ...new Set([...Object.keys(sent ?? {}), ...Object.keys(cur).filter(k => filled(cur[k]) && known.has(k))]),
    ].sort(),
    before = tiktokTargetingProjection(cur, names),
    after = sent ? tiktokTargetingProjection(sent, names) : before,
    fields: JsonObject = {},
    unchanged: string[] = [];
  for (const k of names)
    if (same(before[k] ?? null, after[k] ?? null)) unchanged.push(k);
    else fields[k] = {before: before[k] ?? null, after: after[k] ?? null};
  const mode = (b.targeting_optimization_mode ?? g.targeting_optimization_mode ?? 'AUTOMATIC') as string;
  return {
    targeting_optimization_mode: {before: g.targeting_optimization_mode ?? 'AUTOMATIC', after: mode},
    suggestion_audience_enabled: {
      before: g.suggestion_audience_enabled === true,
      after: mode === 'MANUAL' ? false : (b.suggestion_audience_enabled ?? g.suggestion_audience_enabled === true),
    },
    fields,
    unchanged,
  };
}
