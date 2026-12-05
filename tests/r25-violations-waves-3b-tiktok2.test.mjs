import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {buildTiktokLaunchRecipe, tiktokBudget} from '../dist/src/tiktok-launch-recipes.js';
import {buildTiktokSearchRecipe} from '../dist/src/tiktok-search-recipe.js';
import {
  buildTiktokSmartPlusInstantFormRecipe,
  buildTiktokSmartPlusRecipe,
  buildTiktokSmartPlusSearchRecipe,
} from '../dist/src/tiktok-smart-plus-recipe.js';
import {assertTiktokBrandSafety} from '../dist/src/tiktok-brand-safety.js';
import {assertTiktokNegativeKeywords} from '../dist/src/tiktok-negative-keywords.js';
import {assertTiktokAccountNegativeKeywords} from '../dist/src/tiktok-account-negative-keywords.js';

// r25-violations-waves-3b, TikTok non-assert sites (rows 236-245): the recipes (Smart+ traffic, purchases, Search and Instant Form, the
// launch packs, the Search pack), the budget, brand safety and the negative keywords of a campaign, an ad group and the account. Each answers
// every broken independent rule at once, each entry naming its field, and keeps the old first refusal as the envelope; a rule that reads what
// another refused does not run on it. Every adopted-site test sends two or more independent violations, so its throw-first mutant answers one.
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
const codeOf = (e, field) => e.details.violations.find(v => v.field === field)?.code;

const launch = {
  name: 'Synthetic launch',
  account_id: '5001',
  connection_id: 'conn-1',
  currency: 'USD',
  daily_budget: '25.50',
  location_ids: ['6252001', '102358'],
  tiktok_item_id: '71001',
  identity_type: 'TT_USER',
  identity_id: 'tt-identity-1',
  destination_url: 'https://example.com/landing',
  call_to_action: 'LEARN_MORE',
  start_time: '2026-12-01T10:00:00+03:00',
};
const smart = {...launch, call_to_action_id: '700'};
delete smart.call_to_action;
const code = 'RECIPE_INPUT_INVALID';

test('row 239 launch pack: every independent input rule answers at once, with the codes of the helpers beside', () => {
  assert.equal(buildTiktokLaunchRecipe({...launch}, false).steps.length, 3, 'a good brief still compiles');
  const e = together(
    caught(() =>
      buildTiktokLaunchRecipe(
        {
          ...launch,
          name: '',
          account_id: 'abc',
          tiktok_item_id: 'x',
          identity_type: 'NOPE',
          identity_id: '!',
          location_ids: [],
          call_to_action: 'NOPE',
          destination_url: 'http://x.example',
          pixel_id: 'p',
          daily_budget: '-1',
          start_time: 'bad',
        },
        false,
      ),
    ),
    code,
    [
      'name',
      'account_id',
      'tiktok_item_id',
      'identity_type',
      'identity_id',
      'location_ids',
      'call_to_action',
      'destination_url',
      'pixel_id',
      'daily_budget',
      'start_time',
    ],
    11,
    'name',
  );
  // Every entry names its own code once the codes are mixed.
  assert.equal(codeOf(e, 'destination_url'), 'DESTINATION_REQUIRED');
  assert.equal(codeOf(e, 'daily_budget'), 'INVALID_RECIPE_MONEY');
  assert.equal(codeOf(e, 'start_time'), 'RECIPE_DATE_INVALID');
  assert.equal(codeOf(e, 'name'), code);
});

test('row 239 launch pack: a refused identity type leaves the Business Center rule unjudged; an end waits for its start', () => {
  aloneField(
    caught(() => buildTiktokLaunchRecipe({...launch, identity_type: 'NOPE', identity_authorized_bc_id: 'abc'}, false)),
    code,
    'identity_type',
  );
  aloneField(
    caught(() => buildTiktokLaunchRecipe({...launch, end_time: '2026-11-01T10:00:00+03:00'}, false)),
    'RECIPE_DATE_INVALID',
    'end_time',
  );
  aloneField(
    caught(() => buildTiktokLaunchRecipe({...launch, start_time: 'bad', end_time: '2026-11-01T10:00:00+03:00'}, false)),
    'RECIPE_DATE_INVALID',
    'start_time',
  );
});

