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

vi.mock('../server.ts', () => ({
  getExpressApp: async () => ({ stubApp: true }),
  startLocalServer: async () => ({ stubApp: true }),
  PORT: 3000,
  isProd: false,
}));

import worker from '../worker.ts';

const PIN = '123456';
const ORIGIN = 'https://org.playbeat.digital';
const ACCESS_COOKIE = 'playbeat_access';
const SESSION_SECONDS = 8 * 60 * 60;

const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as any;

function makeEnv(overrides: Record<string, unknown> = {}): any {
  return {
    PLAYBEAT_PIN: PIN,
    ADMIN_TOKEN: undefined,
    ASSETS: {
      fetch: async () =>
        new Response('<html>asset</html>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    },
    ...overrides,
  };
}

function get(path: string, init: RequestInit = {}, env: any = makeEnv()) {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), env, ctx);
}

async function postForm(path: string, fields: Record<string, string>, env: any = makeEnv()) {
  const body = new URLSearchParams(fields);
  return worker.fetch(new Request(`${ORIGIN}${path}`, { method: 'POST', body }), env, ctx);
}

async function login(fields: Record<string, string> = { pin: PIN }, env: any = makeEnv()) {
  return postForm('/pin', fields, env);
}

/** Mirrors worker.ts sign(): deterministic HMAC-SHA256 hex of `value` under `pin`. */
async function hmacHex(value: string, pin: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Builds a correctly-signed cookie value for a given expiry epoch-seconds. */
async function makeCookie(expiresEpochSeconds: number, pin = PIN) {
  return `${expiresEpochSeconds}.${await hmacHex(String(expiresEpochSeconds), pin)}`;
}

function sessionValueFrom(setCookie: string) {
  const [pair] = setCookie.split(';');
  return pair.slice(ACCESS_COOKIE.length + 1);
}

describe('worker: configuration gate', () => {
  it('returns 503 when PLAYBEAT_PIN is not configured', async () => {
    const response = await get('/', {}, makeEnv({ PLAYBEAT_PIN: undefined }));

    expect(response.status).toBe(503);
    expect(await response.text()).toBe('PIN protection is not configured.');
  });
});

describe('worker: login page', () => {
  it('GET /pin serves the hardened HTML login form', async () => {
    const response = await get('/pin');
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(body).toContain('PLAYBEAT DIGITAL');
    expect(body).toContain('<title>PlayBeat Digital · Enterprise Access</title>');
    expect(body).toContain('action="/pin"');
    expect(body).toContain('Unlock workspace');
    expect(body).toContain('name="next" value="/"');
    // No error banner on the clean page.
    expect(body).not.toContain('class="error"');
    expect(response.headers.get('Set-Cookie')).toBeNull();
  });

  it('GET /pin HTML-escapes the echoed next parameter', async () => {
    const response = await get('/pin?next=%2Freports%3Fyear%3D2026%26tab%3D2');
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(body).toContain('value="/reports?year=2026&amp;tab=2"');
  });

  it('GET /pin sanitises an external absolute next parameter', async () => {
    const response = await get('/pin?next=https%3A%2F%2Fevil.example%2Fx');
    const body = await response.text();

    expect(body).toContain('name="next" value="/"');
    expect(body).not.toContain('evil.example');
  });

  it('rejects non GET/POST methods on /pin with 405', async () => {
    const response = await worker.fetch(
      new Request(`${ORIGIN}/pin`, { method: 'PUT', body: 'x' }),
      makeEnv(),
      ctx,
    );

    expect(response.status).toBe(405);
    expect(await response.text()).toBe('Method not allowed');
  });
});

describe('worker: PIN login', () => {
  it('POST /pin without a pin field re-renders the form with a 401', async () => {
    const response = await login({});
    const body = await response.text();

    expect(response.status).toBe(401);
    expect(body).toContain('class="error"');
    expect(body).toContain('That PIN is not correct. Try again.');
    expect(body).toContain('name="next" value="/"');
    expect(response.headers.get('Set-Cookie')).toBeNull();
  });

  it('POST /pin with a wrong PIN re-renders the form with a 401', async () => {
    const response = await login({ pin: '999999' });
    const body = await response.text();

    expect(response.status).toBe(401);
    expect(body).toContain('That PIN is not correct. Try again.');
    // The form keeps the requested destination on failure.
    expect(body).toContain('action="/pin"');
  });

  it('POST /pin with a wrong-length PIN is still rejected (length short-circuit)', async () => {
    const response = await login({ pin: '12' });

    expect(response.status).toBe(401);
    expect(await response.text()).toContain('That PIN is not correct. Try again.');
  });

  it('POST /pin with the correct PIN issues a session cookie and 303 redirects to next', async () => {
    const response = await login({ pin: PIN, next: '/dashboard?tab=1' });
    const setCookie = response.headers.get('Set-Cookie') ?? '';

    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/dashboard?tab=1');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(setCookie).toMatch(
      new RegExp(
        `^${ACCESS_COOKIE}=\\d+\\.[0-9a-f]{64}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}$`,
      ),
    );
  });

  it('POST /pin trims whitespace around the PIN before comparing', async () => {
    const response = await login({ pin: `  ${PIN}  ` });

    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/');
  });

  it('POST /pin defaults the redirect to / when next is absent', async () => {
    const response = await login({ pin: PIN });

    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/');
  });

  it('POST /pin keeps pathname, query and hash of a safe relative next', async () => {
    const response = await login({ pin: PIN, next: '/dashboard?tab=1#section' });

    expect(response.headers.get('Location')).toBe('/dashboard?tab=1#section');
  });

  const maliciousNext = [
    'https://evil.com/x',
    '//evil.com/x',
    'javascript:alert(1)',
    'https://org.playbeat.digital/admin',
    '..',
    '/..',
  ];
  it.each(maliciousNext)('POST /pin sanitises malicious next %j', async (next) => {
    const response = await login({ pin: PIN, next });

    expect(response.status).toBe(303);
    const location = response.headers.get('Location') ?? '';
    expect(location.startsWith('/')).toBe(true);
    expect(location).not.toMatch(/evil|javascript|admin|\.\./i);
    expect(location).toBe('/');
  });

  it('POST /pin preserves a same-origin absolute URL built on the internal base', async () => {
    const response = await login({ pin: PIN, next: 'https://playbeat.local/panel?x=1' });

    expect(response.headers.get('Location')).toBe('/panel?x=1');
  });
});

describe('worker: session token properties', () => {
  it('the cookie signature is a deterministic HMAC over the expiry timestamp', async () => {
    const response = await login({ pin: PIN });
    const setCookie = response.headers.get('Set-Cookie') ?? '';
    const value = sessionValueFrom(setCookie);
    const [expires, signature] = value.split('.');

    expect(Number(expires)).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(Number(expires)).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
    // Determinism: recomputing the same HMAC reproduces the stored signature.
    expect(await hmacHex(expires, PIN)).toBe(signature);
    // A different expiry yields a different signature.
    expect(await hmacHex(String(Number(expires) + 1), PIN)).not.toBe(signature);
  });
});

describe('worker: logout', () => {
  it('POST /logout clears the session cookie and redirects to /pin', async () => {
    const response = await postForm('/logout', {});

    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/pin');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Set-Cookie')).toBe(
      `${ACCESS_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
    );
  });

  it('GET /logout is not the logout route and falls through to the session gate', async () => {
    const response = await get('/logout');

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${ORIGIN}/pin?next=%2Flogout`);
  });

  it('DELETE /logout without a session gets a JSON 401', async () => {
    const response = await get('/logout', { method: 'DELETE' });

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: 'Authentication required.' });
  });
});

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
