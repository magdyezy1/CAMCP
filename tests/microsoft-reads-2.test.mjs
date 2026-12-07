// R2.5 M6 wave 1, part 2: the 21 remaining Campaign Management v13 reads, and the lead rules for customer-wide answers,
// signed links and keys, and personal data. UNVERIFIED LIVE: fixtures follow Microsoft Learn's answer shapes; IDs are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {actionContracts} from '../dist/src/action-contracts.js';
import {vendorContractInventory} from '../dist/tools/vendor-contract-inventory.js';
import {compileMicrosoft, microsoftGateway as gateway, microsoftScope} from '../dist/src/microsoft-native.js';
import {assertCustomerCovered} from '../dist/src/microsoft-customer-scope.js';
import {narrowedConnection} from '../dist/src/access-sets.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const account = '123',
  customer = '456',
  origin = 'https://campaign.api.bingads.microsoft.com/CampaignManagement/v13/';
const keyValue = 'synthetic-uet-auth-key-0001',
  person = 'person@example.test',
  phone = '+15550100123';
// action, route, payload, the answer.
const cases = [
  ['GetBMCStoresByCustomerId', 'BMCStores/QueryByCustomerId', {}, {BMCStores: [{Id: '11', Name: 'Synthetic store'}]}],
  [
    'GetAccountMigrationStatuses',
    'AccountMigrationStatuses/Query',
    {AccountIds: [account], MigrationType: 'Synthetic'},
    {MigrationStatuses: [{AccountId: account, Status: 'Done'}]},
  ],
  ['GetUetTagAuthKey', 'UetTagAuthKey/Query', {UetTagId: '21'}, {UetTagAuthKey: keyValue, PartialErrors: null}],
  [
    'GetAccountProperties',
    'AccountProperties/Query',
    {AccountPropertyNames: ['TrackingUrlTemplate']},
    {AccountProperties: [{Name: 'TimeZone', Value: 'UTC'}]},
  ],
  ['GetAnnotationOptOut', 'AnnotationOptOut/Query', {}, {IsAccountOptOut: false, AnnotationOptOuts: []}],
  ['GetBSCCountries', 'BSCCountries/Query', {}, {CountryCodes: ['SA', 'AE']}],
  [
    'GetHealthCheck',
    'HealthCheck/Query',
    {HealthCheckEntities: [{HealthCheckEntityId: '31', HealthCheckEntityLevel: 'Campaign'}]},
    {HealthCheckResults: [{EntityId: '31'}]},
  ],
  [
    'GetResponsiveAdRecommendationJob',
    'ResponsiveAdRecommendationJob/Query',
    {JobId: '41'},
    {JobInfo: {Id: '41', Status: 'Completed'}},
  ],
  [
    'GetImportEntityIdsMapping',
    'ImportEntityIdsMapping/Query',
    {ImportType: 'GoogleImport', SourceEntityIds: ['51'], ImportEntityType: 'Campaign'},
    {EntityIdsMapping: [{key: '51', value: '52'}]},
  ],
  [
    'GetImportJobsByIds',
    'ImportJobs/QueryByIds',
    {ImportType: 'GoogleImport', ImportJobIds: ['61']},
    {ImportJobs: [{Id: '61', Status: 'Completed'}]},
  ],
  ['GetImportResults', 'ImportResults/Query', {ImportType: 'GoogleImport'}, {ImportResults: [{Id: '71'}]}],
  [
    'GetOfflineConversionReportByGoalIds',
    'OfflineConversionReport/QueryByGoalIds',
    {StartDateUtc: '2026-12-01T00:00:00Z', EndDateUtc: '2026-12-02T00:00:00Z', GoalIds: ['81']},
    {OfflineGoalConversionSummaries: [{GoalId: '81', Total: 3}]},
  ],
  [
    'GetOfflineConversionReports',
    'OfflineConversionReports/Query',
    {StartDateUtc: '2026-12-01T00:00:00Z', EndDateUtc: '2026-12-02T00:00:00Z'},
    {DailySummaries: [{Day: '2026-12-01', Total: 3}]},
  ],
  ['GetClipchampTemplates', 'ClipchampTemplates/Query', {Locale: 'en'}, {Templates: [{Id: 't1'}]}],
  ['GetSupportedClipchampAudio', 'SupportedClipchampAudio/Query', {}, {Data: {Tracks: ['a']}}],
  ['GetSupportedFonts', 'SupportedFonts/Query', {}, {Data: {Fonts: ['Arial']}}],
  ['GetHTML5sByIds', 'HTML5s/QueryByIds', {HTML5AssetIds: ['91']}, {HTML5Assets: [{Id: '91'}]}],
  ['GetVideosByIds', 'Videos/QueryByIds', {VideoIds: ['101']}, {Videos: [{Id: '101', Name: 'Synthetic video'}]}],
  [
    'GetLinkedInSegments',
    'LinkedInSegments/Query',
    {Type: 'Company', LinkedInSegmentIds: ['111']},
    {LinkedInSegments: [{Id: '111'}]},
  ],
  [
    'GetCompanyListDetails',
    'CompanyListDetails/Query',
    {CompanyListId: '121'},
    {CompanyListDetails: [{CompanyName: 'Synthetic company'}]},
  ],
  ['SearchCompanies', 'Companies/Search', {CompanyNameFilter: 'Synth'}, {Companies: [{Name: 'Synthetic company'}]}],
];
const names = cases.map(c => c[0]);
const listing = (assets, complete = true) => ({
  groups: [{kind: 'accounts', assets, complete, checkedAt: Date.now()}],
  selected: [],
  lastSync: Date.now(),
});
const covered = [{id: account, kind: 'accounts', parentId: customer, source: 'vendor'}];

