import {MirrorError} from './errors.js';
import {chooseCandidate, foundAutomatically} from './attached-candidates.js';
import type {ResolveStage} from './provider-adapter.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * The public profile a Snapchat creative runs as (r25-snap-profile; owner 2026-12-01: nobody types what the API proves).
 * Snap's Creatives page (https://developers.snap.com/marketing-api/Ads-API/creatives, read 2026-12-07) lists `profile_properties` as required
 * (`profile_id`, "Attaching a Public Profile to a Creative"), and says the Sharing Policies endpoint lists the profiles an ad account may use. AMCP's login
 * sync stores that read as the account's `profiles` attachments, proof `GET /v1/adaccounts/{ad_account_id}/sharing_policies` (src/snapchat-login.ts).
 * That API is allowlisted by Snap (Public Profile API "Get Started", read 2026-12-07) and AMCP reads it only with AMCP_SNAPCHAT_PROFILE_API on.
 *
 * A creative create that leaves `profile_properties.profile_id` out gets the account's one stored profile; several are a choice of only those; none, or a list
 * read to its end is refused with the reason; a list never read or not finished leaves the request as written. A profile the caller typed is never touched. A stored row only CHOOSES: Snap checks the profile when the creative is written. Edits
 * restate the creative's live `profile_properties` and need none.
 */
const gateway = 'snapchat_native_action',
  origin = 'https://adsapi.snapchat.com',
  createPath = /^\/v1\/adaccounts\/[^/]+\/creatives$/;
// The types the Creatives page names as requiring the profile (SNAP_AD: "profile_properties R"; REMINDER: "Public Profile ID R"). Other types need one only
// for chat features, so a WEB_VIEW or APP_INSTALL creative that names none is left as the caller wrote it (shortcut: the page's other types are unconfirmed).
const requires = ['SNAP_AD', 'REMINDER'];
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const props = (c: unknown): JsonObject => (obj(c) && obj(c.profile_properties) ? c.profile_properties : {});
const has = (c: unknown) => typeof props(c).profile_id === 'string' && !!(props(c).profile_id as string).trim();

const lacks =
  'Snapchat’s sharing policies list no public profile for this ad account (GET /v1/adaccounts/{ad_account_id}/sharing_policies), and a creative runs as one. Share a public profile with the ad account in Snapchat Business Manager, then Sync the login in Connections; or send profile_properties.profile_id yourself.';

export async function resolveSnapchatAttached(
  plan: CompiledRequest,
  stage: ResolveStage,
): Promise<JsonObject | undefined> {
  if (plan.gateway !== gateway || plan.method !== 'POST' || (plan.origin !== undefined && plan.origin !== origin))
    return undefined;
  const body = plan.body;
  if (!plan.accountId || !createPath.test(plan.path) || !obj(body) || !Array.isArray(body.creatives)) return undefined;
  const creatives = body.creatives as unknown[],
    left = (c: unknown) => obj(c) && requires.includes(String(c.type)) && !has(c);
  if (!creatives.some(left)) return undefined;
  const fill = (id: string) =>
    creatives.map(c => (left(c) ? {...(c as JsonObject), profile_properties: {...props(c), profile_id: id}} : c));
  const got = chooseCandidate(
    stage.attached('profiles'),
    () => true,
    {
      code: 'SNAPCHAT_PROFILE_CHOICE_REQUIRED',
      label: 'Snapchat public profile',
      field: 'profile_properties.profile_id',
    },
    c => ({id: c.id, ...(c.name ? {name: c.name} : {})}),
    id => stage.callWith('payload.creatives', fill(id)),
  );
  if (!('candidate' in got)) {
    // A list never read or not finished (every login without Snap's allowlist) proves nothing: the request goes as written and Snap decides (lead, 2026-12-07).
    if (got.state !== 'read') return undefined;
    throw new MirrorError('MISSING_PAYLOAD', lacks, {field: 'profile_properties.profile_id'});
  }
  plan.body = {...body, creatives: fill(got.candidate.id)};
  return {
    profile: {id: got.candidate.id, ...(got.candidate.name ? {name: got.candidate.name} : {})},
    message: foundAutomatically('Snapchat public profile', got.candidate),
  };
}
