import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {assertTiktokChangeLog} from '../dist/src/tiktok-change-logs.js';
import {assertTiktokImageEdit} from '../dist/src/tiktok-image-edits.js';
import {assertTiktokLibraryAsset} from '../dist/src/tiktok-library-assets.js';
import {assertTiktokBlockedWords} from '../dist/src/tiktok-blocked-words.js';
import {assertTiktokDeletion} from '../dist/src/tiktok-deletions.js';
import {assertTiktokIdentity} from '../dist/src/tiktok-identities.js';
import {assertTiktokCtaPortfolio} from '../dist/src/tiktok-cta-portfolios.js';
import {assertTiktokSmartPlusDeletion} from '../dist/src/tiktok-smart-plus-deletions.js';
import {assertTiktokTtVideoAuthorize} from '../dist/src/tiktok-tt-video-authorize.js';
import {assertTiktokTtVideoUnbind} from '../dist/src/tiktok-tt-video-unbind.js';

// r25-violations-waves-3b (TikTok, part 1): the change log, image edit, library asset, blocked word, deletion, identity, CTA portfolio,
// Smart+ deletion, Spark Ads authorize and unbind validators answer every broken independent rule at once, with the old first refusal as
// the envelope; a rule that reads what another refused does not run on it; the advertiser scope check stays first and alone.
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
const tt = (path, body, more = {}) => ({
  ...base,
  gateway: 'tiktok_native_action',
  method: 'POST',
  path,
  accountId: 'adv1',
  body,
  ...more,
});
const adv = {advertiser_id: 'adv1'};

test('change log: every window, filter and ID rule together; ordering keys and the advertiser rule are not repeated', () => {
  const path = '/v1.3/changelog/task/create/';
  const ok = {...adv, start_time: '2026-01-01 00:00:00', end_time: '2026-01-02 00:00:00'};
  together(
    caught(() => assertTiktokChangeLog(tt(path, {...adv, start_time: 'bad', timezone: 'x', module: 'NOPE', foo: 1}))),
    'INVALID_TIKTOK_CHANGE_LOG_TASK',
    ['request', 'start_time', 'timezone', 'module'],
    4,
    'request',
  );
  // The ordering keys have their own sentence, and the unqualified-key rule does not name them again.
  alone(
    caught(() => assertTiktokChangeLog(tt(path, {...ok, order_fields: 'x'}))),
    'INVALID_TIKTOK_CHANGE_LOG_TASK',
    'order_fields',
  );
  // A window that ends before it starts, IDs without a type: two rules, the ID list itself is fine.
  together(
    caught(() =>
      assertTiktokChangeLog(
        tt(path, {...adv, start_time: '2026-01-02 00:00:00', end_time: '2026-01-01 00:00:00', object_ids: ['1']}),
      ),
    ),
    'INVALID_TIKTOK_CHANGE_LOG_TASK',
    ['end_time', 'object_ids'],
    2,
    'end_time',
  );
  // The ADVERTISER rule reads the list: a list that was refused leaves it unjudged.
  alone(
    caught(() => assertTiktokChangeLog(tt(path, {...ok, object_type: 'ADVERTISER', object_ids: ['x']}))),
    'INVALID_TIKTOK_CHANGE_LOG_TASK',
    'object_ids',
  );
  together(
    caught(() => assertTiktokChangeLog(tt(path, {...ok, object_type: 'INSTANT_FORM', object_ids: ['x']}))),
    'INVALID_TIKTOK_CHANGE_LOG_TASK',
    ['object_ids', 'object_type'],
    2,
    'object_ids',
  );
});

test('image edit: unknown key, image, method, size and name together', () => {
  together(
    caught(() =>
      assertTiktokImageEdit(
        tt('/v1.3/creative/image/edit/', {
          ...adv,
          image_id: '../x',
          width: 0,
          height: 5,
          edit_method: 'bad',
          image_name: ' x',
          foo: 1,
        }),
      ),
    ),
    'INVALID_TIKTOK_IMAGE_EDIT',
    ['request', 'image_id', 'edit_method', 'width', 'image_name'],
    5,
    'request',
  );
});

