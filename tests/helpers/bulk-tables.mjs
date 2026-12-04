import {providerHooks} from '../../dist/src/provider-hooks.js';

/** The table each gateway registers for "set field F to V on these entities" (its adapter's `writes.bulk`, r25-bulk-edits). */
export const bulkGateways = [
  'meta_native_action',
  'tiktok_native_action',
  'google_ads_native_action',
  'microsoft_ads_native_action',
  'x_ads_native_action',
  'linkedin_native_action',
  'reddit_native_action',
  'snapchat_native_action',
  'dv360_native_action',
  'apple_ads_native_action',
  'criteo_native_action',
];
export const bulkTables = Object.fromEntries(bulkGateways.map(g => [g, providerHooks(g)?.writes?.bulk]));
