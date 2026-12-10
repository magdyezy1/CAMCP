// R2.5 r25-google-rmf-fixes-2, RMF M.98 (field report, 2026-12-10): a campaign update with `update_mask: "maximize_conversions"` made AMCP's own
// state read select the message `campaign.maximize_conversions`, and Google answered HTTP 400 QUERY_ERROR PROHIBITED_FIELD_IN_SELECT_CLAUSE.
// The pinned v25 document says which field is one message ($ref) and which a list of messages (items.$ref, selectable: AMCP selects
// campaign.url_custom_parameters live); the generated table keeps the difference. The document cannot say which message Google refuses, so the
// rule is the one the public v23 field tables of the repository bear out (tests/fixtures/google-*-fields-v23.json: 626 rows): they list the
// values under every message that holds one and never the message, except keyword_plan.forecast_period; they list a message with no field, or
// with lists only, as selectable in some cases. The validator refuses a message that holds a value in SELECT and leaves the others to Google, and
// `gaqlMessageLeaves` gives the selectable fields under a message for the one reader that has only a mask path (src/google-state-reads.ts).
// Every expectation here is read from the pinned document and the public tables by tests/helpers/google-pinned-fields.mjs, never from the generated table.
// Synthetic; nothing reaches Google.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as gaql from '../dist/src/google-gaql.js';
import {checkGaql} from '../dist/src/google-gaql.js';
import {googleStateReads} from '../dist/src/google-state-reads.js';
import {keywordPlanResources} from '../dist/src/google-keyword-plan-writes.js';
import {googleConfigurationContracts} from '../dist/src/google-configuration-writes.js';
import {googleCampaignBidStrategyFields} from '../dist/src/google-campaign-bid-modifiers.js';
import {compileEntityRead} from '../dist/src/workflows.js';
import {output as tablePath, selectableMessages} from '../tools/google-gaql-fields.mjs';
import {
  docHoldsValue,
  docLeaves,
  kindOf,
  messageSchemaAt,
  messagesOf,
  officialRows,
  pinned,
  prefix,
  resourceSchema,
  rootSchemaName,
  snake,
} from './helpers/google-pinned-fields.mjs';

const PROHIBITED = 'PROHIBITED_FIELD_IN_SELECT_CLAUSE';
const table = JSON.parse(fs.readFileSync(tablePath, 'utf8'));
const issuesOf = query => checkGaql(query).issues.map(i => [i.rule, i.clause, i.field]);

test('the generated table says, for every field of every root, what the pinned document says: a message, a list of messages or a value', () => {
  const seen = new Set(),
    wrong = [];
  let lists = 0;
  const visit = (schemaName, id) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const [key, property] of Object.entries(pinned[schemaName].properties ?? {})) {
      const field = snake(key),
        want = property.$ref ? 1 : property.items?.$ref ? -1 : 0,
        got = table.messages[id - 1][field];
      if (got === undefined || Math.sign(got) !== want) wrong.push(schemaName + '.' + key + ' ' + got + ' not ' + want);
      else if (want) {
        if (want < 0) lists++;
        visit(property.$ref ?? property.items.$ref, Math.abs(got));
      }
    }
  };
  for (const [root, id] of Object.entries(table.roots)) visit(rootSchemaName(root), id);
  assert.deepEqual(wrong.slice(0, 10), []);
  assert.ok(seen.size > 700 && lists > 100, seen.size + ' messages, ' + lists + ' lists');
});

