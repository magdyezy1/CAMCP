// R2.5 M12 (r25-m12-gaql-validator, G9-GAQL; the approved plan, workflow-seamlessness.md line 270): a Google Ads query is read before
// it is sent, so a field the pinned v25 document lacks costs no round trip. Table-driven cases of the five owner examples (two
// refused, three warned), valid queries, near misses and unreadable text; the service seam (refusal, dry run, queryError); and the
// parity test: every query AMCP writes as text, builds from its legacy adapter or collects for a report validates clean, and the
// test fails when one names a field v25 lacks. Synthetic Google; nothing reaches it.
// always-run: it reads every src/ module for the queries AMCP builds, so a built query that names a field v25 lacks fails here whatever changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {assertRefused} from './helpers/assert-refused.mjs';
import {
  checkGaql,
  gaqlQuery,
  googleGaqlPreview,
  googleGaqlSafeError,
  validateGoogleGaql,
} from '../dist/src/google-gaql.js';
import {MirrorError} from '../dist/src/errors.js';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {Compiler} from '../dist/src/compiler.js';
import {MirrorService, strictOptions} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {withContractProfile} from '../dist/src/contract-profile.js';
import {googleLegacyCoverage} from '../dist/src/google-legacy.js';
import {NativeCampaignReports, nativeMetricExamples} from '../dist/src/report-native.js';
import {
  gaqlFieldTable,
  googleGaqlFieldsArtifact,
  output as tablePath,
  selectableMessages,
} from '../tools/google-gaql-fields.mjs';
import {docHoldsValue} from './helpers/google-pinned-fields.mjs';

const BAD = 'UNRECOGNIZED_FIELD';
const UNMAPPED = 'UNMAPPED_RESOURCE';
const R1 = 'EXPECTED_REFERENCED_FIELD_IN_SELECT_CLAUSE';
const R2 = 'PROHIBITED_RESOURCE_TYPE_IN_SELECT_CLAUSE';
const R3 = 'MISSING_CAMPAIGN_FILTER';
const triple = f => [f.rule, f.clause, f.field];
const found = query => {
  const {issues, warnings} = checkGaql(query);
  return {issues: issues.map(triple), warnings: warnings.map(triple)};
};

// ---------------------------------------------------------------------------------------------------------------------
// The five G9 examples: two are refused locally, three are warned and still go to Google (a rule the pinned document cannot
// settle never refuses). The queries are synthetic; the mistakes are the owner's.
const g9 = [
  {
    name: 'start_date: campaign.start_date is campaign.start_date_time',
    query: 'SELECT campaign.id, campaign.start_date FROM campaign',
    issues: [[BAD, 'SELECT', 'campaign.start_date']],
    warnings: [],
  },
  {
    name: 'a filter on fields SELECT does not name',
    query:
      "SELECT ad_group_ad.ad.id, ad_group_ad.status FROM ad_group_ad WHERE campaign.status = 'ENABLED' AND ad_group.status = 'ENABLED'",
    issues: [],
    warnings: [
      [R1, 'WHERE', 'campaign.status'],
      [R1, 'WHERE', 'ad_group.status'],
    ],
  },
  {
    name: 'shopping_product without a campaign filter',
    query: 'SELECT shopping_product.item_id, campaign.name FROM shopping_product',
    issues: [],
    warnings: [[R3, 'WHERE', 'shopping_product.campaign']],
  },
  {
    name: 'campaign_budget fields FROM ad_group',
    query: 'SELECT campaign_budget.id, campaign_budget.amount_micros, ad_group.name FROM ad_group',
    issues: [],
    warnings: [[R2, 'SELECT', 'campaign_budget.id']],
  },
  {
    name: 'lead_form_only is no field of a Demand Gen multi asset ad',
    query: 'SELECT ad_group_ad.ad.id, ad_group_ad.ad.demand_gen_multi_asset_ad.lead_form_only FROM ad_group_ad',
    issues: [[BAD, 'SELECT', 'ad_group_ad.ad.demand_gen_multi_asset_ad.lead_form_only']],
    warnings: [],
  },
];
const [startDate, unselectedFilter, shopping, budget, leadFormOnly] = g9;

test('the five G9 examples: two are refused locally, three are warned and never refused', () => {
  assert.equal(g9.length, 5);
  for (const c of g9) assert.deepEqual(found(c.query), {issues: c.issues, warnings: c.warnings}, c.name);
  assert.deepEqual(
    g9.map(c => c.issues.length > 0),
    [true, false, false, false, true],
    'refused: start_date and lead_form_only',
  );
});

test('a finding says what Google answers and the fix, and a field with a close name offers it', () => {
  const [date] = checkGaql(startDate.query).issues;
  assert.equal(date.severity, 'error');
  assert.equal(date.rule, BAD);
  assert.equal(date.clause, 'SELECT');
  assert.equal(
    date.message,
    'campaign.start_date is not a Google Ads v25 field: campaign has no field start_date. Google answers UNRECOGNIZED_FIELD.',
  );
  assert.equal(date.fix, 'Use campaign.start_date_time.');
  assert.deepEqual(date.did_you_mean, ['campaign.start_date_time']);
  // No close name: none is offered, and the fix points at the reference of the message that lacks the field.
  const [lead] = checkGaql(leadFormOnly.query).issues;
  assert.equal(Object.hasOwn(lead, 'did_you_mean'), false);
  assert.match(
    lead.message,
    /^ad_group_ad\.ad\.demand_gen_multi_asset_ad\.lead_form_only is not a Google Ads v25 field: /,
  );
  assert.equal(
    lead.fix,
    'Check the Google Ads v25 reference for the fields of ad_group_ad.ad.demand_gen_multi_asset_ad.',
  );
  // The three rules each name Google's error and carry a fix; they are warnings, never issues.
  const [filter] = checkGaql(unselectedFilter.query).warnings;
  assert.equal(filter.severity, 'warning');
  assert.match(
    filter.message,
    /^WHERE uses campaign\.status, which SELECT does not name\. .*EXPECTED_REFERENCED_FIELD_IN_SELECT_CLAUSE/,
  );
  assert.equal(filter.fix, 'Add campaign.status to SELECT.');
  const [campaign] = checkGaql(shopping.query).warnings;
  assert.equal(campaign.severity, 'warning');
  assert.match(
    campaign.message,
    /needs an equality filter on shopping_product\.campaign; Google answers MISSING_CAMPAIGN_FILTER/,
  );
  assert.match(
    campaign.fix,
    /^Add WHERE shopping_product\.campaign = 'customers\/<customer_id>\/campaigns\/<campaign_id>'/,
  );
  const [prohibited] = checkGaql(budget.query).warnings;
  assert.equal(prohibited.severity, 'warning');
  assert.match(prohibited.message, /campaign_budget.* FROM ad_group .*PROHIBITED_RESOURCE_TYPE_IN_SELECT_CLAUSE/);
  assert.match(prohibited.fix, /^Query FROM campaign to read campaign_budget fields/);
});

