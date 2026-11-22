import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {NextFunction, Request, Response} from 'express';
import {assetEncoding, compressAsset} from './compressed-assets.js';

// The report PDFs' font (web/fonts/NotoSansArabic.ttf) is 845 KB of TrueType, which compresses well (WEB-04).
const textTypes = new Set(['.js', '.css', '.html', '.svg', '.json', '.txt', '.ttf']);
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const unavailable = (): never => {
  throw new Error('PUBLIC_ASSETS_UNAVAILABLE');
};

/** Crawlers may read the public pages; the API, authorization flows and protocol endpoints are not pages. */
export const robotsTxt =
  'User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /mcp\nDisallow: /authorize\nDisallow: /oauth/\nDisallow: /assets/v/*.html\n';
/**
 * When the published security contact was last reviewed, plus less than a year (RFC 9116 Expires). The owner moves it
 * forward when reviewing the contact, or sets AMCP_SECURITY_TXT_EXPIRES (an ISO date); a date that has passed is
 * published as it is, so a stale contact shows as expired instead of being renewed silently on every response.
 */
export const securityTxtExpires = '2027-04-01T00:00:00.000Z';
/**
 * RFC 9116 security contact. The owner sets AMCP_SECURITY_CONTACT (a mailto: or https: URI); until then it is the
 * contact the privacy policy already publishes, which the owner kept on 2026-10-18 (D3).
 */
export function securityTxt(origin: string, env: NodeJS.ProcessEnv) {
  const configured = env.AMCP_SECURITY_CONTACT?.trim(),
    contact =
      configured && /^(?:mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s]+)$/.test(configured) && configured.length <= 256
        ? configured
        : 'mailto:privacy@amcp.shop',
    reviewed = env.AMCP_SECURITY_TXT_EXPIRES?.trim(),
    chosen = reviewed && /^\d{4}-\d{2}-\d{2}(?:T[0-9:.]+Z)?$/.test(reviewed) ? Date.parse(reviewed) : NaN,
    expires = new Date(Number.isFinite(chosen) ? chosen : Date.parse(securityTxtExpires));
  return (
    'Contact: ' +
    contact +
    '\nExpires: ' +
    expires.toISOString() +
    '\nPreferred-Languages: en\nCanonical: ' +
    origin +
    '/.well-known/security.txt\n'
  );
}
/** The HTML documents the website serves at their own addresses; each is bound to the snapshot when served. */
export type PublicPage =
  | 'index.html'
  | 'about.html'
  | 'privacy.html'
  | 'privacy-ar.html'
  | 'terms.html'
  | 'terms-ar.html'
  | 'data-deletion.html'
  | 'data-deletion-ar.html'
  | '404.html'
  | '404-ar.html';
