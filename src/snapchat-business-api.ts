import type {CompiledRequest} from './types.js';

/**
 * Snapchat's Public Profile API host (r25-snapchat-profiles, owner 2026-12-01). Snap serves public profiles and the
 * per-ad-account sharing policies from businessapi.snapchat.com, not from the Ads API host AMCP reads and writes
 * (Profiles and Profile Asset Management pages, read by the lead 2026-12-01). Snap allowlists an OAuth app by its client
 * ID for that API, and a scope Snap has not allowlisted can break the whole login, so every use is behind the
 * AMCP_SNAPCHAT_PROFILE_API setting. A leaf: the transport's route check, the OAuth scope step and the discovery step use it.
 */
export const snapchatBusinessOrigin = 'https://businessapi.snapchat.com';
const adsOrigin = 'https://adsapi.snapchat.com';
/** The scope the Public Profile API needs, beside snapchat-marketing-api. */
export const snapchatProfileScope = 'snapchat-profile-api';

/** Only the exact text `true` turns the Public Profile API on. */
export const snapchatProfileApi = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.AMCP_SNAPCHAT_PROFILE_API === 'true';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** The three documented reads AMCP makes on the business host; everything else there is refused. */
const businessRoutes = [
  new RegExp('^/v1/organizations/' + uuid + '/public_profiles$', 'i'),
  new RegExp('^/v1/adaccounts/' + uuid + '/sharing_policies$', 'i'),
  new RegExp('^/v1/public_profiles/' + uuid + '$', 'i'),
];

/**
 * The transport's route check for Snapchat (WireProfile.route): the Ads API host is as before; the business host takes only
 * a read-only GET with no body on exactly one of the three routes; no other origin is Snapchat's.
 */
export function snapchatRoute(plan: CompiledRequest, origin: string): boolean {
  if (origin === adsOrigin) return true;
  // Defense in depth (lead review R1): with the setting off the business host is unreachable, whoever names it.
  return (
    origin === snapchatBusinessOrigin &&
    snapchatProfileApi(process.env) &&
    plan.method === 'GET' &&
    plan.readOnly === true &&
    (plan.body === undefined || plan.body === null) &&
    businessRoutes.some(r => r.test(plan.path))
  );
}
