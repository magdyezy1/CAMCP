import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {assertLinkedInAb} from '../dist/src/linkedin-ab-tests.js';
import {assertLinkedInDscEdit} from '../dist/src/linkedin-dsc-edits.js';
import {assertLinkedInLift} from '../dist/src/linkedin-lift-tests.js';
import {assertLinkedInDomain} from '../dist/src/linkedin-insight-domains.js';
import {assertLinkedInPublisher} from '../dist/src/linkedin-publisher-restrictions.js';
import {assertLinkedInAccountSettings} from '../dist/src/linkedin-account-settings.js';
import {assertLinkedInInsight} from '../dist/src/linkedin-insight-tags.js';
import {buildLinkedinLeadRecipe} from '../dist/src/linkedin-lead-recipe.js';

// r25-violations-waves-3b (LinkedIn): the A/B test, DSC edit, lift test, Insight Tag domain, publisher list, account settings and Insight Tag
// checks and the lead recipe answer every broken independent rule at once, each entry naming its field, and keep the old first refusal as the
// envelope. A rule that reads what another refused does not run on it, and the account selection stays first and alone.
const caught = fn => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  assert.fail('expected a refusal');
};
const fieldsOf = e => e.details.violations.map(v => v.field);
const together = (e, code, expected, count, first) => {
  assertRefused(e, code);
  assert.ok(Array.isArray(e.details.violations), 'violations listed: ' + e.message);
  assert.equal(e.details.violations_count, e.details.violations.length);
  for (const f of expected) assert.ok(fieldsOf(e).includes(f), f + ' missing from ' + fieldsOf(e).join(', '));
  if (count !== undefined) assert.equal(e.details.violations_count, count, fieldsOf(e).join(', '));
  if (first !== undefined) assert.equal(e.details.field, first, 'first refusal');
  assert.ok(e.details.violations.every(v => v.message && v.field !== undefined));
  return e;
};
// A lone refusal answers exactly as the old throw did (loneAsOld): the old throw of these sites carried no field, so the answer has none. The
// third argument names the rule that refused (read from the message, never from details).
const alone = (e, code, rule) => {
  assertRefused(e, code);
  assert.equal(e.details.violations, undefined, 'one violation, not a list: ' + e.message);
  assert.equal(e.details.field, undefined, 'the old throw had no field (' + rule + ')');
  return e;
};
// A lone refusal whose old throw carried its own field keeps it.
const aloneField = (e, code, field) => {
  assertRefused(e, code);
  assert.equal(e.details.violations, undefined, 'one violation, not a list: ' + e.message);
  assert.equal(e.details.field, field);
  return e;
};
const day = 86400000;
const hdr = () => ({'LinkedIn-Version': '202611', 'X-Restli-Protocol-Version': '2.0.0'});
const li = (method, path, body, over = {}) => ({
  gateway: 'linkedin_native_action',
  method,
  path,
  accountId: '123',
  headers: hdr(),
  query: {},
  body,
  ...over,
});
const acc = 'urn:li:sponsoredAccount:123';

const cell = (name, id) => ({name, trafficWeight: 50, reference: {campaign: 'urn:li:sponsoredCampaign:' + id}});
const abOk = () => {
  const start = Date.now() + day;
  return {
    account: acc,
    name: 'n',
    keyMetric: 'CPC',
    confidence: 90,
    userIntendedState: 'DRAFT',
    scheduledStartAt: start,
    scheduledEndAt: start + 10 * day,
    cells: [cell('a', 1), cell('b', 2)],
  };
};

test('A/B test create: headers, query and every field rule together; an end time is judged once it is a number', () => {
  const body = {
    ...abOk(),
    name: ' x',
    keyMetric: 'NOPE',
    confidence: 10,
    scheduledStartAt: 1,
    scheduledEndAt: 2,
    cells: 'x',
  };
  together(
    caught(() =>
      assertLinkedInAb(li('POST', '/rest/adExperiments', body, {headers: {...hdr(), 'X-Foo': 'a'}, query: {x: '1'}})),
    ),
    'INVALID_LINKEDIN_AB_TEST',
    ['headers', 'query', 'name', 'keyMetric', 'confidence', 'scheduledEndAt', 'cells'],
    7,
    'headers',
  );
  // A delete judges its headers, query and body together.
  together(
    caught(() =>
      assertLinkedInAb(
        li('DELETE', '/rest/adExperiments/5', {a: 1}, {headers: {...hdr(), 'X-Foo': 'a'}, query: {x: '1'}}),
      ),
    ),
    'INVALID_LINKEDIN_AB_TEST',
    ['headers', 'query', 'body'],
    3,
    'headers',
  );
});

