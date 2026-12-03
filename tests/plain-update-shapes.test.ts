import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../src/catalog.js';
import {Compiler} from '../src/compiler.js';
import {DelegatedNativeCompiler} from '../src/delegated-native.js';
import {jsonPatchOps, maskPaths, parentFromRecords} from '../src/plain-update.js';
import {assertRefused} from './helpers/assert-refused.js';
import type {JsonObject} from '../src/types.js';

// r25-update-shapes: a parent ID taken from the records, and a plain object of fields compiled into the provider's native update form.
// Every provider fact below follows the provider's documented native form (JSON Patch, Rest.li partial update, update mask, Reddit's data envelope).
const compiler = new Compiler(new Registry()),
  delegated = new DelegatedNativeCompiler(),
  options = {mode: 'strict' as const, flags: {}},
  snap = 'snapchat_native_action';
const snapCall = (action: string, extra: JsonObject): JsonObject => ({action, account_id: 'acct1', ...extra});

test('a parent ID named by every record is the path parent of an ad and an ad squad create', () => {
  const ad = compiler.compile(
    snap,
    snapCall('snapchat_ad_create', {
      payload: {
        ads: [
          {ad_squad_id: 'sq1', name: 'a'},
          {ad_squad_id: 'sq1', name: 'b'},
        ],
      },
    }),
    options,
  );
  assert.equal(ad.path, '/v1/adsquads/sq1/ads');
  const squad = compiler.compile(
    snap,
    snapCall('snapchat_adsquad_create', {payload: {adsquads: [{campaign_id: 'c9', name: 'a'}]}}),
    options,
  );
  assert.equal(squad.path, '/v1/campaigns/c9/adsquads');
  // The replacement of the same records shares the route.
  assert.equal(
    compiler.compile(
      snap,
      snapCall('snapchat_ad_replace', {payload: {ads: [{id: 'ad1', ad_squad_id: 'sq1'}]}}),
      options,
    ).path,
    '/v1/adsquads/sq1/ads',
  );
});

test('a path parent that is given, or that the records leave out in part, is never overridden', () => {
  const given = compiler.compile(
    snap,
    snapCall('snapchat_ad_create', {
      path_params: {ad_squad_id: 'sq1'},
      payload: {ads: [{ad_squad_id: 'sq1'}, {name: 'x'}]},
    }),
    options,
  );
  assert.equal(given.path, '/v1/adsquads/sq1/ads');
  // One record names it and one does not: nothing is guessed, so the path still lacks its parent, as before.
  assert.throws(
    () =>
      compiler.compile(
        snap,
        snapCall('snapchat_ad_create', {payload: {ads: [{ad_squad_id: 'sq1'}, {name: 'x'}]}}),
        options,
      ),
    e => assertRefused(e, 'MISSING_PARAMETER'),
  );
});

test('records that name different parents, or a path that differs from them, are refused', () => {
  for (const [path_params, ads] of [
    [undefined, [{ad_squad_id: 'sq1'}, {ad_squad_id: 'sq2'}]],
    [{ad_squad_id: 'sq9'}, [{ad_squad_id: 'sq1'}]],
  ] as const)
    assert.throws(
      () =>
        compiler.compile(
          snap,
          snapCall('snapchat_ad_create', {...(path_params ? {path_params} : {}), payload: {ads}}),
          options,
        ),
      e => assertRefused(e, 'INVALID_PARAMETER') && (e as {details: JsonObject}).details.parent_conflict === true,
    );
});

test('parentFromRecords is the one rule: fill when all agree, refuse a clash, say nothing otherwise', () => {
  assert.equal(parentFromRecords([{p: 1}, {p: '1'}], 'p', undefined), '1');
  assert.equal(parentFromRecords([{p: 'a'}], 'p', 'a'), undefined);
  assert.equal(parentFromRecords([{x: 'a'}], 'p', undefined), undefined);
  assert.equal(parentFromRecords('not a list', 'p', undefined), undefined);
  assert.throws(
    () => parentFromRecords([{p: 'a'}, {p: 'b'}], 'p', undefined),
    e => assertRefused(e, 'INVALID_PARAMETER'),
  );
});

