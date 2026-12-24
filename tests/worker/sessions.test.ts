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

import {
  ACCESS_COOKIE,
  ORIGIN,
  PIN,
  get,
  hmacHex,
  login,
  makeCookie,
  makeEnv,
  sessionValueFrom,
} from './helpers.ts';

describe('worker: protected paths without a valid session', () => {
  it('GET redirects to the login page with the original path as next', async () => {
    const response = await get('/dashboard?tab=1');

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${ORIGIN}/pin?next=%2Fdashboard%3Ftab%3D1`);
  });

  it('POST to a protected page gets a JSON 401 instead of a redirect', async () => {
    const response = await get('/dashboard', { method: 'POST', body: 'data' });

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: 'Authentication required.' });
  });

  it('GET /api/... without a session gets a JSON 401', async () => {
    const response = await get('/api/health');

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: 'Authentication required.' });
  });

  const forgedCookies = [
    'playbeat_access=garbage-without-signature',
    'playbeat_access=123456.not-a-real-signature',
    'playbeat_access=1.2.3',
    'playbeat_access=NaN.deadbeef',
    'other=1; playbeat_access=123456.wrong; another=2',
    'xplaybeat_access=123456.fake',
    'playbeat_access=',
  ];
  it.each(forgedCookies)('a forged cookie (%j) never grants access', async (cookie) => {
    const response = await get('/dashboard', { headers: { Cookie: cookie } });

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${ORIGIN}/pin?next=%2Fdashboard`);
  });

  it('a validly signed but expired cookie is rejected', async () => {
    const expired = await makeCookie(Math.floor(Date.now() / 1000) - 60);
    const response = await get('/dashboard', { headers: { Cookie: `${ACCESS_COOKIE}=${expired}` } });

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${ORIGIN}/pin?next=%2Fdashboard`);
  });

  it('a cookie expiring exactly now is rejected', async () => {
    const nowCookie = await makeCookie(Math.floor(Date.now() / 1000));
    const response = await get('/dashboard', { headers: { Cookie: `${ACCESS_COOKIE}=${nowCookie}` } });

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${ORIGIN}/pin?next=%2Fdashboard`);
  });

  it('a forged cookie on an API path gets a JSON 401', async () => {
    const response = await get('/api/health', {
      headers: { Cookie: 'playbeat_access=999999.deadbeef'.repeat(1) },
    });

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: 'Authentication required.' });
  });
});

