import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {snapchatAssetUsageFixture} from './fixtures/snapchat-asset-usage-data.mjs';
import {assertSnapchatClaimMedia} from '../dist/src/snapchat-claim-media.js';
import {assertSnapDisclaimers} from '../dist/src/snapchat-offer-disclaimers.js';
import {assertSnapTemplate} from '../dist/src/snapchat-dynamic-templates.js';
import {assertSnapchatMediaCopy} from '../dist/src/snapchat-media-copy.js';
import {buildSnapchatLeadRecipe, buildSnapchatTrafficRecipe} from '../dist/src/snapchat-traffic-recipe.js';
import {validateSnapchatByIds} from '../dist/src/snapchat-by-ids.js';
import {snapchatDailyRange} from '../dist/src/snapchat-evidence.js';
import {assertXScheduled} from '../dist/src/x-scheduled-tweets.js';
import {assertXConversationCard} from '../dist/src/x-conversation-cards.js';
import {assertXAssociation} from '../dist/src/x-line-item-associations.js';
import {assertXPrerollCta} from '../dist/src/x-preroll-ctas.js';
import {assertXMedia} from '../dist/src/x-media-library.js';
import {assertXCurated} from '../dist/src/x-curated-categories.js';

// r25-violations-waves-3b (fork C): the Snapchat and X write validators of wave 3. Each answers every broken independent rule at once, each
// entry naming its field, and keeps the old first refusal as the envelope; a rule that reads what another refused does not run on it, and the
// account scope check stays first and alone. Every test sends two or more independent violations, so the throw-first mutant of its site
// answers one.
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
const snap = (method, path, body, over = {}) => ({
  ...base,
  gateway: 'snapchat_native_action',
  method,
  path,
  accountId: 'acc1',
  body,
  ...over,
});
const x = (method, path, body, over = {}) => ({
  ...base,
  gateway: 'x_ads_native_action',
  method,
  path,
  accountId: 'acc1',
  body,
  ...over,
});

test('Snapchat claim media: snap_id, body and headers together; the scope stays first and alone', () => {
  const claim = over =>
    snap('POST', '/v1/adaccounts/acc1/claim_media_by_snap_reference', undefined, {
      action: 'snapchat_adaccounts_ad_account_id_claim_media_by_snap_reference_create',
      query: {snap_id: 'x'},
      ...over,
    });
  const e = together(
    caught(() => assertSnapchatClaimMedia(claim({body: {a: 1}, headers: {'X-Foo': '1'}}))),
    'INVALID_SNAPCHAT_CLAIM_MEDIA',
    ['snap_id', 'body', 'headers'],
    3,
    'snap_id',
  );
  assert.match(e.message, /^Name the Snap with snap_id/);
  const scope = caught(() => assertSnapchatClaimMedia(claim({accountId: 'other', body: {a: 1}})));
  assertRefused(scope, 'ACCOUNT_SCOPE_MISMATCH', {status: 403});
  assert.equal(scope.details.violations, undefined);
});