function fixture(t, {reply, assets = covered, complete = true, accounts = [account]} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 92).toString('base64')),
    requests = [];
  t.after(() => store.close());
  const admin = {tenantId: 'ms-reads-2', userId: 'admin', role: 'admin'},
    operator = {...admin, role: 'operator'};
  store.putConnection(
    admin,
    {
      id: 'ms-reads-2-login',
      tenantId: admin.tenantId,
      label: 'Synthetic Microsoft',
      gateway,
      accounts,
      writeAccounts: [],
      accountCustomers: Object.fromEntries(accounts.map(a => [a, customer])),
      scopes: [microsoftScope],
      enabled: true,
    },
    {accessToken: 'synthetic', developerToken: 'synthetic-developer'},
  );
  if (assets) store.putDocument(admin.tenantId, 'website_assets', 'ms-reads-2-login', listing(assets, complete));
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (url, init) => {
      const headers = new Headers(init?.headers);
      requests.push({url: String(url), method: init?.method, body: JSON.parse(String(init?.body ?? 'null')), headers});
      const route = String(url).slice(origin.length),
        c = cases.find(x => x[1] === route);
      return Response.json(c ? (reply?.(c[0]) ?? c[3]) : {});
    }),
    undefined,
    {allowWrites: false},
  );
  const read = (action, payload = {}, extra = {}) =>
    service.call(gateway, {action, account_id: account, payload, ...extra}, operator);
  return {store, requests, read};
}
const auditOf = f => JSON.stringify(f.store.db.prepare('SELECT * FROM audit').all());

