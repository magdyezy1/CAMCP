// R2.5 r25-google-rmf-fixes-2, RMF M.98 (field report, 2026-12-10): a campaign update with `update_mask: "maximize_conversions"` made AMCP's own
// state read select the message `campaign.maximize_conversions`, and Google answered HTTP 400 QUERY_ERROR PROHIBITED_FIELD_IN_SELECT_CLAUSE.
// The pinned v25 document says which field is one message ($ref) and which a list of messages (items.$ref, selectable: AMCP selects
// campaign.url_custom_parameters live); the generated table keeps the difference. The document cannot say which message Google refuses, so the
// rule is the one the public v23 field tables of the repository bear out (tests/fixtures/google-*-fields-v23.json: 626 rows): they list the
// values under every message that holds one and never the message, except keyword_plan.forecast_period; they list a message with no field, or
// with lists only, as selectable in some cases. The validator refuses a message that holds a value in SELECT and leaves the others to Google, and
// `gaqlMessageLeaves` gives the selectable fields under a message for the one reader that has only a mask path (src/google-state-reads.ts).
// Every expectation here is read from the pinned document and the public tables by tests/helpers/google-pinned-fields.mjs, never from the generated table.
//
// r25-google-rmf-fixes-3 (RMF M.98 again, the owner's showcase run on 057fa493, 2026-12-10): the document lists every field of a message, but Google lists a field
// as selectable per resource. `campaign.maximize_conversions.cpc_bid_ceiling_micros` is selectable on bidding_strategy and not on campaign, so the state read of
// `update_mask: maximize_conversions` was answered HTTP 400 PROHIBITED_FIELD_IN_SELECT_CLAUSE once more. A mask path that names a message is now read only through the
// fields the repository holds Google's own list for (`evidence` below: the lead's table of the Google Ads v25 campaign field reference, fetched 2026-12-10; the code
// pins it apart, in src/google-gaql.ts, so that a change of one is seen by the other). Any other message is read as its base fields alone, and the review says that its
// before value is not read (the provider's `writes.snapshotNotices`).
// Synthetic; nothing reaches Google.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as gaql from '../dist/src/google-gaql.js';
import {checkGaql} from '../dist/src/google-gaql.js';
import {campaignBiddingSchemes, googleStateReads} from '../dist/src/google-state-reads.js';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {writeImpact} from '../dist/src/write-impact.js';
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

