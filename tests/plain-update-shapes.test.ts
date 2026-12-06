import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../src/catalog.js';
import {Compiler} from '../src/compiler.js';
import {DelegatedNativeCompiler} from '../src/delegated-native.js';
import {jsonPatchOps, maskPaths, parentFromRecords} from '../src/plain-update.js';
import {assertRefused} from './helpers/assert-refused.js';
import type {CompiledRequest, JsonObject} from '../src/types.js';
import type {VendorRoute} from '../src/delegated-native.js';
import {linkedinHooks} from '../src/linkedin-adapter.js';
import {googleAdsHooks} from '../src/google-ads-adapter.js';
import {criteoHooks} from '../src/criteo-adapter.js';
import {snapchatHooks} from '../src/snapchat-adapter.js';
import {snapchatWriteImpact} from '../src/snapchat-write-impact.js';
import {appleTargetingRemoved} from '../src/apple-entity-writes.js';
import {flatResourceTelemetry} from '../src/review-flat-telemetry.js';
import {assertSnapCatalog, snapCatalogStateChecks} from '../src/snapchat-catalogs.js';
import {
  assertSnapProductFeed,
  snapProductFeedImpact,
  snapProductFeedPrerequisites,
} from '../src/snapchat-product-feeds.js';
import {assertSnapProductSet, snapProductSetImpact, snapProductSetPrerequisites} from '../src/snapchat-product-sets.js';
import {assertSnapTemplate, snapTemplateImpact, snapTemplatePrerequisites} from '../src/snapchat-dynamic-templates.js';
import {assertSnapchatSpec, snapchatSpecImpact, snapchatSpecPrerequisites} from '../src/snapchat-targeting-specs.js';
import {readFileSync} from 'node:fs';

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
  // Apple's Platform API PUT is partial: "It changes only the fields included in the request body. Omitted fields retain their current values."
  // (https://developer.apple.com/tutorials/data/documentation/apple-ads-platform-api/put-campaigns-_id_.json, read 2026-12-03), and AMCP already accepts
  // `{name}` alone (tests/measurement-writes.test.ts).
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

const plan = (over: Partial<CompiledRequest>): CompiledRequest =>
  ({
    gateway: 'x',
    action: 'x',
    method: 'POST',
    path: '/',
    query: {},
    headers: {},
    warnings: [],
    ...over,
  }) as unknown as CompiledRequest;

test('every LinkedIn PARTIAL_UPDATE family takes a plain object; other Rest.li methods, other routes and a $ key stay as sent or refused', () => {
  const hook = linkedinHooks.compile!.plainUpdate!;
  for (const path of [
    '/rest/adAccounts/1',
    '/rest/adAccounts/1/adCampaigns/2',
    '/rest/adExperiments/3',
    '/rest/adTargetTemplates/4',
    '/rest/conversions/5',
    '/rest/posts/urn%3Ali%3Ashare%3A6',
    '/rest/dmpSegments/7',
    '/rest/insightTagDomains/8',
    '/rest/insightTags/9',
    '/rest/leadForms/10',
    '/rest/adLiftTests/11',
  ]) {
    const out = hook(plan({path, body: {name: 'n'}}))!;
    assert.deepEqual(out.body, {patch: {$set: {name: 'n'}}}, path);
    assert.equal(out.headers['X-RestLi-Method'], 'PARTIAL_UPDATE', path);
  }
  for (const other of [
    '/rest/socialActions/urn/comments',
    '/rest/dmpSegments/7/users',
    '/rest/adAccounts/1/adCampaigns',
    '/rest/images/urn',
  ])
    assert.equal(hook(plan({path: other, body: {name: 'n'}})), undefined, other);
  assert.equal(
    hook(plan({path: '/rest/adExperiments/3', body: {name: 'n'}, headers: {'X-RestLi-Method': 'CREATE'}})),
    undefined,
  );
  assert.throws(
    () => hook(plan({path: '/rest/adExperiments/3', body: {$set: {a: 1}}})),
    e => assertRefused(e, 'INVALID_PARAMETER'),
  );
});

