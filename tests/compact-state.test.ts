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
          dayparting,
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
  assert.doesNotMatch(text, /interests|pacing|timezone/);
  assert.match(text, /omitted_fields/);
  assert.ok(json(shown).length < json(state).length / 5);
});

test('a field named by an object body, an update mask or a restated value keeps its whole value', () => {
  assert.match(json(compactState(plan({pacing: 'FAST'}), state)), /"pacing":"STANDARD"/);
  assert.match(json(compactState(plan({}, {updateMask: 'targeting.geo'}), state)), /"geo":\["US"\]/);
  assert.match(json(compactState(plan({dayparting}), state)), /xxxx/, 'a restated field shows its read value');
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
  for (const gone of ['limits', 'recovery', 'source']) assert.equal(short[gone], undefined, gone);
  assert.deepEqual(short.restated_unchanged, impact.restated_unchanged);
  assert.deepEqual(short.known_behaviour, impact.known_behaviour);
  assert.match(String(short.detail), /limits, recovery, source.*full/);
  assert.equal(shortImpact(plan({}), undefined, false), undefined);
});