// The campaign fields Google lets a query select under the sixteen bidding schemes: the lead's table of the Google Ads API v25 campaign field reference
// (https://developers.google.com/google-ads/api/fields/v25/campaign, fetched 2026-12-10), each field one "Selectable: True" line there. manual_cpm, manual_cpv,
// manual_cpa and target_cpv are empty messages that the page marks selectable, so a read selects them whole. The four leaves of maximize_conversions and
// maximize_conversion_value that no section of the page lists (cpc_bid_ceiling_micros and cpc_bid_floor_micros of each) are selectable on bidding_strategy only;
// Google answered HTTP 400 PROHIBITED_FIELD_IN_SELECT_CLAUSE to the first two (the field report). Written out here, apart from the code that pins it.
const evidence = {
  maximize_conversions: ['target_cpa_micros'],
  maximize_conversion_value: ['target_roas'],
  target_cpa: ['target_cpa_micros', 'cpc_bid_ceiling_micros', 'cpc_bid_floor_micros'],
  target_roas: ['target_roas', 'cpc_bid_ceiling_micros', 'cpc_bid_floor_micros'],
  target_spend: ['target_spend_micros', 'cpc_bid_ceiling_micros'],
  manual_cpc: ['enhanced_cpc_enabled'],
  target_impression_share: ['location', 'location_fraction_micros', 'cpc_bid_ceiling_micros'],
  commission: ['commission_rate_micros'],
  percent_cpc: ['cpc_bid_ceiling_micros', 'enhanced_cpc_enabled'],
  target_cpm: ['target_frequency_goal.target_count'],
  fixed_cpm: ['goal'],
  target_cpc: ['target_cpc_micros'],
};
const wholeSchemes = ['manual_cpm', 'manual_cpv', 'manual_cpa', 'target_cpv'];
const refusedLeaves = [
  'campaign.maximize_conversions.cpc_bid_ceiling_micros',
  'campaign.maximize_conversions.cpc_bid_floor_micros',
  'campaign.maximize_conversion_value.cpc_bid_ceiling_micros',
  'campaign.maximize_conversion_value.cpc_bid_floor_micros',
];
/** What the page does not list under a scheme and the document holds: the fields of it that a read leaves out, by scheme. */
const leftOut = {
  maximize_conversions: ['cpc_bid_ceiling_micros', 'cpc_bid_floor_micros'],
  maximize_conversion_value: ['cpc_bid_ceiling_micros', 'cpc_bid_floor_micros', 'target_roas_tolerance_percent_millis'],
  target_roas: ['target_roas_tolerance_percent_millis'],
  target_cpm: ['target_frequency_goal.time_unit'],
  fixed_cpm: ['target_frequency_info.target_count', 'target_frequency_info.time_unit'],
};
const selectableOnCampaign = [
  ...Object.entries(evidence).flatMap(([scheme, leaves]) => leaves.map(leaf => 'campaign.' + scheme + '.' + leaf)),
  ...wholeSchemes.map(scheme => 'campaign.' + scheme),
];
/** The fields a read through a message path selects, by the evidence: the listed fields at or under the path, sorted. Nothing where nothing is listed. */
const expectedRead = path => selectableOnCampaign.filter(p => p === path || p.startsWith(path + '.')).sort();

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
    'SELECT campaign.maximize_conversions.target_cpa_micros, campaign.target_cpa.cpc_bid_ceiling_micros FROM campaign',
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

test('the finding of a message in SELECT says what Google answers, and the fix names only fields Google lists as selectable on that resource, or none', () => {
  const [issue] = checkGaql('SELECT campaign.maximize_conversions FROM campaign').issues;
  assert.equal(issue.severity, 'error');
  assert.equal(issue.rule, PROHIBITED);
  assert.equal(issue.clause, 'SELECT');
  assert.equal(issue.field, 'campaign.maximize_conversions');
  assert.match(issue.message, /^campaign\.maximize_conversions is a message of Google Ads v25, not a value/);
  assert.match(issue.message, /Google answers PROHIBITED_FIELD_IN_SELECT_CLAUSE/);
  // The one field of the message the campaign field reference lists as selectable; the two it does not list, the field report's, are not suggested again.
  assert.equal(issue.fix, 'Select a field of it, such as campaign.maximize_conversions.target_cpa_micros.');
  assert.doesNotMatch(issue.fix, /cpc_bid/);
  const [three] = checkGaql('SELECT campaign.target_cpa FROM campaign').issues;
  assert.equal(
    three.fix,
    'Select a field of it, such as campaign.target_cpa.cpc_bid_ceiling_micros, campaign.target_cpa.cpc_bid_floor_micros, campaign.target_cpa.target_cpa_micros.',
  );
  // Where nothing is listed for the message the fix names no field: a field of the document may be one Google refuses on that resource.
  for (const query of [
    'SELECT campaign.network_settings FROM campaign',
    'SELECT ad_group_ad.ad.responsive_search_ad FROM ad_group_ad',
  ]) {
    const [none] = checkGaql(query).issues;
    assert.equal(none.rule, PROHIBITED, query);
    assert.equal(none.fix, 'Select a field of it, one the Google Ads v25 field reference lists as selectable.', query);
  }
  // Only SELECT: a filter or an ordering on a message is left to Google, as before.
  assert.deepEqual(
    checkGaql('SELECT campaign.id FROM campaign WHERE campaign.maximize_conversions IS NOT NULL').issues,
    [],
  );
});

