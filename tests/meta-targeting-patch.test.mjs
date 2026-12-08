import assert from 'node:assert/strict';
import test from 'node:test';
import {Registry} from '../dist/src/catalog.js';
import {Compiler} from '../dist/src/compiler.js';
import {applyExecutionRisk} from '../dist/src/execution-risk.js';
import {Introspection} from '../dist/src/introspection.js';
import {
  mergeMetaTargetingPatch,
  metaTargetingPatchImpact,
  metaTargetingPatchKeys,
  metaTargetingPatchNotes,
  validateMetaTargetingPatch,
} from '../dist/src/meta-targeting-patch.js';
import {metaTimesAsSent} from '../dist/src/meta-targeting-readback.js';
import {authorizeExecution} from '../dist/src/preflight.js';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {MirrorService} from '../dist/src/service.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {Store} from '../dist/src/store.js';
import {NativeTransport} from '../dist/src/transport.js';
import {differing, normalize} from '../dist/src/verification-reads.js';
import {assertWriteShape} from '../dist/src/write-shape.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * R2.5 M9 (MT12, owner Q25): payload.targeting_patch of a Meta ad set update. Meta replaces an ad set's whole targeting on an update, so a
 * patch ({set, unset, add, remove} on fixed keys) is merged at prepare onto the targeting the review itself read, checked as a whole, and
 * frozen as the full merged targeting with a diff; a concurrent edit is STATE_CHANGED; it stays a delivery edit (spend_change_confirmed);
 * and the read-back compares placement lists as sets and start_time and end_time as instants. Key rules: Meta's basic targeting page (read
 * 2026-12-08) and flexible targeting page (read 2026-12-07). Every ID here is synthetic.
 */
const gateway = 'meta_native_action',
  registry = new Registry(),
  tenantId = 'meta-targeting-patch',
  actor = {tenantId, userId: 'operator', role: 'operator'},
  owner = {...actor, userId: 'owner', role: 'admin'},
  login = '11111111-1111-4111-8111-111111111111',
  account = '123',
  adSetId = '555',
  code = 'INVALID_META_TARGETING_PATCH';

/** The compiled ad set update the provider's hooks see: a POST to the ad set's own node. */
const updatePlan = (body, over = {}) => ({
  gateway,
  accountId: account,
  action: 'meta_ad_set_id_update',
  method: 'POST',
  path: '/v26.0/' + adSetId,
  query: {},
  headers: {},
  body,
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  evidence: 'synthetic',
  warnings: [],
  ...over,
});
/**
 * An ad set's targeting as the review's state holds it: keys sorted, and the placement, gender, locale and country lists sorted by their text
 * (src/review-state-core.ts `unorderedFields`), so story comes before stream.
 */
const targeting = () => ({
  age_max: 45,
  age_min: 25,
  audience_network_positions: ['classic'],
  custom_audiences: [
    {id: '111', name: 'Visitors'},
    {id: '222', name: 'Buyers'},
  ],
  device_platforms: ['desktop'],
  excluded_custom_audiences: [{id: '333', name: 'Customers'}],
  facebook_positions: ['feed', 'story'],
  flexible_spec: [
    {
      interests: [
        {id: '6003', name: 'Movies'},
        {id: '6004', name: 'Music'},
      ],
    },
  ],
  genders: [2],
  geo_locations: {countries: ['DE', 'FR'], location_types: ['home', 'recent']},
  instagram_positions: ['story', 'stream'],
  locales: [6, 9],
  messenger_positions: ['messenger_home'],
  publisher_platforms: ['facebook', 'instagram'],
});
const idOf = item => String(item !== null && typeof item === 'object' ? item.id : item);
const shown = list => list.map(item => (item !== null && typeof item === 'object' ? String(item.id) : item));
/** Where a patch key lives in a targeting. */
const at = (t, key) =>
  key === 'geo_locations.countries'
    ? t.geo_locations?.countries
    : key === 'interests'
      ? t.flexible_spec?.[0]?.interests
      : t[key];
/** A copy of the targeting with one patch key set to `value` (undefined takes the key out, and an emptied interests group with it). */
function put(t, key, value) {
  const out = structuredClone(t);
  if (key === 'geo_locations.countries') {
    if (value === undefined) delete out.geo_locations.countries;
    else out.geo_locations = {...out.geo_locations, countries: value};
  } else if (key === 'interests') {
    if (value === undefined) delete out.flexible_spec;
    else out.flexible_spec = [{interests: value}];
  } else if (value === undefined) delete out[key];
  else out[key] = value;
  return out;
}
const sameValue = (a, b) => String(a) === String(b);
/** The diff entry of a list key: the list before, after, and the members that differ. */
function listEntry(before, after, extra = {}) {
  const was = shown(before),
    now = shown(after),
    added = now.filter(v => !was.some(w => sameValue(w, v))),
    removed = was.filter(w => !now.some(v => sameValue(v, w)));
  return {before: was, after: now, added, removed, changed: added.length > 0 || removed.length > 0, ...extra};
}

// ---- The merge: each operation on each key ----------------------------------------------------------------------------------------

const lists = [
  {key: 'publisher_platforms', held: 'facebook', fresh: 'messenger'},
  {key: 'facebook_positions', held: 'feed', fresh: 'video_feeds'},
  {key: 'instagram_positions', held: 'stream', fresh: 'reels'},
  {key: 'audience_network_positions', held: 'classic', fresh: 'rewarded_video'},
  {key: 'messenger_positions', held: 'messenger_home', fresh: 'sponsored_messages'},
  {key: 'device_platforms', held: 'desktop', fresh: 'mobile'},
  {key: 'geo_locations.countries', held: 'DE', fresh: 'IT'},
  {key: 'genders', held: 2, fresh: 1},
  {key: 'locales', held: 6, fresh: 24},
  {key: 'custom_audiences', held: '111', fresh: '444', ids: true},
  {key: 'excluded_custom_audiences', held: '333', fresh: '555', ids: true},
  {key: 'interests', held: '6003', fresh: '6005', ids: true},
];
for (const row of lists)
  test('every operation on ' + row.key + ' is merged, listed in the diff, and leaves the read targeting alone', () => {
    const start = targeting(),
      have = at(start, row.key),
      fresh = row.ids ? {id: row.fresh} : row.fresh,
      held = have.find(item => idOf(item) === String(row.held)),
      rest = have.filter(item => idOf(item) !== String(row.held)),
      bare = put(start, row.key, undefined),
      sendable = list => (row.ids ? list.map(item => item.id) : [...list]),
      cases = [
        {name: 'add a new value', from: start, patch: {add: {[row.key]: [row.fresh]}}, list: [...have, fresh]},
        {
          name: 'add a value already there',
          from: start,
          patch: {add: {[row.key]: [row.held]}},
          list: have,
          extra: {no_op: {add: [row.held]}},
        },
        {
          name: 'add one new and one already there',
          from: start,
          patch: {add: {[row.key]: [row.held, row.fresh]}},
          list: [...have, fresh],
          extra: {no_op: {add: [row.held]}},
        },
        {name: 'remove a value', from: start, patch: {remove: {[row.key]: [row.held]}}, list: rest},
        {
          name: 'remove a value that is not there',
          from: start,
          patch: {remove: {[row.key]: [row.fresh]}},
          list: have,
          extra: {no_op: {remove: [row.fresh]}},
        },
        {name: 'set the list', from: start, patch: {set: {[row.key]: [row.fresh]}}, list: [fresh]},
        {
          name: 'set a list that keeps one value',
          from: start,
          patch: {set: {[row.key]: [row.held, row.fresh]}},
          list: [held, fresh],
        },
        {
          name: 'set the same members in another order',
          from: start,
          patch: {set: {[row.key]: sendable(have).reverse()}},
          list: have,
          extra: {no_op: {set: true}},
        },
        {name: 'unset', from: start, patch: {unset: [row.key]}, list: []},
        {
          name: 'unset what is not there',
          from: bare,
          patch: {unset: [row.key]},
          list: [],
          extra: {no_op: {unset: true}},
        },
        {
          name: 'remove from what is not there',
          from: bare,
          patch: {remove: {[row.key]: [row.fresh]}},
          list: [],
          extra: {no_op: {remove: [row.fresh]}},
        },
        {name: 'add to what is not there', from: bare, patch: {add: {[row.key]: [row.fresh]}}, list: [fresh]},
        {name: 'set what is not there', from: bare, patch: {set: {[row.key]: [row.fresh]}}, list: [fresh]},
      ];
    for (const {name, from, patch, list, extra} of cases) {
      const snapshot = structuredClone(from),
        {merged, diff, changed} = mergeMetaTargetingPatch(from, patch),
        entry = listEntry(at(from, row.key) ?? [], list, extra);
      assert.deepEqual(merged, put(from, row.key, list.length ? list : undefined), name);
      assert.deepEqual(diff, {[row.key]: entry}, name);
      assert.deepEqual(changed, entry.changed ? [row.key] : [], name);
      assert.deepEqual(from, snapshot, name + ': the targeting that was read is not changed');
    }
  });

