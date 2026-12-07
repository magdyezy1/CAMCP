import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {resolveSnapchatAttached} from '../dist/src/snapchat-attached.js';

/**
 * The public profile of a Snapchat creative (package r25-snap-profile; owner 2026-12-01: nobody types what the API proves). Snap's Creatives page lists
 * profile_properties.profile_id as required for a SNAP_AD and a REMINDER, and its Public Profile API (sharing policies of the ad account, allowlisted by Snap)
 * lists the profiles an ad account may use; the login sync stores that read as the account's `profiles` attachments.
 */
const account = 'acct-1';
const proof = 'GET /v1/adaccounts/{ad_account_id}/sharing_policies';
const profile = (id, name) => ({id, ...(name ? {name} : {}), proof});
const plan = (creatives, path = '/v1/adaccounts/' + account + '/creatives') => ({
  gateway: 'snapchat_native_action',
  accountId: account,
  action: 'snapchat_creative_create',
  method: 'POST',
  path,
  query: {},
  body: {creatives},
  headers: {},
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  evidence: 'synthetic',
  warnings: [],
});
const snapAd = extra => ({name: 'Ad', type: 'SNAP_AD', ...extra});
const run = (p, lookup) => {
  const reads = [];
  const stage = {
    open: () => async r => reads.push(r),
    callWith: (field, value) => ({field, value}),
    visible: () => [account],
    attached: kind => {
      assert.equal(kind, 'profiles');
      return lookup;
    },
    learn: () => {},
  };
  return resolveSnapchatAttached(p, stage).then(said => ({p, said, reads}));
};

test('a SNAP_AD creative that names no profile gets the account’s one profile, said in the review', async () => {
  const r = await run(plan([snapAd({profile_properties: {}}), snapAd()]), {
    candidates: [profile('p-1', 'Brand')],
    state: 'read',
  });
  assert.deepEqual(
    r.p.body.creatives.map(c => c.profile_properties.profile_id),
    ['p-1', 'p-1'],
  );
  assert.match(r.said.message, /^Snapchat public profile p-1, found automatically: .*sharing_policies/);
  assert.doesNotMatch(r.said.message, /Brand/);
  assert.deepEqual(r.reads, [], 'a stored row only chooses: nothing is read from Snap here');
});

test('several profiles are a choice of only those, each with the call that sends it', async () => {
  const p = plan([snapAd()]);
  await assert.rejects(
    run(p, {candidates: [profile('p-1', 'A'), profile('p-2')], state: 'read'}),
    e =>
      assertRefused(e, 'SNAPCHAT_PROFILE_CHOICE_REQUIRED') &&
      e.details.candidates.length === 2 &&
      e.details.candidates[1].next_call.value[0].profile_properties.profile_id === 'p-2',
  );
  assert.equal(p.body.creatives[0].profile_properties, undefined, 'nothing was chosen for the caller');
});

test('a list read to its end with no profile refuses with the reason', async () => {
  await assert.rejects(run(plan([snapAd()]), {candidates: [], state: 'read'}), e =>
    assertRefused(e, 'MISSING_PAYLOAD', {message: /list no public profile for this ad account/}),
  );
});

test('a list never read or not finished proves nothing: the request goes as written and Snap decides', async () => {
  for (const lookup of [
    {candidates: [], state: 'unread'},
    {candidates: [], state: 'incomplete', reasons: ['PROVIDER_ACCESS_DENIED']},
    {candidates: [profile('p-1')], state: 'incomplete'},
  ]) {
    const p = plan([snapAd()]);
    const r = await run(p, lookup);
    assert.equal(r.said, undefined, lookup.state);
    assert.equal(p.body.creatives[0].profile_properties, undefined, lookup.state);
  }
});

test('a typed profile, a type that does not require one, an edit and another route are never touched', async () => {
  const one = {candidates: [profile('p-1')], state: 'read'};
  const typed = await run(plan([snapAd({profile_properties: {profile_id: 'mine'}})]), one);
  assert.equal(typed.said, undefined);
  assert.equal(typed.p.body.creatives[0].profile_properties.profile_id, 'mine');
  const webView = await run(plan([{name: 'W', type: 'WEB_VIEW'}]), {candidates: [], state: 'unread'});
  assert.equal(webView.said, undefined);
  assert.equal(webView.p.body.creatives[0].profile_properties, undefined);
  const edit = {...plan([snapAd()]), method: 'PUT'};
  assert.equal((await run(edit, one)).said, undefined);
  const ads = await run(plan([snapAd()], '/v1/adaccounts/' + account + '/ads'), one);
  assert.equal(ads.said, undefined);
  assert.equal(ads.p.body.creatives[0].profile_properties, undefined);
  const other = {...plan([snapAd()]), gateway: 'x_ads_native_action'};
  assert.equal((await run(other, one)).said, undefined);
});
