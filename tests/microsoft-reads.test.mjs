// R2.5 M6 wave 1, part 1: Campaign Management v13 reads through microsoft_ads_native_action. UNVERIFIED LIVE: the fixtures follow
// Microsoft Learn's answer shapes (a result list named as the WSDL response element names it); every ID is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {actionContracts} from '../dist/src/action-contracts.js';
import {vendorContractInventory} from '../dist/tools/vendor-contract-inventory.js';
import {compileMicrosoft, microsoftGateway as gateway, microsoftScope} from '../dist/src/microsoft-native.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const account = '123',
  customer = '456',
  origin = 'https://campaign.api.bingads.microsoft.com/CampaignManagement/v13/';
// action, route, payload (account_id is sent beside it), the body sent, the answer's list.
const cases = [
  ['GetAssetGroupsByCampaignId', 'AssetGroups/QueryByCampaignId', {CampaignId: '11'}, 'AssetGroups'],
  ['GetAssetGroupsByIds', 'AssetGroups/QueryByIds', {CampaignId: '11', AssetGroupIds: ['21', '22']}, 'AssetGroups'],
  [
    'GetAssetGroupListingGroupsByIds',
    'AssetGroupListingGroups/QueryByIds',
    {AssetGroupId: '21', AssetGroupListingGroupIds: ['31']},
    'AssetGroupListingGroups',
  ],
  ['GetKeywordsByAssetGroupId', 'Keywords/QueryByAssetGroupId', {AssetGroupId: '21'}, 'Keywords'],
  ['GetAudienceGroupsByIds', 'AudienceGroups/QueryByIds', {AudienceGroupIds: ['41']}, 'AudienceGroups'],
  [
    'GetAudienceGroupAssetGroupAssociationsByAssetGroupIds',
    'AudienceGroupAssetGroupAssociations/QueryByAssetGroupIds',
    {AssetGroupIds: ['21']},
    'AudienceGroupAssetGroupAssociations',
  ],
  [
    'GetAudienceGroupAssetGroupAssociationsByAudienceGroupIds',
    'AudienceGroupAssetGroupAssociations/QueryByAudienceGroupIds',
    {AudienceGroupIds: ['41']},
    'AudienceGroupAssetGroupAssociations',
  ],
  ['GetAudiencesByIds', 'Audiences/QueryByIds', {AudienceIds: ['51'], Type: 'RemarketingList'}, 'Audiences'],
  ['GetBidStrategiesByIds', 'BidStrategies/QueryByIds', {BidStrategyIds: ['61']}, 'BidStrategies'],
  [
    'GetCampaignIdsByBidStrategyIds',
    'CampaignIds/QueryByBidStrategyIds',
    {BidStrategyIds: ['61']},
    'CampaignIdCollection',
  ],
  ['GetCampaignIdsByBudgetIds', 'CampaignIds/QueryByBudgetIds', {BudgetIds: ['71']}, 'CampaignIdCollection'],
  [
    'GetConversionGoalsByIds',
    'ConversionGoals/QueryByIds',
    {ConversionGoalIds: ['81'], ConversionGoalTypes: 'Url'},
    'ConversionGoals',
  ],
  [
    'GetConversionGoalsByTagIds',
    'ConversionGoals/QueryByTagIds',
    {TagIds: ['91'], ConversionGoalTypes: 'Url'},
    'ConversionGoals',
  ],
  ['GetConversionValueRulesByAccountId', 'ConversionValueRules/QueryByAccountId', {}, 'ConversionValueRules'],
  ['GetConversionValueRulesByIds', 'ConversionValueRules/QueryByIds', {RuleIds: ['101']}, 'ConversionValueRules'],
  ['GetDataExclusionsByAccountId', 'DataExclusions/QueryByAccountId', {}, 'DataExclusions'],
  ['GetDataExclusionsByIds', 'DataExclusions/QueryByIds', {DataExclusionIds: ['111']}, 'DataExclusions'],
  ['GetSeasonalityAdjustmentsByAccountId', 'SeasonalityAdjustments/QueryByAccountId', {}, 'SeasonalityAdjustments'],
  [
    'GetSeasonalityAdjustmentsByIds',
    'SeasonalityAdjustments/QueryByIds',
    {SeasonalityAdjustmentIds: ['121']},
    'SeasonalityAdjustments',
  ],
  [
    'GetNewCustomerAcquisitionGoalsByAccountId',
    'NewCustomerAcquisitionGoals/QueryByAccountId',
    {},
    'NewCustomerAcquisitionGoals',
  ],
  ['GetUetTagsByIds', 'UetTags/QueryByIds', {TagIds: ['91']}, 'UetTags'],
  [
    'GetEditorialReasonsByIds',
    'EditorialReasons/QueryByIds',
    {EntityIdToParentIdAssociations: [{EntityId: '131', ParentId: '12'}], EntityType: 'Ad'},
    'EditorialReasons',
  ],
  [
    'GetAdExtensionsEditorialReasons',
    'AdExtensionsEditorialReasons/Query',
    {AdExtensionIdToEntityIdAssociations: [{AdExtensionId: '141', EntityId: '13'}], AssociationType: 'Campaign'},
    'EditorialReasons',
  ],
  [
    'GetAssetGroupsEditorialReasons',
    'AssetGroupsEditorialReasons/Query',
    // Items are EntityIdToParentIdAssociation (EntityId, ParentId) in the pinned v13 schema.
    {AssetGroupIdToCampaignIdAssociations: [{EntityId: '21', ParentId: '11'}]},
    'EditorialReasons',
  ],
  [
    'GetAdsByEditorialStatus',
    'Ads/QueryByEditorialStatus',
    {AdGroupId: '15', EditorialStatus: 'Disapproved', AdTypes: ['ResponsiveSearch']},
    'Ads',
  ],
  [
    'GetKeywordsByEditorialStatus',
    'Keywords/QueryByEditorialStatus',
    {AdGroupId: '15', EditorialStatus: 'Disapproved'},
    'Keywords',
  ],
  ['GetExperimentsByIds', 'Experiments/QueryByIds', {ExperimentIds: ['151']}, 'Experiments'],
  [
    'GetDiagnostics',
    'Diagnostics/Query',
    // Items are DiagnosticsEntity (Id, SubType, Type) in the pinned v13 schema.
    {Entities: [{Type: 'Campaign', Id: '11'}], CallerName: 'AMCP'},
    'Entities',
  ],
  ['GetLabelsByIds', 'Labels/QueryByIds', {LabelIds: ['161']}, 'Labels'],
  [
    'GetLabelAssociationsByEntityIds',
    'LabelAssociations/QueryByEntityIds',
    {EntityIds: ['11'], EntityType: 'Campaign'},
    'LabelAssociations',
  ],
  [
    'GetLabelAssociationsByLabelIds',
    'LabelAssociations/QueryByLabelIds',
    {LabelIds: ['161'], EntityType: 'Campaign'},
    'LabelAssociations',
  ],
  [
    'GetSharedEntitiesByAccountId',
    'SharedEntities/QueryByAccountId',
    {SharedEntityType: 'NegativeKeywordList'},
    'SharedEntities',
  ],
  ['GetSharedEntities', 'SharedEntities/Query', {SharedEntityType: 'NegativeKeywordList'}, 'SharedEntities'],
  [
    'GetListItemsBySharedList',
    'ListItems/QueryBySharedList',
    {SharedList: {Type: 'NegativeKeywordList', Id: '171'}},
    'ListItems',
  ],
  [
    'GetSharedEntityAssociationsByEntityIds',
    'SharedEntityAssociations/QueryByEntityIds',
    {EntityIds: ['11'], EntityType: 'Campaign', SharedEntityType: 'NegativeKeywordList'},
    'Associations',
  ],
  [
    'GetSharedEntityAssociationsBySharedEntityIds',
    'SharedEntityAssociations/QueryBySharedEntityIds',
    {SharedEntityIds: ['171'], EntityType: 'Campaign', SharedEntityType: 'NegativeKeywordList'},
    'Associations',
  ],
  [
    'GetNegativeKeywordsByEntityIds',
    'NegativeKeywords/QueryByEntityIds',
    {EntityIds: ['11'], EntityType: 'Campaign'},
    'EntityNegativeKeywords',
  ],
  [
    'GetNegativeSitesByAdGroupIds',
    'NegativeSites/QueryByAdGroupIds',
    {CampaignId: '11', AdGroupIds: ['15']},
    'AdGroupNegativeSites',
  ],
  ['GetNegativeSitesByCampaignIds', 'NegativeSites/QueryByCampaignIds', {CampaignIds: ['11']}, 'CampaignNegativeSites'],
  [
    'GetMediaMetaDataByAccountId',
    'MediaMetaData/QueryByAccountId',
    {MediaEnabledEntities: 'ResponsiveAd'},
    'MediaMetaData',
  ],
  ['GetMediaMetaDataByIds', 'MediaMetaData/QueryByIds', {MediaIds: ['181']}, 'MediaMetaData'],
  [
    'GetMediaAssociations',
    'MediaAssociations/Query',
    {MediaEnabledEntities: 'ResponsiveAd', MediaIds: ['181']},
    'MediaAssociations',
  ],
  ['GetBrandKitsByAccountId', 'BrandKits/QueryByAccountId', {}, 'BrandKits'],
  ['GetBrandKitsByIds', 'BrandKits/QueryByIds', {BrandKitIds: ['191']}, 'BrandKits'],
  [
    'GetAdExtensionIdsByAccountId',
    'AdExtensionIds/QueryByAccountId',
    {AdExtensionType: 'SitelinkAdExtension'},
    'AdExtensionIds',
  ],
];
const names = cases.map(c => c[0]);
const answer = result => ({[result]: [{Id: '999000111', Name: 'Synthetic'}], PartialErrors: null});