test('a message that holds a value, in SELECT, is an issue of the rule Google answers; its fields, a list, a message with no value and a value are not', () => {
  assert.deepEqual(issuesOf('SELECT campaign.id, campaign.maximize_conversions FROM campaign'), [
    [PROHIBITED, 'SELECT', 'campaign.maximize_conversions'],
  ]);
  assert.deepEqual(issuesOf('SELECT campaign.network_settings, campaign.shopping_setting FROM campaign'), [
    [PROHIBITED, 'SELECT', 'campaign.network_settings'],
    [PROHIBITED, 'SELECT', 'campaign.shopping_setting'],
  ]);
  // A message inside a message, and a message of a related resource.
  assert.deepEqual(issuesOf('SELECT ad_group_ad.ad.responsive_search_ad, campaign.shopping_setting FROM ad_group_ad'), [
    [PROHIBITED, 'SELECT', 'ad_group_ad.ad.responsive_search_ad'],
    [PROHIBITED, 'SELECT', 'campaign.shopping_setting'],
  ]);
  // A message that holds only messages holds a value through them.
  assert.deepEqual(issuesOf('SELECT campaign.video_campaign_settings FROM campaign'), [
    [PROHIBITED, 'SELECT', 'campaign.video_campaign_settings'],
  ]);
  for (const query of [
    'SELECT campaign.maximize_conversions.target_cpa_micros, campaign.maximize_conversions.cpc_bid_ceiling_micros FROM campaign',
    // Lists of messages: AMCP selects these in its own reads, and Google returns them.
    'SELECT campaign.url_custom_parameters, campaign.frequency_caps FROM campaign',
    'SELECT ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions FROM ad_group_ad',
    'SELECT campaign.id, campaign.name, campaign.bidding_strategy_type, campaign.network_settings.target_google_search FROM campaign',
    // The five messages the public v23 tables list as selectable: three hold no value, one holds only a list, and keyword_plan.forecast_period
    // is the one that holds a value and is listed by the generator (its fields are not in the tables).
    'SELECT keyword_plan.forecast_period FROM keyword_plan',
    'SELECT audience.exclusion_dimension FROM audience',
    'SELECT bidding_strategy.enhanced_cpc FROM bidding_strategy',
    'SELECT asset.book_on_google_asset FROM asset',
    'SELECT asset_group_listing_group_filter.path FROM asset_group_listing_group_filter',
    // A message with no field or with lists only has no value to ask for instead: left to Google, which lists some of these as selectable.
    'SELECT campaign.manual_cpm, campaign.manual_cpv, campaign.targeting_setting FROM campaign',
  ])
    assert.deepEqual(issuesOf(query), [], query);
});

test('the finding of a message in SELECT says what Google answers, and the fix names its fields', () => {
  const [issue] = checkGaql('SELECT campaign.maximize_conversions FROM campaign').issues;
  assert.equal(issue.severity, 'error');
  assert.equal(issue.rule, PROHIBITED);
  assert.equal(issue.clause, 'SELECT');
  assert.equal(issue.field, 'campaign.maximize_conversions');
  assert.match(issue.message, /^campaign\.maximize_conversions is a message of Google Ads v25, not a value/);
  assert.match(issue.message, /Google answers PROHIBITED_FIELD_IN_SELECT_CLAUSE/);
  assert.match(issue.fix, /^Select a field of it, such as campaign\.maximize_conversions\.cpc_bid_ceiling_micros/);
  // Only SELECT: a filter or an ordering on a message is left to Google, as before.
  assert.deepEqual(
    checkGaql('SELECT campaign.id FROM campaign WHERE campaign.maximize_conversions IS NOT NULL').issues,
    [],
  );
});

