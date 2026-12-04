import test from 'node:test';
import assert from 'node:assert/strict';
import {assertEnumValues} from '../dist/src/enum-checks.js';
import {metaEnumRules} from '../dist/src/meta-enums.js';
import {snapchatEnumRules} from '../dist/src/snapchat-enums.js';
import {xEnumRules} from '../dist/src/x-enums.js';
import {linkedinEnumRules} from '../dist/src/linkedin-enums.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * Package r25-enum-checks, the Meta, Snapchat, X and LinkedIn tables (docs read 2026-12-04): a closed documented list refuses, a list that
 * conflicts within its page or may be stale only warns, a field with no list is never checked.
 */
const plan = (gateway, method, path, body, action = 'x') => ({gateway, method, path, action, body, warnings: []});

test('Meta: a closed status list refuses (create and update), an advisory objective only warns', () => {
  const create = plan('meta_native_action', 'POST', '/v26.0/act_1/campaigns', {status: 'ACTIVEISH', objective: 'OUTCOME_FUTURE'});
  assert.throws(
    () => assertEnumValues(create, metaEnumRules),
    e => assertRefused(e, 'INVALID_ENUM_VALUE') && e.details.field === 'status',
  );
  const ok = plan('meta_native_action', 'POST', '/v26.0/act_1/campaigns', {status: 'PAUSED', objective: 'OUTCOME_FUTURE'});
  assertEnumValues(ok, metaEnumRules);
  assert.match(ok.warnings.join(' '), /objective "OUTCOME_FUTURE" is not in the documented values/);
  // ARCHIVED is valid on an update (by action), not on a create.
  assertEnumValues(plan('meta_native_action', 'POST', '/v26.0/1', {status: 'ARCHIVED'}, 'meta_campaign_id_update'), metaEnumRules);
  assert.throws(
    () => assertEnumValues(plan('meta_native_action', 'POST', '/v26.0/act_1/campaigns', {status: 'ARCHIVED'}), metaEnumRules),
    e => assertRefused(e, 'INVALID_ENUM_VALUE'),
  );
  // Ad set lists are advisory: an unknown goal and destination warn, nothing is refused.
  const adSet = plan('meta_native_action', 'POST', '/v26.0/act_1/adsets', {optimization_goal: 'NEW_GOAL', destination_type: 'NEW_PLACE'});
  assertEnumValues(adSet, metaEnumRules);
  assert.equal(adSet.warnings.length, 2);
});

test('Snapchat: wrapped records are checked, ad squad type refuses, bid strategy and goal only warn', () => {
  const squads = plan('snapchat_native_action', 'POST', '/v1/campaigns/c1/adsquads', {
    adsquads: [{type: 'SNAP_ADS', status: 'PAUSED', bid_strategy: 'FUTURE_BID', optimization_goal: 'SWIPES'}, {type: 'ROCKET', status: 'ACTIVE'}],
  });
  assert.throws(
    () => assertEnumValues(squads, snapchatEnumRules),
    e => assertRefused(e, 'INVALID_ENUM_VALUE') && e.details.field === 'adsquads[].type' && e.details.value === 'ROCKET',
  );
  const fine = plan('snapchat_native_action', 'PUT', '/v1/adaccounts/a1/adsquads', {
    adsquads: [{type: 'LENS', status: 'ACTIVE', bid_strategy: 'FUTURE_BID'}],
  });
  assertEnumValues(fine, snapchatEnumRules);
  assert.match(fine.warnings.join(' '), /bid_strategy "FUTURE_BID"/);
  assert.throws(
    () => assertEnumValues(plan('snapchat_native_action', 'POST', '/v1/adaccounts/a1/campaigns', {campaigns: [{status: 'DELETED'}]}), snapchatEnumRules),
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
  const create = plan('linkedin_native_action', 'POST', '/rest/adAccounts/1/adCampaigns', {type: 'TEXT_AD', costType: 'CPX', objectiveType: 'NEW_OBJECTIVE'});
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
  const ok = plan('linkedin_native_action', 'POST', '/rest/adAccounts/1/adCampaigns', {type: 'DYNAMIC', costType: 'CPM', objectiveType: 'NEW_OBJECTIVE'});
  assertEnumValues(ok, linkedinEnumRules);
  assert.match(ok.warnings.join(' '), /objectiveType "NEW_OBJECTIVE"/);
});
