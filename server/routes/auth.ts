import crypto from 'node:crypto';
import type { Express } from 'express';
import { appendAudit, loadDb, saveDb } from '../db.ts';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteSessionToken,
  getAppUrl,
  getRedirectUri,
  getSessionEntry,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveSessionEntry,
} from '../oauthHelpers.ts';
import { getGcpConfig, getGcpOverview } from '../gcp.ts';
import { validate } from '../validation.ts';
import { adminCredentialCreateBody, adminCredentialParams, authUrlQuery } from '../schemas/auth.ts';
import { isOperatorRequest, operatorAuthEnabled } from '../operatorAuth.ts';
import {
  createAdminCredential,
  listAdminCredentials,
  revokeAdminCredential,
} from '../auth/adminCredentials.ts';
import type { RouteContext } from './context.ts';

const BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

/**
 * Google OAuth 2.0 popup flow (iframe-safe SameSite=None + state nonce) and
 * GCP overview. Handlers extracted verbatim from the former createApp().
 */
export function registerAuthRoutes(app: Express, _ctx: RouteContext): void {
  app.get(
    '/api/auth/url',
    validate('query', authUrlQuery),
    async (req, res) => {
      const clientId = (process.env['GOOGLE_CLIENT_ID'] || '').trim();
      if (!clientId) {
        return res.status(500).json({
          error: 'GOOGLE_CLIENT_ID is not configured in Settings > Secrets.',
        });
      }

      const { scopeMode, callbackPath } = req.validated!.query as {
        scopeMode: 'identity' | 'gcp' | 'adsense';
        callbackPath: '/auth/callback' | '/api/callback' | '/api/callbacl';
      };
      const requestedCallback =
        ['/auth/callback', '/api/callback', '/api/callbacl'].includes(callbackPath)
          ? callbackPath
          : '/auth/callback';

      const redirectUri = getRedirectUri(requestedCallback);
      const { state, nonce } = createOAuthState(redirectUri);
      res.cookie(STATE_COOKIE_NAME, nonce, {
        ...STATE_COOKIE_OPTIONS,
        maxAge: 10 * 60 * 1000,
      });

      const scope =
        scopeMode === 'gcp'
          ? 'openid email profile https://www.googleapis.com/auth/cloud-platform.read-only'
          : scopeMode === 'adsense'
            ? 'openid email profile https://www.googleapis.com/auth/adsense'
            : 'openid email profile';

      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope,
        access_type: 'offline',
        include_granted_scopes: 'true',
        prompt: 'consent',
        state,
      });

      return res.json({
        url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
        redirectUri,
        scope,
      });
    },
  );

  app.get(['/auth/callback', '/auth/callback/', '/api/callback', '/api/callbacl'], async (req, res) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_OPTIONS);

    const stateCheck = consumeOAuthState(state, stateNonce);
    if (error || !code || !stateCheck.valid) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, error || 'Invalid OAuth state'));
      return;
    }

    try {
      const clientId = (process.env['GOOGLE_CLIENT_ID'] || '').trim();
      const clientSecret = (process.env['GOOGLE_CLIENT_SECRET'] || '').trim();
      if (!clientId || !clientSecret) {
        throw new Error('Google OAuth secrets are not configured.');
      }

      const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: stateCheck.redirectUri || getRedirectUri('/auth/callback'),
        }),
      });

      const tokenData = (await tokenResp.json()) as {
        access_token?: string;
        scope?: string;
        error_description?: string;
        error?: string;
      };
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
      }

      const grantedScopes =
        typeof tokenData.scope === 'string' ? tokenData.scope.split(/\s+/).filter(Boolean) : [];

      let userProfile: { email: string; name: string; picture?: string } | null = null;
      const profileResp = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      if (profileResp.ok) {
        const p = (await profileResp.json()) as { email?: string; name?: string; picture?: string };
        if (p.email) {
          userProfile = {
            email: p.email,
            name: p.name || p.email,
            picture: p.picture,
          };
        }
      }

      const sessionId = crypto.randomBytes(32).toString('hex');
      saveSessionEntry(sessionId, tokenData.access_token, userProfile, grantedScopes);
      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...BASE_COOKIE_OPTIONS,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      const dbState = await loadDb();
      appendAudit(
        dbState,
        userProfile?.email || 'Google OAuth',
        `Google OAuth 2.0 verified (${grantedScopes.some((s) => s.includes('cloud-platform')) ? 'Identity + GCP Read-Only' : 'Identity'})`,
      );
      await saveDb(dbState);

      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      req.log.error({ err }, 'Google OAuth callback failed');
      res.status(500).type('html').send(renderOAuthCallbackHtml(false, 'Token exchange failed'));
    }
  });

  app.get('/api/auth/status', async (req, res) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const entry = getSessionEntry(sid);
    const gcpCfg = getGcpConfig();
    const grantedScopes = entry?.grantedScopes || [];
    res.json({
      configured: gcpCfg.oauthConfigured,
      connected: Boolean(entry),
      redirectUri: getRedirectUri('/auth/callback'),
      alternateRedirectUris: [`${getAppUrl()}/auth/callback`, 'https://playbeat.digital/api/callbacl'],
      clientId: gcpCfg.clientId || null,
      projectId: gcpCfg.projectId,
      grantedScopes,
      hasCloudScope: grantedScopes.some((s) => s.includes('cloud-platform')),
      user: entry?.user || null,
    });
  });

  app.post('/api/auth/logout', async (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      return res.status(403).json({ error: 'Forbidden origin' });
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    deleteSessionToken(sid);
    res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
    return res.json({ ok: true });
  });

  // Rotatable, expiring operator credentials (audit blocker B4).
  // These routes are exempt from the generic operator-auth middleware (they
  // live under /auth), but each handler re-checks operator status itself and
  // fails closed — including when auth mode is off (dev), so credential
  // minting is never accidentally anonymous.
  app.get('/api/auth/admin-credentials', (req, res) => {
    if (!isOperatorRequest(req)) {
      return res.status(401).json({ error: 'Operator authentication required.' });
    }
    return res.json({ credentials: listAdminCredentials(), operatorAuth: operatorAuthEnabled() });
  });

  app.post(
    '/api/auth/admin-credentials',
    validate('body', adminCredentialCreateBody),
    (req, res) => {
      if (!isOperatorRequest(req)) {
        return res.status(401).json({ error: 'Operator authentication required.' });
      }
      try {
        const { label, ttlDays } = req.validated!.body as { label: string; ttlDays: number };
        const session = getSessionEntry(req.cookies?.[SESSION_COOKIE_NAME] as string | undefined);
        const createdBy = session?.user?.email || 'operator';
        const { record, token } = createAdminCredential(label, createdBy, ttlDays);
        return res.status(201).json({
          credential: record,
          token,
          warning: 'Store this token now — it is shown only once and cannot be recovered.',
        });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Failed to create credential.' });
      }
    },
  );

  app.delete(
    '/api/auth/admin-credentials/:id',
    validate('params', adminCredentialParams),
    (req, res) => {
      if (!isOperatorRequest(req)) {
        return res.status(401).json({ error: 'Operator authentication required.' });
      }
      const { id } = req.validated!.params as { id: string };
      const revoked = revokeAdminCredential(id);
      if (!revoked) {
        return res.status(404).json({ error: 'Credential not found.' });
      }
      return res.json({ revoked });
    },
  );

  // Google Cloud Platform Overview & Telemetry (eternal-concept-516821-r3)
  app.get('/api/gcp/overview', async (req, res) => {
    try {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const entry = getSessionEntry(sid);
      const overview = await getGcpOverview(
        entry ? { accessToken: entry.accessToken, grantedScopes: entry.grantedScopes } : null,
      );
      return res.json(overview);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'GCP overview failed.' });
    }
  });
}
