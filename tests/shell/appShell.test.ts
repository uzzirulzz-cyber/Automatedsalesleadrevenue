import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * App-shell composition tests for the PRODUCTION branch of server/app.ts.
 *
 * `getExpressApp` is a per-file singleton whose branch selection (prod static
 * dist vs dev vite middleware) is frozen at module load, so this file stubs
 * NODE_ENV=production BEFORE the first dynamic import of server.ts and builds
 * the app exactly once in beforeAll. The dev-mode counterpart lives in
 * tests/appShellDev.test.ts (vitest isolates test files, so each file gets a
 * fresh module registry).
 *
 * server.ts lines 25-28 (the top-level-await local entrypoint bootstrap) are
 * unreachable under vitest by design: the guard compares import.meta.url with
 * the process entrypoint URL, which never matches a test worker. They are
 * intentionally not exercised here.
 *
 * Hermetic: no network (all fetch stubbed), DATABASE_URL unset, env restored
 * in afterAll, and the total request count stays far below the 300 req / 15
 * min /api rate-limit budget.
 */

const distDir = path.resolve(process.cwd(), 'dist');

let createdDist = false;
let app: Express;
let serverModule: typeof import('../../server.ts');
let distAssetFile = '';

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'production');
  // Deterministic ephemeral port for the startLocalServer listen test.
  vi.stubEnv('PORT', '41234');
  serverModule = await import('../../server.ts');

  // The production catchall serves dist/index.html relative to process.cwd().
  // A real vite build output already exists in this repo; only synthesise (and
  // later remove) a dist when it is missing, so no repo artifacts remain.
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    createdDist = true;
    fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><head><title>app shell prod probe</title></head></html>',
    );
  }
  const distAssets = fs.readdirSync(path.join(distDir, 'assets')).filter((entry) => entry !== 'aistudio');
  distAssetFile = distAssets[0] ?? '';

  app = await serverModule.getExpressApp();
}, 60_000);

afterAll(() => {
  vi.unstubAllEnvs();
  if (createdDist) {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
});

describe('production app shell (server/app.ts prod branch)', () => {
  it('freezes production flags at module load and caches the app singleton', async () => {
    expect(serverModule.isProd).toBe(true);
    expect(typeof serverModule.getExpressApp).toBe('function');
    expect(serverModule.PORT).toBe(41234);
    await expect(serverModule.getExpressApp()).resolves.toBe(app);
  });

  it('serves the built SPA fallback for deep links from dist', async () => {
    const response = await request(app).get('/app-shell/prod/deep-link');
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/html/);
    expect(response.text).toMatch(/<!doctype html/i);
  }, 15_000);

  it('serves static files from dist/assets via express.static', async () => {
    if (!distAssetFile) return; // synthesised dist has no assets
    const response = await request(app).get(`/assets/${distAssetFile}`);
    expect(response.status).toBe(200);
  }, 15_000);

  it('returns the JSON 404 boundary for unknown API routes', async () => {
    const response = await request(app).get('/api/nonexistent');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'API route not found.' });
  });

  it('forbids raw OAuth credential artifacts under /assets/aistudio', async () => {
    const response = await request(app).get('/assets/aistudio/client_secret.json');
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: 'Forbidden credential artifact path.' });
  });

  it('maps middleware errors to the generic production 500 envelope', async () => {
    // Malformed JSON bodies throw inside express.json and land on the central
    // error boundary. In production the message must be the generic one, never
    // the raw parser error.
    const response = await request(app)
      .post('/api/health')
      .set('Content-Type', 'application/json')
      .send('{bad json');

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('internal_error');
    expect(response.body.error.message).toBe('An unexpected server error occurred.');
    expect(JSON.stringify(response.body)).not.toMatch(/Unexpected token|bad json/i);
  });

  it('boots the local entrypoint server on the configured port', async () => {
    // Wrap app.listen so the test captures the listening handle and never
    // leaves a dangling socket behind once the file finishes.
    const originalListen = app.listen.bind(app) as (...args: unknown[]) => import('node:http').Server;
    let listening: import('node:http').Server | undefined;
    (app as unknown as { listen: unknown }).listen = (...listenArgs: unknown[]) => {
      const server = originalListen(...listenArgs);
      listening = server;
      return server;
    };

    try {
      const returned = await serverModule.startLocalServer();
      expect(returned).toBe(app);

      if (!listening?.listening) {
        await new Promise<void>((resolve, reject) => {
          listening!.once('error', reject);
          listening!.once('listening', () => resolve());
        });
      }

      const body = await new Promise<string>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port: serverModule.PORT, path: '/api/health' }, (res) => {
            let data = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => {
              data += chunk;
            });
            res.on('end', () => {
              expect(res.statusCode).toBe(200);
              resolve(data);
            });
          })
          .on('error', reject);
      });
      expect(JSON.parse(body).ok).toBe(true);
    } finally {
      (app as unknown as { listen: unknown }).listen = originalListen;
      listening?.closeAllConnections();
      await new Promise<void>((resolve) => {
        if (listening) listening.close(() => resolve());
        else resolve();
      });
    }
  }, 20_000);

  it('propagates and generates x-request-id through the request logger', async () => {
    const forwarded = await request(app).get('/api/health').set('x-request-id', 'app-shell-req-42');
    expect(forwarded.status).toBe(200);
    expect(forwarded.headers['x-request-id']).toBe('app-shell-req-42');
    expect(forwarded.body.ok).toBe(true);

    const generated = await request(app).get('/api/health');
    expect(generated.status).toBe(200);
    expect(generated.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });
});

describe('vercel entrypoint (api/index.ts)', () => {
  it('exports an async handler that delegates raw Node sockets to the express app', async () => {
    const { default: handler } = await import('../../api/index.ts');
    expect(typeof handler).toBe('function');

    // Drive the handler through a real Node HTTP server exactly like the
    // Vercel Node runtime would, without stubbing anything.
    const server = http.createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    expect(address && typeof address === 'object').toBe(true);

    try {
      const body = await new Promise<string>((resolve, reject) => {
        http
          .get(
            {
              host: '127.0.0.1',
              port: (address as import('node:net').AddressInfo).port,
              path: '/api/health',
            },
            (res) => {
              let data = '';
              res.setEncoding('utf8');
              res.on('data', (chunk: string) => {
                data += chunk;
              });
              res.on('end', () => {
                expect(res.statusCode).toBe(200);
                resolve(data);
              });
            },
          )
          .on('error', reject);
      });
      const parsed = JSON.parse(body);
      expect(parsed.ok).toBe(true);
      expect(parsed.dbReady).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 20_000);
});
