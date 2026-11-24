import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
};

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const COMPRESSIBLE = /^(?:text\/|application\/(?:javascript|json|manifest\+json)|image\/svg\+xml)/;
export const GZIP_MIN_BYTES = 1024;

/** Whether an asset of this type is worth compressing, whoever does it. */
export function isCompressible(contentType) {
  return COMPRESSIBLE.test(contentType);
}

export function contentTypeFor(filePath) {
  const dot = filePath.lastIndexOf('.');
  const extension = dot >= 0 ? filePath.slice(dot).toLowerCase() : '';
  return MIME_TYPES[extension] ?? 'application/octet-stream';
}

function normalizeKey(filePath) {
  const withSlash = filePath.startsWith('/') ? filePath : `/${filePath}`;
  return withSlash.replace(/\/{2,}/g, '/');
}

const identityOf = (entry) => {
  if (!entry.body) entry.body = gunzipSync(entry.gzip);
  return entry.body;
};

const gzipOf = (entry) => {
  if (!entry.gzip) entry.gzip = gzipSync(identityOf(entry));
  return entry.gzip;
};

/**
 * Index the assets a server serves.
 *
 * An entry is either the bytes themselves (a test, a caller with a folder on disk)
 * or `{ body, encoding, hash }` – the shape the single-file build produces, where a
 * compressible asset is stored already gzipped so the binary carries the small
 * bytes instead of compressing them on every cold start.
 */
export function createAssetStore(files) {
  const assets = new Map();
  for (const [filePath, contents] of Object.entries(files)) {
    const key = normalizeKey(filePath);
    const contentType = contentTypeFor(key);
    let body = null;
    let gzip = null;
    let digest = null;

    if (Buffer.isBuffer(contents) || typeof contents === 'string') {
      body = Buffer.isBuffer(contents) ? contents : Buffer.from(contents, 'utf8');
    } else if (contents && typeof contents === 'object') {
      const bytes = Buffer.isBuffer(contents.body)
        ? contents.body
        : Buffer.from(contents.body ?? '', 'utf8');
      if (contents.encoding === 'gzip') gzip = bytes;
      else body = bytes;
      if (typeof contents.hash === 'string' && contents.hash.length > 0) digest = contents.hash;
    } else {
      throw new Error(`Unsupported asset entry for ${key}`);
    }

    const hash = digest ?? createHash('sha1').update(body ?? gzip).digest('base64url');
    assets.set(key, {
      body,
      gzip,
      contentType,
      etag: `"${hash}"`,
      compressible: isCompressible(contentType),
      immutable: key.startsWith('/assets/'),
    });
  }
  return assets;
}

export function decodeEmbeddedAssets(embedded) {
  const files = {};
  for (const [filePath, value] of Object.entries(embedded)) {
    if (typeof value === 'string') {
      // Older bundles embedded the raw bytes; keep reading them.
      files[filePath] = Buffer.from(value, 'base64');
      continue;
    }
    files[filePath] = {
      body: Buffer.from(value.body ?? '', 'base64'),
      encoding: value.encoding === 'gzip' ? 'gzip' : 'identity',
      ...(typeof value.hash === 'string' ? { hash: value.hash } : {}),
    };
  }
  return files;
}

function requestPath(rawUrl) {
  try {
    const { pathname } = new URL(rawUrl || '/', 'http://localhost');
    const collapsed = pathname.replace(/\/{2,}/g, '/');
    return collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : '/';
  } catch {
    return '/';
  }
}

function acceptsGzip(request) {
  return /\bgzip\b/.test(String(request.headers['accept-encoding'] ?? ''));
}

function sameEtag(header, etag) {
  if (typeof header !== 'string') return false;
  return header.split(',').some((candidate) => {
    const value = candidate.trim();
    return value === etag || value === `W/${etag}` || value === '*';
  });
}

export function createStaticHandler({ assets, healthPath = '/healthz' }) {
  const index = assets.get('/index.html');
  if (!index) throw new Error('The embedded app is missing /index.html');

  function send(request, response, status, headers, body) {
    response.writeHead(status, headers);
    if (request.method === 'HEAD' || status === 304 || !body) {
      response.end();
      return;
    }
    response.end(body);
  }

  return function handleStatic(request, response) {
    const method = request.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      send(request, response, 405, { ...SECURITY_HEADERS, Allow: 'GET, HEAD', 'Cache-Control': 'no-store' });
      return;
    }

    const pathname = requestPath(request.url);

    if (pathname === healthPath) {
      const body = Buffer.from('ok\n', 'utf8');
      send(request, response, 200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
      }, body);
      return;
    }

    let entry = assets.get(pathname === '/' ? '/index.html' : pathname);
    if (!entry) {
      if (pathname.startsWith('/assets/')) {
        send(request, response, 404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, Buffer.from('Not found\n'));
        return;
      }
      entry = index;
    }

    const cacheControl = entry.immutable ? 'public, max-age=31536000, immutable' : 'no-cache';
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': entry.contentType,
      'Cache-Control': cacheControl,
      ETag: entry.etag,
      Vary: 'Accept-Encoding',
    };

    if (sameEtag(request.headers['if-none-match'], entry.etag)) {
      send(request, response, 304, headers);
      return;
    }

    // A pre-gzipped asset is served as it is stored; an identity asset is
    // compressed once on the first client that asks for it.
    const wantsGzip =
      entry.compressible && acceptsGzip(request) && (entry.gzip !== null || identityOf(entry).length >= GZIP_MIN_BYTES);
    const body = wantsGzip ? gzipOf(entry) : identityOf(entry);
    if (wantsGzip) headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = body.length;
    if (!entry.compressible) delete headers.Vary;

    send(request, response, 200, headers, body);
  };
}
