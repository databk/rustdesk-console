import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import express from 'express';
import request from 'supertest';
import {
  canServeSpaFallback,
  createStaticFrontendMiddleware,
  IMMUTABLE_CACHE_CONTROL,
  NO_STORE_CACHE_CONTROL,
  REVALIDATE_CACHE_CONTROL,
  resolveStaticFrontendDir,
  staticFileCacheControl,
} from './static-frontend';

describe('static frontend helpers', () => {
  describe('resolveStaticFrontendDir', () => {
    let tempRoot: string;

    beforeEach(() => {
      tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'console-public-'));
    });

    afterEach(() => {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    it('returns null when PUBLIC_DIR is unset or blank', () => {
      expect(resolveStaticFrontendDir(undefined)).toBeNull();
      expect(resolveStaticFrontendDir('   ')).toBeNull();
    });

    it('resolves an existing directory and rejects files and missing paths', () => {
      const publicDir = path.join(tempRoot, 'public');
      fs.mkdirSync(publicDir);
      const file = path.join(tempRoot, 'index.html');
      fs.writeFileSync(file, 'index');

      expect(resolveStaticFrontendDir(publicDir)).toBe(publicDir);
      expect(resolveStaticFrontendDir(file)).toBeNull();
      expect(
        resolveStaticFrontendDir(path.join(tempRoot, 'missing')),
      ).toBeNull();
    });
  });

  describe('staticFileCacheControl', () => {
    it.each([
      ['index.html', NO_STORE_CACHE_CONTROL],
      ['sw.js', NO_STORE_CACHE_CONTROL],
      ['system-update-health.json', NO_STORE_CACHE_CONTROL],
      ['web-client-worker.json', NO_STORE_CACHE_CONTROL],
      ['assets/app.123.js', IMMUTABLE_CACHE_CONTROL],
      ['assets/app.CSS', IMMUTABLE_CACHE_CONTROL],
      ['assets/app.wasm', IMMUTABLE_CACHE_CONTROL],
      ['logo.svg', IMMUTABLE_CACHE_CONTROL],
      ['fonts/icon.woff2', IMMUTABLE_CACHE_CONTROL],
      ['manifest.json', REVALIDATE_CACHE_CONTROL],
      ['assets/unknown.bin', REVALIDATE_CACHE_CONTROL],
      ['assets\\app.js', IMMUTABLE_CACHE_CONTROL],
    ])('maps %s to %s', (file, expected) => {
      expect(staticFileCacheControl(file)).toBe(expected);
    });
  });

  describe('canServeSpaFallback', () => {
    it.each([
      ['GET', '/', true],
      ['GET', '/devices', true],
      ['GET', '/devices/', true],
      ['GET', '/web-client/session/abc', true],
      ['HEAD', '/setup', true],
      ['GET', '/api', false],
      ['GET', '/api/unknown', false],
      ['GET', '/API', false],
      ['GET', '/API/unknown', false],
      ['GET', '/Api/unknown', false],
      ['GET', '/%61pi/unknown', false],
      ['GET', '/%41PI/unknown', false],
      ['GET', '/%2fapi', false],
      ['GET', '//api/unknown', false],
      ['GET', '/devices/../api/unknown', false],
      ['GET', '/api%5Cunknown', false],
      ['POST', '/devices', false],
      ['PUT', '/devices', false],
      ['GET', '/assets/missing.js', false],
      ['GET', '/assets/missing', false],
      ['GET', '/assets', false],
      ['GET', '//assets/missing', false],
      ['GET', '/devices/../assets/missing', false],
      ['HEAD', '/assets/missing', false],
      ['GET', '/%61ssets/missing', false],
      ['GET', '/assets%5Cmissing', false],
      ['GET', '/missing.json', false],
      ['GET', '/logo.svg', false],
      ['GET', '/bad%E0%A4%A', false],
      ['GET', '//devices', true],
      ['GET', '/devices/../setup', true],
    ])('%s %s -> %s', (method, requestPath, expected) => {
      expect(canServeSpaFallback(method, requestPath)).toBe(expected);
    });
  });
});

