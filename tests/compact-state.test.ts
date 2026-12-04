import test from 'node:test';
import assert from 'node:assert/strict';
import {compactState, requestNames, shortImpact} from '../src/compact-state.js';
import type {CompiledRequest} from '../src/types.js';

// r25-compact-prepare: the answer's before_state is compact; nothing the approver needs to judge the change is hidden.
const plan = (body: unknown, query: Record<string, unknown> = {}, path = '/v1/things/9'): CompiledRequest =>
  ({gateway: 'x_native_action', action: 'a', method: 'PATCH', path, query, body, headers: {}}) as CompiledRequest;
const dayparting = 'x'.repeat(4000);
const state = [
  {
    account: {id: 'acc1', name: 'Account', currency: 'USD', timezone: 'UTC', big: dayparting},
    campaign: {id: 'c1', name: 'Camp', status: 'ACTIVE', daily_budget_micro: '5000000', labels: ['a', 'b']},
    targets: [
      {
        adgroup: {
          id: 'g1',
          name: 'Group',
          status: 'PAUSED',
          dayparting: '01'.repeat(168),
          pixel_blob: dayparting,
          targeting: {geo: ['US'], interests: dayparting},
          pacing: 'STANDARD',
          optimization_goal: 'CLICK',
        },
      },
    ],
  },
];
const json = (v: unknown) => JSON.stringify(v);