test('a plain Google Ads update names its mask in the singular operation of the customer services and in googleAds:mutate, leaf by leaf', () => {
  const hook = googleAdsHooks.compile!.plainUpdate!;
  const customer = hook(
    plan({
      path: '/v25/customers/1:mutate',
      body: {operation: {update: {resourceName: 'customers/1', autoTaggingEnabled: true}}},
    }),
  )!;
  assert.equal((customer.body as JsonObject).operation.updateMask, 'autoTaggingEnabled');
  const mutate = hook(
    plan({
      path: '/v25/customers/1/googleAds:mutate',
      body: {
        mutateOperations: [
          {campaignOperation: {update: {resourceName: 'c', networkSettings: {targetSearchNetwork: true}}}},
          {campaign_operation: {update: {resource_name: 'c', status: 'PAUSED'}}},
          {campaignOperation: {update: {resourceName: 'c', manualCpc: {}}}},
        ],
      },
    }),
  )!;
  const ops = (mutate.body as JsonObject).mutateOperations;
  assert.equal(ops[0].campaignOperation.updateMask, 'networkSettings.targetSearchNetwork');
  assert.equal(ops[1].campaign_operation.update_mask, 'status');
  // An empty message names its own path, never a parent that would clear its siblings.
  assert.equal(ops[2].campaignOperation.updateMask, 'manualCpc');
});

test('a plain Google Ads request equals its native request, so every spend and activation rule sees the same plan', () => {
  const call = (operation: JsonObject) =>
    compiler.compile(
      'google_ads_native_action',
      {
        action: 'google_ads_v23_campaign_mutate_campaigns',
        account_id: '1234567890',
        payload: {operations: [operation]},
      },
      options,
    );
  const update = {resourceName: 'customers/1234567890/campaigns/1', status: 'ENABLED'};
  // The approver is told in one line what a plain object means for this provider (here the leaf masks); nothing else differs from the native plan.
  const sameButNote = (plainPlan: CompiledRequest, nativePlan: CompiledRequest) => {
    assert.equal(plainPlan.warnings.filter(w => /^Plain (fields|attributes) sent/.test(w)).length, 1);
    assert.equal(nativePlan.warnings.filter(w => /^Plain (fields|attributes) sent/.test(w)).length, 0);
    assert.deepEqual({...plainPlan, warnings: nativePlan.warnings}, nativePlan);
  };
  sameButNote(call({update}), call({update, updateMask: 'status'}));
  const li = (payload: unknown, extra: JsonObject = {}) =>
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
  sameButNote(li({status: 'ACTIVE'}), li({patch: {$set: {status: 'ACTIVE'}}}, {restli_method: 'PARTIAL_UPDATE'}));
  const dv = (payload: unknown, query?: JsonObject) =>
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
  sameButNote(
    dv({entityStatus: 'ENTITY_STATUS_ACTIVE'}),
    dv({entityStatus: 'ENTITY_STATUS_ACTIVE'}, {updateMask: 'entityStatus'}),
  );
  // The identity the caller leaves in the body is not a field to change.
  assert.equal(
    dv({name: 'x', advertiserId: '1', entityStatus: 'ENTITY_STATUS_PAUSED'}).query.updateMask,
    'entityStatus',
  );
  const reddit = (payload: unknown) =>
    delegated.compile('reddit_native_action', {
      operation: 'reddit_campaign_ops',
      arguments: {action: 'UPDATE_AD_GROUP', account_id: 'a2_111', params: {ad_group_id: '200'}, payload},
    });
  sameButNote(reddit({configured_status: 'ACTIVE'}), reddit({data: {configured_status: 'ACTIVE'}}));
  const gbp = (payload: unknown, query?: JsonObject) =>
    delegated.compile('google_business_native_action', {
      operation: 'gmb_location_ops',
      arguments: {action: 'PATCH_LOCATION', location_id: '456', payload, ...(query ? {query} : {})},
    });
  sameButNote(
    gbp({websiteUri: 'https://shop.example'}),
    gbp({websiteUri: 'https://shop.example'}, {updateMask: 'websiteUri'}),
  );
});

