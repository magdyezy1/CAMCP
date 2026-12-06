import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {metaPrefix} from '../dist/src/meta-version.js';
import {assertMetaSplitTest} from '../dist/src/meta-split-tests.js';
import {assertMetaAccountSettings} from '../dist/src/meta-account-settings.js';
import {assertMetaBrandSafety} from '../dist/src/meta-brand-safety.js';
import {assertMetaLabel} from '../dist/src/meta-label-writes.js';
import {assertMicrosoftAssociation, microsoftExtensionTypes} from '../dist/src/microsoft-associations.js';
import {assertMicrosoftWrite, compileMicrosoft, microsoftContracts} from '../dist/src/microsoft-native.js';
import {assertRedditWrite} from '../dist/src/reddit-writes.js';
import {buildMetaWebsiteRecipe} from '../dist/src/meta-website-recipes.js';
import {validateMetaV26} from '../dist/src/meta-contracts.js';
import {metaCatalogIngestion} from '../dist/src/meta-catalog-ingestion.js';

// r25-violations-waves-3b (Meta, Microsoft and Reddit): each family answers every broken independent rule at once, each entry naming its field;
// the envelope is the old first refusal; a rule that reads what another refused does not run on it; the account scope or selection stays first
// and alone. Every test sends two or more independent violations, so the throw-first mutant of its site answers one.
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
  // The envelope is the first violation, as the old throw-first code gave it.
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
const base = {query: {}, headers: {}};
const meta = (action, path, accountId, body) => ({
  ...base,
  gateway: 'meta_native_action',
  method: 'POST',
  action,
  path: metaPrefix + path,
  accountId,
  body,
});

// --- Meta split tests (#28) -----------------------------------------------------------------------------------------------------
const study = (extra = {}) => ({
  name: 'n',
  type: 'SPLIT_TEST',
  start_time: 1700000000,
  end_time: 1800000000,
  cells: [
    {name: 'a', treatment_percentage: 50, adsets: ['11']},
    {name: 'b', treatment_percentage: 50, adsets: ['22']},
  ],
  ...extra,
});
const createStudy = body => meta('meta_business_id_ad_studies_create', '123456/ad_studies', '999', body);
test('Meta split test: the body, type, name, time order and every cell rule together', () => {
  const e = together(
    caught(() =>
      assertMetaSplitTest(
        createStudy({
          foo: 1,
          type: 'LIFT',
          name: ' ',
          start_time: 1800000000,
          end_time: 1700000000,
          cells: [
            {name: 'a', treatment_percentage: 5, adsets: ['11']},
            {name: 'a', treatment_percentage: 50, campaigns: ['22']},
          ],
        }),
      ),
    ),
    'INVALID_META_SPLIT_TEST',
    ['body', 'type', 'name', 'end_time', 'cells[0].treatment_percentage', 'cells[1].name', 'cells[1]'],
    7,
    'body',
  );
  assert.match(e.message, /A split test takes name/);
});

test('Meta split test: a cell naming both levels, or a refused percentage, leaves the rules that read them unjudged', () => {
  alone(
    caught(() =>
      assertMetaSplitTest(
        createStudy(
          study({
            cells: [
              {name: 'a', treatment_percentage: 50, adsets: ['1'], campaigns: ['2']},
              {name: 'b', treatment_percentage: 50, adsets: ['3']},
            ],
          }),
        ),
      ),
    ),
    'INVALID_META_SPLIT_TEST',
    'cells[0]',
  );
  // The total reads every percentage: 'x' + 60 + 60 would add up to more than 100, but the total waits for the percentages.
  alone(
    caught(() =>
      assertMetaSplitTest(
        createStudy(
          study({
            cells: [
              {name: 'a', treatment_percentage: 'x', adsets: ['1']},
              {name: 'b', treatment_percentage: 60, adsets: ['2']},
              {name: 'c', treatment_percentage: 60, adsets: ['3']},
            ],
          }),
        ),
      ),
    ),
    'INVALID_META_SPLIT_TEST',
    'cells[0].treatment_percentage',
  );
});

test('Meta split test: an update judges name, description and end_time together; the account selection is first and alone', () => {
  const update = body => ({...meta('meta_ad_study_id_update', '123456', '999', body)});
  together(
    caught(() => assertMetaSplitTest(update({foo: 1, name: ' ', end_time: 'x'}))),
    'INVALID_META_SPLIT_TEST',
    ['body', 'name', 'end_time'],
    3,
    'body',
  );
  const e = alone(
    caught(() => assertMetaSplitTest({...createStudy({foo: 1}), accountId: 'abc'})),
    'INVALID_META_SPLIT_TEST',
  );
  assert.match(e.message, /Select the ad account/);
});