function fixture(t, reply = answer, other = () => ({})) {
  const store = new Store(':memory:', Buffer.alloc(32, 91).toString('base64')),
    requests = [];
  t.after(() => store.close());
  const admin = {tenantId: 'ms-reads', userId: 'admin', role: 'admin'},
    operator = {...admin, role: 'operator'};
  store.putConnection(
    admin,
    {
      id: 'ms-reads-login',
      tenantId: admin.tenantId,
      label: 'Synthetic Microsoft',
      gateway,
      accounts: [account],
      writeAccounts: [],
      accountCustomers: {[account]: customer},
      scopes: [microsoftScope],
      enabled: true,
    },
    {accessToken: 'synthetic', developerToken: 'synthetic-developer'},
  );
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (url, init) => {
      const headers = new Headers(init?.headers);
      requests.push({url: String(url), method: init?.method, body: JSON.parse(String(init?.body ?? 'null')), headers});
      const route = String(url).slice(origin.length),
        c = cases.find(x => x[1] === route);
      return Response.json(c ? reply(c[3]) : other(route));
    }),
    undefined,
    {allowWrites: false},
  );
  const read = (action, payload = {}, extra = {}) =>
    service.call(gateway, {action, account_id: account, payload, ...extra}, operator);
  return {store, requests, read};
}

