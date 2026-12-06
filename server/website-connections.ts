import {randomUUID} from 'node:crypto';
import {accountKey} from '../src/access-sets.js';
import {clientViews} from '../src/client-scope.js';
import {credentialHealth} from '../src/connection-health.js';
import {MirrorError} from '../src/errors.js';
import {providerOf} from '../src/provider-adapters.js';
import {providerHooks} from '../src/provider-hooks.js';
import {grantedScopes, publicGrants} from '../src/provider-grants.js';
import {providerJobGateways, reportJobAccounts} from '../src/provider-jobs.js';
import {providerLogin} from '../src/provider-logins.js';
import {stable} from '../src/security.js';
import type {Store} from '../src/store.js';
import type {Actor, Connection, Credentials, JsonObject} from '../src/types.js';
import {connectedAt} from './account-lifecycle.js';
import type {AssetDiscovery, AssetGroup, AttachRun} from './asset-discovery.js';
import type {WorkspaceAsset} from '../src/provider-login.js';
import {authorizationRevision, reauthorizationEnabled} from './connection-reauthorization.js';
import {
  addAccounts,
  isStale,
  oldestRead,
  parallelRefreshes,
  refreshAttemptMs,
  refreshKinds,
} from './connection-refresh.js';
import {googleAuthorizationInfo} from './google-reauthorization.js';
import {
  loginLabel,
  platform,
  platforms,
  providerDisplayName,
  attachAccounts,
  attachKinds,
  selectableKinds,
  selectionKind,
  type PlatformDefinition,
  type PlatformOAuth,
} from './platform-oauth.js';
import type {WebStore, WebsiteOptions} from './web-store.js';
import {writeConnectionLabel} from './website-repository.js';
import {commerceGateway, googleAdsGateway} from './website-site.js';
import {runWithQuotaPurpose} from '../src/provider-quota.js';
import {assetSyncErrorMessage} from '../src/report-errors.js';

/**
 * The website's views of a workspace's logins (ARC-04 stage D, moved from createWebsite): a login by ID, its saved
 * asset selection and website record, its public view (status, credential health, grants, renewal), the logins and
 * working clients a person may see, and the asset sync that refreshes a login's inventory. The route modules of
 * server/website.ts share one set, built once per website.
 */