// --- Meta account settings (#29) ------------------------------------------------------------------------------------------------
const settings = (body, path = 'act_999') => meta('meta_ad_account_id_create', path, '999', body);
test('Meta account settings: every body rule together; an unpaired DSA name leaves the name text unjudged; scope first', () => {
  together(
    caught(() =>
      assertMetaAccountSettings(settings({foo: 1, name: ' ', is_notifications_enabled: 'yes', default_dsa_payor: 'x'})),
    ),
    'INVALID_META_ACCOUNT_SETTING',
    ['body', 'name', 'is_notifications_enabled', 'default_dsa_payor'],
    4,
    'body',
  );
  alone(
    caught(() => assertMetaAccountSettings(settings({default_dsa_payor: 'x'}))),
    'INVALID_META_ACCOUNT_SETTING',
    'default_dsa_payor',
  );
  const e = caught(() => assertMetaAccountSettings(settings({foo: 1, name: ' '}, 'act_1')));
  assertRefused(e, 'ACCOUNT_SCOPE_MISMATCH', {status: 403});
  assert.equal(e.details.violations, undefined);
});

// --- Meta brand safety (#30, #121) ----------------------------------------------------------------------------------------------
const controls = (body, path = 'act_999/account_controls', extra = {}) => ({
  ...meta('meta_ad_account_id_account_controls_create', path, '999', body),
  ...extra,
});
test('Meta brand safety controls: every audience and placement rule together', () => {
  together(
    caught(() =>
      assertMetaBrandSafety(
        controls({
          foo: 1,
          audience_controls: {
            age_min: 5,
            geo_locations: {countries: ['usa']},
            exclusions: {interests: []},
          },
          placement_controls: {placement_exclusions: ['x']},
        }),
      ),
    ),
    'INVALID_META_BRAND_SAFETY',
    [
      'body',
      'audience_controls.age_min',
      'audience_controls.geo_locations.countries',
      'audience_controls.exclusions.interests',
      'placement_controls',
    ],
    5,
    'body',
  );
});

test('Meta brand safety: a missing audience_controls leaves the audience rules unjudged; a block list name and a query together; scope first', () => {
  const e = together(
    caught(() => assertMetaBrandSafety(controls({placement_controls: {placement_exclusions: ['x']}}))),
    'INVALID_META_BRAND_SAFETY',
    ['audience_controls', 'placement_controls'],
    2,
    'audience_controls',
  );
  assert.match(e.message, /audience_controls is required/);
  together(
    caught(() =>
      assertMetaBrandSafety({
        ...meta('meta_ad_account_id_publisher_block_lists_create', 'act_999/publisher_block_lists', '999', {
          name: ' ',
        }),
        query: {a: '1'},
      }),
    ),
    'INVALID_META_BRAND_SAFETY',
    ['query', 'name'],
    2,
    'query',
  );
  const scope = caught(() => assertMetaBrandSafety({...controls({foo: 1}, 'act_1/account_controls'), query: {a: '1'}}));
  assertRefused(scope, 'ACCOUNT_SCOPE_MISMATCH');
  assert.equal(scope.details.violations, undefined);
});

// --- Meta labels (#31) ----------------------------------------------------------------------------------------------------------
test('Meta label: an unqualified field and a broken name or label list together; the account selection is first and alone', () => {
  const label = (action, path, body, accountId = '5') => ({...meta(action, path, accountId, body)});
  together(
    caught(() => assertMetaLabel(label('meta_ad_account_id_adlabels_create', 'act_5/adlabels', {name: ' ', foo: 1}))),
    'META_LABEL_INVALID',
    ['body', 'name'],
    2,
    'body',
  );
  together(
    caught(() => assertMetaLabel(label('meta_ad_id_adlabels_create', '77/adlabels', {adlabels: [{id: 'a'}], bar: 1}))),
    'META_LABEL_INVALID',
    ['body', 'adlabels'],
    2,
    'body',
  );
  const e = alone(
    caught(() => assertMetaLabel(label('meta_ad_account_id_adlabels_create', 'act_5/adlabels', {foo: 1}, ''))),
    'META_LABEL_INVALID',
  );
  assert.match(e.message, /Select one Meta account/);
});