test('A/B test: a refused create state is judged once; the cell rules answer together; the sum waits for every weight', () => {
  alone(
    caught(() => assertLinkedInAb(li('POST', '/rest/adExperiments', {...abOk(), userIntendedState: 'BOGUS'}))),
    'INVALID_LINKEDIN_AB_TEST',
    'userIntendedState',
  );
  const cells = [{...cell(' ', 1), trafficWeight: 0}, 5];
  together(
    caught(() => assertLinkedInAb(li('POST', '/rest/adExperiments', {...abOk(), cells}))),
    'INVALID_LINKEDIN_AB_TEST',
    ['cells[0].name', 'cells[0].trafficWeight', 'cells[1]'],
    3,
    'cells[0].name',
  );
  // The account selection is first and alone, whatever else is broken.
  alone(
    caught(() => assertLinkedInAb(li('POST', '/rest/adExperiments', {a: 1}, {accountId: undefined, query: {x: '1'}}))),
    'INVALID_LINKEDIN_AB_TEST',
  );
});

test('DSC edit: path, method, query and every patched field together; a refused patch shape ends the field rules', () => {
  const headers = {...hdr()};
  const body = {
    patch: {
      $set: {commentary: '', contentLandingPage: 'http://a.example', contentCallToActionLabel: 'NOPE', extra: 1},
    },
  };
  together(
    caught(() => assertLinkedInDscEdit(li('POST', '/rest/posts/abc', body, {headers, query: {x: '1'}}))),
    'INVALID_LINKEDIN_DSC_EDIT',
    ['path', 'headers', 'query', 'patch', 'commentary', 'contentLandingPage', 'contentCallToActionLabel'],
    7,
    'path',
  );
  const ok = {...hdr(), 'X-RestLi-Method': 'PARTIAL_UPDATE'};
  together(
    caught(() =>
      assertLinkedInDscEdit(li('POST', '/rest/posts/urn%3Ali%3AugcPost%3A1', 5, {headers: ok, query: {x: '1'}})),
    ),
    'INVALID_LINKEDIN_DSC_EDIT',
    ['query', 'body'],
    2,
    'query',
  );
});

test('Lift test create: every rule of the request, schedule and entity together; a refused state skips the second state rule', () => {
  const body = {
    account: acc,
    name: ' ',
    brandName: 'b',
    brandNameLocale: {language: 'EN', country: 'US'},
    schedule: {start: 1, end: 2},
    userState: 'READY',
    liftEntity: {account: 'urn:li:sponsoredAccount:999'},
  };
  together(
    caught(() => assertLinkedInLift(li('POST', '/rest/adLiftTests', body, {query: {x: '1'}}))),
    'INVALID_LINKEDIN_LIFT_TEST',
    ['query', 'userState', 'schedule', 'name', 'brandNameLocale', 'liftEntity'],
    9,
    'query',
  );
});

test('Lift test: the survey deletion judges query, ids and body together; an unusable entity list ends the entity rules', () => {
  together(
    caught(() =>
      assertLinkedInLift(
        li(
          'DELETE',
          '/rest/adLiftTests/5/adLiftTestSurveys',
          {a: 1},
          {headers: {...hdr(), 'X-RestLi-Method': 'BATCH_DELETE'}, query: {ids: 'List(BOGUS)', x: '1'}},
        ),
      ),
    ),
    'INVALID_LINKEDIN_LIFT_TEST',
    ['query', 'ids', 'body'],
    3,
    'query',
  );
  // An empty campaign group list stops the entity rules; the version rule is not judged on it.
  alone(
    caught(() =>
      assertLinkedInLift(
        li(
          'POST',
          '/rest/adLiftTests/5',
          {patch: {$set: {liftEntity: {campaignGroups: []}}}},
          {
            headers: {
              'LinkedIn-Version': '202510',
              'X-Restli-Protocol-Version': '2.0.0',
              'X-RestLi-Method': 'PARTIAL_UPDATE',
            },
          },
        ),
      ),
    ),
    'INVALID_LINKEDIN_LIFT_TEST',
    'liftEntity',
  );
  alone(
    caught(() => assertLinkedInLift(li('POST', '/rest/adLiftTests', {a: 1}, {accountId: undefined, query: {x: '1'}}))),
    'INVALID_LINKEDIN_LIFT_TEST',
  );
});

