import type {AssetGroup, DiscoveryContext, OAuthContext, ProviderLogin, WorkspaceAsset} from './provider-login.js';
import type {Credentials, JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {attachedAsset, attachedPageCap, perAccount} from './attached-assets.js';
import {requestAppleAccessToken} from './apple-auth.js';

/**
 * Apple Ads' website login steps (ARC-01 phase B; registered in src/provider-logins.ts). OAuth: a server-owned API
 * connection with the client credentials grant, in place of a browser authorization: the deployment's signing key
 * stands in for a client secret, and its scope is Apple's own. Discovery: the ad accounts the API user's ACLs name,
 * each with its roles and organization.
 */
/**
 * apps (r25-auto-attach, owner 2026-12-01): GET /v1/search/apps?returnOwnedApps=true under the selected account's
 * X-AP-Context (adAccountId=...), the same read and parameters src/apple-native.ts pins (route apps_search: query,
 * returnOwnedApps, limit, offset). The apps the account's organization owns, answered for that context only.
 * UNVERIFIED: developer.apple.com/documentation/apple_ads/search-for-ios-apps rendered no body when read 2026-12-01
 * (JavaScript page), so the response fields adamId and appName and the offset paging are taken from the pinned adapter
 * and Apple's published shape; a row without a numeric adamId is refused. Apple's other account records (campaign
 * groups' apps, product pages) are per campaign, not attachments. Apple documents no pixel, catalog or conversion read.
 */
const appleAppsPage = 100;
async function appleApps(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  return perAccount(c, 'apple', kind, async account => {
    const found = new Map<string, WorkspaceAsset>();
    for (let page = 0; ; page++) {
      if (page >= attachedPageCap)
        throw new MirrorError('ASSET_SYNC_LIMIT', 'Asset sync reached its page limit before completing.', {}, 409);
      const data = (await c.read({
        ...c.plan('/v1/search/apps', {returnOwnedApps: 'true', limit: appleAppsPage, offset: page * appleAppsPage}),
        origin: 'https://api.ads.apple.com',
        accountId: account,
      })) as JsonObject;
      const rows = data.data;
      if (!Array.isArray(rows) || rows.some(r => !r || typeof r !== 'object' || Array.isArray(r)))
        throw new MirrorError('ASSET_RESPONSE_INVALID', 'Apple Ads returned an invalid app list.', {}, 502);
      for (const r of rows) {
        if (!/^\d{1,20}$/.test(String(r.adamId)))
          throw new MirrorError('ASSET_ID_INVALID', 'Apple Ads returned an invalid app identifier.', {}, 502);
        const asset = attachedAsset(
          c,
          {id: String(r.adamId), name: r.appName},
          kind,
          account,
          'GET /v1/search/apps?returnOwnedApps=true',
          true,
        );
        found.set(asset.id, asset);
      }
      if (rows.length < appleAppsPage) return [...found.values()];
    }
  });
}

async function appleDiscovery(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  if (kind === 'apps') return appleApps(kind, c);
  if (kind !== 'ad_accounts')
    throw new MirrorError('ASSET_KIND_INVALID', 'This asset type is not available for the platform.');
  const rows = await c.pages('/v1/acls', {}, d => d.result?.acls, 'https://api.ads.apple.com');
  return rows.map(row => {
    const account = row.adAccount,
      id = account?.id;
    if (
      (typeof id !== 'string' && typeof id !== 'number') ||
      !/^\d+$/.test(String(id)) ||
      !Array.isArray(row.roles) ||
      row.roles.some((role: unknown) => typeof role !== 'string')
    )
      throw new MirrorError('ASSET_ID_INVALID', 'Apple Ads returned an invalid ad-account ACL.', {}, 502);
    return c.asset(
      {id, name: account.name, status: row.roles.join(', ')},
      kind,
      account.orgId === undefined ? undefined : String(account.orgId),
    );
  });
}

/** The server-side connection: Apple's access token for the deployment's client, signed with its key. */
async function appleConnect(
  c: OAuthContext & {readonly configured: boolean; readonly scopes: readonly string[]; readonly fetcher: typeof fetch},
): Promise<{credentials: Credentials; label: string; scopes: string[]}> {
  if (!c.configured)
    throw new MirrorError(
      'PROVIDER_SETUP_REQUIRED',
      'Configure Apple Ads API credentials in Railway before connecting.',
      {},
      409,
    );
  const credentials = await requestAppleAccessToken(
    {
      clientId: c.clientId,
      clientSecret: c.clientSecret,
      appleTeamId: c.env.AMCP_APPLE_TEAM_ID,
      appleKeyId: c.env.AMCP_APPLE_KEY_ID,
      applePrivateKey: c.env.AMCP_APPLE_PRIVATE_KEY,
    },
    c.fetcher,
  );
  return {credentials, label: 'Apple Ads API login', scopes: [...c.scopes]};
}

export const appleLogin: ProviderLogin = Object.freeze({
  gateway: 'apple_ads_native_action',
  oauth: Object.freeze({
    authorize: '',
    token: 'https://appleid.apple.com/auth/oauth2/token',
    serviceKey: (env: NodeJS.ProcessEnv) =>
      !!(env.AMCP_APPLE_TEAM_ID && env.AMCP_APPLE_KEY_ID && env.AMCP_APPLE_PRIVATE_KEY),
    fixedScopes: true,
    connect: appleConnect,
  } as const),
  discovery: Object.freeze({kind: appleDiscovery}),
});