test('every new read is sent to its documented route for the selected account and customer, and answers its list', async t => {
  const f = fixture(t);
  assert.equal(new Set(names).size, names.length);
  for (const [action, route, payload, result] of cases) {
    const before = f.requests.length,
      r = await f.read(action, payload);
    assert.equal(r.success, true, action + ' ' + JSON.stringify(r));
    assert.equal(f.requests.length, before + 1, action);
    const sent = f.requests.at(-1);
    assert.equal(sent.method, 'POST', action);
    assert.equal(sent.url, origin + route, action);
    assert.equal(sent.headers.get('CustomerAccountId'), account, action);
    assert.equal(sent.headers.get('CustomerId'), customer, action);
    assert.equal(sent.headers.get('DeveloperToken'), 'synthetic-developer', action);
    // AccountId is filled from account_id where the operation takes it; every other field is the caller's.
    for (const [k, v] of Object.entries(payload)) assert.deepEqual(sent.body[k], v, action + ' ' + k);
    if (Object.hasOwn(sent.body, 'AccountId')) assert.equal(sent.body.AccountId, account, action);
    assert.deepEqual(r.data.data[result], [{Id: '999000111', Name: 'Synthetic'}], action);
  }
});

test('the new reads are mapped, native reads and unverified live in the ledgers', () => {
  const rows = actionContracts(new Registry()).filter(r => r.gateway === gateway && names.includes(r.action));
  assert.equal(rows.length, names.length);
  for (const row of rows) assert.equal(row.status, 'native_read', JSON.stringify(row));
  const vendor = vendorContractInventory(actionContracts(new Registry())).methods.filter(
    m => m.gateway === gateway && m.source_file.includes('campaign-management') && names.includes(m.id),
  );
  assert.equal(vendor.length, names.length);
  for (const m of vendor) {
    assert.equal(m.mapping_status, 'mapped', m.id);
    assert.equal(m.qualification, 'unverified', m.id);
  }
});

