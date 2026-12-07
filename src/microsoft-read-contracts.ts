/**
 * R2.5 M6 wave 1, part 1 (reads): Campaign Management v13 Get operations that were unmapped, as data in a leaf module
 * (like src/microsoft-association-contracts.ts: src/microsoft-native.ts adds them to its contract table). Every one is
 * a read: a POST to its documented route that changes nothing. Their fields are the top-level request fields of the
 * pinned WSDL operation (generated/microsoft-summary.json), which Microsoft's REST JSON carries under the same names.
 *
 * UNVERIFIED LIVE (owner, 2026-12-07: the agreed test account is being re-verified): the routes and the answer shapes
 * follow Microsoft Learn and the WSDL; nothing here has been sent to Microsoft. The routes are held to the Learn REST
 * pages by tools/microsoft-rest.mjs (tests/microsoft-rest-evidence.test.mjs).
 *
 * Scope: every Campaign Management request carries the CustomerAccountId and CustomerId headers of the selected
 * account (src/microsoft-adapter.ts, wire.headers), so the provider answers for that account only. A field named
 * AccountId is filled from, and held to, account_id (src/microsoft-native.ts). `accountScope` names the payload fields
 * that choose between account-level and customer-level data (EntityScope, SharedEntityScope): they are filled with
 * Account and refused with anything else, because a customer-level answer can hold other accounts' entities.
 *
 * Left out of this part (see the report): reads of the whole customer (GetBMCStoresByCustomerId), of several accounts
 * (GetAccountMigrationStatuses), signed links and keys (GetFileImportUploadUrl, GetProfileDataFileUrl,
 * GetUetTagAuthKey), and the reads that need their own review (imports, offline conversion reports, Clipchamp).
 */
