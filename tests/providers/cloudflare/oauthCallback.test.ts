import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExpressApp } from '../../../server.ts';
import { createOAuthState } from '../../../server/oauthHelpers.ts';
import { hermeticAfterEach, hermeticBeforeEach, stubFetch } from './testHelpers.ts';

beforeEach(hermeticBeforeEach);

afterEach(hermeticAfterEach);

/* ------------------------------------------------------------------ */
/* server/routes/auth.ts — OAuth URL, callback, status, logout, GCP    */
/* ------------------------------------------------------------------ */

const APP_URL = 'http://localhost:5173';
const CLIENT_ID = 'google-client-id-123';
const CLIENT_SECRET = 'google-client-secret-456';

function stubGoogleEnv() {
  vi.stubEnv('GOOGLE_CLIENT_ID', CLIENT_ID);
  vi.stubEnv('GOOGLE_CLIENT_SECRET', CLIENT_SECRET);
  vi.stubEnv('APP_URL', APP_URL);
}

function cookieValue(res: request.Response, name: string): string | undefined {
  const setCookies = (res.headers['set-cookie'] as unknown as string[] | undefined) || [];
  for (const c of setCookies) {
    if (c.startsWith(`${name}=`)) return c.slice(name.length + 1).split(';')[0];
  }
  return undefined;
}