// Queries the validator must leave alone: no issue and no warning.
const valid = [
  ['a plain read', 'SELECT campaign.id, campaign.name, metrics.clicks FROM campaign'],
  ['fields of a related resource are legal', 'SELECT campaign.name, ad_group.id, ad_group.name FROM ad_group'],
  [
    'a date range on a selected date segment (BETWEEN)',
    "SELECT segments.date, metrics.impressions, metrics.cost_micros FROM campaign WHERE segments.date BETWEEN '2026-01-01' AND '2026-01-31'",
  ],
  [
    'DURING, a metric and a field of the queried resource filter without being selected',
    "SELECT campaign.id FROM campaign WHERE campaign.status = 'ENABLED' AND metrics.impressions > 0 AND segments.date DURING LAST_30_DAYS",
  ],
  [
    'nested fields',
    'SELECT ad_group_ad.ad.id, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, asset.text_asset.text FROM ad_group_ad',
  ],
  [
    'a field-like text in a string is no field',
    "SELECT campaign.id FROM campaign WHERE campaign.name = 'campaign.start_date'",
  ],
  [
    'an escaped quote does not end the string',
    "SELECT campaign.id FROM campaign WHERE campaign.name = 'it\\'s ad_group.nope FROM x ORDER BY y'",
  ],
  ['double quotes', 'SELECT campaign.id FROM campaign WHERE campaign.name = "metrics.video_views"'],
  ['LIKE', "SELECT campaign.id FROM campaign WHERE campaign.name LIKE '%segments.nope%'"],
  ['REGEXP_MATCH', "SELECT campaign.id FROM campaign WHERE campaign.name REGEXP_MATCH '.*campaign\\.start_date.*'"],
  ['IN with texts', "SELECT campaign.id FROM campaign WHERE campaign.status IN ('ENABLED', 'PAUSED')"],
  ['IN with numbers', 'SELECT campaign.id FROM campaign WHERE campaign.id IN (1, 2, 3)'],
  ['NOT IN', "SELECT campaign.id FROM campaign WHERE campaign.status NOT IN ('REMOVED')"],
  ['PARAMETERS', 'SELECT campaign.id FROM campaign PARAMETERS include_drafts=true'],
  [
    'ORDER BY selected fields, LIMIT',
    'SELECT campaign.id, metrics.clicks FROM campaign ORDER BY metrics.clicks DESC, campaign.id LIMIT 10',
  ],
  [
    'lowercase keywords and line breaks',
    "select campaign.id\nfrom campaign\nwhere campaign.status = 'ENABLED'\norder by campaign.id\nlimit 5",
  ],
  [
    'decimals and negatives',
    'SELECT campaign.id FROM campaign WHERE metrics.average_cpc > 1.5 AND metrics.cost_micros >= -1',
  ],
  [
    'CONTAINS ANY and IS NOT NULL',
    "SELECT ad_group_ad.ad.id FROM ad_group_ad WHERE ad_group_ad.ad.final_urls CONTAINS ANY ('https://a.example/') AND ad_group_ad.ad.id IS NOT NULL",
  ],
  [
    'the field with an underscore before a digit',
    'SELECT conversion_action.google_analytics_4_settings.event_name FROM conversion_action',
  ],
  [
    'the same field without that underscore',
    'SELECT conversion_action.google_analytics4_settings.event_name FROM conversion_action',
  ],
  [
    'fields with a digit in their name',
    'SELECT ad_group_ad.ad.expanded_text_ad.headline_part1, ad_group_ad.ad.expanded_text_ad.path2 FROM ad_group_ad',
  ],
  ['the account read', 'SELECT customer.id, customer.currency_code, customer.time_zone FROM customer LIMIT 1'],
  [
    'shopping_product with its campaign filter',
    "SELECT shopping_product.item_id, campaign.name FROM shopping_product WHERE shopping_product.campaign = 'customers/1/campaigns/2'",
  ],
  ['shopping_product fields only', 'SELECT shopping_product.item_id, shopping_product.title FROM shopping_product'],
  ['a reference field of the campaign FROM ad_group', 'SELECT ad_group.id, campaign.campaign_budget FROM ad_group'],
  [
    'campaign_budget FROM campaign',
    'SELECT campaign.id, campaign_budget.id, campaign_budget.amount_micros FROM campaign',
  ],
];
test('valid queries are left alone', () => {
  for (const [name, query] of valid) assert.deepEqual(found(query), {issues: [], warnings: []}, name);
});

test('a name that is not in a string is read even when the same text is in one', () => {
  const query =
    "SELECT campaign.id FROM campaign WHERE campaign.name = 'campaign.start_date' AND campaign.start_date > '2026-01-01'";
  assert.deepEqual(found(query), {issues: [[BAD, 'WHERE', 'campaign.start_date']], warnings: []});
});

// What is refused, by clause and by shape.
const refusedCases = [
  [
    'a field of the WHERE clause',
    "SELECT campaign.id FROM campaign WHERE campaign.end_date > '2026-01-01'",
    [[BAD, 'WHERE', 'campaign.end_date']],
    [],
  ],
  [
    'a field of ORDER BY, which SELECT does not name (also warned)',
    'SELECT campaign.id FROM campaign ORDER BY campaign.start_date',
    [[BAD, 'ORDER BY', 'campaign.start_date']],
    [[R1, 'ORDER BY', 'campaign.start_date']],
  ],
  ['a metric v25 lacks', 'SELECT metrics.video_views FROM campaign', [[BAD, 'SELECT', 'metrics.video_views']], []],
  [
    'SELECT before WHERE, each once',
    'SELECT campaign.start_date FROM campaign WHERE campaign.end_date IS NOT NULL',
    [
      [BAD, 'SELECT', 'campaign.start_date'],
      [BAD, 'WHERE', 'campaign.end_date'],
    ],
    [],
  ],
  [
    'a plain value has no fields',
    'SELECT campaign.status.foo FROM campaign',
    [[BAD, 'SELECT', 'campaign.status.foo']],
    [],
  ],
  [
    'a field a related resource lacks',
    'SELECT campaign.start_date FROM ad_group',
    [[BAD, 'SELECT', 'campaign.start_date']],
    [],
  ],
  [
    'one name twice is one issue',
    'SELECT campaign.start_date, campaign.start_date FROM campaign',
    [[BAD, 'SELECT', 'campaign.start_date']],
    [],
  ],
  ['lowercase keywords', 'select campaign.start_date from campaign', [[BAD, 'SELECT', 'campaign.start_date']], []],
  [
    'a nested field v25 lacks',
    'SELECT campaign.network_settings.target_nonsense FROM campaign',
    [[BAD, 'SELECT', 'campaign.network_settings.target_nonsense']],
    [],
  ],
  [
    'an issue and a warning of one query',
    "SELECT campaign.start_date FROM ad_group WHERE campaign.status = 'ENABLED'",
    [[BAD, 'SELECT', 'campaign.start_date']],
    [[R1, 'WHERE', 'campaign.status']],
  ],
];
test('a field the pinned document definitively lacks is an issue, by clause', () => {
  for (const [name, query, issues, warnings] of refusedCases) assert.deepEqual(found(query), {issues, warnings}, name);
});

