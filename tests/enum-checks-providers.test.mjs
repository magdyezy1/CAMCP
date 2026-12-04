import test from 'node:test';
import assert from 'node:assert/strict';
import {assertEnumValues} from '../dist/src/enum-checks.js';
import {metaEnumRules} from '../dist/src/meta-enums.js';
import {snapchatEnumRules} from '../dist/src/snapchat-enums.js';
import {xEnumRules} from '../dist/src/x-enums.js';
import {linkedinEnumRules} from '../dist/src/linkedin-enums.js';
import {tiktokEnumRules} from '../dist/src/tiktok-enums.js';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {familyOf} from '../dist/src/reviewed-families.js';
import {assertEnumTable, assertWriteShape} from '../dist/src/write-shape.js';
import {tiktokSmartPlusCampaignPath} from '../dist/src/tiktok-smart-plus-campaigns.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * Package r25-enum-checks, the Meta, Snapchat, X and LinkedIn tables (docs read 2026-12-04): a closed documented list refuses, a list that
 * conflicts within its page or may be stale only warns, a field with no list is never checked.
 */
const plan = (gateway, method, path, body, action = 'x') => ({gateway, method, path, action, body, warnings: []});

// Review S2-2: every rule of every table is exercised, and every adapter's wiring is pinned, so removing a list or a hook turns a test red.
const tables = {
  tiktok_native_action: tiktokEnumRules,
  meta_native_action: metaEnumRules,
  snapchat_native_action: snapchatEnumRules,
  x_ads_native_action: xEnumRules,
  linkedin_native_action: linkedinEnumRules,
};
const samples = [
  '/v1.3/campaign/create/',
  '/v1.3/adgroup/create/',
  '/v26.0/act_1/campaigns',
  '/v26.0/act_1/adsets',
  '/v1/adaccounts/a1/campaigns',
  '/v1/campaigns/c1/adsquads',
  '/v1/adaccounts/a1/adsquads',
  '/12/accounts/a1/line_items',
  '/rest/adAccounts/1/adCampaigns',
  '/rest/adAccounts/1/adCampaigns/2',
];
/** A request the rule covers, holding `value` at the rule's field. */
function requestFor(gateway, rule, value) {
  const path = rule.paths.map(p => (typeof p === 'string' ? p : samples.find(s => p.test(s)))).find(Boolean) ?? '/none';
  const body = {};
  let at = body;
  const parts = rule.field.split('.');
  parts.forEach((part, i) => {
    const key = part.replace('[]', ''),
      last = i === parts.length - 1,
      inner = last ? value : {};
    at[key] = part.endsWith('[]') ? [inner] : inner;
    if (!last) at = part.endsWith('[]') ? at[key][0] : at[key];
  });
  return plan(gateway, rule.methods[0], path, body, rule.actions?.[0]);
}

test('every rule of every table: a listed value passes, an unknown one refuses (authoritative) or warns (advisory)', () => {
  let authoritative = 0;
  for (const [gateway, rules] of Object.entries(tables)) {
    assert.ok(rules.length > 0, gateway + ' has a table');
    for (const rule of rules) {
      assert.ok(rule.values.length > 0 && rule.source, gateway + ' ' + rule.field + ' has a list and a source');
      for (const value of rule.values) {
        const ok = requestFor(gateway, rule, value);
        assert.doesNotThrow(() => assertEnumValues(ok, rules), gateway + ' ' + rule.field + ' ' + value);
        assert.equal(ok.warnings.length, 0, gateway + ' ' + rule.field + ' ' + value + ' does not warn');
      }
      const bad = requestFor(gateway, rule, 'NOT_A_VALUE_ANYWHERE');
      if (rule.authority === 'authoritative') {
        authoritative++;
        assert.throws(
          () => assertEnumValues(bad, rules),
          e => assertRefused(e, 'INVALID_ENUM_VALUE') && e.details.field === rule.field,
          gateway + ' ' + rule.field,
        );
      } else {
        assert.doesNotThrow(() => assertEnumValues(bad, rules), gateway + ' ' + rule.field + ' never refuses');
        assert.ok(
          bad.warnings.some(w => w.startsWith(rule.field + ' "NOT_A_VALUE_ANYWHERE"')),
          gateway + ' ' + rule.field + ' warns',
        );
      }
    }
  }
  assert.ok(authoritative === 15, 'the authoritative rules are all still there: ' + authoritative);
});

