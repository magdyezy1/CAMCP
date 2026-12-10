// R2.5 r25-google-rmf-fixes-2, RMF M.98 (field report, 2026-12-10): a campaign update with `update_mask: "maximize_conversions"` made AMCP's own
// state read select the message `campaign.maximize_conversions`, and Google answered HTTP 400 QUERY_ERROR PROHIBITED_FIELD_IN_SELECT_CLAUSE.
// The pinned v25 document says which field is one message ($ref, not selectable) and which a list of messages (items.$ref, selectable:
// AMCP selects campaign.url_custom_parameters live); the generated table keeps the difference, the validator refuses a message in SELECT, and
// `gaqlMessageLeaves` gives the selectable fields under a message for the one reader that has only a mask path (src/google-state-reads.ts).
// Every expectation here is read from the pinned document by tests/helpers/google-pinned-fields.mjs, never from the generated table.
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
import {output as tablePath} from '../tools/google-gaql-fields.mjs';
import {
  docLeaves,
  kindOf,
  messagesOf,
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

test('a message in SELECT is an issue of the rule Google answers; its fields, a list of messages and a value are not', () => {
  assert.deepEqual(issuesOf('SELECT campaign.id, campaign.maximize_conversions FROM campaign'), [
    [PROHIBITED, 'SELECT', 'campaign.maximize_conversions'],
  ]);
  assert.deepEqual(issuesOf('SELECT campaign.network_settings, campaign.manual_cpm FROM campaign'), [
    [PROHIBITED, 'SELECT', 'campaign.network_settings'],
    [PROHIBITED, 'SELECT', 'campaign.manual_cpm'],
  ]);
  // A message inside a message, and a message of a related resource.
  assert.deepEqual(issuesOf('SELECT ad_group_ad.ad.responsive_search_ad, campaign.shopping_setting FROM ad_group_ad'), [
    [PROHIBITED, 'SELECT', 'ad_group_ad.ad.responsive_search_ad'],
    [PROHIBITED, 'SELECT', 'campaign.shopping_setting'],
  ]);
  for (const query of [
    'SELECT campaign.maximize_conversions.target_cpa_micros, campaign.maximize_conversions.cpc_bid_ceiling_micros FROM campaign',
    // Lists of messages: AMCP selects these in its own reads, and Google returns them.
    'SELECT campaign.url_custom_parameters, campaign.frequency_caps FROM campaign',
    'SELECT ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions FROM ad_group_ad',
    'SELECT campaign.id, campaign.name, campaign.bidding_strategy_type, campaign.network_settings.target_google_search FROM campaign',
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
  const [empty] = checkGaql('SELECT campaign.manual_cpm FROM campaign').issues;
  assert.match(empty.fix, /^campaign\.manual_cpm has no field of its own to select/);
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
  let messages = 0,
    widest = 0;
  const wrong = [];
  for (const root of Object.keys(table.roots))
    for (const [name, schemaName] of messagesOf(root)) {
      const path = root + '.' + name,
        leaves = gaql.gaqlMessageLeaves(path);
      messages++;
      if (!leaves) {
        wrong.push(path + ' has no leaves');
        continue;
      }
      widest = Math.max(widest, leaves.length);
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
  assert.ok(messages > 500, messages + ' messages');
  // The widest message a mask can name sets the size of the read it makes (printed so that a change of the pinned version is seen).
  assert.ok(widest < 400, widest + ' fields under one message');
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
// The static field lists AMCP selects: none names a message (the audit of M.98 found three).
test('no field list a Google read of AMCP selects names a message of v25', () => {
  const lists = [
    ['googleCampaignBidStrategyFields', 'bidding_strategy', googleCampaignBidStrategyFields],
    ...Object.entries(keywordPlanResources).map(([k, c]) => ['keywordPlanResources.' + k, c.resource, c.fields]),
    ...Object.entries(googleConfigurationContracts).flatMap(([k, c]) => [
      ['googleConfigurationContracts.' + k, c.resource, c.fields],
      ...c.references.map(r => ['googleConfigurationContracts.' + k + ' reference ' + r.field, r.resource, r.fields]),
    ]),
  ];
  const problems = [];
  let fields = 0;
  for (const [label, resource, list] of lists)
    for (const field of list) {
      fields++;
      const kind = kindOf(resource, field);
      if (kind === 'message') problems.push(label + ': ' + resource + '.' + field + ' is a message');
    }
  assert.deepEqual(problems, []);
  assert.ok(lists.length > 40 && fields > 200, lists.length + ' lists, ' + fields + ' fields');
});

test('the pinned document has the three messages the audit found in field lists', () => {
  assert.equal(kindOf('keyword_plan', 'forecast_period'), 'message');
  assert.equal(kindOf('audience', 'exclusion_dimension'), 'message');
  assert.equal(kindOf('bidding_strategy', 'enhanced_cpc'), 'message');
  assert.equal(kindOf('audience', 'dimensions'), 'list');
  assert.equal(kindOf('keyword_plan', 'name'), 'value');
  assert.equal(prefix, 'GoogleAdsGoogleadsV25');
});