test('a read that can answer at customer level is held to the selected account', async t => {
  const f = fixture(t);
  for (const [action, payload, field] of [
    ['GetBidStrategiesByIds', {BidStrategyIds: ['61']}, 'Scope'],
    ['GetCampaignIdsByBidStrategyIds', {BidStrategyIds: ['61']}, 'Scope'],
    ['GetSharedEntities', {SharedEntityType: 'NegativeKeywordList'}, 'SharedEntityScope'],
    ['GetListItemsBySharedList', {SharedList: {Type: 'NegativeKeywordList', Id: '171'}}, 'SharedEntityScope'],
    [
      'GetSharedEntityAssociationsByEntityIds',
      {EntityIds: ['11'], EntityType: 'Campaign', SharedEntityType: 'NegativeKeywordList'},
      'SharedEntityScope',
    ],
    [
      'GetSharedEntityAssociationsBySharedEntityIds',
      {SharedEntityIds: ['171'], EntityType: 'Campaign', SharedEntityType: 'NegativeKeywordList'},
      'SharedEntityScope',
    ],
  ]) {
    assert.equal(compileMicrosoft({action, account_id: account, payload}).body[field], 'Account', action);
    assert.equal(
      compileMicrosoft({action, account_id: account, payload: {...payload, [field]: 'Account'}}).body[field],
      'Account',
    );
    const before = f.requests.length;
    assertRefused(await f.read(action, {...payload, [field]: 'Customer'}), 'INVALID_MICROSOFT_REQUEST');
    assert.equal(f.requests.length, before, action + ' sent nothing');
  }
});

test('the account of a read is account_id: another account in the payload or in the call is refused before any request', async t => {
  const f = fixture(t);
  assert.throws(
    () => compileMicrosoft({action: 'GetDataExclusionsByAccountId', account_id: account, payload: {AccountId: '999'}}),
    e => assertRefused(e, 'ACCOUNT_SCOPE_MISMATCH', {status: 403}),
  );
  assertRefused(await f.read('GetDataExclusionsByAccountId', {AccountId: '999'}), 'ACCOUNT_SCOPE_MISMATCH');
  const other = await f.read('GetDataExclusionsByAccountId', {}, {account_id: '999'});
  assert.equal(other.success, false);
  // A field that would name another customer or account is not in any contract.
  assertRefused(await f.read('GetLabelsByIds', {CustomerId: '999'}), 'INVALID_MICROSOFT_REQUEST');
  assertRefused(await f.read('GetAccountMigrationStatuses', {AccountIds: ['999']}), 'UNKNOWN_ACTION');
  assert.equal(f.requests.length, 0);
});