// --- Microsoft associations (#32) -----------------------------------------------------------------------------------------------
test('Microsoft association: the type, the rows and the discovered types together; the pair rules wait for the rows', () => {
  const plan = (body, scopeContext) => ({accountId: '9', body, scopeContext});
  together(
    caught(() =>
      assertMicrosoftAssociation(
        plan({AssociationType: 'Nope', AdExtensionIdToEntityIdAssociations: [{AdExtensionId: 'x'}]}, undefined),
      ),
    ),
    'INVALID_MICROSOFT_ASSOCIATION',
    ['AssociationType', 'AdExtensionIdToEntityIdAssociations', 'ad_extension_types'],
    3,
    'AssociationType',
  );
  const pair = {AdExtensionId: '1', EntityId: '2'};
  together(
    caught(() =>
      assertMicrosoftAssociation(
        plan(
          {AssociationType: 'Account', AdExtensionIdToEntityIdAssociations: [pair, pair]},
          {microsoftExtensionTypes: ['CallAdExtension']},
        ),
      ),
    ),
    'INVALID_MICROSOFT_ASSOCIATION',
    ['AdExtensionIdToEntityIdAssociations', 'AssociationType'],
  );
  const other = microsoftExtensionTypes.find(t => t !== 'CallAdExtension' && t !== 'LocationAdExtension');
  const rows = alone(
    caught(() =>
      assertMicrosoftAssociation(
        plan(
          {AssociationType: 'Campaign', AdExtensionIdToEntityIdAssociations: 'x'},
          {microsoftExtensionTypes: [other]},
        ),
      ),
    ),
    'INVALID_MICROSOFT_ASSOCIATION',
    'AdExtensionIdToEntityIdAssociations',
  );
  // The exact sentence, with an en dash (U+2013), not the mojibake that shipped at the old head.
  assert.equal(rows.message, 'Use 1–100 exact positive 64-bit string AdExtensionId/EntityId pairs.');
});

// --- Microsoft writes (#33) and compile (#125) ----------------------------------------------------------------------------------
test('Microsoft write: every record rule together, with the paused-creation code beside the request code', () => {
  const c = microsoftContracts.get('AddCampaigns');
  assert.ok(c);
  const plan = body => ({
    ...base,
    gateway: 'microsoft_ads_native_action',
    action: 'AddCampaigns',
    method: c.method,
    path: c.path,
    accountId: '111',
    body,
  });
  const e = together(
    caught(() =>
      assertMicrosoftWrite(
        plan({Campaigns: [{Id: '5', Status: 'Deleted', CampaignType: 'Audience', DailyBudget: -1}]}),
      ),
    ),
    'INVALID_MICROSOFT_REQUEST',
    [
      'Campaigns[0].Id',
      'Campaigns[0].Status',
      'Campaigns[0].Name',
      'Campaigns[0].CampaignType',
      'Campaigns[0].DailyBudget',
    ],
    5,
    'Campaigns[0].Id',
  );
  assert.equal(e.details.violations.find(v => v.field === 'Campaigns[0].Status').code, 'PAUSED_CREATION_REQUIRED');
  // A record list that is no list is one violation; the parent rule beside it is still judged.
  together(
    caught(() => assertMicrosoftWrite(plan({Campaigns: 'x', AdGroupId: '5'}))),
    'INVALID_MICROSOFT_REQUEST',
    ['Campaigns', 'AdGroupId'],
    2,
    'Campaigns',
  );
  alone(
    caught(() => assertMicrosoftWrite(plan({Campaigns: 'x'}))),
    'INVALID_MICROSOFT_REQUEST',
    'Campaigns',
  );
});