const domainKey = (id, host) => ({account: 'urn:li:sponsoredAccount:' + id, domainName: host});
test('Insight Tag domains: each key, the account of a key and the body together; a bad key skips the duplicate rule', () => {
  const ids = [domainKey(123, 'a.example.com'), domainKey(999, 'b.example.com'), 'bad'];
  together(
    caught(() =>
      assertLinkedInDomain(
        li(
          'POST',
          '/rest/insightTagDomains',
          {entities: {}, extra: 1},
          {headers: {...hdr(), 'X-RestLi-Method': 'BATCH_PARTIAL_UPDATE'}, query: {ids}},
        ),
      ),
    ),
    'INVALID_LINKEDIN_INSIGHT_DOMAIN',
    ['ids[2]', 'ids', 'entities'],
    3,
    'ids[2]',
  );
  // A body that is no object does not stop the query rule.
  together(
    caught(() =>
      assertLinkedInDomain(
        li('POST', '/rest/insightTagDomains', 5, {
          headers: {...hdr(), 'X-RestLi-Method': 'BATCH_PARTIAL_UPDATE'},
          query: {ids: [domainKey(123, 'a.example.com')], x: '1'},
        }),
      ),
    ),
    'INVALID_LINKEDIN_INSIGHT_DOMAIN',
    ['body', 'query'],
    2,
    'body',
  );
  // S2-3: an id list that was refused (21 ids) is not matched against the entities; the refusal stands alone, not with 21 false sentences.
  const hosts = Array.from({length: 21}, (_, i) => 'h' + i + '.example.com');
  const entities = Object.fromEntries(
    hosts.map(h => ['(account:urn:li:sponsoredAccount:123,domainName:' + h + ')', {patch: {$set: {blocked: true}}}]),
  );
  alone(
    caught(() =>
      assertLinkedInDomain(
        li(
          'POST',
          '/rest/insightTagDomains',
          {entities},
          {
            headers: {...hdr(), 'X-RestLi-Method': 'BATCH_PARTIAL_UPDATE'},
            query: {ids: hosts.map(h => domainKey(123, h))},
          },
        ),
      ),
    ),
    'INVALID_LINKEDIN_INSIGHT_DOMAIN',
    'ids',
  );
});

test('Publisher lists: a registration judges headers, query and every field together', () => {
  const body = {dataId: 'x', entity: 'urn:li:sponsoredAccount:999', fileName: ' ', type: 'X', surface: 'BOTH', foo: 1};
  together(
    caught(() =>
      assertLinkedInPublisher(
        li('POST', '/rest/adPublisherRestrictions', body, {headers: {...hdr(), 'X-Foo': 'a'}, query: {a: '1'}}),
      ),
    ),
    'INVALID_LINKEDIN_PUBLISHER_RESTRICTION',
    ['headers', 'query', 'body', 'surface', 'dataId', 'entity', 'fileName', 'type'],
    8,
    'headers',
  );
});

test('Publisher lists: preferences judge each list; the cross-list rule waits for both; the path rule needs no body', () => {
  const file = n => 'urn:li:adPublisherFile:' + n;
  const prefs = {offsiteAccountPreferences: {publisherRestrictionFiles: {include: ['x'], exclude: [file(1), file(1)]}}};
  together(
    caught(() => assertLinkedInPublisher(li('PUT', '/rest/adAccountTrustPreferences/123', prefs))),
    'INVALID_LINKEDIN_PUBLISHER_RESTRICTION',
    ['include', 'exclude'],
    2,
    'include',
  );
  together(
    caught(() => assertLinkedInPublisher(li('PUT', '/rest/adAccountTrustPreferences/999', 5))),
    'INVALID_LINKEDIN_PUBLISHER_RESTRICTION',
    ['body', 'path'],
    2,
    'body',
  );
});

