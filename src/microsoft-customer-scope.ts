import type {Connection, JsonObject} from './types.js';
import type {ScopeContext} from './provider-adapter.js';
import {MirrorError} from './errors.js';
import {isNarrowedConnection} from './access-sets.js';
import {sameNativeAccount} from './account-id.js';
import {microsoftGateway} from './microsoft-native.js';

/**
 * R2.5 M6 part 2 (lead rule 1, 2026-12-08): what a Microsoft read that is not about the selected account alone may show.
 * An answer about the whole customer names no account, so AMCP cannot filter it to the accounts an actor may see; it is
 * sent only when the actor's access covers every account of that customer, which AMCP proves from its own records:
 * no client access set narrows the login, and the login's last complete discovery lists the customer's accounts and the
 * login holds every one of them. Anything else is refused before a request, saying the selected account's own read is
 * the way (Scope=Account where the operation has a Scope field; the other reads here are about the selected account).
 */
const refuse = (message: string, details: JsonObject = {}): never => {
  throw new MirrorError('ACCOUNT_SCOPE_MISMATCH', message, {account_conflict: true, ...details}, 403);
};
export function assertCustomerCovered(connection: Connection, account: string, {store}: ScopeContext): void {
  const why = (): never =>
    refuse(
      'This answer is about the whole Microsoft customer and names no account, so it is shown only to an actor who can see every account of that customer: no client access set, and a login that holds all of them. Use a read for the selected account instead (Scope=Account where the operation has one).',
    );
  if (isNarrowedConnection(connection)) why();
  const customer = connection.accountCustomers?.[account];
  if (!customer) why();
  const assets = store.repo('website_assets', connection.tenantId).payload(connection.id),
    groups = Array.isArray(assets?.groups) ? (assets!.groups as JsonObject[]) : [],
    held = new Set(connection.accounts);
  // A complete listing group that holds this account under this customer; every account of that customer in it is held.
  const group = groups.find(
    g =>
      g.complete === true &&
      Array.isArray(g.assets) &&
      (g.assets as JsonObject[]).some(a => String(a.id) === account && String(a.parentId) === customer),
  );
  if (!group || (group.assets as JsonObject[]).some(a => String(a.parentId) === customer && !held.has(String(a.id))))
    why();
}

/**
 * The account IDs a payload list names must each be an account of this login the actor can see (the login's accounts as a
 * client access set narrows them): a row of another account is never requested, so nothing is withheld afterwards.
 */
export function assertAccountsVisible(connection: Connection, names: unknown, field: string): void {
  const list = Array.isArray(names) ? names : [];
  const outside = list.filter(n => !connection.accounts.some(a => sameNativeAccount(microsoftGateway, a, n)));
  if (outside.length)
    refuse(field + ' names an account this login does not hold for you. Send only accounts you can see in AMCP.', {
      field,
      withheld: outside.length,
    });
}
