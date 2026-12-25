import { describe, expect, it, vi } from 'vitest';

/**
 * worker.ts imports two modules that only exist inside the Cloudflare Workers
 * runtime:
 *   - `cloudflare:node` (virtual module) providing httpServerHandler()
 *   - `./server.ts` -> getExpressApp() building the full Express app
 *
 * Both are replaced with hermetic stubs so the edge gate in worker.ts can be
 * exercised without a DB, network, or a Vite dev server. Everything else
 * (HMAC session signing, cookie gating, safeNext, login page) is the real code.
 */
vi.mock('cloudflare:node', () => ({
  httpServerHandler: (_server: unknown) => ({
    fetch: async (request: Request) =>
      new Response(`express-stub ${request.method} ${new URL(request.url).pathname}`, {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      }),
  }),
}));

vi.mock('../../server.ts', () => ({
  getExpressApp: async () => ({ stubApp: true }),
  startLocalServer: async () => ({ stubApp: true }),
  PORT: 3000,
  isProd: false,
}));

import worker from '../../worker.ts';
import {
  ACCESS_COOKIE,
  ORIGIN,
  PIN,
  SESSION_SECONDS,
  ctx,
  get,
  login,
  makeEnv,
  sessionValueFrom,
} from './helpers.ts';

describe('worker: scheduled reconciliation entry point', () => {
  it('registers the cron task with waitUntil without enabling reconciliation prematurely', async () => {
    const env = makeEnv({ LEGACY_RECONCILIATION_ENABLED: 'false' });
    const waitUntil = vi.fn<(promise: Promise<unknown>) => void>();

    worker.scheduled({}, env, { waitUntil });

    expect(waitUntil).toHaveBeenCalledTimes(1);
    await expect(waitUntil.mock.calls[0][0]).resolves.toBeUndefined();
  });
});

describe('worker: sequential and concurrent requests (no cross-request I/O reuse)', () => {
  async function authenticatedEnv(env: any = makeEnv()) {
    const loginResponse = await login({ pin: PIN }, env);
    const value = sessionValueFrom(loginResponse.headers.get('Set-Cookie') ?? '');
    return { env, cookie: `${ACCESS_COOKIE}=${value}` };
  }

  it('sequential authenticated API requests all succeed', async () => {
    const { env, cookie } = await authenticatedEnv();

    const paths = ['/api/health', '/api/sales/lead', '/dashboard'];
    for (const path of paths) {
      const response = await get(path, { headers: { Cookie: cookie } }, env);
      expect(response.status).not.toBe(500);
      expect(await response.text()).not.toContain('Cannot perform I/O');
    }
  });

  it('concurrent authenticated API requests all succeed without cross-request errors', async () => {
    const { env, cookie } = await authenticatedEnv();

    const responses = await Promise.all(
      Array.from({ length: 20 }, () => get('/api/health', { headers: { Cookie: cookie } }, env)),
    );

    await Promise.all(
      responses.map(async (response) => {
        expect(response.status).not.toBe(500);
        expect(await response.text()).not.toContain('Cannot perform I/O');
      }),
    );
  });

  it('concurrent requests on different paths all succeed', async () => {
    const { env, cookie } = await authenticatedEnv();

    const paths = ['/api/health', '/api/sales/lead', '/dashboard', '/reports', '/auth/callback'];
    const responses = await Promise.all(
      paths.flatMap((path) =>
        Array.from({ length: 5 }, () => get(path, { headers: { Cookie: cookie } }, env)),
      ),
    );

    await Promise.all(
      responses.map(async (response) => {
        expect(response.status).not.toBe(500);
        expect(await response.text()).not.toContain('Cannot perform I/O');
      }),
    );
  });

  it('concurrent logins with same PIN each get their own valid session', async () => {
    const logins = await Promise.all(Array.from({ length: 10 }, () => login({ pin: PIN })));

    await Promise.all(
      logins.map(async (response) => {
        expect(response.status).toBe(303);
        expect(response.headers.get('Location')).toBe('/');
        const setCookie = response.headers.get('Set-Cookie') ?? '';
        expect(setCookie).toMatch(
          new RegExp(
            `^${ACCESS_COOKIE}=\\d+\\.[0-9a-f]{64}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}$`,
          ),
        );
      }),
    );
  });
});

describe('worker: domain bearer bypass for /api/domains/:sourceId/events', () => {
  it('proxies domain bearer event requests to the Express handler', async () => {
    const response = await worker.fetch(
      new Request(`${ORIGIN}/api/domains/src-1/events`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer domain-secret-123',
          'x-domain-source': 'src-1',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ event_type: 'lead.created', source_domain: 'src-1' }),
      }),
      makeEnv(),
      ctx,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('express-stub POST /api/domains/src-1/events');
  });

  it('rejects domain event requests without a bearer token', async () => {
    const response = await worker.fetch(
      new Request(`${ORIGIN}/api/domains/src-1/events`, {
        method: 'POST',
        headers: { 'x-domain-source': 'src-1' },
        body: JSON.stringify({ event_type: 'lead.created', source_domain: 'src-1' }),
      }),
      makeEnv(),
      ctx,
    );
    expect(response.status).toBe(401);
  });

  it('rejects domain event requests without x-domain-source header', async () => {
    const response = await worker.fetch(
      new Request(`${ORIGIN}/api/domains/src-1/events`, {
        method: 'POST',
        headers: { Authorization: 'Bearer domain-secret-123' },
        body: JSON.stringify({ event_type: 'lead.created', source_domain: 'src-1' }),
      }),
      makeEnv(),
      ctx,
    );
    expect(response.status).toBe(401);
  });
});