test('Snapchat offer disclaimers: query, each disclaimer rule and each element together; the text rules wait for the render type', () => {
  const path = '/v1/adaccounts/acc1/offer_disclaimers';
  const e = together(
    caught(() =>
      assertSnapDisclaimers(
        snap(
          'POST',
          path,
          {
            offer_disclaimers: [{name: ' ', ad_account_id: 'other', disclaimer_render_type: 'STATIC'}, 5],
          },
          {query: {z: '1'}},
        ),
      ),
    ),
    'INVALID_SNAPCHAT_OFFER_DISCLAIMER',
    [
      'query',
      'offer_disclaimers[0].ad_account_id',
      'offer_disclaimers[0].name',
      'offer_disclaimers[0].disclaimer_text',
      'offer_disclaimers[1]',
    ],
    5,
    'query',
  );
  assert.match(e.message, /^Offer disclaimer reviews take no query/);
  // A mistyped render type leaves the text rules unjudged.
  alone(
    caught(() =>
      assertSnapDisclaimers(
        snap('POST', path, {
          offer_disclaimers: [{name: 'n', ad_account_id: 'acc1', disclaimer_render_type: 'WAT', disclaimer_text: 5}],
        }),
      ),
    ),
    'INVALID_SNAPCHAT_OFFER_DISCLAIMER',
    'offer_disclaimers[0].disclaimer_render_type',
  );
  // A name that is refused is not recorded, so it cannot also be a duplicate.
  const row = {name: 'n', ad_account_id: 'acc1', disclaimer_render_type: 'STATIC', disclaimer_text: 't'};
  alone(
    caught(() => assertSnapDisclaimers(snap('POST', path, {offer_disclaimers: [row, row]}))),
    'INVALID_SNAPCHAT_OFFER_DISCLAIMER',
    'offer_disclaimers[1].name',
  );
  together(
    caught(() => assertSnapDisclaimers(snap('DELETE', path + '/d1', {a: 1}, {query: {z: '1'}}))),
    'INVALID_SNAPCHAT_OFFER_DISCLAIMER',
    ['query', 'body'],
    2,
    'query',
  );
});

const renderUrl = 'https://ads-interfaces.sc-cdn.net/adformats/templates/V2/index.html';
const template = {
  ad_account_id: 'acc1',
  name: 't',
  ios_url: renderUrl,
  android_url: renderUrl,
  layout: 'FIT',
  text_fields: ['title'],
};
test('Snapchat dynamic templates: every template rule and every overlay rule together; the overlay rules that read the type wait for it', () => {
  const path = '/v1/adaccounts/acc1/dynamic_templates';
  const e = together(
    caught(() =>
      assertSnapTemplate(
        snap('POST', path, {
          dynamic_templates: [
            {
              ad_account_id: 'other',
              name: ' ',
              ios_url: 'x',
              android_url: 'x',
              layout: 'NOPE',
              text_fields: [],
              overlay_specs: [{type: 'TEXTT', position: 'NOPE'}],
            },
          ],
        }),
      ),
    ),
    'INVALID_SNAPCHAT_DYNAMIC_TEMPLATE',
    [
      'dynamic_templates[0].ad_account_id',
      'dynamic_templates[0].name',
      'dynamic_templates[0].ios_url',
      'dynamic_templates[0].layout',
      'dynamic_templates[0].text_fields',
      'dynamic_templates[0].overlay_specs[0].type',
      'dynamic_templates[0].overlay_specs[0].position',
    ],
    7,
    'dynamic_templates[0].ad_account_id',
  );
  assert.match(e.message, /ad_account_id is the selected ad account/);
  // A mistyped overlay type leaves the media and properties rules unjudged.
  alone(
    caught(() =>
      assertSnapTemplate(
        snap('POST', path, {
          dynamic_templates: [
            {
              ...template,
              overlay_specs: [{type: 'TEXTT', position: 'CENTER', text_overlay_properties: {shape: 'x'}}],
            },
          ],
        }),
      ),
    ),
    'INVALID_SNAPCHAT_DYNAMIC_TEMPLATE',
    'dynamic_templates[0].overlay_specs[0].type',
  );
  const frame = {type: 'FRAME', media_id: 'm1', position: 'CENTER'};
  alone(
    caught(() =>
      assertSnapTemplate(snap('POST', path, {dynamic_templates: [{...template, overlay_specs: [frame, frame]}]})),
    ),
    'INVALID_SNAPCHAT_DYNAMIC_TEMPLATE',
    'dynamic_templates[0].overlay_specs',
  );
  // The scope stays first and alone.
  const scope = caught(() => assertSnapTemplate(snap('POST', path, {dynamic_templates: 5}, {accountId: 'other'})));
  assertRefused(scope, 'ACCOUNT_SCOPE_MISMATCH', {status: 403});
});

