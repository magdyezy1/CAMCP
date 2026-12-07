import assert from 'node:assert/strict';
import test from 'node:test';
import {assertRefused} from './helpers/assert-refused.mjs';
import {MirrorError, errorRemedy} from '../dist/src/errors.js';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {validateMetaAdSetPromotedObject} from '../dist/src/meta-contracts.js';
import {metaTargetingAsSent} from '../dist/src/meta-targeting-readback.js';
import {metaAdSetTracking} from '../dist/src/meta-tracking-gaps.js';
import {differing, normalize} from '../dist/src/verification-reads.js';

// r25-meta-build-frictions (owner's live build, 2026-12-07). Basic targeting page: cities carry key, radius, distance_unit; location_types defaults to
// ["home","recent"]. Flexible targeting page: flexible_spec groups are ANDed, a group's items ORed. All IDs here are synthetic.
const adSetPlan = body => ({
  gateway: 'meta_native_action',
  method: 'POST',
  path: '/v26.0/act_1000/adsets',
  action: 'meta_adset_create',
  query: {},
  body,
});

/** The verification of an ad set create, read back as `readTargeting`: the paths that differ. */
function verifyAgainst(sentTargeting, readTargeting) {
  const hooks = providerHooks('meta_native_action').review;
  const plan = adSetPlan({name: 'Set', targeting: sentTargeting});
  const [item] = hooks.verification(
    plan,
    {data: {id: '555'}},
    (path, query) => ({...plan, path, query, method: 'GET'}),
    () => [],
  );
  const actual = hooks.observed(item.read, {id: '555', name: 'Set', targeting: readTargeting});
  return differing(normalize(item.expected, hooks.volatile), normalize(actual, hooks.volatile));
}
const sent = {
  geo_locations: {
    cities: [
      {key: '2430536', radius: 17, distance_unit: 'kilometer'},
      {key: '2430537', radius: 20, distance_unit: 'kilometer'},
    ],
    location_types: ['home', 'recent'],
  },
  interests: [
    {id: '6003139266461', name: 'Movies'},
    {id: '6003107902433', name: 'Music'},
  ],
};
const enriched = {
  geo_locations: {
    cities: [
      {
        key: '2430537',
        name: 'Beta',
        region: 'Region B',
        region_id: 9,
        country: 'EG',
        radius: 20,
        distance_unit: 'kilometer',
      },
      {
        key: '2430536',
        name: 'Alpha',
        region: 'Region A',
        region_id: 8,
        country: 'EG',
        radius: 17,
        distance_unit: 'kilometer',
      },
    ],
    location_types: ['recent', 'home'],
  },
  interests: [
    {id: '6003107902433', name: 'Music and more'},
    {id: '6003139266461', name: 'Movies'},
  ],
};

test('targeting that comes back enriched and reordered, as the pages document, verifies', () => {
  assert.deepEqual(verifyAgainst(sent, enriched), []);
});

test('a city key, radius or distance unit Meta did not keep is still a difference', () => {
  for (const edit of [
    c => (c[0].key = '9999999'),
    c => (c[0].radius = 25),
    c => (c[0].distance_unit = 'mile'),
    c => c.pop(),
  ]) {
    const read = structuredClone(enriched);
    edit(read.geo_locations.cities);
    assert.deepEqual(verifyAgainst(sent, read), ['/targeting/geo_locations/cities'], String(edit));
  }
});

test('an interest Meta did not keep or changed is still a difference; a changed name alone is not', () => {
  const dropped = structuredClone(enriched);
  dropped.interests.pop();
  assert.deepEqual(verifyAgainst(sent, dropped), ['/targeting/interests']);
  const other = structuredClone(enriched);
  other.interests[0].id = '1';
  assert.deepEqual(verifyAgainst(sent, other), ['/targeting/interests']);
});

test('interests moved into flexible_spec stay a difference: the pages do not document that move', () => {
  const moved = {geo_locations: enriched.geo_locations, flexible_spec: [{interests: enriched.interests}]};
  assert.deepEqual(verifyAgainst(sent, moved), ['/targeting/interests']);
});

test('flexible_spec compares by id, groups and items as sets', () => {
  const flex = {flexible_spec: [{interests: [{id: '1'}, {id: '2'}]}, {behaviors: [{id: '3'}]}]};
  const read = {
    flexible_spec: [
      {behaviors: [{id: '3', name: 'B'}]},
      {
        interests: [
          {id: '2', name: 'Two'},
          {id: '1', name: 'One'},
        ],
      },
    ],
  };
  assert.deepEqual(verifyAgainst(flex, read), []);
  const wrong = structuredClone(read);
  wrong.flexible_spec[0].behaviors[0].id = '4';
  assert.deepEqual(verifyAgainst(flex, wrong), ['/targeting/flexible_spec']);
});