test('every part 2 read is sent to its documented route for the selected account and customer', async t => {
  const f = fixture(t);
  assert.equal(new Set(names).size, 21);
  for (const [action, route, payload] of cases) {
    const before = f.requests.length,
      r = await f.read(action, payload);
    assert.equal(r.success, true, action + ' ' + JSON.stringify(r));
    assert.equal(f.requests.length, before + 1, action);
    const sent = f.requests.at(-1);
    assert.equal(sent.method, 'POST', action);
    assert.equal(sent.url, origin + route, action);
    assert.equal(sent.headers.get('CustomerAccountId'), account, action);
    assert.equal(sent.headers.get('CustomerId'), customer, action);
    for (const [k, v] of Object.entries(payload)) assert.deepEqual(sent.body[k], v, action + ' ' + k);
    if (Object.hasOwn(sent.body, 'AccountId')) assert.equal(sent.body.AccountId, account, action);
  }
  // The projection of a list answer is the provider's list.
  const r = await f.read('GetHTML5sByIds', {HTML5AssetIds: ['91']});
  assert.deepEqual(r.data.data.HTML5Assets, [{Id: '91'}]);
  assert.deepEqual((await f.read('GetBSCCountries')).data.data.CountryCodes, ['SA', 'AE']);
});

test('the part 2 reads are mapped, native reads and unverified live; the five left out stay unmapped', () => {
  const rows = actionContracts(new Registry()).filter(r => r.gateway === gateway && names.includes(r.action));
  assert.equal(rows.length, 21);
  for (const row of rows) assert.equal(row.status, 'native_read', JSON.stringify(row));
  const vendor = vendorContractInventory(actionContracts(new Registry())).methods.filter(
    m => m.gateway === gateway && m.source_file.includes('campaign-management'),
  );
  for (const m of vendor.filter(x => names.includes(x.id))) {
    assert.equal(m.mapping_status, 'mapped', m.id);
    assert.equal(m.qualification, 'unverified', m.id);
  }
  for (const id of [
    'GetConfigValue',
    'GetGeoLocationsFileUrl',
    'GetFileImportUploadUrl',
    'GetProfileDataFileUrl',
    'GetCampaignSizesByAccountId',
  ])
    assert.equal(vendor.find(m => m.id === id).mapping_status, 'no_mapped_action', id);
  assert.throws(
    () => compileMicrosoft({action: 'GetConfigValue', account_id: account, payload: {ConfigKey: 'x'}}),
    e => assertRefused(e, 'UNKNOWN_ACTION'),
  );
});

test('rule 1: a customer-wide answer goes only to an actor who can see every account of the customer', async t => {
  // Covered: a complete listing whose accounts of the customer are all held.
  const ok = fixture(t);
  assert.equal((await ok.read('GetBMCStoresByCustomerId')).success, true);
  // The listing holds another account of the customer that the login does not hold, is incomplete, or is missing.
  for (const options of [
    {assets: [...covered, {id: '124', kind: 'accounts', parentId: customer, source: 'vendor'}]},
    {complete: false},
    {assets: null},
    {assets: [{id: account, kind: 'accounts', parentId: '999', source: 'vendor'}]},
  ]) {
    const f = fixture(t, options);
    assertRefused(await f.read('GetBMCStoresByCustomerId'), 'ACCOUNT_SCOPE_MISMATCH');
    assert.equal(f.requests.length, 0);
  }
  // An account of another customer in the listing does not matter; one more held account of the customer does.
  const two = fixture(t, {
    accounts: [account, '124'],
    assets: [
      ...covered,
      {id: '124', kind: 'accounts', parentId: customer, source: 'vendor'},
      {id: '777', kind: 'accounts', parentId: '888', source: 'vendor'},
    ],
  });
  assert.equal((await two.read('GetBMCStoresByCustomerId')).success, true);
  // A login narrowed to a client access set is never covered, whatever its listing says.
  const login = {
    id: 'l',
    tenantId: 't',
    gateway,
    accounts: [account],
    accountCustomers: {[account]: customer},
    scopes: [],
    enabled: true,
  };
  const store = new Store(':memory:', Buffer.alloc(32, 93).toString('base64'));
  t.after(() => store.close());
  store.putDocument('t', 'website_assets', 'l', listing(covered));
  assertCustomerCovered(login, account, {store});
  assert.throws(
    () => assertCustomerCovered({...login, [narrowedConnection]: 'set-1'}, account, {store}),
    e => assertRefused(e, 'ACCOUNT_SCOPE_MISMATCH', {status: 403}),
  );
});