for (const key of ['age_min', 'age_max'])
  test('every operation on ' + key + ' is merged and listed in the diff', () => {
    const start = targeting(),
      now = start[key],
      other = key === 'age_min' ? 30 : 50,
      bare = put(start, key, undefined),
      cases = [
        {name: 'set another number', from: start, patch: {set: {[key]: other}}, to: other, entry: {changed: true}},
        {
          name: 'set the number it has',
          from: start,
          patch: {set: {[key]: now}},
          to: now,
          entry: {changed: false, no_op: {set: true}},
        },
        {name: 'unset', from: start, patch: {unset: [key]}, to: undefined, entry: {changed: true}},
        {
          name: 'unset what is not there',
          from: bare,
          patch: {unset: [key]},
          to: undefined,
          entry: {changed: false, no_op: {unset: true}},
        },
        {name: 'set when there is none', from: bare, patch: {set: {[key]: other}}, to: other, entry: {changed: true}},
      ];
    for (const {name, from, patch, to, entry} of cases) {
      const {merged, diff, changed} = mergeMetaTargetingPatch(from, patch);
      assert.deepEqual(merged, put(from, key, to), name);
      assert.deepEqual(diff, {[key]: {before: from[key] ?? null, after: to ?? null, ...entry}}, name);
      assert.deepEqual(changed, entry.changed ? [key] : [], name);
    }
  });

test('one patch of every kind: the merged targeting, and a diff of the keys the patch names and no others', () => {
  const start = targeting(),
    snapshot = structuredClone(start),
    {merged, diff, changed} = mergeMetaTargetingPatch(start, {
      set: {age_min: 21},
      unset: ['age_max'],
      add: {instagram_positions: ['reels', 'story'], custom_audiences: ['444'], facebook_positions: ['video_feeds']},
      remove: {
        publisher_platforms: ['facebook'],
        facebook_positions: ['story'],
        messenger_positions: ['sponsored_messages'],
      },
    });
  assert.deepEqual(merged, {
    age_min: 21,
    audience_network_positions: ['classic'],
    custom_audiences: [{id: '111', name: 'Visitors'}, {id: '222', name: 'Buyers'}, {id: '444'}],
    device_platforms: ['desktop'],
    excluded_custom_audiences: [{id: '333', name: 'Customers'}],
    facebook_positions: ['feed', 'video_feeds'],
    flexible_spec: [
      {
        interests: [
          {id: '6003', name: 'Movies'},
          {id: '6004', name: 'Music'},
        ],
      },
    ],
    genders: [2],
    geo_locations: {countries: ['DE', 'FR'], location_types: ['home', 'recent']},
    instagram_positions: ['story', 'stream', 'reels'],
    locales: [6, 9],
    messenger_positions: ['messenger_home'],
    publisher_platforms: ['instagram'],
  });
  assert.deepEqual(diff, {
    publisher_platforms: {
      before: ['facebook', 'instagram'],
      after: ['instagram'],
      added: [],
      removed: ['facebook'],
      changed: true,
    },
    facebook_positions: {
      before: ['feed', 'story'],
      after: ['feed', 'video_feeds'],
      added: ['video_feeds'],
      removed: ['story'],
      changed: true,
    },
    instagram_positions: {
      before: ['story', 'stream'],
      after: ['story', 'stream', 'reels'],
      added: ['reels'],
      removed: [],
      changed: true,
      no_op: {add: ['story']},
    },
    messenger_positions: {
      before: ['messenger_home'],
      after: ['messenger_home'],
      added: [],
      removed: [],
      changed: false,
      no_op: {remove: ['sponsored_messages']},
    },
    age_min: {before: 25, after: 21, changed: true},
    age_max: {before: 45, after: null, changed: true},
    custom_audiences: {
      before: ['111', '222'],
      after: ['111', '222', '444'],
      added: ['444'],
      removed: [],
      changed: true,
    },
  });
  assert.deepEqual(changed, [
    'publisher_platforms',
    'facebook_positions',
    'instagram_positions',
    'age_min',
    'age_max',
    'custom_audiences',
  ]);
  assert.deepEqual(start, snapshot);
});

test('a patch whose every change is already so returns the targeting as it was, as a copy', () => {
  const start = targeting(),
    {merged, diff, changed} = mergeMetaTargetingPatch(start, {
      set: {age_min: 25},
      add: {facebook_positions: ['feed']},
      remove: {publisher_platforms: ['messenger']},
    });
  assert.deepEqual(merged, start);
  assert.notEqual(merged, start);
  assert.deepEqual(changed, []);
  assert.deepEqual(diff.age_min.no_op, {set: true});
  assert.deepEqual(diff.facebook_positions.no_op, {add: ['feed']});
  assert.deepEqual(diff.publisher_platforms.no_op, {remove: ['messenger']});
});

test('values named twice in one patch count once, and a key the patch does not name is never read', () => {
  const {merged} = mergeMetaTargetingPatch(targeting(), {
    add: {publisher_platforms: ['messenger', 'messenger'], custom_audiences: ['444', '444']},
    remove: {facebook_positions: ['story', 'story']},
  });
  assert.deepEqual(merged.publisher_platforms, ['facebook', 'instagram', 'messenger']);
  assert.deepEqual(merged.custom_audiences, [{id: '111', name: 'Visitors'}, {id: '222', name: 'Buyers'}, {id: '444'}]);
  assert.deepEqual(merged.facebook_positions, ['feed']);
  // Two flexible_spec groups are no obstacle to a patch that does not name the interests.
  const two = {age_min: 25, flexible_spec: [{interests: [{id: '1'}]}, {behaviors: [{id: '2'}]}]};
  assert.deepEqual(mergeMetaTargetingPatch(two, {set: {age_min: 30}}).merged, {...two, age_min: 30});
});

test('geo_locations keeps its other members when only the countries change', () => {
  const start = {
    geo_locations: {cities: [{key: '2430536', radius: 17, distance_unit: 'kilometer'}], countries: ['DE']},
  };
  assert.deepEqual(mergeMetaTargetingPatch(start, {add: {'geo_locations.countries': ['FR']}}).merged, {
    geo_locations: {cities: [{key: '2430536', radius: 17, distance_unit: 'kilometer'}], countries: ['DE', 'FR']},
  });
  assert.deepEqual(mergeMetaTargetingPatch(start, {unset: ['geo_locations.countries']}).merged, {
    geo_locations: {cities: [{key: '2430536', radius: 17, distance_unit: 'kilometer'}]},
  });
});