test('a plain object of fields is a JSON Patch list for a Snapchat PATCH, and a native list is untouched', () => {
  const patch = (payload: unknown) =>
    compiler.compile(
      snap,
      snapCall('snapchat_adsquad_patch', {path_params: {campaign_id: 'c1', ad_squad_id: 's1'}, payload}),
      options,
    );
  const plain = patch({status: 'PAUSED', name: 'New name', targeting: {geos: []}});
  assert.deepEqual(plain.body, [
    {op: 'replace', path: '/status', value: 'PAUSED'},
    {op: 'replace', path: '/name', value: 'New name'},
    {op: 'replace', path: '/targeting', value: {geos: []}},
  ]);
  assert.equal(plain.plainFields, true);
  const native = patch([{op: 'add', path: '/end_time', value: '2027-01-01T00:00:00Z'}]);
  assert.deepEqual(native.body, [{op: 'add', path: '/end_time', value: '2027-01-01T00:00:00Z'}]);
  assert.equal(native.plainFields, undefined);
  // A field name that is no plain name is refused, not turned into a path.
  assert.throws(
    () => patch({'a/b': 1}),
    e => assertRefused(e, 'INVALID_PARAMETER'),
  );
});

test('a plain object is a Rest.li partial update for a LinkedIn entity, a native patch or another method is untouched', () => {
  const call = (payload: unknown, extra: JsonObject = {}) =>
    compiler.compile(
      'linkedin_native_action',
      {
        action: 'linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_campaign_id_post',
        account_id: '123',
        path_params: {ad_account_id: '123', campaign_id: '456'},
        payload,
        ...extra,
      },
      options,
    );
  const plain = call({status: 'PAUSED', name: 'n'});
  assert.deepEqual(plain.body, {patch: {$set: {status: 'PAUSED', name: 'n'}}});
  assert.equal(plain.headers['X-RestLi-Method'], 'PARTIAL_UPDATE');
  assert.deepEqual(call({status: 'PAUSED'}, {restli_method: 'partial_update'}).body, {
    patch: {$set: {status: 'PAUSED'}},
  });
  const native = {patch: {$set: {status: 'ACTIVE'}, $delete: ['endAt']}};
  assert.deepEqual(call(native, {restli_method: 'PARTIAL_UPDATE'}).body, native);
  // Another Rest.li method is the caller's own form, whatever the body.
  assert.deepEqual(call({status: 'PAUSED'}, {restli_method: 'CREATE'}).body, {status: 'PAUSED'});
  // A null would need the native $delete.
  assert.throws(
    () => call({endAt: null}),
    e => assertRefused(e, 'INVALID_PARAMETER'),
  );
});

test('a plain PATCH of DV360 names its fields in updateMask, one path per leaf; a mask the caller wrote stays', () => {
  const call = (payload: unknown, query?: JsonObject) =>
    compiler.compile(
      'dv360_native_action',
      {
        action: 'DV360_ADVERTISERS_CAMPAIGNS_PATCH',
        path_params: {advertiserId: '1', campaignId: '2'},
        payload,
        ...(query ? {query} : {}),
      },
      options,
    );
  const plain = call({entityStatus: 'ENTITY_STATUS_PAUSED', campaignBudget: {budgetUnit: 'X', other: [1]}});
  assert.equal(plain.query.updateMask, 'entityStatus,campaignBudget.budgetUnit,campaignBudget.other');
  assert.deepEqual(call({entityStatus: 'A'}, {updateMask: 'displayName'}).query.updateMask, 'displayName');
  assert.throws(
    () => call({campaignBudget: {}}),
    e => assertRefused(e, 'INVALID_PARAMETER'),
  );
});

test('a Google Ads update operation without a mask gets one from its fields; a written mask and other operations stay', () => {
  const call = (operations: unknown[]) =>
    compiler.compile(
      'google_ads_native_action',
      {action: 'google_ads_v23_campaign_mutate_campaigns', account_id: '1234567890', payload: {operations}},
      options,
    );
  const name = 'customers/1234567890/campaigns/1';
  const [filled, written, created, bare] = (
    call([
      {update: {resourceName: name, status: 'PAUSED', networkSettings: {targetSearchNetwork: false}}},
      {update: {resourceName: name, status: 'PAUSED'}, updateMask: 'name'},
      {create: {name: 'n'}},
      {update: {resourceName: name}},
    ]).body as {operations: JsonObject[]}
  ).operations;
  assert.equal(filled!.updateMask, 'status,networkSettings.targetSearchNetwork');
  assert.equal(written!.updateMask, 'name');
  assert.equal(created!.updateMask, undefined);
  assert.equal(bare!.updateMask, undefined);
});

