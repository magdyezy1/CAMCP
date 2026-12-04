import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewSummary} from '../dist/src/review-summary.js';
import {scrubPeople} from '../dist/src/personal-data.js';

// r25-compact-prepare, two live findings of 2026-12-04 (a TikTok ad group rename that restated 19 settings).
const dayparting = ('0'.repeat(48) + '1'.repeat(48)).repeat(3) + '1'.repeat(48); // 336 characters, as TikTok sends it
const settings = {
  budget: 50,
  bid_type: 'BID_TYPE_NO_BID',
  schedule_type: 'SCHEDULE_FROM_NOW',
  pacing: 'PACING_MODE_SMOOTH',
  placement_type: 'PLACEMENT_TYPE_AUTOMATIC',
  billing_event: 'CPC',
  optimization_goal: 'CLICK',
  dayparting,
};
const plan = body => ({
  gateway: 'tiktok_native_action',
  action: 'tiktok_adgroup_update',
  method: 'POST',
  path: '/v1.3/adgroup/update/',
  query: {},
  headers: {},
  accountId: '123',
  body: {advertiser_id: '123', adgroup_id: '900', ...body},
});
const state = [{adgroup_id: '900', adgroup_name: 'Old name', ...settings}];

test('the summary lists what changes first, and collapses what is only restated into one count', () => {
  const s = reviewSummary(plan({adgroup_name: 'New name', ...settings}), state);
  const text = String(s.text);
  assert.match(text, /adgroup_name Old name → New name/);
  assert.ok(text.indexOf('adgroup_name') < text.indexOf('kept unchanged'), text);
  assert.match(text, /and \d+ settings kept unchanged/);
  assert.doesNotMatch(text, /\(unchanged\)/, 'no restated setting is listed one by one');
  assert.equal(s.changes[0].field, 'adgroup_name', 'the changed row leads the list');
  assert.ok(s.changes.slice(1).every(r => r.field !== 'adgroup_name'));
});

test('with more rows than the summary holds, changes_total comes before changes and the change survives the cut', () => {
  const many = Object.fromEntries(Array.from({length: 15}, (_, i) => ['setting_' + i, 'v' + i])),
    held = [{adgroup_id: '900', adgroup_name: 'Old name', ...many}],
    s = reviewSummary(plan({...many, adgroup_name: 'Old name', setting_14: 'changed'}), held),
    keys = Object.keys(s);
  assert.ok(keys.indexOf('changes_total') >= 0 && keys.indexOf('changes_total') < keys.indexOf('changes'));
  assert.equal(s.changes[0].field, 'setting_14', 'the last of 17 rows is the only change, and it leads');
  assert.match(String(s.text), /setting_14 v14 → changed/);
});

// The review of 2026-12-04 (S2-1): the fold judged the clipped rows (79 characters), so a change past them was "kept unchanged".
test('a change past the 79th character of a long value is a change, named in the line and listed before the restated settings', () => {
  const old = '0'.repeat(336),
    next = old.slice(0, 200) + '1' + old.slice(201),
    held = [{adgroup_id: '900', adgroup_name: 'Old name', budget: 50, ...settings, dayparting: old}],
    s = reviewSummary(plan({...settings, budget: 60, dayparting: next}), held);
  const text = String(s.text);
  assert.match(text, /dayparting/, text);
  assert.doesNotMatch(text, /dayparting [^;]*\(unchanged\)/, 'a changed value is never said unchanged');
  const fields = s.changes.map(r => r.field);
  assert.ok(fields.indexOf('dayparting') >= 0 && fields.indexOf('dayparting') < 2, fields.join());
  assert.match(text, /and \d+ settings kept unchanged/);
  assert.equal(
    Number(/and (\d+) settings kept/.exec(text)[1]),
    Object.keys(settings).length - 2,
    'budget and dayparting are not in the count',
  );
});

// The review of 2026-12-04 (S2-2): the 0/1 rule must skip only the hash rule, never the sent-identifier mask.
test('a sent identifier made of 0s and 1s is still masked, as a value, a key and under a schedule key', () => {
  const sent = new Set(['10010']);
  assert.equal(scrubPeople('10010', sent), '[personal data]');
  assert.equal(scrubPeople('order 10010 done', sent), 'order [personal data] done');
  assert.deepEqual(Object.keys(scrubPeople({10010: 'x'}, sent)).includes('10010'), false);
  assert.equal(scrubPeople({dayparting: '10010'}, sent).dayparting, '[personal data]');
  assert.equal(scrubPeople(dayparting, sent), dayparting, 'a schedule that is not an identifier stays');
});

test('a string of only 0s and 1s is never masked as personal data, and a phone number or a hash still is', () => {
  assert.equal(scrubPeople(dayparting), dayparting);
  const digits = '1234567890'.repeat(7);
  assert.deepEqual(scrubPeople({dayparting, schedule_mask: digits}), {dayparting, schedule_mask: digits});
  assert.match(
    scrubPeople({other: digits}).other,
    /^\[personal data\]/,
    'the same digits under another name still mask',
  );
  assert.equal(scrubPeople('call +966501234567 now'), 'call [personal data] now');
  assert.equal(scrubPeople('a'.repeat(64)), '[personal data]');
  assert.equal(scrubPeople('f'.repeat(64) + '0'), '[personal data]0');
  assert.equal(scrubPeople('a@b.example'), '[personal data]');
  const s = reviewSummary(plan({adgroup_name: 'New name', dayparting: '1'.repeat(336)}), state);
  assert.doesNotMatch(JSON.stringify(s), /personal data/);
});