test('row 244 tiktokBudget: the currency and the amount together; the places and zero rules read both', () => {
  together(
    caught(() => tiktokBudget('abc', 'usd')),
    'INVALID_RECIPE_MONEY',
    ['currency', 'daily_budget'],
    2,
    'currency',
  );
  // An unknown currency leaves the places rule unjudged (it needs the currency's digits).
  aloneField(
    caught(() => tiktokBudget('1.234', 'usd')),
    'INVALID_RECIPE_MONEY',
    'currency',
  );
  const places = aloneField(
    caught(() => tiktokBudget('0.001', 'USD')),
    'INVALID_RECIPE_MONEY',
    'daily_budget',
  );
  assert.equal(places.details.decimal_places, 2, 'the lone refusal keeps its details');
  aloneField(
    caught(() => tiktokBudget('0.00', 'USD')),
    'INVALID_RECIPE_MONEY',
    'daily_budget',
  );
  assert.deepEqual(tiktokBudget('12.50', 'USD'), {text: '12.5', native: 12.5});
});

test('row 240 Search pack: the inputs and every keyword answer at once; a keyword that is no record is judged as that alone', () => {
  const search = {...launch, keywords: [{keyword: 'shoes', match_type: 'BROAD_WORD'}]};
  assert.equal(buildTiktokSearchRecipe({...search}).steps.length, 3, 'a good brief still compiles');
  together(
    caught(() =>
      buildTiktokSearchRecipe({
        ...search,
        name: '',
        pixel_id: 'p',
        keywords: ['nonsense', {keyword: 'a', match_type: 'X'}, 'BROAD_WORD: dup', 'BROAD_WORD: dup'],
      }),
    ),
    code,
    ['name', 'pixel_id', 'keywords[0]', 'keywords[1].match_type', 'keywords[3]'],
    5,
    'name',
  );
  const e = together(
    caught(() =>
      buildTiktokSearchRecipe({
        ...search,
        keywords: ['nonsense', {keyword: 'a', match_type: 'X'}, 'BROAD_WORD: dup', 'BROAD_WORD: dup'],
      }),
    ),
    code,
    ['keywords[0]', 'keywords[1].match_type', 'keywords[3]'],
    3,
    'keywords[0]',
  );
  assert.ok(Array.isArray(e.details.violations[1].allowed), 'the allowed match types ride on their entry');
  aloneField(
    caught(() => buildTiktokSearchRecipe({...search, keywords: [5]})),
    code,
    'keywords[0]',
  );
  aloneField(
    caught(() => buildTiktokSearchRecipe({...search, identity_type: 'NOPE', identity_authorized_bc_id: 'abc'})),
    code,
    'identity_type',
  );
});

test('row 237 Instant Form pack: every independent input rule answers at once, and the Search variant lists its keywords', () => {
  const form = {...smart, page_id: '8801'};
  assert.equal(buildTiktokSmartPlusInstantFormRecipe({...form}).steps.length, 3, 'a good brief still compiles');
  const e = together(
    caught(() =>
      buildTiktokSmartPlusInstantFormRecipe({
        ...form,
        name: '',
        account_id: 'abc',
        page_id: 'p',
        call_to_action: 'LEARN_MORE',
        call_to_action_id: 'x',
        end_time: '2026-12-05T10:00:00+03:00',
        daily_budget: 'x',
      }),
    ),
    code,
    ['name', 'account_id', 'page_id', 'call_to_action', 'call_to_action_id', 'end_time', 'daily_budget'],
    7,
    'name',
  );
  assert.equal(codeOf(e, 'daily_budget'), 'INVALID_RECIPE_MONEY');
  together(
    caught(() => buildTiktokSmartPlusInstantFormRecipe({...form, name: '', keywords: ['nonsense']}, undefined, true)),
    code,
    ['name', 'keywords/0'],
    2,
    'name',
  );
  aloneField(
    caught(() =>
      buildTiktokSmartPlusInstantFormRecipe({...form, identity_type: 'NOPE', identity_authorized_bc_id: 'abc'}),
    ),
    code,
    'identity_type',
  );
});