test('Reddit takes the fields of a PATCH as its data envelope, and Business Profile names them in updateMask', () => {
  const reddit = (payload: unknown) =>
    delegated.compile('reddit_native_action', {
      operation: 'reddit_campaign_ops',
      arguments: {action: 'UPDATE_AD_GROUP', account_id: 'a2_111', params: {ad_group_id: '200'}, payload},
    });
  assert.deepEqual(reddit({bid_value: 1200000}).body, {data: {bid_value: 1200000}});
  assert.deepEqual(reddit({data: {bid_value: 1200000}}).body, {data: {bid_value: 1200000}});
  const location = (payload: unknown, query?: JsonObject) =>
    delegated.compile('google_business_native_action', {
      operation: 'gmb_location_ops',
      arguments: {action: 'PATCH_LOCATION', location_id: '456', payload, ...(query ? {query} : {})},
    });
  // A location's contract names top-level fields, each replaced whole; the name in the body is not a field to change.
  assert.equal(
    location({name: 'locations/456', websiteUri: 'https://shop.example', regularHours: {periods: []}}).query.updateMask,
    'websiteUri,regularHours',
  );
  assert.equal(location({websiteUri: 'https://shop.example'}, {updateMask: 'labels'}).query.updateMask, 'labels');
});

test('Business Profile names the fields of every PATCH family in its updateMask, a lodging by leaf; a written mask and the attribute mask stay', () => {
  const call = (operation: string, action: string, args: JsonObject, payload: unknown, query?: JsonObject) =>
    delegated.compile('google_business_native_action', {
      operation,
      arguments: {action, ...args, payload, ...(query ? {query} : {})},
    });
  // Its updateMask is "a comma-separated list of fully qualified names of fields"
  // (https://developers.google.com/my-business/reference/businessinformation/rest/v1/locations/patch, read 2026-12-03).
  assert.equal(
    call('gmb_account_ops', 'PATCH_ACCOUNT_ADMIN', {name: 'accounts/1/admins/2'}, {role: 'MANAGER'}).query.updateMask,
    'role',
  );
  assert.equal(
    call(
      'gmb_notification_ops',
      'UPDATE_NOTIFICATION_SETTING',
      {name: 'accounts/1/notificationSetting'},
      {pubsubTopic: 'projects/p/topics/t', notificationTypes: ['GOOGLE_UPDATE']},
    ).query.updateMask,
    'pubsubTopic,notificationTypes',
  );
  assert.equal(
    call(
      'gmb_lodging_ops',
      'UPDATE_LODGING',
      {name: 'locations/456/lodging'},
      {services: {wifi: {x: 1}}, name: 'locations/456/lodging'},
    ).query.updateMask,
    'services.wifi.x',
  );
  assert.equal(
    call(
      'gmb_account_ops',
      'PATCH_ACCOUNT_ADMIN',
      {name: 'accounts/1/admins/2'},
      {role: 'MANAGER'},
      {updateMask: 'role'},
    ).query.updateMask,
    'role',
  );
});

test('Apple and Microsoft updates are already the plain form: only the fields given are sent, and nothing is added', () => {
  // Apple's PUT is partial ("partial updates for most PUT calls", https://developer.apple.com/documentation/apple_ads/using-apple-search-ads-api-functionality,
  // as its search summary read 2026-12-03; the page itself did not render for a fetch), and AMCP already accepts `{name}` alone (tests/measurement-writes.test.ts).
  const apple = compiler.compile(
    'apple_ads_native_action',
    {action: 'apple_ads_v1_campaign_update', account_id: '77', path_params: {id: '5'}, payload: {name: 'Updated'}},
    options,
  );
  assert.deepEqual(apple.body, {name: 'Updated'});
  // Microsoft: "If no value is set for the update, this setting is not changed" and "" clears a tracking template
  // (https://learn.microsoft.com/en-us/advertising/campaign-management-service/campaign?view=bingads-13, read 2026-12-03).
  const microsoft = compiler.compile(
    'microsoft_ads_native_action',
    {action: 'UpdateCampaigns', account_id: '123', payload: {Campaigns: [{Id: '100', TrackingUrlTemplate: ''}]}},
    options,
  );
  assert.deepEqual((microsoft.body as JsonObject).Campaigns, [{Id: '100', TrackingUrlTemplate: ''}]);
});

test('the helpers refuse what no native form could carry', () => {
  assert.deepEqual(maskPaths({a: {b: 1, c: {d: null}}, e: [1]}, true), ['a.b', 'a.c.d', 'e']);
  assert.deepEqual(maskPaths({a: {b: 1}}, false), ['a']);
  assert.throws(
    () => maskPaths({a: {}}, true),
    e => assertRefused(e, 'INVALID_PARAMETER'),
  );
  assert.throws(
    () => maskPaths({'a b': 1}, true),
    e => assertRefused(e, 'INVALID_PARAMETER'),
  );
  assert.deepEqual(jsonPatchOps({x: 1}), [{op: 'replace', path: '/x', value: 1}]);
});
