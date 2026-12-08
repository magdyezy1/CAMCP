/**
 * `payload.targeting_patch` of a Meta ad set update (R2.5 M9, MT12; owner Q25). Meta replaces an ad set's `targeting` whole, so changing one
 * placement or one country meant sending the whole targeting back by hand, and an audience forgotten in it was dropped without a word. A patch
 * names the change instead:
 *   {set: {key: value}, unset: [key], add: {key: [values]}, remove: {key: [values]}}
 * on the fixed keys below. At prepare the review's own read of the ad set's `targeting` is the base the patch merges onto (that read, and so the
 * state hash, covers `targeting`: an edit made in between is STATE_CHANGED at execute). The merged targeting is checked as a whole and replaces
 * the patch in the request, so the frozen request holds the full `targeting` and never the patch, and the review shows `targeting_diff`, each key
 * before and after. An `add` of a value that is already there and a `remove` of one that is not are no-ops the diff lists, never errors.
 *
 * Meta's pages (Marketing API, basic targeting, read 2026-12-08): age_min is 18 unless sent and at least 13, age_max at most 65, genders are 1
 * (men) or 2 (women) with all as the default, geo_locations.countries is "an array of country codes". Flexible targeting (read 2026-12-07,
 * src/meta-targeting-readback.ts): the items of a flexible_spec group are ORed, the groups ANDed, and an item is an object with an `id`.
 * Not judged here, so left to Meta (provider_check asks it without applying anything): the values of the placement and locale lists, a targeting
 * left with no location, and which positions belong to which platform.
 */
import {MirrorError} from './errors.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {fail} from './write-common.js';
import {validateMetaV26} from './meta-contracts.js';
import {violationSet} from './violation-set.js';

const code = 'INVALID_META_TARGETING_PATCH';
const basicTargeting = 'https://developers.facebook.com/docs/marketing-api/audiences/reference/basic-targeting';
const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const asObject = (v: unknown): JsonObject => (isObject(v) ? v : {});
const filled = (v: unknown) => (isObject(v) ? Object.keys(v).length > 0 : Array.isArray(v) && v.length > 0);
function invalid(message: string, details: JsonObject = {}): never {
  return fail(code, message, details);
}

const operations: readonly string[] = ['set', 'unset', 'add', 'remove'];
interface Spec {
  /** A list, which add and remove change too; false is one number, which only set and unset change. */
  list: boolean;
  /** Whether one item (or the number) is a value the key takes, and how a refusal says what it takes. */
  ok: (v: unknown) => boolean;
  takes: string;
  /** The items are objects named by an `id` (an audience, an interest); every other list holds its values themselves. */
  ids?: true;
}
const placement: Spec = {
  list: true,
  ok: v => typeof v === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(v),
  takes: 'lowercase names such as "facebook" or "feed"',
};
const audience: Spec = {
  list: true,
  ids: true,
  ok: v => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v),
  takes: 'IDs, each a string of digits',
};
const age: Spec = {
  list: false,
  ok: v => typeof v === 'number' && Number.isInteger(v) && v >= 13 && v <= 65,
  takes: 'a whole number from 13 to 65',
};
const keys: Record<string, Spec> = {
  publisher_platforms: placement,
  facebook_positions: placement,
  instagram_positions: placement,
  audience_network_positions: placement,
  messenger_positions: placement,
  device_platforms: placement,
  'geo_locations.countries': {
    list: true,
    ok: v => typeof v === 'string' && /^[A-Z]{2}$/.test(v),
    takes: 'two-letter uppercase country codes such as "DE"',
  },
  age_min: age,
  age_max: age,
  genders: {list: true, ok: v => v === 1 || v === 2, takes: 'the numbers 1 (men) and 2 (women)'},
  locales: {
    list: true,
    ok: v => typeof v === 'number' && Number.isInteger(v) && v > 0,
    takes: 'Meta locale IDs, whole numbers',
  },
  custom_audiences: audience,
  excluded_custom_audiences: audience,
  interests: audience,
};
/** The keys a targeting patch changes. */
export const metaTargetingPatchKeys: readonly string[] = Object.freeze(Object.keys(keys));