test('Snapchat media copy: query, destination and duplicate rules and a bad element together', () => {
  const e = together(
    caught(() =>
      assertSnapchatMediaCopy(
        snap(
          'POST',
          '/v1/adaccounts/acc1/media_copy',
          {
            media_copy: [
              {source_media_id: 'm1', source_ad_account_id: 'acc1'},
              {source_media_id: 'm1', source_ad_account_id: 'acc2'},
              5,
            ],
          },
          {query: {z: '1'}},
        ),
      ),
    ),
    'INVALID_SNAPCHAT_MEDIA_COPY',
    ['query', 'media_copy[0].source_ad_account_id', 'media_copy[1].source_media_id', 'media_copy[2]'],
    4,
    'query',
  );
  assert.match(e.message, /^Media copies take no query/);
});

const recipeBase = {
  name: 'n',
  account_id: 'acc1',
  connection_id: 'c1',
  currency: 'USD',
  daily_budget: '10',
  country_codes: ['US'],
  creative_id: '11111111-1111-4111-8111-111111111111',
  regulated_content: false,
  start_time: '2030-01-01T00:00:00Z',
};
test('Snapchat launch recipe: identity, declaration, countries, budget and start together, with the codes of each; the prerequisite and the order wait for their input', () => {
  const e = together(
    caught(() =>
      buildSnapchatTrafficRecipe({
        ...recipeBase,
        name: ' ',
        regulated_content: 'yes',
        country_codes: ['us'],
        daily_budget: '1',
        start_time: 'nope',
      }),
    ),
    'RECIPE_INPUT_INVALID',
    ['name', 'regulated_content', 'country_codes', 'daily_budget', 'start_time'],
    5,
    'name',
  );
  // Several codes: every entry names its own, and the envelope keeps the first.
  assert.equal(e.details.violations.find(v => v.field === 'daily_budget').code, 'INVALID_RECIPE_MONEY');
  assert.equal(e.details.violations.find(v => v.field === 'start_time').code, 'RECIPE_DATE_INVALID');
  // A refused declaration is not also a prerequisite; a true declaration is.
  alone(
    caught(() => buildSnapchatTrafficRecipe({...recipeBase, regulated_content: true})),
    'RECIPE_PREREQUISITES_REQUIRED',
    'regulated_content',
  );
  // An end before the start is the only break once both are valid; a refused end is not also an order break.
  aloneField(
    caught(() => buildSnapchatTrafficRecipe({...recipeBase, end_time: '2029-01-01T00:00:00Z'})),
    'RECIPE_DATE_INVALID',
    'end_time',
  );
  aloneField(
    caught(() => buildSnapchatTrafficRecipe({...recipeBase, end_time: 'nope'})),
    'RECIPE_DATE_INVALID',
    'end_time',
  );
  // The lead goal is the first rule of the old order and is collected with the rest.
  together(
    caught(() => buildSnapchatLeadRecipe({...recipeBase, name: ' '})),
    'RECIPE_INPUT_REQUIRED',
    ['optimization_goal', 'name'],
    2,
    'optimization_goal',
  );
});

test('Snapchat fetch by IDs: entries, duplicates and the query together; a refused body leaves the entries unread', () => {
  const ids = body => snap('POST', '/v1/adaccounts/a1/get_ads_by_ids', body, {query: {z: '1'}});
  const e = together(
    caught(() => validateSnapchatByIds(ids({entity_ids: [{id: 'a'}, {id: 'a'}, {id: 'bad id!'}, 5]}))),
    'INVALID_ARGUMENT',
    ['payload.entity_ids.1', 'payload.entity_ids.2', 'payload.entity_ids.3', 'query.z'],
    4,
    'payload.entity_ids.1',
  );
  assert.match(e.message, /names a twice/);
  together(
    caught(() => validateSnapchatByIds(ids({x: 1}))),
    'INVALID_ARGUMENT',
    ['payload', 'query.z'],
    2,
    'payload',
  );
});