test('Account settings: headers, query, the patch and each field together; the path to the account stays first and alone', () => {
  const body = {patch: {$set: {name: ' ', notifiedOnEndOfCampaign: 'x', status: 'CANCELED'}}};
  together(
    caught(() => assertLinkedInAccountSettings(li('POST', '/rest/adAccounts/123', body, {query: {a: '1'}}))),
    'INVALID_LINKEDIN_ACCOUNT_SETTING',
    ['headers', 'query', 'patch', 'name', 'notifiedOnEndOfCampaign'],
    5,
    'headers',
  );
  // A patch that is no object ends the field rules.
  const ok = {...hdr(), 'X-RestLi-Method': 'PARTIAL_UPDATE'};
  together(
    caught(() =>
      assertLinkedInAccountSettings(li('POST', '/rest/adAccounts/123', {patch: 'x'}, {headers: ok, query: {a: '1'}})),
    ),
    'INVALID_LINKEDIN_ACCOUNT_SETTING',
    ['query', 'body'],
    2,
    'query',
  );
  alone(
    caught(() => assertLinkedInAccountSettings(li('POST', '/rest/adAccounts/999', body, {query: {a: '1'}}))),
    'INVALID_LINKEDIN_ACCOUNT_SETTING',
  );
});

test('Insight Tags: headers, query and the body rule together; a body that is no object stops the body rule', () => {
  together(
    caught(() =>
      assertLinkedInInsight(
        li(
          'POST',
          '/rest/insightTags',
          {sponsoredAccounts: ['urn:li:sponsoredAccount:999']},
          {headers: {...hdr(), 'X-RestLi-Method': 'NOPE'}, query: {a: '1'}},
        ),
      ),
    ),
    'INVALID_LINKEDIN_INSIGHT_TAG',
    ['headers', 'query', 'sponsoredAccounts'],
    3,
    'headers',
  );
  together(
    caught(() => assertLinkedInInsight(li('POST', '/rest/insightTags', 5, {query: {a: '1'}}))),
    'INVALID_LINKEDIN_INSIGHT_TAG',
    ['query', 'body'],
    2,
    'query',
  );
});

const brief = () => ({
  account_id: '123',
  name: 'n',
  location_urns: ['urn:li:geo:1'],
  locale: 'en_US',
  post_urn: 'urn:li:share:1',
  lead_form_id: '5',
  call_to_action: 'LEARN_MORE',
  political_intent: 'NOT_POLITICAL',
  currency: 'USD',
  daily_budget: '50',
  start_time: '2030-01-01T00:00:00Z',
});
test('LinkedIn lead recipe: every broken input of the brief answers at once, each rule with its own code', () => {
  const e = together(
    caught(() =>
      buildLinkedinLeadRecipe({
        ...brief(),
        account_id: 'abc',
        name: '',
        location_urns: [],
        locale: 'xx',
        post_urn: 'p',
        lead_form_id: 'x',
        call_to_action: 'NOPE',
        political_intent: 'POLITICAL',
        currency: 'ZZZZ',
        daily_budget: 'x',
        start_time: 'nope',
      }),
    ),
    'RECIPE_INPUT_INVALID',
    [
      'account_id',
      'name',
      'location_urns',
      'locale',
      'post_urn',
      'lead_form_id',
      'call_to_action',
      'political_intent',
      'currency',
      'daily_budget',
      'start_time',
    ],
    11,
    'account_id',
  );
  const code = f => e.details.violations.find(v => v.field === f).code;
  assert.equal(code('political_intent'), 'RECIPE_PREREQUISITES_REQUIRED');
  assert.equal(code('currency'), 'INVALID_RECIPE_MONEY');
  assert.equal(code('start_time'), 'RECIPE_DATE_INVALID');
});

test('LinkedIn lead recipe: the rules that read another input wait for it', () => {
  // The precision and the sign of a budget need a known currency and a budget of the right shape.
  aloneField(
    caught(() => buildLinkedinLeadRecipe({...brief(), currency: 'ZZZZ'})),
    'INVALID_RECIPE_MONEY',
    'currency',
  );
  aloneField(
    caught(() => buildLinkedinLeadRecipe({...brief(), daily_budget: '0'})),
    'INVALID_RECIPE_MONEY',
    'daily_budget',
  );
  // The order of the two times needs both.
  aloneField(
    caught(() => buildLinkedinLeadRecipe({...brief(), start_time: 'nope', end_time: '2029-01-01T00:00:00Z'})),
    'RECIPE_DATE_INVALID',
    'start_time',
  );
  aloneField(
    caught(() => buildLinkedinLeadRecipe({...brief(), end_time: '2029-01-01T00:00:00Z'})),
    'RECIPE_DATE_INVALID',
    'end_time',
  );
  aloneField(
    caught(() => buildLinkedinLeadRecipe({...brief(), call_to_action: 'NOPE'})),
    'RECIPE_INPUT_INVALID',
    'call_to_action',
  );
  assert.equal(buildLinkedinLeadRecipe(brief()).action, 'create');
});