test('library asset: a rename and a deletion each judge every rule; a deletion with no list names the missing one once', () => {
  together(
    caught(() =>
      assertTiktokLibraryAsset(tt('/v1.3/file/image/ad/update/', {...adv, image_id: 'a b', file_name: ' ', foo: 1})),
    ),
    'INVALID_TIKTOK_LIBRARY_ASSET',
    ['request', 'image_id', 'file_name'],
    3,
    'request',
  );
  together(
    caught(() =>
      assertTiktokLibraryAsset(
        tt('/v1.3/creative/asset/delete/', {...adv, image_ids: [], video_ids: ['a', 'a'], foo: 1}),
      ),
    ),
    'INVALID_TIKTOK_LIBRARY_ASSET',
    ['request', 'image_ids', 'video_ids'],
    3,
    'request',
  );
  alone(
    caught(() => assertTiktokLibraryAsset(tt('/v1.3/creative/asset/delete/', {...adv}))),
    'INVALID_TIKTOK_LIBRARY_ASSET',
    'image_ids',
  );
});

test('blocked words: an export judges its list and language; an update judges the difference only for two good words', () => {
  together(
    caught(() =>
      assertTiktokBlockedWords(tt('/v1.3/blockedword/task/create/', {...adv, blocked_words: [], lang: 'XX'})),
    ),
    'INVALID_TIKTOK_BLOCKED_WORD',
    ['blocked_words', 'lang'],
    2,
    'blocked_words',
  );
  alone(
    caught(() => assertTiktokBlockedWords(tt('/v1.3/blockedword/create/', {...adv, blocked_words: ['a', 'A']}))),
    'INVALID_TIKTOK_BLOCKED_WORD',
    'blocked_words',
  );
  const update = body => caught(() => assertTiktokBlockedWords(tt('/v1.3/blockedword/update/', {...adv, ...body})));
  alone(update({old_word: ' ', new_word: ' '}), 'INVALID_TIKTOK_BLOCKED_WORD', 'old_word');
  alone(update({old_word: 'a', new_word: 'A'}), 'INVALID_TIKTOK_BLOCKED_WORD', 'new_word');
});

test('deletion: an identity judges its type and ID; a saved audience request has one list rule', () => {
  together(
    caught(() => assertTiktokDeletion(tt('/v1.3/identity/delete/', {...adv, identity_type: 'X', identity_id: ' '}))),
    'INVALID_TIKTOK_DELETION',
    ['identity_type', 'identity_id'],
    2,
    'identity_type',
  );
  alone(
    caught(() =>
      assertTiktokDeletion(tt('/v1.3/dmp/saved_audience/delete/', {...adv, saved_audience_ids: ['1', '1']})),
    ),
    'INVALID_TIKTOK_DELETION',
    'saved_audience_ids',
  );
});

test('identity: unknown key, advertiser, name and image together; the length rule stays with the name', () => {
  together(
    caught(() =>
      assertTiktokIdentity(tt('/v1.3/identity/create/', {}), {
        advertiser_id: 'other',
        display_name: ' ',
        image_uri: 'bad uri',
        foo: 1,
      }),
    ),
    'INVALID_TIKTOK_IDENTITY',
    ['foo', 'advertiser_id', 'display_name', 'image_uri'],
    4,
    'foo',
  );
  aloneField(
    caught(() => assertTiktokIdentity(tt('/v1.3/identity/create/', {}), {display_name: 'x'.repeat(101)})),
    'INVALID_TIKTOK_IDENTITY',
    'display_name',
  );
});

test('CTA portfolio: top rules and every group rule together; duplicates wait for their own rule; the group count is a guard', () => {
  const plan = tt('/v1.3/creative/portfolio/create/', {});
  together(
    caught(() =>
      assertTiktokCtaPortfolio(plan, {
        advertiser_id: 'other',
        creative_portfolio_type: 'X',
        portfolio_content: [
          {asset_content: 'Learn more', asset_ids: ['1']},
          {asset_content: 'learn_more', asset_ids: ['1', 'x']},
          5,
        ],
      }),
    ),
    'INVALID_TIKTOK_CTA_PORTFOLIO',
    [
      'advertiser_id',
      'creative_portfolio_type',
      'portfolio_content[1].asset_content',
      'portfolio_content[1].asset_ids',
      'portfolio_content[2]',
    ],
    5,
    'advertiser_id',
  );
  // A group with an unknown key and a bad text is two violations; the text is never judged twice.
  together(
    caught(() =>
      assertTiktokCtaPortfolio(plan, {
        creative_portfolio_type: 'CTA',
        portfolio_content: [{asset_content: ' ', asset_ids: ['1'], foo: 1}],
      }),
    ),
    'INVALID_TIKTOK_CTA_PORTFOLIO',
    ['portfolio_content[0].foo', 'portfolio_content[0].asset_content'],
    2,
    'portfolio_content[0].foo',
  );
  // The duplicate-ID rule reads an ID list that held.
  aloneField(
    caught(() =>
      assertTiktokCtaPortfolio(plan, {
        creative_portfolio_type: 'CTA',
        portfolio_content: [
          {asset_content: 'A', asset_ids: ['1', '2']},
          {asset_content: 'B', asset_ids: ['2']},
        ],
      }),
    ),
    'INVALID_TIKTOK_CTA_PORTFOLIO',
    'portfolio_content[1].asset_ids',
  );
  // The group count is a size guard: the groups are not walked.
  aloneField(
    caught(() => assertTiktokCtaPortfolio(plan, {creative_portfolio_type: 'CTA', portfolio_content: []})),
    'INVALID_TIKTOK_CTA_PORTFOLIO',
    'portfolio_content',
  );
});