export type MicrosoftReadContract = {
  name: string;
  method: 'POST';
  path: string;
  fields: string[];
  required: string[];
  result: string;
  /** The answer is not a list of records with an Id: its result is an array (or null) of whatever the operation returns. */
  loose: true;
  accountScope?: string[];
  // Part 2 (src/microsoft-read-contracts-2.ts explains each).
  customerWide?: true;
  accountList?: string[];
  people?: true;
  withhold?: string[];
  plain?: true;
  signedLinks?: true;
};
const base = '/CampaignManagement/v13/';
const read = (
  name: string,
  route: string,
  fields: string[],
  required: string[],
  result: string,
  accountScope?: string[],
): MicrosoftReadContract => ({
  name,
  method: 'POST',
  path: base + route,
  fields,
  required,
  result,
  loose: true,
  ...(accountScope ? {accountScope} : {}),
});
const more = 'ReturnAdditionalFields';
export const microsoftReadContracts: MicrosoftReadContract[] = [
  // Performance Max asset groups, their listing groups and audience groups.
  read(
    'GetAssetGroupsByCampaignId',
    'AssetGroups/QueryByCampaignId',
    ['CampaignId', more],
    ['CampaignId'],
    'AssetGroups',
  ),
  read(
    'GetAssetGroupsByIds',
    'AssetGroups/QueryByIds',
    ['CampaignId', 'AssetGroupIds', more],
    ['CampaignId', 'AssetGroupIds'],
    'AssetGroups',
  ),
  read(
    'GetAssetGroupListingGroupsByIds',
    'AssetGroupListingGroups/QueryByIds',
    ['AssetGroupId', 'AssetGroupListingGroupIds', more],
    ['AssetGroupId', 'AssetGroupListingGroupIds'],
    'AssetGroupListingGroups',
  ),
  read(
    'GetKeywordsByAssetGroupId',
    'Keywords/QueryByAssetGroupId',
    ['AssetGroupId', more],
    ['AssetGroupId'],
    'Keywords',
  ),
  read(
    'GetAudienceGroupsByIds',
    'AudienceGroups/QueryByIds',
    ['AudienceGroupIds', more],
    ['AudienceGroupIds'],
    'AudienceGroups',
  ),
  read(
    'GetAudienceGroupAssetGroupAssociationsByAssetGroupIds',
    'AudienceGroupAssetGroupAssociations/QueryByAssetGroupIds',
    ['AssetGroupIds'],
    ['AssetGroupIds'],
    'AudienceGroupAssetGroupAssociations',
  ),
  read(
    'GetAudienceGroupAssetGroupAssociationsByAudienceGroupIds',
    'AudienceGroupAssetGroupAssociations/QueryByAudienceGroupIds',
    ['AudienceGroupIds'],
    ['AudienceGroupIds'],
    'AudienceGroupAssetGroupAssociations',
  ),
  // Audiences, bid strategies and budgets.
  read('GetAudiencesByIds', 'Audiences/QueryByIds', ['AudienceIds', 'Type', more], ['Type'], 'Audiences'),
  read('GetBidStrategiesByIds', 'BidStrategies/QueryByIds', ['BidStrategyIds', more, 'Scope'], [], 'BidStrategies', [
    'Scope',
  ]),
  read(
    'GetCampaignIdsByBidStrategyIds',
    'CampaignIds/QueryByBidStrategyIds',
    ['BidStrategyIds', 'Scope'],
    ['BidStrategyIds'],
    'CampaignIdCollection',
    ['Scope'],
  ),
  read(
    'GetCampaignIdsByBudgetIds',
    'CampaignIds/QueryByBudgetIds',
    ['BudgetIds'],
    ['BudgetIds'],
    'CampaignIdCollection',
  ),
  // Conversion goals, value rules, data exclusions and seasonality adjustments.
  read(
    'GetConversionGoalsByIds',
    'ConversionGoals/QueryByIds',
    ['ConversionGoalIds', 'ConversionGoalTypes', more],
    ['ConversionGoalTypes'],
    'ConversionGoals',
  ),
  read(
    'GetConversionGoalsByTagIds',
    'ConversionGoals/QueryByTagIds',
    ['TagIds', 'ConversionGoalTypes', more],
    ['TagIds', 'ConversionGoalTypes'],
    'ConversionGoals',
  ),
  read(
    'GetConversionValueRulesByAccountId',
    'ConversionValueRules/QueryByAccountId',
    ['AccountId', 'Lcid'],
    ['AccountId'],
    'ConversionValueRules',
  ),
  read(
    'GetConversionValueRulesByIds',
    'ConversionValueRules/QueryByIds',
    ['RuleIds', 'Lcid'],
    ['RuleIds'],
    'ConversionValueRules',
  ),
  read(
    'GetDataExclusionsByAccountId',
    'DataExclusions/QueryByAccountId',
    ['AccountId'],
    ['AccountId'],
    'DataExclusions',
  ),
  read(
    'GetDataExclusionsByIds',
    'DataExclusions/QueryByIds',
    ['AccountId', 'DataExclusionIds'],
    ['AccountId'],
    'DataExclusions',
  ),
  read(
    'GetSeasonalityAdjustmentsByAccountId',
    'SeasonalityAdjustments/QueryByAccountId',
    ['AccountId'],
    ['AccountId'],
    'SeasonalityAdjustments',
  ),
  read(
    'GetSeasonalityAdjustmentsByIds',
    'SeasonalityAdjustments/QueryByIds',
    ['AccountId', 'SeasonalityAdjustmentIds'],
    ['AccountId'],
    'SeasonalityAdjustments',
  ),
  read(
    'GetNewCustomerAcquisitionGoalsByAccountId',
    'NewCustomerAcquisitionGoals/QueryByAccountId',
    ['AccountId'],
    ['AccountId'],
    'NewCustomerAcquisitionGoals',
  ),
  read('GetUetTagsByIds', 'UetTags/QueryByIds', ['TagIds', more], [], 'UetTags'),
  // Editorial status and reasons, experiments, diagnostics.
  read(
    'GetEditorialReasonsByIds',
    'EditorialReasons/QueryByIds',
    ['AccountId', 'EntityIdToParentIdAssociations', 'EntityType'],
    ['AccountId', 'EntityIdToParentIdAssociations', 'EntityType'],
    'EditorialReasons',
  ),
  read(
    'GetAdExtensionsEditorialReasons',
    'AdExtensionsEditorialReasons/Query',
    ['AccountId', 'AdExtensionIdToEntityIdAssociations', 'AssociationType'],
    ['AccountId', 'AdExtensionIdToEntityIdAssociations', 'AssociationType'],
    'EditorialReasons',
  ),
  read(
    'GetAssetGroupsEditorialReasons',
    'AssetGroupsEditorialReasons/Query',
    ['AccountId', 'AssetGroupIdToCampaignIdAssociations'],
    ['AccountId', 'AssetGroupIdToCampaignIdAssociations'],
    'EditorialReasons',
  ),
  read(
    'GetAdsByEditorialStatus',
    'Ads/QueryByEditorialStatus',
    ['AdGroupId', 'EditorialStatus', 'AdTypes', more],
    ['AdGroupId', 'EditorialStatus', 'AdTypes'],
    'Ads',
  ),
  read(
    'GetKeywordsByEditorialStatus',
    'Keywords/QueryByEditorialStatus',
    ['AdGroupId', 'EditorialStatus', more],
    ['AdGroupId', 'EditorialStatus'],
    'Keywords',
  ),
  read('GetExperimentsByIds', 'Experiments/QueryByIds', ['ExperimentIds', 'PageInfo', more], [], 'Experiments'),
  read(
    'GetDiagnostics',
    'Diagnostics/Query',
    ['Entities', 'Checks', 'Settings', 'CallerName'],
    ['Entities'],
    'Entities',
  ),
  // Labels.
  read('GetLabelsByIds', 'Labels/QueryByIds', ['LabelIds', 'PageInfo'], [], 'Labels'),
  read(
    'GetLabelAssociationsByEntityIds',
    'LabelAssociations/QueryByEntityIds',
    ['EntityIds', 'EntityType'],
    ['EntityIds', 'EntityType'],
    'LabelAssociations',
  ),
  read(
    'GetLabelAssociationsByLabelIds',
    'LabelAssociations/QueryByLabelIds',
    ['EntityType', 'LabelIds', 'PageInfo'],
    ['EntityType', 'LabelIds'],
    'LabelAssociations',
  ),
  // Shared lists (negative keyword and placement exclusion lists) and what they are attached to.
  read(
    'GetSharedEntitiesByAccountId',
    'SharedEntities/QueryByAccountId',
    ['SharedEntityType'],
    ['SharedEntityType'],
    'SharedEntities',
  ),
  read(
    'GetSharedEntities',
    'SharedEntities/Query',
    ['SharedEntityType', 'SharedEntityScope'],
    ['SharedEntityType'],
    'SharedEntities',
    ['SharedEntityScope'],
  ),
  read(
    'GetListItemsBySharedList',
    'ListItems/QueryBySharedList',
    ['SharedList', 'SharedEntityScope'],
    ['SharedList'],
    'ListItems',
    ['SharedEntityScope'],
  ),
  read(
    'GetSharedEntityAssociationsByEntityIds',
    'SharedEntityAssociations/QueryByEntityIds',
    ['EntityIds', 'EntityType', 'SharedEntityType', 'SharedEntityScope', more],
    ['EntityIds', 'EntityType', 'SharedEntityType'],
    'Associations',
    ['SharedEntityScope'],
  ),
  read(
    'GetSharedEntityAssociationsBySharedEntityIds',
    'SharedEntityAssociations/QueryBySharedEntityIds',
    ['EntityType', 'SharedEntityIds', 'SharedEntityType', 'SharedEntityScope', more],
    ['EntityType', 'SharedEntityIds', 'SharedEntityType'],
    'Associations',
    ['SharedEntityScope'],
  ),
  read(
    'GetNegativeKeywordsByEntityIds',
    'NegativeKeywords/QueryByEntityIds',
    ['EntityIds', 'EntityType', 'ParentEntityId'],
    ['EntityIds', 'EntityType'],
    'EntityNegativeKeywords',
  ),
  read(
    'GetNegativeSitesByAdGroupIds',
    'NegativeSites/QueryByAdGroupIds',
    ['CampaignId', 'AdGroupIds'],
    ['CampaignId', 'AdGroupIds'],
    'AdGroupNegativeSites',
  ),
  read(
    'GetNegativeSitesByCampaignIds',
    'NegativeSites/QueryByCampaignIds',
    ['AccountId', 'CampaignIds'],
    ['AccountId', 'CampaignIds'],
    'CampaignNegativeSites',
  ),
  // Media and brand kits, and the account's ad extension IDs.
  read(
    'GetMediaMetaDataByAccountId',
    'MediaMetaData/QueryByAccountId',
    ['MediaEnabledEntities', 'PageInfo', more],
    ['MediaEnabledEntities'],
    'MediaMetaData',
  ),
  read('GetMediaMetaDataByIds', 'MediaMetaData/QueryByIds', ['MediaIds', more], ['MediaIds'], 'MediaMetaData'),
  read(
    'GetMediaAssociations',
    'MediaAssociations/Query',
    ['MediaEnabledEntities', 'MediaIds'],
    ['MediaEnabledEntities', 'MediaIds'],
    'MediaAssociations',
  ),
  read('GetBrandKitsByAccountId', 'BrandKits/QueryByAccountId', ['AccountId'], ['AccountId'], 'BrandKits'),
  read(
    'GetBrandKitsByIds',
    'BrandKits/QueryByIds',
    ['AccountId', 'BrandKitIds'],
    ['AccountId', 'BrandKitIds'],
    'BrandKits',
  ),
  read(
    'GetAdExtensionIdsByAccountId',
    'AdExtensionIds/QueryByAccountId',
    ['AccountId', 'AdExtensionType', 'AssociationType'],
    ['AccountId', 'AdExtensionType'],
    'AdExtensionIds',
  ),
];