test('gaqlMessageLeaves: the selectable fields under one message, and nothing for a path that is not one', () => {
  assert.deepEqual(gaql.gaqlMessageLeaves('campaign.maximize_conversions'), [
    'campaign.maximize_conversions.cpc_bid_ceiling_micros',
    'campaign.maximize_conversions.cpc_bid_floor_micros',
    'campaign.maximize_conversions.target_cpa_micros',
  ]);
  assert.deepEqual(gaql.gaqlMessageLeaves('campaign.manual_cpm'), [], 'a message with no field of its own has no leaf');
  // A message the table lists as selectable is read as it is (a reader that selects it gets what the public tables document).
  assert.equal(gaql.gaqlMessageLeaves('keyword_plan.forecast_period'), undefined);
  assert.equal(gaql.gaqlMessageLeaves('campaign.maximizeConversions'), undefined, 'AMCP names are snake_case');
  // A message inside a message is entered; a list of messages is selectable as itself and is never entered.
  const rsa = gaql.gaqlMessageLeaves('ad_group_ad.ad.responsive_search_ad');
  assert.ok(rsa.includes('ad_group_ad.ad.responsive_search_ad.headlines'), rsa.join());
  assert.ok(!rsa.some(path => path.startsWith('ad_group_ad.ad.responsive_search_ad.headlines.')));
  for (const path of [
    'campaign.name', // a value
    'campaign.url_custom_parameters', // a list of messages
    'campaign.maximize_conversions.target_cpa_micros', // a value inside a message
    'campaign.no_such_field',
    'no_such_resource.name',
    'campaign', // a root is no field
    '',
  ])
    assert.equal(gaql.gaqlMessageLeaves(path), undefined, path);
});

test('for every message of every root, the leaves are what the document holds under it, and Google can select each of them', () => {
  let messages = 0;
  const wrong = [];
  for (const root of Object.keys(table.roots))
    for (const [name, schemaName] of messagesOf(root)) {
      const path = root + '.' + name,
        leaves = gaql.gaqlMessageLeaves(path);
      messages++;
      if (table.selectable_messages.includes(path)) {
        assert.equal(leaves, undefined, path);
        continue;
      }
      if (!leaves) {
        wrong.push(path + ' has no leaves');
        continue;
      }
      assert.deepEqual([...leaves].sort(), docLeaves(schemaName, path), path);
      for (let i = 0; i < leaves.length; i += 20) {
        const query =
          'SELECT ' +
          leaves.slice(i, i + 20).join(', ') +
          ' FROM ' +
          (/^(metrics|segments)$/.test(root) ? 'campaign' : root);
        if (checkGaql(query).issues.length) wrong.push(path + ': ' + issuesOf(query).join(' '));
      }
    }
  assert.deepEqual(wrong.slice(0, 10), []);
  assert.ok(messages > 300, messages + ' messages');
});

// ---------------------------------------------------------------------------------------------------------------------
// The state read of a Google update (src/google-state-reads.ts): a mask path that names a message is read through its fields.
const kinds = {
  assets: 'asset',
  campaigns: 'campaign',
  adGroups: 'ad_group',
  adGroupAds: 'ad_group_ad',
  campaignBudgets: 'campaign_budget',
  ads: 'ad',
  assetGroups: 'asset_group',
  campaignCriteria: 'campaign_criterion',
  adGroupCriteria: 'ad_group_criterion',
};
const named = new Set(['asset', 'campaign', 'ad_group', 'campaign_budget', 'ad', 'asset_group']);
function read(kind, mask) {
  const plan = {
    gateway: 'google_ads_native_action',
    action: 'synthetic',
    accountId: '123',
    method: 'POST',
    path: '/v25/customers/123/' + kind + ':mutate',
    query: {},
    headers: {},
    readOnly: false,
    destructive: false,
    requiresConfirmation: false,
    body: {operations: [{update: {resource_name: 'customers/123/' + kind + '/1'}, update_mask: mask}]},
  };
  const [first] = googleStateReads(plan, (path, query, body) => ({path, query, body}));
  const query = first.body.query;
  return {query, fields: /^SELECT (.+) FROM /.exec(query)[1].split(', ')};
}
const baseFields = resource => [resource + '.resource_name', ...(named.has(resource) ? [resource + '.name'] : [])];
/** The pinned `campaign.bidding_strategy_type` members that are also messages of the campaign: the bidding schemes. */
const schemes = Object.keys(resourceSchema('campaign').properties)
  .filter(key => resourceSchema('campaign').properties[key].$ref)
  .map(snake)
  .filter(name => resourceSchema('campaign').properties.biddingStrategyType.enum.includes(name.toUpperCase()));