test('interests live in the ad set’s one flexible_spec group: beside other detailed targeting, in a new group, or refused', () => {
  const behaviors = {id: '1', name: 'Behavior'},
    beside = {flexible_spec: [{behaviors: [behaviors], interests: [{id: '6003', name: 'Movies'}]}]};
  // Taking the interests out leaves the group and what else it holds.
  assert.deepEqual(mergeMetaTargetingPatch(beside, {unset: ['interests']}).merged, {
    flexible_spec: [{behaviors: [behaviors]}],
  });
  // A group that has none yet gets them.
  assert.deepEqual(
    mergeMetaTargetingPatch({flexible_spec: [{behaviors: [behaviors]}]}, {add: {interests: ['6003']}}).merged,
    {flexible_spec: [{behaviors: [behaviors], interests: [{id: '6003'}]}]},
  );
  // An ad set with no flexible_spec gets one group; taking out interests it never had changes nothing.
  assert.deepEqual(mergeMetaTargetingPatch({geo_locations: {countries: ['DE']}}, {add: {interests: ['6003']}}).merged, {
    geo_locations: {countries: ['DE']},
    flexible_spec: [{interests: [{id: '6003'}]}],
  });
  assert.deepEqual(
    mergeMetaTargetingPatch({geo_locations: {countries: ['DE']}}, {unset: ['interests']}).diff.interests.no_op,
    {unset: true},
  );
  // Two groups are ANDed: which one the interests join is the user's choice, not a patch's.
  const two = {flexible_spec: [{interests: [{id: '1'}]}, {behaviors: [{id: '2'}]}]};
  for (const patch of [{add: {interests: ['3']}}, {remove: {interests: ['1']}}, {unset: ['interests']}])
    assert.throws(
      () => mergeMetaTargetingPatch(two, patch),
      e => {
        assertRefused(e, code, {message: /2 flexible_spec groups/});
        assert.equal(e.details.field, 'targeting_patch.interests');
        assert.equal(e.details.flexible_spec_groups, 2);
        return true;
      },
      JSON.stringify(patch),
    );
  // Interests at the top level of targeting are another shape: Meta reads them in a group, and a patch does not guess.
  assert.throws(
    () => mergeMetaTargetingPatch({interests: [{id: '1'}]}, {add: {interests: ['3']}}),
    e => {
      assertRefused(e, code, {message: /top level of targeting/});
      assert.equal(e.details.flexible_spec_groups, 0);
      return true;
    },
  );
  assert.deepEqual(mergeMetaTargetingPatch({interests: [{id: '1'}]}, {set: {age_min: 30}}).merged, {
    interests: [{id: '1'}],
    age_min: 30,
  });
});

// ---- The shape of a patch, judged before any read ----------------------------------------------------------------------------------

/** `plan` carrying `patch` is refused with the field and a message that matches. */
function refuses(patch, field, message, plan = updatePlan({targeting_patch: patch}), label = JSON.stringify(patch)) {
  assert.throws(
    () => validateMetaTargetingPatch(plan),
    e => {
      assertRefused(e, code, {message});
      assert.equal(e.details.field, field, label);
      return true;
    },
    label,
  );
}
const keyMessage = /is not a key a targeting patch changes\. Allowed: publisher_platforms, facebook_positions/;
test('a patch that breaks one rule is refused with the field and the rule', () => {
  const table = [
    [{set: {budget: 5}}, 'targeting_patch.set.budget', keyMessage],
    [{unset: ['placements']}, 'targeting_patch.unset[0]', keyMessage],
    [{add: {geo_locations: ['DE']}}, 'targeting_patch.add.geo_locations', keyMessage],
    [{remove: {flexible_spec: ['1']}}, 'targeting_patch.remove.flexible_spec', keyMessage],
    // A name every object inherits is no key: it is refused as unknown, never read as a rule of the table.
    [{set: {constructor: 1}}, 'targeting_patch.set.constructor', keyMessage],
    [{unset: ['toString']}, 'targeting_patch.unset[0]', keyMessage],
    [JSON.parse('{"add": {"__proto__": ["x"]}}'), 'targeting_patch.add.__proto__', keyMessage],
    [{replace: {age_min: 20}}, 'targeting_patch', /takes set, unset, add and remove, not replace/],
    [{}, 'targeting_patch', /names no change/],
    [{set: {}}, 'targeting_patch', /names no change/],
    [{unset: []}, 'targeting_patch', /names no change/],
    [{set: {age_min: 20}, add: 'genders'}, 'targeting_patch.add', /add is an object of key and value/],
    [{set: [['age_min', 21]]}, 'targeting_patch.set', /set is an object of key and value/],
    [{set: {age_min: 20}, unset: 'age_max'}, 'targeting_patch.unset', /unset is a list of keys/],
    [{add: {age_min: [20]}}, 'targeting_patch.add.age_min', /age_min is one number: use set or unset/],
    [{remove: {age_max: [20]}}, 'targeting_patch.remove.age_max', /age_max is one number: use set or unset/],
    [{set: {age_min: 12}}, 'targeting_patch.set.age_min', /age_min is a whole number from 13 to 65/],
    [{set: {age_max: 66}}, 'targeting_patch.set.age_max', /age_max is a whole number from 13 to 65/],
    [{set: {age_min: 21.5}}, 'targeting_patch.set.age_min', /whole number/],
    [{set: {age_min: '21'}}, 'targeting_patch.set.age_min', /whole number/],
    [{set: {age_min: [21]}}, 'targeting_patch.set.age_min', /whole number/],
    [{set: {genders: [3]}}, 'targeting_patch.set.genders', /genders holds 3, which it does not take/],
    [{set: {locales: ['6']}}, 'targeting_patch.set.locales', /locales holds "6", which it does not take/],
    [
      {add: {'geo_locations.countries': ['de']}},
      'targeting_patch.add.geo_locations.countries',
      /geo_locations\.countries holds "de", which it does not take: two-letter uppercase country codes/,
    ],
    [{add: {custom_audiences: ['abc']}}, 'targeting_patch.add.custom_audiences', /holds "abc"/],
    [{add: {interests: [6003]}}, 'targeting_patch.add.interests', /holds 6003, which it does not take: IDs/],
    [
      {add: {excluded_custom_audiences: [{id: '1'}]}},
      'targeting_patch.add.excluded_custom_audiences',
      /holds \{"id":"1"\}/,
    ],
    [{add: {publisher_platforms: ['Facebook']}}, 'targeting_patch.add.publisher_platforms', /holds "Facebook"/],
    [{add: {publisher_platforms: []}}, 'targeting_patch.add.publisher_platforms', /takes a non-empty list/],
    [{add: {publisher_platforms: 'facebook'}}, 'targeting_patch.add.publisher_platforms', /takes a non-empty list/],
    [{set: {facebook_positions: []}}, 'targeting_patch.set.facebook_positions', /to clear the key, unset it/],
    [{set: {age_min: 20}, unset: ['age_min']}, 'targeting_patch', /age_min is named in set and unset/],
    [{set: {genders: [1]}, add: {genders: [2]}}, 'targeting_patch', /genders is named in set and add/],
    [
      {add: {facebook_positions: ['feed']}, remove: {facebook_positions: ['feed']}},
      'targeting_patch',
      /facebook_positions adds and removes feed: name each value once/,
    ],
  ];
  for (const [patch, field, message] of table) refuses(patch, field, message);
});

test('an unknown key lists the keys a patch may change', () => {
  assert.throws(
    () => validateMetaTargetingPatch(updatePlan({targeting_patch: {set: {budget: 5}}})),
    e => {
      assertRefused(e, code);
      assert.deepEqual(e.details.allowed, [...metaTargetingPatchKeys]);
      return true;
    },
  );
});

test('patches the keys allow are accepted, add and remove may share one key with different values', () => {
  for (const patch of [
    {set: {age_min: 21, genders: [1]}},
    {set: {age_min: 13, age_max: 65}},
    {unset: ['age_max', 'interests']},
    {add: {facebook_positions: ['video_feeds']}, remove: {facebook_positions: ['story']}},
    {add: {custom_audiences: ['444']}, remove: {excluded_custom_audiences: ['333']}},
    {set: {'geo_locations.countries': ['DE', 'FR']}, unset: ['locales']},
  ])
    assert.doesNotThrow(() => validateMetaTargetingPatch(updatePlan({targeting_patch: patch})), JSON.stringify(patch));
});

test('the broken rules of one patch are all listed in one refusal', () => {
  const plan = updatePlan({
    targeting: {age_min: 20},
    targeting_patch: {set: {budget: 1, age_min: 5}, add: {genders: []}, unset: ['nope']},
  });
  assert.throws(
    () => validateMetaTargetingPatch(plan),
    e => {
      assertRefused(e, code);
      assert.equal(e.details.violations_count, 5);
      assert.deepEqual(
        e.details.violations.map(v => v.field),
        [
          'targeting',
          'targeting_patch.set.budget',
          'targeting_patch.set.age_min',
          'targeting_patch.add.genders',
          'targeting_patch.unset[0]',
        ],
      );
      assert.equal(e.details.field, 'targeting');
      assert.match(e.message, /Send targeting or targeting_patch, not both/);
      return true;
    },
  );
});

test('targeting and targeting_patch together are refused: one replaces the whole, the other changes parts', () => {
  refuses(
    {set: {age_min: 22}},
    'targeting',
    /Send targeting or targeting_patch, not both/,
    updatePlan({targeting: {age_min: 21}, targeting_patch: {set: {age_min: 22}}}),
  );
});