/** An ad set edit: the POST to the ad set's own node. */
const adSetActions = ['meta_ad_set_id_update', 'meta_adset_update'];
const adSetEdit = (plan: CompiledRequest) =>
  plan.method === 'POST' && adSetActions.includes(plan.action) && /^\/v[^/]+\/\d+$/.test(plan.path);

function assertKey(key: unknown): Spec {
  // Own keys only: `constructor` and `__proto__` of a payload are names, not keys.
  const spec = typeof key === 'string' && Object.hasOwn(keys, key) ? keys[key] : undefined;
  if (!spec)
    invalid(
      String(key) + ' is not a key a targeting patch changes. Allowed: ' + metaTargetingPatchKeys.join(', ') + '.',
      {allowed: [...metaTargetingPatchKeys]},
    );
  return spec;
}
function assertValue(op: string, key: string, value: unknown): void {
  const spec = assertKey(key);
  if (op !== 'set' && !spec.list) invalid(key + ' is one number: use set or unset, add and remove change lists.');
  if (!spec.list) {
    if (!spec.ok(value)) invalid(key + ' is ' + spec.takes + '.');
    return;
  }
  if (!Array.isArray(value) || !value.length)
    invalid(
      op +
        ' ' +
        key +
        ' takes a non-empty list of ' +
        spec.takes +
        (op === 'set' ? '; to clear the key, unset it' : '') +
        '.',
    );
  const bad = value.filter(v => !spec.ok(v));
  if (bad.length)
    invalid(
      op +
        ' ' +
        key +
        ' holds ' +
        bad
          .slice(0, 5)
          .map(v => JSON.stringify(v))
          .join(', ') +
        ', which it does not take: ' +
        spec.takes +
        '.',
    );
}

/**
 * The shape of a patch, judged before any read: every broken rule is listed in one refusal. Only a Meta ad set update may carry one, and not beside
 * `targeting`. Runs at inspect, prepare and execute (the provider's `checks.request`), and again where the review merges.
 */
export function validateMetaTargetingPatch(plan: CompiledRequest): void {
  const body = plan.body;
  if (!isObject(body) || !Object.hasOwn(body, 'targeting_patch')) return;
  if (!adSetEdit(plan))
    invalid(
      'targeting_patch changes the targeting of an existing ad set: send it in the payload of an ad set update (the ad set ID in the path), not in a create or in the edit of another object.',
      {field: 'targeting_patch'},
    );
  const patch = body.targeting_patch,
    set = violationSet(code);
  set.rule('targeting', () => {
    if (Object.hasOwn(body, 'targeting'))
      invalid(
        'Send targeting or targeting_patch, not both: targeting replaces the whole targeting of the ad set, a patch changes only the keys it names.',
      );
  });
  if (!isObject(patch)) {
    set.rule('targeting_patch', () => invalid('targeting_patch is an object: {set, unset, add, remove}.'));
    return set.done();
  }
  set.rule('targeting_patch', () => {
    const other = Object.keys(patch).filter(k => !operations.includes(k));
    if (other.length) invalid('targeting_patch takes set, unset, add and remove, not ' + other.join(', ') + '.');
    if (!operations.some(op => filled(patch[op])))
      invalid('targeting_patch names no change: give set, unset, add or remove at least one key.');
  });
  const used = new Map<string, Set<string>>(),
    use = (op: string, key: string) => used.set(key, (used.get(key) ?? new Set<string>()).add(op));
  const entries = (op: string): [string, unknown][] => {
    const part = patch[op];
    if (part === undefined) return [];
    const held = set.rule('targeting_patch.' + op, () => {
      if (!isObject(part)) invalid(op + ' is an object of key and value, such as {"age_min": 21}.');
    });
    return held ? Object.entries(part as JsonObject) : [];
  };
  for (const op of ['set', 'add', 'remove'])
    for (const [key, value] of entries(op)) {
      use(op, key);
      set.rule('targeting_patch.' + op + '.' + key, () => assertValue(op, key, value));
    }
  if (
    patch.unset !== undefined &&
    set.rule('targeting_patch.unset', () => {
      if (!Array.isArray(patch.unset)) invalid('unset is a list of keys, such as ["age_max"].');
    })
  )
    (patch.unset as unknown[]).forEach((key, i) => {
      use('unset', String(key));
      set.rule('targeting_patch.unset[' + i + ']', () => void assertKey(key));
    });
  set.rule('targeting_patch', () => {
    for (const [key, ops] of used)
      if (ops.size > 1 && (ops.has('set') || ops.has('unset')))
        invalid(
          key +
            ' is named in ' +
            [...ops].join(' and ') +
            ': set and unset take a key alone, add and remove may share one.',
        );
    const added = asObject(patch.add),
      removed = asObject(patch.remove);
    for (const key of Object.keys(added)) {
      const gone: unknown[] = Array.isArray(removed[key]) ? removed[key] : [],
        both = (Array.isArray(added[key]) ? (added[key] as unknown[]) : []).filter(v =>
          gone.some(g => String(g) === String(v)),
        );
      if (both.length) invalid(key + ' adds and removes ' + both.join(', ') + ': name each value once.');
    }
  });
  set.done();
}