test('Smart+ deletion: unknown key, advertiser and ID list together', () => {
  together(
    caught(() =>
      assertTiktokSmartPlusDeletion(
        tt('/v1.3/smart_plus/campaign/status/update/', {
          advertiser_id: 'other',
          operation_status: 'DELETE',
          campaign_ids: ['1', '1'],
          foo: 1,
        }),
      ),
    ),
    'INVALID_TIKTOK_SMART_PLUS_DELETION',
    ['foo', 'advertiser_id', 'campaign_ids'],
    3,
    'foo',
  );
});

test('Spark Ads authorize: every rule together; the same-code rule waits for both codes; a held plan judges its digest', () => {
  const path = '/v1.3/tt_video/authorize/';
  together(
    caught(() =>
      assertTiktokTtVideoAuthorize(
        tt(path, {advertiser_id: 'other', auth_code: 'a', original_post_auth_code: 'abcd efg', foo: 1}),
      ),
    ),
    'INVALID_TIKTOK_TT_VIDEO_AUTHORIZATION',
    ['foo', 'advertiser_id', 'auth_code', 'original_post_auth_code'],
    4,
    'foo',
  );
  // Two equal codes that are both too short: the shape rules only, the same-code rule is not judged on them.
  together(
    caught(() => assertTiktokTtVideoAuthorize(tt(path, {...adv, auth_code: 'a', original_post_auth_code: 'a'}))),
    'INVALID_TIKTOK_TT_VIDEO_AUTHORIZATION',
    ['auth_code', 'original_post_auth_code'],
    2,
    'auth_code',
  );
  aloneField(
    caught(() => assertTiktokTtVideoAuthorize(tt(path, {...adv, auth_code: 'abcd', original_post_auth_code: 'abcd'}))),
    'INVALID_TIKTOK_TT_VIDEO_AUTHORIZATION',
    'original_post_auth_code',
  );
  together(
    caught(() => assertTiktokTtVideoAuthorize(tt(path, {advertiser_id: 'other'}, {heldSecrets: {}}))),
    'INVALID_TIKTOK_TT_VIDEO_AUTHORIZATION',
    ['advertiser_id', 'auth_code'],
    2,
    'advertiser_id',
  );
});

test('Spark Ads unbind: unknown key, advertiser and item together', () => {
  together(
    caught(() =>
      assertTiktokTtVideoUnbind(tt('/v1.3/tt_video/unbind/', {advertiser_id: 'other', item_id: 'x', foo: 1})),
    ),
    'INVALID_TIKTOK_TT_VIDEO_UNBIND',
    ['foo', 'advertiser_id', 'item_id'],
    3,
    'foo',
  );
});

test('the selected advertiser is checked first and alone, whatever else is broken', () => {
  // Every other field is missing, so each family has rules to break beside the scope.
  const bad = {advertiser_id: 'other'};
  for (const [assert_, path] of [
    [assertTiktokChangeLog, '/v1.3/changelog/task/create/'],
    [assertTiktokImageEdit, '/v1.3/creative/image/edit/'],
    [assertTiktokLibraryAsset, '/v1.3/creative/asset/delete/'],
    [assertTiktokBlockedWords, '/v1.3/blockedword/create/'],
    [assertTiktokDeletion, '/v1.3/identity/delete/'],
  ]) {
    const e = caught(() => assert_(tt(path, bad)));
    assertRefused(e, 'ACCOUNT_SCOPE_MISMATCH', {status: 403});
    assert.equal(e.details.violations, undefined);
  }
});
