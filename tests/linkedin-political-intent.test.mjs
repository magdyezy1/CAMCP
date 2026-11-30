import test from 'node:test';
import assert from 'node:assert/strict';
import {assertLinkedInPoliticalIntent} from '../dist/src/linkedin-political-intent.js';
import {assertWriteShape} from '../dist/src/write-shape.js';

// r25-provider-deadlines: from 2026-12-15 LinkedIn rejects (HTTP 400) campaigns that target the EU without a politicalIntent
// declaration (Recent Marketing API changes, 202610 entry; Create and Manage Campaigns, li-lms-2026-11, read 2026-11-30).
// A location is an opaque geo URN, so AMCP asks for the declaration on every create and every targeting update.
const targeting = {include: {and: [{or: {'urn:li:adTargetingFacet:locations': ['urn:li:geo:100000000']}}]}};
const plan = (method, path, body, restli) => ({
  gateway: 'linkedin_native_action',
  accountId: '123',
  action: 'synthetic',
  method,
  path,
  query: {},
  headers: {
    'LinkedIn-Version': '202611',
    'X-Restli-Protocol-Version': '2.0.0',
    ...(restli ? {'X-RestLi-Method': restli} : {}),
  },
  body,
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  evidence: 'synthetic',
  warnings: [],
});
const create = body => plan('POST', '/rest/adAccounts/123/adCampaigns', body);
const update = set => plan('POST', '/rest/adAccounts/123/adCampaigns/456', {patch: {$set: set}}, 'PARTIAL_UPDATE');
const refused = p =>
  assert.throws(
    () => assertLinkedInPoliticalIntent(p, p.body),
    e =>
      e.code === 'LINKEDIN_POLITICAL_INTENT_REQUIRED' &&
      /2026-12-15/.test(e.message) &&
      e.details.allowed.join() === 'NOT_POLITICAL,POLITICAL' &&
      /create-and-manage-campaigns/.test(e.details.source),
  );

test('a campaign create without a politicalIntent declaration is refused, naming the field, values and date', () => {
  refused(create({name: 'C', status: 'PAUSED', targetingCriteria: targeting}));
  refused(create({name: 'C', status: 'PAUSED', targetingCriteria: targeting, politicalIntent: 'NOT_DECLARED'}));
  refused(create({name: 'C', status: 'PAUSED', politicalIntent: 'maybe'}));
});

test('a create with a declaration, and updates that do not change targeting, pass', () => {
  for (const value of ['NOT_POLITICAL', 'POLITICAL'])
    assertLinkedInPoliticalIntent(create({name: 'C'}), {name: 'C', politicalIntent: value});
  assertLinkedInPoliticalIntent(update({name: 'Renamed'}), {patch: {$set: {name: 'Renamed'}}});
  // Other routes are no concern of this gate.
  const group = plan('POST', '/rest/adAccounts/123/adCampaignGroups', {name: 'G'});
  assertLinkedInPoliticalIntent(group, group.body);
});

test('an update that replaces the targeting needs the declaration in the same patch', () => {
  refused(update({targetingCriteria: targeting}));
  refused(update({targetingCriteria: targeting, politicalIntent: 'NOT_DECLARED'}));
  const ok = update({targetingCriteria: targeting, politicalIntent: 'NOT_POLITICAL'});
  assertLinkedInPoliticalIntent(ok, ok.body);
});

test('the gate runs in the write shape stage before any request, for creates and targeting updates', () => {
  for (const p of [
    create({name: 'C', status: 'PAUSED', targetingCriteria: targeting}),
    update({targetingCriteria: targeting}),
  ])
    assert.throws(
      () => assertWriteShape(p),
      e => e.code === 'LINKEDIN_POLITICAL_INTENT_REQUIRED',
      p.path,
    );
});
