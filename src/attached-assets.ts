import {MirrorError} from './errors.js';
import type {AssetGroup, DiscoveryContext, WorkspaceAsset} from './provider-login.js';
import type {JsonObject} from './types.js';
import {assetSyncDiagnostic, assetSyncErrorMessage} from './report-errors.js';

/**
 * Shared steps of the account-scoped asset kinds (r25-auto-attach, owner 2026-12-01). An asset is attached to an
 * account only when the platform's own read, made for that account, names it (an account-scoped edge or an assignment
 * read): rule 2. Each attachment keeps the read that proved it and when it was read. Names no provider.
 */

/** A login that changed during discovery stops the whole sync: it is never a per-account diagnostic. */
export const loginErrors = ['CONNECTION_CHANGED', 'CONNECTION_AUTHORITY_CHANGED', 'CONNECTION_NOT_FOUND'];
/** Pages of one account-scoped listing (matches the stage's own page cap). */
export const attachedPageCap = 25;
/** Assets of one kind in one sync (matches the stage's own cap). */
export const attachedAssetCap = 10000;

/** The accounts the login has selected; its account-scoped kinds are read for these only. */
export function selectedAccounts(c: DiscoveryContext, message = 'Select an ad account before syncing its assets.') {
  if (!c.connection.accounts.length) throw new MirrorError('SELECT_ACCOUNT_FIRST', message, {}, 409);
  return c.connection.accounts;
}

/**
 * One attached asset: the row as the stage's `asset` reads it (ID, name, status), its parent the account, and the proof.
 * `scoped`: the provider's ID is shared by several accounts (a tag shared by permission, a linked property), so the
 * asset's own ID names the account too (`<account>~<provider ID>`) and the provider's ID stays in `providerId`.
 */
export function attachedAsset(
  c: DiscoveryContext,
  row: JsonObject,
  kind: string,
  account: string,
  proof: string,
  scoped = false,
  facts?: Record<string, string>,
): WorkspaceAsset {
  // The stage's asset() prefers account_id and advertiser_id over id: a row of another entity must not lend its own.
  const asset = c.asset({...row, account_id: undefined, advertiser_id: undefined}, kind, account);
  return {
    ...asset,
    ...(scoped ? {id: account + '~' + asset.id} : {}),
    providerId: asset.id,
    proof,
    proofReadAt: Date.now(),
    ...(facts && Object.keys(facts).length ? {facts} : {}),
  };
}

/**
 * A kind read once per selected account. One account that cannot be read is a diagnostic of the group (its other
 * accounts' assets stay); a login that changed ends the sync. A read may also return diagnostics of its own, for a part of
 * the account it could not read while the rest was (a Page whose lead forms the platform refused to this login): the assets it
 * did read stay, and the group is incomplete, so nothing says the account's list is whole (r25-auto-meta-snap).
 */
export async function perAccount(
  c: DiscoveryContext,
  platform: string,
  kind: string,
  read: (account: string) => Promise<WorkspaceAsset[] | {assets: WorkspaceAsset[]; diagnostics: JsonObject[]}>,
  accounts: readonly string[] = selectedAccounts(c),
): Promise<WorkspaceAsset[] | AssetGroup> {
  const assets: WorkspaceAsset[] = [],
    diagnostics: JsonObject[] = [];
  for (const account of accounts) {
    try {
      const got = await read(account);
      if (Array.isArray(got)) assets.push(...got);
      else {
        assets.push(...got.assets);
        diagnostics.push(...got.diagnostics);
      }
      if (assets.length > attachedAssetCap)
        throw new MirrorError('ASSET_SYNC_LIMIT', 'Too many assets for one sync; narrow the provider login.', {}, 409);
    } catch (e) {
      if (e instanceof MirrorError && loginErrors.includes(e.code)) throw e;
      diagnostics.push(assetSyncDiagnostic(e, platform, c.connection.id, kind, account));
    }
  }
  if (!diagnostics.length) return assets;
  return {
    kind,
    assets,
    complete: false,
    error: 'Some accounts could not be read. ' + diagnostics.map(assetSyncErrorMessage).join(' '),
    diagnostics,
  };
}

/**
 * A funding instrument as an attachment of its ad account (r25-auto-xrg, owner 2026-12-02). Funding instruments are billing data, so an attachment keeps
 * only what the one-candidate rule reads: the ID, its type and currency as short codes, and whether it can fund (`able_to_fund`: the provider says so, and
 * its end time, when it has one, is not past). Its label is the type and the currency. The row's own name, description, amounts, limits, balance and
 * card text never reach the asset: it is built from `{id, name: label}` alone, so nothing else of the row can be copied into it by a later change.
 */
export function fundingInstrumentAsset(
  c: DiscoveryContext,
  row: {id: unknown; type?: unknown; currency?: unknown; fundable: boolean; endTime?: unknown},
  account: string,
  proof: string,
): WorkspaceAsset {
  const id = attachedId(row.id, 'funding_instruments'),
    type = typeof row.type === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(row.type) ? row.type : undefined,
    currency = typeof row.currency === 'string' && /^[A-Z]{3}$/.test(row.currency) ? row.currency : undefined,
    // A date that cannot be read is not "in the future": the instrument is not shown as one that can fund.
    ended =
      row.endTime !== undefined &&
      row.endTime !== null &&
      !(typeof row.endTime === 'string' && Date.parse(row.endTime) > Date.now()),
    label = [type, currency].filter(Boolean).join(' ');
  return attachedAsset(c, {id, ...(label ? {name: label} : {})}, 'funding_instruments', account, proof, false, {
    ...(type ? {type} : {}),
    ...(currency ? {currency} : {}),
    able_to_fund: String(row.fundable && !ended),
  });
}

/** A numeric provider ID as text, or a refusal: an attachment never carries an unreadable ID. */
export function attachedId(value: unknown, what: string): string {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== 'string' || !/^[A-Za-z0-9_.~-]{1,100}$/.test(text))
    throw new MirrorError('ASSET_ID_INVALID', 'The provider returned an invalid ' + what + ' identifier.', {}, 502);
  return text;
}
