import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteSessionToken,
  getAppUrl,
  getExpectedOrigin,
  getRedirectUri,
  getSessionEntry,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveSessionEntry,
} from '../server/oauthHelpers.ts';

const STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

describe('oauth helpers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  describe('cookie name constants', () => {
    it('exports the expected cookie names', () => {
      expect(STATE_COOKIE_NAME).toBe('oauth_state_nonce');
      expect(SESSION_COOKIE_NAME).toBe('oauth_session');
    });
  });

  describe('getAppUrl', () => {
    it('falls back to localhost when APP_URL is unset', () => {
      vi.stubEnv('APP_URL', '');
      expect(getAppUrl()).toBe('http://localhost:3000');
    });

    it('strips trailing slashes from APP_URL', () => {
      vi.stubEnv('APP_URL', 'https://app.playbeat.digital/');
      expect(getAppUrl()).toBe('https://app.playbeat.digital');
      vi.stubEnv('APP_URL', 'https://app.playbeat.digital///');
      expect(getAppUrl()).toBe('https://app.playbeat.digital');
    });

    it('returns the APP_URL verbatim when it has no trailing slash', () => {
      vi.stubEnv('APP_URL', 'https://app.playbeat.digital');
      expect(getAppUrl()).toBe('https://app.playbeat.digital');
    });
  });

  describe('getExpectedOrigin', () => {
    it('derives the origin from APP_URL and drops any path component', () => {
      vi.stubEnv('APP_URL', 'https://app.playbeat.digital');
      expect(getExpectedOrigin()).toBe('https://app.playbeat.digital');
      vi.stubEnv('APP_URL', 'https://app.playbeat.digital/console/');
      expect(getExpectedOrigin()).toBe('https://app.playbeat.digital');
    });

    it('defaults to the localhost origin', () => {
      vi.stubEnv('APP_URL', '');
      expect(getExpectedOrigin()).toBe('http://localhost:3000');
    });
  });

  describe('isAllowedRequestOrigin', () => {
    beforeEach(() => {
      vi.stubEnv('APP_URL', 'https://app.playbeat.digital');
    });

    it('accepts the exact expected origin', () => {
      expect(isAllowedRequestOrigin('https://app.playbeat.digital')).toBe(true);
    });

    it('rejects a missing Origin header', () => {
      expect(isAllowedRequestOrigin(undefined)).toBe(false);
    });

    it('rejects an empty Origin header', () => {
      expect(isAllowedRequestOrigin('')).toBe(false);
    });

    it('rejects a disallowed origin, including look-alikes with a path', () => {
      expect(isAllowedRequestOrigin('https://evil.example.com')).toBe(false);
      expect(isAllowedRequestOrigin('http://app.playbeat.digital')).toBe(false);
      expect(isAllowedRequestOrigin('https://app.playbeat.digital/evil')).toBe(false);
    });
  });

  describe('getRedirectUri', () => {
    it('defaults to APP_URL + /auth/callback', () => {
      vi.stubEnv('APP_URL', 'https://app.playbeat.digital');
      expect(getRedirectUri()).toBe('https://app.playbeat.digital/auth/callback');
    });

    it('supports each allowed callback path variant used by the auth route', () => {
      vi.stubEnv('APP_URL', 'https://app.playbeat.digital');
      expect(getRedirectUri('/auth/callback')).toBe('https://app.playbeat.digital/auth/callback');
      expect(getRedirectUri('/api/callback')).toBe('https://app.playbeat.digital/api/callback');
      expect(getRedirectUri('/api/callbacl')).toBe('https://app.playbeat.digital/api/callbacl');
    });

    it('does not validate the path itself (allow-listing lives in routes/auth.ts)', () => {
      vi.stubEnv('APP_URL', 'https://app.playbeat.digital');
      expect(getRedirectUri('/not-allowlisted')).toBe('https://app.playbeat.digital/not-allowlisted');
    });

    it('prefers an explicit https:// GOOGLE_OAUTH_REDIRECT_URI', () => {
      vi.stubEnv('APP_URL', 'https://app.playbeat.digital');
      vi.stubEnv('GOOGLE_OAUTH_REDIRECT_URI', 'https://custom.example.com/oauth/return');
      expect(getRedirectUri('/auth/callback')).toBe('https://custom.example.com/oauth/return');
    });

    it('ignores a non-https or whitespace-only explicit redirect URI', () => {
      vi.stubEnv('APP_URL', 'https://app.playbeat.digital');
      vi.stubEnv('GOOGLE_OAUTH_REDIRECT_URI', 'http://insecure.example.com/callback');
      expect(getRedirectUri('/auth/callback')).toBe('https://app.playbeat.digital/auth/callback');
      vi.stubEnv('GOOGLE_OAUTH_REDIRECT_URI', '   ');
      expect(getRedirectUri('/auth/callback')).toBe('https://app.playbeat.digital/auth/callback');
    });
  });

  describe('createOAuthState + consumeOAuthState', () => {
    it('round-trips a valid state with the matching nonce cookie value', () => {
      const { state, nonce } = createOAuthState('https://app.playbeat.digital/auth/callback');
      expect(state).toMatch(/^[0-9a-f]{64}$/);
      expect(nonce).toMatch(/^[0-9a-f]{64}$/);
      const result = consumeOAuthState(state, nonce);
      expect(result.valid).toBe(true);
      expect(result.redirectUri).toBe('https://app.playbeat.digital/auth/callback');
    });

    it('rejects a wrong nonce and burns the state (single use)', () => {
      const { state, nonce } = createOAuthState('https://app.example.com/cb');
      const wrong = consumeOAuthState(state, `${nonce}0`);
      expect(wrong.valid).toBe(false);
      expect(wrong.redirectUri).toBeUndefined();
      // The state entry is deleted even on a failed verification attempt.
      expect(consumeOAuthState(state, nonce).valid).toBe(false);
    });

    it('rejects an unknown state token', () => {
      expect(consumeOAuthState('deadbeef', 'nonce').valid).toBe(false);
    });

    it('rejects a missing state or missing cookie nonce', () => {
      const { state, nonce } = createOAuthState('https://app.example.com/cb');
      expect(consumeOAuthState(undefined, nonce).valid).toBe(false);
      expect(consumeOAuthState(state, undefined).valid).toBe(false);
      expect(consumeOAuthState(undefined, undefined).valid).toBe(false);
      // Nothing was consumed yet, so the state is still usable.
      expect(consumeOAuthState(state, nonce).valid).toBe(true);
    });

    it('rejects an expired state after the 10 minute TTL', () => {
      vi.useFakeTimers();
      const { state, nonce } = createOAuthState('https://app.example.com/cb');
      vi.advanceTimersByTime(STATE_TTL_MS);
      const result = consumeOAuthState(state, nonce);
      expect(result.valid).toBe(false);
      expect(result.redirectUri).toBeUndefined();
    });

    it('purges expired pending states when creating a new one', () => {
      vi.useFakeTimers();
      const { state, nonce } = createOAuthState('https://app.example.com/cb');
      vi.advanceTimersByTime(STATE_TTL_MS + 1);
      const fresh = createOAuthState('https://app.example.com/cb2');
      // The expired entry has been purged, and the fresh one still works.
      expect(consumeOAuthState(state, nonce).valid).toBe(false);
      expect(consumeOAuthState(fresh.state, fresh.nonce)).toEqual({
        valid: true,
        redirectUri: 'https://app.example.com/cb2',
      });
    });

    it('evicts the oldest pending state once MAX_PENDING_STATES is reached', () => {
      const first = createOAuthState('https://app.example.com/cb');
      // Fill the store well past the 1000-entry cap so at least one eviction occurs.
      for (let i = 0; i < 1100; i += 1) createOAuthState('https://app.example.com/cb');
      const last = createOAuthState('https://app.example.com/cb');
      // The oldest entry was evicted; the newest one is still consumable.
      expect(consumeOAuthState(first.state, first.nonce).valid).toBe(false);
      expect(consumeOAuthState(last.state, last.nonce)).toEqual({
        valid: true,
        redirectUri: 'https://app.example.com/cb',
      });
    });
  });

  describe('saveSessionEntry + getSessionEntry + deleteSessionToken', () => {
    it('saves and returns a session entry with user profile and scopes', () => {
      saveSessionEntry(
        'sess-1',
        'token-abc',
        {
          email: 'ops@playbeat.digital',
          name: 'Ops User',
          picture: 'https://example.com/avatar.png',
        },
        ['openid', 'profile', 'cloud-platform'],
      );
      const entry = getSessionEntry('sess-1');
      expect(entry).not.toBeNull();
      expect(entry!.accessToken).toBe('token-abc');
      expect(entry!.grantedScopes).toEqual(['openid', 'profile', 'cloud-platform']);
      expect(entry!.user).toEqual({
        email: 'ops@playbeat.digital',
        name: 'Ops User',
        picture: 'https://example.com/avatar.png',
      });
    });

    it('supports a null user and defaults grantedScopes to an empty array', () => {
      saveSessionEntry('sess-2', 'token-xyz', null);
      const entry = getSessionEntry('sess-2');
      expect(entry!.user).toBeNull();
      expect(entry!.grantedScopes).toEqual([]);
    });

    it('deletes a session token and returns null afterwards', () => {
      saveSessionEntry('sess-3', 'tok', { email: 'a@b.c', name: 'A' }, ['openid']);
      expect(getSessionEntry('sess-3')).not.toBeNull();
      deleteSessionToken('sess-3');
      expect(getSessionEntry('sess-3')).toBeNull();
    });

    it('tolerates deleteSessionToken(undefined) and getSessionEntry(undefined)', () => {
      expect(() => deleteSessionToken(undefined)).not.toThrow();
      expect(getSessionEntry(undefined)).toBeNull();
    });

    it('returns null for an unknown session id', () => {
      expect(getSessionEntry('no-such-session')).toBeNull();
    });

    it('expires sessions after the 7 day TTL', () => {
      vi.useFakeTimers();
      saveSessionEntry('sess-ttl', 'tok', { email: 'a@b.c', name: 'A' }, []);
      expect(getSessionEntry('sess-ttl')).not.toBeNull();
      vi.advanceTimersByTime(SESSION_TTL_MS);
      expect(getSessionEntry('sess-ttl')).toBeNull();
      // And the expired entry has been removed from the store.
      expect(getSessionEntry('sess-ttl')).toBeNull();
    });

    it('keeps unexpired sessions while purging expired ones on save', () => {
      vi.useFakeTimers();
      saveSessionEntry('sess-old', 'tok', null);
      vi.advanceTimersByTime(SESSION_TTL_MS + 1);
      saveSessionEntry('sess-new', 'tok', null);
      expect(getSessionEntry('sess-old')).toBeNull();
      expect(getSessionEntry('sess-new')).not.toBeNull();
    });

    it('evicts the oldest session once MAX_SESSIONS is reached', () => {
      saveSessionEntry('sess-evict-old', 'tok', null);
      // Fill the store well past the 5000-entry cap so at least one eviction occurs.
      for (let i = 0; i < 5200; i += 1) saveSessionEntry(`sess-fill-${i}`, 'tok', null);
      saveSessionEntry('sess-evict-new', 'tok', null);
      expect(getSessionEntry('sess-evict-old')).toBeNull();
      expect(getSessionEntry('sess-evict-new')).not.toBeNull();
    });
  });

  describe('renderOAuthCallbackHtml', () => {
    it('renders a success page posting OAUTH_AUTH_SUCCESS to the opener', () => {
      const html = renderOAuthCallbackHtml(true);
      expect(html).toContain('<!doctype html>');
      expect(html).toContain('PlayBeat OAuth Callback');
      expect(html).toContain('"type":"OAUTH_AUTH_SUCCESS"');
      expect(html).toContain('Authentication successful. This window will close automatically.');
      expect(html).not.toContain('OAUTH_AUTH_ERROR');
      expect(html).not.toContain('error');
    });

    it('renders a failure page with the provided error message', () => {
      const html = renderOAuthCallbackHtml(false, 'Access denied by Google');
      expect(html).toContain('"type":"OAUTH_AUTH_ERROR"');
      expect(html).toContain('"error":"Access denied by Google"');
      expect(html).toContain('Authentication failed. You can close this window and try again.');
      expect(html).not.toContain('OAUTH_AUTH_SUCCESS');
    });

    it('falls back to a default error message when none is provided', () => {
      const html = renderOAuthCallbackHtml(false);
      expect(html).toContain('"error":"Authentication failed"');
    });

    it('escapes angle brackets in the embedded JSON payload', () => {
      const html = renderOAuthCallbackHtml(false, '<script>alert(1)</script>');
      expect(html).not.toContain('<script>alert');
      expect(html).toContain('\\u003cscript>alert(1)\\u003c/script>');
    });
  });
});