test('row 236 Smart+ packs: the inputs answer at once; a refused Search goal leaves the pixel rules unjudged', () => {
  assert.equal(buildTiktokSmartPlusRecipe({...smart}, false).steps.length, 3, 'a good brief still compiles');
  together(
    caught(() =>
      buildTiktokSmartPlusRecipe(
        {
          ...smart,
          name: '',
          call_to_action: 'LEARN_MORE',
          end_time: '2026-12-05T10:00:00+03:00',
          destination_url: 'ftp://x.example',
          pixel_id: '1',
        },
        false,
      ),
    ),
    code,
    ['name', 'call_to_action', 'end_time', 'destination_url', 'pixel_id'],
    5,
    'name',
  );
  const search = {...smart, keywords: [{keyword: 'shoes', match_type: 'BROAD_WORD'}]};
  aloneField(
    caught(() => buildTiktokSmartPlusSearchRecipe({...search, optimization_goal: 'BOGUS', pixel_id: '9'})),
    code,
    'optimization_goal',
  );
  aloneField(
    caught(() =>
      buildTiktokSmartPlusSearchRecipe({...search, identity_type: 'NOPE', identity_authorized_bc_id: 'abc'}),
    ),
    code,
    'identity_type',
  );
});

const brand = (path, body, accountId = '1234') => ({
  gateway: 'tiktok_native_action',
  method: 'POST',
  path,
  query: {},
  headers: {},
  accountId,
  body: {advertiser_id: accountId, ...body},
});
const pangle = body => brand('/v1.3/pangle_block_list/update/', body);
const hub = body => brand('/v1.3/tiktok_inventory_filters/update/', body);
const brandCode = 'INVALID_TIKTOK_BRAND_SAFETY';

test('row 238 brand safety, Pangle: the rules answer at once and the list rules wait for what they read', () => {
  together(
    caught(() =>
      assertTiktokBrandSafety(pangle({add_app_list: ['bad app'], delete_app_list: 'x', clear_old_app: 'yes', foo: 1})),
    ),
    brandCode,
    ['request', 'clear_old_app', 'add_app_list', 'delete_app_list'],
    4,
    'request',
  );
  alone(
    caught(() => assertTiktokBrandSafety(pangle({clear_old_app: 'x'}))),
    brandCode,
    'clear_old_app',
  );
  alone(
    caught(() => assertTiktokBrandSafety(pangle({clear_old_app: true, delete_app_list: ['com.example.game']}))),
    brandCode,
    'clear_old_app',
  );
  alone(
    caught(() => assertTiktokBrandSafety(pangle({}))),
    brandCode,
    'request',
  );
  alone(
    caught(() =>
      assertTiktokBrandSafety(pangle({add_app_list: ['com.example.game'], delete_app_list: ['com.example.game']})),
    ),
    brandCode,
    'add_app_list',
  );
});

test('row 238 brand safety, Hub: the settings answer at once; a refused tier leaves the others unjudged; the scope stays first', () => {
  together(
    caught(() =>
      assertTiktokBrandSafety(
        hub({
          cover_all_ad_objectives: 'x',
          brand_safety_type: 'STANDARD_INVENTORY',
          category_exclusion_ids: ['a'],
          vertical_sensitivity_id: 5,
          foo: 1,
        }),
      ),
    ),
    brandCode,
    ['request', 'cover_all_ad_objectives', 'category_exclusion_ids', 'vertical_sensitivity_id'],
    4,
    'request',
  );
  alone(
    caught(() =>
      assertTiktokBrandSafety(
        hub({cover_all_ad_objectives: true, brand_safety_type: 'BOGUS', category_exclusion_ids: 'x'}),
      ),
    ),
    brandCode,
    'brand_safety_type',
  );
  const other = pangle({add_app_list: 'x', foo: 1});
  other.body.advertiser_id = '9999';
  const e = caught(() => assertTiktokBrandSafety(other));
  assertRefused(e, 'ACCOUNT_SCOPE_MISMATCH');
  assert.equal(e.details.violations, undefined, 'the account scope is never collected');
});

const nk = (action, body, accountId = '1234') => ({
  gateway: 'tiktok_native_action',
  method: 'POST',
  path: '/v1.3/search_ad/negative_keyword/' + action + '/',
  query: {},
  headers: {},
  accountId,
  body: {advertiser_id: accountId, ...body},
});
const nkCode = 'INVALID_TIKTOK_NEGATIVE_KEYWORD';