test('RMF M.98 again: a campaign field Google does not list as selectable on campaign is refused in SELECT, as Google answered the field report; the same field of bidding_strategy is not', () => {
  // The query of the field report's prepare, as AMCP's own state read built it.
  const live =
    "SELECT campaign.resource_name, campaign.name, campaign.maximize_conversions.cpc_bid_ceiling_micros, campaign.maximize_conversions.cpc_bid_floor_micros, campaign.maximize_conversions.target_cpa_micros, campaign.bidding_strategy_type FROM campaign WHERE campaign.resource_name IN ('customers/123/campaigns/1')";
  assert.deepEqual(issuesOf(live), [
    [PROHIBITED, 'SELECT', 'campaign.maximize_conversions.cpc_bid_ceiling_micros'],
    [PROHIBITED, 'SELECT', 'campaign.maximize_conversions.cpc_bid_floor_micros'],
  ]);
  for (const leaf of refusedLeaves) {
    const [issue, ...more] = checkGaql('SELECT campaign.id, ' + leaf + ' FROM campaign').issues;
    assert.equal(more.length, 0, leaf);
    assert.equal(issue.severity, 'error', leaf);
    assert.equal(issue.rule, PROHIBITED, leaf);
    assert.equal(issue.clause, 'SELECT', leaf);
    assert.equal(issue.field, leaf);
    assert.match(
      issue.message,
      new RegExp(
        '^' + leaf.replaceAll('.', '\\.') + ' is not a field of Google Ads v25 that a query selects on campaign',
      ),
    );
    assert.match(issue.message, /Google answers PROHIBITED_FIELD_IN_SELECT_CLAUSE/, leaf);
    assert.match(issue.fix, /selectable on bidding_strategy, not on campaign/, leaf);
    // The group of fields is the resource: a query FROM another resource that reaches the campaign is refused the same way.
    assert.deepEqual(issuesOf('SELECT campaign.id, ' + leaf + ' FROM ad_group'), [[PROHIBITED, 'SELECT', leaf]], leaf);
    // Only SELECT, as a message is: a filter or an ordering is left to Google.
    assert.deepEqual(checkGaql('SELECT campaign.id FROM campaign WHERE ' + leaf + ' > 0').issues, [], leaf);
    // Selectable on bidding_strategy, which the public v23 table of that resource lists.
    const own = leaf.replace('campaign.', 'bidding_strategy.');
    assert.deepEqual(issuesOf('SELECT ' + own + ' FROM bidding_strategy'), [], own);
  }
  // Every field the evidence lists is selectable: no finding, on campaign or from a query that reaches it.
  for (const path of selectableOnCampaign) {
    assert.deepEqual(issuesOf('SELECT ' + path + ' FROM campaign'), [], path);
    assert.deepEqual(issuesOf('SELECT ' + path + ' FROM ad_group'), [], path);
  }
});