test('a query with more issues than the cap reports the first of them', () => {
  const names = Array.from({length: 30}, (_, i) => 'campaign.nonsense' + i);
  const {issues} = checkGaql('SELECT ' + names.join(', ') + ' FROM campaign');
  assert.equal(issues.length, 25);
  assert.equal(issues[0].field, 'campaign.nonsense0');
});

// What is only warned about: the module cannot be sure, so it never refuses.
const warnedCases = [
  [
    'camelCase of a field',
    'SELECT campaign.startDateTime FROM campaign',
    [[BAD, 'SELECT', 'campaign.startDateTime']],
    'differs from the Google Ads v25 field campaign.start_date_time only in letters or underscores',
  ],
  [
    'capital letters of a field',
    'SELECT campaign.NAME FROM campaign',
    [[BAD, 'SELECT', 'campaign.NAME']],
    'campaign.name only in letters or underscores',
  ],
  [
    'a resource v25 does not list',
    'SELECT widget.name, widget.id FROM widget',
    [[UNMAPPED, 'FROM', 'widget']],
    'no resource named widget',
  ],
  [
    'an unknown resource in SELECT',
    'SELECT campaign.id, widget.name FROM campaign',
    [[UNMAPPED, 'SELECT', 'widget']],
    'no resource named widget',
  ],
  [
    'an unknown resource in WHERE is also a filter SELECT does not name',
    'SELECT campaign.id FROM campaign WHERE widget.size > 1',
    [
      [UNMAPPED, 'WHERE', 'widget'],
      [R1, 'WHERE', 'widget.size'],
    ],
    'no resource named widget',
  ],
  [
    'a resource in capital letters',
    'SELECT CAMPAIGN.ID FROM CAMPAIGN',
    [[UNMAPPED, 'FROM', 'CAMPAIGN']],
    'no resource named CAMPAIGN',
  ],
];
test('an unknown resource, and a name that differs only in letters or underscores, warn and never refuse', () => {
  for (const [name, query, warnings, text] of warnedCases) {
    const r = checkGaql(query);
    assert.deepEqual(r.issues, [], name);
    assert.deepEqual(r.warnings.map(triple), warnings, name);
    assert.ok(
      r.warnings.every(w => w.severity === 'warning'),
      name,
    );
    assert.ok(r.warnings[0].message.includes(text), name + ': ' + r.warnings[0].message);
  }
});

test('a rule needs its condition: the same filters are fine when SELECT names them or the resource is the queried one', () => {
  const none = {issues: [], warnings: []};
  // The filters of the first example, now selected.
  assert.deepEqual(
    found(
      "SELECT ad_group_ad.ad.id, campaign.status, ad_group.status FROM ad_group_ad WHERE campaign.status = 'ENABLED' AND ad_group.status = 'ENABLED'",
    ),
    none,
  );
  assert.deepEqual(found("SELECT ad_group.id FROM ad_group WHERE ad_group.status = 'ENABLED'"), none);
  // shopping_product: selecting its campaign without an equality filter on it still warns.
  assert.deepEqual(found('SELECT shopping_product.item_id, shopping_product.campaign FROM shopping_product').warnings, [
    [R3, 'WHERE', 'shopping_product.campaign'],
  ]);
  // The campaign's own fields in the SELECT of a query FROM ad_group are fine; only campaign_budget fields are not.
  assert.deepEqual(found('SELECT ad_group.id, campaign.id, campaign.name FROM ad_group'), none);
});

// Text the module cannot read is left to Google: no finding at all, however wrong the field.
test('text that does not read as a query is never judged', () => {
  const unreadable = [
    ['no FROM', 'SELECT campaign.start_date'],
    ['FROM before SELECT', 'FROM campaign SELECT campaign.start_date'],
    ['an unterminated string', "SELECT campaign.id FROM campaign WHERE campaign.name = 'x AND campaign.start_date > 1"],
    ['a trailing comma', 'SELECT campaign.start_date, FROM campaign'],
    ['a semicolon', 'SELECT campaign.start_date FROM campaign;'],
    ['a word after the resource', 'SELECT campaign.start_date FROM campaign c'],
    ['WHERE before FROM', 'SELECT campaign.start_date WHERE campaign.id = 1 FROM campaign'],
    ['a clause twice', 'SELECT campaign.start_date FROM campaign LIMIT 1 LIMIT 2'],
    ['a comment', 'SELECT campaign.start_date FROM campaign -- note'],
    ['a parenthesis around a field', 'SELECT (campaign.start_date) FROM campaign'],
    ['an unclosed parenthesis', 'SELECT campaign.start_date FROM campaign WHERE campaign.id IN (1, 2'],
    ['nothing', ''],
    ['spaces', '   \n '],
  ];
  for (const [name, query] of unreadable) assert.deepEqual(checkGaql(query), {issues: [], warnings: []}, name);
});

test('did_you_mean carries the close names of the message that lacks the field, with the path before them', () => {
  const near = (query, which = 'issues') => checkGaql(query)[which][0].did_you_mean;
  assert.deepEqual(near('SELECT campaign.end_date FROM campaign'), ['campaign.end_date_time']);
  assert.deepEqual(near('SELECT metrics.video_views FROM campaign'), ['metrics.video_trueview_views']);
  assert.deepEqual(near('SELECT campaign.nme FROM campaign'), ['campaign.name']);
  const headline = near('SELECT ad_group_ad.ad.responsive_search_ad.headline FROM ad_group_ad');
  assert.ok(headline.includes('ad_group_ad.ad.responsive_search_ad.headlines'), JSON.stringify(headline));
  assert.ok(headline.length <= 5);
  const resource = near('SELECT campain.name FROM campain', 'warnings');
  assert.ok(resource.includes('campaign'), JSON.stringify(resource));
  const camel = near('SELECT campaign.startDateTime FROM campaign', 'warnings');
  assert.deepEqual(camel, ['campaign.start_date_time']);
});

// ---------------------------------------------------------------------------------------------------------------------
// The seam: which plans are read, what a refusal carries, what a dry run shows, what a queryError gets.
const plan = (query, over = {}) => ({
  gateway: 'google_ads_native_action',
  action: 'google_ads_v23_google_ads_search',
  method: 'POST',
  path: '/v25/customers/1234567890/googleAds:search',
  query: {},
  body: {query},
  headers: {},
  readOnly: true,
  destructive: false,
  requiresConfirmation: false,
  accountId: '1234567890',
  evidence: 'TEST',
  warnings: [],
  ...over,
});