test('rows 241 and 245 negative keywords: add answers every rule and every keyword at once; the duplicate rule waits for the names', () => {
  together(
    caught(() =>
      assertTiktokNegativeKeywords(
        nk('add', {
          object_type: 'BOGUS',
          object_ids: ['1', '1'],
          replace: 'x',
          keywords: [{name: '', match_type: 'X'}, {name: 'a!', match_type: 'BROAD_WORD'}, 5],
        }),
      ),
    ),
    nkCode,
    [
      'object_type',
      'object_ids',
      'replace',
      'keywords[0].name',
      'keywords[0].match_type',
      'keywords[1].name',
      'keywords[2]',
    ],
    7,
    'object_type',
  );
  const good = {object_type: 'CAMPAIGN', object_ids: ['1']};
  alone(
    caught(() => assertTiktokNegativeKeywords(nk('add', {...good, keywords: [{name: 'a'}, {name: 'A'}]}))),
    nkCode,
    'keywords',
  );
  alone(
    caught(() => assertTiktokNegativeKeywords(nk('add', {...good, keywords: [{name: 'a'}, {name: 'A'}, {name: ''}]}))),
    nkCode,
    'keywords[2].name',
  );
  // A list that is too long is a guard: it is refused alone and never walked.
  alone(
    caught(() => assertTiktokNegativeKeywords(nk('add', {...good, keywords: []}))),
    nkCode,
    'keywords',
  );
});

test('row 241 negative keywords: update and delete answer at once; the pairs wait for the IDs; the scope stays first', () => {
  together(
    caught(() =>
      assertTiktokNegativeKeywords(
        nk('update', {
          object_type: 'CAMPAIGN',
          object_id: 'x',
          old_keyword_id: 5,
          keyword: {name: '', match_type: 'Z'},
        }),
      ),
    ),
    nkCode,
    ['object_id', 'old_keyword_id', 'keyword.name', 'keyword.match_type'],
    4,
    'object_id',
  );
  together(
    caught(() =>
      assertTiktokNegativeKeywords(
        nk('delete', {
          object_type: 'BOGUS',
          object_id: '1',
          keyword_ids: ['k1'],
          keyword_info_to_delete: [5, {keyword_id: '', match_type: 'X'}],
        }),
      ),
    ),
    nkCode,
    [
      'object_type',
      'keyword_info_to_delete[0]',
      'keyword_info_to_delete[1].keyword_id',
      'keyword_info_to_delete[1].match_type',
    ],
    4,
    'object_type',
  );
  alone(
    caught(() =>
      assertTiktokNegativeKeywords(
        nk('delete', {object_type: 'ADGROUP', object_id: '1', keyword_ids: ['a', 'a'], keyword_info_to_delete: [5]}),
      ),
    ),
    nkCode,
    'keyword_ids',
  );
  const other = nk('add', {object_type: 'BOGUS'});
  other.body.advertiser_id = '9999';
  const e = caught(() => assertTiktokNegativeKeywords(other));
  assertRefused(e, 'ACCOUNT_SCOPE_MISMATCH');
  assert.equal(e.details.violations, undefined, 'the account scope is never collected');
});

const nka = (action, body) => nk(action, {object_type: 'ADVERTISER', ...body});

test('rows 242 and 243 account negative keywords: add, update and delete answer at once; the scope stays first', () => {
  together(
    caught(() =>
      assertTiktokAccountNegativeKeywords(
        nka('add', {
          object_ids: ['1234'],
          replace: true,
          keywords: [{name: '', match_type: 'X'}, 5],
        }),
      ),
    ),
    nkCode,
    ['replace', 'keywords[0].name', 'keywords[0].match_type', 'keywords[1]'],
    4,
    'replace',
  );
  alone(
    caught(() =>
      assertTiktokAccountNegativeKeywords(
        nka('add', {object_ids: ['1234'], keywords: [{name: 'a'}, {name: 'A'}, {name: ''}]}),
      ),
    ),
    nkCode,
    'keywords[2].name',
  );
  together(
    caught(() =>
      assertTiktokAccountNegativeKeywords(nka('update', {object_id: '1234', old_keyword_id: '', keyword: {name: 'x'}})),
    ),
    nkCode,
    ['old_keyword_id', 'keyword.match_type'],
    2,
    'old_keyword_id',
  );
  alone(
    caught(() =>
      assertTiktokAccountNegativeKeywords(
        nka('delete', {object_id: '1234', keyword_ids: [''], keyword_info_to_delete: [5]}),
      ),
    ),
    nkCode,
    'keyword_ids',
  );
  const e = caught(() => assertTiktokAccountNegativeKeywords(nka('add', {object_ids: ['9999'], replace: true})));
  assertRefused(e, 'ACCOUNT_SCOPE_MISMATCH');
  assert.equal(e.details.violations, undefined, 'the account scope is never collected');
});
