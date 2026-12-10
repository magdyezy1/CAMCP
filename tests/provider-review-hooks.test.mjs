import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {MirrorError} from '../dist/src/errors.js';
import {providerHooks, registeredProviderHooks} from '../dist/src/provider-hooks.js';
import {isProviderModule, providerRegistries} from '../tools/architecture-map.mjs';
import {assertRedditWriteScopes} from '../dist/src/reddit-writes.js';
import {
  assertMeasurementScopes,
  optionalMissingState as measurementOptionalMissing,
} from '../dist/src/measurement-writes.js';
import {optionalMissingState} from '../dist/src/write-common.js';
import {snapAdLeadFormFollowUps} from '../dist/src/snapchat-ad-creatives.js';
import {assertSnapCreativeReferences} from '../dist/src/snapchat-lead-forms.js';
import {snapchatAffectedAdsDisclosure} from '../dist/src/snapchat-affected-ad-pages.js';
import {tiktokInstantFormFollowUps, tiktokInstantFormRead} from '../dist/src/tiktok-instant-forms.js';
import {placeActionSafe} from '../dist/src/google-place-action-links.js';
import {metaAdSetAudienceChoice} from '../dist/src/meta-contracts.js';
import {metaCreativeCreate} from '../dist/src/meta-creative-state.js';
import {validateXTargetingState, xTargetingDeleteParentRead} from '../dist/src/x-targeting-writes.js';
import {xCampaignCreatePrerequisites} from '../dist/src/x-entity-batches.js';
import {stateRead} from '../dist/src/write-snapshots.js';

// ARC-01 phase B (wave 4c), the review: src/write-review.ts named each provider where its own part of a reviewed write
// ran (Apple's shared budget, Reddit's write scopes, Microsoft's grant, the measurement providers' permissions, Meta's
// creative identity, Snapchat's observation, lead forms, creative references and affected ads, TikTok's Instant Form
// pages and prerequisites, Google's targeting and paused parents, Meta's audience choice, X's paused line item,
// Business Profile's safe request and Tag Manager's fingerprint). Those parts are now its adapter's `writes` hooks; the
// review keeps every generic rule and its order, and asks the provider where it named it. The call-replay proof of the
// move is in docs/review/ARCHITECTURE.md (section 9).

const plan = (gateway, method, path, fields = {}) => ({
  gateway,
  action: 'native',
  method,
  path,
  query: {},
  headers: {},
  body: {},
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  accountId: '123',
  evidence: 'TEST',
  warnings: [],
  ...fields,
});
const refusal = (run, code, message) => {
  try {
    run();
  } catch (error) {
    if (!(error instanceof MirrorError)) throw error;
    assert.equal(error.code, code, error.message);
    if (message) assert.match(error.message, message);
    return;
  }
  assert.fail('expected ' + code + ', but the check accepted the request');
};
const writes = gateway => providerHooks(gateway)?.writes;