test('only an ad set update may carry a patch', () => {
  const patch = {set: {age_min: 21}},
    from = (over, body = {targeting_patch: patch}) => updatePlan(body, over);
  for (const [label, plan] of [
    [
      'an ad set create',
      from(
        {action: 'meta_ad_account_id_adsets_create', path: '/v26.0/act_123/adsets'},
        {name: 'S', targeting_patch: patch},
      ),
    ],
    ['a campaign update', from({action: 'meta_campaign_id_update', path: '/v26.0/777'})],
    ['an ad update', from({action: 'meta_ad_id_update', path: '/v26.0/888'})],
    ['a read', from({method: 'GET'})],
    ['a path that names no ad set', from({path: '/v26.0/act_123'})],
  ])
    refuses(patch, 'targeting_patch', /changes the targeting of an existing ad set/, plan, label);
  // Nothing to judge without a patch, whatever else the body holds.
  for (const body of [undefined, null, [], {name: 'x'}, {targeting: {age_min: 20}}])
    assert.doesNotThrow(() => validateMetaTargetingPatch(updatePlan(body)), JSON.stringify(body));
});

test('the keys are one list, the notes name each, and the example in the notes is a patch that passes', () => {
  assert.deepEqual(
    [...metaTargetingPatchKeys],
    [
      'publisher_platforms',
      'facebook_positions',
      'instagram_positions',
      'audience_network_positions',
      'messenger_positions',
      'device_platforms',
      'geo_locations.countries',
      'age_min',
      'age_max',
      'genders',
      'locales',
      'custom_audiences',
      'excluded_custom_audiences',
      'interests',
    ],
  );
  for (const key of metaTargetingPatchKeys) assert.ok(metaTargetingPatchNotes.join(' ').includes(key), key);
  const line = metaTargetingPatchNotes.find(note => note.startsWith('Example: ')),
    example = JSON.parse(line.slice('Example: '.length));
  assert.doesNotThrow(() => validateMetaTargetingPatch(updatePlan(example)));
  const merged = mergeMetaTargetingPatch(targeting(), example.targeting_patch).merged;
  assert.equal(merged.age_min, 21);
  assert.deepEqual(merged.instagram_positions, ['story', 'stream', 'reels']);
  assert.deepEqual(merged.publisher_platforms, ['facebook', 'instagram']);
});

// ---- The impact: merge onto the read, check the result, replace the patch in the request -----------------------------------------

const state = (t = targeting(), over = {}) => [
  {id: adSetId, name: 'Spring set', status: 'ACTIVE', targeting: t, ...over},
];
const planOf = (patch, extra = {}) => updatePlan({targeting_patch: patch, ...extra});

test('the impact merges the patch onto the read, replaces it in the request and says what changed', () => {
  const plan = planOf(
      {set: {age_min: 21}, add: {instagram_positions: ['reels']}},
      {end_time: '2026-12-31T23:59:00+0400'},
    ),
    impact = metaTargetingPatchImpact(plan, state());
  const merged = {...targeting(), age_min: 21, instagram_positions: ['story', 'stream', 'reels']};
  // The request that is fingerprinted and frozen holds the whole targeting, the other fields as they were, and no patch.
  assert.deepEqual(plan.body, {end_time: '2026-12-31T23:59:00+0400', targeting: merged});
  assert.equal(impact.provider, 'meta');
  assert.equal(impact.scope, 'ad_set_targeting');
  assert.equal(impact.operation, 'update');
  assert.deepEqual(impact.target, {id: adSetId, name: 'Spring set'});
  assert.deepEqual(impact.changed_keys, ['instagram_positions', 'age_min']);
  assert.deepEqual(Object.keys(impact.targeting_diff).sort(), ['age_min', 'instagram_positions']);
  assert.equal(impact.may_affect_serving, true);
  assert.match(impact.effect, /Changes the targeting of the ad set: instagram_positions, age_min/);
  assert.match(impact.effect, /spend_change_confirmed/);
  assert.match(impact.effect, /STATE_CHANGED/);
  // At execute the request is already whole: the same call answers nothing and changes nothing.
  const frozen = structuredClone(plan.body);
  assert.equal(metaTargetingPatchImpact(plan, state()), undefined);
  assert.deepEqual(plan.body, frozen);
});

test('a patch whose changes are all already so says so in the impact', () => {
  const plan = planOf({add: {facebook_positions: ['feed']}}),
    impact = metaTargetingPatchImpact(plan, state());
  assert.deepEqual(impact.changed_keys, []);
  assert.match(impact.effect, /Every change of the patch is already true of the ad set/);
  assert.deepEqual(plan.body, {targeting: targeting()});
  assert.deepEqual(impact.targeting_diff.facebook_positions.no_op, {add: ['feed']});
});

test('a request without a patch is none of the impact’s business', () => {
  for (const body of [{targeting: {age_min: 20}}, {name: 'x'}, undefined]) {
    const plan = updatePlan(body);
    assert.equal(metaTargetingPatchImpact(plan, state()), undefined);
    assert.deepEqual(plan.body, body);
  }
});

test('a merged targeting v26 refuses, or with age_min above age_max, is refused whole, and the plan stays as it was', () => {
  const refusedFor = [
    ['the Instagram Explore Feed placement', {add: {instagram_positions: ['explore']}}, 'META_PLACEMENT_UNAVAILABLE'],
    [
      'the Instagram Explore Feed by set',
      {set: {instagram_positions: ['stream', 'explore']}},
      'META_PLACEMENT_UNAVAILABLE',
    ],
    ['the Messenger Stories placement', {add: {messenger_positions: ['story']}}, 'META_PLACEMENT_UNAVAILABLE'],
    ['age_min above the age_max it has', {set: {age_min: 50}}, code],
    ['age_max below the age_min it has', {set: {age_max: 20}}, code],
  ];
  for (const [label, patch, expected] of refusedFor) {
    const plan = planOf(patch),
      snapshot = structuredClone(plan.body);
    assert.throws(
      () => metaTargetingPatchImpact(plan, state()),
      e => assertRefused(e, expected),
      label,
    );
    assert.deepEqual(
      plan.body,
      snapshot,
      label + ': the patch is still the plan’s body, so nothing goes out half merged',
    );
  }
  // The age rule is the merged targeting’s: a patch that moves both ends together is fine, and one that leaves one end unset too.
  assert.doesNotThrow(() => metaTargetingPatchImpact(planOf({set: {age_min: 50, age_max: 60}}), state()));
  assert.doesNotThrow(() => metaTargetingPatchImpact(planOf({set: {age_min: 50}, unset: ['age_max']}), state()));
});

test('several broken rules of the merged targeting are listed in one refusal, each with its own code', () => {
  const plan = planOf({set: {age_min: 50}, add: {instagram_positions: ['explore']}});
  assert.throws(
    () => metaTargetingPatchImpact(plan, state()),
    e => {
      assertRefused(e, code);
      assert.equal(e.details.violations_count, 2);
      assert.deepEqual(
        e.details.violations.map(v => [v.field, v.code]),
        [
          ['targeting.age_min', code],
          ['targeting.instagram_positions', 'META_PLACEMENT_UNAVAILABLE'],
        ],
      );
      return true;
    },
  );
});

test('a read that did not return the ad set’s targeting refuses: a patch never goes out unmerged', () => {
  for (const rows of [
    [],
    state(targeting(), {id: '999'}),
    [{id: adSetId, name: 'No targeting', status: 'ACTIVE'}],
    state(null),
    state([]),
    state('{"age_min":20}'),
  ]) {
    const plan = planOf({set: {age_min: 21}}),
      snapshot = structuredClone(plan.body);
    assert.throws(
      () => metaTargetingPatchImpact(plan, rows),
      e => {
        assertRefused(e, 'INCOMPLETE_STATE', {status: 502});
        assert.equal(e.details.ad_set_id, adSetId);
        return true;
      },
      JSON.stringify(rows),
    );
    assert.deepEqual(plan.body, snapshot);
  }
});

test('a patch that is not well formed is refused by the impact too, before it merges', () => {
  const plan = planOf({set: {budget: 1}});
  assert.throws(
    () => metaTargetingPatchImpact(plan, state()),
    e => assertRefused(e, code),
  );
});