test('gaqlMessageLeaves: the fields under one message that the evidence lists as selectable on its resource, and nothing for a path that is not one', () => {
  // The field report's message: the one field the campaign field reference lists, not the two it does not.
  assert.deepEqual(gaql.gaqlMessageLeaves('campaign.maximize_conversions'), [
    'campaign.maximize_conversions.target_cpa_micros',
  ]);
  assert.deepEqual(gaql.gaqlMessageLeaves('campaign.target_cpa'), [
    'campaign.target_cpa.cpc_bid_ceiling_micros',
    'campaign.target_cpa.cpc_bid_floor_micros',
    'campaign.target_cpa.target_cpa_micros',
  ]);
  // A message with no field of its own that the reference lists as selectable is selected whole.
  assert.deepEqual(gaql.gaqlMessageLeaves('campaign.manual_cpm'), ['campaign.manual_cpm']);
  // A message inside a scheme is entered, and only the listed field of it is read.
  assert.deepEqual(gaql.gaqlMessageLeaves('campaign.target_cpm.target_frequency_goal'), [
    'campaign.target_cpm.target_frequency_goal.target_count',
  ]);
  // A message nothing is listed for is a message with no leaf: [], not undefined, so that a reader reads the base fields and no message.
  assert.deepEqual(gaql.gaqlMessageLeaves('campaign.network_settings'), []);
  assert.deepEqual(gaql.gaqlMessageLeaves('ad_group_ad.ad.responsive_search_ad'), []);
  assert.deepEqual(gaql.gaqlMessageLeaves('ad_group.audience_setting'), []);
  // A message the table lists as selectable is read as it is (a reader that selects it gets what the public tables document).
  assert.equal(gaql.gaqlMessageLeaves('keyword_plan.forecast_period'), undefined);
  assert.equal(gaql.gaqlMessageLeaves('campaign.maximizeConversions'), undefined, 'AMCP names are snake_case');
  for (const path of [
    'campaign.name', // a value
    'campaign.url_custom_parameters', // a list of messages
    'campaign.maximize_conversions.target_cpa_micros', // a value inside a message
    'campaign.maximize_conversions.cpc_bid_ceiling_micros', // a value Google refuses on campaign is no message either
    'campaign.no_such_field',
    'no_such_resource.name',
    'campaign', // a root is no field
    '',
  ])
    assert.equal(gaql.gaqlMessageLeaves(path), undefined, path);
});

test('gaqlUnreadLeaves: what a read through a path leaves out, which is what the review says it does not read', () => {
  // The two fields of the field report's message that the campaign field reference does not list.
  assert.deepEqual(gaql.gaqlUnreadLeaves('campaign.maximize_conversions'), [
    'campaign.maximize_conversions.cpc_bid_ceiling_micros',
    'campaign.maximize_conversions.cpc_bid_floor_micros',
  ]);
  // A field Google refuses on its resource is left out itself.
  assert.deepEqual(gaql.gaqlUnreadLeaves('campaign.maximize_conversions.cpc_bid_floor_micros'), [
    'campaign.maximize_conversions.cpc_bid_floor_micros',
  ]);
  // A message nothing is listed for leaves out all it holds.
  assert.deepEqual(
    gaql.gaqlUnreadLeaves('campaign.network_settings'),
    docLeaves(messageSchemaAt('campaign', 'network_settings'), 'campaign.network_settings'),
  );
  // Nothing is left out of a message the evidence covers whole, of a message selected whole, or of a field read as it is.
  for (const path of [
    'campaign.target_cpa',
    'campaign.manual_cpm',
    'campaign.maximize_conversions.target_cpa_micros',
    'campaign.name',
    'campaign.url_custom_parameters',
    'keyword_plan.forecast_period',
    'campaign.no_such_field',
    'no_such_resource.name',
    'campaign',
    '',
  ])
    assert.deepEqual(gaql.gaqlUnreadLeaves(path), [], path);
});

test('for every message of every root, the leaves are the ones the evidence lists and Google can select each of them; no other message has a leaf', () => {
  let messages = 0,
    withLeaves = 0;
  const wrong = [];
  for (const root of Object.keys(table.roots))
    for (const [name] of messagesOf(root)) {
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
      assert.deepEqual([...leaves].sort(), expectedRead(path), path);
      if (leaves.length) withLeaves++;
      for (const leaf of leaves) {
        const query = 'SELECT ' + leaf + ' FROM ' + (/^(metrics|segments)$/.test(root) ? 'campaign' : root);
        if (checkGaql(query).issues.length) wrong.push(path + ': ' + issuesOf(query).join(' '));
      }
    }
  assert.deepEqual(wrong.slice(0, 10), []);
  assert.ok(messages > 300, messages + ' messages');
  assert.equal(withLeaves, 16, 'only the sixteen bidding schemes of a campaign have a leaf');
});