test('only a Google Ads search or searchStream request with a text query is read', () => {
  const query = 'SELECT campaign.id FROM campaign';
  assert.equal(gaqlQuery(plan(query)), query);
  assert.equal(gaqlQuery(plan(query, {path: '/v25/customers/1234567890/googleAds:searchStream'})), query);
  assert.equal(gaqlQuery(plan(query, {path: '/v23/customers/1234567890/googleAds:search'})), query);
  for (const [name, over] of [
    ['a GET', {method: 'GET'}],
    ['another gateway', {gateway: 'meta_native_action'}],
    ['a special transport', {specialTransport: 'upload'}],
    ['a mutate', {path: '/v25/customers/1234567890/googleAds:mutate'}],
    ['a longer path', {path: '/v25/customers/1234567890/googleAds:search/extra'}],
    ['another customer path', {path: '/v25/customers/1234567890/campaigns:search'}],
    ['no body', {body: undefined}],
    ['a body without a query', {body: {}}],
    ['a query that is no text', {body: {query: 5}}],
  ])
    assert.equal(gaqlQuery(plan(query, over)), undefined, name);
});

test('validateGoogleGaql refuses with INVALID_ARGUMENT, the first issue, the close names and every finding', () => {
  assert.throws(
    () => validateGoogleGaql(plan(startDate.query), {}),
    e => {
      assertRefused(e, 'INVALID_ARGUMENT', {
        message:
          /^The query names a field that Google Ads does not have, so AMCP did not send it\. campaign\.start_date is not a Google Ads v25 field/,
      });
      assert.equal(e.details.field, 'campaign.start_date');
      assert.equal(e.details.clause, 'SELECT');
      assert.deepEqual(e.details.did_you_mean, ['campaign.start_date_time']);
      assert.deepEqual(e.details.gaql_issues.map(triple), startDate.issues);
      assert.equal(Object.hasOwn(e.details, 'gaql_warnings'), false);
      return true;
    },
  );
  // No close name gives an empty list, and two fields are counted.
  assert.throws(
    () => validateGoogleGaql(plan(leadFormOnly.query), {}),
    e => assertRefused(e, 'INVALID_ARGUMENT') && e.details.did_you_mean.length === 0,
  );
  assert.throws(
    () => validateGoogleGaql(plan('SELECT campaign.start_date, campaign.end_date FROM campaign'), {}),
    e =>
      assertRefused(e, 'INVALID_ARGUMENT', {message: /^The query names 2 fields that Google Ads does not have/}) &&
      e.details.gaql_issues.length === 2 &&
      e.details.field === 'campaign.start_date',
  );
  // The warnings of a refused query go with it.
  assert.throws(
    () => validateGoogleGaql(plan("SELECT campaign.start_date FROM ad_group WHERE campaign.status = 'ENABLED'"), {}),
    e => {
      assertRefused(e, 'INVALID_ARGUMENT');
      assert.deepEqual(e.details.gaql_warnings.map(triple), [[R1, 'WHERE', 'campaign.status']]);
      return true;
    },
  );
});

test('validateGoogleGaql lets through a dry run, a warned query, a clean query and any other request', () => {
  assert.doesNotThrow(() => validateGoogleGaql(plan(startDate.query), {dry_run: true}));
  for (const c of [unselectedFilter, shopping, budget])
    assert.doesNotThrow(() => validateGoogleGaql(plan(c.query), {}), c.name);
  assert.doesNotThrow(() => validateGoogleGaql(plan('SELECT campaign.id FROM campaign'), {}));
  assert.doesNotThrow(() =>
    validateGoogleGaql(plan(startDate.query, {path: '/v25/customers/1234567890/googleAds:mutate'}), {}),
  );
  assert.doesNotThrow(() => validateGoogleGaql(plan(startDate.query, {gateway: 'meta_native_action'}), {}));
});

test('googleGaqlPreview shows the findings of a search request and nothing of another', () => {
  const shown = googleGaqlPreview(plan(unselectedFilter.query));
  assert.deepEqual(shown.gaql_issues, []);
  assert.deepEqual(shown.gaql_warnings.map(triple), unselectedFilter.warnings);
  assert.deepEqual(googleGaqlPreview(plan(startDate.query)).gaql_issues.map(triple), startDate.issues);
  assert.equal(googleGaqlPreview(plan(startDate.query, {method: 'GET'})), undefined);
  assert.equal(
    googleGaqlPreview(plan(startDate.query, {path: '/v25/customers/1234567890/googleAds:mutate'})),
    undefined,
  );
});

test('googleGaqlSafeError adds the local findings to a Google queryError and to nothing else', () => {
  const queryError = () =>
    new MirrorError(
      'UPSTREAM_ERROR',
      'Platform returned HTTP 400.',
      {provider_errors: [{code: 'QUERY_ERROR', enum: 'EXPECTED_REFERENCED_FIELD_IN_SELECT_CLAUSE'}]},
      400,
    );
  const e = queryError();
  assert.equal(googleGaqlSafeError(plan(unselectedFilter.query), e), e, 'the same error, completed');
  assert.deepEqual(e.details.gaql_issues.map(triple), unselectedFilter.warnings);
  assert.equal(e.details.provider_errors[0].code, 'QUERY_ERROR', 'what Google said is kept');
  // Issues come before warnings.
  const both = queryError();
  googleGaqlSafeError(plan("SELECT campaign.start_date FROM ad_group WHERE campaign.status = 'ENABLED'"), both);
  assert.deepEqual(
    both.details.gaql_issues.map(f => f.severity),
    ['error', 'warning'],
  );
  // Not a query error, not a search, not a MirrorError, a query with no finding: the error is returned as it was.
  const other = new MirrorError(
    'UPSTREAM_ERROR',
    'x',
    {provider_errors: [{code: 'REQUEST_ERROR', enum: 'UNKNOWN'}]},
    400,
  );
  const bare = new MirrorError('UPSTREAM_ERROR', 'x', {}, 400);
  for (const [name, error, p] of [
    ['another family', other, plan(startDate.query)],
    ['no rows', bare, plan(startDate.query)],
    ['a mutate', queryError(), plan(startDate.query, {path: '/v25/customers/1234567890/googleAds:mutate'})],
    ['a clean query', queryError(), plan('SELECT campaign.id FROM campaign')],
  ]) {
    const before = JSON.stringify(error.details);
    assert.equal(googleGaqlSafeError(p, error), error, name);
    assert.equal(JSON.stringify(error.details), before, name);
  }
  const plain = new Error('boom');
  assert.equal(googleGaqlSafeError(plan(startDate.query), plain), plain);
  assert.equal(googleGaqlSafeError(plan(startDate.query), 'boom'), 'boom');
});