export function connectionViews(
  store: Store,
  web: WebStore,
  options: WebsiteOptions,
  oauth: PlatformOAuth,
  discovery: AssetDiscovery,
  reviewerLifetime: number | null,
) {
  const connection = (tenant: string, id: string) => {
    const c = store.listConnections(tenant).find(c => c.id === id);
    if (!c) throw new MirrorError('CONNECTION_NOT_FOUND', 'The connection was not found in this workspace.', {}, 404);
    return c;
  };
  const readDocument = (tenant: string, kind: string, id: string, fallback: JsonObject = {}) => {
    try {
      return store.document(tenant, kind, id);
    } catch (e) {
      if (e instanceof MirrorError && e.code === 'NOT_FOUND') return fallback;
      throw e;
    }
  };
  const savedAssets = (tenant: string, c: Connection) => {
    const kind = selectionKind(c.gateway);
    return readDocument(tenant, 'website_assets', c.id, {
      groups: [
        {kind, complete: false, assets: c.accounts.map(id => ({id, kind, name: id, source: 'configured_binding'}))},
      ],
      selected: c.accounts.map(id => kind + ':' + id),
      lastSync: null,
    });
  };
  /**
   * Another saved login of this platform authorized by the same provider user (CON-05), when the provider states the
   * user: renewing that login keeps its work, while a second login of one user makes requests ambiguous.
   */
  const sameIdentity = (tenant: string, gateway: string, providerId: unknown, except: string) =>
    typeof providerId === 'string' && providerId
      ? store
          .listConnections(tenant)
          .find(
            x =>
              x.gateway === gateway &&
              x.id !== except &&
              readDocument(tenant, 'website_connection', x.id, {}).providerId === providerId,
          )?.id
      : undefined;
  /** Only the label changes: the stored login revision and grants stay as they are now (CON-01). */
  const writeLabel = (tenant: string, id: string, label: string) => writeConnectionLabel(store, tenant, id, label);
  /** The platform whose browser OAuth renews this connection in place, when reauthorization is available (CON-02). */
  const renewal = (c: Connection) => {
    const p = platforms.find(p => p.gateway === c.gateway);
    return p && reauthorizationEnabled(p, options.authEnv ?? process.env) && oauth.config(p).configured ? p : undefined;
  };
  /**
   * The saved credentials, or why they cannot be read. Only a login whose secret is genuinely gone or must be
   * re-provisioned needs reauthorization; a missing or changed encryption key (or any other server-side failure) makes
   * every login unreadable at once and is the deployment administrator's to fix, so it is not shown as a dead login.
   */
  const readableCredentials = (
    tenant: string,
    c: Connection,
  ): {saved?: Credentials; unreadable?: 'reauthorize' | 'operator'} => {
    try {
      return {saved: store.credentials(tenant, c.id)};
    } catch (e) {
      return {
        unreadable: e instanceof MirrorError && e.code === 'REAUTHORIZATION_REQUIRED' ? 'reauthorize' : 'operator',
      };
    }
  };
  // A login's public view and its asset sync are their own steps (ARC-04), given the parts they read.
  const parts: ViewParts = {
    store,
    web,
    oauth,
    discovery,
    reviewerLifetime,
    connection,
    readDocument,
    savedAssets,
    sameIdentity,
    writeLabel,
    renewal,
    readableCredentials,
  };
  const publicConnection = publicConnectionView(parts);
  /**
   * A login as this person may see it (SEC-08): for access limited to a client access set, only the set's accounts of
   * the login (Store.connectionsFor) and only those discovered assets; Pages, catalogs and other accounts stay out.
   */
  const actorConnections = (actor: Actor) => store.connectionsFor(actor);
  /**
   * The working clients a person may choose (SEC-08 phase 1): client profiles with their accounts within current
   * access, unless a required two-step setup is pending (SEC-06).
   */
  const workingClientChoices = (actor: Actor): JsonObject[] =>
    actor.mfaEnrollmentRequired === true ? [] : clientViews(store, actor).map(({has: _has, ...client}) => client);
  const actorConnection = (actor: Actor, id: string) => {
    const c = actorConnections(actor).find(c => c.id === id);
    if (!c) throw new MirrorError('CONNECTION_NOT_FOUND', 'The connection was not found in this workspace.', {}, 404);
    return c;
  };
  const unreadable = 'Some assets could not be read.';
  const visibleConnection = (actor: Actor, c: Connection) => {
    const view = publicConnection(actor.tenantId, c);
    if (actor.accessSetId === undefined) return view;
    const kinds = selectableKinds(c.gateway),
      inSet = (id: unknown) => c.accounts.some(a => accountKey(c.gateway, a) === accountKey(c.gateway, id));
    return {
      ...view,
      duplicateOf: null,
      selected: view.selected.filter((s: string) =>
        kinds.some(kind => s.startsWith(kind + ':') && inSet(s.slice(kind.length + 1))),
      ),
      // r25-auto-attach: an account's attachments (pixels, Pages, catalogs...) follow the account: a member limited to an
      // access set sees an attached asset only when its parent account is in the set. An asset with no parent, or another
      // account's, stays out, and so do the diagnostics of those kinds (they may name other accounts).
      // A group's error text and diagnostics name accounts and carry the provider's words: the member gets only those of
      // their own accounts, or one fixed sentence when none of the failed accounts is theirs (B1 of the review).
      groups: view.groups.map((g: JsonObject) => {
        const own = (g.diagnostics ?? []).filter((d: JsonObject) => d.account_id !== undefined && inSet(d.account_id)),
          limited = {
            ...g,
            ...(g.diagnostics ? {diagnostics: own} : {}),
            // A skipped container names a Business Center of the login, which may hold another client's assets (r25-tiktok-error-truths F2).
            ...(g.skipped ? {skipped: []} : {}),
            ...(g.error ? {error: own.length ? own.map(assetSyncErrorMessage).join(' ') : unreadable} : {}),
          };
        return kinds.includes(g.kind)
          ? {...limited, assets: (g.assets ?? []).filter((a: JsonObject) => inSet(a.id))}
          : {
              ...limited,
              assets: (g.assets ?? []).filter((a: JsonObject) => a.parentId !== undefined && inSet(a.parentId)),
            };
      }),
      error: view.error ? unreadable : view.error,
    };
  };
  const sync = assetSync(parts, publicConnection);
  const running = new Set<string>(),
    again = new Set<string>(),
    pending = new Map<Promise<void>, string>();
  /**
   * The automatic attachment (r25-auto-attach, owner 2026-12-01): after a login connects, is reauthorized or syncs its
   * accounts, every other asset kind of its platform is discovered for every account the login holds, in the background
   * and one run per login at a time. It stores like a manual tab sync (`sync`), never blocks the login and records a
   * failed kind on its group; the run itself never throws. The returned promise resolves when the run has ended.
   * `listing` (the background refresh, r25-auto-fresh) first lists the login's accounts and only adds what is new.
   */
  const attach = (tenant: string, id: string, listing = false): Promise<void> => {
    const key = tenant + ':' + id;
    // A request during a run asks for one more run when this one ends, so a refresh is never dropped.
    if (running.has(key)) {
      again.add(key);
      return Promise.resolve();
    }
    running.add(key);
    const run = (async () => {
      try {
        let c = connection(tenant, id);
        const p = platforms.find(p => p.gateway === c.gateway),
          kinds = p ? attachKinds(p) : [];
        if (!p || !kinds.length || c.gateway === commerceGateway) return;
        // The accounts the provider lists now join the stored list; none is selected or granted, none is removed, and the run
        // below reads the attachments of every account the list then holds (r25-auto-fresh, owner 2026-12-01).
        if (listing) {
          await runWithQuotaPurpose('standard', () =>
            sync(tenant, c, () => {}, [selectionKind(c.gateway)], {accounts: c.accounts, list: true}),
          );
          c = connection(tenant, id);
        }
        const known: JsonObject[] = (savedAssets(tenant, c).groups ?? [])
            .filter((g: AssetGroup) => g.kind === selectionKind(c.gateway))
            .flatMap((g: AssetGroup) => g.assets)
            .filter((a: JsonObject) => a.source === 'vendor'),
          held = known.map((a: JsonObject) => String(a.id)),
          // The login's selected accounts come first, so a limit never cuts the accounts a person is using (S8).
          {accounts: kept, truncated} = attachAccounts(c.gateway, c.accounts, held);
        if (!kept.length) return;
        // How each held account is reached (Google Ads' manager route, Microsoft's customer), from the accounts the login's
        // discovery recorded, as a selection records it; a selected account keeps its own (S9).
        const model = providerOf(c.gateway)?.account?.routes,
          routed = model ? providerLogin(c.gateway)?.routes?.(known as unknown as WorkspaceAsset[], kept) : undefined;
        await runWithQuotaPurpose('standard', () =>
          sync(tenant, c, () => {}, kinds, {
            accounts: kept,
            ...(truncated ? {truncated: true} : {}),
            ...(routed && model ? {routes: {[model]: {...c[model], ...routed}} as AttachRun['routes']} : {}),
          }),
        );
      } catch (e) {
        // A kind's failure is on its group; this is the run itself (the login was removed or changed): nothing to keep.
        store.appendAudit(tenant, randomUUID(), {
          event: 'website_asset_attach_failed',
          connection_id: id,
          error: {
            code: e instanceof MirrorError ? e.code : 'ASSET_ATTACH_FAILED',
            message: e instanceof MirrorError ? e.message : 'Automatic attachment could not run.',
          },
          vendor_writes: 0,
        });
      } finally {
        running.delete(key);
        if (again.delete(key)) void attach(tenant, id);
      }
    })().catch(() => {});
    pending.set(run, key);
    void run.finally(() => pending.delete(run));
    return run;
  };
  /**
   * The stale-triggered refresh (r25-auto-fresh, owner 2026-12-01). When a login that someone is using (the website shows
   * it, or an MCP call reads its stored assets, `Store.attachmentsRead`) has an account list or attachments last read a day
   * ago or more, one background run lists its accounts, adding what is new, and attaches for every account it holds: as the
   * system, whoever asked, so a member limited to some accounts triggers a run of the whole login and sees only their own
   * (`visibleConnection`). One run per login at a time (a trigger during a run starts and queues nothing), at most one
   * attempt per login in six hours, failed ones included (the time is stored before the run starts), and no more than a few
   * runs at once. The request that asked never waits for the run and never fails because of it. A login nobody uses is not
   * refreshed, and one with no stored discovery (never synced) is a person's first sync. `assets` is what the caller already
   * read: the stored document, or the login's public view, which carries the same groups and `lastSync`.
   */
  const refresh = (c: Connection, assets?: JsonObject): void => {
    try {
      const key = c.tenantId + ':' + c.id;
      if (running.has(key) || running.size >= parallelRefreshes) return;
      const p = platforms.find(p => p.gateway === c.gateway),
        kinds = p ? refreshKinds(p) : [];
      if (!kinds.length || c.gateway === commerceGateway) return;
      const stored = assets ?? readDocument(c.tenantId, 'website_assets', c.id);
      if (!Number.isFinite(stored.lastSync) || !isStale(oldestRead(stored, kinds))) return;
      const {id: _id, revision: _revision, ...record} = readDocument(c.tenantId, 'website_connection', c.id),
        since = Date.now() - Number(record.refreshAttemptAt ?? 0);
      // An attempt time ahead of the clock (a clock set back) holds nothing back.
      if (since >= 0 && since < refreshAttemptMs) return;
      store.putDocument(c.tenantId, 'website_connection', c.id, {...record, refreshAttemptAt: Date.now()});
      void attach(c.tenantId, c.id, true);
    } catch {
      // A refresh is a convenience: whatever goes wrong here, the request that asked for it carries on.
    }
  };
  // What an MCP call reads of a login's stored assets (readiness, the account-metadata resolver) reaches the same refresh.
  store.attachmentsRead = refresh;
  return {
    connection,
    readDocument,
    savedAssets,
    sameIdentity,
    writeLabel,
    renewal,
    readableCredentials,
    publicConnection,
    actorConnections,
    workingClientChoices,
    actorConnection,
    visibleConnection,
    sync,
    attach,
    refresh,
    /**
     * Resolves when no automatic run is active or queued, for one login or (with no arguments) every login. For callers that
     * must count provider reads (tests, shutdown); production leaves the runs in the background.
     */
    attachIdle: async (tenant?: string, id?: string) => {
      const mine = () =>
        [...pending].filter(([, k]) => !tenant || k === tenant + ':' + (id ?? k.slice(tenant.length + 1)));
      while (mine().length) await Promise.all(mine().map(([run]) => run));
    },
  };
}
export type ConnectionViews = ReturnType<typeof connectionViews>;