test('IDs are positive 64-bit strings, listed once, and the required fields are required', async t => {
  const f = fixture(t);
  for (const [action, payload] of [
    ['GetAssetGroupsByCampaignId', {CampaignId: 'abc'}],
    ['GetAssetGroupListingGroupsByIds', {AssetGroupId: '0', AssetGroupListingGroupIds: ['31']}],
    ['GetAssetGroupsByIds', {CampaignId: '11', AssetGroupIds: ['21', '21']}],
    ['GetAssetGroupsByIds', {CampaignId: '11', AssetGroupIds: []}],
    ['GetAssetGroupsByIds', {CampaignId: '11', AssetGroupIds: ['9223372036854775808']}],
    ['GetNegativeKeywordsByEntityIds', {EntityIds: ['11'], EntityType: 'AdGroup', ParentEntityId: '-1'}],
    ['GetLabelsByIds', {LabelIds: [1]}],
    ['GetCampaignIdsByBudgetIds', {}],
    ['GetBrandKitsByIds', {}],
  ])
    assertRefused(await f.read(action, payload), 'INVALID_MICROSOFT_REQUEST');
  assert.equal(f.requests.length, 0);
});

test('a failed or malformed answer is refused, and no new read changes anything', async t => {
  const failed = fixture(t, result => ({[result]: null, PartialErrors: [{Code: 1, Message: 'x'}]}));
  assertRefused(await failed.read('GetBrandKitsByAccountId'), 'MICROSOFT_RESPONSE_FAILED');
  const malformed = fixture(t, result => ({[result]: {Id: '1'}}));
  assertRefused(await malformed.read('GetBrandKitsByAccountId'), 'UPSTREAM_RESPONSE_INVALID');
  const empty = fixture(t, result => ({[result]: null, PartialErrors: null}));
  assert.equal((await empty.read('GetBrandKitsByAccountId')).success, true);
  for (const [action, , payload] of cases) {
    const p = compileMicrosoft({action, account_id: account, payload});
    assert.equal(p.readOnly, true, action);
    assert.equal(p.destructive, false, action);
    assert.equal(p.requiresConfirmation, false, action);
  }
});

test('an e-mail address or phone number in a new read never reaches the caller, the audit or the log', async t => {
  const person = 'person@example.test',
    phone = '+15550100123',
    f = fixture(t, result => ({
      [result]: [
        {
          Id: '5',
          BusinessName: 'Synthetic shop',
          ContactEmail: person,
          PhoneNumber: phone,
          Note: 'write to second@example.test please',
        },
      ],
      PartialErrors: null,
    }));
  const r = await f.read('GetBrandKitsByAccountId');
  assert.equal(r.success, true, JSON.stringify(r));
  const text = JSON.stringify(r);
  for (const secret of [person, 'second@example.test', phone, 'ContactEmail', 'PhoneNumber'])
    assert.equal(text.includes(secret), false, secret);
  assert.equal(r.data.data.BrandKits[0].BusinessName, 'Synthetic shop');
  assert.equal(r.data.data.BrandKits[0].Note, 'write to e-mail removed please');
  assert.deepEqual(r.data.data.personal_data, {email_and_phone: 'removed'});
  const audit = JSON.stringify(f.store.db.prepare('SELECT * FROM audit').all());
  for (const secret of [person, 'second@example.test', phone]) assert.equal(audit.includes(secret), false, secret);
  assert.ok(audit.includes('request_completed'), 'the read was audited');
  // An answer with nothing personal is returned as it came, with no marker.
  const plain = await fixture(t).read('GetBrandKitsByAccountId');
  assert.equal(Object.hasOwn(plain.data.data, 'personal_data'), false);
});

test('an existing Microsoft read is not rewritten by the personal-data rule', async t => {
  const f = fixture(t, answer, () => ({Budgets: [{Id: '71', Name: 'Synthetic', ContactEmail: 'person@example.test'}]}));
  const r = await f.read('GetBudgetsByIds', {BudgetIds: ['71']});
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(r.data.data.Budgets[0].ContactEmail, 'person@example.test');
  assert.equal(Object.hasOwn(r.data.data, 'personal_data'), false);
});

test('operations left for part 2 stay unmapped: customer-wide reads, signed links and keys', () => {
  for (const action of [
    'GetBMCStoresByCustomerId',
    'GetAccountMigrationStatuses',
    'GetUetTagAuthKey',
    'GetFileImportUploadUrl',
    'GetProfileDataFileUrl',
    'GetConfigValue',
  ])
    assert.throws(
      () => compileMicrosoft({action, account_id: account}),
      e => assertRefused(e, 'UNKNOWN_ACTION'),
    );
});