test('location_types: the documented default is the same as its absence, and only that', () => {
  const defaulted = {geo_locations: {countries: ['EG', 'SA'], location_types: ['home', 'recent']}};
  const read = {geo_locations: {countries: ['SA', 'EG']}};
  assert.deepEqual(verifyAgainst(defaulted, read), []);
  // ['home'] alone is not the default: a read that leaves it out did not keep it.
  assert.deepEqual(verifyAgainst({geo_locations: {location_types: ['home']}}, {geo_locations: {}}), [
    '/targeting/geo_locations/location_types',
  ]);
  // A different list is a difference.
  assert.deepEqual(
    verifyAgainst({geo_locations: {location_types: ['home', 'recent']}}, {geo_locations: {location_types: ['home']}}),
    ['/targeting/geo_locations/location_types'],
  );
});

// The lead's live read of Meta v26.0 (2026-12-07), with neutral IDs: four cities sent in one order and read sorted by key with country, name, region and
// region_id added; location_types ["home","recent"] read as ["frequently_in","home","recent"] (also on a countries-only ad set); a flexible_spec of ids
// only read with a name added; a promoted_object read with smart_pse_enabled added.
test('the live-observed read-back verifies: sorted enriched cities, frequently_in, named flexible_spec ids', () => {
  const ids = Array.from({length: 35}, (_, i) => String(1000 + i));
  const liveSent = {
    geo_locations: {
      cities: ['204', '203', '202', '201'].map(key => ({key, radius: 40, distance_unit: 'kilometer'})),
      location_types: ['home', 'recent'],
    },
    flexible_spec: [{interests: ids.map(id => ({id})), behaviors: [{id: '9000'}]}],
  };
  const liveRead = {
    geo_locations: {
      cities: ['201', '202', '203', '204'].map(key => ({
        key,
        radius: 40,
        distance_unit: 'kilometer',
        country: 'XX',
        name: 'N' + key,
        region: 'R',
        region_id: 7,
      })),
      location_types: ['frequently_in', 'home', 'recent'],
    },
    flexible_spec: [
      {interests: ids.map(id => ({id, name: 'Interest ' + id})), behaviors: [{id: '9000', name: 'Behavior'}]},
    ],
  };
  assert.deepEqual(verifyAgainst(liveSent, liveRead), []);
  // The same targeting sent as a JSON string is compared as the object it holds.
  assert.deepEqual(verifyAgainst(JSON.stringify(liveSent), liveRead), []);
  // A countries-only ad set shows the same addition.
  assert.deepEqual(
    verifyAgainst(
      {geo_locations: {countries: ['XX'], location_types: ['home', 'recent']}},
      {geo_locations: {countries: ['XX'], location_types: ['frequently_in', 'home', 'recent']}},
    ),
    [],
  );
  // Only that pair: ["home"] sent with three read, or a different extra value, stays a difference.
  for (const [types, read] of [
    [['home'], ['frequently_in', 'home', 'recent']],
    [
      ['home', 'recent'],
      ['home', 'recent', 'travel_in'],
    ],
    [
      ['home', 'recent'],
      ['frequently_in', 'home'],
    ],
  ])
    assert.deepEqual(
      verifyAgainst({geo_locations: {location_types: types}}, {geo_locations: {location_types: read}}),
      ['/targeting/geo_locations/location_types'],
      JSON.stringify([types, read]),
    );
});

test('a promoted_object read with a key that was never sent still verifies; a changed sent key does not', () => {
  const hooks = providerHooks('meta_native_action').review;
  const plan = adSetPlan({name: 'Set', promoted_object: {pixel_id: '1', custom_event_type: 'PURCHASE'}});
  const [item] = hooks.verification(
    plan,
    {data: {id: '555'}},
    (path, query) => ({...plan, path, query, method: 'GET'}),
    () => [],
  );
  const check = promoted =>
    differing(
      normalize(item.expected, hooks.volatile),
      normalize(hooks.observed(item.read, {id: '555', name: 'Set', promoted_object: promoted}), hooks.volatile),
    );
  assert.deepEqual(check({pixel_id: '1', custom_event_type: 'PURCHASE', smart_pse_enabled: false}), []);
  assert.deepEqual(check({pixel_id: '1', custom_event_type: 'LEAD', smart_pse_enabled: false}), [
    '/promoted_object/custom_event_type',
  ]);
});

test('metaTargetingAsSent leaves a read that is not an object alone', () => {
  assert.equal(metaTargetingAsSent(sent, null), null);
  assert.deepEqual(metaTargetingAsSent(sent, {age_min: 18}), {age_min: 18});
});

// Refusal (b): Meta's error subcode 1885014.
const planWith = fields => adSetPlan({name: 'Set', ...fields});
test('a LANDING_PAGE_VIEWS ad set with a pixel_id alone is refused locally, with the fix', () => {
  for (const promoted of [{pixel_id: '123'}, JSON.stringify({pixel_id: '123'}), {pixel_id: '123', page_id: ''}]) {
    assert.throws(
      () =>
        validateMetaAdSetPromotedObject(planWith({optimization_goal: 'LANDING_PAGE_VIEWS', promoted_object: promoted})),
      e => {
        assertRefused(e, 'META_PROMOTED_OBJECT_INVALID');
        assert.match(e.details.next_action, /Leave promoted_object out/);
        assert.match(e.details.next_action, /tracking_specs/);
        return true;
      },
    );
  }
  const update = {
    ...planWith({optimization_goal: 'LANDING_PAGE_VIEWS', promoted_object: {pixel_id: '1'}}),
    action: 'meta_ad_set_id_update',
    path: '/v26.0/777',
  };
  assert.throws(
    () => validateMetaAdSetPromotedObject(update),
    e => assertRefused(e, 'META_PROMOTED_OBJECT_INVALID'),
  );
});

