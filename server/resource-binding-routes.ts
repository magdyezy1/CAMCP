import express from 'express';
import {MirrorError} from '../src/errors.js';
import {providerHooks} from '../src/provider-hooks.js';
import type {LiveReads} from '../src/provider-adapter.js';
import {handler, type WebsiteRoutes} from './website-site.js';

/**
 * What an administrator binds to a login beyond its advertisers (r25-m4b-catalogs, stage A; QUESTIONS L5): the exact
 * Business Center, or the exact Business Center and catalog, of a login whose provider declares resource bindings (its
 * hooks; TikTok's, src/tiktok-catalog-scope.ts). A binding is audited with ids only, needs recent proof of identity as every
 * grant does (SEC-06), and removing one always works.
 */
export const resourceBindingRoutes: WebsiteRoutes = ({
  router,
  store,
  web,
  webAccounts,
  connections: views,
  discovery,
}) => {
  const {connection, actorConnection} = views;
  const hooksOf = (c: {gateway: string}) => {
    const hooks = providerHooks(c.gateway)?.resourceBindings;
    if (!hooks) throw new MirrorError('INVALID_ARGUMENT', 'This login has no bindable resources.', {}, 400);
    return hooks;
  };
  const route = '/api/connections/:id/resource-bindings';
  // A client access set narrows a login to its advertisers (SEC-08): the list shows, and a change touches, only those.
  const inScope = (narrowed: {accounts: string[]}, account: unknown) =>
    typeof account === 'string' && narrowed.accounts.includes(account);
  // The Business Centers this login can see, for the administrator's choice (r25-catalog-live-fixes, finding 7): a read-only
  // read of the login's own website discovery (the tool path's scope guard refuses a Business Center read, so every click
  // answered 502), as the signed-in administrator; it binds nothing, stores nothing and logs no ID.
  router.get(
    route + '/centers',
    handler(async (req, res) => {
      const s = web.requireSession(req),
        c = actorConnection(s.actor, String(req.params.id)),
        centers = hooksOf(c).centers;
      if (s.actor.role !== 'admin' || !centers)
        throw new MirrorError('FORBIDDEN', 'Only an administrator lists the Business Centers of a login.', {}, 403);
      // A login-wide list with no account to follow is not shown to a member limited to some clients (r25-bind-panel, the visibility
      // rule of r25-auto): LinkedIn's Pages are the member's, not one client's.
      if (s.actor.accessSetId !== undefined)
        throw new MirrorError(
          'FORBIDDEN',
          'A member limited to some clients does not list what the whole login can see.',
          {},
          403,
        );
      const group = await discovery.list(connection(s.actor.tenantId, c.id), centers.kind, () => {
        web.requireSession(req);
      });
      res.setHeader('Cache-Control', 'no-store');
      // A refusal of the read keeps its own code (AMCP's refusal, a shape it does not read, the provider's own error code),
      // never relabelled as a provider error.
      if (!group.complete)
        throw new MirrorError(
          String(group.diagnostics?.[0]?.code ?? 'PLATFORM_ERROR'),
          'The Business Centers of this login could not be listed.',
          {},
          502,
        );
      res.json({centers: group.assets.map(a => ({id: a.id, ...(a.name !== a.id ? {name: a.name} : {})}))});
    }),
  );
  router.get(
    route,
    handler((req, res) => {
      const s = web.requireSession(req),
        c = actorConnection(s.actor, String(req.params.id));
      res.json({
        bindings: hooksOf(c)
          .list(store, connection(s.actor.tenantId, c.id))
          .filter(b => inScope(c, b.account_id)),
      });
    }),
  );
  router.put(
    route,
    express.json({limit: '4kb'}),
    handler(async (req, res) => {
      const s = web.requireAdminMutation(req),
        narrowed = actorConnection(s.actor, String(req.params.id)),
        c = connection(s.actor.tenantId, narrowed.id),
        hooks = hooksOf(c);
      if (!inScope(narrowed, req.body?.account_id))
        throw new MirrorError(
          'ACCOUNT_SCOPE_MISMATCH',
          'This advertiser is outside the accounts this member may use.',
          {},
          403,
        );
      webAccounts.fresh(s);
      // What a bind must prove is read now, with the login's own credentials, as the signed-in administrator (r25-bind-panel): the same
      // read as a sync, with every check around its requests, and nothing it returns is stored.
      const live: LiveReads = {
        list: (kind, argument) =>
          discovery.list(
            connection(s.actor.tenantId, c.id),
            kind,
            () => {
              web.requireSession(req);
            },
            argument,
          ),
      };
      res.json({binding: await hooks.bind(store, s.actor, c, req.body ?? {}, live)});
    }),
  );
  router.delete(
    route,
    express.json({limit: '4kb'}),
    handler((req, res) => {
      const s = web.requireAdminMutation(req),
        narrowed = actorConnection(s.actor, String(req.params.id)),
        c = connection(s.actor.tenantId, narrowed.id);
      if (!inScope(narrowed, req.body?.account_id))
        throw new MirrorError(
          'ACCOUNT_SCOPE_MISMATCH',
          'This advertiser is outside the accounts this member may use.',
          {},
          403,
        );
      res.json({removed: hooksOf(c).unbind(store, s.actor, c, req.body ?? {})});
    }),
  );
};
