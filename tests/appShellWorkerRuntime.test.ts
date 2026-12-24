// tests/appShellWorkerRuntime.test.ts — regression guard for the deployed-Worker outage:
// when static Assets serve the SPA, createApp must not register the Vite dev middleware
// (unresolvable in a Worker) or the filesystem dist/ fallback (no fs there either).
import request from 'supertest';
import type { Express } from 'express';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getExpressApp } from '../server.ts';

function d1Statement(): any {
  return {
    bind: () => d1Statement(),
    first: async () => ({ id: 'workspace' }),
    all: async () => ({ results: [] }),
    run: async () => ({ success: true, meta: { changes: 0, last_row_id: 0 } }),
  };
}

const workerEnv = {
  DB: { prepare: () => d1Statement(), exec: async () => ({ count: 0 }) },
  ASSETS: { fetch: vi.fn(async () => new Response('<html>asset</html>')) },
};

describe('app shell under the Worker Assets runtime', () => {
  let app: Express;

  beforeAll(async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 404 })),
    );
    app = await getExpressApp(workerEnv);
  }, 60_000);

  it('boots without importing vite or touching the filesystem', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);
  });

  it('propagates safe request IDs and replaces malformed ones', async () => {
    const forwarded = await request(app).get('/api/health').set('x-request-id', 'incident-42');
    expect(forwarded.headers['x-request-id']).toBe('incident-42');

    const replaced = await request(app).get('/api/health').set('x-request-id', 'id with spaces');
    expect(replaced.headers['x-request-id']).toMatch(/^[a-f0-9-]{36}$/);
  });

  it('registers no SPA handler of its own, leaving Assets to serve it', async () => {
    const root = await request(app).get('/');
    // Express has neither the Vite middleware nor a static/sendFile route, so an unmatched
    // GET falls through to the platform Assets handler rather than failing the request.
    expect(root.status).toBe(404);
    expect(root.text).not.toContain('vite');
    expect(root.text).not.toContain('ENOENT');
  });

  it('answers unknown API routes with the JSON 404 the Worker expects', async () => {
    const missing = await request(app).get('/api/does-not-exist');
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('API route not found.');
  });
});