test('rule 1: a discovery listing shaped like the website stores it, missing one held account, refuses the customer-wide read', async t => {
  // What a Microsoft discovery stores: a group of the login's reachable accounts, each with its name and parent customer.
  const listed = [
    {id: account, kind: 'accounts', name: 'Synthetic account one', parentId: customer, source: 'vendor'},
    {id: '124', kind: 'accounts', name: 'Synthetic account two', parentId: customer, source: 'vendor'},
    {id: '125', kind: 'accounts', name: 'Synthetic account three', parentId: '888', source: 'vendor'},
  ];
  // The login holds only account 123 of the customer, though the listing shows 124 under it too.
  const missing = fixture(t, {assets: listed, accounts: [account]});
  assertRefused(await missing.read('GetBMCStoresByCustomerId'), 'ACCOUNT_SCOPE_MISMATCH');
  assert.equal(missing.requests.length, 0);
  // Holding both accounts of the customer covers it (the third belongs to another customer).
  const both = fixture(t, {assets: listed, accounts: [account, '124']});
  assert.equal((await both.read('GetBMCStoresByCustomerId')).success, true);
});
test('rule 1: a list of accounts names only accounts the actor holds, refused before any request', async t => {
  const f = fixture(t);
  for (const AccountIds of [[account, '999'], ['999']]) {
    assertRefused(
      await f.read('GetAccountMigrationStatuses', {AccountIds, MigrationType: 'Synthetic'}),
      'ACCOUNT_SCOPE_MISMATCH',
    );
  }
  assert.equal(f.requests.length, 0);
  assert.equal(
    (await f.read('GetAccountMigrationStatuses', {AccountIds: [account], MigrationType: 'Synthetic'})).success,
    true,
  );
});

test('rule 2: a key is never returned, logged or kept; the answer says a value exists', async t => {
  const f = fixture(t);
  const key = await f.read('GetUetTagAuthKey', {UetTagId: '21'});
  assert.equal(key.success, true, JSON.stringify(key));
  assert.deepEqual(key.data.data.withheld, {UetTagAuthKey: 'a value exists; it is never returned'});
  assert.equal(Object.hasOwn(key.data.data, 'UetTagAuthKey'), false);
  const text = JSON.stringify(key) + auditOf(f);
  assert.equal(text.includes(keyValue), false);
  // An answer with no value says so.
  const none = fixture(t, {reply: () => ({PartialErrors: null})}),
    empty = await none.read('GetUetTagAuthKey', {UetTagId: '21'});
  assert.deepEqual(empty.data.data.withheld, {UetTagAuthKey: 'no value'});
});

test('rule 4: a signed media link is withheld and counted; an unsigned one is kept', async t => {
  const f = fixture(t, {
    reply: () => ({
      Videos: [
        {
          Id: '101',
          Url: 'https://media.example.test/v.mp4?sig=abcdef&se=1',
          ThumbnailUrl: 'https://media.example.test/t.jpg',
        },
      ],
      PartialErrors: null,
    }),
  });
  const r = await f.read('GetVideosByIds', {VideoIds: ['101']});
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(r.data.data.Videos[0].Url, 'signed link withheld');
  assert.equal(r.data.data.Videos[0].ThumbnailUrl, 'https://media.example.test/t.jpg');
  assert.equal(r.data.data.signed_links_withheld, 1);
  assert.equal(JSON.stringify(r).includes('sig=abcdef'), false);
  assert.equal(auditOf(f).includes('sig=abcdef'), false);
});