test('the pinned campaign has sixteen bidding schemes: messages that are also members of its bidding_strategy_type', () => {
  assert.deepEqual(schemes.sort(), [
    'commission',
    'fixed_cpm',
    'manual_cpa',
    'manual_cpc',
    'manual_cpm',
    'manual_cpv',
    'maximize_conversion_value',
    'maximize_conversions',
    'percent_cpc',
    'target_cpa',
    'target_cpc',
    'target_cpm',
    'target_cpv',
    'target_impression_share',
    'target_roas',
    'target_spend',
  ]);
});

test('RMF M.98: a mask that names a message is read through the fields of the message, for every message of every resource the family updates', () => {
  const sizes = [],
    problems = [];
  for (const [kind, resource] of Object.entries(kinds))
    for (const [name, schemaName] of messagesOf(resource)) {
      const {query, fields} = read(kind, name),
        leaves = docLeaves(schemaName, resource + '.' + name),
        scheme = resource === 'campaign' && schemes.includes(name),
        expected = [...baseFields(resource), ...leaves, ...(scheme ? ['campaign.bidding_strategy_type'] : [])];
      sizes.push(leaves.length);
      if (JSON.stringify([...new Set(expected)].sort()) !== JSON.stringify([...fields].sort()))
        problems.push(resource + ' ' + name + ' reads ' + fields.filter(f => !expected.includes(f)).join(',') + ' not');
      if (checkGaql(query).issues.length) problems.push(resource + '.' + name + ': ' + issuesOf(query).join(' '));
    }
  assert.deepEqual(problems.slice(0, 10), []);
  assert.ok(sizes.length > 150, sizes.length + ' messages');
  // The widest message a mask of these resources can name is ad_group_ad.ad (220 fields in v25): the size of the read is the size of the message.
  assert.ok(Math.max(...sizes) < 300, Math.max(...sizes) + ' fields under one message');
});

test('RMF M.98: the exact shape of the field report, and the other mask paths of the same read', () => {
  const m98 = read('campaigns', 'maximize_conversions');
  assert.deepEqual(m98.fields, [
    'campaign.resource_name',
    'campaign.name',
    'campaign.maximize_conversions.cpc_bid_ceiling_micros',
    'campaign.maximize_conversions.cpc_bid_floor_micros',
    'campaign.maximize_conversions.target_cpa_micros',
    'campaign.bidding_strategy_type',
  ]);
  assert.equal(
    m98.query,
    "SELECT campaign.resource_name, campaign.name, campaign.maximize_conversions.cpc_bid_ceiling_micros, campaign.maximize_conversions.cpc_bid_floor_micros, campaign.maximize_conversions.target_cpa_micros, campaign.bidding_strategy_type FROM campaign WHERE campaign.resource_name IN ('customers/123/campaigns/1')",
  );
  // The camelCase spelling is the same read.
  assert.deepEqual(read('campaigns', 'maximizeConversions').fields, m98.fields);
  // A scheme with no field of its own is read through its discriminator alone.
  assert.deepEqual(read('campaigns', 'manual_cpm').fields, [
    'campaign.resource_name',
    'campaign.name',
    'campaign.bidding_strategy_type',
  ]);
  // An ordinary mask reads as before: a value, a field inside a message, a list of messages, and a mask of several paths.
  assert.deepEqual(read('campaigns', 'name').fields, ['campaign.resource_name', 'campaign.name']);
  assert.deepEqual(read('campaigns', 'status').fields, ['campaign.resource_name', 'campaign.name', 'campaign.status']);
  assert.deepEqual(read('campaigns', 'maximize_conversions.target_cpa_micros').fields, [
    'campaign.resource_name',
    'campaign.name',
    'campaign.maximize_conversions.target_cpa_micros',
  ]);
  assert.deepEqual(read('campaigns', 'network_settings.target_google_search').fields, [
    'campaign.resource_name',
    'campaign.name',
    'campaign.network_settings.target_google_search',
  ]);
  assert.deepEqual(read('campaigns', 'url_custom_parameters').fields, [
    'campaign.resource_name',
    'campaign.name',
    'campaign.url_custom_parameters',
  ]);
  assert.deepEqual(read('campaigns', 'name,maximize_conversions,status').fields, [
    'campaign.resource_name',
    'campaign.name',
    'campaign.maximize_conversions.cpc_bid_ceiling_micros',
    'campaign.maximize_conversions.cpc_bid_floor_micros',
    'campaign.maximize_conversions.target_cpa_micros',
    'campaign.bidding_strategy_type',
    'campaign.status',
  ]);
  // A mask that is no field name is still refused before any read, as before.
  assert.throws(() => read('campaigns', 'name; DROP'), /Invalid field mask/);
});