test('RMF M.98 again: the evidence pinned for the bidding schemes covers each of the sixteen, and every field of it is a field of the pinned document', () => {
  const covered = [...Object.keys(evidence), ...wholeSchemes].sort();
  assert.deepEqual(
    covered,
    [...campaignBiddingSchemes].sort(),
    'each scheme has a row of the evidence, and the evidence has no other',
  );
  const messages = Object.fromEntries(messagesOf('campaign'));
  for (const scheme of campaignBiddingSchemes) {
    const path = 'campaign.' + scheme;
    assert.deepEqual([...gaql.gaqlMessageLeaves(path)].sort(), expectedRead(path), scheme);
    // What the document holds under the scheme and the evidence does not list is what a read leaves out: exactly the table above.
    assert.deepEqual(
      [...gaql.gaqlUnreadLeaves(path)].sort(),
      (leftOut[scheme] ?? []).map(leaf => path + '.' + leaf).sort(),
      scheme,
    );
    assert.deepEqual(
      docLeaves(messages[scheme], path),
      [
        ...expectedRead(path).filter(leaf => leaf !== path),
        ...(leftOut[scheme] ?? []).map(leaf => path + '.' + leaf),
      ].sort(),
      scheme + ': the evidence and the left-out fields are every field the document holds under it',
    );
  }
  for (const path of selectableOnCampaign)
    assert.match(
      kindOf('campaign', path.slice('campaign.'.length)),
      wholeSchemes.some(s => path === 'campaign.' + s) ? /^message$/ : /^value$/,
      path,
    );
  for (const path of refusedLeaves) assert.equal(kindOf('campaign', path.slice('campaign.'.length)), 'value', path);
});