test('a Business Profile attribute update names the attributes it sends in attributeMask, and deletes none', () => {
  const call = (attributes: unknown[], query?: JsonObject) =>
    delegated.compile('google_business_native_action', {
      operation: 'gmb_location_ops',
      arguments: {
        action: 'UPDATE_LOCATION_ATTRIBUTES',
        location_id: '456',
        payload: {attributes},
        ...(query ? {query} : {}),
      },
    });
  const sent = [
    {name: 'attributes/url_menu', uriValues: [{uri: 'https://shop.example/menu'}]},
    {name: 'attributes/has_wifi', values: [true]},
  ];
  assert.equal(call(sent).query.attributeMask, 'attributes/url_menu,attributes/has_wifi');
  assert.equal(call(sent, {attributeMask: 'attributes/url_menu'}).query.attributeMask, 'attributes/url_menu');
});

test('Criteo line-item PUTs take a plain object as their data envelope; the campaign needs its ID; a native body and other routes stay', () => {
  const hook = criteoHooks.delegated!.plainUpdate!;
  const route = (operation: string, action: string) => ({operation, action}) as unknown as VendorRoute;
  for (const action of ['UPDATE_AUCTION_LINE_ITEM', 'UPDATE_PREFERRED_LINE_ITEM_BY_LINE_ITEM_ID'])
    assert.deepEqual(hook(route('criteo_line_item_ops', action), {name: 'n'}, {})!.body, {
      data: {attributes: {name: 'n'}},
    });
  assert.deepEqual(
    hook(route('criteo_campaign_ops', 'UPDATE_CAMPAIGN_BY_CAMPAIGN_ID'), {budget: 1}, {campaignId: '456'})!.body,
    {data: {id: '456', type: 'Campaign', attributes: {budget: 1}}},
  );
  assert.equal(hook(route('criteo_campaign_ops', 'UPDATE_CAMPAIGN_BY_CAMPAIGN_ID'), {budget: 1}, {}), undefined);
  assert.equal(
    hook(route('criteo_line_item_ops', 'UPDATE_AUCTION_LINE_ITEM'), {data: {attributes: {}}}, {}),
    undefined,
  );
  assert.equal(hook(route('criteo_line_item_ops', 'UPDATE_BID_MULTIPLIERS_BY_LINE_ITEM_ID'), {a: 1}, {}), undefined);
});

test('an organization pixel rename takes its organization from the records only when the path has none; a clash keeps that family’s refusal', () => {
  const pathValues = snapchatHooks.compile!.pathValues!,
    route = '/v1/organizations/{organization_id}/pixels';
  const filled: JsonObject = {pixels: [{id: 'p1', name: 'n', organization_id: 'o1'}]};
  pathValues(filled, route, 'snapchat_pixel_rename');
  assert.equal(filled.organization_id, 'o1');
  const clash: JsonObject = {organization_id: 'o9', pixels: [{id: 'p1', name: 'n', organization_id: 'o1'}]};
  pathValues(clash, route, 'snapchat_pixel_rename');
  assert.equal(clash.organization_id, 'o9');
  assert.equal(parentFromRecords([{p: 'a'}], 'p', 'b', false), undefined);
  assert.throws(
    () => parentFromRecords([{p: 2 ** 60}], 'p', undefined),
    e => assertRefused(e, 'UNSAFE_NUMERIC_ID'),
  );
});