// ---------------------------------------------------------------------------------------------------------------------
// The static field lists AMCP selects: the check, which has the rule, refuses none.
test('no field list a Google read of AMCP selects names a message that Google refuses in SELECT', () => {
  const lists = [
    ['googleCampaignBidStrategyFields', 'bidding_strategy', googleCampaignBidStrategyFields],
    ...Object.entries(keywordPlanResources).map(([k, c]) => ['keywordPlanResources.' + k, c.resource, c.fields]),
    ...Object.entries(googleConfigurationContracts).flatMap(([k, c]) => [
      ['googleConfigurationContracts.' + k, c.resource, c.fields],
      ...c.references.map(r => ['googleConfigurationContracts.' + k + ' reference ' + r.field, r.resource, r.fields]),
    ]),
  ];
  const problems = [];
  const messages = new Set();
  let fields = 0;
  for (const [label, resource, list] of lists)
    for (const field of list) {
      fields++;
      if (kindOf(resource, field) === 'message') messages.add(resource + '.' + field);
      const found = issuesOf('SELECT ' + resource + '.' + field + ' FROM ' + resource);
      if (found.length) problems.push(label + ': ' + resource + '.' + field + ' ' + found.join(' '));
    }
  assert.deepEqual(problems, []);
  assert.ok(lists.length > 40 && fields > 200, lists.length + ' lists, ' + fields + ' fields');
  // The messages of these lists are the three the audit of M.98 asked about (below): they are read as they are.
  assert.deepEqual([...messages].sort(), [
    'audience.exclusion_dimension',
    'bidding_strategy.enhanced_cpc',
    'keyword_plan.forecast_period',
  ]);
});

// The legacy creative read (src/workflows.ts compileEntityRead) selected the two responsive ad types as messages, which Google refuses; it selects what each
// type holds. Its list is a copy, because a shared module may not import a provider module (tools/architecture-map.mjs): this test pins it to the document.
test('the legacy creative read selects the fields of the two responsive ad types, as the pinned document holds them, and never a type as a message', () => {
  const read = (operation, args = {}) => {
      const query = compileEntityRead(operation, {platform: 'google', account_id: '111', ...args}).input.payload.query;
      return {query, fields: /^SELECT (.+?) FROM /.exec(query)[1].split(', ')};
    },
    types = ['responsive_search_ad', 'responsive_display_ad'],
    leaves = types
      .flatMap(type => docLeaves(messageSchemaAt('ad_group_ad', 'ad.' + type), 'ad_group_ad.ad.' + type))
      .sort();
  assert.ok(leaves.length >= 27, leaves.length + ' fields');
  for (const [operation, args] of [
    ['fetch_creatives', {}],
    ['list_creatives', {}],
    ['get_ads_with_creatives', {}],
    ['fetch_ads', {lightweight: false}],
  ]) {
    const {query, fields} = read(operation, args);
    assert.deepEqual(issuesOf(query), [], operation);
    const selected = fields.filter(f => f.startsWith('ad_group_ad.ad.responsive_'));
    assert.deepEqual([...selected].sort(), leaves, operation);
    // Each is a value or a list in the document, never one message.
    for (const field of selected)
      assert.match(kindOf('ad_group_ad', field.slice('ad_group_ad.'.length)), /^(value|list)$/, field);
    for (const type of types) assert.ok(!fields.includes('ad_group_ad.ad.' + type), operation + ' selects ' + type);
  }
  // The light read of ads selects neither type, and is clean as before.
  const light = read('fetch_ads');
  assert.deepEqual(issuesOf(light.query), []);
  assert.deepEqual(
    light.fields.filter(f => f.includes('responsive_')),
    [],
  );
});

