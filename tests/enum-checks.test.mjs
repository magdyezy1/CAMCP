import test from 'node:test';
import assert from 'node:assert/strict';
import {assertEnumValues} from '../dist/src/enum-checks.js';
import {tiktokEnumRules} from '../dist/src/tiktok-enums.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {advertiserWorld} from './helpers/tiktok-advertiser-noise.mjs';
import {standardCreates} from './helpers/tiktok-standard-creates.mjs';

/**
 * Package r25-enum-checks (live finding 2026-12-04): a TikTok classic campaign create with an invented objective_type and budget_mode passed
 * prepare and was refused only by TikTok. An enum field is now checked against the documented list before anything is sent; every broken field
 * is named in one answer. Owner rule: never refuse what the platform accepts, so a field with no list is never checked and an advisory list
 * only warns.
 */
const world = () => advertiserWorld({rotating: false});

test('the live case: an invented budget mode is refused before anything is sent, an invented objective only warns', async () => {
  const f = standardCreates(world(), {tenant: 'enum-live'});
  try {
    const refused = await f.prepare('campaign', p => ({
      ...p,
      objective_type: 'NOT_AN_OBJECTIVE',
      budget_mode: 'BUDGET_MODE_SOMETIMES',
    }));
    // No current TikTok page enumerates objective_type, so it is advisory (a warning); the closed budget_mode list refuses.
    assertRefused(refused, 'INVALID_ENUM_VALUE', {writes: () => f.sent.length});
    const d = refused.error.details;
    assert.equal(d.field, 'budget_mode');
    assert.match(refused.error.message, /BUDGET_MODE_SOMETIMES/);
    assert.equal(d.value, 'BUDGET_MODE_SOMETIMES');
    assert.ok(d.allowed.includes('BUDGET_MODE_DAY'), 'the refusal names the allowed values');
    const warned = await f.prepare('campaign', p => ({...p, objective_type: 'NOT_AN_OBJECTIVE'}));
    assert.equal(warned.success, true, JSON.stringify(warned.error));
    const text = warned.data.request.warnings.join(' ');
    assert.match(text, /objective_type "NOT_AN_OBJECTIVE" is not in the documented values/);
    assert.match(text, /TRAFFIC/);
    assert.match(text, /create-a-campaign/);
  } finally {
    f.close();
  }
});

test('one bad field is refused with its own field, value and allowed values', async () => {
  const f = standardCreates(world(), {tenant: 'enum-one'});
  try {
    const refused = await f.prepare('campaign', p => ({...p, budget_mode: 'DAILY'}));
    assertRefused(refused, 'INVALID_ENUM_VALUE', {writes: () => f.sent.length});
    assert.equal(refused.error.details.field, 'budget_mode');
    assert.equal(refused.error.details.value, 'DAILY');
    assert.ok(refused.error.details.allowed.includes('BUDGET_MODE_TOTAL'));
  } finally {
    f.close();
  }
});

test('every documented value prepares, and so does a campaign with no enum field the table lists', async () => {
  const f = standardCreates(world(), {tenant: 'enum-valid'});
  try {
    for (const mode of tiktokEnumRules.find(r => r.field === 'budget_mode').values) {
      // Another rule (a spend rule on a budget) may still speak; the enum check must not.
      const ok = await f.prepare('campaign', p => ({
        ...p,
        budget_mode: mode,
        ...(mode === 'BUDGET_MODE_INFINITE' ? {} : {budget: 50}),
      }));
      assert.notEqual(ok.error?.code, 'INVALID_ENUM_VALUE', mode);
    }
    assert.equal((await f.prepare('campaign')).success, true, 'the plain valid create prepares');
    // A field TikTok documents without a list AMCP holds is never checked.
    const free = await f.prepare('campaign', p => ({
      ...p,
      special_industries: ['ANY_FUTURE_CATEGORY'],
      po_number: 'x',
    }));
    assert.equal(free.success, true, JSON.stringify(free.error));
    assert.equal(f.sent.length, 0, 'prepare sends nothing');
  } finally {
    f.close();
  }
});

test('an advisory list warns in the review and refuses nothing', async () => {
  const f = standardCreates(world(), {tenant: 'enum-advisory'});
  try {
    const prepared = await f.prepare('campaign', p => ({...p, app_promotion_type: 'MINIS'}));
    assert.equal(prepared.success, true, JSON.stringify(prepared.error));
    const warnings = prepared.data.request.warnings.join(' ');
    assert.match(warnings, /app_promotion_type "MINIS" is not in the documented values/);
    assert.match(warnings, /the provider decides/);
    // The ad group's budget mode list is advisory too (its docs name one value on the page and three on the Budget page).
    const group = await f.prepare('adgroup', p => ({...p, budget_mode: 'BUDGET_MODE_FUTURE'}));
    assert.notEqual(group.error?.code, 'INVALID_ENUM_VALUE');
  } finally {
    f.close();
  }
});

const plan = body => ({method: 'POST', path: '/p', body, warnings: []});
const rule = (values, authority = 'authoritative') => ({
  methods: ['POST'],
  paths: ['/p'],
  field: 'kind',
  values,
  authority,
  source: 'the vendor document (test)',
});

test('an empty list is no check, a long list is cut and names where the full list is, an array is checked value by value', () => {
  assert.doesNotThrow(() => assertEnumValues(plan({kind: 'ANYTHING'}), [rule([])]));
  const many = Array.from({length: 15}, (_, i) => 'V' + i);
  assert.throws(
    () => assertEnumValues(plan({kind: 'X'}), [rule(many)]),
    e =>
      assertRefused(e, 'INVALID_ENUM_VALUE') &&
      e.details.allowed.length === 12 &&
      e.details.allowed_count === 15 &&
      /15 values; the full list is in the vendor document \(test\)/.test(e.message),
  );
  assert.doesNotThrow(() => assertEnumValues(plan({kind: ['V1', 'V2']}), [rule(many)]));
  assert.throws(
    () => assertEnumValues(plan({kind: ['V1', 'NOPE']}), [rule(many)]),
    e => assertRefused(e, 'INVALID_ENUM_VALUE') && e.details.value === 'NOPE',
  );
  // A value that is no string is another rule's business, a route the rule does not name is not checked.
  // An advisory warning is added once, however many stages (inspect, prepare, execute) judge the same plan.
  const twice = plan({kind: 'NOPE'});
  assertEnumValues(twice, [rule(many, 'advisory')]);
  assertEnumValues(twice, [rule(many, 'advisory')]);
  assert.equal(twice.warnings.length, 1);
  assert.doesNotThrow(() => assertEnumValues(plan({kind: 7}), [rule(many)]));
  assert.doesNotThrow(() => assertEnumValues({...plan({kind: 'X'}), path: '/other'}, [rule(many)]));
});
