import type {
  AssetGroup,
  DiscoveryContext,
  OAuthContext,
  OAuthExchange,
  ProviderLogin,
  WorkspaceAsset,
} from './provider-login.js';
import type {JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {attachedAsset, fundingInstrumentAsset, perAccount} from './attached-assets.js';
import {signOAuth1} from './oauth1-authorization.js';

/**
 * X Ads' website login steps (ARC-01 phase B; registered in src/provider-logins.ts). OAuth: X authorizes with OAuth
 * 1.0a, in place of an authorization code: a request token for the access type the deployment allows, whose callback
 * carries the stage's state, and its access token for the returned verifier. Discovery: the login's ad accounts, and
 * the promotable users, website tags or app lists of the selected accounts.
 */
async function xDiscovery(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  if (kind === 'ad_accounts')
    return (await c.pages('/12/accounts', {count: 200}, d => d.data)).map(r => c.asset(r, kind));
  const edge =
    kind === 'profiles'
      ? 'promotable_users'
      : kind === 'pixels'
        ? 'website_tags'
        : kind === 'funding_instruments'
          ? 'funding_instruments'
          : 'app_lists';
  // One account that refuses is that account's diagnostic; the others keep their assets (r25-auto-attach, S7).
  return perAccount(c, 'x', kind, async id => {
    const rows = await c.pages('/12/accounts/' + encodeURIComponent(id) + '/' + edge, {count: 200}, d => d.data),
      proof = 'GET /12/accounts/{account_id}/' + edge;
    // r25-auto-xrg: a funding instrument is billing data. Only its ID, type, currency and whether it can fund are kept: X's `able_to_fund`, the row not
    // deleted or cancelled and its `end_time` not past. Its description (card text), credit limit and amounts are never read into the attachment.
    if (kind === 'funding_instruments')
      return rows
        .filter(r => r.deleted !== true)
        .map(r =>
          fundingInstrumentAsset(
            c,
            {
              id: r.id,
              type: r.type,
              currency: r.currency,
              fundable: r.able_to_fund === true && r.cancelled !== true,
              endTime: r.end_time,
            },
            id,
            proof,
          ),
        );
    // Account-scoped by its path (r25-auto-attach, owner 2026-12-01): /12/accounts/{account_id}/{edge} answers for that
    // account only. Its proof is recorded; no conversion-event read is documented for an account (an API limit).
    return rows.map(r =>
      attachedAsset(
        c,
        {...r, id: r.id ?? r.user_id, name: r.name ?? r.screen_name},
        kind,
        id,
        proof,
        false,
        kind === 'profiles' ? xUserFacts(r) : undefined,
      ),
    );
  });
}
/**
 * What a promotable user's row says that the writes read (r25-auto-xrg): `user_id`, the numeric X user ID a catalog's `user_id` is (the asset's own ID is the row's `id`,
 * which is another thing), and its type (a catalog belongs to a FULL one). The catalog family reads the same two fields of this list (src/x-catalogs.ts), and
 * its `user_id` must be a numeric ID (`xSnowflake`). A deleted user, or one with no such ID, keeps no fact and is never a candidate.
 */
function xUserFacts(row: JsonObject): Record<string, string> | undefined {
  const user = typeof row.user_id === 'number' && Number.isSafeInteger(row.user_id) ? String(row.user_id) : row.user_id,
    type = row.promotable_user_type;
  if (row.deleted === true || typeof user !== 'string' || !/^[1-9][0-9]{0,24}$/.test(user)) return undefined;
  return {
    user_id: user,
    ...(typeof type === 'string' && /^[A-Z][A-Z_]{0,31}$/.test(type) ? {promotable_user_type: type} : {}),
  };
}

const xAccessToken = 'https://api.x.com/oauth/access_token';
/** The temporary credential, for the access type the deployment allows, whose callback carries the stage's state. */
async function xRequestToken(c: OAuthContext & {readonly state: string}) {
  const requestedAccessType = c.allowWrites ? 'write' : 'read';
  const requestUrl = new URL('https://api.x.com/oauth/request_token');
  requestUrl.searchParams.set('x_auth_access_type', requestedAccessType);
  const callback = c.redirectUri + '?state=' + c.state;
  const auth = signOAuth1('POST', requestUrl, c.clientId!, c.clientSecret!, '', '', {oauth_callback: callback});
  const result = await c.readResponse(
    await c.send(requestUrl, {method: 'POST', headers: {Authorization: auth}}),
    'form',
  );
  if (
    result.oauth_callback_confirmed !== 'true' ||
    typeof result.oauth_token !== 'string' ||
    typeof result.oauth_token_secret !== 'string'
  )
    throw new MirrorError('OAUTH_RESPONSE_INVALID', 'X did not confirm the callback.', {}, 502);
  return {
    data: {requestedAccessType, requestToken: result.oauth_token, requestSecret: result.oauth_token_secret},
    parameters: {oauth_token: result.oauth_token},
  };
}
/** The access token for the verifier X returned with the request token the state keeps. */
async function xExchange(
  c: OAuthContext & {
    readonly stored: JsonObject;
    readonly query: Readonly<Record<string, string>>;
    assertActive(): void;
    label(name?: string): string;
  },
): Promise<OAuthExchange> {
  const {stored, query} = c;
  if (query.oauth_token !== stored.requestToken || !query.oauth_verifier)
    throw new MirrorError('OAUTH_TOKEN_MISMATCH', 'X returned a mismatched authorization token.', {}, 400);
  // X binds access to the original request token. Never replace that token or
  // request a new access type during exchange when deployment settings change.
  const url = new URL(xAccessToken),
    authorization = signOAuth1('POST', url, c.clientId!, c.clientSecret!, stored.requestToken, stored.requestSecret, {
      oauth_verifier: query.oauth_verifier,
    });
  const result = await c.readResponse(
    await c.send(url, {method: 'POST', headers: {Authorization: authorization}}),
    'form',
  );
  c.assertActive();
  if (typeof result.oauth_token !== 'string' || typeof result.oauth_token_secret !== 'string')
    throw new MirrorError('OAUTH_RESPONSE_INVALID', 'X did not return usable user credentials.', {}, 502);
  const screenName =
    typeof result.screen_name === 'string' && /^[A-Za-z0-9_]{1,50}$/.test(result.screen_name)
      ? '@' + result.screen_name
      : undefined;
  return {
    credentials: {
      consumerKey: c.clientId,
      consumerSecret: c.clientSecret,
      accessToken: result.oauth_token,
      tokenSecret: result.oauth_token_secret,
    },
    label: c.label(screenName),
    scopes: [],
    providerId: typeof result.user_id === 'string' && /^[0-9]{1,32}$/.test(result.user_id) ? result.user_id : undefined,
    ...(screenName ? {displayName: screenName} : {}),
    // OAuth 1.0a states no granted access level; AMCP records the access type it asked for (CON-03).
    grants: {
      source: 'requested_access_type',
      known: false,
      requested_access_type: stored.requestedAccessType === 'write' ? 'write' : 'read',
      checked_at: Date.now(),
    },
  };
}

export const xLogin: ProviderLogin = Object.freeze({
  gateway: 'x_ads_native_action',
  oauth: Object.freeze({
    authorize: 'https://api.x.com/oauth/authorize',
    token: xAccessToken,
    begin: xRequestToken,
    complete: xExchange,
  }),
  discovery: Object.freeze({kind: xDiscovery}),
});