describe('worker: protected paths with a valid session', () => {
  async function loginAndExtractCookie(env: any = makeEnv()) {
    const loginResponse = await login({ pin: PIN }, env);
    const setCookie = loginResponse.headers.get('Set-Cookie') ?? '';
    const value = sessionValueFrom(setCookie);
    expect(setCookie).toContain(`${ACCESS_COOKIE}=`);
    return `${ACCESS_COOKIE}=${value}`;
  }

  it('a cookie issued by login grants access to the gated static app', async () => {
    const env = makeEnv();
    const cookie = await loginAndExtractCookie(env);
    const response = await get('/dashboard', { headers: { Cookie: cookie } }, env);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<html>asset</html>');
    // HTML responses get hardening headers applied on the way out.
    expect(response.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
  });

  it('ASSETS.fetch receives the original request', async () => {
    const requests: string[] = [];
    const env = makeEnv({
      ASSETS: {
        fetch: async (request: Request) => {
          requests.push(request.url);
          return new Response('<html>asset</html>', {
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        },
      },
    });
    const cookie = await loginAndExtractCookie(env);

    await get('/reports', { headers: { Cookie: cookie } }, env);

    expect(requests).toEqual([`${ORIGIN}/reports`]);
  });

  it('non-HTML assets pass through untouched', async () => {
    const env = makeEnv({
      ASSETS: {
        fetch: async () =>
          new Response('body{color:red}', {
            headers: { 'Content-Type': 'text/css', 'Cache-Control': 'public, max-age=31536000' },
          }),
      },
    });
    const cookie = await loginAndExtractCookie(env);
    const response = await get('/assets/app.css', { headers: { Cookie: cookie } }, env);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('body{color:red}');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000');
    expect(response.headers.get('X-Robots-Tag')).toBeNull();
  });

  it('an expired session can be replaced by a fresh login', async () => {
    const env = makeEnv();
    const fresh = await loginAndExtractCookie(env);
    const response = await get('/dashboard', { headers: { Cookie: fresh } }, env);
    expect(response.status).toBe(200);
  });

  it('API requests with a valid session are proxied to the Express handler', async () => {
    const env = makeEnv();
    const cookie = await loginAndExtractCookie(env);

    const getResponse = await get('/api/health', { headers: { Cookie: cookie } }, env);
    expect(await getResponse.text()).toBe('express-stub GET /api/health');

    const postResponse = await get(
      '/api/leads',
      { method: 'POST', headers: { Cookie: cookie }, body: '{}' },
      env,
    );
    expect(await postResponse.text()).toBe('express-stub POST /api/leads');
  });

  it('access after logout (cleared cookie value) redirects back to the login page', async () => {
    const response = await get('/dashboard', { headers: { Cookie: 'playbeat_access=' } });

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${ORIGIN}/pin?next=%2Fdashboard`);
  });
});

describe('worker: session cookie edge cases', () => {
  it('a cookie with three dot-separated parts is rejected', async () => {
    const badSig = await hmacHex('1234567890', PIN);
    const response = await get('/dashboard', {
      headers: { Cookie: `playbeat_access=1234567890.${badSig}.extra` },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${ORIGIN}/pin?next=%2Fdashboard`);
  });

  it('a cookie with empty expires is rejected', async () => {
    const response = await get('/dashboard', {
      headers: { Cookie: `playbeat_access=.${await hmacHex('0', PIN)}` },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${ORIGIN}/pin?next=%2Fdashboard`);
  });

  it('a cookie with empty signature is rejected', async () => {
    const response = await get('/dashboard', {
      headers: { Cookie: `playbeat_access=1234567890.` },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${ORIGIN}/pin?next=%2Fdashboard`);
  });
});

describe('worker: machine-to-machine admin token', () => {
  const adminEnv = () => makeEnv({ ADMIN_TOKEN: 'tok-123' });

  it('a valid Bearer token on /api/sales/* is proxied to the Express handler', async () => {
    const response = await get(
      '/api/sales/lead',
      {
        headers: { Authorization: 'Bearer tok-123' },
      },
      adminEnv(),
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('express-stub GET /api/sales/lead');
  });

  it('an invalid Bearer token is rejected by the gate with a JSON 401', async () => {
    const response = await get(
      '/api/sales/lead',
      {
        headers: { Authorization: 'Bearer wrong-token' },
      },
      adminEnv(),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: 'Authentication required.' });
  });

  it('a non-Bearer Authorization header is not accepted', async () => {
    const response = await get(
      '/api/sales/lead',
      {
        headers: { Authorization: 'Basic dXNlcjpwYXNz' },
      },
      adminEnv(),
    );

    expect(response.status).toBe(401);
  });

  it('an empty Bearer value is not accepted', async () => {
    const response = await get(
      '/api/sales/lead',
      {
        headers: { Authorization: 'Bearer    ' },
      },
      adminEnv(),
    );

    expect(response.status).toBe(401);
  });

  it('no Authorization header falls through to the session gate', async () => {
    const response = await get('/api/sales/lead', {}, adminEnv());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: 'Authentication required.' });
  });

  it('ADMIN_TOKEN only applies to /api/sales/* paths', async () => {
    const response = await get(
      '/api/health',
      {
        headers: { Authorization: 'Bearer tok-123' },
      },
      adminEnv(),
    );

    expect(response.status).toBe(401);
  });

  it('without ADMIN_TOKEN configured the bearer path is inert', async () => {
    const response = await get(
      '/api/sales/lead',
      {
        headers: { Authorization: 'Bearer tok-123' },
      },
      makeEnv(),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: 'Authentication required.' });
  });

  it('a valid session cookie also reaches /api/sales/* through the session path', async () => {
    const env = adminEnv();
    const loginResponse = await login({ pin: PIN }, env);
    const value = sessionValueFrom(loginResponse.headers.get('Set-Cookie') ?? '');
    const response = await get(
      '/api/sales/lead',
      {
        headers: { Cookie: `${ACCESS_COOKIE}=${value}` },
      },
      env,
    );

    expect(await response.text()).toBe('express-stub GET /api/sales/lead');
  });
});