/** What a login's public view and its asset sync read: the website's parts and the login views they share. */
interface ViewParts {
  store: Store;
  web: WebStore;
  oauth: PlatformOAuth;
  discovery: AssetDiscovery;
  reviewerLifetime: number | null;
  connection: (tenant: string, id: string) => Connection;
  readDocument: (tenant: string, kind: string, id: string, fallback?: JsonObject) => JsonObject;
  savedAssets: (tenant: string, c: Connection) => JsonObject;
  sameIdentity: (tenant: string, gateway: string, providerId: unknown, except: string) => string | undefined;
  writeLabel: (tenant: string, id: string, label: string) => unknown;
  renewal: (c: Connection) => PlatformDefinition | undefined;
  readableCredentials: (
    tenant: string,
    c: Connection,
  ) => {saved?: Credentials; unreadable?: 'reauthorize' | 'operator'};
}

/**
 * A login's public view: its status, credential health, grants, renewal, asset selection and synced groups. Metadata
 * only: no token, secret or raw credential object leaves it.
 */
function publicConnectionView({
  store,
  web,
  oauth,
  reviewerLifetime,
  savedAssets,
  readDocument,
  renewal,
  readableCredentials,
}: ViewParts) {
  return (tenant: string, c: Connection) => {
    const assets = savedAssets(tenant, c),
      p = platforms.find(p => p.gateway === c.gateway),
      // Metadata only: no token, secret or raw credential object leaves this function.
      {saved, unreadable} = readableCredentials(tenant, c),
      configuredClient = p && !p.authType ? oauth.config(p).clientId : undefined,
      health = credentialHealth(store, c, saved ?? {}, {
        clientChanged: !!(saved?.clientId && configuredClient && saved.clientId !== configuredClient),
      });
    // A legacy login that must be re-provisioned can only be replaced by a new authorization; one this server cannot
    // open (its encryption key is missing or changed) needs the deployment administrator, not every person's reconnect.
    if (unreadable === 'reauthorize') health.state = 'reauthorization_required';
    else if (unreadable === 'operator') health.state = 'credentials_unreadable';
    const dead = health.state === 'reauthorization_required',
      record = readDocument(tenant, 'website_connection', c.id, {}),
      duplicateOf =
        typeof record.duplicateOf === 'string' && store.listConnections(tenant).some(x => x.id === record.duplicateOf)
          ? record.duplicateOf
          : null;
    return {
      id: c.id,
      name: c.label,
      // The provider user's display name, when the provider stated one; never its subject identifier (CON-05).
      identity: typeof record.displayName === 'string' ? {name: record.displayName} : null,
      duplicateOf,
      enabled: c.enabled,
      isDefault: c.isDefault === true,
      defaultWriteAccess: c.defaultWriteAccess === true,
      accounts: c.accounts,
      writeAccounts: (c.writeAccounts ?? []).filter(id => c.accounts.includes(id)),
      // RPT-06: whether this provider has report or export job families, and the accounts granted report jobs.
      reportJobsAvailable: providerJobGateways.includes(c.gateway),
      reportJobAccounts: reportJobAccounts(store, c),
      // r25-m4b-catalogs: whether an administrator may bind a Business Center or catalog to this login (TikTok).
      // r25-bind-panel: `true` is the Business Center and catalog panel (TikTok); a provider's own panel is named (LinkedIn's `exact_paths`).
      resourceBindings:
        providerHooks(c.gateway)?.resourceBindings?.panel ?? providerHooks(c.gateway)?.resourceBindings !== undefined,
      // The login's own expiry: null while AMCP renews access automatically (CON-02).
      expiresAt: health.login_expires_at,
      credentialHealth: health,
      // What the provider confirmed it granted, including declined Meta permissions (CON-03); names and dates only.
      grants: publicGrants(record.grants),
      // A reviewer workspace login says when it was connected and when it is removed (SEC-06 S6).
      ...(tenant === web.testTenantId && reviewerLifetime !== null
        ? (at => ({connectedAt: at || null, reviewerRemovesAt: at ? at + reviewerLifetime : Date.now()}))(
            connectedAt(store, tenant, c.id),
          )
        : {}),
      reauthorizeAvailable: !!renewal(c),
      lastSync: assets.lastSync ?? null,
      // When the oldest of the kinds the background refresh keeps was read, for the login's "Refreshed" time (r25-auto-fresh).
      refreshedAt: (p && oldestRead(assets, refreshKinds(p))) || null,
      error: assets.error ?? null,
      selected: assets.selected ?? [],
      groups: assets.groups ?? [],
      status: dead
        ? 'reauthorization_required'
        : assets.error || health.state === 'credentials_unreadable'
          ? 'attention'
          : !c.enabled
            ? 'selection_required'
            : health.state === 'expiring'
              ? 'expiring_soon'
              : 'connected',
      ...(c.gateway === googleAdsGateway
        ? {authorization: googleAuthorizationInfo(store, c, oauth.config(platform('google')).clientId)}
        : {}),
    };
  };
}

