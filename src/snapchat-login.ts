import type {AssetGroup, DiscoveryContext, ProviderLogin, WorkspaceAsset} from './provider-login.js';
import type {JsonObject} from './types.js';
import {attachedAsset, perAccount} from './attached-assets.js';

/**
 * Snapchat's website login steps (ARC-01 phase B; registered in src/provider-logins.ts). Discovery: the organizations
 * the login reaches, and each one's ad accounts, public profiles, pixels, apps or catalogs. Its authorization is
 * OAuth 2.0 with the authorization code at Snap's own endpoints, without a step of its own.
 */
/**
 * The ad account's own reads (r25-auto-attach, S10): this repository's registry lists GET /v1/adaccounts/{ad_account_id}/pixels
 * (its answer, `pixels[].pixel`, is the one AMCP's measurement ledger reads), /mobile_apps and /lead_generation_forms, each
 * answering for that ad account only, so each row is attached to it with that read as proof. The answers of the last two follow
 * Snap's `<list>[].<item>` envelope (UNVERIFIED: no page text was read for them).
 */
const accountEdges: Record<string, {edge: string; item: string}> = {
  pixels: {edge: 'pixels', item: 'pixel'},
  mobile_apps: {edge: 'mobile_apps', item: 'mobile_app'},
  lead_forms: {edge: 'lead_generation_forms', item: 'lead_generation_form'},
};
async function snapchatDiscovery(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  const own = accountEdges[kind];
  // A tab sync of pixels and apps still lists the organization's inventory; the run attaches per ad account.
  if (own && (c.attach || kind === 'lead_forms'))
    return perAccount(c, 'snapchat', kind, async id => {
      const rows = await c.pages('/v1/adaccounts/' + encodeURIComponent(id) + '/' + own.edge, {}, d =>
        d[own.edge].map((r: JsonObject) => r[own.item]),
      );
      return rows.map(r => attachedAsset(c, r, kind, id, 'GET /v1/adaccounts/{ad_account_id}/' + own.edge));
    });
  const assets: WorkspaceAsset[] = [];
  const organizations = await c.pages('/v1/me/organizations', {}, d =>
    d.organizations.map((r: JsonObject) => r.organization),
  );
  for (const org of organizations) {
    const edge = kind === 'ad_accounts' ? 'adaccounts' : kind === 'profiles' ? 'public_profiles' : kind;
    const rows = await c.pages('/v1/organizations/' + encodeURIComponent(String(org.id)) + '/' + edge, {}, d =>
      d[edge].map(
        (r: JsonObject) =>
          r[
            edge === 'adaccounts'
              ? 'adaccount'
              : edge === 'public_profiles'
                ? 'public_profile'
                : edge === 'mobile_apps'
                  ? 'mobile_app'
                  : edge.replace(/s$/, '')
          ],
      ),
    );
    assets.push(...rows.map(r => c.asset(r, kind, String(org.id))));
  }
  return assets;
}

export const snapchatLogin: ProviderLogin = Object.freeze({
  gateway: 'snapchat_native_action',
  oauth: Object.freeze({
    authorize: 'https://accounts.snapchat.com/login/oauth2/authorize',
    token: 'https://accounts.snapchat.com/login/oauth2/access_token',
  }),
  discovery: Object.freeze({kind: snapchatDiscovery}),
});
