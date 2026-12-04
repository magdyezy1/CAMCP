import type {BulkTable} from './bulk-edits.js';
import {metaBulk, tiktokBulk} from './bulk-edit-tables.js';
import {
  appleBulk,
  criteoBulk,
  dv360Bulk,
  googleBulk,
  linkedinBulk,
  microsoftBulk,
  redditBulk,
  snapchatBulk,
  xBulk,
} from './bulk-edit-tables-platforms.js';

/**
 * The gateways that take "set field F to V on these entities" (r25-bulk-edits) and each one's table. One place, so that the list of what is covered
 * is read in one place and a provider is added by one line and one table. A gateway that is not here has no status or name update AMCP can build:
 * the REPORT of the package gives the reason for each.
 */
export const bulkTables: Readonly<Record<string, BulkTable>> = Object.freeze({
  meta_native_action: metaBulk,
  tiktok_native_action: tiktokBulk,
  google_ads_native_action: googleBulk,
  microsoft_ads_native_action: microsoftBulk,
  x_ads_native_action: xBulk,
  linkedin_native_action: linkedinBulk,
  reddit_native_action: redditBulk,
  snapchat_native_action: snapchatBulk,
  dv360_native_action: dv360Bulk,
  apple_ads_native_action: appleBulk,
  criteo_native_action: criteoBulk,
});