test('rule 3: conversion, import and company rows lose e-mail, phone, person names and click IDs, counted and named', async t => {
  const rows = [
    {
      Id: '1',
      Total: 3,
      MicrosoftClickId: 'synthetic-click-0001',
      Email: person,
      PhoneNumber: phone,
      UserName: 'Synthetic Person',
      Note: 'write to second@example.test please',
    },
    {Id: '2', Total: 4, Msclkid: 'synthetic-click-0002'},
  ];
  for (const [action, payload, result] of [
    [
      'GetOfflineConversionReportByGoalIds',
      {StartDateUtc: '2026-12-01T00:00:00Z', EndDateUtc: '2026-12-02T00:00:00Z', GoalIds: ['81']},
      'OfflineGoalConversionSummaries',
    ],
    ['GetImportResults', {ImportType: 'GoogleImport'}, 'ImportResults'],
    ['GetCompanyListDetails', {CompanyListId: '121'}, 'CompanyListDetails'],
  ]) {
    const f = fixture(t, {reply: () => ({[result]: structuredClone(rows), PartialErrors: null})}),
      r = await f.read(action, payload);
    assert.equal(r.success, true, action + JSON.stringify(r));
    const text = JSON.stringify(r) + auditOf(f);
    for (const secret of [
      person,
      phone,
      'second@example.test',
      'synthetic-click-0001',
      'synthetic-click-0002',
      'Synthetic Person',
    ])
      assert.equal(text.includes(secret), false, action + ' ' + secret);
    assert.deepEqual(r.data.data[result][0], {Id: '1', Total: 3, Note: 'write to e-mail removed please'}, action);
    assert.deepEqual(r.data.data[result][1], {Id: '2', Total: 4}, action);
    assert.deepEqual(
      r.data.data.personal_data,
      {
        removed_fields: ['Email', 'MicrosoftClickId', 'Msclkid', 'PhoneNumber', 'UserName'],
        removed_count: 5,
        email_addresses_replaced: 1,
      },
      action,
    );
  }
  // Rows with nothing personal come back as they are, with no marker.
  const plain = await fixture(t).read('GetImportResults', {ImportType: 'GoogleImport'});
  assert.equal(Object.hasOwn(plain.data.data, 'personal_data'), false);
});

test('IDs of the part 2 payloads are positive 64-bit strings and the required fields are required', async t => {
  const f = fixture(t);
  for (const [action, payload] of [
    ['GetUetTagAuthKey', {UetTagId: 'abc'}],
    ['GetUetTagAuthKey', {}],
    ['GetResponsiveAdRecommendationJob', {JobId: '0'}],
    ['GetCompanyListDetails', {CompanyListId: '-1'}],
    [
      'GetImportEntityIdsMapping',
      {ImportType: 'GoogleImport', SourceEntityIds: ['51'], ImportEntityType: 'Campaign', SourceParentId: 'x'},
    ],
    ['GetHTML5sByIds', {HTML5AssetIds: ['91', '91']}],
    ['GetOfflineConversionReports', {StartDateUtc: '2026-12-01T00:00:00Z'}],
    ['GetBSCCountries', {CustomerId: '999'}],
  ])
    assertRefused(await f.read(action, payload), 'INVALID_MICROSOFT_REQUEST');
  assertRefused(
    await f.read('GetImportJobsByIds', {ImportType: 'GoogleImport', AccountId: '999'}),
    'INVALID_MICROSOFT_REQUEST',
  );
  assert.equal(f.requests.length, 0);
});

test('a failed or malformed part 2 answer is refused, and no part 2 read changes anything', async t => {
  const failed = fixture(t, {reply: () => ({BSCCountries: null, PartialErrors: [{Code: 1, Message: 'x'}]})});
  assertRefused(
    await failed.read('GetAccountProperties', {AccountPropertyNames: ['TrackingUrlTemplate']}),
    'MICROSOFT_RESPONSE_FAILED',
  );
  const malformed = fixture(t, {reply: () => ({Videos: {Id: '1'}})});
  assertRefused(await malformed.read('GetVideosByIds', {VideoIds: ['101']}), 'UPSTREAM_RESPONSE_INVALID');
  for (const [action, , payload] of cases) {
    const p = compileMicrosoft({action, account_id: account, payload});
    assert.equal(p.readOnly, true, action);
    assert.equal(p.destructive, false, action);
    assert.equal(p.requiresConfirmation, false, action);
  }
});