test('a plain Snapchat creative PATCH is settled from the live read; a later settle that would change it is refused', () => {
  const creative = (over: Partial<CompiledRequest> = {}) =>
    plan({
      gateway: snap,
      method: 'PATCH',
      path: '/v1/adaccounts/a1/creatives/c1',
      plainFields: true,
      body: [
        {op: 'replace', path: '/name', value: 'New'},
        {op: 'replace', path: '/headline', value: 'Short'},
      ],
      ...over,
    });
  const state = [{creatives: [{creative: {id: 'c1', name: 'Old'}}]}];
  const first = creative();
  snapchatWriteImpact(first, state);
  assert.deepEqual(first.body, [
    {op: 'replace', path: '/name', value: 'New'},
    {op: 'add', path: '/headline', value: 'Short'},
  ]);
  // At execute the same settle runs again: a field that appeared since the review changes an operation, so it is refused.
  const later = [{creatives: [{creative: {id: 'c1', name: 'Old', headline: 'Appeared'}}]}];
  assert.throws(
    () => snapchatWriteImpact(first, later),
    e => assertRefused(e, 'STATE_CHANGED'),
  );
  snapchatWriteImpact(first, state);
});

test('an Apple ad group targeting edit lists the entries it drops from each dimension, and says when it widens delivery', () => {
  const group = (targeting: JsonObject) =>
    plan({
      gateway: 'apple_ads_native_action',
      origin: 'https://api.ads.apple.com',
      action: 'apple_ads_v1_adgroup_update',
      method: 'PUT',
      path: '/v1/adgroups/5',
      body: {targeting},
    });
  const held = [
    {
      result: {
        id: 5,
        targeting: {locality: {include: ['a', 'b', 'c']}, daypart: {exclude: ['1', '2']}, minAge: {include: ['18']}},
      },
    },
  ];
  const out = appleTargetingRemoved(group({locality: {include: ['a']}, daypart: {exclude: ['1']}}), held)!;
  assert.deepEqual(out.targeting_removed, {locality: {include: ['b', 'c']}, daypart: {exclude: ['2']}});
  assert.match(String(out.widens_delivery), /serve where it did not/);
  // A dimension the request leaves out is unchanged, and an include-only edit does not widen.
  const narrow = appleTargetingRemoved(group({locality: {include: ['a', 'b', 'c', 'd']}}), held)!;
  assert.deepEqual(narrow.targeting_removed, {});
  assert.equal(narrow.widens_delivery, undefined);
  assert.equal(appleTargetingRemoved(group({locality: {include: ['a']}}), [])!.targeting_removed, 'unknown');
  // r25-targetclear-global: an include list sent empty removes the limit it held, so it widens delivery (Apple's page is silent on an empty list: the read-back shows).
  const emptied = appleTargetingRemoved(group({locality: {include: []}}), held)!;
  assert.deepEqual(emptied.include_emptied, ['locality']);
  assert.match(String(emptied.widens_delivery), /empties the include list of locality/);
  assert.equal(
    appleTargetingRemoved(group({minAge: {include: []}}), [{result: {id: 5, targeting: {}}}])!.widens_delivery,
    undefined,
  );
});

// The GTM restate fills a PUT from the review's state, which drops the names of `flatResourceTelemetry` at every depth. No writable Tag Manager property may
// bear one of those names, or the fill would leave it out and Tag Manager would clear it (review S3-1).
test('no Tag Manager property is named like a telemetry field the review state drops', () => {
  const doc = JSON.parse(readFileSync('.mirror/VENDOR/gtm-v2.json', 'utf8')).document,
    names = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node as JsonObject)) {
      if (key === 'properties' && value && typeof value === 'object')
        for (const name of Object.keys(value)) names.add(name);
      walk(value);
    }
  };
  walk(doc.schemas);
  assert.ok(names.size > 50, 'the pinned document lists its properties');
  const snake = (name: string) => name.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
  const collisions = [...names].filter(name => (flatResourceTelemetry as readonly string[]).includes(snake(name)));
  assert.deepEqual(collisions, []);
});