// ---------------------------------------------------------------------------------------------------------------------
// The state read of a Google update (src/google-state-reads.ts): a mask path that names a message is read through the fields the evidence lists, never the message.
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
const planOf = (kind, mask) => ({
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
});
function read(kind, mask) {
  const [first] = googleStateReads(planOf(kind, mask), (path, query, body) => ({path, query, body}));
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

test('RMF M.98: a mask that names a message is read through the fields the evidence lists and the base fields, for every message of every resource the family updates', () => {
  let messages = 0,
    selecting = 0;
  const problems = [];
  for (const [kind, resource] of Object.entries(kinds))
    for (const [name] of messagesOf(resource)) {
      const {query, fields} = read(kind, name),
        scheme = resource === 'campaign' && schemes.includes(name),
        expected = [
          ...baseFields(resource),
          ...(resource === 'campaign' ? expectedRead('campaign.' + name) : []),
          ...(scheme ? ['campaign.bidding_strategy_type'] : []),
        ];
      messages++;
      if (expected.length > baseFields(resource).length) selecting++;
      if (JSON.stringify([...new Set(expected)].sort()) !== JSON.stringify([...fields].sort()))
        problems.push(resource + ' ' + name + ' reads ' + fields.filter(f => !expected.includes(f)).join(',') + ' not');
      if (checkGaql(query).issues.length) problems.push(resource + '.' + name + ': ' + issuesOf(query).join(' '));
    }
  assert.deepEqual(problems.slice(0, 10), []);
  assert.ok(messages > 150, messages + ' messages');
  // Only the sixteen bidding schemes of a campaign are read through anything: every other message is read as its base fields.
  assert.equal(selecting, 16);
});

test('RMF M.98: the exact shape of the field report, and the other mask paths of the same read', () => {
  const m98 = read('campaigns', 'maximize_conversions');
  // The one field of the message the campaign field reference lists as selectable, and the discriminator: the two fields the field report's prepare was refused for are not selected.
  assert.deepEqual(m98.fields, [
    'campaign.resource_name',
    'campaign.name',
    'campaign.maximize_conversions.target_cpa_micros',
    'campaign.bidding_strategy_type',
  ]);
  assert.equal(
    m98.query,
    "SELECT campaign.resource_name, campaign.name, campaign.maximize_conversions.target_cpa_micros, campaign.bidding_strategy_type FROM campaign WHERE campaign.resource_name IN ('customers/123/campaigns/1')",
  );
  // The camelCase spelling is the same read.
  assert.deepEqual(read('campaigns', 'maximizeConversions').fields, m98.fields);
  // A scheme with no field of its own is selected whole, as the field reference lists it, and read through its discriminator too.
  assert.deepEqual(read('campaigns', 'manual_cpm').fields, [
    'campaign.resource_name',
    'campaign.name',
    'campaign.manual_cpm',
    'campaign.bidding_strategy_type',
  ]);
  // A message nothing is listed for is read as the base fields alone: no leaf is selected without evidence, and nor is the message.
  assert.deepEqual(read('campaigns', 'network_settings').fields, ['campaign.resource_name', 'campaign.name']);
  assert.deepEqual(read('adGroupAds', 'ad.responsive_search_ad').fields, ['ad_group_ad.resource_name']);
  assert.deepEqual(read('adGroups', 'audience_setting').fields, ['ad_group.resource_name', 'ad_group.name']);
  // A field Google refuses on campaign is not selected either, though the mask names it.
  assert.deepEqual(read('campaigns', 'maximize_conversions.cpc_bid_ceiling_micros').fields, [
    'campaign.resource_name',
    'campaign.name',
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
    'campaign.maximize_conversions.target_cpa_micros',
    'campaign.bidding_strategy_type',
    'campaign.status',
  ]);
  // A scheme with fields is read through the ones the field reference lists, in the order of the document, and its discriminator.
  assert.deepEqual(read('campaigns', 'target_roas').fields, [
    'campaign.resource_name',
    'campaign.name',
    'campaign.target_roas.cpc_bid_ceiling_micros',
    'campaign.target_roas.cpc_bid_floor_micros',
    'campaign.target_roas.target_roas',
    'campaign.bidding_strategy_type',
  ]);
  // A mask that is no field name is still refused before any read, as before.
  assert.throws(() => read('campaigns', 'name; DROP'), /Invalid field mask/);
});

// ---------------------------------------------------------------------------------------------------------------------
// What the review says of the before values the read leaves out (the provider's `writes.snapshotNotices`, src/google-state-reads.ts).
const notices = plan => providerHooks('google_ads_native_action').writes.snapshotNotices(plan);
const BEFORE = 'before_value_not_read';

test('the review says which before values the state read leaves out: the fields of a message the evidence does not list, or the message when nothing is listed', () => {
  // The field report's mask: the two fields of the message that the campaign field reference does not list.
  const [notice, ...more] = notices(planOf('campaigns', 'maximize_conversions'));
  assert.equal(more.length, 0);
  assert.equal(notice.effect, BEFORE);
  assert.equal(
    notice.reason,
    'The review reads no before value for campaign.maximize_conversions.cpc_bid_ceiling_micros, campaign.maximize_conversions.cpc_bid_floor_micros: Google refuses a read that selects a field it does not list as selectable on that resource, and AMCP selects only fields it holds that evidence for (the bidding schemes of a campaign). The update is not held back.',
  );
  assert.equal(
    notice.next_action,
    'To see what the update replaces there, read the fields Google lists under it with a Google Ads search before approving.',
  );
  // A message nothing is listed for is named whole, not by the many fields it holds.
  assert.match(
    notices(planOf('campaigns', 'network_settings'))[0].reason,
    /^The review reads no before value for campaign\.network_settings: /,
  );
  assert.match(
    notices(planOf('adGroupAds', 'ad.responsive_search_ad'))[0].reason,
    /^The review reads no before value for ad_group_ad\.ad\.responsive_search_ad: /,
  );
  // A field Google refuses on campaign, named by the mask itself.
  assert.match(
    notices(planOf('campaigns', 'maximize_conversion_value.cpc_bid_floor_micros'))[0].reason,
    /^The review reads no before value for campaign\.maximize_conversion_value\.cpc_bid_floor_micros: /,
  );
  // Several paths and several operations: each name once, in the order they come.
  const plan = planOf('campaigns', 'maximize_conversions,network_settings,name');
  plan.body.operations.push({
    update: {resource_name: 'customers/123/campaigns/2'},
    update_mask: 'network_settings,maximize_conversions',
  });
  assert.match(
    notices(plan)[0].reason,
    /^The review reads no before value for campaign\.maximize_conversions\.cpc_bid_ceiling_micros, campaign\.maximize_conversions\.cpc_bid_floor_micros, campaign\.network_settings: /,
  );
  assert.equal(notices(plan).length, 1);
});

test('no notice where the read leaves nothing out, and none for a request that is no update of a state-read kind', () => {
  for (const mask of [
    'name',
    'status',
    'target_cpa',
    'target_spend',
    'manual_cpc',
    'manual_cpm',
    'manual_cpa',
    'target_cpv',
    'commission',
    'maximize_conversions.target_cpa_micros',
    'url_custom_parameters',
    'network_settings.target_google_search',
  ])
    assert.equal(notices(planOf('campaigns', mask)), undefined, mask);
  const removal = planOf('campaigns', 'name');
  removal.body = {operations: [{remove: 'customers/123/campaigns/1'}]};
  const create = planOf('campaigns', 'name');
  create.body = {operations: [{create: {name: 'New', maximize_conversions: {}}}]};
  const other = planOf('biddingStrategies', 'maximize_conversions');
  const odd = planOf('campaigns', 'maximize_conversions');
  odd.body = {operations: 'not a list'};
  const unmasked = planOf('campaigns', 'maximize_conversions');
  unmasked.body = {operations: [{update: {resource_name: 'customers/123/campaigns/1'}}, null, 7]};
  const garbled = planOf('campaigns', 'name; DROP');
  const build = planOf('googleAds', 'maximize_conversions');
  for (const [label, plan] of Object.entries({removal, create, other, odd, unmasked, garbled, build}))
    assert.equal(notices(plan), undefined, label);
  assert.equal(notices({...planOf('campaigns', 'maximize_conversions'), body: undefined}), undefined);
});

test('the review says so for every message of every resource the family updates, by what the evidence leaves out of it', () => {
  let said = 0,
    quiet = 0;
  const problems = [];
  for (const [kind, resource] of Object.entries(kinds))
    for (const [name, schemaName] of messagesOf(resource)) {
      const path = resource + '.' + name,
        held = docLeaves(schemaName, path),
        read = resource === 'campaign' ? expectedRead(path) : [],
        left = held.filter(leaf => !read.includes(leaf)),
        names = read.length ? left : [path],
        got = notices(planOf(kind, name));
      if (!left.length) {
        quiet++;
        if (got !== undefined) problems.push(path + ' is read in full and has a notice');
        continue;
      }
      said++;
      if (got?.length !== 1 || got[0].effect !== BEFORE) problems.push(path + ' has no notice');
      else if (!got[0].reason.startsWith('The review reads no before value for ' + names.join(', ') + ': '))
        problems.push(path + ' says ' + got[0].reason.slice(0, 140));
    }
  assert.deepEqual(problems.slice(0, 10), []);
  assert.ok(said > 100 && quiet >= 4, said + ' said, ' + quiet + ' quiet');
});

test('the review asks for the notice only where the provider’s own state read answered: a request a family reads the state of itself carries none', () => {
  // A campaign update has no family: the generic read answers it, and the impact carries the notice.
  const impact = writeImpact(planOf('campaigns', 'maximize_conversions'), [], false, 'login');
  assert.equal(impact.provider, 'google');
  assert.deepEqual(
    impact.notices.map(n => n.effect),
    [BEFORE],
  );
  // The targeting family reads the criteria of a campaign itself (its own snapshots), so what the generic read leaves out is not what its review leaves out.
  const owned = planOf('campaignCriteria', 'location');
  assert.equal(notices(owned)?.[0]?.effect, BEFORE, 'the hook alone would have said so');
  assert.equal(writeImpact(owned, [], false, 'login'), undefined);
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