// ---------------------------------------------------------------------------------------------------------------------
// Through the service, with a fake Google that counts what reaches it.
const actor = {tenantId: 'gaql', userId: 'operator', role: 'operator'};
const rows = Array.from({length: 2}, (_, i) => ({campaign: {id: String(1000 + i), name: 'Campaign ' + i}}));
function setup(respond = () => Response.json({results: rows})) {
  const store = new Store(':memory:', Buffer.alloc(32, 7).toString('base64'));
  store.putConnection(
    {...actor, role: 'admin'},
    {
      id: 'g',
      tenantId: actor.tenantId,
      gateway: 'google_ads_native_action',
      accounts: ['123'],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic',
      scopes: ['https://www.googleapis.com/auth/adwords'],
    },
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  const sent = [],
    urls = [];
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(
      async (url, init) => {
        urls.push(String(url));
        sent.push(String(init?.body));
        return respond();
      },
      undefined,
      undefined,
      undefined,
      10000,
    ),
    undefined,
    {allowWrites: false, requireBeforeState: true, maxBudgetChange: 0},
  );
  return {store, sent, urls, service};
}
// The client's call in a profile: legacy is the default, v2 names the arguments of the call as its own (as the MCP layer does).
const call = (x, args, profile = 'legacy') => {
  const input = {action: 'SEARCH', account_id: '123', ...args};
  return profile === 'v2'
    ? withContractProfile(profile, () => x.service.call('google_ads_native_action', input, actor), input)
    : x.service.call('google_ads_native_action', input, actor);
};
const search = (x, query, extra = {}, profile) => call(x, {payload: {query}, ...extra}, profile);
const googleFailure = (family, value) => ({
  error: {
    code: 400,
    message: 'Request contains an invalid argument.',
    status: 'INVALID_ARGUMENT',
    details: [
      {
        '@type': 'type.googleapis.com/google.ads.googleads.v25.errors.GoogleAdsFailure',
        errors: [{errorCode: {[family]: value}, message: 'Synthetic.'}],
        requestId: 'synthetic-request',
      },
    ],
  },
});

for (const profile of ['legacy', 'v2']) {
  test(
    'a query that names a field v25 lacks is refused with the field, the clause and the close names, and nothing is sent (' +
      profile +
      ')',
    async t => {
      const x = setup();
      t.after(() => x.store.close());
      for (const c of [startDate, leadFormOnly]) {
        const r = await search(x, c.query, {}, profile);
        assertRefused(r, 'INVALID_ARGUMENT', {message: /is not a Google Ads v25 field/});
        assert.equal(r.error.details.field, c.issues[0][2]);
        assert.equal(r.error.details.clause, 'SELECT');
        assert.deepEqual(r.error.details.gaql_issues.map(triple), c.issues);
      }
      const r = await search(x, startDate.query, {}, profile);
      assert.deepEqual(r.error.details.did_you_mean, ['campaign.start_date_time']);
      assert.equal(x.sent.length, 0, 'the refused queries made no request');
    },
  );
}

test('a query that selects a message is refused with the rule, the field and the clause, and nothing is sent (RMF M.98)', async t => {
  const x = setup();
  t.after(() => x.store.close());
  const r = await search(x, 'SELECT campaign.id, campaign.maximize_conversions FROM campaign');
  assertRefused(r, 'INVALID_ARGUMENT', {
    message:
      /^The query has a problem that Google Ads refuses, so AMCP did not send it\. campaign\.maximize_conversions is a message of Google Ads v25/,
  });
  assert.equal(r.error.details.field, 'campaign.maximize_conversions');
  assert.equal(r.error.details.clause, 'SELECT');
  assert.deepEqual(r.error.details.gaql_issues.map(triple), [
    ['PROHIBITED_FIELD_IN_SELECT_CLAUSE', 'SELECT', 'campaign.maximize_conversions'],
  ]);
  assert.equal(x.sent.length, 0, 'the refused query made no request');
  // Its fields are no problem: the same query with them is sent.
  const fine = await search(x, 'SELECT campaign.id, campaign.maximize_conversions.target_cpa_micros FROM campaign');
  assert.equal(fine.success, true, JSON.stringify(fine).slice(0, 300));
  assert.equal(x.sent.length, 1);
});

test('the same refusal for the native search action and for searchStream', async t => {
  const x = setup(() => Response.json([{results: rows}]));
  t.after(() => x.store.close());
  for (const action of ['google_ads_v23_google_ads_search', 'google_ads_v23_google_ads_search_stream']) {
    const r = await call(x, {action, payload: {query: startDate.query}});
    assertRefused(r, 'INVALID_ARGUMENT', {message: /campaign\.start_date is not a Google Ads v25 field/});
    assert.equal(r.error.details.field, 'campaign.start_date', action);
  }
  assert.equal(x.sent.length, 0);
});

test('a query AMCP builds from a legacy list read is read too: a field the caller asked for that v25 lacks is refused', async t => {
  const x = setup();
  t.after(() => x.store.close());
  const r = await call(x, {action: 'FETCH_CAMPAIGNS', payload: {fields: ['campaign.id', 'campaign.start_date']}});
  assertRefused(r, 'INVALID_ARGUMENT', {message: /campaign\.start_date is not a Google Ads v25 field/});
  assert.equal(r.error.details.field, 'campaign.start_date');
  assert.equal(x.sent.length, 0);
  const ok = await call(x, {action: 'FETCH_CAMPAIGNS', payload: {limit: 2}});
  assert.equal(ok.success, true, JSON.stringify(ok).slice(0, 400));
  assert.equal(x.sent.length, 1);
});

test('dry_run shows the issues and the warnings beside the request it does not send, with no network request', async t => {
  const x = setup();
  t.after(() => x.store.close());
  const refused = await search(x, startDate.query, {dry_run: true});
  assert.equal(refused.success, true, JSON.stringify(refused).slice(0, 400));
  assert.equal(refused.data.executed, false);
  assert.deepEqual(refused.data.gaql_issues.map(triple), startDate.issues);
  assert.deepEqual(refused.data.gaql_warnings, []);
  const warned = await search(x, unselectedFilter.query, {dry_run: true});
  assert.equal(warned.success, true, JSON.stringify(warned).slice(0, 400));
  assert.deepEqual(warned.data.gaql_issues, []);
  assert.deepEqual(warned.data.gaql_warnings.map(triple), unselectedFilter.warnings);
  const clean = await search(x, 'SELECT campaign.id FROM campaign', {dry_run: true});
  assert.deepEqual([clean.data.gaql_issues, clean.data.gaql_warnings], [[], []]);
  const stream = await call(x, {
    action: 'google_ads_v23_google_ads_search_stream',
    payload: {query: shopping.query},
    dry_run: true,
  });
  assert.match(stream.data.request.path, /googleAds:searchStream$/);
  assert.deepEqual(stream.data.gaql_warnings.map(triple), shopping.warnings);
  assert.equal(x.sent.length, 0, 'a dry run sends nothing');
});