test('Snapchat daily range: dates, timezone, window and declaration; each waits for what it reads', () => {
  const e = together(
    caught(() => snapchatDailyRange({date_from: 'nope', date_to: 'also', timezone: 5})),
    'REPORT_DATE_MISMATCH',
    ['date_from', 'date_to', 'timezone'],
    3,
    'date_from',
  );
  assert.equal(e.details.violations.find(v => v.field === 'timezone').code, 'INVALID_ARGUMENT');
  // An unknown zone leaves the window unjudged (it needs today of that zone).
  alone(
    caught(() => snapchatDailyRange({date_from: '2026-01-01', date_to: '2026-01-02', timezone: 'Not/AZone'})),
    'INVALID_TIMEZONE',
    'timezone',
  );
  // A window that is not closed does not also lack its declaration.
  alone(
    caught(() => snapchatDailyRange({date_from: '2026-01-01', date_to: '2026-03-01', timezone: 'UTC'})),
    'INVALID_ARGUMENT',
    'semantics',
  );
  alone(
    caught(() => snapchatDailyRange({date_from: '2026-01-01', date_to: '2026-01-02', timezone: 'UTC'})),
    'INVALID_ARGUMENT',
    'complete',
  );
});

test('Snapchat asset usage: a mistyped view and a bad limit are refused together, before any request', async t => {
  const f = snapchatAssetUsageFixture(t),
    r = await f.call({reference_view: 'ad_images', limit: 0});
  assert.equal(r.success, false);
  assert.equal(r.error.code, 'INVALID_ARGUMENT');
  assert.equal(f.requests.length, 0);
  const text = JSON.stringify(r.error);
  assert.ok(text.includes('creative-reference view'), text);
  assert.ok(text.includes('creative-reference limit'), text);
});

test('X scheduled Tweets: every body rule together; the lead time and the pair rules wait for their input; the scope stays first', () => {
  const path = '/12/accounts/acc1/scheduled_tweets';
  const e = together(
    caught(() =>
      assertXScheduled(
        x('POST', path, {
          as_user_id: 'x',
          scheduled_at: 'nope',
          text: 5,
          nullcast: false,
          card_uri: 'bad',
          media_keys: 5,
          bogus: 1,
        }),
      ),
    ),
    'INVALID_X_SCHEDULED_TWEET',
    ['body', 'as_user_id', 'scheduled_at', 'nullcast', 'text', 'card_uri', 'media_keys'],
    7,
    'body',
  );
  assert.match(e.message, /^Unqualified fields: bogus/);
  // A refused time is not also too soon.
  alone(
    caught(() => assertXScheduled(x('POST', path, {as_user_id: '123', scheduled_at: 'nope', text: 'hi'}))),
    'INVALID_X_SCHEDULED_TWEET',
    'scheduled_at',
  );
  together(
    caught(() => assertXScheduled(x('DELETE', path + '/0', {a: 1}, {query: {z: '1'}}))),
    'INVALID_X_SCHEDULED_TWEET',
    ['query', 'path', 'body'],
    3,
    'query',
  );
  const scope = caught(() => assertXScheduled(x('POST', path, {bogus: 1}, {accountId: 'other'})));
  assertRefused(scope, 'ACCOUNT_SCOPE_MISMATCH', {status: 403});
});

test('X conversation cards: poll and conversation rules together; the comparisons wait for the values they compare', () => {
  const poll = '/12/accounts/acc1/cards/poll';
  together(
    caught(() =>
      assertXConversationCard(x('POST', poll, {name: ' ', duration_in_minutes: 1, first_choice: 'a', bogus: 1})),
    ),
    'INVALID_X_CONVERSATION_CARD',
    ['body', 'name', 'duration_in_minutes', 'first_choice'],
    4,
    'body',
  );
  // A refused choice is not also a duplicate.
  alone(
    caught(() =>
      assertXConversationCard(
        x('POST', poll, {name: 'n', duration_in_minutes: 60, first_choice: 'a', second_choice: 5}),
      ),
    ),
    'INVALID_X_CONVERSATION_CARD',
    'second_choice',
  );
  alone(
    caught(() =>
      assertXConversationCard(
        x('POST', poll, {name: 'n', duration_in_minutes: 60, first_choice: 'A', second_choice: 'a'}),
      ),
    ),
    'INVALID_X_CONVERSATION_CARD',
    'first_choice',
  );
  together(
    caught(() =>
      assertXConversationCard(x('POST', '/12/accounts/acc1/cards/image_conversation', {name: 'n', first_cta: 'bad'})),
    ),
    'INVALID_X_CONVERSATION_CARD',
    ['first_cta', 'first_cta_tweet', 'media_key', 'thank_you_text', 'title'],
    5,
    'first_cta',
  );
  const scope = caught(() => assertXConversationCard(x('POST', poll, {name: ' '}, {accountId: 'other'})));
  assertRefused(scope, 'ACCOUNT_SCOPE_MISMATCH', {status: 403});
});