const idOf = (item: unknown) => String(isObject(item) ? item.id : item);
/** What a diff shows of an item: an audience or an interest by its ID, any other value as it is. */
const shown = (items: readonly unknown[]) => items.map(item => (isObject(item) ? String(item.id) : item));
const unique = (values: readonly unknown[]) =>
  values.filter((v, i) => values.findIndex(w => idOf(w) === idOf(v)) === i);
const sameMembers = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every(x => b.some(y => idOf(y) === idOf(x)));

/** The one flexible_spec group the interests live in (none yet is fine); more than one, or interests beside the groups, is a choice no patch makes. */
function interestGroup(t: JsonObject): JsonObject | undefined {
  const groups: unknown[] = Array.isArray(t.flexible_spec) ? t.flexible_spec : [];
  if (groups.length > 1 || t.interests !== undefined)
    invalid(
      groups.length > 1
        ? 'This ad set has ' +
            groups.length +
            ' flexible_spec groups (groups are ANDed, the items of one group ORed), so which group the interests belong to is a choice a patch does not make. Send the whole targeting to change them.'
        : 'This ad set names its interests at the top level of targeting, where a patch does not change them. Send the whole targeting to change them.',
      {field: 'targeting_patch.interests', flexible_spec_groups: groups.length},
    );
  return isObject(groups[0]) ? groups[0] : undefined;
}
function read(t: JsonObject, key: string): unknown {
  if (key === 'geo_locations.countries') return asObject(t.geo_locations).countries;
  return key === 'interests' ? interestGroup(t)?.interests : t[key];
}
/** Puts a key's value back into the targeting (undefined removes it, and an interests group or flexible_spec left empty goes with it). */
function write(t: JsonObject, key: string, value: unknown): void {
  if (key === 'geo_locations.countries') {
    const geo = {...asObject(t.geo_locations)};
    if (value === undefined) delete geo.countries;
    else geo.countries = value;
    t.geo_locations = geo;
  } else if (key === 'interests') {
    const groups: unknown[] = Array.isArray(t.flexible_spec) ? [...t.flexible_spec] : [],
      group = {...asObject(groups[0])};
    if (value === undefined) delete group.interests;
    else group.interests = value;
    if (Object.keys(group).length) groups[0] = group;
    else groups.splice(0, 1);
    if (groups.length) t.flexible_spec = groups;
    else delete t.flexible_spec;
  } else if (value === undefined) delete t[key];
  else t[key] = value;
}