// ---- The provider's hooks ---------------------------------------------------------------------------------------------------------

test('the Meta adapter runs the shape check first, never sends a raw patch to Meta’s validation, and reads the targeting', () => {
  const {checks, validation, writes} = providerHooks(gateway);
  assert.throws(
    () => checks.request(planOf({set: {budget: 1}})),
    e => assertRefused(e, code),
  );
  assert.doesNotThrow(() => checks.request(planOf({set: {age_min: 21}})));
  // The validate-only request of a plan step has no read to merge onto: its refusal says how to validate a patch.
  const unmerged = validation.refusal(planOf({set: {age_min: 21}}));
  assertRefused(unmerged, code);
  assert.equal(unmerged.details.field, 'targeting_patch');
  assert.match(unmerged.message, /provider_check true/);
  assert.equal(validation.refusal(updatePlan({targeting: {age_min: 21}})), undefined);
  // Meta’s own refusal of an execution option still comes first.
  assert.equal(
    validation.refusal(updatePlan({name: 'N', execution_options: ['validate_only']}))?.details.field,
    'execution_options',
  );
  // The review reads `targeting` for a patch, so the state hash that guards it covers the targeting, and never asks for the patch.
  const read = (path, query = {}) => ({path, query});
  assert.deepEqual(writes.snapshots(planOf({set: {age_min: 21}}, {end_time: '2026-12-31T23:59:00+0400'}), read), [
    {path: '/v26.0/' + adSetId, query: {fields: 'id,name,status,targeting,end_time'}},
  ]);
  assert.deepEqual(writes.snapshots(updatePlan({name: 'N'}), read), [
    {path: '/v26.0/' + adSetId, query: {fields: 'id,name,status'}},
  ]);
});

// ---- A delivery edit: spend_change_confirmed, as targeting itself asks ------------------------------------------------------------

const compiler = new Compiler(registry),
  policy = {allowWrites: true, maxBudgetChange: 0, requireBeforeState: true},
  compile = payload =>
    applyExecutionRisk(
      compiler.compile(
        gateway,
        {action: 'meta_ad_set_id_update', params: {ad_set_id: '1234'}, payload, dry_run: true},
        {mode: 'strict', flags: {}},
      ),
    );
function refusal(plan, input = {}) {
  try {
    assertWriteShape(plan);
    authorizeExecution(actor, plan, {dry_run: false, confirmed: true, idempotency_key: 'k', ...input}, policy, true);
    return undefined;
  } catch (e) {
    return e;
  }
}
test('a patch is a delivery edit: it asks for spend_change_confirmed before any read, a rename beside it does not', () => {
  for (const payload of [
    {targeting_patch: {set: {age_min: 21}}},
    {targeting_patch: {unset: ['interests']}, name: 'Renamed'},
  ]) {
    const plan = compile(payload),
      e = refusal(plan);
    assertRefused(e, 'SPEND_CONFIRMATION_REQUIRED');
    assert.deepEqual(e.details.fields, ['targeting_patch']);
    assert.equal(refusal(plan, {spend_change_confirmed: true}), undefined);
  }
  assert.equal(refusal(compile({name: 'Renamed'})), undefined);
  // The merged request asks the same: its targeting is the edit.
  const merged = compile({targeting: {age_min: 21}});
  assert.deepEqual(refusal(merged).details.fields, ['targeting']);
  // Both together never reach the spending rule: the shape check is first.
  assertRefused(refusal(compile({targeting: {age_min: 21}, targeting_patch: {set: {age_min: 22}}})), code);
});

// ---- The read-back: sets, instants, everything else exact -----------------------------------------------------------------------

/** The verification of an ad set update that sent `sent`, read back as `read`: the paths that differ. */
function verifyBody(sent, read) {
  const hooks = providerHooks(gateway).review,
    plan = updatePlan(sent),
    [item] = hooks.verification(
      plan,
      {data: {success: true}},
      (path, query) => ({...plan, path, query, method: 'GET'}),
      () => [],
    );
  const actual = hooks.observed(item.read, {id: adSetId, ...read});
  return differing(normalize(item.expected, hooks.volatile), normalize(actual, hooks.volatile));
}
const instants = [
  // [sent, read, the same time]
  ['2026-12-31T23:59:00+0400', '2026-12-31T23:59:00+0400', true],
  ['2026-12-31T23:59:00+0400', '2026-12-31T19:59:00+0000', true],
  ['2026-12-31T23:59:00+0400', '2026-12-31T19:59:00Z', true],
  ['2026-12-31T23:59:00+0400', '2026-12-31T19:59:00+00:00', true],
  ['2026-12-31T23:59:00+0400', '2026-12-31T19:59:00.000Z', true],
  ['2026-12-31T23:59:00+04:00', '2026-12-31T23:59:00+0400', true],
  ['2026-12-31 23:59:00+0400', '2026-12-31T19:59:00Z', true],
  ['2026-12-31T23:59+0400', '2026-12-31T19:59:00Z', true],
  ['2026-12-31T23:59:00+0400', '2026-12-31T19:59:01Z', false],
  ['2026-12-31T23:59:00+0400', '2026-12-31T19:59:00.001Z', false],
  ['2026-12-31T23:59:00+0400', '2026-12-31T23:59:00+0000', false],
  ['2026-12-31T23:59:00+0400', 'Dec 31 2026 19:59', false],
  ['2026-12-31T23:59:00+0400', '', false],
  // A date the calendar does not have names no moment: the text is compared as it is.
  ['2026-02-30T10:00:00Z', '2026-03-02T10:00:00Z', false],
  ['2026-04-31T10:00:00Z', '2026-05-01T10:00:00Z', false],
  ['2026-13-01T10:00:00Z', '2027-01-01T10:00:00Z', false],
  ['2026-12-00T10:00:00Z', '2026-11-30T10:00:00Z', false],
  ['2028-02-29T10:00:00Z', '2028-02-29T14:00:00+0400', true],
  ['2026-12-31T25:00:00Z', '2027-01-01T01:00:00Z', false],
  ['tomorrow', 'tomorrow', true],
  ['tomorrow', 'today', false],
  // shortcut: a Unix timestamp is compared as text, until a read-back shows Meta answering with one.
  ['1798747140', '2026-12-31T19:59:00Z', false],
];
test('start_time and end_time read back as instants: another offset is the same time, another moment is not', () => {
  for (const field of ['start_time', 'end_time'])
    for (const [sent, read, same] of instants)
      assert.deepEqual(
        verifyBody({[field]: sent}, {[field]: read}),
        same ? [] : ['/' + field],
        field + ': ' + sent + ' read as ' + read,
      );
  // Both together are judged each by itself; a read that leaves the time out does not verify.
  const both = {start_time: '2026-12-01T10:00:00+0200', end_time: '2026-12-31T23:59:00+0400'};
  assert.deepEqual(verifyBody(both, {start_time: '2026-12-01T08:00:00Z', end_time: '2026-12-31T19:59:00Z'}), []);
  assert.deepEqual(verifyBody(both, {start_time: '2026-12-01T08:00:00Z', end_time: '2026-12-31T19:59:01Z'}), [
    '/end_time',
  ]);
  assert.deepEqual(verifyBody(both, {start_time: '2026-12-01T08:00:00Z'}), ['/end_time']);
  assert.deepEqual(verifyBody({end_time: '2026-12-31T23:59:00+0400'}, {}), ['/end_time']);
  // Other fields are exact as ever.
  assert.deepEqual(verifyBody({name: 'Set'}, {name: 'Set'}), []);
  assert.deepEqual(verifyBody({name: 'Set'}, {name: 'Other'}), ['/name']);
});

test('metaTimesAsSent replaces a read time by the one sent only when both name the same instant', () => {
  const sent = {end_time: '2026-12-31T23:59:00+0400', start_time: 'tomorrow'};
  assert.deepEqual(metaTimesAsSent(sent, {end_time: '2026-12-31T19:59:00Z', start_time: 'tomorrow', name: 'x'}), {
    end_time: '2026-12-31T23:59:00+0400',
    start_time: 'tomorrow',
    name: 'x',
  });
  assert.deepEqual(metaTimesAsSent(sent, {end_time: '2026-12-31T19:59:01Z'}), {end_time: '2026-12-31T19:59:01Z'});
  assert.deepEqual(metaTimesAsSent({}, {end_time: 'a'}), {end_time: 'a'});
});