for (const [gateway, rules] of Object.entries(tables))
  test(gateway + ': the adapter wires its table into the write checks', () => {
    assert.equal(providerHooks(gateway)?.checks?.enums, rules);
  });

test('TikTok UNSET, as a read returns it, is admitted on every field a clone copies and does not warn', () => {
  for (const field of [
    'campaign_type',
    'campaign_app_profile_page_state',
    'campaign_product_source',
    'sales_destination',
    'app_promotion_type',
  ]) {
    const p = plan('tiktok_native_action', 'POST', '/v1.3/campaign/create/', {[field]: 'UNSET'});
    assert.doesNotThrow(() => assertEnumValues(p, tiktokEnumRules), field);
    assert.deepEqual(p.warnings, [], field);
  }
});

test('the family guard: the Smart+ campaign create, claimed by a family with its own assert, is skipped by a table that names it', () => {
  // A table row on a route a family claims (the shape of a future row): the family keeps its rules, so the field has one violation, not two.
  const rule = {
    methods: ['POST'],
    paths: [tiktokSmartPlusCampaignPath],
    field: 'budget_mode',
    values: ['BUDGET_MODE_DAY'],
    authority: 'authoritative',
    source: 'test',
  };
  const p = {
    gateway: 'tiktok_native_action',
    action: 'tiktok_smart_plus_campaign_create',
    method: 'POST',
    path: tiktokSmartPlusCampaignPath,
    query: {},
    headers: {},
    readOnly: false,
    destructive: false,
    requiresConfirmation: true,
    evidence: 'OBSERVED',
    warnings: [],
    accountId: '1',
    body: {advertiser_id: '1', budget_mode: 'NOT_A_MODE', objective_type: 'WEB_CONVERSIONS'},
  };
  const claimed = [p].filter(x => familyOf(x)?.assert);
  assert.ok(claimed.length > 0, 'a real route is claimed by a family with its own assert');
  // The table alone would refuse it; through the guard it does not.
  assert.throws(
    () => assertEnumValues(p, [rule]),
    e => assertRefused(e, 'INVALID_ENUM_VALUE'),
  );
  assert.doesNotThrow(() => assertEnumTable(p, [rule]));
  // And the whole stage never answers with the generic code for it.
  try {
    assertWriteShape(p);
  } catch (e) {
    assert.notEqual(e.code, 'INVALID_ENUM_VALUE');
  }
});

test('Meta: a closed status list refuses (create and update), an advisory objective only warns', () => {
  const create = plan('meta_native_action', 'POST', '/v26.0/act_1/campaigns', {
    status: 'ACTIVEISH',
    objective: 'OUTCOME_FUTURE',
  });
  assert.throws(
    () => assertEnumValues(create, metaEnumRules),
    e => assertRefused(e, 'INVALID_ENUM_VALUE') && e.details.field === 'status',
  );
  const ok = plan('meta_native_action', 'POST', '/v26.0/act_1/campaigns', {
    status: 'PAUSED',
    objective: 'OUTCOME_FUTURE',
  });
  assertEnumValues(ok, metaEnumRules);
  assert.match(ok.warnings.join(' '), /objective "OUTCOME_FUTURE" is not in the documented values/);
  // ARCHIVED is valid on an update (by action), not on a create.
  assertEnumValues(
    plan('meta_native_action', 'POST', '/v26.0/1', {status: 'ARCHIVED'}, 'meta_campaign_id_update'),
    metaEnumRules,
  );
  assert.throws(
    () =>
      assertEnumValues(
        plan('meta_native_action', 'POST', '/v26.0/act_1/campaigns', {status: 'ARCHIVED'}),
        metaEnumRules,
      ),
    e => assertRefused(e, 'INVALID_ENUM_VALUE'),
  );
  // Ad set lists are advisory: an unknown goal and destination warn, nothing is refused.
  const adSet = plan('meta_native_action', 'POST', '/v26.0/act_1/adsets', {
    optimization_goal: 'NEW_GOAL',
    destination_type: 'NEW_PLACE',
  });
  assertEnumValues(adSet, metaEnumRules);
  assert.equal(adSet.warnings.length, 2);
});