test('X line item associations: body, line item and resource rules together; a delete judges the query and the body', () => {
  together(
    caught(() =>
      assertXAssociation(x('POST', '/12/accounts/acc1/promoted_accounts', {line_item_id: 'BAD ID', user_id: 5, z: 1})),
    ),
    'INVALID_X_LINE_ITEM_ASSOCIATION',
    ['body', 'line_item_id', 'user_id'],
    3,
    'body',
  );
  together(
    caught(() =>
      assertXAssociation(
        x('POST', '/12/accounts/acc1/media_creatives', {
          line_item_id: 'li1',
          account_media_id: 5,
          landing_url: 'ftp://x',
        }),
      ),
    ),
    'INVALID_X_LINE_ITEM_ASSOCIATION',
    ['account_media_id', 'landing_url'],
    2,
    'account_media_id',
  );
  together(
    caught(() => assertXAssociation(x('DELETE', '/12/accounts/acc1/promoted_accounts/abc', {a: 1}, {query: {z: '1'}}))),
    'INVALID_X_LINE_ITEM_ASSOCIATION',
    ['query', 'body'],
    2,
    'query',
  );
});

test('X pre-roll calls to action: line item, button and URL together', () => {
  together(
    caught(() =>
      assertXPrerollCta(
        x('POST', '/12/accounts/acc1/preroll_call_to_actions', {
          line_item_id: 'BAD',
          call_to_action: 'NOPE',
          call_to_action_url: 'ftp://x',
        }),
      ),
    ),
    'INVALID_X_PREROLL_CTA',
    ['line_item_id', 'call_to_action', 'call_to_action_url'],
    3,
    'line_item_id',
  );
  together(
    caught(() =>
      assertXPrerollCta(x('DELETE', '/12/accounts/acc1/preroll_call_to_actions/c1', {a: 1}, {query: {z: '1'}})),
    ),
    'INVALID_X_PREROLL_CTA',
    ['query', 'body'],
    2,
    'query',
  );
});

test('X media library: the path, the body keys and every field rule together', () => {
  together(
    caught(() =>
      assertXMedia(
        x(
          'PUT',
          '/12/accounts/acc1/media_library/3_123',
          {name: ' ', title: 5, poster_media_key: 'x', bogus: 1},
          {query: {z: '1'}},
        ),
      ),
    ),
    'INVALID_X_MEDIA_LIBRARY',
    ['query', 'body', 'name', 'title', 'poster_media_key'],
    5,
    'query',
  );
  together(
    caught(() => assertXMedia(x('DELETE', '/12/accounts/acc1/media_library/abc', {a: 1}))),
    'INVALID_X_MEDIA_LIBRARY',
    ['path', 'body'],
    2,
    'path',
  );
});

test('X curated categories: body keys, line item and category together', () => {
  together(
    caught(() =>
      assertXCurated(
        x('POST', '/12/accounts/acc1/line_item_curated_categories', {
          line_item_id: 'BAD ID',
          curated_category_id: 5,
          z: 1,
        }),
      ),
    ),
    'INVALID_X_CURATED_CATEGORY',
    ['body', 'line_item_id', 'curated_category_id'],
    3,
    'body',
  );
  const scope = caught(() =>
    assertXCurated(x('POST', '/12/accounts/acc1/line_item_curated_categories', {z: 1}, {accountId: 'other'})),
  );
  assertRefused(scope, 'ACCOUNT_SCOPE_MISMATCH', {status: 403});
});