test('Microsoft compile: the request rules together; the account selection and the account scope stay first and alone', () => {
  const input = (extra = {}) => ({action: 'AddCampaigns', account_id: '111', payload: {Foo: 1}, ...extra});
  together(
    caught(() => compileMicrosoft(input({download_report: 'yes', campaign_id: 'x'}))),
    'INVALID_MICROSOFT_REQUEST',
    ['download_report', 'Foo', 'campaign_id'],
    undefined,
    'download_report',
  );
  const selection = alone(
    caught(() => compileMicrosoft(input({account_id: 'abc', download_report: 'yes'}))),
    'INVALID_MICROSOFT_REQUEST',
  );
  assert.match(selection.message, /account_id/);
  const scope = caught(() => compileMicrosoft(input({payload: {AccountId: '222'}, download_report: 'yes'})));
  assertRefused(scope, 'ACCOUNT_SCOPE_MISMATCH', {status: 403});
  assert.equal(scope.details.violations, undefined);
  // S1-2: a contract without AccountId keeps its old lone refusal for a foreign AccountId (400, unsupported field), not the 403.
  const groups = (payload, extra = {}) => ({action: 'AddAdGroups', account_id: '111', payload, ...extra});
  const unsupported = alone(
    caught(() => compileMicrosoft(groups({CampaignId: '5', AdGroups: [], AccountId: '222'}))),
    'INVALID_MICROSOFT_REQUEST',
    'AccountId',
  );
  assert.match(unsupported.message, /Unsupported top-level payload field: AccountId/);
  // S2-1: a key the contract does not list is refused once; its value rules do not run.
  alone(
    caught(() => compileMicrosoft(groups({CampaignId: '5', AdGroups: [], AdGroupId: 'x'}))),
    'INVALID_MICROSOFT_REQUEST',
    'AdGroupId',
  );
  // S2-1: a refused "Missing" key is not judged again by its value rules.
  const gone = alone(
    caught(() => compileMicrosoft(groups({CampaignId: null, AdGroups: []}))),
    'INVALID_MICROSOFT_REQUEST',
    'CampaignId',
  );
  assert.equal(gone.message, 'Missing CampaignId');
  // S1-1: the association code thrown inside the type rule is collected, so a null type keeps "Missing AdExtensionType".
  const typed = (payload, extra = {}) => ({action: 'GetAdExtensionsByIds', account_id: '111', payload, ...extra});
  const nothing = alone(
    caught(() => compileMicrosoft(typed({AdExtensionIds: ['1'], AdExtensionType: null}))),
    'INVALID_MICROSOFT_REQUEST',
    'AdExtensionType',
  );
  assert.equal(nothing.message, 'Missing AdExtensionType');
  const mixed = together(
    caught(() => compileMicrosoft(typed({AdExtensionIds: ['1', '1'], AdExtensionType: 'Nope'}))),
    'INVALID_MICROSOFT_REQUEST',
    ['AdExtensionIds', 'AdExtensionType'],
    2,
    'AdExtensionIds',
  );
  assert.equal(mixed.details.violations.find(v => v.field === 'AdExtensionType').code, 'INVALID_MICROSOFT_ASSOCIATION');
});

// --- Reddit writes (#61) --------------------------------------------------------------------------------------------------------
test('Reddit write: every entity rule together, with the paused-creation code beside the request code; the body shape guards the rest', () => {
  const plan = (body, extra = {}) => ({
    ...base,
    gateway: 'reddit_native_action',
    method: 'POST',
    path: '/api/v3/ad_accounts/acc1/ad_groups',
    accountId: 'acc1',
    body,
    ...extra,
  });
  const e = together(
    caught(() =>
      assertRedditWrite(
        plan({
          data: {id: 'x', ad_account_id: 'other', type: 'WRONG', configured_status: 'NOPE', bid_value: -1},
        }),
      ),
    ),
    'INVALID_REDDIT_MUTATION',
    [
      'data',
      'data.ad_account_id',
      'data.type',
      'data.name',
      'data.configured_status',
      'data.campaign_id',
      'data.conversion_pixel_id',
      'data.bid_value',
    ],
    9,
    'data',
  );
  assert.ok(e.details.violations.some(v => v.code === 'PAUSED_CREATION_REQUIRED'));
  together(
    caught(() => assertRedditWrite(plan({}, {query: {x: '1'}}))),
    'INVALID_REDDIT_MUTATION',
    ['request', 'body'],
    2,
    'request',
  );
  alone(
    caught(() => assertRedditWrite(plan({}))),
    'INVALID_REDDIT_MUTATION',
    'body',
  );
  // S2-4: the text-limit refusal (INVALID_ARGUMENT) is collected beside the request rule, keeping the request rule as the envelope.
  const limit = together(
    caught(() =>
      assertRedditWrite(
        plan({data: {supplementary_text: 'x'.repeat(101)}}, {query: {x: '1'}, path: '/api/v3/ad_accounts/acc1/ads'}),
      ),
    ),
    'INVALID_REDDIT_MUTATION',
    ['request'],
    undefined,
    // An ad without its post is impossible through this call (r25-notqualified-global: it carries the post route), so it leads the envelope.
    'data.ad_group_id',
  );
  assert.ok(limit.details.violations.some(v => v.code === 'INVALID_ARGUMENT'));
  // S2-2: on an update, a key the parent/type rule refused is not judged again by its value rule.
  const update = (path, data) => plan({data}, {method: 'PATCH', path});
  alone(
    caught(() => assertRedditWrite(update('/api/v3/ad_groups/x', {campaign_id: 'a b'}))),
    'INVALID_REDDIT_MUTATION',
    'data',
  );
  alone(
    caught(() => assertRedditWrite(update('/api/v3/saved_audiences/x', {name: 'n', bid_value: -1}))),
    'INVALID_REDDIT_MUTATION',
    'data',
  );
});