const members = {
  publisher_platforms: ['facebook', 'instagram', 'messenger'],
  facebook_positions: ['feed', 'story', 'video_feeds'],
  instagram_positions: ['reels', 'stream', 'story'],
  audience_network_positions: ['classic', 'rewarded_video'],
  messenger_positions: ['messenger_home', 'sponsored_messages'],
  device_platforms: ['desktop', 'mobile'],
  genders: [1, 2],
  locales: [6, 9, 24],
};
test('placement, device, gender and locale lists read back as sets: another order is the same, another member is not', () => {
  for (const [key, sent] of Object.entries(members)) {
    const other = typeof sent[0] === 'number' ? 77 : 'other',
      path = '/targeting/' + key,
      check = read => verifyBody({targeting: {[key]: sent}}, {targeting: {[key]: read}});
    assert.deepEqual(check(sent), [], key + ': as sent');
    assert.deepEqual(check([...sent].reverse()), [], key + ': reordered');
    assert.deepEqual(check([sent.at(-1), ...sent.slice(0, -1)]), [], key + ': rotated');
    assert.deepEqual(check(sent.slice(1)), [path], key + ': a member fewer');
    assert.deepEqual(check([...sent, other]), [path], key + ': a member more');
    assert.deepEqual(check([...sent.slice(0, -1), other]), [path], key + ': a member different');
    assert.deepEqual(check([...sent, sent[0]]), [path], key + ': a member twice');
    assert.deepEqual(check([...sent.slice(0, -1), sent[0]]), [path], key + ': a member repeated for another');
    assert.deepEqual(check([sent.join('\n')]), [path], key + ': one member that holds the others');
    assert.deepEqual(check([]), [path], key + ': an empty list');
    assert.deepEqual(verifyBody({targeting: {[key]: sent}}, {targeting: {}}), [path], key + ': left out');
  }
  const countries = ['DE', 'FR', 'IT'],
    geo = read =>
      verifyBody({targeting: {geo_locations: {countries}}}, {targeting: {geo_locations: {countries: read}}});
  assert.deepEqual(geo(['IT', 'DE', 'FR']), []);
  assert.deepEqual(geo(['DE', 'FR']), ['/targeting/geo_locations/countries']);
  assert.deepEqual(geo(['DE', 'FR', 'ES']), ['/targeting/geo_locations/countries']);
});

test('a whole merged targeting reads back in Meta’s order and with names; one value it did not keep is the one difference', () => {
  const sent = mergeMetaTargetingPatch(targeting(), {
      set: {age_min: 21},
      add: {instagram_positions: ['reels'], custom_audiences: ['444'], genders: [1], locales: [24]},
      remove: {publisher_platforms: ['facebook']},
    }).merged,
    asMeta = value => {
      if (Array.isArray(value))
        return value.every(v => v === null || typeof v !== 'object') ? [...value].reverse() : value.map(asMeta);
      if (!value || typeof value !== 'object') return value;
      const out = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, asMeta(v)]));
      return out.id !== undefined && out.name === undefined ? {...out, name: 'Name ' + out.id} : out;
    };
  assert.deepEqual(verifyBody({targeting: sent}, {targeting: asMeta(sent)}), []);
  for (const [path, change] of [
    ['/targeting/age_min', t => (t.age_min = 22)],
    ['/targeting/age_max', t => (t.age_max = 44)],
    ['/targeting/instagram_positions', t => t.instagram_positions.pop()],
    ['/targeting/publisher_platforms', t => t.publisher_platforms.push('facebook')],
    ['/targeting/genders', t => (t.genders = [2])],
    ['/targeting/custom_audiences', t => t.custom_audiences.pop()],
    ['/targeting/excluded_custom_audiences', t => (t.excluded_custom_audiences[0].id = '999')],
  ]) {
    const read = asMeta(sent);
    change(read);
    assert.deepEqual(verifyBody({targeting: sent}, {targeting: read}), [path], path);
  }
});

// ---- The whole lifecycle, against a synthetic Graph API ---------------------------------------------------------------------------

/** What an ad set holds when the patch is prepared: an ACTIVE ad set with the (sorted) targeting the review will read. */
const stored = () => ({
  age_max: 45,
  age_min: 25,
  custom_audiences: [{id: '111', name: 'Visitors'}],
  facebook_positions: ['feed', 'story'],
  genders: [2],
  geo_locations: {countries: ['DE', 'FR'], location_types: ['home', 'recent']},
  instagram_positions: ['story', 'stream'],
  publisher_platforms: ['facebook', 'instagram'],
});
function ok(r) {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 900));
  return r;
}
/**
 * One synthetic Meta login, one ad set and a Graph API that keeps what is posted to it. `adSet` is what the API holds (a test may change it
 * between prepare and execute); `sent` the posts that applied something, `checks` the validate-only ones (which apply nothing), `reads` the
 * fields each node read asked for. `readBack` is Meta's own shape of the answer to a verification read (one that asks no name).
 */
function world(t, {targeting: held = stored(), extra = {}, askMode} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 91).toString('base64'));
  t.after(() => store.close());
  store.putConnection(
    owner,
    {
      id: login,
      tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic Meta',
      scopes: ['ads_management'],
    },
    {accessToken: 'synthetic'},
  );
  if (askMode) saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: askMode}});
  const f = {
    store,
    adSet: {id: adSetId, name: 'Ad set', status: 'ACTIVE', daily_budget: '5000', targeting: held, ...extra},
    requests: [],
    urls: [],
    reads: [],
    sent: [],
    checks: [],
    readBack: row => row,
  };
  let writes = 0;
  const gone = () =>
      Response.json({error: {message: 'Unsupported get request.', code: 100, error_subcode: 33}}, {status: 400}),
    fetcher = async (raw, init = {}) => {
      const url = new URL(String(raw)),
        method = init.method ?? 'GET',
        path = url.pathname;
      f.requests.push(method + ' ' + path);
      f.urls.push(String(raw));
      if (method === 'GET' && path === '/v26.0/act_' + account)
        return Response.json({
          id: 'act_' + account,
          account_id: account,
          account_status: 1,
          currency: 'USD',
          timezone_name: 'UTC',
          name: 'Account',
        });
      if (method === 'GET' && path === '/v26.0/act_' + account + '/adsets')
        return Response.json({data: [{id: adSetId}]});
      if (method === 'GET' && path === '/v26.0/' + adSetId) {
        const fields = (url.searchParams.get('fields') ?? 'name').split(','),
          row = fields.includes('name') ? f.adSet : f.readBack(f.adSet);
        f.reads.push(fields);
        return Response.json(
          Object.fromEntries(fields.filter(k => k === 'id' || row[k] !== undefined).map(k => [k, row[k]])),
        );
      }
      if (method === 'POST' && path === '/v26.0/' + adSetId) {
        const form = Object.fromEntries(new URLSearchParams(String(init.body ?? '')));
        if (String(form.execution_options).includes('validate_only')) {
          f.checks.push(form);
          return Response.json({success: true});
        }
        f.sent.push(form);
        for (const [k, v] of Object.entries(form)) f.adSet[k] = k === 'targeting' ? JSON.parse(v) : v;
        writes++;
        return Response.json({success: true});
      }
      if (method === 'GET' || method === 'POST') return gone();
      throw new Error('Unexpected synthetic Meta request ' + method + ' ' + path);
    };
  const service = new MirrorService(
    registry,
    store,
    new NativeTransport(fetcher, async () => {}, 30000, 8 * 1024 * 1024, 100000),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
  );
  const call = (tool, input, who = actor) => service.call(tool, input, who),
    args = payload => ({
      action: 'meta_ad_set_id_update',
      account_id: account,
      path_params: {ad_set_id: adSetId},
      payload,
    });
  return Object.assign(f, {
    service,
    call,
    writes: () => writes,
    /** The ad sets of the account, listed as an agent does first: the review acts on what the account listed. */
    list: async () =>
      ok(
        await call(gateway, {
          action: 'meta_adset_list',
          account_id: account,
          connection_id: login,
          query: {fields: 'id'},
        }),
      ),
    inspect: payload =>
      call('amcp_write', {action: 'inspect', gateway, connection_id: login, arguments: args(payload)}),
    prepare: (payload, extra = {}) =>
      call('amcp_write', {action: 'prepare', gateway, connection_id: login, ...extra, arguments: args(payload)}),
    execute: (review, extra = {}) =>
      call('amcp_write', {
        action: 'execute',
        review_id: review.data.review_id,
        idempotency_key: review.data.idempotency_key,
        confirmed: true,
        ...extra,
      }),
    verify: review => call('amcp_campaign', {action: 'verify', review_id: review.data.review_id}),
    validate: payload =>
      call(
        'amcp_campaign',
        {action: 'validate_provider', gateway, connection_id: login, arguments: args(payload)},
        owner,
      ),
  });
}
async function ready(t, options) {
  const f = world(t, options);
  await f.list();
  return f;
}
/** The patch of the lifecycle tests, and the targeting it makes of `stored()`. */
const patch = {
  set: {age_min: 21},
  unset: ['genders'],
  add: {instagram_positions: ['reels'], custom_audiences: ['444']},
  remove: {publisher_platforms: ['instagram']},
};
const mergedStored = {
  age_max: 45,
  age_min: 21,
  custom_audiences: [{id: '111', name: 'Visitors'}, {id: '444'}],
  facebook_positions: ['feed', 'story'],
  geo_locations: {countries: ['DE', 'FR'], location_types: ['home', 'recent']},
  instagram_positions: ['story', 'stream', 'reels'],
  publisher_platforms: ['facebook'],
};

