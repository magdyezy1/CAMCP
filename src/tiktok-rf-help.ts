/**
 * Help for TikTok's Reach & Frequency inventory estimate (GET /v1.3/rf/inventory/estimate/, captured action tiktok_rf_inventory_estimate), written from
 * TikTok's own answers to the owner's live calls of 2026-12-07 (r25-g58-live-fixes). TikTok's developer page for the route
 * (https://business-api.tiktok.com/portal/docs, a script-rendered portal) could not be read as text on 2026-12-07, so these lines are what TikTok answered,
 * not a quotation of its page, and nothing here is checked locally: AMCP sends the request as given and TikTok decides. The captured catalog is unchanged;
 * its required list shows `location_ids` at the top level, which TikTok's own answer contradicts.
 */
export const tiktokRfInventoryNotes: readonly string[] = Object.freeze([
  'Live answer of TikTok, 2026-12-07: location_ids goes inside audience_info (TikTok said "audience_info: location_ids: Missing data for required field"), although the captured required list shows it at the top level.',
  'Live answer of TikTok, 2026-12-07: objective_type takes RF_REACH, RF_VIDEO_VIEW, RF_ENGAGEMENT, RF_TRAFFIC or RF_APP_INSTALL, not REACH.',
  'Live answer of TikTok, 2026-12-07: schedule_start_time must be later than today. Times are UTC: send the region-local 00:00:00 and 23:59:59 of the first and last day, converted to UTC.',
]);