/** One key of the patch applied to the targeting (in place), in the order set, unset, add, remove; its entry of the diff. */
function mergeKey(t: JsonObject, key: string, patch: JsonObject): JsonObject {
  const spec = keys[key]!,
    raw = read(t, key),
    noop: JsonObject = {},
    to = asObject(patch.set)[key],
    cleared = Array.isArray(patch.unset) && patch.unset.includes(key),
    add = asObject(patch.add)[key],
    remove = asObject(patch.remove)[key];
  const entry = (fields: JsonObject): JsonObject => ({...fields, ...(Object.keys(noop).length ? {no_op: noop} : {})});
  if (!spec.list) {
    const after = cleared ? undefined : (to ?? raw);
    if (to !== undefined && String(to) === String(raw)) noop.set = true;
    if (cleared && raw === undefined) noop.unset = true;
    const changed = String(after) !== String(raw);
    if (changed) write(t, key, after);
    return entry({before: raw ?? null, after: after ?? null, changed});
  }
  const items: unknown[] = Array.isArray(raw) ? raw : [];
  let next = items;
  if (to !== undefined) {
    // An audience or interest already on the ad set keeps the item the read gave it (its name); a new one is sent by its ID alone.
    const have = new Map(items.map(i => [idOf(i), i]));
    next = unique(to).map((v: unknown) => (spec.ids ? (have.get(String(v)) ?? {id: String(v)}) : v));
    if (sameMembers(items, next)) noop.set = true;
  }
  if (cleared) {
    if (!next.length) noop.unset = true;
    next = [];
  }
  if (add !== undefined) {
    const have = new Set(next.map(idOf)),
      values = unique(add);
    if (values.some(v => have.has(String(v)))) noop.add = values.filter(v => have.has(String(v)));
    next = [...next, ...values.filter(v => !have.has(String(v))).map(v => (spec.ids ? {id: String(v)} : v))];
  }
  if (remove !== undefined) {
    const have = new Set(next.map(idOf)),
      values = unique(remove);
    if (values.some(v => !have.has(String(v)))) noop.remove = values.filter(v => !have.has(String(v)));
    next = next.filter(i => !values.some(v => String(v) === idOf(i)));
  }
  // Members, not order: a patch that leaves the same members leaves the list exactly as the read gave it.
  const changed = !sameMembers(items, next);
  if (changed) write(t, key, next.length ? next : undefined);
  const was = shown(items),
    now = shown(changed ? next : items);
  return entry({
    before: was,
    after: now,
    added: now.filter(v => !was.some(w => String(w) === String(v))),
    removed: was.filter(w => !now.some(v => String(v) === String(w))),
    changed,
  });
}

/**
 * The patch merged onto the targeting the review read (a copy: `before` is not changed), with the diff of each key the patch names and the
 * keys it changed. A patch that changes nothing returns the targeting as it was.
 */
export function mergeMetaTargetingPatch(
  before: JsonObject,
  patch: JsonObject,
): {merged: JsonObject; diff: JsonObject; changed: string[]} {
  const merged = structuredClone(before),
    named = new Set<string>([
      ...Object.keys(asObject(patch.set)),
      ...(Array.isArray(patch.unset) ? patch.unset.map(String) : []),
      ...Object.keys(asObject(patch.add)),
      ...Object.keys(asObject(patch.remove)),
    ]),
    diff: JsonObject = {},
    changed: string[] = [];
  for (const key of metaTargetingPatchKeys.filter(k => named.has(k))) {
    diff[key] = mergeKey(merged, key, patch);
    if (diff[key].changed) changed.push(key);
  }
  return {merged, diff, changed};
}

/**
 * The merged targeting as a whole, before it replaces the patch: Meta's v26 rules for an ad set update (the Instagram Explore Feed and Messenger
 * Stories placements a patch may add) and the one rule v26 does not carry, an age_min above age_max. Both are listed in one refusal.
 */
function assertMergedTargeting(plan: CompiledRequest, rest: JsonObject, merged: JsonObject): void {
  const set = violationSet(code, ['META_PLACEMENT_UNAVAILABLE', 'META_POLL_UNAVAILABLE']);
  set.rule('targeting.age_min', () => {
    const {age_min: low, age_max: high} = merged;
    if (typeof low === 'number' && typeof high === 'number' && low > high)
      invalid(
        'The merged targeting has age_min ' + low + ' above age_max ' + high + ': change one of them in the patch.',
      );
  });
  set.rule('targeting', () => validateMetaV26({...plan, body: {...rest, targeting: merged}}));
  set.done();
}

/**
 * The provider's `writes.impact` for an ad set update that carries a patch: merges it onto the review's read, replaces the patch in the request with
 * the merged targeting (called after the state read and before the review is fingerprinted, as the TikTok and Snapchat restatements are, so the
 * fingerprint and the frozen request hold the merged targeting) and says what changed. At execute the request is already whole and this answers
 * undefined. A read that did not return the ad set's targeting refuses, as a request that carried a patch must never go on unmerged.
 */
