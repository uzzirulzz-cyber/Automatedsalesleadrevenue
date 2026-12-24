import request from 'supertest';
import type { Express } from 'express';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getExpressApp, isProd } from '../server.ts';

/**
 * Dev-mode app shell tests for server/app.ts (the !isProd branch that wires
 * the vite dev-server middleware).
 *
 * server/app.ts caches a single app per module registry and freezes the
 * prod/dev decision at module load, so the dev-mode scenarios live in this
 * separate file from tests/appShell.test.ts (which pins NODE_ENV=production).
 * Under vitest NODE_ENV is 'test', which selects the dev branch here.
 *
 * The app is created with a fake D1 DB binding so the Worker-backed
 * sales-agent bootstrap branch (initSalesAgentTables + route registration)
 * is exercised without any real Cloudflare resources; the catalog fetch it
 * performs is stubbed to a 404 so it falls back to the embedded catalog.
 *
 * server.ts lines 25-28 (the local Node entrypoint bootstrap guarded by
 * import.meta.url === pathToFileURL(process.argv[1])) are unreachable under
 * vitest and intentionally not exercised.
 *
 * Hermetic: no credentials, DATABASE_URL unset, every outbound fetch during
 * app creation stubbed, and the request count stays far below the 300 req /
 * 15 min /api rate-limit budget.
 */

/** Chainable no-op D1 prepared-statement stub. */
function d1Statement() {
  return {
    bind: () => d1Statement(),
    first: async () => ({ id: 'workspace' }),
    all: async () => ({ results: [], success: true }),
    run: async () => ({ success: true }),
  };
}

const fakeD1Env = {
  DB: {
    prepare: () => d1Statement(),
    exec: async () => ({ success: true }),
  },
};

describe('dev app shell (server/app.ts vite branch)', () => {
  let app: Express;

  beforeAll(async () => {
    // Stub every outbound fetch during app creation: the sales-agent catalog
    // loader gets a 404 and falls back to its embedded catalog.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('stubbed offline', { status: 404 })),
    );
    app = await getExpressApp(fakeD1Env);
    vi.unstubAllGlobals();
  }, 120_000);

  it('selects the dev branch for the module registry', () => {
    expect(isProd).toBe(false);
    expect(typeof app.listen).toBe('function');
  });

  it('returns the JSON 404 boundary before vite middleware handles the request', async () => {
    // The /api boundary is registered before the vite middlewares, so unknown
    // API routes never leak into the SPA fallback.
    const response = await request(app).get('/api/nonexistent');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'API route not found.' });
  });

  it('reports healthy workspace storage in dev mode', async () => {
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    expect(response.body.dbReady).toBe(true);
    expect(response.body.storage).toBe('cloudflare-d1');
  });

  it('serves the sales-agent health route registered from the D1 binding', async () => {
    const response = await request(app).get('/api/sales/health');
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    expect(typeof response.body.ts).toBe('string');
  });

  it('surfaces the raw middleware error message from the 500 boundary in dev', async () => {
    // Same probe as the production file: a malformed JSON body throws inside
    // express.json and lands on the central error boundary. Unlike production,
    // dev mode must expose the underlying parser error, not the generic text.
    const response = await request(app)
      .post('/api/health')
      .set('Content-Type', 'application/json')
      .send('{bad json');

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('internal_error');
    expect(typeof response.body.error.message).toBe('string');
    expect(response.body.error.message).not.toBe('An unexpected server error occurred.');
  });

  it('serves the SPA root through the vite dev-server middleware', async () => {
    const response = await request(app).get('/app-shell-dev-probe');
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/html/);
  }, 30_000);
});
