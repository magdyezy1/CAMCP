import express from 'express';
import {MirrorError} from '../src/errors.js';
import {providerHooks} from '../src/provider-hooks.js';
import {handler, type WebsiteRoutes} from './website-site.js';

/**
 * What an administrator binds to a login beyond its advertisers (r25-m4b-catalogs, stage A; QUESTIONS L5): the exact
 * Business Center, or the exact Business Center and catalog, of a login whose provider declares resource bindings (its
 * hooks; TikTok's, src/tiktok-catalog-scope.ts). A binding is audited with ids only, needs recent proof of identity as every
 * grant does (SEC-06), and removing one always works.
 */
export const resourceBindingRoutes: WebsiteRoutes = ({router, store, web, webAccounts, connections: views}) => {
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
    handler((req, res) => {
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
      res.json({binding: hooks.bind(store, s.actor, c, req.body ?? {})});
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