/** One bounded, immutable public-file snapshot per website process. No private state is part of its identity. */
export function createPublicAssets(directory: string) {
  const root = path.resolve(directory);
  let snapshot: {version: string; files: Map<string, {body: Buffer; hash: string}>} | undefined;
  const compressed = new Map<string, Promise<Buffer>>(),
    bound = new Map<string, {body: Buffer; hash: string}>();
  /**
   * A stylesheet's url() references bind to the same snapshot as the page, so a font or image can never come from an
   * edge-cached unversioned copy (WEB-04). The snapshot version stays computed from the source bytes; the served bytes
   * and their ETag are the rewritten ones.
   */
  function served(file: string, source: {body: Buffer; hash: string}, version: string, files: Map<string, unknown>) {
    if (path.extname(file) !== '.css') return source;
    let result = bound.get(file);
    if (!result) {
      const body = Buffer.from(
        source.body
          .toString('utf8')
          .replace(/url\((['"]?)\/assets\/([A-Za-z0-9_./-]+)\1\)/g, (original, quote, name) =>
            files.has(name) ? 'url(' + quote + '/assets/v/' + version + '/' + name + quote + ')' : original,
          ),
        'utf8',
      );
      result = {body, hash: sha(body)};
      bound.set(file, result);
    }
    return result;
  }
  function current() {
    if (snapshot) return snapshot;
    const files = new Map<string, {body: Buffer; hash: string}>();
    let total = 0;
    function visit(relative: string) {
      const absolute = path.resolve(root, relative),
        info = fs.lstatSync(absolute);
      if (info.isSymbolicLink() || !info.isDirectory()) unavailable();
      for (const entry of fs.readdirSync(absolute, {withFileTypes: true})) {
        if (entry.name.startsWith('.')) continue;
        if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(entry.name) || entry.isSymbolicLink()) unavailable();
        const name = relative ? relative + '/' + entry.name : entry.name;
        if (entry.isDirectory()) {
          if (name.split('/').length > 4) unavailable();
          visit(name);
          continue;
        }
        const filename = path.resolve(root, name),
          before = fs.lstatSync(filename);
        if (
          !filename.startsWith(root + path.sep) ||
          before.isSymbolicLink() ||
          !before.isFile() ||
          before.size > 8 * 1024 * 1024 ||
          files.size >= 256 ||
          (total += before.size) > 64 * 1024 * 1024
        )
          unavailable();
        const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        let body: Buffer;
        try {
          const opened = fs.fstatSync(fd);
          if (
            opened.dev !== before.dev ||
            opened.ino !== before.ino ||
            opened.size !== before.size ||
            opened.mtimeMs !== before.mtimeMs
          )
            unavailable();
          body = Buffer.allocUnsafe(before.size);
          let offset = 0;
          while (offset < body.length) {
            const count = fs.readSync(fd, body, offset, body.length - offset, null);
            if (!count) unavailable();
            offset += count;
          }
          if (fs.readSync(fd, Buffer.allocUnsafe(1), 0, 1, null)) unavailable();
          const after = fs.fstatSync(fd);
          if (
            body.length !== before.size ||
            after.size !== before.size ||
            after.mtimeMs !== before.mtimeMs ||
            after.ctimeMs !== before.ctimeMs
          )
            unavailable();
        } finally {
          fs.closeSync(fd);
        }
        files.set(name, {body, hash: sha(body)});
      }
    }
    visit('');
    if (!files.size) unavailable();
    const records = [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    snapshot = {
      version: sha('AMCP_PUBLIC_ASSETS_V1\0' + records.map(([name, value]) => name + '\0' + value.hash).join('\n')),
      files,
    };
    return snapshot;
  }
  return {
    get version() {
      return current().version;
    },
    /** The bytes of one snapshot file, for the few root addresses (such as /favicon.ico) that serve an asset. */
    file(name: string) {
      return current().files.get(name)?.body ?? unavailable();
    },
    html(name: PublicPage) {
      const {version, files} = current(),
        body = files.get(name)?.body.toString('utf8');
      if (!body) return unavailable();
      return body.replace(
        /\b(src|href)=(['"])(\/assets\/([A-Za-z0-9_./-]+))\2/g,
        (original, attr, quote, url, file) => {
          if (!files.has(file)) unavailable();
          return attr + '=' + quote + '/assets/v/' + version + '/' + file + quote;
        },
      );
    },
    async middleware(req: Request, res: Response, next: NextFunction) {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.path.startsWith('/v/')) return next();
      const matchVersion = /^\/v\/([0-9a-f]{64})\/(.+)$/.exec(req.path),
        version = matchVersion?.[1],
        relative = matchVersion?.[2];
      if (!matchVersion || !version || !relative)
        return void res
          .status(400)
          .setHeader('Cache-Control', 'no-store')
          .type('text/plain')
          .send('INVALID_ASSET_VERSION');
      try {
        const active = current();
        if (version !== active.version)
          return void res
            .status(409)
            .setHeader('Cache-Control', 'no-store')
            .type('text/plain')
            .send('ASSET_VERSION_CHANGED');
        let file: string;
        try {
          file = decodeURIComponent(relative);
        } catch {
          return void res.status(400).setHeader('Cache-Control', 'no-store').end();
        }
        const stored = active.files.get(file);
        if (!stored) return void res.status(404).setHeader('Cache-Control', 'no-store').end();
        const source = served(file, stored, active.version, active.files),
          encoding = textTypes.has(path.extname(file)) ? assetEncoding(req.headers['accept-encoding']) : undefined,
          etag = '"' + source.hash + (encoding ? '-' + encoding : '') + '"';
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('ETag', etag);
        const match = req.headers['if-none-match'];
        if (match && match.split(',').some(tag => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === etag))
          return void res.status(304).end();
        let body = source.body;
        if (encoding) {
          const key = file + ':' + encoding;
          // Compression runs off the event loop; concurrent first requests share one result (WEB-04).
          let cached = compressed.get(key);
          if (!cached) {
            cached = compressAsset(body, encoding);
            compressed.set(key, cached);
            cached.catch(() => compressed.delete(key));
          }
          body = await cached;
          res.setHeader('Content-Encoding', encoding);
        }
        res.type(path.extname(file));
        res.setHeader('Content-Length', body.length);
        if (req.method === 'HEAD') return void res.end();
        res.end(body);
      } catch (error) {
        next(error);
      }
    },
  };
}