export function metaTargetingPatchImpact(plan: CompiledRequest, state: unknown[]): JsonObject | undefined {
  if (!isObject(plan.body) || !Object.hasOwn(plan.body, 'targeting_patch')) return undefined;
  validateMetaTargetingPatch(plan);
  const id = plan.path.split('/').at(-1)!,
    row = state.find((s): s is JsonObject => isObject(s) && String(s.id) === id);
  if (!row || !isObject(row.targeting))
    return fail(
      'INCOMPLETE_STATE',
      'The live read of ad set ' +
        id +
        ' did not return its targeting, which a targeting_patch is merged onto. Nothing was sent.',
      {ad_set_id: id},
      502,
    );
  const {targeting_patch: patch, ...rest} = plan.body,
    {merged, diff, changed} = mergeMetaTargetingPatch(row.targeting, patch);
  assertMergedTargeting(plan, rest, merged);
  plan.body = {...rest, targeting: merged};
  return {
    provider: 'meta',
    scope: 'ad_set_targeting',
    operation: 'update',
    target: {id, name: row.name ?? null},
    targeting_diff: diff,
    changed_keys: changed,
    may_affect_serving: true,
    effect:
      (changed.length
        ? 'Changes the targeting of the ad set: ' + changed.join(', ') + '. '
        : 'Every change of the patch is already true of the ad set, so the targeting sent equals its targeting now. ') +
      'Meta replaces the whole targeting on an update, so the request holds the full targeting the patch was merged onto (request.body.targeting), never the patch; targeting_diff lists each key before and after, and no_op names a value that was already so. A targeting change changes who the ad set reaches, so execute needs spend_change_confirmed. If anyone edits the ad set’s targeting before execute, the state check refuses it (STATE_CHANGED) and nothing is sent.',
    verification:
      'Reads the ad set again and compares the targeting key by key: placement, gender and locale lists as sets, start and end times as instants, everything else exactly.',
    source: basicTargeting,
  };
}

/**
 * The provider validation's refusal of a patch (`validation.refusal`): the validate-only request of a plan step is built from its arguments with no
 * read to merge onto, so a patch is never sent to Meta as a field of its own; prepare with provider_check validates the merged request.
 */
export function metaTargetingPatchUnmerged(plan: CompiledRequest): MirrorError | undefined {
  return isObject(plan.body) && Object.hasOwn(plan.body, 'targeting_patch')
    ? new MirrorError(
        code,
        'A targeting_patch is merged onto the ad set’s live targeting at prepare, and this check has no live read to merge it onto. Prepare the ad set update with amcp_write and provider_check true: Meta then validates the merged request.',
        {field: 'targeting_patch'},
      )
    : undefined;
}

/** What DESCRIBE_ACTION and amcp_tool_help say of the ad set update (never in tools/list, D17). */
export const metaTargetingPatchNotes: readonly string[] = Object.freeze([
  'payload.targeting_patch changes parts of the ad set’s targeting without sending the whole of it: {set: {key: value}, unset: [key], add: {key: [values]}, remove: {key: [values]}}. Send it instead of payload.targeting; both together are refused.',
  'Keys: ' +
    metaTargetingPatchKeys.join(', ') +
    '. set and unset take any key; add and remove take the lists, not age_min or age_max. Audience and interest IDs are strings of digits, countries two-letter uppercase codes, genders 1 (men) or 2 (women), age_min and age_max whole numbers from 13 to 65.',
  'Example: {"targeting_patch": {"set": {"age_min": 21}, "add": {"instagram_positions": ["reels"]}, "remove": {"publisher_platforms": ["audience_network"]}}}',
  'prepare reads the ad set, merges the patch onto its targeting, checks the result (Meta’s v26 placement rules, age_min not above age_max) and freezes the full merged targeting as the request, never the patch. The review shows targeting_diff: for each key named, before, after, added, removed and changed, and no_op for an add of a value already there or a remove of one that is not (these are not errors).',
  'Interests are changed inside the ad set’s one flexible_spec group (a group is made when there is none); with two or more groups, or interests at the top level of targeting, the patch is refused and the whole targeting is sent instead. A targeting change is a delivery edit: execute needs spend_change_confirmed, and an edit of the ad set’s targeting after prepare gives STATE_CHANGED.',
]);
export const metaTargetingPatchNotesOf = (operation: string): readonly string[] | undefined =>
  adSetActions.includes(operation) ? metaTargetingPatchNotes : undefined;