test('prepare merges the patch onto the targeting it reads, freezes the whole merged targeting, shows the diff; execute sends it, never the patch', async t => {
  const f = await ready(t),
    review = ok(await f.prepare({targeting_patch: patch})),
    d = review.data;
  // What is frozen and shown as the request is the full merged targeting: no patch, nothing else.
  assert.deepEqual(d.request.body, {targeting: mergedStored});
  assert.ok(
    d.state_reads.some(r => r.method === 'GET' && r.path === '/v26.0/' + adSetId),
    JSON.stringify(d.state_reads),
  );
  // The review's own read asked for the targeting (so the state hash covers it), and no read asked for the patch.
  assert.ok(
    f.reads.some(fields => fields.includes('targeting')),
    JSON.stringify(f.reads),
  );
  assert.ok(f.reads.every(fields => !fields.includes('targeting_patch')));
  const impact = d.creative_impact;
  assert.equal(impact.scope, 'ad_set_targeting');
  assert.equal(impact.may_affect_serving, true);
  assert.deepEqual(impact.target, {id: adSetId, name: 'Ad set'});
  assert.deepEqual(impact.changed_keys, [
    'publisher_platforms',
    'instagram_positions',
    'age_min',
    'genders',
    'custom_audiences',
  ]);
  assert.deepEqual(impact.targeting_diff, {
    publisher_platforms: {
      before: ['facebook', 'instagram'],
      after: ['facebook'],
      added: [],
      removed: ['instagram'],
      changed: true,
    },
    instagram_positions: {
      before: ['story', 'stream'],
      after: ['story', 'stream', 'reels'],
      added: ['reels'],
      removed: [],
      changed: true,
    },
    age_min: {before: 25, after: 21, changed: true},
    genders: {before: [2], after: [], added: [], removed: [2], changed: true},
    custom_audiences: {before: ['111'], after: ['111', '444'], added: ['444'], removed: [], changed: true},
  });
  assert.equal(f.writes(), 0);
  ok(await f.execute(review, {spend_change_confirmed: true}));
  assert.equal(f.writes(), 1);
  assert.equal(f.sent[0].targeting_patch, undefined);
  assert.deepEqual(JSON.parse(f.sent[0].targeting), mergedStored);
  assert.ok(
    f.urls.every(url => !url.includes('targeting_patch')),
    'no request carried the patch',
  );
  assert.deepEqual(f.adSet.targeting, mergedStored);
  const verified = ok(await f.verify(review));
  assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data.checks));
});

test('a patch of no-ops prepares the targeting as it is, and the diff lists each no-op', async t => {
  const f = await ready(t),
    review = ok(
      await f.prepare({
        targeting_patch: {add: {facebook_positions: ['feed']}, remove: {publisher_platforms: ['messenger']}},
      }),
    ),
    impact = review.data.creative_impact;
  assert.deepEqual(review.data.request.body, {targeting: stored()});
  assert.deepEqual(impact.changed_keys, []);
  assert.deepEqual(impact.targeting_diff.facebook_positions.no_op, {add: ['feed']});
  assert.deepEqual(impact.targeting_diff.publisher_platforms.no_op, {remove: ['messenger']});
});

test('the targeting is merged from the review’s own read: lists Meta returns unsorted are frozen sorted, whatever the patch names', async t => {
  const f = await ready(t, {
      targeting: {...stored(), facebook_positions: ['story', 'feed'], publisher_platforms: ['instagram', 'facebook']},
    }),
    review = ok(await f.prepare({targeting_patch: {set: {age_min: 22}}}));
  assert.deepEqual(review.data.request.body, {targeting: {...stored(), age_min: 22}});
  ok(await f.execute(review, {spend_change_confirmed: true}));
  // What the ad set holds afterwards is what was frozen, and it reads back as the same targeting.
  assert.deepEqual(f.adSet.targeting, {...stored(), age_min: 22});
  assert.equal(ok(await f.verify(review)).data.status, 'verified');
});

test('an edit of the ad set’s targeting between prepare and execute is STATE_CHANGED: the state hash covers the targeting', async t => {
  const f = await ready(t),
    review = ok(await f.prepare({targeting_patch: patch}));
  // Someone else adds a country in the meantime; the merged targeting would have undone it.
  f.adSet.targeting.geo_locations.countries = ['DE', 'FR', 'IT'];
  const refused = await f.execute(review, {spend_change_confirmed: true});
  assertRefused(refused, 'STATE_CHANGED', {writes: () => f.writes()});
  assert.match(JSON.stringify(refused.error.details.changed_fields), /targeting/);
  assert.equal(refused.error.details.submission, 'not_sent');
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.adSet.targeting.geo_locations.countries, ['DE', 'FR', 'IT']);
  // The call it hands back prepares the same patch again, and the patch is merged onto the targeting as it is now: the other edit is kept.
  assert.deepEqual(refused.error.details.next_call.arguments.arguments.payload, {targeting_patch: patch});
  const again = ok(await f.prepare({targeting_patch: patch}));
  assert.deepEqual(again.data.request.body.targeting.geo_locations.countries, ['DE', 'FR', 'IT']);
  ok(await f.execute(again, {spend_change_confirmed: true}));
  assert.deepEqual(f.adSet.targeting.geo_locations.countries, ['DE', 'FR', 'IT']);
  assert.equal(f.writes(), 1);
});

test('a patch is a delivery edit: the review lists spend_change_confirmed with the targeting field, and execute refuses without it', async t => {
  const f = await ready(t, {askMode: 'spending'}),
    review = ok(await f.prepare({targeting_patch: {set: {age_min: 21}}})),
    need = review.data.execute_requirements,
    reason = need.reasons.find(r => r.flag === 'spend_change_confirmed');
  assert.equal(need.spend_change_confirmed, true, JSON.stringify(need));
  assert.deepEqual(reason?.fields, ['targeting']);
  assert.equal(review.data.creative_impact.may_affect_serving, true);
  assert.match(review.data.creative_impact.effect, /spend_change_confirmed/);
  assertRefused(await f.execute(review), 'SPEND_CONFIRMATION_REQUIRED', {writes: () => f.writes()});
  ok(await f.execute(review, {spend_change_confirmed: true}));
  assert.equal(f.writes(), 1);
  // Under the default ask_mode AMCP asks for no flag, and still names the spend and its field in the reasons.
  const never = await ready(t),
    plain = ok(await never.prepare({targeting_patch: {set: {age_min: 21}}}));
  assert.equal(plain.data.execute_requirements.spend_change_confirmed, false);
  assert.ok(
    plain.data.execute_requirements.reasons.some(r => r.effect === 'spend' && r.fields.includes('targeting')),
    JSON.stringify(plain.data.execute_requirements.reasons),
  );
});