// Snapchat's catalog PUT "expects the entire object" (https://developers.snap.com/marketing-api/Ads-API/dynamic-product-ads): a record that names only what it
// changes reaches the review, the review puts the other attributes back from the catalog's read, and a catalog the read cannot complete is refused.
test('a catalog update that names only what it changes is restated from the live read; one the read cannot complete is refused', () => {
  const update = (catalog: JsonObject) =>
    plan({
      gateway: snap,
      method: 'PUT',
      path: '/v1/organizations/o1/catalogs',
      accountId: 'a1',
      body: {catalogs: [catalog]},
    });
  const held = {
    id: 'c1',
    name: 'Old',
    vertical: 'COMMERCE',
    event_sources: [{id: 'p1', type: 'PIXEL'}],
    source: 'FEED',
    settings: {x: 1},
  };
  const p = update({id: 'c1', name: 'New'});
  assertSnapCatalog(p);
  snapCatalogStateChecks(p, [{organization_id: 'o1', catalogs: [held]}], true);
  assert.deepEqual((p.body as JsonObject).catalogs[0], {...held, name: 'New', organization_id: 'o1'});
  assert.equal(p.readRestated, true);
  const lacking = update({id: 'c1', name: 'New'});
  assert.throws(
    () => snapCatalogStateChecks(lacking, [{organization_id: 'o1', catalogs: [{...held, vertical: null}]}], true),
    e => assertRefused(e, 'INVALID_SNAPCHAT_CATALOG'),
  );
  const unread = update({id: 'c1', name: 'New'});
  assert.throws(
    () => snapCatalogStateChecks(unread, [{organization_id: 'o1', catalogs: []}], true),
    e => assertRefused(e, 'INVALID_SNAPCHAT_CATALOG'),
  );
});

// Snapchat's other whole-record PUTs (the Dynamic Product Ads and Audience Targeting pages, https://developers.snap.com/api/marketing-api/Ads-API/dynamic-product-ads and
// .../audience-targeting, read 2026-12-03): a record that names only what it changes reaches the review, the review puts the rest back from the read, verbatim,
// and a record the read cannot complete is refused. One loop per family: the update as the caller sends it, the read, the whole request, the refusal.
const catalogFeedRead = (feed: JsonObject) => [{catalogs: {ccat1: {id: 'cat1'}}, feeds: [feed]}];
const heldFeed = {
  id: 'f1',
  catalog_id: 'cat1',
  name: 'Old',
  default_currency: 'USD',
  status: 'ACTIVE',
  feed_type: 'PRIMARY',
  schedule: {url: 'https://example.test/f.csv', interval_type: 'DAILY', hour: 3, minute: 0},
};
test('a product feed update that names only what it changes is restated from the live read; one the read cannot complete is refused', () => {
  const update = () =>
    plan({
      gateway: snap,
      method: 'PUT',
      path: '/v1/catalogs/cat1/product_feeds',
      accountId: 'a1',
      body: {product_feeds: [{id: 'f1', name: 'New'}]},
    });
  const p = update();
  assertSnapProductFeed(p);
  snapProductFeedPrerequisites(p, catalogFeedRead(heldFeed));
  // The status is Snapchat's own state of the feed and is not restated.
  const {status: _status, ...restated} = heldFeed;
  assert.deepEqual((p.body as JsonObject).product_feeds[0], {...restated, name: 'New'});
  assert.equal(p.readRestated, true);
  const impact = snapProductFeedImpact(p, catalogFeedRead(heldFeed))!;
  assert.equal(impact.restated_unchanged.default_currency, 'USD');
  assert.deepEqual(impact.changed.name, {before: 'Old', after: 'New'});
  assert.throws(
    () => snapProductFeedPrerequisites(update(), catalogFeedRead({...heldFeed, default_currency: null})),
    e => assertRefused(e, 'INVALID_SNAPCHAT_PRODUCT_FEED'),
  );
});