test('a warned query is sent as written, and a read that succeeds is not annotated', async t => {
  const x = setup();
  t.after(() => x.store.close());
  for (const c of [unselectedFilter, shopping, budget]) {
    const r = await search(x, c.query);
    assert.equal(r.success, true, c.name + ': ' + JSON.stringify(r).slice(0, 400));
    assert.equal(Object.hasOwn(r.data, 'gaql_issues'), false, c.name);
    assert.equal(Object.hasOwn(r.data, 'gaql_warnings'), false, c.name);
  }
  assert.equal(x.sent.length, 3);
  assert.equal(JSON.parse(x.sent[0]).query, unselectedFilter.query);
  const widget = await search(x, 'SELECT widget.name FROM widget');
  assert.equal(widget.success, true, 'an unknown resource is left to Google: ' + JSON.stringify(widget).slice(0, 300));
  assert.equal(x.sent.length, 4);
  const stream = setup(() => Response.json([{results: rows}]));
  t.after(() => stream.store.close());
  await call(stream, {
    action: 'google_ads_v23_google_ads_search_stream',
    payload: {query: 'SELECT campaign.id FROM campaign'},
  });
  assert.equal(stream.urls.length, 1);
  assert.match(new URL(stream.urls[0]).pathname, /googleAds:searchStream$/);
});

test('when Google still answers with a queryError, the local findings come with the refusal as details.gaql_issues', async t => {
  const x = setup(() => Response.json(googleFailure('queryError', R1), {status: 400}));
  t.after(() => x.store.close());
  const r = await search(x, unselectedFilter.query);
  assertRefused(r, 'UPSTREAM_ERROR');
  assert.equal(x.sent.length, 1, 'Google was asked once');
  assert.equal(r.error.details.provider_errors[0].code, 'QUERY_ERROR');
  assert.equal(r.error.details.provider_errors[0].enum, R1);
  assert.deepEqual(r.error.details.gaql_issues.map(triple), unselectedFilter.warnings);
});

test('another Google refusal, and a queryError of a query the local pass finds nothing in, carry no gaql_issues', async t => {
  const other = setup(() => Response.json(googleFailure('requestError', 'UNKNOWN'), {status: 400}));
  t.after(() => other.store.close());
  const r = await search(other, unselectedFilter.query);
  assertRefused(r, 'UPSTREAM_ERROR');
  assert.equal(Object.hasOwn(r.error.details, 'gaql_issues'), false);
  const none = setup(() => Response.json(googleFailure('queryError', R1), {status: 400}));
  t.after(() => none.store.close());
  const clean = await search(none, 'SELECT campaign.id FROM campaign');
  assertRefused(clean, 'UPSTREAM_ERROR');
  assert.equal(Object.hasOwn(clean.error.details, 'gaql_issues'), false);
});

// ---------------------------------------------------------------------------------------------------------------------
// The table: generated from the pinned document, and true to it.
const pinned = JSON.parse(fs.readFileSync('.mirror/VENDOR/google-ads-v25.json', 'utf8')).document.schemas;
const prefix = 'GoogleAdsGoogleadsV25';
const snake = name => name.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
const lowerFirst = name => name.replace(/^[A-Z]/, c => c.toLowerCase());
// Google names the message YouTubeVideoUpload and the GAQL resource youtube_video_upload (the legacy adapter queries it).
const gaqlName = name => (name === 'you_tube_video_upload' ? 'youtube_video_upload' : name);

test('the checked-in field table is what the generator makes of the pinned document', () => {
  assert.equal(fs.readFileSync(tablePath, 'utf8'), googleGaqlFieldsArtifact());
  const table = JSON.parse(fs.readFileSync(tablePath, 'utf8'));
  assert.equal(table.api_version, 'v25');
  assert.equal(table.source, '.mirror/VENDOR/google-ads-v25.json');
  assert.ok(Object.keys(table.roots).length >= 200, 'resources, metrics and segments');
  assert.ok(Object.hasOwn(table.roots, 'metrics') && Object.hasOwn(table.roots, 'segments'));
  assert.ok(Object.hasOwn(table.roots, 'youtube_video_upload'), 'the resource is spelled as GAQL spells it');
  assert.ok(!Object.hasOwn(table.roots, 'you_tube_video_upload'));
});

test('the five owner examples agree with the pinned document itself, not only with the table', () => {
  const campaign = pinned[prefix + 'Resources__Campaign'].properties;
  assert.ok('startDateTime' in campaign && 'endDateTime' in campaign);
  assert.ok(!('startDate' in campaign) && !('endDate' in campaign));
  assert.ok(!('leadFormOnly' in pinned[prefix + 'Common__DemandGenMultiAssetAdInfo'].properties));
  const metrics = pinned[prefix + 'Common__Metrics'].properties;
  assert.ok('videoTrueviewViews' in metrics && !('videoViews' in metrics));
  assert.ok('campaign' in pinned[prefix + 'Resources__ShoppingProduct'].properties);
  assert.ok('campaignBudget' in campaign);
});

// r25-google-rmf-fixes-2 (RMF M.98, 2026-12-10): Google refuses a message that holds a value in SELECT (PROHIBITED_FIELD_IN_SELECT_CLAUSE) and selects a list
// of messages, so the property of this test is kept for every field Google can select and made stricter for the rest: a field the document gives a
// `$ref` that holds a value (and that the generator does not list as selectable) is refused, one by one, as that rule.
test('every top-level field of every v25 resource, of metrics and of segments is accepted unless it is one message that holds a value, which is refused in SELECT', () => {
  const sets = Object.keys(pinned)
    .filter(name => name.startsWith(prefix + 'Resources__'))
    .map(name => [gaqlName(snake(lowerFirst(name.slice((prefix + 'Resources__').length)))), pinned[name], null]);
  sets.push(
    ['metrics', pinned[prefix + 'Common__Metrics'], 'campaign'],
    ['segments', pinned[prefix + 'Common__Segments'], 'campaign'],
  );
  let total = 0,
    messages = 0;
  for (const [root, schema, from] of sets) {
    const fields = Object.entries(schema.properties ?? {}).map(([key, property]) => [
        root + '.' + snake(key),
        !!property.$ref && docHoldsValue(property.$ref) && !selectableMessages.includes(root + '.' + snake(key)),
      ]),
      names = fields.filter(([, refused]) => !refused).map(([name]) => name),
      single = fields.filter(([, refused]) => refused).map(([name]) => name),
      // A finding shows a field of at most 64 characters, and two shown alike are one finding.
      shown = name => (name.length <= 64 ? name : name.slice(0, 61) + '...');
    total += fields.length;
    const r = checkGaql('SELECT ' + names.join(', ') + ' FROM ' + (from ?? root));
    const bad = [...r.issues, ...r.warnings.filter(w => w.rule === BAD || w.rule === UNMAPPED)];
    assert.deepEqual(
      bad.map(f => f.field),
      [],
      root,
    );
    // Twenty at a time: a query reports at most 25 findings of one kind.
    for (let i = 0; i < single.length; i += 20) {
      const chunk = single.slice(i, i + 20);
      assert.deepEqual(
        checkGaql('SELECT ' + chunk.join(', ') + ' FROM ' + (from ?? root)).issues.map(f => f.rule + ' ' + f.field),
        [...new Set(chunk.map(shown))].map(name => 'PROHIBITED_FIELD_IN_SELECT_CLAUSE ' + name),
        root,
      );
      messages += chunk.length;
    }
  }
  assert.ok(
    sets.length >= 250 && total >= 2000 && messages >= 300,
    sets.length + ' roots, ' + total + ' fields, ' + messages + ' messages',
  );
});

