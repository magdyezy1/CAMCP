import express, {type Request, type Response} from 'express';
import {compressedAssets} from './compressed-assets.js';
import {robotsTxt, securityTxt, type PublicPage} from './public-assets.js';
import type {WebsiteSite} from './website-site.js';

/**
 * The public website and the workspace shell (WEB-02): versioned assets, the policy, terms, deletion and About pages
 * without a session or JavaScript, robots.txt, security.txt and the browser and device icons, every page of the route
 * registry (web/routes.js, tools/check-routes.mjs) answered with the shell (/ sends a signed-in visitor to /dashboard,
 * P12), and the branded not-found page with a real 404. Registered last: it answers every address the routes before it
 * left.
 */
export function pageRoutes({router, web, options, directory, publicAssets}: WebsiteSite) {
  router.use(
    '/assets',
    // Pages are served at their own addresses with their own headers; their templates are not assets (WEB-02).
    (req, res, next) =>
      /\.html$/i.test(req.path) ? void res.status(404).setHeader('Cache-Control', 'no-store').end() : next(),
    publicAssets.middleware,
    // Existing versionless links continue to revalidate; new pages bind all assets to one public-file snapshot.
    // Brotli or gzip copies of text assets; everything else falls through to the static handler.
    compressedAssets(directory),
    express.static(directory, {
      dotfiles: 'deny',
      index: false,
      fallthrough: false,
      maxAge: 0,
      setHeaders: res => res.setHeader('Cache-Control', 'no-cache'),
    }),
  );
  router.get('/tiktok94H3oMGQTvC0GEzgKcmffbz8W0CAHhan.txt', (_req, res) =>
    res.type('text/plain').sendFile('tiktok94H3oMGQTvC0GEzgKcmffbz8W0CAHhan.txt', {root: directory}),
  );
  // Reviewers and users must be able to read the entire policy, terms and deletion instructions without a session or
  // JavaScript, and while the APIs are unavailable (WEB-02). Provider dashboards may already register these URLs.
  const staticPage =
    (page: PublicPage, status = 200) =>
    (_req: Request, res: Response) => {
      res.status(status).setHeader('Content-Language', 'en');
      res.type('html').send(publicAssets.html(page));
    };
  // The website is English only (owner, 2026-11-23: "Remove Arabic entirely"). `?lang=ar`, the only value that ever served
  // the Arabic page, goes to the same English page with the other parameters kept: 301, because the Arabic page is gone for
  // good, with a one-day lifetime so that no browser keeps it forever. The target is the route's own path, never request
  // text. Every other value (`en`, `fr`, a repeated or encoded other form) answered in English before and still does.
  const legalPage = (path: string, page: PublicPage) => (req: Request, res: Response) => {
    if (req.query.lang !== 'ar') return staticPage(page)(req, res);
    const url = req.originalUrl,
      query = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '',
      kept = query.split('&').filter(part => {
        if (!part) return false;
        try {
          return decodeURIComponent(part.split('=', 1)[0]!.replace(/\+/g, ' ')) !== 'lang';
        } catch {
          return true;
        }
      });
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.redirect(301, path + (kept.length ? '?' + kept.join('&') : ''));
  };
  router.get('/privacy', legalPage('/privacy', 'privacy.html'));
  router.get('/terms', legalPage('/terms', 'terms.html'));
  router.get('/data-deletion', legalPage('/data-deletion', 'data-deletion.html'));
  router.get('/about', (_req, res) => res.type('html').send(publicAssets.html('about.html')));
  router.get('/robots.txt', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('text/plain').send(robotsTxt);
  });
  router.get('/.well-known/security.txt', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('text/plain').send(securityTxt(web.origin, options.authEnv ?? process.env));
  });
  // Microsoft Entra publisher-domain verification of the Microsoft Advertising app (must be application/json).
  router.get('/.well-known/microsoft-identity-association.json', (_req, res) => {
    // no-transform keeps the edge from compressing the file and dropping its Content-Length (RFC 9111 5.2.2.6;
    // https://developers.cloudflare.com/speed/optimization/content/compression/).
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.type('application/json').sendFile('microsoft-identity-association.json', {root: directory});
  });
  // Browsers ask for /favicon.ico, and iOS for /apple-touch-icon.png, without any markup. Both are the brand kit's own
  // binary files: each address points to its file at its own versioned address, whose type matches its path. Temporary,
  // because the version changes with every deployment.
  for (const icon of ['favicon.ico', 'apple-touch-icon.png'])
    router.get('/' + icon, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.redirect(302, '/assets/v/' + publicAssets.version + '/' + icon);
    });
  // Owner decision P12 (DOC-03): a signed-in visitor to / goes to Home; everyone else gets the public landing page. The
  // address is a fixed path on this site, never taken from the request, so nothing a visitor sends can steer it.
  const signedIn = (req: Request) => {
    try {
      return web.session(req) !== undefined;
    } catch {
      return false;
    }
  };
  // Whether / sends this visitor to Home. Either answer of / depends on the session cookie, so the response says so
  // itself, whatever middleware runs before these routes: no cache may store it, and a shared cache that ignores that
  // still keys it by the cookie.
  const homeVisitor = (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.vary('Cookie');
    return signedIn(req);
  };
  for (const route of [
    '/dashboard',
    '/campaigns',
    '/media',
    '/reports',
    '/reporting-overview',
    '/operations',
    '/capabilities',
    '/report-library',
    '/report-pack',
    '/monitors',
    '/portfolio',
    '/measurement',
    '/commerce',
    '/schedules',
    '/profiles',
    '/',
    '/connections',
    '/connectors',
    '/activity',
    '/settings',
    '/login',
    '/signup',
    '/forgot-password',
    '/reset-password',
    '/verify-email',
    '/account',
    '/auth/complete',
    '/oauth/result',
    '/oauth/consent',
    '/design-system',
  ])
    router.get(route, (req, res) =>
      route === '/' && homeVisitor(req, res)
        ? res.redirect(302, '/dashboard')
        : res.type('html').send(publicAssets.html('index.html')),
    );
  // Every other page address gets the branded not-found page with a real 404, never Express's default page;
  // an unknown API address gets the JSON error every API caller reads. Protocol and asset paths keep their own
  // responses (WEB-02).
  const notFound = staticPage('404.html', 404);
  router.use((req, res, next) => {
    // The shared error handler answers a plain 404 with its JSON NOT_FOUND error.
    if (/^\/api(?:\/|$)/i.test(req.path)) return next(Object.assign(new Error('Not found'), {status: 404}));
    if ((req.method !== 'GET' && req.method !== 'HEAD') || /^\/(?:mcp|assets|\.well-known)(?:\/|$)/i.test(req.path))
      return next();
    res.setHeader('Cache-Control', 'no-store');
    notFound(req, res);
  });
}
