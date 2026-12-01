import {randomUUID} from 'node:crypto';
import {normalizeAccount} from '../src/account-id.js';
import {providerOf} from '../src/provider-adapters.js';
import {providerLogin} from '../src/provider-logins.js';
import type {WorkspaceAsset} from '../src/provider-login.js';
import type {Store} from '../src/store.js';
import type {Actor, Connection, JsonObject} from '../src/types.js';

/**
 * The route heal (r25-auto-fresh, owner 2026-12-01; inventory rows 34 and 36). Google Ads reaches an account through the manager
 * it was found under and Microsoft through the account's parent customer; a login keeps that route for each selected account
 * (`accountLoginCustomers`, `accountCustomers`), and a request for an account without one is refused with "Sync the login".
 * A route is recorded only by a selection or an account sync, so an account selected before its route was recorded had none,
 * although the login's stored discovery names it. When a call resolves such an account (Store.resolveConnection), its route
 * is read from that stored discovery with the provider's own login step (`routes`, the function a selection and a sync use)
 * and kept on the login. Only the account the call names is healed, so one account's unusable stored row never holds back
 * another's. Nothing is read from the provider, a route already recorded is never replaced, and a route is not a grant.
 * Where the stored data names no route, the connection is returned as it is and the provider's refusal stands.
 */
export function routeHeal(store: Store): (connection: Connection, accountId: string) => Connection {
  return (c, accountId) => {
    const field = providerOf(c.gateway)?.account?.routes,
      read = providerLogin(c.gateway)?.routes;
    if (!field || !read) return c;
    const wanted = normalizeAccount(c.gateway, accountId);
    // Nearly every call finds its route recorded: that costs one lookup.
    if (c[field]?.[wanted] !== undefined) return c;
    const held = c.accounts.find(a => normalizeAccount(c.gateway, a) === wanted);
    if (held === undefined || c[field]?.[held] !== undefined) return c;
    try {
      // The login as the workspace stores it, never the view a client access set narrowed: only that is written back.
      const full = store.listConnections(c.tenantId).find(x => x.id === c.id),
        stored = store.repo('website_assets', c.tenantId).payload(c.id),
        // The accounts of the login's stored discovery (the selection kind of a provider that keeps routes), as the provider
        // listed them; an account configured by hand is not a discovery.
        listed = ((Array.isArray(stored?.groups) ? stored!.groups : []) as JsonObject[])
          .filter(g => g.kind === 'ad_accounts')
          .flatMap(g => (Array.isArray(g.assets) ? (g.assets as WorkspaceAsset[]) : []))
          .filter(a => a?.source === 'vendor'),
        route = full && listed.length ? read(listed, [held])[held] : undefined;
      if (!full || full[field]?.[held] !== undefined || typeof route !== 'string' || route === '') return c;
      const next: Connection = {...full};
      next[field] = {...full[field], [held]: route};
      // The store's own shape checks run here: a route that is not an identifier stops the write, and the login stays as it was.
      const system: Actor = {tenantId: c.tenantId, userId: 'workspace-admin', role: 'admin'};
      store.updateConnection(system, next);
      store.appendAudit(c.tenantId, randomUUID(), {
        event: 'connection_route_healed',
        connection_id: c.id,
        account_id: held,
        route_field: field,
        vendor_writes: 0,
      });
      const healed: Connection = {...c};
      healed[field] = {...c[field], [held]: route};
      return healed;
    } catch {
      return c;
    }
  };
}