// A synthetic document, small but for the hundred resources the generator wants, to show what the generator does with it.
function miniDocument({without = []} = {}) {
  const schemas = {
    [prefix + 'Resources__Campaign']: {
      properties: {
        name: {type: 'string'},
        networkSettings: {$ref: prefix + 'Common__NetworkSettings'},
        tags: {type: 'array', items: {$ref: prefix + 'Common__Tag'}},
        googleAnalytics4Settings: {$ref: prefix + 'Common__Tag'},
      },
    },
    [prefix + 'Common__NetworkSettings']: {properties: {targetSearch: {type: 'boolean'}}},
    [prefix + 'Common__Tag']: {properties: {label: {type: 'string'}, parent: {$ref: prefix + 'Common__Tag'}}},
    [prefix + 'Common__Metrics']: {properties: {clicks: {type: 'string'}}},
    [prefix + 'Common__Segments']: {properties: {date: {type: 'string'}}},
    [prefix + 'Resources__YouTubeVideoUpload']: {properties: {videoId: {type: 'string'}}},
  };
  for (let i = 0; i < 100; i++) schemas[prefix + 'Resources__Filler' + i] = {properties: {id: {type: 'string'}}};
  for (const key of without) delete schemas[prefix + 'Resources__Campaign'].properties[key];
  return {schemas};
}
test('the generator builds a message graph in snake_case, with a shared message once and a cycle closed', () => {
  const {roots, messages} = gaqlFieldTable(miniDocument(), 'v25');
  assert.ok(['campaign', 'metrics', 'segments', 'filler0', 'filler99'].every(name => Object.hasOwn(roots, name)));
  assert.ok(Object.hasOwn(roots, 'youtube_video_upload') && !Object.hasOwn(roots, 'you_tube_video_upload'));
  assert.deepEqual(messages[roots.youtube_video_upload - 1], {video_id: 0});
  const campaign = messages[roots.campaign - 1];
  assert.deepEqual(Object.keys(campaign), ['google_analytics_4_settings', 'name', 'network_settings', 'tags']);
  assert.equal(campaign.name, 0, 'a value has no message');
  assert.ok(campaign.network_settings > 0, 'one message is its index');
  assert.ok(campaign.tags < 0, 'a list of messages is the negative of the index of its message');
  assert.equal(-campaign.tags, campaign.google_analytics_4_settings, 'a message reached twice is one entry');
  assert.deepEqual(messages[campaign.network_settings - 1], {target_search: 0});
  const tag = messages[campaign.google_analytics_4_settings - 1];
  assert.equal(tag.parent, campaign.google_analytics_4_settings, 'a message that holds itself points at itself');
  assert.equal(
    JSON.stringify(gaqlFieldTable(miniDocument(), 'v25')),
    JSON.stringify({roots, messages}),
    'deterministic',
  );
});