function googleFetchStub(opts: {
  tokenOk?: boolean;
  tokenBody?: Record<string, unknown>;
  userinfoOk?: boolean;
  userinfoBody?: Record<string, unknown>;
}) {
  return stubFetch((url) => {
    if (url.href === 'https://oauth2.googleapis.com/token') {
      if (opts.tokenOk === false) {
        return new Response(
          JSON.stringify({ error: 'invalid_grant', error_description: 'Code was already redeemed.' }),
          {
            status: 400,
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      return new Response(
        JSON.stringify({ access_token: 'tok-abc-123', scope: 'openid email profile', ...opts.tokenBody }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }
    if (url.href === 'https://www.googleapis.com/oauth2/v2/userinfo') {
      if (opts.userinfoOk === false) return new Response('{"error": "invalid_token"}', { status: 500 });
      return new Response(
        JSON.stringify({
          email: 'founder@playbeat.digital',
          name: 'PlayBeat Founder',
          picture: 'https://pic.example/me.png',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return null;
  });
}

describe('routes/auth.ts — Google OAuth callback flow', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 60_000);

  it('/api/auth/url returns a consent URL and sets the state cookie', async () => {
    stubGoogleEnv();
    const res = await request(app).get('/api/auth/url');
    expect(res.status).toBe(200);
    const consentUrl = new URL(res.body.url);
    expect(consentUrl.origin).toBe('https://accounts.google.com');
    expect(consentUrl.pathname).toBe('/o/oauth2/v2/auth');
    expect(consentUrl.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(consentUrl.searchParams.get('redirect_uri')).toBe(`${APP_URL}/auth/callback`);
    expect(consentUrl.searchParams.get('response_type')).toBe('code');
    expect(consentUrl.searchParams.get('scope')).toBe('openid email profile');
    expect(consentUrl.searchParams.get('prompt')).toBe('consent');
    expect(consentUrl.searchParams.get('state')).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.redirectUri).toBe(`${APP_URL}/auth/callback`);
    expect(cookieValue(res, 'oauth_state_nonce')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('/api/auth/url honours scopeMode=gcp and the allowed callbackPath variants', async () => {
    stubGoogleEnv();
    const gcp = await request(app).get('/api/auth/url?scopeMode=gcp');
    expect(gcp.status).toBe(200);
    expect(gcp.body.scope).toBe(
      'openid email profile https://www.googleapis.com/auth/cloud-platform.read-only',
    );
    expect(new URL(gcp.body.url).searchParams.get('scope')).toContain('cloud-platform');

    const apiCb = await request(app).get('/api/auth/url?callbackPath=/api/callback');
    expect(apiCb.body.redirectUri).toBe(`${APP_URL}/api/callback`);

    const typoCb = await request(app).get('/api/auth/url?callbackPath=/api/callbacl');
    expect(typoCb.body.redirectUri).toBe(`${APP_URL}/api/callbacl`);

    // Unknown paths are rejected by the zod query schema (strict enum).
    const unknown = await request(app).get('/api/auth/url?callbackPath=/evil/callback');
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('Invalid request.');
    expect(unknown.body.issues.some((i: { path: string }) => i.path === 'callbackPath')).toBe(true);

    // Non-string scopeMode values are rejected by the zod query schema.
    const weirdScope = await request(app).get('/api/auth/url?scopeMode[]=gcp');
    expect(weirdScope.status).toBe(400);
    expect(weirdScope.body.error).toBe('Invalid request.');
    expect(weirdScope.body.issues.some((i: { path: string }) => i.path === 'scopeMode')).toBe(true);
  });

  it('/api/auth/status reports disconnected without a session cookie', async () => {
    stubGoogleEnv();
    const res = await request(app).get('/api/auth/status');
    expect(res.status).toBe(200);
    expect(res.body.connected).toBe(false);
    expect(res.body.configured).toBe(true);
    expect(res.body.user).toBeNull();
    expect(res.body.redirectUri).toBe(`${APP_URL}/auth/callback`);
    expect(res.body.alternateRedirectUris).toEqual([
      `${APP_URL}/auth/callback`,
      'https://playbeat.digital/api/callbacl',
    ]);
  });

  it('/auth/callback renders a 400 HTML error page for error params', async () => {
    stubGoogleEnv();
    const res = await request(app).get('/auth/callback?error=access_denied');
    expect(res.status).toBe(400);
    expect(res.type).toBe('text/html');
    expect(res.text).toContain('OAUTH_AUTH_ERROR');
    expect(res.text).toContain('access_denied');
  });

  it('/auth/callback rejects a mismatched state nonce', async () => {
    stubGoogleEnv();
    const urlRes = await request(app).get('/api/auth/url');
    const state = new URL(urlRes.body.url).searchParams.get('state')!;

    const res = await request(app)
      .get('/auth/callback')
      .query({ code: 'abc', state })
      .set('Cookie', 'oauth_state_nonce=' + 'f'.repeat(64));
    expect(res.status).toBe(400);
    expect(res.text).toContain('OAUTH_AUTH_ERROR');
    expect(res.text).toContain('Invalid OAuth state');
  });

  it('/auth/callback rejects a valid state without a code', async () => {
    stubGoogleEnv();
    const urlRes = await request(app).get('/api/auth/url');
    const state = new URL(urlRes.body.url).searchParams.get('state')!;
    const nonce = cookieValue(urlRes, 'oauth_state_nonce')!;

    const res = await request(app)
      .get('/auth/callback')
      .query({ state })
      .set('Cookie', `oauth_state_nonce=${nonce}`);
    expect(res.status).toBe(400);
    expect(res.text).toContain('Invalid OAuth state');
  });

  it('completes the full code exchange, sets the session cookie and reports status', async () => {
    stubGoogleEnv();
    const { calls } = googleFetchStub({});

    const urlRes = await request(app).get('/api/auth/url');
    const state = new URL(urlRes.body.url).searchParams.get('state')!;
    const nonce = cookieValue(urlRes, 'oauth_state_nonce')!;

    const cbRes = await request(app)
      .get('/auth/callback')
      .query({ code: 'auth-code-xyz', state })
      .set('Cookie', `oauth_state_nonce=${nonce}`);
    expect(cbRes.status).toBe(200);
    expect(cbRes.type).toBe('text/html');
    expect(cbRes.text).toContain('OAUTH_AUTH_SUCCESS');

    const sessionId = cookieValue(cbRes, 'oauth_session');
    expect(sessionId).toMatch(/^[0-9a-f]{64}$/);

    // Token exchange body carried the app credentials and the authorization code.
    const tokenCall = calls.find((c) => c.url === 'https://oauth2.googleapis.com/token')!;
    expect(tokenCall).toBeTruthy();
    const tokenBody = new URLSearchParams(tokenCall.bodyText);
    expect(tokenBody.get('grant_type')).toBe('authorization_code');
    expect(tokenBody.get('client_id')).toBe(CLIENT_ID);
    expect(tokenBody.get('client_secret')).toBe(CLIENT_SECRET);
    expect(tokenBody.get('code')).toBe('auth-code-xyz');
    expect(tokenBody.get('redirect_uri')).toBe(`${APP_URL}/auth/callback`);

    // Userinfo was fetched with the exchanged access token.
    const profileCall = calls.find((c) => c.url === 'https://www.googleapis.com/oauth2/v2/userinfo')!;
    expect(profileCall.headers['Authorization']).toBe('Bearer tok-abc-123');

    const status = await request(app).get('/api/auth/status').set('Cookie', `oauth_session=${sessionId}`);
    expect(status.status).toBe(200);
    expect(status.body.connected).toBe(true);
    expect(status.body.user).toEqual({
      email: 'founder@playbeat.digital',
      name: 'PlayBeat Founder',
      picture: 'https://pic.example/me.png',
    });
    expect(status.body.grantedScopes).toEqual(['openid', 'email', 'profile']);
    expect(status.body.hasCloudScope).toBe(false);
  });

  it('exchanges on an alternate callback path, survives userinfo failure and exposes the GCP overview', async () => {
    stubGoogleEnv();
    const { calls } = googleFetchStub({
      tokenBody: { scope: 'openid email profile https://www.googleapis.com/auth/cloud-platform.read-only' },
      userinfoOk: false,
    });
    // Minimal stubs for the GCP overview calls made with the granted cloud scope.
    const originalHandler = vi.mocked(fetch).getMockImplementation();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: any, init?: any) => {
        const url = new URL(String(input));
        if (url.host.endsWith('googleapis.com') === false && url.host !== 'storage.googleapis.com') {
          return originalHandler!(input, init);
        }
        if (url.host === 'serviceusage.googleapis.com') {
          return new Response(
            JSON.stringify({
              services: [
                {
                  name: 'projects/eternal-concept-516821-r3/services/playbeat.api',
                  state: 'ENABLED',
                  config: { title: 'PlayBeat API' },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.host === 'storage.googleapis.com') {
          return new Response(
            JSON.stringify({
              items: [{ id: 'assets-eu', name: 'assets-eu', location: 'EU', storageClass: 'STANDARD' }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.host === 'bigquery.googleapis.com') {
          return new Response(
            JSON.stringify({
              datasets: [
                { id: 'analytics_eu', datasetReference: { datasetId: 'analytics_eu' }, location: 'EU' },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.host === 'logging.googleapis.com') {
          return new Response(
            JSON.stringify({
              entries: [
                {
                  timestamp: '2025-01-01T00:00:00Z',
                  severity: 'ALERT',
                  logName: 'projects/p/logs/audit',
                  textPayload: 'sign-in attempt',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return originalHandler!(input, init);
      }),
    );

    const urlRes = await request(app).get('/api/auth/url?callbackPath=/api/callback');
    const state = new URL(urlRes.body.url).searchParams.get('state')!;
    const nonce = cookieValue(urlRes, 'oauth_state_nonce')!;

    const cbRes = await request(app)
      .get('/api/callback')
      .query({ code: 'cloud-code-1', state })
      .set('Cookie', `oauth_state_nonce=${nonce}`);
    expect(cbRes.status).toBe(200);
    expect(cbRes.text).toContain('OAUTH_AUTH_SUCCESS');
    const sessionId = cookieValue(cbRes, 'oauth_session')!;

    const tokenCall = calls.find((c) => c.url === 'https://oauth2.googleapis.com/token')!;
    expect(new URLSearchParams(tokenCall.bodyText).get('redirect_uri')).toBe(`${APP_URL}/api/callback`);

    const status = await request(app).get('/api/auth/status').set('Cookie', `oauth_session=${sessionId}`);
    expect(status.body.connected).toBe(true);
    expect(status.body.hasCloudScope).toBe(true);
    expect(status.body.user).toBeNull(); // userinfo endpoint failed

    const overview = await request(app).get('/api/gcp/overview').set('Cookie', `oauth_session=${sessionId}`);
    expect(overview.status).toBe(200);
    expect(overview.body.oauthConnected).toBe(true);
    expect(overview.body.hasCloudScope).toBe(true);
    expect(overview.body.enabledServices).toEqual([
      { name: 'playbeat.api', title: 'PlayBeat API', state: 'ENABLED' },
    ]);
    expect(overview.body.storageBuckets).toEqual([
      { id: 'assets-eu', name: 'assets-eu', location: 'EU', storageClass: 'STANDARD' },
    ]);
    expect(overview.body.bigQueryDatasets).toEqual([
      { id: 'analytics_eu', datasetId: 'analytics_eu', location: 'EU' },
    ]);
    expect(overview.body.recentLogs).toEqual([
      { timestamp: '2025-01-01T00:00:00Z', severity: 'ALERT', logName: 'audit', summary: 'sign-in attempt' },
    ]);
    expect(overview.body.errors).toEqual([]);

    // Without a session the overview degrades to the unconnected baseline.
    const anon = await request(app).get('/api/gcp/overview');
    expect(anon.status).toBe(200);
    expect(anon.body.oauthConnected).toBe(false);
    expect(anon.body.enabledServices).toEqual([]);
    expect(anon.body.projectId).toBe('eternal-concept-516821-r3');
  });

  it('/auth/callback maps token exchange failures to a 500 HTML error page', async () => {
    stubGoogleEnv();
    googleFetchStub({ tokenOk: false });

    const urlRes = await request(app).get('/api/auth/url');
    const state = new URL(urlRes.body.url).searchParams.get('state')!;
    const nonce = cookieValue(urlRes, 'oauth_state_nonce')!;

    const res = await request(app)
      .get('/auth/callback')
      .query({ code: 'expired-code', state })
      .set('Cookie', `oauth_state_nonce=${nonce}`);
    expect(res.status).toBe(500);
    expect(res.type).toBe('text/html');
    expect(res.text).toContain('OAUTH_AUTH_ERROR');
    expect(res.text).toContain('Token exchange failed');
  });

  it('/auth/callback fails with unconfigured Google secrets', async () => {
    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    vi.stubEnv('APP_URL', APP_URL);

    // Mint a state directly (helpers are outside the route under test).
    const { state, nonce } = createOAuthState(`${APP_URL}/auth/callback`);
    const res = await request(app)
      .get('/auth/callback')
      .query({ code: 'any', state })
      .set('Cookie', `oauth_state_nonce=${nonce}`);
    expect(res.status).toBe(500);
    expect(res.text).toContain('Token exchange failed');
  });

  it('/api/auth/logout succeeds from the allowed APP_URL origin and clears the session', async () => {
    stubGoogleEnv();
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Origin', APP_URL)
      .set('Cookie', 'oauth_session=deadbeef');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const cleared = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('oauth_session='),
    );
    expect(cleared).toBeTruthy();
  });
});
