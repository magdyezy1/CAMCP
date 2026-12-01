import type {AssetGroup, DiscoveryContext, OAuthTokenRequest, ProviderLogin, WorkspaceAsset} from './provider-login.js';
import type {Credentials, JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {attachedAsset, attachedId, perAccount} from './attached-assets.js';
import {microsoftCustomerOrigin, microsoftGateway, microsoftOrigin, microsoftScope} from './microsoft-native.js';

/**
 * Microsoft Advertising's website login steps (ARC-01 phase B; registered in src/provider-logins.ts). OAuth: the
 * Microsoft identity platform's endpoints; the platform needs the deployment's developer token, its token request asks
 * for the Advertising scope with offline access, and its login must be renewable, with a lifetime. Discovery: the
 * authenticated user, whose name names the login (CON-05), and the accounts it can reach, 100 per page in ID order,
 * each with its parent customer; the two Customer Management reads are the only Microsoft requests sent without a
 * selected account (its wire profile's headers, src/microsoft-adapter.ts).
 */
/**
 * The account-scoped kinds (r25-auto-attach, owner 2026-12-01), Campaign Management v13 REST reads sent with the selected
 * account's CustomerAccountId and its parent CustomerId (the wire profile's headers). Read 2026-12-01 at
 * learn.microsoft.com/en-us/advertising/campaign-management-service/ getuettagsbyids and getconversiongoalsbyids
 * (bingads-13).
 * - uet_tags: POST UetTags/QueryByIds with TagIds null returns "all UET tags that are available for the customer", so
 *   the read alone is customer-wide. A tag is attached to the account only when the tag's CustomerShare.
 *   CustomerAccountShares (requested with ReturnAdditionalFields CustomerShare) names that account's AccountId.
 *   UNVERIFIED: whether the owning account is itself listed in CustomerAccountShares; if it is not, a tag is attached to
 *   the accounts it is shared with and the owner's own attachment is missing (the safe direction).
 * - conversion_goals: POST ConversionGoals/QueryByIds with ConversionGoalIds null returns "all conversion goals of the
 *   specified types for the account". Account-scoped by the CustomerAccountId header. ConversionGoalTypes is the
 *   space-delimited flag list of the page's SOAP example; the type names are UNVERIFIED beyond that example.
 * - merchant_center_stores is NOT read: GetBMCStoresByCustomerId is customer-scoped and "includes global stores"
 *   (same site, bingads-13/getbmcstoresbycustomerid), so no read says a store belongs to one account: an API limit.
 */
const microsoftCampaignKinds = {
  uet_tags: {
    path: '/CampaignManagement/v13/UetTags/QueryByIds',
    body: {TagIds: null, ReturnAdditionalFields: 'CustomerShare'},
    rows: 'UetTags',
  },
  conversion_goals: {
    path: '/CampaignManagement/v13/ConversionGoals/QueryByIds',
    body: {
      ConversionGoalIds: null,
      ConversionGoalTypes:
        'Url Duration PagesViewedPerVisit Event AppInstall OfflineConversion InStoreTransaction AppDownload',
    },
    rows: 'ConversionGoals',
  },
} as const;

async function microsoftAccountKind(kind: keyof typeof microsoftCampaignKinds, c: DiscoveryContext) {
  const spec = microsoftCampaignKinds[kind];
  return perAccount(c, 'microsoft', kind, async account => {
    const {data} = await c.request({
      ...c.plan(spec.path, {}, 'POST', spec.body),
      action: 'AMCP_MICROSOFT_DISCOVERY',
      origin: microsoftOrigin,
      accountId: account,
    });
    const d = data as JsonObject;
    if (d.PartialErrors?.length || d.Errors?.length || d.OperationErrors?.length)
      throw new MirrorError('ASSET_RESPONSE_INVALID', 'Microsoft asset discovery failed.', {}, 502);
    const rows = d[spec.rows];
    if (!Array.isArray(rows))
      throw new MirrorError('ASSET_RESPONSE_INVALID', 'Microsoft did not return ' + spec.rows + '.', {}, 502);
    const proof = 'POST ' + spec.path;
    const out: WorkspaceAsset[] = [];
    // Items of the array may be returned as null (the page's own note).
    for (const r of rows.filter(r => r && typeof r === 'object')) {
      const id = attachedId(r.Id, kind);
      if (kind === 'uet_tags') {
        const shares = r.CustomerShare?.CustomerAccountShares;
        if (!Array.isArray(shares) || !shares.some((s: JsonObject) => String(s?.AccountId) === account)) continue;
        out.push(attachedAsset(c, {id, name: r.Name, status: r.TrackingStatus}, kind, account, proof, true));
      } else out.push(attachedAsset(c, {id, name: r.Name, status: r.Status}, kind, account, proof));
    }
    return out;
  });
}

async function microsoftDiscovery(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  if (kind === 'uet_tags' || kind === 'conversion_goals') return microsoftAccountKind(kind, c);
  if (kind !== 'ad_accounts')
    throw new MirrorError('ASSET_KIND_INVALID', 'This asset type is not available for the platform.');
  const assets: WorkspaceAsset[] = [];
  const read = async (path: string, body: JsonObject) => {
    const plan = {
      ...c.plan(path, {}, 'POST', body),
      action: 'AMCP_MICROSOFT_DISCOVERY',
      origin: microsoftCustomerOrigin,
    };
    const {data} = await c.request(plan);
    const d = data as JsonObject;
    if (d.Errors?.length || d.OperationErrors?.length)
      throw new MirrorError('ASSET_RESPONSE_INVALID', 'Microsoft account discovery failed.', {}, 502);
    return d;
  };
  const user = (await read('/CustomerManagement/v13/User/Query', {UserId: null})).User;
  if (typeof user?.Id !== 'string' || !/^[1-9][0-9]*$/.test(user.Id))
    throw new MirrorError('ASSET_RESPONSE_INVALID', 'Microsoft did not return an authenticated user ID.', {}, 502);
  c.found.identity = user.Id;
  // The authenticated user's own name names the login (CON-05); the website bounds and checks it.
  const userName = [user.Name?.FirstName, user.Name?.LastName].filter(n => typeof n === 'string').join(' ');
  if (userName) c.found.label = userName;
  const seen = new Set<string>();
  let complete = false;
  for (let page = 0; page < 25; page++) {
    const rows = (
      await read('/CustomerManagement/v13/Accounts/Search', {
        Predicates: [{Field: 'UserId', Operator: 'Equals', Value: user.Id}],
        Ordering: [{Field: 'Id', Order: 'Ascending'}],
        PageInfo: {Index: page, Size: 100},
      })
    ).Accounts;
    if (!Array.isArray(rows))
      throw new MirrorError('ASSET_RESPONSE_INVALID', 'Microsoft did not return Accounts.', {}, 502);
    for (const r of rows) {
      if (
        typeof r?.Id !== 'string' ||
        !/^[1-9][0-9]*$/.test(r.Id) ||
        typeof r.ParentCustomerId !== 'string' ||
        !/^[1-9][0-9]*$/.test(r.ParentCustomerId) ||
        seen.has(r.Id)
      )
        throw new MirrorError('ASSET_RESPONSE_INVALID', 'Microsoft returned an invalid or repeated account.', {}, 502);
      seen.add(r.Id);
      assets.push(
        c.asset(
          {
            id: r.Id,
            name: r.Name,
            currency: r.CurrencyCode,
            timezone: r.TimeZone,
            status: r.AccountLifeCycleStatus,
          },
          kind,
          r.ParentCustomerId,
        ),
      );
    }
    if (rows.length < 100) {
      complete = true;
      break;
    }
  }
  if (!complete)
    throw new MirrorError(
      'ASSET_SYNC_LIMIT',
      'Microsoft account discovery reached its page limit; narrow the login.',
      {},
      409,
    );
  return assets;
}

export const microsoftLogin: ProviderLogin = Object.freeze({
  gateway: microsoftGateway,
  oauth: Object.freeze({
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    requiredSetting: 'AMCP_MICROSOFT_DEVELOPER_TOKEN',
    tokenRequest(request: OAuthTokenRequest) {
      (request.body as URLSearchParams).set('scope', microsoftScope + ' offline_access');
      return request;
    },
    credentials(credentials: Credentials, {env, expires}: {env: NodeJS.ProcessEnv; expires: number | undefined}) {
      credentials.developerToken = env.AMCP_MICROSOFT_DEVELOPER_TOKEN;
      if (!credentials.refreshToken || !expires)
        throw new MirrorError(
          'OAUTH_RESPONSE_INVALID',
          'Microsoft authorization must return offline access and a valid lifetime. Reconnect with offline_access.',
          {},
          502,
        );
    },
  }),
  discovery: Object.freeze({kind: microsoftDiscovery}),
  // Each selected account's parent customer, as its discovery found it (accountCustomers).
  routes: (assets: readonly WorkspaceAsset[], accounts: readonly string[]) =>
    Object.fromEntries(assets.filter(a => accounts.includes(a.id)).map(a => [a.id, a.parentId!])),
});