test('a product set update that names only its id and what it changes is restated from the live read; one the read cannot complete is refused', () => {
  const held = {present: true, id: '1', catalog_id: 'cat1', name: 'Old name', filter: {PRICE_CURRENCY: {EQ: 'USD'}}},
    read = (set: JsonObject) => [{catalogs: {}, sets: {s1: set}}];
  const update = (row: JsonObject) =>
    plan({gateway: snap, method: 'PUT', path: '/v1/product_sets', accountId: 'a1', body: {product_sets: [row]}});
  const p = update({id: '1', name: 'Renamed set'});
  assertSnapProductSet(p);
  snapProductSetPrerequisites(p, read(held));
  assert.deepEqual((p.body as JsonObject).product_sets[0], {id: '1', name: 'Renamed set', filter: held.filter});
  assert.equal(p.readRestated, true);
  assert.equal(snapProductSetImpact(p, read(held))!.updating[0].before.name, 'Old name');
  const onlyFilter = update({id: '1', filter: {PRICE_CURRENCY: {EQ: 'SAR'}}});
  assertSnapProductSet(onlyFilter);
  snapProductSetPrerequisites(onlyFilter, read(held));
  assert.equal((onlyFilter.body as JsonObject).product_sets[0].name, 'Old name');
  assert.throws(
    () =>
      snapProductSetPrerequisites(
        update({id: '1', filter: {PRICE_CURRENCY: {EQ: 'SAR'}}}),
        read({...held, name: null}),
      ),
    e => assertRefused(e, 'INVALID_SNAPCHAT_PRODUCT_SET'),
  );
});

test('a dynamic template update that names only what it changes is restated from the live read; one the read cannot complete is refused', () => {
  const url = 'https://ads-interfaces.sc-cdn.net/adformats/templates/V2/index.html',
    held = {name: 'Old', ios_url: url, android_url: url, layout: 'AUTOMATIC', text_fields: ['title']},
    read = (t: JsonObject) => [{templates: {t1: {present: true, id: '1', ...t}}, media: {}}];
  const update = () =>
    plan({
      gateway: snap,
      method: 'PUT',
      path: '/v1/adaccounts/a1/dynamic_templates',
      accountId: 'a1',
      body: {dynamic_templates: [{id: '1', name: 'New'}]},
    });
  const p = update();
  assertSnapTemplate(p);
  snapTemplatePrerequisites(p, read(held));
  assert.deepEqual((p.body as JsonObject).dynamic_templates[0], {...held, id: '1', name: 'New', ad_account_id: 'a1'});
  assert.equal(p.readRestated, true);
  assert.equal(snapTemplateImpact(p, read(held))!.restated[0].restated_unchanged.layout, 'AUTOMATIC');
  assert.throws(
    () => snapTemplatePrerequisites(update(), read({...held, layout: null})),
    e => assertRefused(e, 'INVALID_SNAPCHAT_DYNAMIC_TEMPLATE'),
  );
});

test('a targeting spec update that names only its locations takes the spec’s identity from the live read; a spec the read cannot identify is refused', () => {
  const held = {id: 'spec1', type: 'GEO', geos: [{country_code: 'ae', operation: 'INCLUDE'}]},
    read = (spec: JsonObject) => [
      {adsquad: {status: 'PAUSED', separated_types: ['GEO']}, campaign: {ad_account_id: 'a1'}, specs: [spec]},
    ];
  const update = () =>
    plan({
      gateway: snap,
      method: 'PUT',
      path: '/v1/adsquads/sq1/targeting_specs',
      accountId: 'a1',
      body: {targeting_specs: [{geos: [{country_code: 'sa', operation: 'INCLUDE'}]}]},
    });
  const p = update();
  assertSnapchatSpec(p);
  snapchatSpecPrerequisites(p, read(held));
  assert.deepEqual((p.body as JsonObject).targeting_specs[0], {
    id: 'spec1',
    type: 'GEO',
    geos: [{country_code: 'sa', operation: 'INCLUDE'}],
  });
  assert.equal(p.readRestated, true);
  assert.equal(snapchatSpecImpact(p, read(held)).restated_unchanged.id, 'spec1');
  assert.throws(
    () => snapchatSpecPrerequisites(update(), read({...held, type: null})),
    e => assertRefused(e, 'INVALID_SNAPCHAT_TARGETING_SPEC'),
  );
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