test('a changed field keeps its before value, and every target and parent keeps its id, name and status', () => {
  const shown = compactState(plan([{op: 'replace', path: '/optimization_goal', value: 'REACH'}]), state);
  const text = json(shown);
  assert.match(text, /"optimization_goal":"CLICK"/, 'the before value of the changed field');
  for (const id of ['acc1', 'c1', 'g1']) assert.match(text, new RegExp(id));
  for (const name of ['Account', 'Camp', 'Group', 'ACTIVE', 'PAUSED']) assert.match(text, new RegExp(name));
  assert.match(text, /5000000/, 'a budget is always shown');
  assert.doesNotMatch(text, /xxxx/, 'what the request does not touch is left out');
  assert.doesNotMatch(text, /interests/);
  assert.match(text, /"timezone":"UTC"/, 'the account time zone is needed to read a start or end time');
  assert.match(text, /"pacing":"STANDARD"/, 'pacing is a delivery setting');
  assert.match(text, /"dayparting":"0101/, 'a schedule is always shown');
  assert.match(text, /omitted_fields/);
  assert.ok(json(shown).length < json(state).length / 5);
});

test('a field named by an object body, an update mask or a restated value keeps its whole value', () => {
  assert.match(json(compactState(plan({pacing: 'FAST'}), state)), /"pacing":"STANDARD"/);
  assert.match(json(compactState(plan({}, {updateMask: 'targeting.geo'}), state)), /"geo":\["US"\]/);
  assert.match(json(compactState(plan({pixel_blob: 'y'}), state)), /xxxx/, 'a restated field shows its read value');
  assert.ok(requestNames(plan({a: {bB_c: 1}})).has('bbc'), 'names ignore case and separators');
});

test('compacting never changes the state it was given', () => {
  const before = json(state);
  compactState(plan({pacing: 'FAST'}), state);
  assert.equal(json(state), before);
});

test('an impact that names a creative or can serve is returned whole', () => {
  const long = 'Edits change every ad that uses the creative.';
  const impact = {provider: 'p', effect: long, recovery: 'Do this.', affected_creative_ids: ['1']};
  assert.deepEqual(shortImpact(plan({}, {}, '/v1/ads/1'), impact, false), impact);
  assert.deepEqual(shortImpact(plan({creatives: [{id: '1'}]}), {provider: 'p', effect: long}, false), {
    provider: 'p',
    effect: long,
  });
  const serving = {provider: 'p', may_affect_serving: true, effect: long, recovery: 'Do this.'};
  assert.deepEqual(shortImpact(plan({}), serving, false), serving);
  assert.deepEqual(shortImpact(plan({}), impact, true), impact, 'a confirmed creative edit keeps its impact');
});

test('an impact of a request that touches no creative loses its reference text, and never what this change does', () => {
  const impact = {
    provider: 'p',
    effect: 'The whole record is replaced. Every field it leaves out is restated.',
    note: 'Applies within about 24 hours.',
    limits: 'Up to 25 records.',
    recovery: 'Read it again.',
    source: 'https://example.invalid/doc',
    restated_unchanged: [{id: '1', fields: {a: 1}}],
    known_behaviour: {note: 'kept whole. Even this.'},
  };
  const short = shortImpact(plan({status: 'PAUSED'}), impact, false)!;
  assert.equal(short.effect, impact.effect, 'the effect is never cut');
  assert.equal(short.note, impact.note);
  for (const gone of ['recovery', 'source']) assert.equal(short[gone], undefined, gone);
  assert.equal(short.limits, impact.limits, 'limits can hold facts about the change: kept');
  assert.deepEqual(short.restated_unchanged, impact.restated_unchanged);
  assert.deepEqual(short.known_behaviour, impact.known_behaviour);
  assert.match(String(short.detail), /recovery, source.*full/);
  assert.equal(shortImpact(plan({}), undefined, false), undefined);
});

// The review of 2026-12-04 (S3-1, S3-6, S4-1, S4-3): money, schedule, time zone and parent links the first rule missed.
test('money, schedule, time zone and parent links of other providers stay when the request names none of them', () => {
  const held = [
    {
      id: 'g1',
      campaign: 'customers/1/campaigns/2',
      campaignGroup: 'urn:li:sponsoredCampaignGroup:3',
      unitCost: {amount: '5.00', currencyCode: 'USD'},
      targetCpaMicros: '3000000',
      targetRoas: 2.5,
      pacing: {dailyMaxMicros: '100'},
      dayparting,
      timeZone: 'UTC',
      costType: 'CPC',
      keywords: ['a', 'b'],
      note: 'x'.repeat(50),
    },
  ];
  const text = json(compactState(plan({name: 'New'}), held));
  for (const kept of [
    'customers/1/campaigns/2',
    'sponsoredCampaignGroup:3',
    '5.00',
    '3000000',
    '2.5',
    'dailyMaxMicros',
    'UTC',
    dayparting,
  ])
    assert.ok(text.includes(kept), kept);
  assert.doesNotMatch(text, /"keywords"|"note"/, 'a list and a note the request does not touch are left out');
});

test('a landing page or tracking link stays, with its parameters, whatever the request names', () => {
  const held = [
    {
      id: 'a',
      landing_page_url: 'https://shop.example/p?utm_source=amcp&aff=AFF1',
      trackingLinks: ['https://t.example/x'],
      blob: 'drop me',
    },
  ];
  const text = json(compactState(plan({name: 'New'}), held));
  assert.ok(text.includes('p?utm_source=amcp&aff=AFF1'));
  assert.ok(text.includes('https://t.example/x'));
  assert.doesNotMatch(text, /drop me/);
});

test('a status key with a word on either side (configured_status, effective_status, statusReason) stays', () => {
  const held = [
    {id: 'a', configured_status: 'PAUSED', effectiveStatus: 'ACTIVE', status_reason: 'x', other: 'drop me'},
  ];
  const text = json(compactState(plan({name: 'New'}), held));
  for (const kept of ['PAUSED', 'ACTIVE', '"x"']) assert.ok(text.includes(kept), kept);
  assert.doesNotMatch(text, /drop me/);
});

test('a list that loses items says how many, and a primitive list is kept or dropped whole whatever its length', () => {
  const rows = Array.from({length: 150}, (_, i) => 'v' + i);
  const shown = compactState(plan({}), [{items: [{id: 'a', junk: 1}, {junk: 2}, {junk: 3}], rows}]) as any[];
  assert.deepEqual(shown[0].items, [{id: 'a', omitted_fields: 1}, {omitted_items: 2}]);
  assert.equal(shown[0].rows, undefined, 'a long list the request does not name is dropped like a short one');
  assert.equal(shown[0].omitted_fields, 1);
  assert.equal(compactState(plan({rows: []}), [{rows}]).length, 1);
  assert.deepEqual((compactState(plan({rows: []}), [{rows}]) as any[])[0].rows, rows);
});

test('the request names a field by its path or a long update mask too', () => {
  assert.ok(requestNames(plan({}, {}, '/v1/adaccounts/1/adsquads/9/targeting')).has('targeting'));
  assert.ok(requestNames(plan({}, {updateMask: 'a,'.repeat(300) + 'lastfield'})).has('lastfield'));
});
