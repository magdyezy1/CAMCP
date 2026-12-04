import type {Action, JsonObject} from './types.js';

/**
 * The attribution-window read of TikTok's Upgraded Smart+ (r25-smartplus-app-rest). The captured catalog lacks it, so it is added the way Meta's
 * account activity read was (CatalogHooks.supplemental, and CatalogListing.extra for a search of LIST_ACTIONS): one read-only action, never a write.
 * Source: content_slug get-available-attribution-windows-and-event-count-by-different-settings, v1.3, read 2026-12-03 and again 2026-12-04
 * (saved under .runtime/wave5-claude/impl/vendor-docs/tiktok, not committed): GET /open_api/v1.3/tool/attribution_window/, with advertiser_id,
 * objective_type, promotion_type and optimization_goal required, and data.valid_attribution_windows[], valid_attribution_event_counts[],
 * default_attribution_settings and default_attribution_event_counts.
 */
const gateway = 'tiktok_native_action',
  name = 'tiktok_attribution_window_get',
  path = '/v1.3/tool/attribution_window/';
export const tiktokAttributionWindowPath = path;
const fields = [
  'advertiser_id',
  'objective_type',
  'app_promotion_type',
  'campaign_type',
  'promotion_type',
  'promotion_target_type',
  'optimization_goal',
  'optimization_event',
  'app_id',
  'self_attribution_enabled',
];
export const tiktokAttributionWindowActions: Action[] = [
  {
    gateway,
    name,
    canonical_name: name,
    aliases: [],
    method: 'GET',
    path,
    read_only: true,
    destructive: false,
    required: ['advertiser_id', 'objective_type', 'promotion_type', 'optimization_goal'],
    path_parameters: [],
    evidence: 'VENDOR_DOCUMENTED_NOT_AMCP_VERIFIED',
    raw: {
      name,
      canonical_action: name,
      method: 'GET',
      path,
      category: 'Tools',
      read_only: true,
      destructive: false,
      access_management: false,
      path_parameters: [],
      required_parameters: ['advertiser_id', 'objective_type', 'promotion_type', 'optimization_goal'],
      native_fields: fields,
      description:
        'The click, engaged view and view attribution windows and the event counts that an Upgraded Smart+ ad group of these settings may use, with their defaults. Put the campaign and ad group settings in query.',
      source:
        'https://business-api.tiktok.com/portal/docs/get-available-attribution-windows-and-event-count-by-different-settings/v1.3',
    },
  },
];

export interface AttributionWindow {
  click_attribution_window: string;
  view_attribution_window: string;
  engaged_view_attribution_window?: string;
}
/** The valid combinations of TikTok's answer (`data`); rows that are not text triples are dropped. */
export function tiktokValidWindows(data: unknown): AttributionWindow[] {
  const list =
    data && typeof data === 'object' && Array.isArray((data as JsonObject).valid_attribution_windows)
      ? ((data as JsonObject).valid_attribution_windows as unknown[])
      : [];
  return list.flatMap(r => {
    const o = r as JsonObject;
    if (!o || typeof o !== 'object' || typeof o.click_attribution_window !== 'string') return [];
    if (typeof o.view_attribution_window !== 'string') return [];
    return [
      {
        click_attribution_window: o.click_attribution_window,
        view_attribution_window: o.view_attribution_window,
        ...(typeof o.engaged_view_attribution_window === 'string'
          ? {engaged_view_attribution_window: o.engaged_view_attribution_window}
          : {}),
      },
    ];
  });
}