test('the three field lists the audit of M.98 asked about hold messages that the public v23 tables list as selectable, and they are read as they are', () => {
  const rows = officialRows();
  for (const [resource, field] of [
    ['keyword_plan', 'forecast_period'],
    ['audience', 'exclusion_dimension'],
    ['bidding_strategy', 'enhanced_cpc'],
  ]) {
    assert.equal(kindOf(resource, field), 'message', resource + '.' + field);
    const row = rows.find(([r, path]) => r === resource && path === field);
    assert.equal(row?.[2].selectable, true, resource + '.' + field + ' in the public table');
    assert.deepEqual(issuesOf('SELECT ' + resource + '.' + field + ' FROM ' + resource), []);
  }
  assert.ok(keywordPlanResources.keywordPlans.fields.includes('forecast_period'));
  assert.ok(googleConfigurationContracts.audiences.fields.includes('exclusion_dimension'));
  assert.ok(googleCampaignBidStrategyFields.includes('enhanced_cpc'));
  assert.equal(kindOf('audience', 'dimensions'), 'list');
  assert.equal(kindOf('keyword_plan', 'name'), 'value');
  assert.equal(prefix, 'GoogleAdsGoogleadsV25');
});

test('the check agrees with the public v23 field tables of the repository: it refuses nothing they list as selectable, and every message that holds a value that they list a field of', () => {
  const rows = officialRows(),
    problems = [],
    whole = new Set(),
    under = new Set(),
    holds = message => {
      const [resource, ...path] = message.split('.');
      return docHoldsValue(messageSchemaAt(resource, path.join('.')));
    },
    prohibited = query => issuesOf(query).filter(([rule]) => rule === PROHIBITED);
  let selectable = 0,
    refused = 0;
  for (const [resource, path, flags] of rows) {
    const kind = kindOf(resource, path);
    if (kind === 'absent') continue; // a v23 field that the pinned v25 document lacks, or a field of a list
    if (flags.selectable) {
      selectable++;
      if (kind === 'message') whole.add(resource + '.' + path);
      if (prohibited('SELECT ' + resource + '.' + path + ' FROM ' + resource).length)
        problems.push('refused, and the table lists it as selectable: ' + resource + '.' + path);
    }
    const parts = path.split('.');
    for (let i = 1; i < parts.length; i++)
      if (kindOf(resource, parts.slice(0, i).join('.')) === 'message')
        under.add(resource + '.' + parts.slice(0, i).join('.'));
  }
  for (const message of under) {
    if (whole.has(message) || !holds(message)) continue;
    refused++;
    if (!prohibited('SELECT ' + message + ' FROM ' + message.split('.')[0]).length)
      problems.push('the table lists fields of it, and it is not refused: ' + message);
  }
  assert.deepEqual(problems, []);
  // The messages that hold a value and that a table lists as themselves are the ones the generator lists, and no others.
  assert.deepEqual([...whole].filter(holds).sort(), [...selectableMessages].sort());
  assert.deepEqual(table.selectable_messages, selectableMessages);
  assert.ok(
    rows.length > 600 && selectable > 500 && refused > 80,
    rows.length + ' rows, ' + selectable + ', ' + refused,
  );
});