test('a merged targeting v26 refuses is refused at prepare, and nothing is stored or sent', async t => {
  const f = await ready(t),
    before = f.requests.length;
  for (const [change, expected] of [
    [{add: {instagram_positions: ['explore']}}, 'META_PLACEMENT_UNAVAILABLE'],
    [{add: {messenger_positions: ['story']}}, 'META_PLACEMENT_UNAVAILABLE'],
    [{set: {age_min: 50}}, code],
  ])
    assertRefused(await f.prepare({targeting_patch: change}), expected, {writes: () => f.writes()});
  assert.deepEqual(
    f.requests.slice(before).filter(r => r.startsWith('POST')),
    [],
    'no write or validation was sent',
  );
  assert.equal(f.checks.length, 0);
});

test('a read without the ad set’s targeting refuses the prepare: INCOMPLETE_STATE, nothing sent', async t => {
  const f = await ready(t);
  delete f.adSet.targeting;
  const refused = await f.prepare({targeting_patch: {set: {age_min: 21}}});
  assertRefused(refused, 'INCOMPLETE_STATE', {writes: () => f.writes()});
  assert.equal(refused.error.details.ad_set_id, adSetId);
});

/** An inspect that finds the request contract-unsupported still answers: the refusal sits in data.error, and nothing was sent. */
function inspectRefusal(answer, expected) {
  ok(answer);
  assert.equal(answer.data.review_contract_supported, false, JSON.stringify(answer.data));
  assert.equal(answer.data.network_requests, 0);
  assertRefused({success: false, error: answer.data.error}, expected);
  return answer.data.error;
}
test('inspect judges the shape of a patch before any read, and a good patch sends nothing', async t => {
  const f = await ready(t),
    before = f.requests.length;
  assert.equal(
    inspectRefusal(await f.inspect({targeting_patch: {set: {budget: 1}}}), code).details.field,
    'targeting_patch.set.budget',
  );
  inspectRefusal(await f.inspect({targeting: {age_min: 21}, targeting_patch: {set: {age_min: 22}}}), code);
  const good = ok(await f.inspect({targeting_patch: patch}));
  assert.equal(good.data.review_contract_supported, true, JSON.stringify(good.data.error));
  assert.equal(f.requests.length, before, 'inspect sent no request');
  // Prepare refuses a broken patch before it reads or sends anything of the ad set.
  assertRefused(await f.prepare({targeting_patch: {add: {age_min: [30]}}}), code, {writes: () => f.writes()});
  assert.deepEqual(
    f.requests.slice(before).filter(r => r.startsWith('POST') || r.endsWith('/' + adSetId)),
    [],
    'prepare read and sent nothing of the ad set',
  );
});

test('provider_check validates the merged request, never the patch, and applies nothing', async t => {
  const f = await ready(t),
    review = ok(await f.prepare({targeting_patch: patch}, {provider_check: true}));
  assert.equal(review.data.provider_check.status, 'provider_validated', JSON.stringify(review.data.provider_check));
  assert.equal(f.checks.length, 1);
  assert.equal(f.checks[0].targeting_patch, undefined);
  assert.deepEqual(JSON.parse(f.checks[0].targeting), mergedStored);
  assert.equal(f.writes(), 0);
});

test('a plan step’s validate-only check has no read to merge onto: it refuses a patch, and validates the same request sent whole', async t => {
  const f = await ready(t),
    before = f.checks.length;
  assertRefused(await f.validate({targeting_patch: {set: {age_min: 21}}}), code, {message: /provider_check true/});
  assert.equal(f.checks.length, before, 'the patch was not sent to Meta');
  const whole = ok(await f.validate({targeting: {age_min: 21}}));
  assert.equal(whole.data.status, 'provider_validated');
  assert.equal(f.checks.length, before + 1);
});

test('the read-back verifies Meta’s own order and names, and an end_time as the same instant, and not a value Meta did not keep', async t => {
  const reordered = row => ({
    ...row,
    targeting: Object.fromEntries(
      Object.entries(row.targeting).map(([k, v]) => [
        k,
        Array.isArray(v) && v.every(x => typeof x !== 'object') ? [...v].reverse() : v,
      ]),
    ),
  });
  const named = row => ({
    ...row,
    targeting: {
      ...row.targeting,
      custom_audiences: row.targeting.custom_audiences?.map(a => ({name: 'Audience ' + a.id, ...a})),
    },
  });
  // The second case is a change Meta did not keep: the review added a platform and the read shows none of it.
  const kept = [
    ['Meta’s order, and names it adds', row => named(reordered(row)), 'verified', []],
    [
      'a platform it did not keep',
      row => ({...row, targeting: {...row.targeting, publisher_platforms: ['facebook']}}),
      undefined,
      ['/targeting/publisher_platforms'],
    ],
  ];
  const additions = {add: {publisher_platforms: ['messenger'], custom_audiences: ['444']}};
  for (const [label, readBack, status, changed] of kept) {
    const f = await ready(t),
      review = ok(await f.prepare({targeting_patch: additions}));
    f.readBack = readBack;
    ok(await f.execute(review, {spend_change_confirmed: true}));
    const verified = ok(await f.verify(review)).data;
    if (status) assert.equal(verified.status, status, label + ': ' + JSON.stringify(verified.checks));
    else {
      assert.notEqual(verified.status, 'verified', label);
      assert.deepEqual(verified.checks[0].changed_fields, changed, label);
    }
  }
  // An end_time sent with a patch, read back in another offset: the same instant verifies, a second later does not.
  for (const [read, status] of [
    ['2026-12-31T19:59:00+0000', 'verified'],
    ['2026-12-31T19:59:01+0000', undefined],
  ]) {
    const f = await ready(t),
      review = ok(await f.prepare({targeting_patch: {set: {age_min: 22}}, end_time: '2026-12-31T23:59:00+0400'}));
    assert.deepEqual(review.data.request.body, {
      end_time: '2026-12-31T23:59:00+0400',
      targeting: {...stored(), age_min: 22},
    });
    f.readBack = row => ({...row, end_time: read});
    ok(await f.execute(review, {spend_change_confirmed: true}));
    const verified = ok(await f.verify(review)).data;
    if (status) assert.equal(verified.status, status, read + ': ' + JSON.stringify(verified.checks));
    else {
      assert.notEqual(verified.status, 'verified', read);
      assert.deepEqual(verified.checks[0].changed_fields, ['/end_time'], read);
    }
  }
});

// ---- Where the patch is documented: help and notes, never tools/list -----------------------------------------------------------

test('amcp_write help and the ad set update’s notes describe the patch; tools/list says nothing of it', async t => {
  const f = world(t),
    help = ok(await f.call('amcp_write', {action: 'help', topic: 'prepare'})),
    through = ok(await f.call('amcp_tool_help', {gateway: 'amcp_write', operation: 'prepare'}));
  assert.equal(typeof help.data.targeting_patch, 'string');
  for (const word of [
    'targeting_patch',
    'targeting_diff',
    'spend_change_confirmed',
    'geo_locations.countries',
    'interests',
  ])
    assert.ok(help.data.targeting_patch.includes(word), word);
  assert.equal(through.data.targeting_patch, help.data.targeting_patch);
  assert.equal(typeof help.data.other_tool_shape, 'string', 'the line prepare’s help already said stays');
  assert.equal(ok(await f.call('amcp_write', {action: 'help', topic: 'inspect'})).data.targeting_patch, undefined);
  // DESCRIBE_ACTION and amcp_tool_help of the ad set update carry the notes, by the action and by its alias; no other action does.
  const introspection = new Introspection(registry);
  for (const name of ['meta_ad_set_id_update', 'meta_adset_update'])
    assert.deepEqual(
      introspection.describe(gateway, {target_action: name}).amcp_notes,
      [...metaTargetingPatchNotes],
      name,
    );
  for (const name of ['meta_campaign_id_update', 'meta_ad_id_update'])
    assert.equal(introspection.describe(gateway, {target_action: name}).amcp_notes, undefined, name);
  const operation = ok(await f.call('amcp_tool_help', {gateway, operation: 'meta_ad_set_id_update'}));
  assert.deepEqual(operation.data.amcp_notes, [...metaTargetingPatchNotes]);
  assert.equal(
    ok(await f.call('amcp_tool_help', {gateway, operation: 'meta_campaign_id_update'})).data.amcp_notes,
    undefined,
  );
  assert.equal(f.requests.length, 0, 'help reads nothing from Meta');
  assert.doesNotMatch(JSON.stringify(f.service.listTools()), /targeting_patch/);
});