/**
 * The asset sync that refreshes a login's inventory (server/asset-discovery.ts): the identity, grants and recorded
 * scopes its reads found, the merged asset groups, the selected accounts and write grants a complete listing no
 * longer shows, the login's name and the audit; then the login's public view.
 */
function assetSync(
  {store, discovery, connection, readDocument, savedAssets, sameIdentity, writeLabel}: ViewParts,
  publicConnection: ReturnType<typeof publicConnectionView>,
) {
  return async (tenant: string, c: Connection, assertActive: () => void, kinds?: string[], attach?: AttachRun) => {
    const revision = authorizationRevision(store, tenant, c.id);
    const result = await discovery.sync(c, kinds, assertActive, attach);
    result.assertCurrent();
    // A newer authorization also prevents an older in-flight sync from replacing its asset inventory (CON-02).
    if (authorizationRevision(store, tenant, c.id) !== revision)
      throw new MirrorError(
        'CONNECTION_CHANGED',
        c.gateway === googleAdsGateway
          ? 'Google was reauthorized while this sync was running. Refresh the connection to see its current assets.'
          : 'This login was reauthorized while this sync was running. Refresh the connection to see its current assets.',
        {},
        409,
      );
    // The provider user discovery read (Meta, Microsoft) identifies the login for later renewals (D19), and Meta's
    // permissions read records what was actually granted (CON-03).
    // The user's display name is kept with the login, minimal and removed on disconnect (CON-05); a first identity that
    // another login of this platform already holds is flagged instead of silently adding a second login of one user.
    const displayName = providerDisplayName(result.label);
    if (result.identity || result.grants || displayName) {
      const record = readDocument(tenant, 'website_connection', c.id, {}),
        first = result.identity && !record.providerId,
        duplicate = first ? sameIdentity(tenant, c.gateway, result.identity, c.id) : undefined;
      if (first || result.grants || (displayName && record.displayName !== displayName))
        store.putDocument(tenant, 'website_connection', c.id, {
          ...Object.fromEntries(Object.entries(record).filter(([k]) => !['id', 'revision'].includes(k))),
          ...(first ? {providerId: result.identity} : {}),
          ...(duplicate ? {duplicateOf: duplicate} : {}),
          ...(displayName ? {displayName} : {}),
          ...(result.grants ? {grants: result.grants} : {}),
        });
    }
    // Recorded scopes become the permissions Meta granted; a declined permission is no longer recorded as granted.
    const granted = grantedScopes(result.grants);
    if (granted) {
      const latest = connection(tenant, c.id);
      if (stable([...latest.scopes].sort()) !== stable(granted))
        store.updateConnection(
          {tenantId: tenant, userId: 'workspace-admin', role: 'admin'},
          {...latest, scopes: granted},
        );
    }
    // A sync may overlap selection, default changes, or disconnect. Never restore its old grants.
    c = connection(tenant, c.id);
    const previous = savedAssets(tenant, c),
      groups: AssetGroup[] = [...(previous.groups ?? [])];
    // A background refresh's account list only adds (r25-auto-fresh): see `addAccounts`, and the selection below.
    const listing = attach?.list === true;
    for (const group of result.groups) {
      const at = (group.checkedAt = Date.now());
      const old = groups.findIndex(g => g.kind === group.kind);
      const replacement =
        listing && old >= 0
          ? {...group, assets: addAccounts(groups[old]!.assets, group.assets, at)}
          : !group.complete && old >= 0
            ? {
                ...group,
                // An attached asset may belong to several accounts: its key is the asset and its parent (r25-auto-attach).
                assets: [
                  ...new Map(
                    [...groups[old]!.assets, ...group.assets].map(a => [a.id + '\u0000' + (a.parentId ?? ''), a]),
                  ).values(),
                ],
              }
            : group;
      // A tab sync lists the login's own view of a kind (Pages: everything the login can see, with no account) or only the
      // selected accounts; it never removes what the automatic run attached to the accounts it did not read (S5).
      if (!attach && group.complete && old >= 0) {
        const parented = group.assets.some(a => a.parentId !== undefined),
          covered = (a: WorkspaceAsset) =>
            parented &&
            a.parentId !== undefined &&
            c.accounts.some(x => accountKey(c.gateway, x) === accountKey(c.gateway, a.parentId)),
          present = new Set(group.assets.map(a => a.id + '\u0000' + (a.parentId ?? '')));
        const attached = groups[old]!.assets.filter(
          a => a.proof !== undefined && !covered(a) && !present.has(a.id + '\u0000' + (a.parentId ?? '')),
        );
        if (attached.length) replacement.assets = [...group.assets, ...attached];
      }
      if (old >= 0) groups[old] = replacement;
      else groups.push(replacement);
    }
    const failed = result.groups.filter(g => !g.complete),
      prefix = selectionKind(c.gateway) + ':',
      selectable = selectableKinds(c.gateway);
    let selection = (previous.selected ?? c.accounts.map(id => prefix + id)) as string[];
    // The selected accounts and write grants a complete listing no longer shows, recorded with the sync (CON-05).
    let droppedAccounts: string[] = [],
      droppedWriteAccounts: string[] = [];
    const accountsGroup = result.groups.find(g => g.kind === selectionKind(c.gateway) && g.complete);
    // Each complete listing of a selectable kind drops the selected assets of that kind it no longer shows. With one
    // selectable kind (every platform but Drive) this keeps exactly the accounts that listing shows.
    const listed = new Map(
      result.groups
        .filter(g => g.complete && selectable.includes(g.kind))
        .map(g => [g.kind, new Set(g.assets.map(a => a.id))]),
    );
    // A background refresh never drops a selection or a write grant: one provider answer that is complete but empty would end
    // every selection of the login with no one there (r25-auto-fresh). An administrator's Sync reconciles them.
    if (listed.size && !listing) {
      const kindOf = (k: string) => selectable.find(kind => k.startsWith(kind + ':')),
        dropped = new Set<string>();
      selection = selection.filter(k => {
        const kind = kindOf(k),
          shown = kind ? listed.get(kind) : undefined,
          id = kind ? k.slice(kind.length + 1) : k;
        if (!shown || shown.has(id)) return true;
        dropped.add(id);
        return false;
      });
      const alsoSelected = new Set(selection.filter(k => !k.startsWith(prefix)).map(k => k.slice(k.indexOf(':') + 1))),
        visible = accountsGroup ? new Set(accountsGroup.assets.map(a => a.id)) : undefined;
      const accounts = c.accounts.filter(
        id => !dropped.has(id) && (!visible || visible.has(id) || alsoSelected.has(id)),
      );
      // How each kept account is reached, from the complete listing, on a login whose provider keeps it (as the asset
      // selection does: server/connection-routes.ts).
      const routes = accountsGroup ? providerOf(c.gateway)?.account?.routes : undefined,
        routed = () => providerLogin(c.gateway)!.routes!(accountsGroup!.assets, accounts);
      const accountCustomers = routes === 'accountCustomers' ? routed() : c.accountCustomers;
      const accountLoginCustomers = routes === 'accountLoginCustomers' ? routed() : c.accountLoginCustomers;
      if (
        accounts.length !== c.accounts.length ||
        JSON.stringify(accountCustomers) !== JSON.stringify(c.accountCustomers) ||
        JSON.stringify(accountLoginCustomers) !== JSON.stringify(c.accountLoginCustomers)
      ) {
        droppedAccounts = c.accounts.filter(id => !accounts.includes(id));
        droppedWriteAccounts = (c.writeAccounts ?? []).filter(id => c.accounts.includes(id) && !accounts.includes(id));
        c = {
          ...c,
          accounts,
          accountCustomers,
          accountLoginCustomers,
          writeAccounts: (c.writeAccounts ?? []).filter(id => accounts.includes(id)),
          enabled: c.enabled && accounts.length > 0,
        };
        store.updateConnection({tenantId: tenant, userId: 'workspace-admin', role: 'admin'}, c);
      }
    }
    store.putDocument(tenant, 'website_assets', c.id, {
      groups,
      selected: selection,
      lastSync: Date.now(),
      // One refusal that fails several groups (Business Profile accounts and locations, CON-06) is stated once.
      // The automatic run reports a failed kind on its group (diagnostics) and leaves the login's own status alone.
      error: attach
        ? (previous.error ?? null)
        : failed.length
          ? [...new Set(failed.map(g => g.error))].join(' ')
          : null,
    });
    // What a provider's own read assigns to the login's accounts is recorded as its resource bindings (r25-auto-attach);
    // only an automatic run's complete group may also remove the bindings it no longer shows.
    const bindingHooks = providerHooks(c.gateway)?.resourceBindings;
    if (bindingHooks?.attach)
      for (const group of result.groups)
        bindingHooks.attach(store, attach ? {...c, accounts: attach.accounts} : c, {
          kind: group.kind,
          assets: group.assets as unknown as JsonObject[],
          complete: group.complete && !!attach,
          readAt: group.checkedAt ?? Date.now(),
          ...(group.skipped?.length
            ? {
                skippedContainers: group.skipped
                  .map(s => s.container)
                  .filter((s): s is string => typeof s === 'string'),
              }
            : {}),
        });
    // A login keeps the name an administrator gave it; otherwise it is named "<Platform> · <user>" (CON-05).
    const named = platforms.find(p => p.gateway === c.gateway);
    if (displayName && named && readDocument(tenant, 'website_connection', c.id, {}).labelCustom !== true) {
      const label = loginLabel(named, displayName);
      c = {...c, label};
      writeLabel(tenant, c.id, label);
    }
    store.appendAudit(tenant, randomUUID(), {
      event: 'website_asset_sync',
      connection_id: c.id,
      kinds: result.groups.map(g => g.kind),
      complete: failed.length === 0,
      ...(attach ? {automatic: true} : {}),
      ...(droppedAccounts.length
        ? {dropped_accounts: droppedAccounts, dropped_write_accounts: droppedWriteAccounts}
        : {}),
      vendor_writes: 0,
      ...(failed.length
        ? {
            error: {code: 'ASSET_SYNC_INCOMPLETE', message: failed.map(g => g.error).join(' ')},
            diagnostics: failed.flatMap(g => g.diagnostics ?? []).slice(0, 100),
          }
        : {}),
    });
    return publicConnection(tenant, c);
  };
}
