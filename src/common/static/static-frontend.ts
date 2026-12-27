import * as fs from 'node:fs';
import * as path from 'node:path';
import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';

/** Cache-Control values matching the official frontend nginx configuration. */
export const NO_STORE_CACHE_CONTROL = 'no-store';
export const REVALIDATE_CACHE_CONTROL = 'no-cache';
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

const NO_STORE_FILES = new Set([
  'index.html',
  'sw.js',
  'system-update-health.json',
  'web-client-worker.json',
]);

const IMMUTABLE_ASSET_PATTERN =
  /\.(?:js|wasm|css|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$/i;

/** Resolves PUBLIC_DIR to an absolute directory, or null when disabled/invalid. */
export function resolveStaticFrontendDir(
  publicDir: string | undefined,
): string | null {
  const trimmed = publicDir?.trim();
  if (!trimmed) return null;
  const resolved = path.resolve(trimmed);
  try {
    if (fs.statSync(resolved).isDirectory()) return resolved;
  } catch {
    // Missing or unreadable directories disable static hosting.
  }
  return null;
}

/** Returns the cache policy for a served file relative to the public root. */
export function staticFileCacheControl(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (NO_STORE_FILES.has(normalized)) return NO_STORE_CACHE_CONTROL;
  if (IMMUTABLE_ASSET_PATTERN.test(normalized)) return IMMUTABLE_CACHE_CONTROL;
  return REVALIDATE_CACHE_CONTROL;
}

function decodePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

function normalizePathname(pathname: string): string {
  const segments = pathname.replace(/\\/g, '/').split('/');
  const normalized: string[] = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      normalized.pop();
      continue;
    }
    normalized.push(segment);
  }
  return `/${normalized.join('/')}`;
}

function normalizeRequestPath(requestPath: string): string | null {
  const decoded = decodePath(requestPath);
  return decoded === null ? null : normalizePathname(decoded);
}

function isApiNamespace(normalizedPath: string): boolean {
  const lowerPath = normalizedPath.toLowerCase();
  return lowerPath === '/api' || lowerPath.startsWith('/api/');
}

/**
 * API routes are never handled by the static frontend. Raw, percent-encoded,
 * backslash and dot-segment variants that resolve under /api pass through.
 */
export function isApiPath(requestPath: string): boolean {
  if (isApiNamespace(requestPath)) return true;
  const normalized = normalizeRequestPath(requestPath);
  return normalized !== null && isApiNamespace(normalized);
}

/** Asset namespace is file-only; missing assets must stay 404. */
function isAssetPath(normalizedPath: string): boolean {
  return (
    normalizedPath === '/assets' || normalizedPath.startsWith('/assets/')
  );
}

/**
 * Serves index.html only for extensionless GET/HEAD page routes outside /api.
 * Missing files with an extension or under /assets stay 404 instead of
 * returning the SPA shell.
 */
export function canServeSpaFallback(
  method: string,
  requestPath: string,
): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  const normalized = normalizeRequestPath(requestPath);
  if (normalized === null) return false;
  if (isApiPath(requestPath) || isAssetPath(normalized)) return false;
  const basename = path.posix.basename(normalized);
  return !basename.includes('.');
}

/**
 * Serves static files from PUBLIC_DIR followed by SPA fallback to index.html.
 * API requests pass through untouched so Nest keeps its existing behavior.
 */
export function createStaticFrontendMiddleware(
  publicDir: string,
): RequestHandler {
  const root = path.resolve(publicDir);
  const indexFile = path.join(root, 'index.html');
  const staticMiddleware = express.static(root, {
    cacheControl: false,
    index: 'index.html',
    redirect: false,
    setHeaders: (response, filePath) => {
      const relativePath = path.relative(root, filePath);
      response.setHeader('Cache-Control', staticFileCacheControl(relativePath));
    },
  });

  return (request: Request, response: Response, next: NextFunction): void => {
    if (isApiPath(request.path)) {
      next();
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      next();
      return;
    }

    staticMiddleware(request, response, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      if (response.headersSent) return;
      if (!canServeSpaFallback(request.method, request.path)) {
        next();
        return;
      }

      response.sendFile(
        indexFile,
        {
          cacheControl: false,
          headers: { 'Cache-Control': NO_STORE_CACHE_CONTROL },
        },
        (sendError) => {
          if (!sendError) return;
          if ((sendError as NodeJS.ErrnoException).code === 'ENOENT') {
            next();
            return;
          }
          next(sendError);
        },
      );
    });
  };
}