// --- Meta website recipe (#120) -------------------------------------------------------------------------------------------------
const brief = (extra = {}) => ({
  name: 'n',
  account_id: '1',
  connection_id: 'c',
  currency: 'USD',
  daily_budget: '10',
  country_codes: ['US'],
  page_id: '123',
  destination_url: 'https://a.example/x',
  message: 'm',
  headline: 'h',
  special_ad_categories: [],
  drive_url: 'https://drive.google.com/file/d/abc/view',
  ...extra,
});
test('Meta website recipe: every input of an empty brief together, each with its own code', () => {
  const e = together(
    caught(() => buildMetaWebsiteRecipe('meta_website_traffic', {})),
    'DESTINATION_REQUIRED',
    ['destination_url', 'message', 'special_ad_categories', 'page_id', 'country_codes', 'currency', 'drive_url'],
    7,
    'destination_url',
  );
  const codeOf = field => e.details.violations.find(v => v.field === field).code;
  assert.equal(codeOf('message'), 'RECIPE_INPUT_INVALID');
  assert.equal(codeOf('country_codes'), 'RECIPE_INPUT_REQUIRED');
  assert.equal(codeOf('currency'), 'INVALID_RECIPE_MONEY');
});

test('Meta website recipe: a refused currency leaves the budget unjudged, and a refused category list the regulated rule', () => {
  alone(
    caught(() => buildMetaWebsiteRecipe('meta_website_traffic', brief({currency: 'US', daily_budget: 'abc'}))),
    'INVALID_RECIPE_MONEY',
    'currency',
  );
  aloneField(
    caught(() => buildMetaWebsiteRecipe('meta_website_traffic', brief({special_ad_categories: 'x'}))),
    'RECIPE_INPUT_INVALID',
    'special_ad_categories',
  );
  // A regulated category beside a bad page is two violations, with the prerequisite code its own.
  const e = together(
    caught(() =>
      buildMetaWebsiteRecipe('meta_website_traffic', brief({special_ad_categories: ['HOUSING'], page_id: 'x'})),
    ),
    'RECIPE_PREREQUISITES_REQUIRED',
    ['special_ad_categories', 'page_id'],
    2,
    'special_ad_categories',
  );
  assert.equal(e.details.violations[1].code, 'RECIPE_INPUT_INVALID');
});

// --- Meta v26 removed features (#124) -------------------------------------------------------------------------------------------
test('Meta v26: a removed placement, a removed Messenger placement and a poll are listed together, with two codes', () => {
  const e = together(
    caught(() =>
      validateMetaV26({
        ...base,
        gateway: 'meta_native_action',
        method: 'POST',
        action: 'meta_ad_update',
        path: '/v26.0/act_1/adsets',
        body: {targeting: {instagram_positions: ['explore'], messenger_positions: ['story']}, poll_spec: {}},
      }),
    ),
    'META_PLACEMENT_UNAVAILABLE',
    ['targeting.instagram_positions', 'targeting.messenger_positions', 'poll_spec'],
    3,
    'targeting.instagram_positions',
  );
  assert.equal(e.details.violations.find(v => v.field === 'poll_spec').code, 'META_POLL_UNAVAILABLE');
});

// --- Meta catalog import: the product path (2a last look S3-1) ----------------------------------------------------------------------
test('Meta catalog import: two products with the same bad field read differently; a lone refusal keeps its old field', () => {
  const product = {retailer_id: 'a', name: 'n', price: '10', currency: 'USD', image_url: 'https://a.example/i.png'};
  const long = 'https://a.example/' + 'x'.repeat(2100);
  const input = products => ({gateway: 'meta_native_action', catalog_id: '1', allow_upsert: true, products});
  together(
    caught(() =>
      metaCatalogIngestion(
        input([
          {...product, image_url: long},
          {...product, retailer_id: 'b', image_url: long},
        ]),
      ),
    ),
    'INVALID_META_CATALOG_PRODUCT',
    ['products[0].image_url', 'products[1].image_url'],
    2,
    'products[0].image_url',
  );
  aloneField(
    caught(() => metaCatalogIngestion(input([{...product, image_url: long}]))),
    'INVALID_META_CATALOG_PRODUCT',
    'image_url',
  );
});