describe('createStaticFrontendMiddleware', () => {
  let tempRoot: string;
  let publicDir: string;
  let app: express.Express;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'console-static-'));
    publicDir = path.join(tempRoot, 'public');
    fs.mkdirSync(path.join(publicDir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(publicDir, 'api'), { recursive: true });
    fs.writeFileSync(path.join(publicDir, 'index.html'), '<html>index</html>');
    fs.writeFileSync(
      path.join(publicDir, 'sw.js'),
      'self.addEventListener("fetch", () => {});',
    );
    fs.writeFileSync(
      path.join(publicDir, 'system-update-health.json'),
      '{"component":"web"}',
    );
    fs.writeFileSync(
      path.join(publicDir, 'web-client-worker.json'),
      '{"file":"worker.js"}',
    );
    fs.writeFileSync(path.join(publicDir, 'manifest.json'), '{}');
    fs.writeFileSync(
      path.join(publicDir, 'assets', 'app.123.js'),
      'console.log(1);',
    );
    fs.writeFileSync(path.join(publicDir, 'assets', 'app.css'), 'body {}');
    fs.writeFileSync(path.join(publicDir, 'assets', 'unknown.bin'), 'binary');
    fs.writeFileSync(
      path.join(publicDir, 'api', 'static.js'),
      'should not be served',
    );

    app = express();
    app.use(createStaticFrontendMiddleware(publicDir));
    app.get('/api/health', (_request, response) => {
      response.json({ ok: true });
    });
    app.post('/api/echo', (_request, response) => {
      response.json({ echoed: true });
    });
    app.use((request, response) => {
      response.status(404).json({ notFound: request.path });
    });
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('serves index.html at the root with no-store', async () => {
    const response = await request(app).get('/').expect(200);
    expect(response.text).toBe('<html>index</html>');
    expect(response.headers['cache-control']).toBe(NO_STORE_CACHE_CONTROL);
  });

  it.each([
    '/index.html',
    '/sw.js',
    '/system-update-health.json',
    '/web-client-worker.json',
  ])('serves %s with no-store', async (url) => {
    const response = await request(app).get(url).expect(200);
    expect(response.headers['cache-control']).toBe(NO_STORE_CACHE_CONTROL);
  });

  it.each([
    '/assets/app.123.js',
    '/assets/app.css',
    '/assets/app.123.js?v=1',
  ])('serves %s with immutable caching', async (url) => {
    const response = await request(app).get(url).expect(200);
    expect(response.headers['cache-control']).toBe(IMMUTABLE_CACHE_CONTROL);
  });

  it('serves other files with no-cache', async () => {
    for (const url of ['/manifest.json', '/assets/unknown.bin']) {
      const response = await request(app).get(url).expect(200);
      expect(response.headers['cache-control']).toBe(REVALIDATE_CACHE_CONTROL);
    }
  });

  it.each([
    '/assets/missing.js',
    '/missing.json',
    '/assets/missing',
  ])('returns 404 for missing file %s', async (url) => {
    const response = await request(app).get(url).expect(404);
    expect(response.body).toEqual({ notFound: url });
  });

  it.each([
    '/devices',
    '/devices/',
    '/web-client/session/abc',
    '/setup?step=1',
  ])('falls back to index.html for SPA route %s', async (url) => {
    const response = await request(app).get(url).expect(200);
    expect(response.text).toBe('<html>index</html>');
    expect(response.headers['cache-control']).toBe(NO_STORE_CACHE_CONTROL);
  });

  it('supports HEAD for static assets and SPA fallback', async () => {
    const asset = await request(app).head('/assets/app.123.js').expect(200);
    expect(asset.headers['cache-control']).toBe(IMMUTABLE_CACHE_CONTROL);
    const page = await request(app).head('/devices').expect(200);
    expect(page.headers['cache-control']).toBe(NO_STORE_CACHE_CONTROL);
  });

  it('does not fall back for non-GET/HEAD page requests', async () => {
    const response = await request(app).post('/devices').expect(404);
    expect(response.body).toEqual({ notFound: '/devices' });
  });

  it('leaves API routes and files under /api to the backend', async () => {
    await request(app).get('/api/health').expect(200, { ok: true });
    await request(app).post('/api/echo').expect(200, { echoed: true });
    for (const url of [
      '/api',
      '/api/unknown',
      '/api/static.js',
      '/%61pi/static.js',
      '/api%5Cstatic.js',
      '/%61pi%5Cstatic.js',
      '/devices/../api/static.js',
      '/assets/../api/static.js',
    ]) {
      const response = await request(app).get(url).expect(404);
      expect(response.body).not.toHaveProperty('ok');
      expect(response.text).not.toContain('<html>index</html>');
    }
  });

  it('passes mixed-case API namespace paths through to backend routes', async () => {
    for (const url of ['/API/health', '/Api/health']) {
      await request(app).get(url).expect(200, { ok: true });
    }
    await request(app).post('/API/echo').expect(200, { echoed: true });
    for (const url of [
      '/API/unknown',
      '/Api',
      '/API/static.js',
      '/%41PI/static.js',
    ]) {
      const response = await request(app).get(url).expect(404);
      expect(response.body).not.toHaveProperty('ok');
      expect(response.text).not.toContain('<html>index</html>');
    }
  });

  it('returns 404 when index.html is missing', async () => {
    fs.rmSync(path.join(publicDir, 'index.html'));
    const response = await request(app).get('/devices').expect(404);
    expect(response.body).toEqual({ notFound: '/devices' });
  });
});
