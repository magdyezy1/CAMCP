import type {AssetGroup, DiscoveryContext, ProviderLogin, WorkspaceAsset} from './provider-login.js';
import type {Credentials, JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {attachedAsset, attachedId, attachedPageCap, perAccount} from './attached-assets.js';
import {googleAdsCustomers} from './google-version.js';
import {googleAccountDiscovery, googleSelectedAccountRead} from './google-account-discovery.js';
import {googleOAuth} from './google-oauth.js';

/**
 * Google Ads' website login steps (ARC-01 phase B; registered in src/provider-logins.ts). OAuth: Google's steps
 * (src/google-oauth.ts); a first authorization's state also binds the OAuth client, which a renewal compares, and the
 * login keeps the deployment's developer token. Discovery: every account beneath each directly accessible root, each
 * with its manager route (src/google-account-discovery.ts), read through the stage's transport with the stage's login
 * check. Renewal (server/google-reauthorization.ts): the same hierarchy, then the read of each selected account the
 * hierarchy did not verify.
 */
/**
 * The account-scoped kinds (r25-auto-attach, owner 2026-12-01), each a GAQL search of the selected customer
 * (POST /v25/customers/{id}/googleAds:search, sent through that account's manager route): the platform answers for that
 * customer only, which is the proof. Read 2026-12-01 against the pinned v25 discovery document
 * (.mirror/VENDOR/google-ads-v25.json) and developers.google.com/google-ads/api/fields/v25/data_link.
 * - conversion_actions: conversion_action (id, name, status). Includes actions a manager owns and shares to the account.
 * - merchant_center_links: product_link of type MERCHANT_CENTER (merchant_center.merchant_center_id). Invitations are
 *   separate resources (product_link_invitation) and are not attached until accepted.
 * - ga4_links: the GA4 properties named by the account's own GA4-imported conversion actions
 *   (conversion_action.google_analytics_4_settings.property_id). v25 has no product_link type or account_link type for
 *   GA4 (ProductLink.type: DATA_PARTNER, GOOGLE_ADS, HOTEL_CENTER, MERCHANT_CENTER, ADVERTISING_PARTNER; AccountLink.type:
 *   THIRD_PARTY_APP_ANALYTICS), so a GA4 link with no imported conversion is an API limit.
 * - youtube_channel_links: the channels that host the account's enabled YouTube video links
 *   (data_link of type VIDEO, youtube_video.channel_id). v25 has no resource that lists channels linked in the UI
 *   without a video link: an API limit.
 */
const googleKinds: Record<string, {query: string; read: (row: JsonObject) => JsonObject | undefined; scoped?: true}> = {
  conversion_actions: {
    query: 'SELECT conversion_action.id, conversion_action.name, conversion_action.status FROM conversion_action',
    read: r => (r.conversionAction ? {...r.conversionAction} : undefined),
  },
  merchant_center_links: {
    query:
      "SELECT product_link.product_link_id, product_link.type, product_link.merchant_center.merchant_center_id FROM product_link WHERE product_link.type = 'MERCHANT_CENTER'",
    read: r => {
      const id = r.productLink?.merchantCenter?.merchantCenterId;
      return id === undefined ? undefined : {id, name: 'Merchant Center ' + id};
    },
    scoped: true,
  },
  ga4_links: {
    query:
      "SELECT conversion_action.id, conversion_action.google_analytics_4_settings.property_id, conversion_action.google_analytics_4_settings.property_name FROM conversion_action WHERE conversion_action.type IN ('GOOGLE_ANALYTICS_4_CUSTOM', 'GOOGLE_ANALYTICS_4_PURCHASE', 'GOOGLE_ANALYTICS_4_GENERATE_LEAD', 'GOOGLE_ANALYTICS_4_QUALIFY_LEAD', 'GOOGLE_ANALYTICS_4_CLOSE_CONVERT_LEAD')",
    read: r => {
      const s = r.conversionAction?.googleAnalytics4Settings;
      return s?.propertyId === undefined
        ? undefined
        : {id: s.propertyId, name: s.propertyName || 'GA4 property ' + s.propertyId};
    },
    scoped: true,
  },
  youtube_channel_links: {
    query:
      "SELECT data_link.data_link_id, data_link.type, data_link.status, data_link.youtube_video.channel_id FROM data_link WHERE data_link.type = 'VIDEO' AND data_link.status = 'ENABLED'",
    read: r => {
      const id = r.dataLink?.youtubeVideo?.channelId;
      return id === undefined ? undefined : {id, name: 'YouTube channel ' + id};
    },
    scoped: true,
  },
};

async function googleAdsDiscovery(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  if (kind === 'ad_accounts') return googleAccountDiscovery(c.transport, c.connection, c.credentials, c.check);
  const spec = googleKinds[kind];
  if (!spec) throw new MirrorError('ASSET_KIND_INVALID', 'This asset type is not available for the platform.');
  return perAccount(c, 'google', kind, async account => {
    const proof =
      'POST ' + googleAdsCustomers + '{customer}/googleAds:search ' + spec.query.replace(/^SELECT .* FROM /, 'FROM ');
    const found = new Map<string, WorkspaceAsset>();
    let token: string | undefined;
    for (let page = 0; ; page++) {
      if (page >= attachedPageCap)
        throw new MirrorError('ASSET_SYNC_LIMIT', 'Asset sync reached its page limit before completing.', {}, 409);
      // The selected customer is the plan's account: the adapter sends it through the manager route its sync recorded.
      const data = (await c.read({
        ...c.plan(googleAdsCustomers + account + '/googleAds:search', {}, 'POST', {
          query: spec.query,
          ...(token ? {pageToken: token} : {}),
        }),
        accountId: account,
      })) as JsonObject;
      const rows = data.results ?? [];
      if (!Array.isArray(rows) || rows.some(r => !r || typeof r !== 'object' || Array.isArray(r)))
        throw new MirrorError('ASSET_RESPONSE_INVALID', 'Google returned an invalid asset list.', {}, 502);
      for (const r of rows) {
        const row = spec.read(r);
        if (row) {
          const asset = attachedAsset(c, {...row, id: attachedId(row.id, kind)}, kind, account, proof, spec.scoped);
          found.set(asset.id, asset);
        }
      }
      if (!data.nextPageToken) return [...found.values()];
      if (typeof data.nextPageToken !== 'string' || data.nextPageToken === token)
        throw new MirrorError('PAGINATION_LOOP', 'Google repeated a page token.', {}, 502);
      token = data.nextPageToken;
    }
  });
}

export const googleAdsLogin: ProviderLogin = Object.freeze({
  gateway: 'google_ads_native_action',
  oauth: Object.freeze({
    ...googleOAuth,
    bindsClient: true,
    // A website login reaches each account through the manager route its discovery recorded (accountLoginCustomers);
    // the deployment-wide AMCP_GOOGLE_LOGIN_CUSTOMER_ID is no longer copied into every user's login (CON-05).
    credentials(credentials: Credentials, {env}: {env: NodeJS.ProcessEnv}) {
      credentials.developerToken = env.AMCP_GOOGLE_DEVELOPER_TOKEN;
    },
  } as const),
  discovery: Object.freeze({kind: googleAdsDiscovery}),
  renewal: Object.freeze({accounts: googleAccountDiscovery, selectedAccountRead: googleSelectedAccountRead}),
  // The manager route of each selected account its hierarchy recorded (accountLoginCustomers); an account its
  // discovery reached without one keeps none.
  routes: (assets: readonly WorkspaceAsset[], accounts: readonly string[]) =>
    Object.fromEntries(
      assets.filter(a => accounts.includes(a.id) && a.loginCustomerId).map(a => [a.id, a.loginCustomerId!]),
    ),
});
