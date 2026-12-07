import type {MicrosoftReadContract} from './microsoft-read-contracts.js';

/**
 * R2.5 M6 wave 1, part 2 (reads): the Campaign Management v13 reads part 1 left out (owner, full coverage; lead rules of
 * 2026-12-08). UNVERIFIED LIVE like part 1: routes and answer shapes follow Microsoft Learn and the WSDL, nothing has been
 * sent to Microsoft, and the routes are held to the Learn REST pages by tools/microsoft-rest.mjs.
 *
 * What the extra properties mean (src/microsoft-native.ts, src/microsoft-adapter.ts, src/microsoft-read-page.ts):
 * - `customerWide`: the answer is about the customer, and its rows name no account. Sent only to an actor whose access
 *   covers every account of that customer (src/microsoft-customer-scope.ts), refused otherwise.
 * - `accountList`: a payload list of account IDs. Each must be an account of the login the actor can see; another is
 *   refused before any request (the rows name their account, so nothing is requested for one the actor may not see).
 * - `people`: the rows are conversion, import or company rows: keys naming an e-mail address, phone number, person or
 *   click ID are removed and counted, and e-mail addresses in text are replaced.
 * - `withhold`: result fields holding a key or a signed link; the value is never returned, logged or kept, and the answer
 *   says a value exists (the rule of the GA4 Measurement Protocol secrets). A signed link anywhere else in these answers
 *   (a media URL carrying a signature or token) is withheld the same way.
 * - `plain`: the answer is not a list (a string, an object or a flag).
 *
 * Left out, with the reason (see the report): GetConfigValue, an opaque internal setting whose value cannot be shown to be
 * free of keys; GetGeoLocationsFileUrl, whose signed file link the location lookup reads server-side and never returns.
 */
const base = '/CampaignManagement/v13/';
type Options = Partial<
  Pick<MicrosoftReadContract, 'customerWide' | 'accountList' | 'people' | 'withhold' | 'plain' | 'signedLinks'>
>;
const read = (
  name: string,
  route: string,
  fields: string[],
  required: string[],
  result: string,
  options: Options = {},
): MicrosoftReadContract => ({
  name,
  method: 'POST',
  path: base + route,
  fields,
  required,
  result,
  loose: true,
  signedLinks: true,
  ...options,
});
const more = 'ReturnAdditionalFields';
export const microsoftReadContracts2: MicrosoftReadContract[] = [
  // Customer-wide and multi-account.
  read('GetBMCStoresByCustomerId', 'BMCStores/QueryByCustomerId', [more], [], 'BMCStores', {customerWide: true}),
  read(
    'GetAccountMigrationStatuses',
    'AccountMigrationStatuses/Query',
    ['AccountIds', 'MigrationType'],
    ['AccountIds'],
    'MigrationStatuses',
    {accountList: ['AccountIds']},
  ),
  // Keys and signed links: the answer says a value exists.
  read('GetUetTagAuthKey', 'UetTagAuthKey/Query', ['UetTagId'], ['UetTagId'], 'UetTagAuthKey', {
    plain: true,
    withhold: ['UetTagAuthKey'],
  }),
  read('GetFileImportUploadUrl', 'FileImportUploadUrl/Query', [], [], 'FileImportUploadUrl', {
    plain: true,
    withhold: ['FileImportUploadUrl'],
  }),
  read(
    'GetProfileDataFileUrl',
    'ProfileDataFileUrl/Query',
    ['LanguageLocale', 'ProfileType'],
    ['ProfileType'],
    'FileUrl',
    {plain: true, withhold: ['FileUrl']},
  ),
  // Account settings, status and health.
  read(
    'GetAccountProperties',
    'AccountProperties/Query',
    ['AccountPropertyNames'],
    ['AccountPropertyNames'],
    'AccountProperties',
  ),
  read('GetAnnotationOptOut', 'AnnotationOptOut/Query', [], [], 'AnnotationOptOuts', {plain: true}),
  read('GetBSCCountries', 'BSCCountries/Query', [], [], 'CountryCodes'),
  read(
    'GetCampaignSizesByAccountId',
    'CampaignSizes/QueryByAccountId',
    ['AccountId', 'CampaignIds'],
    ['AccountId'],
    'CampaignSizes',
  ),
  read(
    'GetHealthCheck',
    'HealthCheck/Query',
    ['HealthCheckEntities', 'HealthCheckTypes'],
    ['HealthCheckEntities'],
    'HealthCheckResults',
  ),
  read(
    'GetResponsiveAdRecommendationJob',
    'ResponsiveAdRecommendationJob/Query',
    ['JobId'],
    ['JobId'],
    'JobInfo',
    {plain: true},
  ),
  // Imports.
  read(
    'GetImportEntityIdsMapping',
    'ImportEntityIdsMapping/Query',
    ['ImportType', 'SourceEntityIds', 'ImportEntityType', 'SourceParentId'],
    ['ImportType', 'SourceEntityIds', 'ImportEntityType'],
    'EntityIdsMapping',
    {people: true},
  ),
  read(
    'GetImportJobsByIds',
    'ImportJobs/QueryByIds',
    ['ImportJobIds', 'ImportType', more],
    ['ImportType'],
    'ImportJobs',
    {people: true},
  ),
  read(
    'GetImportResults',
    'ImportResults/Query',
    ['ImportType', 'PageInfo', 'ImportJobIds', more],
    ['ImportType'],
    'ImportResults',
    {people: true},
  ),
  // Offline conversion reports.
  read(
    'GetOfflineConversionReportByGoalIds',
    'OfflineConversionReports/QueryByGoalIds',
    ['StartDateUtc', 'EndDateUtc', 'GoalIds', 'UploadChannelFilter'],
    ['StartDateUtc', 'EndDateUtc', 'GoalIds'],
    'OfflineGoalConversionSummaries',
    {people: true},
  ),
  read(
    'GetOfflineConversionReports',
    'OfflineConversionReports/Query',
    ['StartDateUtc', 'EndDateUtc'],
    ['StartDateUtc', 'EndDateUtc'],
    'DailySummaries',
    {people: true},
  ),
  // Clipchamp and media.
  read(
    'GetClipchampTemplates',
    'ClipchampTemplates/Query',
    ['Mock', 'MaxAdsCount', 'TemplateFilter', 'Locale'],
    [],
    'Templates',
  ),
  read('GetSupportedClipchampAudio', 'SupportedClipchampAudio/Query', ['AudioFilter'], [], 'Data', {plain: true}),
  read('GetSupportedFonts', 'SupportedFonts/Query', ['AdSubType'], [], 'Data', {plain: true}),
  read('GetHTML5sByIds', 'HTML5s/QueryByIds', ['HTML5AssetIds'], ['HTML5AssetIds'], 'HTML5Assets'),
  read('GetVideosByIds', 'Videos/QueryByIds', ['VideoIds', 'PageInfo'], ['VideoIds'], 'Videos'),
  // Segments and company lists.
  read(
    'GetLinkedInSegments',
    'LinkedInSegments/QueryByIds',
    ['LinkedInSegmentIds', 'Type'],
    ['Type'],
    'LinkedInSegments',
  ),
  read('GetCompanyListDetails', 'CompanyListDetails/Query', ['CompanyListId'], ['CompanyListId'], 'CompanyListDetails', {
    people: true,
  }),
  read('SearchCompanies', 'Companies/Search', ['CompanyNameFilter', 'LanguageLocale'], ['CompanyNameFilter'], 'Companies', {
    people: true,
  }),
];
