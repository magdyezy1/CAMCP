import type {EnumRule} from './enum-checks.js';

/**
 * LinkedIn's documented value lists for ad campaign writes (r25-enum-checks, read 2026-12-04, Create and Manage Campaigns,
 * https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaigns): type (4 values),
 * costType (3) and status (8) are closed in the page's schema and search tables and refuse. objectiveType (7 values in the schema) is spelled
 * several other ways in the page's own sections (WEBSITE_TRAFFIC, WEBSITE_VISIT, JOB_APPLICANT, singular forms), so it is advisory.
 * A create carries the fields on the body; an update is a patch, so `patch.$set.<field>` is read too.
 */
const create = /^\/rest\/adAccounts\/[^/]+\/adCampaigns$/,
  update = /^\/rest\/adAccounts\/[^/]+\/adCampaigns\/[^/]+$/;
const source = 'LinkedIn Marketing API, Create and Manage Campaigns (src/linkedin-enums.ts)';
const rules = (field: string, values: readonly string[], authority: EnumRule['authority']): EnumRule[] =>
  [field, 'patch.$set.' + field].map(f => ({
    methods: ['POST'],
    paths: [create, update],
    field: f,
    values,
    authority,
    source,
  }));

export const linkedinEnumRules: readonly EnumRule[] = Object.freeze([
  ...rules('type', ['TEXT_AD', 'SPONSORED_UPDATES', 'SPONSORED_INMAILS', 'DYNAMIC'], 'authoritative'),
  ...rules('costType', ['CPM', 'CPC', 'CPV'], 'authoritative'),
  ...rules(
    'status',
    ['ACTIVE', 'PAUSED', 'ARCHIVED', 'COMPLETED', 'CANCELED', 'DRAFT', 'PENDING_DELETION', 'REMOVED'],
    'authoritative',
  ),
  ...rules(
    'objectiveType',
    [
      'BRAND_AWARENESS',
      'ENGAGEMENT',
      'JOB_APPLICANTS',
      'LEAD_GENERATION',
      'WEBSITE_CONVERSIONS',
      'WEBSITE_VISITS',
      'VIDEO_VIEWS',
    ],
    'advisory',
  ),
]);