test('the review and its state reads name no provider and import no provider module', () => {
  for (const file of ['src/write-review.ts', 'src/write-snapshots.ts']) {
    const source = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.deepEqual(
      [...source.matchAll(/['"]([a-z0-9_]+_native_action)['"]/g)].map(m => m[1]),
      [],
      file,
    );
    assert.deepEqual(
      [...source.matchAll(/from '\.\/([^']+)\.js'/g)]
        .map(m => 'src/' + m[1] + '.ts')
        .filter(f => isProviderModule(f) && !providerRegistries.includes(f)),
      [],
      file,
    );
  }
});

test('each provider declares exactly the review hooks of the parts the review named it for, frozen', () => {
  const declared = Object.fromEntries(
    registeredProviderHooks.filter(h => h.writes).map(h => [h.gateway, Object.keys(h.writes).sort()]),
  );
  assert.deepEqual(declared, {
    google_ads_native_action: [
      // The spending policy's (src/spend-policy.ts): its user-access switches and its money fields.
      'accessPolicy',
      // r25-fr-gleft L2: a remove-only prepare whose every target the state read shows REMOVED answers no_change (src/google-paused-parents.ts).
      'alreadyRemoved',
      'batch',
      // r25-fr-listings (the owner's friction report A2): the copy of product trees and the match of a list of item ids, built from the trees
      // the service reads and prepared as one write group (src/google-listing-group-build.ts). The review names no provider for it.
      'build',
      // r25-bulk-edits: "set field F to V on these entities", the table of levels and fields each provider takes (src/bulk-edits.ts); every table is listed here.
      'bulk',
      'confirms',
      'createdLookup',
      // r25-fr-live-gaps (g2): the removal of budgets that no campaign uses, asked by the spending acknowledgement (src/preflight.ts) and the
      // effects (src/write-effects.ts) when they are given the review's state.
      'inertRemoval',
      'moneyFields',
      // r25-name-uniqueness (2026-12-04): the names a create or rename claims, read before it is sent (src/google-name-lookup.ts).
      'nameLookup',
      'namedTargets',
      // r25-field-pausedspend (the owner's decision of 2026-11-19): the creates under a parent the review reads PAUSED, asked by the
      // spending acknowledgement (src/preflight.ts) when it is given the review's state.
      'pausedChildCreation',
      'prerequisites',
      // The spending policy's (r25-mf-caps, review F4): the amount of the budget a campaign is moved to and of the one it leaves.
      'referencedMoney',
      'rejectionIsNonApplied',
      // r25-google-rmf-fixes-3 (RMF M.98 again): what the state read leaves out of a mask that names a message, said in the review (src/google-state-reads.ts); asked
      // by src/write-impact.ts only where no family reads the state of its own.
      'snapshotNotices',
      'snapshots',
    ],
    google_business_native_action: ['accessPolicy', 'operation', 'publishesLive', 'shownRequest'],
    meta_native_action: [
      // r25-live63-fixes item 3: the notice of a write under an ad account the review's account row shows UNSETTLED, DISABLED, ... (src/meta-account-status.ts), a moved pin.
      'accountNotices',
      // r25-snap-shapes (owner 2026-12-02): the spend flag of a child created ACTIVE under parents the review reads serving, as TikTok's.
      'activatesUnderServingParent',
      'bulk',
      'confirms',
      'createdLookup',
      // The spending policy's: a currency cap Meta's offsets cannot convert.
      'currencyCapRefusal',
      'impact',
      'namedTargets',
      'operation',
      'ownState',
      'parentChecks',
      // r25-m13-x-linkedin (the lead's global fix, owner 2026-11-19): the shared paused-parent cover, so an ad set or ad created ACTIVE under a parent the
      // review reads PAUSED asks no spend flag (src/paused-parents.ts); a moved pin, as Snapchat's and Reddit's below.
      'pausedChildCreation',
      // r25-pixel-ownership (2026-12-08; a moved pin, as TikTok's): the pixel an ad set names, read from the ad account's list before the review is stored (src/meta-pixel-ownership.ts).
      'prerequisiteLookups',
      // The rejected outcome (r25-fr-meta-fix B): a closed set of Graph error codes in a 4xx answer, src/meta-write-rejection.ts.
      'rejectionIsNonApplied',
      'snapshots',
    ],
    // R2.5 M2 (L1-07): its created lookup, src/tiktok-write-reconciliation.ts.
    tiktok_native_action: [
      // R2.5 M4, package r25-m4-smartops (Q1, owner 2026-11-15; the lead's design (b) of L5): the spend flag of a child created ENABLE under
      // parents the review reads serving, and the disclosure of such a standard child, src/tiktok-serving-children.ts.
      'activatesUnderServingParent',
      'bulk',
      'confirms',
      'createdLookup',
      'deletes',
      // r25-m4-classic (the lead's review S3-2): what an ad update in the earlier shape may set to null, listed at prepare (src/tiktok-state-reads.ts).
      // Merge r25-m4a-merge, join 1: one 'impact', the composition classic's listing then smartops' disclosure (tests/m4a-merge-joins.test.mjs).
      'impact',
      'morePages',
      // r25-name-uniqueness (2026-12-04): a campaign create's name, read before it is sent (src/tiktok-name-lookup.ts).
      'nameLookup',
      'operation',
      'prerequisiteLookups', // r25-undecided-prereq (2026-12-07): the offline event sets an ad names, read before it is stored (src/tiktok-offline-sets.ts).
      'prerequisites',
      // The rejected outcome (r25-m2-refusal, L1-07): TikTok's closed set of return codes in an HTTP 200 answer.
      'rejectionIsNonApplied',
      // r25-m4b-smartlead: a business phone number is shown and audited masked but for its last four digits (src/tiktok-smart-plus-lead-ads.ts).
      'shownRequest',
      'snapshots',
      // r25-update-shapes: a classic ad group update's fields that equal the ad group's own are no edit for the spend and activation rules
      // (src/tiktok-adgroup-updates.ts), as Snapchat's campaign PUT.
      'unchangedFields',
      'withoutUnchanged',
    ],
    snapchat_native_action: [
      'accountPath',
      'accountSnapshots',
      // r25-snap-shapes (owner 2026-12-02): as Meta's.
      'activatesUnderServingParent',
      'affectedAds',
      'batch',
      'bulk',
      'confirms',
      // r25-catalog-live-fixes (finding 3): a lost catalog, product feed or product set create is looked up again by name.
      'createdLookup',
      'dependentReads',
      'impact',
      'observeState',
      // The spending policy's (r25-mf-caps): the caps a campaign PUT clears by leaving them out.
      'omittedMoney',
      'operation',
      'ownedReferences',
      // r25-m13-x-linkedin (the lead's global fix, owner 2026-11-19): as Meta's, for an ad squad or ad.
      'pausedChildCreation',
      'prerequisiteLookups', // r25-m13-snapchat-safety (L4-36): the pixels a raw ad squad create names, read before it is stored (src/snapchat-pixel-ownership.ts).
      'prerequisites',
      'recordCount',
      // r25-catalog-live-fixes (finding 2): a 200 answer whose every sub-request is ERROR with a reason applied nothing.
      'rejectionIsNonApplied',
      'snapshots',
      // r25-restate-verbatim (review S2-4): the delivery fields of a campaign PUT the review restated at the reviewed value, and the request without them.
      'unchangedFields',
      'withoutUnchanged',
    ],
    // r25-auto-finish (item 6): the one create of a campaign reads its funding instrument as a batch's Create does (snapshots, and the batch's own check as a prerequisite).
    // r25-active-campaigns (owner 2026-12-02), item 3: 'servingEdit', the spend flag of a targeting criterion on an ACTIVE line item.
    // r25-m13-x-linkedin (L4-10): 'activatesUnderServingParent', 'impact' and 'pausedChildCreation', the shared paused-parent rule for a line item created under
    // a campaign the review reads PAUSED, DRAFT or serving (src/paused-parents.ts), in place of the batch's own refusal.
    x_ads_native_action: [
      'accountPath',
      'activatesUnderServingParent',
      'bulk',
      'confirms',
      // r25-targetclear-global: a targeting criterion to delete reads the line item it names (src/x-targeting-writes.ts), so a removal on an ACTIVE one asks for the flag.
      'dependentReads',
      'impact',
      'parentChecks',
      'pausedChildCreation',
      'prerequisites',
      'servingEdit',
      'snapshots',
      // r25-gate49-findings B2: deleting a targeting criterion widens delivery and stops none.
      'widensOnDelete',
    ],
    // The spending policy's: a creative's activation field.
    // r25-m13-x-linkedin (L4-25): 'activatesUnderServingParent', 'impact', 'pausedChildCreation' and 'snapshots', the same rule for a campaign created under a campaign
    // group and a creative created under a campaign, the parents read with the review's state (src/linkedin-adapter.ts).
    linkedin_native_action: [
      'accountPath',
      'activatesUnderServingParent',
      'activationRule',
      'bulk',
      'confirms',
      'impact',
      'operation',
      'pausedChildCreation',
      'snapshots',
    ],
    // The spending policy's (r25-mf-caps): the money it reports by name.
    dv360_native_action: ['accountPath', 'bulk', 'confirms', 'moneyFields', 'operation'],
    // The spending policy's (r25-mf-caps, review F6): the bid objects whose null inherits the bid above them.
    // r25-name-uniqueness (2026-12-04): 'nameLookup', a campaign or ad group name read before it is sent (src/microsoft-name-lookup.ts).
    // r25-gate49-findings B2: 'widensOnDelete', a criteria delete removes a limit.
    microsoft_ads_native_action: ['bulk', 'emptyErrors', 'moneyFields', 'nameLookup', 'widensOnDelete', 'writeGrant'],
    // r25-bulk-edits: Criteo's only write hook is its table (its line item PUT is restated by the review's own family).
    criteo_native_action: ['bulk'],
    // The spending policy's: a shared budget's current value.
    apple_ads_native_action: [
      'bulk',
      'operation',
      'policyState',
      'prerequisites',
      'sharedAccounts',
      'sharedState',
      'writePermission',
    ],
    // r25-snap-shapes (owner 2026-12-02): the spend flag and the disclosure of an ad group or ad created ACTIVE under parents read serving.
    // r25-m13-x-linkedin (the lead's global fix, owner 2026-11-19): 'pausedChildCreation', as Meta's, for an ad group or ad.
    reddit_native_action: [
      'activatesUnderServingParent',
      'bulk',
      'impact',
      'operation',
      'pausedChildCreation',
      'writeScopes',
    ],
    ga4_native_action: ['operation', 'verificationPhase', 'writePermission'],
    // r25-update-shapes: `impact` shows each field a whole-record PUT restated from the read (src/gtm-adapter.ts).
    // r25-name-uniqueness (lead 2026-12-04): 'nameLookup', a warning only (src/gtm-name-lookup.ts).
    gtm_native_action: [
      'concurrency',
      'impact',
      'nameLookup',
      'operation',
      'outcomeData',
      'publishesLive',
      'writePermission',
    ],
    google_search_console_native_action: ['operation', 'publishesLive', 'writePermission'],
  });
  for (const hooks of registeredProviderHooks)
    for (const part of [hooks.writes, hooks.writes?.ownState])
      if (part) assert.ok(Object.isFrozen(part), hooks.gateway);
});

test('the hooks are the providers’ own checks, unchanged', () => {
  assert.equal(writes('reddit_native_action').writeScopes, assertRedditWriteScopes);
  for (const gateway of [
    'ga4_native_action',
    'gtm_native_action',
    'google_search_console_native_action',
    'apple_ads_native_action',
  ])
    assert.equal(writes(gateway).writePermission, assertMeasurementScopes, gateway);
  assert.equal(writes('snapchat_native_action').dependentReads, snapAdLeadFormFollowUps);
  assert.equal(writes('snapchat_native_action').ownedReferences, assertSnapCreativeReferences);
  assert.equal(writes('snapchat_native_action').affectedAds, snapchatAffectedAdsDisclosure);
  assert.equal(writes('tiktok_native_action').morePages, tiktokInstantFormFollowUps);
  assert.equal(writes('google_business_native_action').shownRequest, placeActionSafe);
  assert.equal(writes('meta_native_action').ownState.claims, metaCreativeCreate);
  assert.equal(writes('meta_native_action').parentChecks, metaAdSetAudienceChoice);
  assert.equal(writes('x_ads_native_action').parentChecks, validateXTargetingState);
  assert.equal(writes('x_ads_native_action').dependentReads, xTargetingDeleteParentRead);
  assert.equal(writes('x_ads_native_action').prerequisites, xCampaignCreatePrerequisites);
  // The optional-state rule every family's AMCP_STATE_OPTIONAL reads use is the lifecycle's, re-exported where it was.
  assert.equal(measurementOptionalMissing, optionalMissingState);
  const optional = plan('ga4_native_action', 'GET', '/v1beta/properties/1/x', {action: 'AMCP_STATE_OPTIONAL'}),
    missing = new MirrorError('UPSTREAM_ERROR', 'Not found.', {}, 404);
  assert.deepEqual(optionalMissingState(optional, missing), {
    data: {amcp_absent: true, path: optional.path},
    status: 404,
    headers: {},
  });
  assert.equal(optionalMissingState({...optional, action: 'AMCP_STATE_READ'}, missing), undefined);
  assert.equal(optionalMissingState(optional, new MirrorError('UPSTREAM_ERROR', 'Denied.', {}, 403)), undefined);
});

test('Microsoft’s write grant refuses a connection without msads.manage, and accepts one with it', () => {
  const grant = writes('microsoft_ads_native_action').writeGrant,
    connection = scopes => ({id: 'c', gateway: 'microsoft_ads_native_action', accounts: ['123'], scopes});
  refusal(() => grant(connection(['openid'])), 'INSUFFICIENT_SCOPE', /msads\.manage/);
  assert.doesNotThrow(() => grant(connection(['https://ads.microsoft.com/msads.manage'])));
});

test('Tag Manager’s concurrency takes the state’s fingerprint for a route that takes one, and refuses a stale one', () => {
  const concurrency = writes('gtm_native_action').concurrency,
    routes = [{gateway: 'gtm_native_action', operation: 'tags', action: 'update', parameters: {fingerprint: {}}}],
    tag = (query = {}) =>
      plan('gtm_native_action', 'PUT', '/tagmanager/v2/accounts/1/x', {action: 'tags/update', query});
  // r25-update-shapes: a PUT replaces the whole resource, so its read must be the resource itself (its path), or the review refuses it.
  const own = {path: 'accounts/1/x'};
  const fresh = tag();
  concurrency(fresh, [{...own, fingerprint: 'f1'}], routes);
  assert.equal(fresh.query.fingerprint, 'f1');
  const same = tag({fingerprint: 'f1'});
  concurrency(same, [{...own, fingerprint: 'f1'}], routes);
  assert.equal(same.query.fingerprint, 'f1');
  refusal(() => concurrency(tag({fingerprint: 'f0'}), [{...own, fingerprint: 'f1'}], routes), 'STATE_CHANGED', /stale/);
  // A route without the parameter, or a state without a fingerprint, leaves the request as it is.
  const other = tag();
  concurrency(other, [{...own, fingerprint: 'f1'}], [{...routes[0], parameters: {}}]);
  concurrency(other, [own], routes);
  assert.deepEqual(other.query, {});
});

test('Apple’s shared budget binds every account its read shows, reads each once, and freezes its organization', () => {
  const hooks = writes('apple_ads_native_action'),
    budget = plan('apple_ads_native_action', 'PUT', '/v1/shared-budgets/77', {
      action: 'apple_ads_v1_shared_budget_update',
      origin: 'https://api.ads.apple.com',
      body: {name: 'Shared'},
    });
  // Another Apple write changes no other account.
  assert.deepEqual(hooks.sharedAccounts({...budget, action: 'apple_ads_v1_campaign_update'}), []);
  assert.deepEqual(hooks.sharedAccounts(budget), ['123']);
  const reads = [{path: budget.path}],
    bound = [],
    context = {bind: account => bound.push(account), reads};
  // Only the budget's own read names its accounts.
  hooks.sharedState(budget, {path: '/v1/ad-accounts/123'}, {result: {id: 123}}, context);
  assert.deepEqual([bound, reads.length], [[], 1]);
  hooks.sharedState(budget, {path: budget.path}, {result: {id: 77, adAccountIds: [456, 123]}}, context);
  assert.deepEqual(bound, ['123', '456']);
  assert.deepEqual(budget.scopeContext.appleSharedAccountIds, ['123', '456']);
  assert.deepEqual(
    reads.map(r => [r.path, r.accountId, r.method, r.readOnly]),
    [
      [budget.path, undefined, undefined, undefined],
      ['/v1/ad-accounts/123', '123', 'GET', true],
      ['/v1/ad-accounts/456', '456', 'GET', true],
    ],
  );
  // Once frozen, a later read of the budget binds its accounts again and adds no read.
  hooks.sharedState(budget, {path: budget.path}, {result: {id: 77, adAccountIds: [123, 456]}}, context);
  assert.deepEqual([bound, reads.length], [['123', '456', '123', '456'], 3]);
  // A membership that leaves out the selected account is refused.
  refusal(
    () => hooks.sharedState(budget, {path: budget.path}, {result: {id: 77, adAccountIds: [456]}}, context),
    'STATE_TARGET_MISMATCH',
  );
  hooks.prerequisites(budget, [{result: {id: 77, adAccountIds: [123, 456]}}, {result: {id: 123, orgId: 9}}], reads);
  assert.deepEqual(budget.scopeContext, {
    appleSharedAccountIds: ['123', '456'],
    appleSharedOrgId: '9',
    appleSharedResultAccounts: ['123', '456'],
  });
});
test('TikTok’s more pages are only those of its own Instant Form reads', () => {
  const morePages = writes('tiktok_native_action').morePages,
    form = {
      ...plan('tiktok_native_action', 'GET', '/', {readOnly: true, body: undefined}),
      ...tiktokInstantFormRead('123'),
    },
    firstPage = {data: {list: [], page_info: {page: 1, total_page: 3}}};
  assert.deepEqual(
    morePages(form, firstPage).map(r => r.query.page),
    [2, 3],
  );
  assert.deepEqual(morePages({...form, gateway: 'meta_native_action'}, firstPage), []);
  assert.deepEqual(morePages({...form, query: {...form.query, page: 2}}, firstPage), []);
});

test('Snapchat’s disclosure leaves the affected ads unknown on a provider failure and raises an authority failure', async () => {
  const disclosure = writes('snapchat_native_action').affectedAds,
    edit = plan('snapchat_native_action', 'PUT', '/v1/adaccounts/123/creatives');
  const failed = await disclosure(
    edit,
    ['cr1'],
    async () => {
      throw new MirrorError('UPSTREAM_ERROR', 'Unavailable.', {http_status: 503}, 502);
    },
    stateRead,
  );
  assert.deepEqual(failed, {
    affected_ad_ids: null,
    affected_ads: null,
    incomplete: true,
    enumeration: 'read_failed',
    read_error: 'UPSTREAM_ERROR',
  });
  await assert.rejects(
    disclosure(
      edit,
      ['cr1'],
      async () => {
        throw new MirrorError('CONNECTION_AUTHORITY_CHANGED', 'The login changed.', {}, 409);
      },
      stateRead,
    ),
    e => e.code === 'CONNECTION_AUTHORITY_CHANGED',
  );
  // The pages are the review's state reads of the account's ads collection.
  const requests = [];
  const listed = await disclosure(
    edit,
    ['cr1'],
    async request => {
      requests.push(request);
      return {
        status: 200,
        headers: {},
        data: {request_status: 'SUCCESS', ads: [{sub_request_status: 'SUCCESS', ad: {id: 'a1', creative_id: 'cr1'}}]},
      };
    },
    stateRead,
  );
  assert.deepEqual(listed.affected_ad_ids, ['a1']);
  assert.deepEqual(
    requests.map(r => [r.action, r.method, r.path, r.query, r.readOnly]),
    [['AMCP_STATE_READ', 'GET', '/v1/adaccounts/123/ads', {limit: '1000'}, true]],
  );
});

test('the state reads ask each provider where the stage named it, and keep only LinkedIn’s versioning headers', () => {
  // The account paths the stage's table held, now each provider's.
  assert.deepEqual(
    Object.fromEntries(
      registeredProviderHooks.filter(h => h.writes?.accountPath).map(h => [h.gateway, String(h.writes.accountPath)]),
    ),
    {
      snapchat_native_action: String(/^\/v1\/adaccounts\/[^/]+/),
      linkedin_native_action: String(/^\/rest\/adAccounts\/[^/]+/),
      x_ads_native_action: String(/^\/12\/accounts\/[^/]+/),
      dv360_native_action: String(/^\/v\d+\/advertisers\/[^/]+/),
    },
  );
  const base = (path, query = {}) => ({path, query});
  // X reads its own targeting criteria only; another X write is left to the stage.
  assert.equal(
    writes('x_ads_native_action').snapshots(plan('x_ads_native_action', 'PUT', '/12/accounts/123/campaigns/1'), base),
    undefined,
  );
  // Meta leaves a write that is neither an account-edge creation nor a node edit to the stage.
  assert.equal(
    writes('meta_native_action').snapshots(plan('meta_native_action', 'DELETE', '/v26.0/987/adlabels'), base),
    undefined,
  );
  // Snapchat: a create outside an account reads its parent collection; on the account, the account; else the stage.
  const snapchat = writes('snapchat_native_action');
  assert.deepEqual(
    snapchat.accountSnapshots(plan('snapchat_native_action', 'POST', '/v1/campaigns/c1/adsquads'), base, undefined),
    [{path: '/v1/campaigns/c1', query: {}}],
  );
  assert.deepEqual(
    snapchat.accountSnapshots(
      plan('snapchat_native_action', 'POST', '/v1/adaccounts/123/campaigns'),
      base,
      '/v1/adaccounts/123',
    ),
    [{path: '/v1/adaccounts/123', query: {}}],
  );
  assert.equal(
    snapchat.accountSnapshots(
      plan('snapchat_native_action', 'PUT', '/v1/adaccounts/123/campaigns'),
      base,
      '/v1/adaccounts/123',
    ),
    undefined,
  );
  // Google Ads and TikTok refuse a write whose state they cannot read.
  refusal(
    () =>
      writes('google_ads_native_action').snapshots(
        plan('google_ads_native_action', 'POST', '/v23/customers/123/labels:mutate'),
        base,
      ),
    'WRITE_CONTRACT_UNAVAILABLE',
    /no implemented state-read contract/,
  );
  refusal(
    () => writes('tiktok_native_action').snapshots(plan('tiktok_native_action', 'POST', '/v1.3/pixel/create/'), base),
    'WRITE_CONTRACT_UNAVAILABLE',
    /no implemented state-read contract/,
  );
  const headers = {
    'LinkedIn-Version': '202509',
    'X-Restli-Protocol-Version': '2.0.0',
    'X-RestLi-Method': 'PARTIAL_UPDATE',
  };
  assert.deepEqual(
    stateRead(plan('linkedin_native_action', 'POST', '/rest/adAccounts/123/adCampaigns/1', {headers}), '/x').headers,
    {
      'LinkedIn-Version': '202509',
      'X-Restli-Protocol-Version': '2.0.0',
    },
  );
  assert.deepEqual(stateRead(plan('meta_native_action', 'POST', '/v26.0/987', {headers}), '/x').headers, {});
});

test('the disclosures ask the provider after the family: what publishes live, how many records, what deletes, the impact', async () => {
  for (const file of ['src/write-effects.ts', 'src/write-impact.ts']) {
    const source = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.deepEqual(
      [...source.matchAll(/['"]([a-z0-9_]+_native_action)['"]/g)].map(m => m[1]),
      [],
      file,
    );
  }
  const {writeEffects, effectReasons} = await import('../dist/src/write-effects.js');
  const {writeImpact} = await import('../dist/src/write-impact.js');
  const {metaCreativeImpact} = await import('../dist/src/meta-creative-features.js');
  const {snapchatWriteImpact} = await import('../dist/src/snapchat-write-impact.js');
  assert.equal(writes('snapchat_native_action').impact, snapchatWriteImpact);
  // A provider's live publish, and the same route on another provider publishes nothing.
  const publish = plan('gtm_native_action', 'POST', '/tagmanager/v2/accounts/1/containers/2/versions/3:publish');
  assert.deepEqual(writeEffects(publish, []), {
    destructive: false,
    irreversible: false,
    publishes_live: true,
    stops_delivery: false,
  });
  assert.equal(writeEffects({...publish, gateway: 'meta_native_action'}, []), undefined);
  assert.equal(
    writeEffects(plan('google_search_console_native_action', 'PUT', '/webmasters/v3/sites/x/sitemaps/y'), [])
      ?.publishes_live,
    true,
  );
  assert.equal(
    writeEffects(plan('google_business_native_action', 'PATCH', '/v1/locations/1/placeActionLinks/2'), [])
      ?.publishes_live,
    true,
  );
  // TikTok's status update to DELETE deletes, as a boolean effect; another status update does not.
  const status = body => plan('tiktok_native_action', 'POST', '/v1.3/campaign/status/update/', {body});
  assert.deepEqual(writeEffects(status({operation_status: 'DELETE'}), [])?.destructive, true);
  assert.equal(writeEffects(status({operation_status: 'ENABLE'}), []), undefined);
  // A Snapchat record list names its count instead of one target.
  const list = plan('snapchat_native_action', 'DELETE', '/v1/adaccounts/123/campaigns', {
    destructive: true,
    body: {campaigns: [{id: 'a'}, {id: 'b'}]},
  });
  assert.match(effectReasons(list, [], writeEffects(list, []))[0].reason, /^This deletes or removes 2 resources/);
  // The impact: a Snapchat creative edit lists its creatives for the review's affected-ads read; Meta's is its module's.
  const edit = plan('snapchat_native_action', 'PATCH', '/v1/adaccounts/123/creatives/cr1', {body: [{op: 'replace'}]});
  assert.deepEqual(
    [writeImpact(edit, [], false, 'c')?.provider, writeImpact(edit, [], false, 'c')?.affected_creative_ids],
    ['snapchat', ['cr1']],
  );
  const creative = plan('meta_native_action', 'POST', '/v26.0/act_123/adcreatives', {
    body: {name: 'C', destination_spec: {destination_type: 'WEBSITE_AND_SHOP_OPT_OUT'}},
  });
  assert.deepEqual(writeImpact(creative, [], false, 'c'), metaCreativeImpact(creative));
  assert.equal(
    writeImpact(plan('x_ads_native_action', 'PUT', '/12/accounts/123/line_items/1'), [], false, 'c'),
    undefined,
  );
});

test('the outcome asks the provider for its response contract, its empty error lists and what it shows', async () => {
  const source = fs.readFileSync(new URL('../src/write-outcome.ts', import.meta.url), 'utf8');
  assert.deepEqual(
    [...source.matchAll(/['"]([a-z0-9_]+_native_action)['"]/g)].map(m => m[1]),
    [],
  );
  assert.deepEqual(
    [...source.matchAll(/from '\.\/([^']+)\.js'/g)]
      .map(m => 'src/' + m[1] + '.ts')
      .filter(f => isProviderModule(f) && !providerRegistries.includes(f)),
    [],
  );
  const {writeOutcome} = await import('../dist/src/write-outcome.js');
  const {gtmSafeConfiguration} = await import('../dist/src/gtm-workflow-writes.js');
  assert.equal(writes('gtm_native_action').outcomeData, gtmSafeConfiguration);
  const response = (data, status = 200, headers = {}) => ({status, headers, data});
  // Microsoft's batch PartialErrors whose slots are all null hold no error; another provider's do, and so do objects.
  const microsoft = plan('microsoft_ads_native_action', 'POST', '/UpdateCampaigns');
  const nullSlots = writeOutcome(response({CampaignIds: ['1'], PartialErrors: [null]}));
  assert.equal(nullSlots.success, false);
  assert.equal(nullSlots.outcome, 'partial_or_failed');
  assert.deepEqual(nullSlots.failures, [{path: '$.PartialErrors', value: [null]}]);
  assert.equal(writes('microsoft_ads_native_action').emptyErrors('PartialErrors', [null, null]), true);
  assert.equal(writes('microsoft_ads_native_action').emptyErrors('PartialErrors', [{Code: 1}]), false);
  assert.equal(writes('microsoft_ads_native_action').emptyErrors('Errors', [null]), false);
  // A provider's own response contract confirms its mutation; one without a contract confirms nothing.
  const meta = plan('meta_native_action', 'POST', '/v26.0/act_123/campaigns');
  assert.equal(writeOutcome(response({id: '42'}), meta).success, true);
  const unconfirmed = writeOutcome(response({success: true}), meta);
  assert.equal(unconfirmed.success, false);
  assert.equal(unconfirmed.outcome, 'partial_or_failed');
  assert.deepEqual(unconfirmed.failures, [
    {path: '$', value: 'The response does not confirm every mutation under this provider response contract.'},
  ]);
  const linkedin = plan('linkedin_native_action', 'POST', '/rest/adAccounts/123/adCampaigns');
  assert.equal(writeOutcome(response(null, 201, {'x-restli-id': '7'}), linkedin).success, true);
  assert.deepEqual(writeOutcome(response({}, 200), plan('reddit_native_action', 'POST', '/api/v3/x')).failures, [
    {path: '$', value: 'The response does not confirm every mutation under this provider response contract.'},
  ]);
  // Microsoft's null slots are no failure; its synthetic route has no family contract, so only the mutation is unconfirmed.
  assert.deepEqual(
    writeOutcome(response({CampaignIds: ['1'], PartialErrors: [null]}), microsoft).failures.map(f => f.path),
    ['$'],
  );
});

test('a long request is split along its provider record list: Google operations, one Snapchat list', async () => {
  const source = fs.readFileSync(new URL('../src/write-groups.ts', import.meta.url), 'utf8');
  assert.deepEqual(
    [...source.matchAll(/['"]([a-z0-9_]+_native_action)['"]/g)].map(m => m[1]),
    [],
  );
  const {splittableBatch, needsGroup, groupParts} = await import('../dist/src/write-groups.js');
  const operations = Array.from({length: 30}, (_, i) => ({create: {name: 'k' + i}}));
  assert.deepEqual(splittableBatch('google_ads_native_action', {payload: {operations}}), {
    key: 'operations',
    items: operations,
  });
  // Temporary resource IDs link the operations of one request: it is not split.
  const linked = [{create: {resource_name: 'customers/1/campaigns/-1'}}, ...operations];
  assert.equal(splittableBatch('google_ads_native_action', {payload: {operations: linked}}), undefined);
  // R2.5 M3 (r25-m3-trees, L2-06): the composite name of a listing group node, `{parent}~-N`, links operations too, whether
  // its parent is an existing ID or a temporary one; only the temporary parent was seen before, so the rest was cut into parts
  // that could not resolve each other.
  for (const name of [
    'customers/1/adGroupCriteria/5~-1',
    'customers/1/adGroupCriteria/-3~-4',
    'customers/1/assetGroupListingGroupFilters/700~-1',
  ])
    assert.equal(
      splittableBatch('google_ads_native_action', {
        payload: {operations: [{create: {resource_name: name}}, ...operations]},
      }),
      undefined,
      name,
    );
  assert.equal(splittableBatch('google_ads_native_action', {payload: {ads: operations}}), undefined);
  const ads = Array.from({length: 26}, (_, i) => ({name: 'ad' + i}));
  assert.deepEqual(splittableBatch('snapchat_native_action', {payload: {ads}}), {key: 'ads', items: ads});
  assert.equal(splittableBatch('snapchat_native_action', {payload: {ads, campaigns: []}}), undefined);
  // Another provider's list, and arguments without a payload object, are never split.
  for (const [gateway, args] of [
    ['meta_native_action', {payload: {operations}}],
    ['tiktok_native_action', {payload: {ads}}],
    ['google_ads_native_action', {payload: [operations]}],
    ['google_ads_native_action', undefined],
  ])
    assert.equal(splittableBatch(gateway, args), undefined, gateway);
  assert.equal(needsGroup('snapchat_native_action', {payload: {ads}}), true);
  assert.deepEqual(
    groupParts('snapchat_native_action', {action: 'x', payload: {ads}}).map(p => p.payload.ads.length),
    [25, 1],
  );
});

// The stage modules of wave 4c's last round: each names no gateway and imports no provider module.
const assertProviderFree = file => {
  const source = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  assert.deepEqual(
    [...source.matchAll(/['"]([a-z0-9_]+_native_action)['"]/g)].map(m => m[1]),
    [],
    file,
  );
  assert.deepEqual(
    [...source.matchAll(/from '\.\/([^']+)\.js'/g)]
      .map(m => 'src/' + m[1] + '.ts')
      .filter(f => isProviderModule(f) && !providerRegistries.includes(f)),
    [],
    file,
  );
};

test('a refusal after dispatch asks the provider for its proof after the family: Google’s per-service rule', async () => {
  assertProviderFree('src/write-rejection.ts');
  const {nonAppliedRejection, definitiveRefusalStatuses} = await import('../dist/src/write-rejection.js');
  const core = await import('../dist/src/write-rejection-core.js');
  const {googleRejectionIsNonApplied} = await import('../dist/src/google-write-rejection.js');
  const {tiktokRejectionIsNonApplied} = await import('../dist/src/tiktok-write-rejection.js');
  const {metaRejectionIsNonApplied} = await import('../dist/src/meta-write-rejection.js');
  // Only Google Ads, Meta (r25-fr-meta-fix B) and TikTok declare a proof, each its module's own (TikTok's, r25-m2-refusal: a closed set of return codes
  // in an HTTP 200 answer); the statuses keep their import path.
  assert.deepEqual(
    registeredProviderHooks.filter(h => h.writes?.rejectionIsNonApplied).map(h => h.gateway),
    // Snapchat joins them in r25-catalog-live-fixes (finding 2): a 200 answer whose every sub-request is ERROR with a reason.
    ['google_ads_native_action', 'meta_native_action', 'tiktok_native_action', 'snapchat_native_action'],
  );
  assert.equal(writes('meta_native_action').rejectionIsNonApplied, metaRejectionIsNonApplied);
  assert.equal(writes('google_ads_native_action').rejectionIsNonApplied, googleRejectionIsNonApplied);
  assert.equal(writes('tiktok_native_action').rejectionIsNonApplied, tiktokRejectionIsNonApplied);
  assert.equal(definitiveRefusalStatuses, core.definitiveRefusalStatuses);
  const refused = (status, details = {}) =>
    new MirrorError('UPSTREAM_ERROR', 'Refused.', {http_status: status, upstream: {error: {code: 3}}, ...details});
  const google = plan('google_ads_native_action', 'POST', '/v23/customers/123/campaignBudgets:mutate', {
    body: {operations: [{create: {name: 'b'}}]},
  });
  assert.equal(nonAppliedRejection(google, refused(400)), true);
  // A family's proof decides first, even where Google's rule would prove the refusal.
  assert.equal(nonAppliedRejection(google, refused(400), {rejectionIsNonApplied: () => false}), false);
  // Partial failure, validate-only, a status that is not definitive and another provider's refusal prove nothing.
  assert.equal(nonAppliedRejection({...google, body: {partial_failure: true}}, refused(400)), false);
  assert.equal(nonAppliedRejection({...google, body: {validateOnly: 'true'}}, refused(400)), false);
  assert.equal(nonAppliedRejection(google, refused(429)), false);
  for (const gateway of ['snapchat_native_action', 'microsoft_ads_native_action'])
    assert.equal(nonAppliedRejection({...google, gateway}, refused(400)), false, gateway);
  // Meta (r25-fr-meta-fix B): a 4xx Graph error of code 100 or 200 that is not transient; nothing else.
  const meta = plan('meta_native_action', 'POST', '/v26.0/act_1/adcreatives', {body: {name: 'c'}}),
    graph = (status, error) => refused(status, {upstream: {error}});
  for (const [status, error, want] of [
    [400, {code: 100, error_subcode: 1487390, is_transient: false}, true],
    [400, {code: 200, error_subcode: 1487194, is_transient: false}, true],
    [400, {code: 100, error_subcode: 33}, true],
    [400, {code: 100, is_transient: true}, false],
    [400, {code: 1}, false],
    [400, {code: 2}, false],
    [400, {code: 4}, false],
    [400, {code: 190}, false],
    [500, {code: 100}, false],
    [400, {}, false],
  ])
    assert.equal(nonAppliedRejection(meta, graph(status, error)), want, JSON.stringify([status, error]));
  // A deep copy and a Graph batch (or a catalog or async batch) may apply part of their work: stay uncertain (lead, 2026-11-29).
  const ok100 = graph(400, {code: 100, is_transient: false});
  assert.equal(nonAppliedRejection({...meta, path: '/v26.0/123/copies'}, ok100), false, 'copies');
  assert.equal(nonAppliedRejection({...meta, path: '/v26.0', body: {batch: '[]'}}, ok100), false, 'graph batch');
  assert.equal(nonAppliedRejection({...meta, path: '/v26.0/act_1/async_batch_requests'}, ok100), false, 'async batch');
  assert.equal(nonAppliedRejection({...meta, path: '/v26.0/9/items_batch'}, ok100), false, 'catalog batch');
  assert.equal(nonAppliedRejection({...meta, path: '/v26.0/act_1/adsets', body: {batch: '[]'}}, ok100), false);
  // Single-object creates and updates keep the proof.
  assert.equal(nonAppliedRejection({...meta, path: '/v26.0/act_1/customaudiences'}, ok100), true);
  assert.equal(nonAppliedRejection({...meta, path: '/v26.0/77'}, ok100), true);
  assert.equal(nonAppliedRejection(meta, refused(400, {upstream: {}})), false);
  assert.equal(nonAppliedRejection({...meta, readOnly: true}, graph(400, {code: 100})), false);
});

test('a verification asks the provider for the accounts its write changes and the phase its reads show', async () => {
  assertProviderFree('src/write-verification.ts');
  const {measurementVerificationPhase} = await import('../dist/src/measurement-writes.js');
  // Only GA4 declares a phase, its measurement module's: a provider job running is pending, a failed one failed.
  assert.deepEqual(
    registeredProviderHooks.filter(h => h.writes?.verificationPhase).map(h => h.gateway),
    ['ga4_native_action'],
  );
  assert.equal(writes('ga4_native_action').verificationPhase, measurementVerificationPhase);
  const task = plan('ga4_native_action', 'GET', '/v1beta/properties/1/reportTasks/2'),
    phase = state => writes('ga4_native_action').verificationPhase(task, state);
  assert.equal(phase({report_metadata: {state: 'ACTIVE'}}), 'verified');
  assert.equal(phase({report_metadata: {state: 'CREATING'}}), 'pending');
  assert.equal(phase({report_metadata: {state: 'FAILED'}}), 'failed');
  // Only Apple names the other accounts a write changes (its shared budgets); another write names none.
  assert.deepEqual(
    registeredProviderHooks.filter(h => h.writes?.sharedAccounts).map(h => h.gateway),
    ['apple_ads_native_action'],
  );
  assert.deepEqual(
    writes('apple_ads_native_action').sharedAccounts(plan('apple_ads_native_action', 'PUT', '/v1/x')),
    [],
  );
});

test('a reconciliation asks the provider for its created-resource lookup and the targets a request names', async () => {
  assertProviderFree('src/write-reconciliation.ts');
  const {findCreated, namedTargets} = await import('../dist/src/write-reconciliation.js');
  const {googleCreated, googleNamedTargets} = await import('../dist/src/google-write-reconciliation.js');
  const {metaCreated, metaNamedTargets} = await import('../dist/src/meta-write-reconciliation.js');
  const {tiktokCreated} = await import('../dist/src/tiktok-write-reconciliation.js');
  const {googleAdsCustomers} = await import('../dist/src/google-version.js');
  const {familyOf} = await import('../dist/src/reviewed-families.js');
  const verification = await import('../dist/src/verification-reads.js');
  const core = await import('../dist/src/verification-core.js');
  // Only Google Ads and Meta declare the named targets, and Google Ads, Meta and TikTok (R2.5 M2, L1-07) the created lookup,
  // their modules' functions; the read normalization keeps its import path.
  for (const [hook, gateways] of [
    // Snapchat joins them in r25-catalog-live-fixes (finding 3): its catalogs, product feeds and product sets.
    [
      'createdLookup',
      ['google_ads_native_action', 'meta_native_action', 'tiktok_native_action', 'snapchat_native_action'],
    ],
    ['namedTargets', ['google_ads_native_action', 'meta_native_action']],
  ])
    assert.deepEqual(
      registeredProviderHooks.filter(h => h.writes?.[hook]).map(h => h.gateway),
      gateways,
      hook,
    );
  assert.equal(writes('google_ads_native_action').createdLookup, googleCreated);
  assert.equal(writes('google_ads_native_action').namedTargets, googleNamedTargets);
  assert.equal(writes('meta_native_action').createdLookup, metaCreated);
  assert.equal(writes('meta_native_action').namedTargets, metaNamedTargets);
  assert.equal(writes('tiktok_native_action').createdLookup, tiktokCreated);
  assert.equal(verification.normalize, core.normalize);
  assert.equal(verification.snake, core.snake);
  // Google's named creates: one bounded search of the frozen names, a state read of the write's account.
  const google = plan('google_ads_native_action', 'POST', googleAdsCustomers + '123/campaigns:mutate', {
    body: {operations: [{create: {name: 'Spring'}}, {create: {name: 'Summer'}}]},
  });
  const lookup = findCreated(google);
  assert.equal(lookup.reads.length, 1);
  assert.equal(lookup.reads[0].action, 'AMCP_STATE_READ');
  assert.equal(lookup.reads[0].readOnly, true);
  assert.equal(lookup.reads[0].method, 'POST');
  assert.equal(lookup.reads[0].path, googleAdsCustomers + '123/googleAds:search');
  // A removed object's name is free again (R2.5 M2, lead review S2-5): only live objects are this create's.
  assert.match(
    lookup.reads[0].body.query,
    /WHERE campaign\.name IN \('Spring', 'Summer'\) AND campaign\.status != 'REMOVED' LIMIT 100$/,
  );
  const rows = {
    results: [
      {campaign: {resourceName: 'customers/123/campaigns/1', name: 'Spring'}},
      {campaign: {resourceName: 'customers/123/campaigns/2', name: 'Summer'}},
    ],
  };
  assert.deepEqual(lookup.match([{data: rows}], 0), {
    expected: 2,
    complete: true,
    found: [
      {index: 0, id: 'customers/123/campaigns/1', name: 'Spring'},
      {index: 1, id: 'customers/123/campaigns/2', name: 'Summer'},
    ],
  });
  // Meta's account-edge create and TikTok's campaign create (R2.5 M2, L1-07: its list of the creation window); an update,
  // a provider that declares none and an unnamed create have no lookup.
  const meta = plan('meta_native_action', 'POST', '/v26.0/act_123/adsets', {body: {name: 'Spring'}});
  assert.equal(findCreated(meta).reads[0].path, '/v26.0/act_123/adsets');
  const tiktok = plan('tiktok_native_action', 'POST', '/v1.3/campaign/create/', {body: {campaign_name: 'Spring'}});
  assert.equal(findCreated(tiktok).reads[0].path, '/v1.3/campaign/get/');
  for (const p of [
    {...meta, path: '/v26.0/42'},
    plan('snapchat_native_action', 'POST', '/v1/adaccounts/1/campaigns', {body: {name: 'Spring'}}),
    {...google, body: {operations: [{create: {}}]}},
  ])
    assert.equal(findCreated(p), undefined, p.gateway + ' ' + p.path);
  // The targets an update or removal names: Google's operations, a Meta node edit; none for another provider.
  const removal = plan('google_ads_native_action', 'POST', googleAdsCustomers + '123/labels:mutate', {
    body: {operations: [{remove: 'customers/123/labels/1'}]},
  });
  assert.deepEqual(googleNamedTargets(removal), {
    success: true,
    data: {results: [{resourceName: 'customers/123/labels/1'}]},
  });
  const edit = plan('meta_native_action', 'POST', '/v26.0/42');
  assert.deepEqual(metaNamedTargets(edit), {success: true, data: {id: '42'}});
  const other = plan('snapchat_native_action', 'PUT', '/v1/x');
  for (const p of [removal, edit, other])
    if (!familyOf(p)?.verify && !familyOf(p)?.verification)
      assert.deepEqual(namedTargets(p), writes(p.gateway)?.namedTargets?.(p), p.gateway);
  assert.equal(namedTargets(other), undefined);
});

test('the spending policy asks the provider where it named it: access switches, shared budgets, activation, money, currency', async () => {
  // ARC-01 phase B (wave 4c): src/spend-policy.ts named Meta (its currency-cap refusal), Google Ads (its money fields)
  // and LinkedIn (its creatives' activation field), and imported Business Profile's and Google Ads' access switches
  // and Apple's shared budget. They are the adapters' writes hooks; the policy keeps every rule, its order and refusals.
  assertProviderFree('src/spend-policy.ts');
  const {Store} = await import('../dist/src/store.js');
  const {checkSpendPolicy, saveSpendPolicy} = await import('../dist/src/spend-policy.js');
  const {assertBusinessAccessPolicy} = await import('../dist/src/google-business-access.js');
  const {assertGoogleAccessPolicy} = await import('../dist/src/google-user-access.js');
  const {appleBudgetState, appleSharedAccounts} = await import('../dist/src/apple-entity-writes.js');
  const {googleMoneyFields} = await import('../dist/src/google-ads-adapter.js');
  const declaring = hook => registeredProviderHooks.filter(h => h.writes?.[hook]).map(h => h.gateway);
  assert.deepEqual(declaring('accessPolicy'), ['google_ads_native_action', 'google_business_native_action']);
  // r25-mf-caps: DV360 declares the money it reports by name beside Google Ads' classified fields.
  assert.deepEqual(declaring('moneyFields'), [
    'google_ads_native_action',
    'microsoft_ads_native_action',
    'dv360_native_action',
  ]);
  assert.deepEqual(declaring('currencyCapRefusal'), ['meta_native_action']);
  assert.deepEqual(declaring('activationRule'), ['linkedin_native_action']);
  assert.deepEqual(declaring('policyState'), ['apple_ads_native_action']);
  assert.deepEqual(declaring('referencedMoney'), ['google_ads_native_action']);
  assert.equal(writes('google_business_native_action').accessPolicy, assertBusinessAccessPolicy);
  assert.equal(writes('google_ads_native_action').accessPolicy, assertGoogleAccessPolicy);
  assert.equal(writes('apple_ads_native_action').policyState, appleBudgetState);
  assert.equal(writes('google_ads_native_action').moneyFields, googleMoneyFields);
  // An Apple write that is no shared budget changes no other account and is compared with its whole state.
  const apple = plan('apple_ads_native_action', 'PUT', '/v1/campaigns/1');
  assert.deepEqual(appleSharedAccounts(apple), []);
  assert.deepEqual(appleBudgetState(apple, [{result: {id: 1}}]), [{result: {id: 1}}]);
  // Google Ads' money fields are the pinned Discovery classification, read once.
  const generated = JSON.parse(
    fs.readFileSync(new URL('../generated/google-bid-fields.json', import.meta.url), 'utf8'),
  );
  assert.deepEqual(googleMoneyFields(), {
    bid: [...generated.fields.bid],
    unsupported: [...generated.fields.unsupported],
  });
  assert.equal(googleMoneyFields(), googleMoneyFields());
  // LinkedIn's creatives spell activation as intendedStatus; its other routes take the declared field.
  const rule = writes('linkedin_native_action').activationRule;
  for (const path of [
    '/rest/adAccounts/123/creatives',
    '/rest/adAccounts/123/creatives/urn%3Ali%3AsponsoredCreative%3A9',
  ])
    assert.deepEqual(rule(plan('linkedin_native_action', 'POST', path)), {field: 'intendedStatus', active: ['ACTIVE']});
  for (const path of ['/rest/adAccounts/123/adCampaigns/1', '/rest/adAccounts/123/creatives/9/x'])
    assert.equal(rule(plan('linkedin_native_action', 'POST', path)), undefined, path);
  // Through the policy: a save and a check refuse as they did when the policy named the providers.
  const owner = {tenantId: 'spend-hooks', userId: 'owner', role: 'admin'},
    store = new Store(':memory:', Buffer.alloc(32, 23).toString('base64'));
  try {
    const save = (gateway, policy) =>
      saveSpendPolicy(store, owner, {gateway, account_id: '123', confirmed: true, policy});
    // Meta's refusal names the currency its offsets were looked up for: the stated one, or null without one.
    for (const currency of [undefined, 'XXX'])
      assert.throws(
        () => save('meta_native_action', {max_budget_currency: 100, ...(currency ? {currency} : {})}),
        e =>
          e.code === 'INVALID_POLICY' &&
          /^Meta counts money in the minor unit of the account currency/.test(e.message) &&
          JSON.stringify(e.details) ===
            JSON.stringify({
              gateway: 'meta_native_action',
              field: 'max_budget_currency',
              native_field: 'max_budget_native',
              currency: currency ?? null,
            }),
        String(currency),
      );
    // A platform without a documented unit is refused generically, without a currency.
    assert.throws(
      () => save('tiktok_native_action', {max_daily_increase_currency: 5}),
      e =>
        e.code === 'INVALID_POLICY' &&
        /^This platform has no documented budget unit in AMCP/.test(e.message) &&
        JSON.stringify(e.details) ===
          JSON.stringify({
            gateway: 'tiktok_native_action',
            field: 'max_daily_increase_currency',
            native_field: 'max_daily_increase_native',
          }),
    );
    store.putConnection(
      owner,
      {
        id: 'li',
        tenantId: owner.tenantId,
        gateway: 'linkedin_native_action',
        accounts: ['123'],
        writeAccounts: ['123'],
        label: 'Fixture',
        enabled: true,
        scopes: [],
      },
      {accessToken: 'fixture'},
    );
    save('linkedin_native_action', {allow_activation: false});
    const creative = plan('linkedin_native_action', 'POST', '/rest/adAccounts/123/creatives/9', {
      body: {patch: {$set: {intendedStatus: 'ACTIVE'}}},
    });
    assert.throws(
      () => checkSpendPolicy(store, owner, creative, []),
      e => e.code === 'POLICY_ACTIVATION_FORBIDDEN' && e.details.field === 'intendedStatus',
    );
    const campaign = plan('linkedin_native_action', 'POST', '/rest/adAccounts/123/adCampaigns/1', {
      body: {patch: {$set: {status: 'ACTIVE'}}},
    });
    assert.throws(
      () => checkSpendPolicy(store, owner, campaign, []),
      e => e.code === 'POLICY_ACTIVATION_FORBIDDEN' && e.details.field === 'status',
    );
    // A creative left paused is no activation.
    const paused = {...creative, body: {patch: {$set: {intendedStatus: 'PAUSED'}}}};
    assert.equal(checkSpendPolicy(store, owner, paused, []).configured, true);
  } finally {
    store.close();
  }
});