test('combinations the docs allow prepare: promoted_object with an event, none at all, other goals, product_set_id on an ad set', () => {
  for (const fields of [
    {optimization_goal: 'LANDING_PAGE_VIEWS'},
    {optimization_goal: 'LANDING_PAGE_VIEWS', promoted_object: {pixel_id: '1', custom_event_type: 'PURCHASE'}},
    {optimization_goal: 'OFFSITE_CONVERSIONS', promoted_object: {pixel_id: '1', custom_event_type: 'PURCHASE'}},
    {optimization_goal: 'LINK_CLICKS', promoted_object: {pixel_id: '1'}},
    {optimization_goal: 'OFFSITE_CONVERSIONS', promoted_object: {product_set_id: '42'}},
  ])
    assert.doesNotThrow(() => validateMetaAdSetPromotedObject(planWith(fields)), JSON.stringify(fields));
  // A read is never checked.
  assert.doesNotThrow(() =>
    validateMetaAdSetPromotedObject({
      ...planWith({optimization_goal: 'LANDING_PAGE_VIEWS', promoted_object: {pixel_id: '1'}}),
      method: 'GET',
    }),
  );
});

test('the Meta adapter runs the check before anything is sent', () => {
  const {checks} = providerHooks('meta_native_action');
  assert.throws(
    () => checks.request(planWith({optimization_goal: 'LANDING_PAGE_VIEWS', promoted_object: {pixel_id: '1'}})),
    e => assertRefused(e, 'META_PROMOTED_OBJECT_INVALID'),
  );
});

// Refusals (a) and (b) when Meta answers them (the subcodes the local check does not reach).
test('Meta answering 3858846 or 1885014 gets the fix as its remedy', () => {
  const answer = (subcode, code = 'UPSTREAM_ERROR') =>
    errorRemedy(
      new MirrorError(code, 'Meta refused.', {
        layer: 'request',
        provider_subcode: subcode,
        upstream: {error: {code: 100, error_subcode: subcode, error_user_msg: 'Explained by Meta.'}},
        provider_message: 'Explained by Meta.',
      }),
    ).action;
  assert.match(answer(3858846), /product_set_id.*ad’s creative/);
  assert.match(answer(1885014), /Leave promoted_object out.*tracking_specs/);
  assert.match(
    errorRemedy(new MirrorError('META_PROMOTED_OBJECT_INVALID', 'x', {})).action,
    /Nothing was sent.*tracking_specs/,
  );
});

// LinkedIn: a campaign's targetingCriteria is compared as the saved audiences are (groups ANDed, facet values ORed: no order).
function linkedinVerify(sentCriteria, readCriteria) {
  const hooks = providerHooks('linkedin_native_action').review;
  const plan = {
    gateway: 'linkedin_native_action',
    method: 'POST',
    path: '/rest/adAccounts/1/adCampaigns/9',
    action: 'linkedin_ad_campaign_update',
    query: {},
    headers: {},
    body: {patch: {$set: {targetingCriteria: sentCriteria}}},
  };
  const [item] = hooks.verification(plan, {status: 204, headers: {}}, (path, query) => ({
    ...plan,
    path,
    query,
    method: 'GET',
  }));
  const actual = hooks.observed(item.read, {id: 9, targetingCriteria: readCriteria});
  return differing(normalize(item.expected, hooks.volatile), normalize(actual, hooks.volatile));
}
const facet = 'urn:li:adTargetingFacet:';
const liSent = {
  include: {
    and: [
      {or: {[facet + 'locations']: ['urn:li:geo:2', 'urn:li:geo:1']}},
      {or: {[facet + 'genders']: ['urn:li:gender:FEMALE']}},
    ],
  },
};
test('LinkedIn: reordered groups and facet values verify; a value LinkedIn did not keep still differs', () => {
  const reordered = {
    include: {
      and: [
        {or: {[facet + 'genders']: ['urn:li:gender:FEMALE']}},
        {or: {[facet + 'locations']: ['urn:li:geo:1', 'urn:li:geo:2']}},
      ],
    },
  };
  assert.deepEqual(linkedinVerify(liSent, reordered), []);
  const dropped = structuredClone(reordered);
  dropped.include.and[1].or[facet + 'locations'].pop();
  assert.deepEqual(linkedinVerify(liSent, dropped), ['/targeting_criteria/include/and']);
});

// AMCP's own suggestion: the tracking-gap field for a traffic goal is read, never proposed as a pixel-only promoted_object on a
// LANDING_PAGE_VIEWS ad set (a traffic ad set without one is judged by its ads' tracking_specs, src/meta-tracking-gaps.ts).
test('a traffic ad set with no pixel in promoted_object is not asked for one', () => {
  const t = metaAdSetTracking('traffic', undefined);
  assert.equal(t.held, false);
});