test('Snapchat: wrapped records are checked, ad squad type refuses, bid strategy and goal only warn', () => {
  const squads = plan('snapchat_native_action', 'POST', '/v1/campaigns/c1/adsquads', {
    adsquads: [
      {type: 'SNAP_ADS', status: 'PAUSED', bid_strategy: 'FUTURE_BID', optimization_goal: 'SWIPES'},
      {type: 'ROCKET', status: 'ACTIVE'},
    ],
  });
  assert.throws(
    () => assertEnumValues(squads, snapchatEnumRules),
    e =>
      assertRefused(e, 'INVALID_ENUM_VALUE') && e.details.field === 'adsquads[].type' && e.details.value === 'ROCKET',
  );
  const fine = plan('snapchat_native_action', 'PUT', '/v1/adaccounts/a1/adsquads', {
    adsquads: [{type: 'LENS', status: 'ACTIVE', bid_strategy: 'FUTURE_BID'}],
  });
  assertEnumValues(fine, snapchatEnumRules);
  assert.match(fine.warnings.join(' '), /bid_strategy "FUTURE_BID"/);
  assert.throws(
    () =>
      assertEnumValues(
        plan('snapchat_native_action', 'POST', '/v1/adaccounts/a1/campaigns', {campaigns: [{status: 'DELETED'}]}),
        snapchatEnumRules,
      ),
    e => assertRefused(e, 'INVALID_ENUM_VALUE'),
  );
});

test('X: objective and placements only warn, a comma-joined placement list is read value by value', () => {
  const p = plan('x_ads_native_action', 'POST', '/12/accounts/a1/line_items', {
    objective: 'ENGAGEMENTS',
    placements: 'ALL_ON_TWITTER,NEW_PLACE',
    bid_strategy: 'ANYTHING',
  });
  assertEnumValues(p, xEnumRules);
  assert.equal(p.warnings.length, 1);
  assert.match(p.warnings[0], /placements "NEW_PLACE"/);
});

test('LinkedIn: a closed type, cost type and status refuse on a create and in an update patch, the objective only warns', () => {
  const create = plan('linkedin_native_action', 'POST', '/rest/adAccounts/1/adCampaigns', {
    type: 'TEXT_AD',
    costType: 'CPX',
    objectiveType: 'NEW_OBJECTIVE',
  });
  assert.throws(
    () => assertEnumValues(create, linkedinEnumRules),
    e => assertRefused(e, 'INVALID_ENUM_VALUE') && e.details.field === 'costType',
  );
  assert.throws(
    () =>
      assertEnumValues(
        plan('linkedin_native_action', 'POST', '/rest/adAccounts/1/adCampaigns/2', {patch: {$set: {status: 'GONE'}}}),
        linkedinEnumRules,
      ),
    e => assertRefused(e, 'INVALID_ENUM_VALUE') && e.details.field === 'patch.$set.status',
  );
  const ok = plan('linkedin_native_action', 'POST', '/rest/adAccounts/1/adCampaigns', {
    type: 'DYNAMIC',
    costType: 'CPM',
    objectiveType: 'NEW_OBJECTIVE',
  });
  assertEnumValues(ok, linkedinEnumRules);
  assert.match(ok.warnings.join(' '), /objectiveType "NEW_OBJECTIVE"/);
});
