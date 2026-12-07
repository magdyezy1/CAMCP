import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {resolveXAttached} from '../dist/src/x-attached.js';

/**
 * The author of a Tweet, a draft and a scheduled Tweet (package r25-identity-fill; owner 2026-12-01: nobody types what the API proves). `as_user_id` is a FULL
 * promotable user of the ad account, the list a catalog's `user_id` is already found from (src/x-attached.ts): exactly one FULL user is filled, several are a
 * choice of only those, none (or a list never read) says what X lacks, and a typed `as_user_id` is never touched. The review's own promotable-user read is the
 * proof (src/x-creative-writes.ts, src/x-draft-writes.ts, src/x-scheduled-tweets.ts), so nothing is read here.
 */
const account = 'acct1';
const user = (id, name, type = 'FULL') => ({
  id: 'pu' + id,
  name,
  proof: 'GET /12/accounts/{account_id}/promotable_users',
  facts: {user_id: id, promotable_user_type: type},
});
const stageOf = (candidates, state = 'read') => ({
  attached: kind => ({candidates: kind === 'profiles' ? candidates : [], state}),
  callWith: (field, value) => ({field, value, arguments: {payload: {[field.replace('payload.', '')]: value}}}),
});
const planOf = (path, body, method = 'POST') => ({
  gateway: 'x_ads_native_action',
  accountId: account,
  method,
  path: '/12/accounts/' + account + path,
  query: {},
  body,
  headers: {},
});
const routes = {
  tweet: ['/tweet', {text: 'Hello', card_uri: 'card://1', nullcast: true}, 'INVALID_X_CREATIVE'],
  draft: ['/draft_tweets', {text: 'Hello', nullcast: true}, 'INVALID_X_DRAFT'],
  scheduled: [
    '/scheduled_tweets',
    {text: 'Hello', scheduled_at: '2031-01-01T09:00:00Z', nullcast: true},
    'INVALID_X_SCHEDULED_TWEET',
  ],
};
for (const [name, [path, body, code]] of Object.entries(routes)) {
  test(
    name + ': the one FULL promotable user is the author, said in the review; a typed author is never touched',
    async () => {
      const plan = planOf(path, body),
        said = await resolveXAttached(plan, stageOf([user('333', 'Brand'), user('222', 'Staff', 'RETWEETS_ONLY')]));
      assert.equal(plan.body.as_user_id, '333');
      assert.deepEqual(plan.body.text, 'Hello', 'the rest of the body is as sent');
      assert.match(said.message, /^X promotable user 333, found automatically: .*promotable_users\)\.$/);
      assert.deepEqual(said.promotable_user, {id: '333'});
      const typed = planOf(path, {...body, as_user_id: '999'});
      assert.equal(await resolveXAttached(typed, stageOf([user('333', 'Brand')])), undefined);
      assert.equal(typed.body.as_user_id, '999');
    },
  );
  test(
    name +
      ': several FULL users are a choice of only those, each with the call that sends it; none and a list never read say what X lacks',
    async () => {
      const several = await resolveXAttached(
        planOf(path, body),
        stageOf([user('333', 'Brand'), user('111', 'Team')]),
      ).then(
        () => assert.fail('a choice was expected'),
        e => e,
      );
      assertRefused(several, 'X_PROMOTABLE_USER_CHOICE_REQUIRED');
      assert.equal(several.details.field, 'as_user_id');
      assert.deepEqual(
        several.details.candidates.map(c => c.id),
        ['333', '111'],
      );
      assert.equal(several.details.candidates[1].next_call.arguments.payload.as_user_id, '111');
      const none = await resolveXAttached(planOf(path, body), stageOf([user('222', 'Staff', 'RETWEETS_ONLY')])).then(
        () => assert.fail('a refusal was expected'),
        e => e,
      );
      assertRefused(none, code, {
        message: /lists no FULL promotable user.*Tweet is posted as one.*as_user_id yourself/,
      });
      assert.equal(none.details.field, 'as_user_id');
      const unread = await resolveXAttached(planOf(path, body), stageOf([], 'unread')).then(
        () => assert.fail('a refusal was expected'),
        e => e,
      );
      assertRefused(unread, code, {message: /has not read this account’s X promotable user list yet/});
      // One FULL user on a list that did not finish is not "exactly one": it is a refusal, never a fill.
      const plan = planOf(path, body);
      await assert.rejects(resolveXAttached(plan, stageOf([user('333', 'Brand')], 'incomplete')), e =>
        assertRefused(e, code),
      );
      assert.equal(plan.body.as_user_id, undefined);
    },
  );
}
test('a Tweet rename, a draft update, a scheduled Tweet update and a GET are no creates: no author is looked for', async () => {
  const one = stageOf([user('333', 'Brand')]);
  for (const plan of [
    planOf('/tweets/123/name', {name: 'x'}, 'PUT'),
    planOf('/draft_tweets/123', {text: 'x'}, 'PUT'),
    planOf('/scheduled_tweets/123', {text: 'x'}, 'PUT'),
    planOf('/tweet', {text: 'x'}, 'GET'),
  ]) {
    assert.equal(await resolveXAttached(plan, one), undefined, plan.method + ' ' + plan.path);
    assert.equal(plan.body.as_user_id, undefined);
  }
});
