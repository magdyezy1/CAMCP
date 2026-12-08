import type {AssetGroup, DiscoveryContext, ProviderLogin, WorkspaceAsset} from './provider-login.js';
import type {JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {googleOAuth} from './google-oauth.js';

/**
 * Google Merchant Center's website login steps (R2.5 M15; registered in src/provider-logins.ts). Discovery: the accounts the
 * login reaches, and no one types an ID for them. `accounts.list` answers the accounts the user was added to; for each of
 * those (the first 100), `accounts.listSubaccounts` answers its sub-accounts, each its own account with its manager as its
 * parent. A sub-account the user was also added to directly is kept once, with its manager. Neither listing grants access:
 * the person selects accounts on the website, and ScopeGuard compares each request with them. It authorizes with Google's
 * OAuth steps (src/google-oauth.ts), by default with the shared Google client.
 */
const merchantKind = 'merchant_accounts';
const accountName = /^accounts\/([1-9][0-9]{0,18})$/;
const accountRows = (d: JsonObject): JsonObject[] => (Array.isArray(d.accounts) ? d.accounts : []);
/** The most listed accounts whose sub-accounts one pass reads: more is recorded as an incomplete group, never read silently. */
const maxManagers = 100;

/** An account row of Merchant Center as an asset: its ID from its resource name (accounts/{id}), its name, time zone and test flag. */
function merchantAsset(c: DiscoveryContext, row: JsonObject, parentId?: string): WorkspaceAsset {
  const id = typeof row.name === 'string' ? accountName.exec(row.name)?.[1] : undefined;
  if (!id) throw new MirrorError('ASSET_ID_INVALID', 'The provider returned an invalid asset identifier.', {}, 502);
  const zone = row.timeZone as JsonObject | null | undefined;
  return {
    ...c.asset({id, name: row.accountName, timezone: zone?.id}, merchantKind, parentId),
    ...(row.testAccount === true ? {testAccount: true} : {}),
  };
}

async function merchantDiscovery(_kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  const listed = (await c.pages('/accounts/v1/accounts', {pageSize: 250}, accountRows)).map(row =>
      merchantAsset(c, row),
    ),
    accounts = new Map(listed.map(a => [a.id, a])),
    diagnostics: JsonObject[] = [];
  let error: string | undefined;
  const refused = (e: unknown, parentId?: string) => {
    const group = c.failure(merchantKind, e);
    error ??= group.error;
    diagnostics.push(...(group.diagnostics ?? []).map(d => (parentId ? {...d, parent_id: parentId} : d)));
  };
  if (listed.length > maxManagers)
    refused(
      new MirrorError(
        'ASSET_SYNC_LIMIT',
        'This login holds more than ' +
          maxManagers +
          ' Merchant Center accounts; the sub-accounts of the first ' +
          maxManagers +
          ' were read.',
        {},
        409,
      ),
    );
  for (const manager of listed.slice(0, maxManagers))
    try {
      const rows = await c.pages(
        '/accounts/v1/accounts/' + manager.id + ':listSubaccounts',
        {pageSize: 250},
        accountRows,
      );
      // A sub-account is one account: where the user was also added to it directly, it keeps its manager.
      for (const row of rows) {
        const sub = merchantAsset(c, row, manager.id);
        accounts.set(sub.id, sub);
      }
    } catch (e) {
      refused(e, manager.id);
    }
  const assets = [...accounts.values()];
  return diagnostics.length ? {kind: merchantKind, assets, complete: false, error, diagnostics} : assets;
}

export const googleMerchantLogin: ProviderLogin = Object.freeze({
  gateway: 'google_merchant_native_action',
  oauth: googleOAuth,
  discovery: Object.freeze({kind: merchantDiscovery}),
});