test('the generator refuses a document that is too small, lacks the one underscore-before-digit field, or names a missing schema', () => {
  assert.throws(
    () => gaqlFieldTable({schemas: {[prefix + 'Common__Metrics']: {}}}, 'v25'),
    /lists 0 Google Ads resources/,
  );
  assert.throws(
    () => gaqlFieldTable(miniDocument({without: ['googleAnalytics4Settings']}), 'v25'),
    /underscoreBeforeDigit/,
  );
  const dangling = miniDocument();
  dangling.schemas[prefix + 'Resources__Campaign'].properties.broken = {$ref: prefix + 'Common__Missing'};
  assert.throws(
    () => gaqlFieldTable(dangling, 'v25'),
    /references a missing schema: GoogleAdsGoogleadsV25Common__Missing/,
  );
  assert.throws(() => gaqlFieldTable({}, 'v25'), /has no schemas/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Parity: every query AMCP builds validates clean, and the test fails when one names a field v25 lacks.
const table = JSON.parse(fs.readFileSync(tablePath, 'utf8'));
const roots = new Set(Object.keys(table.roots));
const placeholder = '__x__';
// One pass over a source text: a string or template literal is kept, a comment dropped (so a comment's backticks open nothing).
const lexical = /('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\[\s\S])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
const wholePath = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
const dottedWord = /(?<![\w.])([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+)(?![\w.(])/g;
const count = (text, pattern) => (text.match(pattern) ?? []).length;
// A literal that stops where the code goes on (`IN (`, `= '`) is closed so that it reads as a query.
const complete = query =>
  query +
  (count(query, /(?<!\\)'/g) % 2 ? "'" : '') +
  ')'.repeat(Math.max(0, count(query, /\(/g) - count(query, /\)/g)));
const dottedWords = query => [...query.replace(/'(?:[^'\\]|\\.)*'/g, "''").matchAll(dottedWord)].map(m => m[1]);
/** The GAQL queries written as text in a source file (a template's `${}` is a placeholder), and its whole-literal field paths. */
function scanSource(text) {
  const out = {queries: [], paths: []};
  if (!/\bSELECT\b/.test(text)) return out;
  for (const m of text.matchAll(lexical)) {
    const literal = m[1];
    if (literal === undefined) continue;
    const raw = literal.slice(1, -1);
    if (wholePath.test(raw) && roots.has(raw.split('.')[0])) out.paths.push(raw);
    const from = /\bFROM\s+(?:([a-z_][a-z0-9_]*)|\$\{)/i.exec(raw);
    if (!from || !/\bSELECT\b/i.test(raw)) continue;
    const template = literal[0] === '`';
    let body = raw;
    if (template) while (/\$\{[^{}]*\}/.test(body)) body = body.replace(/\$\{[^{}]*\}/g, placeholder);
    body = body.replace(/\\[nrt]/g, ' ');
    // The resource names a GAQL resource, or is a placeholder in a query that selects GAQL fields.
    if (from[1] ? roots.has(from[1]) : template && dottedWords(body).some(w => roots.has(w.split('.')[0])))
      out.queries.push(complete(body));
  }
  return out;
}
/** What is wrong with a query's fields: an issue, a near miss, or a resource v25 does not list (never a rule warning). */
function fieldProblems(query) {
  const {issues, warnings} = checkGaql(query);
  return [...issues, ...warnings.filter(w => w.rule === BAD || w.rule === UNMAPPED)]
    .filter(f => !f.field.includes(placeholder))
    .map(f => f.rule + ' ' + f.clause + ' ' + f.field);
}
const queryProblems = query => [
  ...fieldProblems(query),
  ...dottedWords(query).flatMap(word => fieldProblems('SELECT ' + word + ' FROM ' + word.split('.')[0])),
];
// Strings that look like a path from a resource and are not one, with the reason.
const notFieldPaths = {
  'audience.audience': 'a field of asset_group_signal, written relative to it in src/google-configuration-writes.ts',
};

test('every query AMCP writes as text, and every GAQL field path beside one, names a field of v25', () => {
  const stats = {files: 0, queries: 0, paths: 0};
  const problems = [];
  for (const name of fs
    .readdirSync('src')
    .filter(n => n.endsWith('.ts'))
    .sort()) {
    const {queries, paths} = scanSource(fs.readFileSync('src/' + name, 'utf8'));
    if (!queries.length) continue;
    stats.files++;
    for (const query of queries) {
      stats.queries++;
      for (const p of new Set(queryProblems(query))) problems.push(name + ': ' + p + ' in ' + query.slice(0, 90));
    }
    // The field arrays of a file that builds queries (`['campaign.id', 'metrics.clicks']`) are read one by one.
    for (const path of paths) {
      if (Object.hasOwn(notFieldPaths, path)) continue;
      stats.paths++;
      for (const p of fieldProblems('SELECT ' + path + ' FROM ' + path.split('.')[0])) problems.push(name + ': ' + p);
    }
  }
  assert.deepEqual(problems, [], 'name a field v25 has, or add the text to notFieldPaths with its reason');
  // A scan that finds nothing proves nothing.
  assert.ok(stats.files >= 35, JSON.stringify(stats));
  assert.ok(stats.queries >= 90, JSON.stringify(stats));
  assert.ok(stats.paths >= 150, JSON.stringify(stats));
});

test('the scan would fail on a query or a field array that names a field v25 lacks', () => {
  const bad = scanSource(
    [
      "const a = 'SELECT campaign.id, campaign.start_date FROM campaign';",
      "const b = `SELECT ${list} FROM campaign WHERE metrics.video_views > 0 AND segments.date BETWEEN '${since}' AND '${until}'`;",
      "const c = ['campaign.id', 'ad_group_ad.ad.demand_gen_multi_asset_ad.lead_form_only'];",
      "// const d = 'SELECT campaign.end_date FROM campaign';",
      "const e = 'SELECT a.seq FROM audit a';",
      "const f = 'SELECT campaign.id FROM campaign WHERE campaign.id IN (';",
    ].join('\n'),
  );
  assert.equal(
    bad.queries.length,
    3,
    'the SQL is not a query, the comment is not code: ' + JSON.stringify(bad.queries),
  );
  const named = new Set(bad.queries.flatMap(queryProblems).map(p => p.split(' ').at(-1)));
  assert.deepEqual([...named].sort(), ['campaign.start_date', 'metrics.video_views']);
  assert.deepEqual(bad.paths, ['campaign.id', 'ad_group_ad.ad.demand_gen_multi_asset_ad.lead_form_only']);
  assert.deepEqual(fieldProblems('SELECT ' + bad.paths[1] + ' FROM ad_group_ad'), [
    'UNRECOGNIZED_FIELD SELECT ad_group_ad.ad.demand_gen_multi_asset_ad.lead_form_only',
  ]);
});

// The queries a caller never writes: AMCP's legacy adapter builds them from a name and a few arguments.
test('every query the legacy adapter builds, for every alias and a spread of arguments, names fields of v25', () => {
  const compiler = new Compiler(new Registry());
  const dates = {start_date: '2026-01-01', end_date: '2026-01-31'};
  const ids = {campaign_id: '111', ad_group_id: '222', ad_id: '333', shared_set_id: '444', entity_id: '555'};
  const payloads = [
    {},
    dates,
    {...ids, ...dates},
    {scope: 'customer'},
    {scope: 'campaign'},
    {scope: 'ad_group'},
    {...dates, fields: ['campaign.id', 'metrics.clicks']},
  ];
  const queries = new Set(),
    problems = [];
  for (const {action} of googleLegacyCoverage().entries)
    for (const payload of payloads) {
      let built;
      try {
        built = compiler.compile(
          'google_ads_native_action',
          {action, account_id: '1234567890', payload},
          strictOptions,
        );
      } catch {
        continue;
      }
      const query = gaqlQuery(built);
      if (query === undefined || queries.has(query)) continue;
      queries.add(query);
      for (const p of fieldProblems(query)) problems.push(action + ': ' + p + ' in ' + query.slice(0, 90));
    }
  assert.deepEqual(problems, []);
  assert.ok(queries.size >= 10, 'the loop reaches the queries: ' + queries.size);
  // The loop would see a field the caller names that v25 lacks.
  const planted = compiler.compile(
    'google_ads_native_action',
    {action: 'FETCH_CAMPAIGNS', account_id: '1234567890', payload: {fields: ['campaign.id', 'campaign.start_date']}},
    strictOptions,
  );
  assert.deepEqual(fieldProblems(gaqlQuery(planted)), ['UNRECOGNIZED_FIELD SELECT campaign.start_date']);
});

// The report collection builds one campaign query from the requested native metrics, and one account read.
const reportActor = {tenantId: 'gaql-reports', userId: 'owner', role: 'admin'};
async function reportQueries(nativeMetrics) {
  const store = new Store(':memory:', Buffer.alloc(32, 8).toString('base64'));
  store.putConnection(
    reportActor,
    {
      id: 'login',
      tenantId: reportActor.tenantId,
      gateway: 'google_ads_native_action',
      accounts: ['1234567890'],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  const queries = [];
  const service = {
    store,
    runPlan: async p => {
      const query = String(p.body?.query ?? '');
      queries.push(query);
      return {
        success: true,
        data: query.includes('FROM customer')
          ? {results: [{customer: {id: '1234567890', currencyCode: 'EUR', timeZone: 'UTC'}}]}
          : {results: []},
      };
    },
  };
  const reports = new NativeCampaignReports(service);
  const source = {
    platform: 'google',
    account_id: '1234567890',
    connection_id: 'login',
    native_metrics: nativeMetrics,
  };
  const range = {since: '2026-08-01', until: '2026-08-07'};
  try {
    for (const run of [
      () => reports.collect(source, range, reportActor),
      () => reports.collectDaily(source, range, reportActor),
    ])
      try {
        await run();
      } catch {
        // The query went out before the answer was read; the answer here is empty.
      }
  } finally {
    store.close();
  }
  return queries;
}
test('the reports AMCP collects ask for fields of v25, with every native metric it suggests', async () => {
  const queries = await reportQueries(nativeMetricExamples.google);
  const campaign = queries.filter(q => q.includes('FROM campaign'));
  assert.ok(
    campaign.length >= 2,
    'a period query and a daily query: ' + JSON.stringify(queries.map(q => q.slice(0, 40))),
  );
  assert.ok(
    campaign.every(q => nativeMetricExamples.google.every(m => q.includes(m))),
    'every suggested metric is asked for',
  );
  assert.ok(
    campaign.some(q => q.includes('segments.date,')),
    'the daily query segments by date',
  );
  for (const query of queries) assert.deepEqual(fieldProblems(query), [], query.slice(0, 120));
  // A metric v25 lacks is seen.
  const planted = await reportQueries(['metrics.video_views']);
  assert.deepEqual(
    planted.flatMap(fieldProblems).filter((p, i, all) => all.indexOf(p) === i),
    ['UNRECOGNIZED_FIELD SELECT metrics.video_views'],
  );
});
